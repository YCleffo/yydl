const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const timerTick = () => new Promise((resolve) => setImmediate(resolve));
const offscreenSender = { url: "chrome-extension://test/html/media-offscreen.html" };

function fixture({ offscreen = true, ignoreAckFor = null } = {}) {
	const base = path.join(__dirname, "..");
	const timers = new Map();
	let time = 0;
	let nextId = 0;
	let documentOpen = false;
	let listener;
	const source = { offscreenProcessing: true, processedTimeoutMs: 120000, extendTimeoutOnProgress: true,
		validateTaskSender: () => true };
	const sent = [];
	const terminal = [];
	const started = [];
	const tracker = {
		jobs: {},
		async queue(job) { this.jobs[job.taskId] = { state: "queued", taskId: job.taskId }; },
		async updateProgress(job, data) { Object.assign(this.jobs[job.taskId], data); },
		registerPendingFilename() {},
		async fail(job, error) {
			const tracked = this.jobs[job.taskId];
			if (tracked.state === "failed") return;
			tracked.state = "failed";
			terminal.push({ id: job.taskId, code: error.code });
		},
		async waitForCompletion(job) {
			this.jobs[job.taskId].state = "completed";
			terminal.push({ id: job.taskId, code: "completed" });
		},
		async start(job, downloadId) {
			started.push({ id: job.taskId, downloadId });
			this.jobs[job.taskId].downloadId = downloadId;
		},
	};
	const context = vm.createContext({
		URL,
		console: { error() {}, warn() {} },
		setTimeout(callback, delay) { const id = ++nextId; timers.set(id, { at: time + delay, callback }); return id; },
		clearTimeout(id) { timers.delete(id); },
		appYaCore: {
			createMediaTaskId: (job) => job.taskId,
			validateDownloadTask: (job) => job,
			jobState: { isActive: (job) => job && !["failed", "completed"].includes(job.state) },
			sources: new Map([["youtube", source]]),
		},
		mediaJobTracker: tracker,
		chrome: {
			...(offscreen && { offscreen: { createDocument: async () => { documentOpen = true; } } }),
			storage: { local: { get: async () => ({}) } },
			runtime: {
				onMessage: { addListener(callback) { listener = callback; } },
				getURL: (file) => `chrome-extension://test/${file}`,
				getContexts: async () => documentOpen ? [{}] : [],
				async sendMessage(message) {
					sent.push(message);
					if (message.action === "run" && message.job.taskId === ignoreAckFor) return new Promise(() => {});
					return { accepted: true };
				},
			},
			tabs: {
				get: async (id) => ({ id, url: "https://www.youtube.com/watch?v=abcdefghijk" }),
				sendMessage(tabId, message, respond) {
					if (message.action !== "appya.media-job-update") sent.push({ ...message, tabId, respond });
				},
			},
			downloads: { download(_options, callback) { callback(101); } },
		},
	});
	for (const file of ["js/background/dispatcher.js", "js/core/download-queue.js", "js/background/download-manager.js", "js/sites/youtube/background.js",
		"js/background/response-timeout.js", "js/background/site-offscreen.js"])
		vm.runInContext(fs.readFileSync(path.join(base, file), "utf8"), context, { filename: file });
	const manager = context.downloadManager;
	const handle = (action, data, sender = offscreenSender) => new Promise((resolve) => {
		(context.messageRouter.handle || listener)({ action, data }, sender, resolve);
	});
	const advance = async (ms) => {
		const end = time + ms;
		while (true) {
			const due = [...timers].filter(([, entry]) => entry.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
			if (!due) break;
			const [id, { at, callback }] = due;
			timers.delete(id);
			time = at;
			callback();
			await timerTick();
		}
		time = end;
	};
	const job = (taskId) => ({ taskId, source: "youtube", url: "https://r.googlevideo.com/videoplayback",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk", filename: `${taskId}.mp4`, processors: [{ type: "metadata" }] });
	const requests = (id) => sent.filter((message) => message.job?.taskId === id &&
		["run", "appya.download-via-tab"].includes(message.action));
	const result = (taskId, runId) => handle("appya.site.offscreen.result", { taskId, runId, success: true, pending: true });
	return { manager, tracker, sent, terminal, started, advance, job, requests, result, handle, timers, source, chrome: context.chrome };
}

test("lost offscreen result fails the first YouTube job, frees the queue, and cannot finish a retry", async () => {
	const f = fixture();
	assert.equal(f.manager.enqueue(f.job("A"), 1), 1);
	assert.equal(f.manager.enqueue(f.job("B"), 2), 1);
	await timerTick();
	const first = f.requests("A")[0];
	assert.ok(first);
	assert.equal(f.requests("B").length, 0);
	await f.advance(120000);
	assert.deepEqual(f.terminal, [{ id: "A", code: "SITE_DOWNLOAD_TIMEOUT" }]);
	assert.ok(f.sent.some((m) => m.action === "cancel" && m.runId === first.runId));
	assert.equal(f.requests("B").length, 1);
	await f.result("B", f.requests("B")[0].runId);
	await timerTick();
	assert.equal(f.manager.enqueue(f.job("A"), 1), 1);
	await timerTick();
	const retry = f.requests("A")[1];
	assert.notEqual(retry.runId, first.runId);
	assert.equal((await f.result("A", first.runId)).success, false);
	assert.equal((await f.handle("appya.site.offscreen.save", {
		task: f.job("A"), runId: first.runId, blobUrl: "blob:chrome-extension://test/old",
	})).success, false);
	assert.equal(f.started.length, 0);
	assert.equal((await f.handle("appya.media.progress", { task: f.job("A"), runId: first.runId, bytesReceived: 500 })).success, false);
	assert.equal(f.tracker.jobs.A.bytesReceived, undefined);
	assert.equal((await f.result("A", retry.runId)).success, true);
	await timerTick();
	assert.equal(f.manager.activeProcessedCount, 0);
	assert.equal(f.timers.size, 0);
});

test("the browser callback after a cancelled handoff cannot attach a native download to a retry", async () => {
	const f = fixture();
	let callback;
	const cancelled = [];
	f.chrome.downloads.download = (_options, done) => { callback = done; };
	f.chrome.downloads.cancel = (id) => cancelled.push(id);
	f.tracker.cancel = async (id) => {
		f.tracker.jobs[id].state = "cancelled";
		f.source.onJobTerminal(f.tracker.jobs[id]);
		return true;
	};
	f.manager.enqueue(f.job("A"), 1);
	await timerTick();
	const { runId } = f.requests("A")[0];
	const data = { task: f.job("A"), runId, blobUrl: "blob:chrome-extension://test/first" };
	const handoff = f.handle("appya.site.offscreen.save", data);
	assert.equal((await f.handle("appya.site.offscreen.save", data)).success, false);
	assert.equal(await f.manager.cancel("A"), true);
	await timerTick();
	assert.equal(f.manager.enqueue(f.job("A"), 1), 1);
	await timerTick();
	callback(123);
	assert.equal((await handoff).success, false);
	assert.deepEqual(cancelled, [123]);
	assert.equal(f.started.length, 0);
	assert.equal((await f.result("A", f.requests("A")[1].runId)).success, true);
	await timerTick();
	assert.equal(f.manager.activeCount, 0);
});

test("offscreen fetch failure falls back to one validated tab with a new run ID", async () => {
	const f = fixture();
	f.manager.enqueue(f.job("A"), 7);
	await timerTick();
	const first = f.requests("A")[0];
	await f.handle("appya.site.offscreen.result", {
		taskId: "A", runId: first.runId, success: false, code: "MEDIA_FETCH_FAILED",
	});
	await timerTick();
	const tab = f.requests("A")[1];
	assert.equal(tab.action, "appya.download-via-tab");
	assert.equal(tab.tabId, 7);
	assert.notEqual(tab.runId, first.runId);
	const progress = { task: f.job("A"), runId: tab.runId, phase: "video", bytesReceived: 99 };
	assert.equal((await f.handle("appya.media.progress", progress, { tab: { id: 8 } })).success, false);
	assert.equal((await f.handle("appya.media.progress", progress, { tab: { id: 7 } })).success, true);
	tab.respond({ success: true, pending: true });
	await timerTick();
	assert.equal(f.manager.activeCount, 0);
	assert.equal(f.timers.size, 0);
});

test("YouTube watchdog extends on forward progress, but heartbeat and repeated bytes cannot mask a stall", async () => {
	const f = fixture();
	f.manager.enqueue(f.job("video"), 1);
	await timerTick();
	const { runId } = f.requests("video")[0];
	await f.advance(110000);
	const report = (bytesReceived) => f.handle("appya.media.progress", { task: f.job("video"), runId, phase: "video", bytesReceived });
	assert.equal((await report(100)).success, true);
	await f.advance(110000);
	assert.equal(f.manager.activeProcessedCount, 1, "long download stays alive while receiving bytes");
	assert.equal((await report(100)).success, true);
	await f.handle("appya.site.offscreen.heartbeat", {});
	await f.advance(10000);
	assert.deepEqual(f.terminal, [{ id: "video", code: "SITE_DOWNLOAD_TIMEOUT" }]);
	assert.equal(f.manager.activeProcessedCount, 0);
});

test("YouTube fails a missing offscreen acceptance promptly and does not run duplicate tab work", async () => {
	const f = fixture({ ignoreAckFor: "A" });
	f.manager.enqueue(f.job("A"), 1);
	f.manager.enqueue(f.job("B"), 2);
	await timerTick();
	const first = f.requests("A")[0];
	await f.advance(8000);
	assert.deepEqual(f.terminal, [{ id: "A", code: "SITE_DOWNLOAD_TIMEOUT" }]);
	assert.ok(f.sent.some((m) => m.action === "cancel" && m.runId === first.runId));
	assert.equal(f.sent.some((m) => m.action === "appya.download-via-tab"), false);
	assert.equal(f.requests("B").length, 1);
	await f.result("B", f.requests("B")[0].runId);
	await timerTick();
	assert.equal(f.manager.activeProcessedCount, 0);
});

test("YouTube also releases the slot when processing in a tab never answers", async () => {
	const f = fixture({ offscreen: false });
	f.manager.enqueue(f.job("A"), 1);
	f.manager.enqueue(f.job("B"), 2);
	await timerTick();
	const first = f.requests("A")[0];
	assert.equal(first.action, "appya.download-via-tab");
	await f.advance(120000);
	assert.deepEqual(f.terminal, [{ id: "A", code: "SITE_DOWNLOAD_TIMEOUT" }]);
	assert.ok(f.sent.some((m) => m.action === "appya.media.cancel-tab" && m.runId === first.runId));
	const next = f.requests("B")[0];
	next.respond({ success: true, pending: true });
	await timerTick();
	assert.equal(f.manager.activeProcessedCount, 0);
});
