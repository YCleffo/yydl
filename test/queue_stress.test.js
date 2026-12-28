const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const run = (context, file) => vm.runInContext(
	fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file },
);
const tick = () => new Promise((resolve) => setImmediate(resolve));

function makeManager({ concurrency = 4, tracker, sources, log = console }) {
	const context = vm.createContext({
		Date, Math, console: log, setTimeout, clearTimeout,
		appYaCore: {
			validateDownloadTask: (task) => task,
			createMediaTaskId: (task) => task.taskId,
			sources,
		},
		mediaJobTracker: tracker,
		chrome: {
			action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
			storage: { local: { get: async () => ({ app_setting: { downlodadCount: concurrency } }) } },
		},
	});
	run(context, "js/core/download-queue.js");
	run(context, "js/background/download-manager.js");
	return context.downloadManager;
}

async function drain(manager, maxTicks) {
	for (let i = 0; i < maxTicks && manager.queue.length + manager.activeCount; i++)
		await tick();
	assert.equal(manager.queue.length + manager.activeCount, 0, "queue did not drain");
}

test("1024 downloads from 32 tabs drain with bounded total and processed concurrency", async () => {
	const jobs = new Map();
	const tracker = {
		jobs: {},
		async queue(task) { jobs.set(task.taskId, "queued"); },
		async updateProgress() {},
		async fail(task) { jobs.set(task.taskId, "failed"); manager.recordBatchTerminal(task.taskId, "failed"); },
	};
	const sources = new Map([
		["yandex", { resolveRequest: async (task) => ({ ...task, deferred: false, processors: [{ type: "audio-tag" }] }) }],
		["youtube", {}], ["instagram", {}],
	]);
	const manager = makeManager({ concurrency: 4, tracker, sources });
	let processedActive = 0;
	let peakProcessed = 0;
	let peakTotal = 0;
	const started = new Set();
	const startingTabs = new Set();
	manager.downloadMediaTask = async (task, tabId) => {
		assert.equal(jobs.get(task.taskId), "queued");
		assert.equal(started.has(task.taskId), false, "a task started twice");
		started.add(task.taskId);
		startingTabs.add(tabId);
		const processed = Boolean(task.requiresMerge || task.processors?.length);
		if (processed) processedActive++;
		peakProcessed = Math.max(peakProcessed, processedActive);
		peakTotal = Math.max(peakTotal, manager.activeCount);
		await tick();
		if (processed) processedActive--;
		jobs.set(task.taskId, "completed");
		manager.recordBatchTerminal(task.taskId, "completed");
	};
	const groups = [
		{ source: "yandex", count: 512, deferred: true },
		{ source: "youtube", count: 256, requiresMerge: true },
		{ source: "instagram", count: 128, processors: [{ type: "metadata" }] },
		{ source: "instagram", count: 128 },
	];
	const batches = [];
	for (const [groupIndex, group] of groups.entries()) {
		for (let tab = 0; tab < 8; tab++) {
			const tasks = Array.from({ length: group.count / 8 }, (_, index) => ({
				taskId: `${groupIndex}:${tab}:${index}`, source: group.source,
				filename: `${groupIndex}-${tab}-${index}.bin`, processors: group.processors || [],
				deferred: Boolean(group.deferred), requiresMerge: Boolean(group.requiresMerge),
			}));
			const batch = manager.enqueueMany(tasks, groupIndex * 8 + tab + 1);
			assert.equal(batch.accepted, tasks.length);
			batches.push(batch);
		}
	}
	assert.equal((await manager.getQueueSnapshot()).length, 1024);
	assert.equal(manager.enqueue({ taskId: "0:0:0", source: "yandex", deferred: true }, 99), 0);
	await tick();
	assert.ok(manager.queue.length > 0);
	assert.ok(started.has("3:0:0"), "direct downloads start while a processed album is waiting");
	await drain(manager, 1200);
	assert.equal(started.size, 1024);
	assert.equal(startingTabs.size, 32);
	assert.equal([...jobs.values()].filter((state) => state === "completed").length, 1024);
	assert.equal(peakProcessed, 1);
	assert.ok(peakTotal <= 4);
	for (const batch of batches) {
		const summary = manager.getBatch(batch.batchId);
		assert.equal(summary.completed, batch.accepted);
		assert.equal(summary.pending, 0);
	}
	assert.equal(manager.activeTrackIds.size, 0);
});

