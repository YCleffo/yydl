/**
 * robustness.test.js
 * Нагрузочные и граничные тесты для всех исправленных компонентов.
 */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const run = (ctx, file) =>
	vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx, {
		filename: file,
	});
const tick = () => new Promise((resolve) => setImmediate(resolve));

// ─── helpers ─────────────────────────────────────────────────────────────────

function makeJobStateCtx() {
	const ctx = vm.createContext({ globalThis: {}, console });
	ctx.globalThis = ctx;
	run(ctx, "js/core/job-state.js");
	return ctx.appYaCore.jobState;
}

// ─── 1. job-state merge() — граничные случаи ─────────────────────────────────

describe("job-state merge() robustness", () => {
	const js = makeJobStateCtx();

	test("merge keeps higher percent when both active", () => {
		const a = { taskId: "t1", state: "downloading", phase: "downloading", percent: 40, bytesReceived: 400, progressAttempt: 0, updatedAt: 1 };
		const b = { taskId: "t1", state: "downloading", phase: "downloading", percent: 70, bytesReceived: 700, progressAttempt: 0, updatedAt: 2 };
		const merged = js.merge(a, b);
		assert.equal(merged.percent, 70);
		assert.equal(merged.bytesReceived, 700);
	});

	test("merge never downgrades percent from active to active", () => {
		const a = { taskId: "t1", state: "downloading", phase: "downloading", percent: 80, bytesReceived: 800, progressAttempt: 0, updatedAt: 3 };
		const b = { taskId: "t1", state: "downloading", phase: "downloading", percent: 20, bytesReceived: 200, progressAttempt: 0, updatedAt: 4 };
		const merged = js.merge(a, b);
		assert.equal(merged.percent, 80, "must keep the higher percent");
		assert.equal(merged.bytesReceived, 800);
	});

	test("merge: newer progressAttempt resets percent to incoming value", () => {
		const a = { taskId: "t1", state: "downloading", phase: "downloading", percent: 95, bytesReceived: 950, progressAttempt: 0, updatedAt: 1 };
		const b = { taskId: "t1", state: "downloading", phase: "downloading", percent: 10, bytesReceived: 100, progressAttempt: 1, updatedAt: 2 };
		const merged = js.merge(a, b);
		// newerAttempt=true → incoming percent wins
		assert.equal(merged.percent, 10);
		assert.equal(merged.bytesReceived, 100);
	});

	test("merge returns previous when incoming.updatedAt older", () => {
		const a = { taskId: "t1", state: "downloading", phase: "downloading", percent: 50, bytesReceived: 500, progressAttempt: 0, updatedAt: 100 };
		const b = { taskId: "t1", state: "downloading", phase: "downloading", percent: 60, bytesReceived: 600, progressAttempt: 0, updatedAt: 50 };
		const merged = js.merge(a, b);
		// merge() returns {...previous} — a new object with the same values.
		assert.equal(merged.percent, a.percent, "percent must stay at previous value");
		assert.equal(merged.bytesReceived, a.bytesReceived, "bytesReceived must stay at previous value");
		assert.equal(merged.updatedAt, a.updatedAt);
	});

	test("merge: terminal previous blocks any merge", () => {
		const prev = { taskId: "t1", state: "completed", phase: "completed", percent: 100, updatedAt: 99 };
		const inc  = { taskId: "t1", state: "downloading", phase: "downloading", percent: 50, updatedAt: 200 };
		const merged = js.merge(prev, inc);
		assert.equal(merged.state, "completed", "completed is terminal — must not change");
	});

	test("merge: both null → null", () => {
		assert.equal(js.merge(null, null), null);
	});

	test("merge: only incoming active → return incoming", () => {
		const inc = { taskId: "t1", state: "downloading", phase: "downloading", percent: 30, updatedAt: 1 };
		const merged = js.merge(null, inc);
		assert.equal(merged.state, "downloading");
	});

	test("merge: mismatched taskIds — active wins over terminal", () => {
		const a = { taskId: "t1", state: "downloading", phase: "downloading", percent: 30, updatedAt: 1 };
		const b = { taskId: "t2", state: "completed",   phase: "completed",   percent: 100, updatedAt: 2 };
		const merged = js.merge(a, b);
		assert.equal(merged.taskId, "t1", "active t1 beats terminal t2");
	});
});

// ─── 2. dispatcher blob.reserve — отсутствие tab.url ─────────────────────────

