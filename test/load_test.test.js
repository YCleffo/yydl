/**
 * load_test.test.js
 *
 * Реальные нагрузочные тесты для критических компонентов.
 * Все тесты работают с реальным кодом через vm.runInContext — никаких моков логики.
 */

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const run = (ctx, file) =>
	vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx, { filename: file });

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Factories

function makeManagerCtx({ concurrency = 4, tracker = null, sources = null, log = console } = {}) {
	const defaultTracker = {
		async queue() {},
		async updateProgress() {},
		async fail(task) {},
	};
	const defaultSources = new Map([
		["yandex", { resolveRequest: async (task) => ({ ...task, deferred: false, processors: [] }) }],
		["youtube", {}],
		["instagram", {}],
	]);
	const ctx = vm.createContext({
		Date, Math, URL, console: log, setTimeout, clearTimeout,
		crypto: { randomUUID: () => Math.random().toString(36).slice(2) + "-" + Date.now() },
		appYaCore: {
			validateDownloadTask: (task) => task,
			createMediaTaskId: (task) => task.taskId,
			sources: sources || defaultSources,
		},
		mediaJobTracker: tracker || defaultTracker,
		chrome: {
			action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
			storage: {
				local: { get: async () => ({ app_setting: { downlodadCount: concurrency } }) },
			},
		},
	});
	run(ctx, "js/core/download-queue.js");
	run(ctx, "js/background/download-manager.js");
	return ctx.downloadManager;
}

function makeTrackerCtx() {
	const ctx = vm.createContext({
		Date, URL, setTimeout, clearTimeout, console,
		appYaCore: {
			createMediaTaskId: (task) => task.taskId,
			sources: new Map([["yandex", { survivesTabClose: true }]]),
		},
		chrome: {
			storage: {
				session: { remove: async () => {} },
				local: { get: async () => ({}) },
			},
			tabs: { sendMessage: () => Promise.resolve() },
		},
	});
	run(ctx, "js/core/job-state.js");
	run(ctx, "js/background/media-jobs.js");
	return { tracker: ctx.mediaJobTracker, jobState: ctx.appYaCore.jobState };
}

async function drain(manager, maxTicks) {
	maxTicks = maxTicks || 2000;
	for (let i = 0; i < maxTicks && manager.queue.length + manager.activeCount > 0; i++)
		await tick();
	assert.equal(
		manager.queue.length + manager.activeCount, 0,
		"queue did not drain: queue=" + manager.queue.length + " active=" + manager.activeCount,
	);
}

// 1. 4096 задач из 64 вкладок

test("load: 4096 tasks from 64 tabs drain with concurrency <= 6 and zero duplicates", async () => {
	const started = new Set();
	const completed = new Set();
	let peak = 0;
	const manager = makeManagerCtx({ concurrency: 6 });
	manager.downloadMediaTask = async (task) => {
		assert.equal(started.has(task.taskId), false, "duplicate start: " + task.taskId);
		started.add(task.taskId);
		peak = Math.max(peak, manager.activeCount);
		await tick();
		completed.add(task.taskId);
		manager.recordBatchTerminal(task.taskId, "completed");
	};
	const TOTAL = 4096;
	const TABS = 64;
	const PER_TAB = TOTAL / TABS;
	const batches = [];
	for (let tab = 0; tab < TABS; tab++) {
		const tasks = Array.from({ length: PER_TAB }, (_, i) => ({
			taskId: "load1:" + tab + ":" + i,
			source: "yandex",
			filename: tab + "-" + i + ".flac",
			processors: [],
		}));
		const batch = manager.enqueueMany(tasks, tab + 1);
		assert.equal(batch.accepted, PER_TAB);
		batches.push(batch);
	}
	await drain(manager, 5000);
	assert.equal(started.size, TOTAL, "not all tasks were started");
	assert.equal(completed.size, TOTAL, "not all tasks completed");
	assert.ok(peak <= 6, "peak active=" + peak + " exceeded concurrency=6");
	assert.equal(manager.activeTrackIds.size, 0, "activeTrackIds leaked");
	for (const batch of batches) {
		const s = manager.getBatch(batch.batchId);
		if (s) assert.equal(s.pending, 0, "batch " + batch.batchId + " has pending tasks");
	}
});