test("512 queued album tracks survive tab closure and terminal history trimming", async () => {
	const sources = new Map([[
		"yandex", { survivesTabClose: true },
	]]);
	const context = vm.createContext({
		Date, URL, setTimeout, clearTimeout, console,
		appYaCore: { createMediaTaskId: (task) => task.taskId, sources },
		chrome: { storage: { session: { remove: async () => {} }, local: { get: async () => ({}) } } },
	});
	run(context, "js/core/job-state.js");
	run(context, "js/background/media-jobs.js");
	const tracker = context.mediaJobTracker;
	const tasks = Array.from({ length: 512 }, (_, index) => ({
		taskId: `album:${index}`, source: "yandex", entityId: "album",
		itemId: String(index), kind: "audio", filename: `${index}.flac`,
	}));
	await Promise.all(tasks.map((task) => tracker.queue(task, 5)));
	assert.equal(Object.keys(tracker.jobs).length, 512);
	await tracker.interruptTab(5);
	assert.equal(Object.values(tracker.jobs).filter(context.appYaCore.jobState.isActive).length, 512);
	for (const task of tasks.slice(0, 96)) {
		const job = tracker.jobs[task.taskId];
		Object.assign(job, context.appYaCore.jobState.advance(job, "completed"));
		await tracker.commit(job);
		await tracker.finish(job);
	}
	assert.equal(Object.values(tracker.jobs).filter(context.appYaCore.jobState.isActive).length, 416);
	assert.equal(Object.values(tracker.jobs).filter(context.appYaCore.jobState.isTerminal).length, 40);
	assert.ok(tasks.slice(96).every((task) => tracker.jobs[task.taskId]?.state === "queued"));
});

test("cancelling 200 queued tracks releases their IDs and a later gallery drains after a failure", async () => {
	const jobs = new Map();
	let manager;
	const tracker = {
		async queue(task) { jobs.set(task.taskId, "queued"); },
		async updateProgress() {},
		async cancel(taskId) {
			if (jobs.get(taskId) !== "queued") return false;
			jobs.set(taskId, "cancelled");
			manager.recordBatchTerminal(taskId, "cancelled");
			return true;
		},
		async fail(task) {
			jobs.set(task.taskId, "failed");
			manager.recordBatchTerminal(task.taskId, "failed");
		},
	};
	manager = makeManager({ concurrency: 3, tracker, sources: new Map([
		["yandex", {}], ["instagram", {}],
	]), log: { ...console, error() {} } });
	let releaseActive;
	let firstAttempt = true;
	manager.downloadMediaTask = async (task) => {
		if (task.taskId === "album:0" && firstAttempt) {
			firstAttempt = false;
			await new Promise((resolve) => { releaseActive = resolve; });
		}
		else if (task.taskId === "gallery:3") throw new Error("simulated network failure");
		else await tick();
		if (jobs.get(task.taskId) === "queued") {
			jobs.set(task.taskId, "completed");
			manager.recordBatchTerminal(task.taskId, "completed");
		}
	};
	const album = Array.from({ length: 200 }, (_, index) => ({
		taskId: `album:${index}`, source: "yandex", processors: [{ type: "audio-tag" }],
		filename: `${index}.flac`,
	}));
	const first = manager.enqueueMany(album, 7);
	await tick();
	assert.equal(typeof releaseActive, "function");
	const cancelled = await manager.cancelBatch(first.batchId);
	assert.equal(cancelled.cancelled, 200);
	assert.equal(cancelled.pending, 0);
	const gallery = Array.from({ length: 16 }, (_, index) => ({
		taskId: `gallery:${index}`, source: "instagram", filename: `${index}.jpg`,
	}));
	const second = manager.enqueueMany(gallery, 19);
	releaseActive();
	await drain(manager, 100);
	assert.equal(manager.getBatch(second.batchId).completed, 15);
	assert.equal(manager.getBatch(second.batchId).failed, 1);
	assert.equal(manager.getBatch(second.batchId).pending, 0);
	assert.equal(manager.activeTrackIds.size, 0);
	assert.equal(manager.enqueue(album[0], 7), 1, "cancelled task can be queued again");
	await drain(manager, 10);
});