describe("dispatcher blob.reserve: missing sender.tab.url", () => {
	function makeDispatcher(extraHandlers = {}) {
		const ctx = vm.createContext({
			globalThis: {},
			console,
			appYaCore: {
				validateDownloadTask: (t) => t,
				sources: new Map([["yandex", { validateTaskSender: () => true }]]),
				isSupportedSource: (s) => s === "yandex",
			},
			mediaJobTracker: {
				reserveBlob: () => true,
				...extraHandlers,
			},
		});
		ctx.globalThis = ctx;
		run(ctx, "js/background/dispatcher.js");
		return ctx.messageRouter;
	}

	test("returns success:false when sender has no tab", () => {
		const router = makeDispatcher();
		let response = null;
		router.handle(
			{ action: "appya.media.blob.reserve", data: { task: { source: "yandex" }, blobUrl: "blob:https://example.com/123" } },
			{ /* no tab */ },
			(r) => { response = r; },
		);
		assert.equal(response?.success, false);
	});

	test("returns success:false when sender.tab.url is empty", () => {
		const router = makeDispatcher();
		let response = null;
		router.handle(
			{ action: "appya.media.blob.reserve", data: { task: { source: "yandex" }, blobUrl: "blob:https://example.com/123" } },
			{ tab: { id: 1, url: "" } },
			(r) => { response = r; },
		);
		assert.equal(response?.success, false);
	});
});

// ─── 3. download-manager: processQueue не запускает лишних воркеров ───────────

describe("download-manager processQueue reentrance", () => {
	function makeManager(concurrency = 2) {
		const ctx = vm.createContext({
			Date, Math, console, setTimeout, clearTimeout,
			appYaCore: {
				validateDownloadTask: (t) => t,
				createMediaTaskId: (t) => t.taskId,
				sources: new Map([["yt", {}]]),
			},
			mediaJobTracker: {
				async queue() {},
				async updateProgress() {},
				async fail(t, e) { manager.recordBatchTerminal(t.taskId, "failed"); },
			},
			chrome: {
				action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
				storage: { local: { get: async () => ({ app_setting: { downlodadCount: concurrency } }) } },
			},
		});
		ctx.globalThis = ctx;
		run(ctx, "js/core/download-queue.js");
		run(ctx, "js/background/download-manager.js");
		const manager = ctx.downloadManager;
		return manager;
	}

	test("concurrent processQueue calls never exceed concurrency limit", async () => {
		const manager = makeManager(3);
		let peak = 0;
		manager.downloadMediaTask = async (task) => {
			peak = Math.max(peak, manager.activeCount);
			await tick();
			manager.recordBatchTerminal(task.taskId, "completed");
		};
		const tasks = Array.from({ length: 30 }, (_, i) => ({
			taskId: `t${i}`, source: "yt", filename: `${i}.mp4`,
		}));
		manager.enqueueMany(tasks, 1);
		// Simulate multiple reentrant calls
		manager.processQueue();
		manager.processQueue();
		manager.processQueue();
		for (let i = 0; i < 50 && manager.queue.length + manager.activeCount > 0; i++)
			await tick();
		assert.ok(peak <= 3, `peak active count ${peak} exceeded concurrency=3`);
		assert.equal(manager.activeTrackIds.size, 0);
	});
});

// ─── 4. job-state advance() — полный путь состояний ─────────────────────────

describe("job-state advance() full path", () => {
	const js = makeJobStateCtx();

	const states = ["queued","resolving","downloading","processing","saving","completed"];

	test("advance() walks entire pipeline without null gaps", () => {
		let job = { taskId: "t1", state: "queued" };
		for (const target of states.slice(1)) {
			const next = js.advance(job, target);
			assert.ok(next, `advance to ${target} must not return null`);
			job = next;
		}
		assert.equal(job.state, "completed");
	});

	test("advance() to terminal interrupted from any active state", () => {
		for (const state of states.slice(0, -1)) {
			const job = { taskId: "t1", state };
			const next = js.advance(job, "interrupted");
			assert.ok(next, `should be able to interrupt from ${state}`);
			assert.equal(next.state, "interrupted");
		}
	});

	test("advance() returns null from terminal state", () => {
		const job = { taskId: "t1", state: "completed" };
		assert.equal(js.advance(job, "downloading"), null);
	});

	test("advance() skips processing if going directly downloading→saving", () => {
		const job = { taskId: "t1", state: "downloading" };
		const next = js.advance(job, "saving");
		assert.equal(next?.state, "saving");
	});
});

// ─── 5. Нагрузочный тест: 2048 job-state merge() за < 500 ms ─────────────────

test("job-state merge() handles 2048 concurrent state updates under 500ms", () => {
	const js = makeJobStateCtx();
	const start = Date.now();
	let job = { taskId: "perf", state: "downloading", phase: "downloading", percent: 0, bytesReceived: 0, progressAttempt: 0, updatedAt: 0 };
	for (let i = 0; i < 2048; i++) {
		const incoming = { ...job, percent: i % 100, bytesReceived: i * 1024, updatedAt: i };
		job = js.merge(job, incoming) || job;
	}
	const elapsed = Date.now() - start;
	assert.ok(elapsed < 500, `merge loop took ${elapsed}ms, expected < 500ms`);
});