// 2. 500 задач с хаотичными отменами

test("load: 500 tasks with chaotic cancellations leave no ID leaks", async () => {
	const cancelledByTracker = new Set();
	let managerRef;
	const tracker = {
		async queue() {},
		async updateProgress() {},
		async cancel(taskId) {
			cancelledByTracker.add(taskId);
			managerRef.recordBatchTerminal(taskId, "cancelled");
			return true;
		},
		async fail(task) {
			managerRef.recordBatchTerminal(task.taskId, "failed");
		},
	};
	const manager = makeManagerCtx({ concurrency: 5, tracker });
	managerRef = manager;
	let slowRelease;
	let slowStarted = false;
	manager.downloadMediaTask = async (task) => {
		if (task.taskId === "load2:0" && !slowStarted) {
			slowStarted = true;
			await new Promise((r) => { slowRelease = r; });
		} else {
			await tick();
		}
		if (!cancelledByTracker.has(task.taskId))
			manager.recordBatchTerminal(task.taskId, "completed");
	};
	const tasks = Array.from({ length: 500 }, (_, i) => ({
		taskId: "load2:" + i,
		source: "yandex",
		filename: i + ".flac",
		processors: [],
	}));
	const batch = manager.enqueueMany(tasks, 1);
	assert.equal(batch.accepted, 500);
	await tick();
	await tick();
	await manager.cancelBatch(batch.batchId);
	slowRelease && slowRelease();
	const tasks2 = Array.from({ length: 100 }, (_, i) => ({
		taskId: "load2b:" + i,
		source: "yandex",
		filename: "b" + i + ".flac",
		processors: [],
	}));
	const batch2 = manager.enqueueMany(tasks2, 2);
	await drain(manager, 1000);
	assert.equal(manager.activeTrackIds.size, 0, "activeTrackIds leaked after cancellations");
	assert.equal(manager.activeCount, 0, "activeCount non-zero after drain");
	assert.equal(manager.queue.length, 0, "queue non-empty after drain");
	const s2 = manager.getBatch(batch2.batchId);
	if (s2) assert.equal(s2.pending, 0, "batch2 has pending after drain");
});

// 3. media-jobs: 1000 задач с параллельным updateProgress

test("load: media-jobs tracker handles 1000 concurrent updateProgress calls correctly", async () => {
	const { tracker } = makeTrackerCtx();
	tracker.loaded = true;
	const tasks = Array.from({ length: 1000 }, (_, i) => ({
		taskId: "mj:" + i,
		source: "yandex",
		entityId: "album",
		itemId: String(i),
		kind: "audio",
		filename: i + ".flac",
	}));
	await Promise.all(tasks.map((t) => tracker.queue(t, 5)));
	assert.equal(Object.keys(tracker.jobs).length, 1000);
	await Promise.all(
		tasks.map((t) =>
			tracker.updateProgress(t, { phase: "downloading", percent: 50, bytesReceived: 50000 }),
		),
	);
	const failed = Object.values(tracker.jobs).filter(
		(j) => j.state === "failed" || j.state === "cancelled",
	);
	assert.equal(failed.length, 0, "tasks unexpectedly failed during updateProgress load test");
	const active = Object.values(tracker.jobs).filter(
		(j) => j.state === "downloading" || j.state === "queued",
	);
	assert.ok(active.length > 0, "no tasks remain active after updateProgress");
});

// 4. job-state applyProgress: 50 000 патчей

test("load: job-state applyProgress 50000 patches complete in < 1000ms", () => {
	const ctx = vm.createContext({ globalThis: {}, console });
	ctx.globalThis = ctx;
	run(ctx, "js/core/job-state.js");
	const js = ctx.appYaCore.jobState;
	const start = Date.now();
	let job = {
		taskId: "perf",
		state: "downloading",
		phase: "downloading",
		percent: 0,
		bytesReceived: 0,
		progressAttempt: 0,
		totalBytes: 100000000,
	};
	for (let i = 0; i < 50000; i++) {
		job = js.applyProgress(job, {
			phase: i % 3 === 0 ? "video" : i % 3 === 1 ? "audio" : "muxing",
			percent: (i % 100),
			bytesReceived: i * 1000,
			progressAttempt: Math.floor(i / 10000),
		}) || job;
	}
	const elapsed = Date.now() - start;
	assert.ok(elapsed < 1000, "50k applyProgress took " + elapsed + "ms, expected < 1000ms");
	assert.ok(job.state !== "failed", "job must not be failed after applyProgress loop");
});

