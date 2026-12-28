const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const run = (context, file) =>
	vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
		filename: file,
	});

test("collection uses one generic batch request in item order", async () => {
	const sent = [];
	const core = {
		downloadPlanner: {
			plan({ item }) {
				return { itemId: item.id };
			},
		},
		jobState: { merge: (_previous, incoming) => incoming },
	};
	const context = vm.createContext({
		appYaCore: core,
		chrome: {
			runtime: {
				sendMessage: async (message) => {
					sent.push(message);
					return {
						success: true,
						accepted: message.data.plans.length,
						failed: 0,
					};
				},
			},
		},
	});
	run(context, "js/core/media-session.js");
	run(context, "js/extension/content-client.js");
	const session = core.createMediaSession({ source: "instagram" });
	const result = await session.downloadMany({ id: "post", items: [] }, [
		{ id: "first" },
		{ id: "second" },
		{ id: "third" },
	]);
	assert.equal(result.accepted, 3);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].action, "appya.media.download-many");
	assert.deepEqual(
		Array.from(sent[0].data.plans, (plan) => plan.itemId),
		["first", "second", "third"],
	);
});

test("batch submissions reject an empty acknowledgement and do not start a poll", async () => {
	const context = vm.createContext({});
	run(context, "js/core/media-session.js");
	const session = context.appYaCore.createMediaSession({
		source: "fixture",
		transport: async () => ({ success: true, accepted: 0, failed: 2 }),
	});
	await assert.rejects(session.enqueuePlans([{ id: 1 }, { id: 2 }]), /Не удалось добавить/);
	assert.equal(session.getJob(), null);
});

test("batch dispatcher validates each task and enqueues through the one manager", () => {
	const queued = [];
	const context = vm.createContext({
		appYaCore: {
			validateDownloadTask: (task) => (task.valid ? task : null),
			sources: { get: () => ({ validateTaskSender: () => true }) },
		},
		downloadManager: {
			enqueueMany(plans, tabId) {
				queued.push({ plans, tabId });
				return { accepted: plans.length, rejected: 0 };
			},
		},
	});
	run(context, "js/background/dispatcher.js");
	let response;
	context.messageRouter.handle(
		{
			action: "appya.media.download-many",
			data: {
				plans: [
					{ itemId: "a", valid: true },
					{ itemId: "b", valid: false },
					{ itemId: "c", valid: true },
				],
			},
		},
		{ tab: { id: 8 } },
		(result) => {
			response = result;
		},
	);
	assert.equal(queued.length, 1);
	assert.equal(queued[0].tabId, 8);
	assert.deepEqual(
		Array.from(queued[0].plans, (plan) => plan.itemId),
		["a", "c"],
	);
	assert.equal(response.accepted, 2);
	assert.equal(response.failed, 1);
});

test("generic batch tracks partial success and cancels only unfinished children", async () => {
	const context = vm.createContext({
		Date,
		Math,
		console,
		setTimeout: () => 1,
		appYaCore: {
			createMediaTaskId: (task) =>
				`media:fixture:${task.itemId}:image:original`,
		},
	});
	run(context, "js/core/download-queue.js");
	run(context, "js/background/download-manager.js");
	const manager = context.downloadManager;
	manager.enqueue = (task) => (task.itemId === "duplicate" ? 0 : 1);
	const batch = manager.enqueueMany(
		[
			{ itemId: "one" },
			{ itemId: "two" },
			{ itemId: "duplicate" },
			{ itemId: "three" },
		],
		7,
	);
	assert.equal(batch.accepted, 3);
	assert.equal(batch.rejected, 1);
	manager.recordBatchTerminal(
		"media:fixture:one:image:original",
		"completed",
	);
	manager.recordBatchTerminal(
		"media:fixture:two:image:original",
		"interrupted",
	);
	assert.equal(manager.getBatch(batch.batchId).completed, 1);
	assert.equal(manager.getBatch(batch.batchId).failed, 1);
	assert.equal(manager.getBatch(batch.batchId).pending, 1);
	const cancelled = [];
	manager.cancel = async (id) => {
		cancelled.push(id);
		manager.recordBatchTerminal(id, "cancelled");
		return true;
	};
	const final = await manager.cancelBatch(batch.batchId);
	assert.deepEqual(cancelled, ["media:fixture:three:image:original"]);
	assert.equal(final.cancelled, 1);
	assert.equal(final.pending, 0);
});

test("large processed jobs use one memory slot while direct browser downloads continue", async () => {
	const started = [];
	const releases = new Map();
	const context = vm.createContext({
		Date,
		Math,
		console,
		setTimeout,
		appYaCore: {
			validateDownloadTask: (task) => task,
			createMediaTaskId: (task) => task.itemId,
		},
		mediaJobTracker: { queue: async () => {}, fail: async () => {} },
		chrome: {
			storage: {
				local: {
					get: async () => ({ app_setting: { downlodadCount: 4 } }),
				},
			},
		},
	});
	run(context, "js/core/download-queue.js");
	run(context, "js/background/download-manager.js");
	const manager = context.downloadManager;
	manager.downloadMediaTask = (task) =>
		new Promise((resolve) => {
			started.push(task.itemId);
			releases.set(task.itemId, resolve);
		});
	manager.enqueue(
		{ itemId: "processed-1", processors: [{ type: "audio-tag" }] },
		7,
	);
	manager.enqueue(
		{ itemId: "processed-2", processors: [{ type: "audio-tag" }] },
		7,
	);
	manager.enqueue({ itemId: "direct", processors: [] }, 7);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(started, ["processed-1", "direct"]);
	releases.get("processed-1")();
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(started, ["processed-1", "direct", "processed-2"]);
	releases.get("processed-2")();
	releases.get("direct")();
});