// 5. Сквозной пайплайн: manager + tracker, 256 задач

test("load: full pipeline manager+tracker 256 tasks complete without terminal leaks", async () => {
	const { tracker, jobState } = makeTrackerCtx();
	tracker.loaded = true;
	let managerRef;
	const sources = new Map([
		["yandex", {
			resolveRequest: async (task) => ({
				...task, deferred: false, processors: [{ type: "audio-tag" }],
			}),
		}],
	]);
	const realTracker = {
		async queue(task, tabId) { await tracker.queue(task, tabId); },
		async updateProgress(task, data) { await tracker.updateProgress(task, data); },
		async fail(task, error) {
			const job = tracker.jobs[task.taskId];
			if (job) {
				Object.assign(job, jobState.transition(job, "failed", {
					phase: "failed", error: String(error && error.message ? error.message : error),
				}));
				await tracker.commit(job);
				await tracker.finish(job);
			}
			managerRef.recordBatchTerminal(task.taskId, "failed");
		},
	};
	const manager = makeManagerCtx({ concurrency: 4, tracker: realTracker, sources });
	managerRef = manager;
	manager.downloadMediaTask = async (task) => {
		await tracker.updateProgress(task, { phase: "downloading", percent: 10 });
		await tick();
		await tracker.updateProgress(task, { phase: "muxing", percent: 80 });
		await tick();
		const job = tracker.jobs[task.taskId];
		if (job && jobState.isActive(job)) {
			const done = jobState.advance(job, "completed");
			if (done) {
				Object.assign(job, done, { state: "completed", phase: "completed", percent: 100 });
				await tracker.commit(job);
				await tracker.finish(job);
			}
		}
		manager.recordBatchTerminal(task.taskId, "completed");
	};
	const tasks = Array.from({ length: 256 }, (_, i) => ({
		taskId: "pipe:" + i,
		source: "yandex",
		entityId: "album",
		itemId: String(i),
		kind: "audio",
		filename: i + ".flac",
		deferred: true,
	}));
	const batch = manager.enqueueMany(tasks, 7);
	assert.equal(batch.accepted, 256);
	await drain(manager, 3000);
	assert.equal(manager.activeCount, 0);
	assert.equal(manager.activeTrackIds.size, 0);
	const failed = Object.values(tracker.jobs).filter((j) => j.state === "failed");
	assert.equal(failed.length, 0, failed.length + " tasks unexpectedly failed");
	const completed = Object.values(tracker.jobs).filter((j) => j.state === "completed");
	assert.ok(completed.length > 0, "no tasks reached completed state");
});

// 6. dispatcher: 2000 параллельных сообщений

test("load: dispatcher handles 2000 concurrent download messages without crash", async () => {
	const enqueuedIds = new Set();
	const ctx = vm.createContext({
		globalThis: {},
		console,
		URL,
		appYaCore: {
			validateDownloadTask: (t) => t,
			createMediaTaskId: (t) => t.taskId,
			isSupportedSource: (s) => s === "yandex",
			sources: new Map([["yandex", { validateTaskSender: () => true }]]),
		},
		mediaJobTracker: { reserveBlob: () => true, getJob: async () => null },
		downloadManager: {
			enqueue(task) {
				if (enqueuedIds.has(task.taskId)) return 0;
				enqueuedIds.add(task.taskId);
				return 1;
			},
			enqueueMany(tasks) {
				let accepted = 0;
				for (const task of tasks) {
					if (!enqueuedIds.has(task.taskId)) { enqueuedIds.add(task.taskId); accepted++; }
				}
				return { batchId: "b", accepted, rejected: tasks.length - accepted };
			},
			getBatch: () => null,
			getQueueSnapshot: async () => [],
			cancelBatch: async () => null,
			cancel: async () => true,
		},
	});
	ctx.globalThis = ctx;
	run(ctx, "js/background/dispatcher.js");
	const router = ctx.messageRouter;
	const results = await Promise.all(
		Array.from({ length: 2000 }, (_, i) => new Promise((resolve) => {
			router.handle(
				{ action: "appya.media.download", data: { taskId: "disp:" + i, source: "yandex", filename: i + ".mp3" } },
				{ tab: { id: i + 1, url: "https://music.yandex.ru/album/123" } },
				resolve,
			);
		})),
	);
	const successes = results.filter((r) => r && r.success === true).length;
	const failures = results.filter((r) => r && r.success === false).length;
	assert.equal(successes, 2000, "only " + successes + "/2000 tasks accepted");
	assert.equal(failures, 0, failures + " tasks unexpectedly rejected");
	assert.equal(enqueuedIds.size, 2000);
});

// 7. job-state merge(): 10 000 слияний из 4 источников

test("load: job-state merge() 10000 concurrent updates from 4 sources in < 500ms", () => {
	const ctx = vm.createContext({ globalThis: {}, console });
	ctx.globalThis = ctx;
	run(ctx, "js/core/job-state.js");
	const js = ctx.appYaCore.jobState;
	const tracks = Array.from({ length: 4 }, (_, t) => ({
		taskId: "merge-track:" + t,
		state: "downloading",
		phase: "downloading",
		percent: 0,
		bytesReceived: 0,
		progressAttempt: 0,
		updatedAt: 0,
	}));
	const start = Date.now();
	for (let i = 0; i < 10000; i++) {
		const t = i % 4;
		const incoming = { ...tracks[t], percent: i % 100, bytesReceived: i * 512, updatedAt: i };
		tracks[t] = js.merge(tracks[t], incoming) || tracks[t];
	}
	const elapsed = Date.now() - start;
	assert.ok(elapsed < 500, "10k merge took " + elapsed + "ms, expected < 500ms");
	for (const track of tracks) {
		assert.ok(track.percent >= 0, "negative percent after merge loop");
		assert.equal(track.state, "downloading", "track must remain downloading");
	}
});

// 8. Wave-based нагрузка: 8 волн по 128 задач

test("load: 8 waves of 128 tasks each drain correctly with concurrency=4", async () => {
	const totalStarted = new Set();
	let peak = 0;
	const manager = makeManagerCtx({ concurrency: 4 });
	manager.downloadMediaTask = async (task) => {
		assert.equal(totalStarted.has(task.taskId), false, "task " + task.taskId + " started twice");
		totalStarted.add(task.taskId);
		peak = Math.max(peak, manager.activeCount);
		const parts = task.taskId.split(":");
		const delay = 1 + (parseInt(parts[2]) % 3);
		for (let d = 0; d < delay; d++) await tick();
		manager.recordBatchTerminal(task.taskId, "completed");
	};
	for (let wave = 0; wave < 8; wave++) {
		const tasks = Array.from({ length: 128 }, (_, i) => ({
			taskId: "wave:" + wave + ":" + i,
			source: "yandex",
			filename: "w" + wave + "-" + i + ".mp3",
			processors: [],
		}));
		const batch = manager.enqueueMany(tasks, wave + 1);
		assert.equal(batch.accepted, 128, "wave " + wave + ": not all tasks accepted");
		for (let t = 0; t < 20; t++) await tick();
	}
	await drain(manager, 5000);
	assert.equal(totalStarted.size, 8 * 128, "not all wave tasks started");
	assert.ok(peak <= 4, "peak=" + peak + " exceeded concurrency=4");
	assert.equal(manager.activeTrackIds.size, 0, "ID leak after waves");
});

// 9. media-jobs commit(): trim не удаляет активные задачи при 300 задачах

test("load: media-jobs commit trim never evicts active jobs at 300 concurrent tasks", async () => {
	const { tracker, jobState } = makeTrackerCtx();
	tracker.loaded = true;
	const tasks = Array.from({ length: 300 }, (_, i) => ({
		taskId: "trim:" + i,
		source: "yandex",
		entityId: "album",
		itemId: String(i),
		kind: "audio",
		filename: i + ".flac",
	}));
	await Promise.all(tasks.map((t) => tracker.queue(t, 1)));
	for (const task of tasks.slice(0, 100)) {
		const job = tracker.jobs[task.taskId];
		if (job && jobState.isActive(job)) {
			Object.assign(job, jobState.advance(job, "completed"));
			await tracker.commit(job);
			await tracker.finish(job);
		}
	}
	let lostActive = 0;
	for (const task of tasks.slice(100)) {
		if (!tracker.jobs[task.taskId] || !jobState.isActive(tracker.jobs[task.taskId]))
			lostActive++;
	}
	assert.equal(lostActive, 0, "trim evicted " + lostActive + " active jobs from 300-task set");
	const terminalCount = Object.values(tracker.jobs).filter((j) => jobState.isTerminal(j)).length;
	assert.ok(terminalCount <= 40, "too many terminal jobs retained: " + terminalCount + ", expected <= 40");
});

// 10. Memory: нет утечек ID после полного дрейна

test("load: no memory leaks — activeTrackIds and batchByTask are empty after full drain", async () => {
	const manager = makeManagerCtx({ concurrency: 8 });
	manager.downloadMediaTask = async (task) => {
		await tick();
		manager.recordBatchTerminal(task.taskId, "completed");
	};
	for (let b = 0; b < 3; b++) {
		const tasks = Array.from({ length: 256 }, (_, i) => ({
			taskId: "mem:" + b + ":" + i,
			source: "yandex",
			filename: b + "-" + i + ".mp3",
			processors: [],
		}));
		manager.enqueueMany(tasks, b + 10);
	}
	await drain(manager, 2000);
	assert.equal(manager.activeTrackIds.size, 0, "activeTrackIds not empty");
	assert.equal(manager.activeCount, 0, "activeCount not zero");
	assert.equal(manager.queue.length, 0, "queue not empty");
	assert.equal(manager.batchByTask.size, 0, "batchByTask leaked task IDs");
	assert.equal(manager.activeItems.size, 0, "activeItems leaked");
});

// 11. processQueue: 100x одновременных вызовов не превышают concurrency

test("load: processQueue called 100x simultaneously never exceeds concurrency", async () => {
	const manager = makeManagerCtx({ concurrency: 3 });
	let peak = 0;
	manager.downloadMediaTask = async (task) => {
		peak = Math.max(peak, manager.activeCount);
		await tick();
		manager.recordBatchTerminal(task.taskId, "completed");
	};
	const tasks = Array.from({ length: 100 }, (_, i) => ({
		taskId: "pq:" + i,
		source: "yandex",
		filename: i + ".mp3",
		processors: [],
	}));
	manager.enqueueMany(tasks, 1);
	for (let i = 0; i < 100; i++) manager.processQueue();
	for (let t = 0; t < 200 && manager.queue.length + manager.activeCount > 0; t++)
		await tick();
	assert.ok(peak <= 3, "peak=" + peak + " exceeded concurrency=3 under reentrant processQueue");
	assert.equal(manager.activeTrackIds.size, 0);
});

// 12. Смешанные задачи: processed slot и total concurrency

test("load: mixed processed/direct tasks — processed slot stays <= 1, total <= concurrency", async () => {
	const manager = makeManagerCtx({ concurrency: 4 });
	let peakProcessed = 0;
	let peakTotal = 0;
	manager.downloadMediaTask = async (task) => {
		peakTotal = Math.max(peakTotal, manager.activeCount);
		const isProcessed = Boolean(task.processors && task.processors.length || task.requiresMerge);
		if (isProcessed) peakProcessed = Math.max(peakProcessed, manager.activeProcessedCount);
		await tick();
		manager.recordBatchTerminal(task.taskId, "completed");
	};
	const processed = Array.from({ length: 200 }, (_, i) => ({
		taskId: "mix-proc:" + i,
		source: "yandex",
		filename: "proc-" + i + ".flac",
		processors: [{ type: "audio-tag" }],
	}));
	const direct = Array.from({ length: 200 }, (_, i) => ({
		taskId: "mix-dir:" + i,
		source: "yandex",
		filename: "dir-" + i + ".mp3",
		processors: [],
	}));
	manager.enqueueMany(processed.concat(direct), 1);
	await drain(manager, 1000);
	assert.ok(peakProcessed <= 1, "peakProcessed=" + peakProcessed + " > 1");
	assert.ok(peakTotal <= 4, "peakTotal=" + peakTotal + " > concurrency=4");
	assert.equal(manager.activeTrackIds.size, 0);
});
