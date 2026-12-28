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

test("music album and Instagram gallery share bounded queue across tabs", async () => {
	const started = [];
	const folders = [];
	const releases = new Map();
	let activeProcessed = 0;
	let peakProcessed = 0;
	let peakTotal = 0;
	const tracker = {
		jobs: {}, queue: async (task) => { tracker.jobs[task.taskId] = {
			taskId: task.taskId, title: task.taskId, state: "queued", phase: "queued",
		}; },
		updateProgress: async () => {}, fail: async () => {},
	};
	const context = vm.createContext({
		Date, Math, console, setTimeout,
		appYaCore: {
			validateDownloadTask: (task) => task,
			createMediaTaskId: (task) => task.taskId,
			sources: new Map([["yandex", { resolveRequest: async (task, _tab, settings) => {
				folders.push(settings.downloadFolder);
				return { ...task, deferred: false, processors: [{ type: "audio-tag" }] };
			} }], ["instagram", {}]]),
		},
		mediaJobTracker: tracker,
		chrome: { action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
			storage: { local: { get: async () => ({ app_setting: { downlodadCount: 4, downloadFolder: "first" } }) } } },
	});
	run(context, "js/core/download-queue.js");
	run(context, "js/background/download-manager.js");
	const manager = context.downloadManager;
	manager.downloadMediaTask = (task, tabId) => new Promise((resolve) => {
		started.push({ id: task.taskId, tabId });
		if (task.processors?.length) activeProcessed++;
		peakProcessed = Math.max(peakProcessed, activeProcessed);
		peakTotal = Math.max(peakTotal, manager.activeCount);
		releases.set(task.taskId, () => {
			if (task.processors?.length) activeProcessed--;
			resolve();
		});
	});
	const album = Array.from({ length: 72 }, (_, i) => ({
		taskId: `yandex:${i}`, source: "yandex", deferred: true, processors: [],
		filename: `${i}.flac`,
	}));
	const gallery = Array.from({ length: 6 }, (_, i) => ({
		taskId: `instagram:${i}`, source: "instagram", processors: [], filename: `${i}.jpg`,
	}));
	const batch = manager.enqueueMany(album, 11);
	assert.equal(batch.accepted, 72);
	assert.equal(manager.enqueueMany(gallery, 22).accepted, 6);
	await tick();
	await tick();
	manager.cachedSettings = { downloadFolder: "second", downlodadCount: 4 };
	assert.equal(Object.keys(tracker.jobs).length, 78);
	assert.equal(peakProcessed, 1);
	assert.ok(peakTotal <= 4);
	assert.equal(manager.hasPendingSource("yandex"), true);
	assert.equal(manager.hasPendingSource("soundcloud"), false);
	assert.ok(started.some((item) => item.id.startsWith("instagram:")), "gallery is not blocked behind the album");
	assert.equal((await manager.getQueueSnapshot()).length, 78);
	for (let round = 0; round < 100 && manager.activeCount + manager.queue.length; round++) {
		for (const release of releases.values()) release();
		releases.clear();
		await tick();
		await tick();
	}
	assert.equal(manager.activeCount + manager.queue.length, 0);
	assert.deepEqual(folders, Array(72).fill("first"));
	assert.equal(manager.hasPendingSource("yandex"), false);
	assert.equal(peakProcessed, 1);
	assert.ok(peakTotal <= 4);
});

test("Yandex resolver uses a temporary inactive site tab after original navigation", async () => {
	const source = { matchesLocation: (url) => url.hostname === "music.yandex.ru" };
	const created = [];
	const removed = [];
	let requests = 0;
	const context = vm.createContext({
		clearTimeout: clearImmediate,
		console, Date, URL, setTimeout: (callback) => setImmediate(callback),
		appYaCore: {
			sources: new Map([["yandex", source]]),
			buildMediaFolder: () => "music/album",
			downloadPlanner: { plan: ({ entity, item }) => ({
				source: "yandex", title: entity.title, itemId: item.id,
				url: item.representations[0].url,
			}) },
		},
		chrome: { tabs: {
			get: async (id) => ({ id, url: id === 7 ? "https://www.youtube.com/" : "https://music.yandex.ru/" }),
			query: async () => [],
			create: async (options) => { created.push(options); return { id: 99 }; },
			remove: async (id) => { removed.push(id); },
			sendMessage: async () => {
				if (++requests === 1) throw new Error("Content script is loading");
				return { success: true, result: {
					codec: "flac", download: "https://cdn.music.yandex.net/track.flac",
					coverUrl: "https://avatars.yandex.net/cover",
					trackinfo: { title: "Track", artists: [{ name: "Artist" }], albums: [{ title: "Album" }] },
				} };
			},
		} },
	});
	run(context, "js/sites/yandex/download-common.js");
	run(context, "js/background/response-timeout.js");
	run(context, "js/sites/yandex/background.js");
	const plan = await source.resolveRequest({
		resolverData: { trackId: "123", playlistName: "Album" },
		pageUrl: "https://music.yandex.ru/track/123", formatId: "default",
	}, 7, {});
	assert.equal(plan.url, "https://cdn.music.yandex.net/track.flac");
	assert.equal(created.length, 1);
	assert.equal(created[0].active, false);
	assert.equal(requests, 2);
	context.downloadManager = { hasPendingSource: (id) => id === "yandex" };
	source.closeIdleResolverTab();
	await tick();
	assert.deepEqual(removed, []);
	context.downloadManager.hasPendingSource = () => false;
	source.closeIdleResolverTab();
	await tick();
	assert.deepEqual(removed, [99]);
});

test("overlapping albums keep the first destination until cancellation releases the shared track", async () => {
	const updates = [];
	const context = vm.createContext({
		URL, console, setTimeout, clearTimeout,
		chrome: { tabs: { sendMessage: (id, message) => updates.push([id, message]) } },
	});
	for (const file of [
		"js/core/sources.js", "js/generated/source-catalog.js", "js/core/url-policy.js", "js/core/media.js",
		"js/core/download-planner.js", "js/sites/yandex/media.js", "js/core/download-queue.js",
		"js/background/download-manager.js",
	]) run(context, file);
	const manager = context.downloadManager;
	manager.processQueue = () => {};
	let generation = 0;
	let acknowledge;
	context.mediaJobTracker = {
		reserveGeneration: () => ++generation,
		queue: async () => {},
		cancel: async (id, version) => {
			await new Promise((resolve) => { acknowledge = resolve; });
			manager.recordBatchTerminal(id, "cancelled", version);
			return true;
		},
	};
	const plan = (album) => context.appYaCore.downloadPlanner.defer({
		source: "yandex", entityId: "123", pageUrl: "https://music.yandex.ru/track/123",
		resolverData: { trackId: "123", playlistName: "album/" + album },
	});
	const first = manager.enqueueMany([plan("First")], 11);
	assert.equal(first.accepted, 1);
	const overlap = manager.enqueueMany([plan("Second")], 12);
	assert.equal(overlap.accepted, 0);
	assert.equal(overlap.duplicates, 1);
	assert.equal(manager.queue[0].request.resolverData.playlistName, "album/First");
	const cancellation = manager.cancelBatch(first.batchId);
	await tick();
	assert.equal(manager.enqueueMany([plan("Second")], 12).accepted, 0);
	acknowledge();
	assert.equal((await cancellation).cancelled, 1);
	assert.equal(updates[0][0], 11);
	assert.equal(updates[0][1].batch.status, "cancelled");
	const retry = manager.enqueueMany([plan("Second")], 12);
	assert.equal(retry.accepted, 1);
	const taskId = manager.queue[0].taskId;
	manager.recordBatchTerminal(taskId, "completed", 1);
	assert.equal(manager.getBatch(retry.batchId).pending, 1);
	manager.recordBatchTerminal(taskId, "completed", 2);
	assert.equal(manager.getBatch(retry.batchId).completed, 1);
	assert.equal(updates[1][0], 12);
});

test("site offscreen processor accepts music and Instagram jobs from separate tabs", async () => {
	const sources = new Map([
		["yandex", { offscreenProcessing: true }], ["instagram", { offscreenProcessing: true }],
		["youtube", { offscreenProcessing: true }], ["soundcloud", { offscreenProcessing: true }],
	]);
	const handlers = new Map();
	let created = 0;
	let tabMessages = 0;
	let documentExists = false;
	const requests = [];
	const context = vm.createContext({
		console, setTimeout, clearTimeout,
		appYaCore: { sources, createMediaTaskId: (task) => task.taskId },
		chrome: {
			runtime: {
				getURL: (value) => `chrome-extension://test/${value}`,
				getContexts: async () => documentExists ? [{}] : [],
				sendMessage: async (message) => { requests.push(message); return { success: true, accepted: true }; },
			},
			offscreen: { createDocument: async () => { created++; documentExists = true; } },
			tabs: { sendMessage() { tabMessages++; } },
		},
		messageRouter: { register(action, handler) { handlers.set(action, handler); } },
	});
	run(context, "js/background/response-timeout.js");
	run(context, "js/background/site-offscreen.js");
	const music = sources.get("yandex").dispatchProcessed({ taskId: "music" }, 11);
	const image = sources.get("instagram").dispatchProcessed({ taskId: "instagram" }, 22);
	const video = sources.get("youtube").dispatchProcessed({ taskId: "video" }, 33);
	const audio = sources.get("soundcloud").dispatchProcessed({ taskId: "audio" }, 44);
	await tick();
	const result = handlers.get("appya.site.offscreen.result");
	result({ data: { taskId: "music", runId: requests.find((m) => m.job.taskId === "music").runId, success: true, pending: true } },
		{ url: "chrome-extension://test/html/media-offscreen.html" }, () => {});
	result({ data: { taskId: "instagram", runId: requests.find((m) => m.job.taskId === "instagram").runId, success: true, pending: true } },
		{ url: "chrome-extension://test/html/media-offscreen.html" }, () => {});
	for (const taskId of ["video", "audio"]) {
		const runId = requests.find((message) => message.job.taskId === taskId).runId;
		result({ data: { taskId, runId, success: true, pending: true } },
			{ url: "chrome-extension://test/html/media-offscreen.html" }, () => {});
	}
	assert.equal((await video).pending, true);
	assert.equal((await audio).pending, true);
	assert.equal((await music).pending, true);
	assert.equal((await image).pending, true);
	assert.equal(created, 1);
	assert.equal(tabMessages, 0);
	assert.equal(sources.get("yandex").survivesTabClose, true);
	assert.equal(sources.get("instagram").survivesTabClose, true);
});

test("a lost offscreen reply releases the queue and cannot be accepted for a retry", async () => {
	const requests = [];
	const failed = [];
	const completed = [];
	const handlers = new Map();
	const source = { offscreenProcessing: true, processedTimeoutMs: 80 };
	const core = { sources: new Map([["yandex", source]]),
		createMediaTaskId: (job) => job.taskId, validateDownloadTask: (job) => job };
	const sender = { url: "chrome-extension://test/html/media-offscreen.html" };
	const deliver = (taskId, runId) => {
		let accepted;
		handlers.get("appya.site.offscreen.result")({ data: { taskId, runId, success: true, pending: true } },
			sender, (result) => { accepted = result.success; });
		return accepted;
	};
	const context = vm.createContext({ console: { error() {} }, setTimeout, clearTimeout,
		appYaCore: core,
		mediaJobTracker: {
			queue: async () => {}, updateProgress: async () => {}, registerPendingFilename() {},
			fail: async (job, error) => { failed.push([job.taskId, error.code]); },
			waitForCompletion: async (job) => { completed.push(job.taskId); },
		},
		chrome: { offscreen: { createDocument: async () => {} }, storage: { local: { get: async () => ({}) } },
			runtime: { getURL: (file) => `chrome-extension://test/${file}`,
				sendMessage: async (message) => { requests.push(message); return { accepted: true }; } },
		},
		messageRouter: { register(action, handler) { handlers.set(action, handler); } },
	});
	run(context, "js/core/download-queue.js");
	for (const file of ["download-manager.js", "response-timeout.js", "site-offscreen.js"]) run(context, `js/background/${file}`);
	const manager = context.downloadManager;
	const task = (taskId) => ({ taskId, source: "yandex", processors: [{ type: "audio-tag" }] });
	manager.enqueue(task("B"), 1);
	manager.enqueue(task("C"), 1);
	for (let i = 0; i < 100 && !requests.some((m) => m.job?.taskId === "C"); i++)
		await new Promise((resolve) => setTimeout(resolve, 2));
	const b = requests.find((m) => m.job?.taskId === "B");
	const c = requests.find((m) => m.job?.taskId === "C");
	assert.ok(c, "C entered the processor after B stalled");
	assert.ok(requests.some((m) => m.action === "cancel" && m.runId === b.runId));
	assert.deepEqual(failed, [["B", "SITE_DOWNLOAD_TIMEOUT"]]);
	assert.equal(deliver("C", c.runId), true);
	await tick();
	assert.deepEqual(completed, ["C"]);
	manager.enqueue(task("B"), 1);
	await tick();
	const retry = requests.filter((m) => m.job?.taskId === "B").at(-1);
	assert.notEqual(retry.runId, b.runId);
	assert.equal(deliver("B", b.runId), false);
	assert.equal(deliver("B", retry.runId), true);
	await tick();
	assert.equal(manager.activeCount, 0);
});

test("offscreen save registers the resolved filename before Chrome chooses it", async () => {
	const handlers = new Map();
	const calls = [];
	const task = { taskId: "music:1", source: "yandex", filename: "music/txmy, Ariel - Ethereal.mp3" };
	let runId;
	const context = vm.createContext({
		setTimeout, clearTimeout,
		appYaCore: {
			validateDownloadTask: (value) => value,
			createMediaTaskId: (value) => value.taskId,
			sources: new Map([["yandex", { offscreenProcessing: true }]]),
			jobState: { isActive: () => true },
		},
		mediaJobTracker: {
			jobs: { "music:1": { tabId: 1, filename: "1.mp3" } },
			registerPendingFilename(url, filename, id) { calls.push([url, filename, id]); },
			start() { return Promise.resolve(); },
		},
		chrome: {
			runtime: {
				getURL: (value) => `chrome-extension://test/${value}`,
				sendMessage: async (m) => { runId = m.runId; return { accepted: true }; },
			},
			offscreen: { createDocument() {} },
			downloads: {
				download(options, callback) {
					assert.equal(calls.length, 1);
					assert.equal(calls[0][1], task.filename);
					assert.equal(options.filename, task.filename);
					callback(23);
				},
			},
		},
		messageRouter: { register(action, handler) { handlers.set(action, handler); } },
	});
	run(context, "js/core/download-queue.js");
	run(context, "js/background/download-manager.js");
	run(context, "js/background/response-timeout.js");
	run(context, "js/background/site-offscreen.js");
	const running = context.appYaCore.sources.get("yandex").dispatchProcessed(task, 1);
	await tick();
	let response;
	handlers.get("appya.site.offscreen.save")(
		{ data: { task, runId, blobUrl: "blob:chrome-extension://test/track" } },
		{ url: "chrome-extension://test/html/media-offscreen.html" },
		(value) => { response = value; },
	);
	await tick();
	assert.equal(response.success, true);
	handlers.get("appya.site.offscreen.result")({ data: { taskId: task.taskId, runId, success: true, pending: true } },
		{ url: "chrome-extension://test/html/media-offscreen.html" }, () => {});
	assert.equal((await running).success, true);
});

test("cancelling an old offscreen handoff cannot remove or release the retry's Blob", async () => {
	const listeners = [];
	const revoked = [];
	const replies = new Map();
	const results = [];
	const task = { taskId: "same", source: "yandex", processors: [{ type: "audio-tag" }] };
	let serial = 0;
	const context = vm.createContext({
		AbortController, Blob, setInterval, clearInterval,
		URL: { createObjectURL: () => "blob:" + ++serial, revokeObjectURL: (url) => revoked.push(url) },
		appYaCore: {
			sources: new Map([["yandex", { offscreenProcessing: true }]]),
			createMediaTaskId: (job) => job.taskId,
			validateDownloadTask: (job) => job,
			jobState: { isTerminal: (job) => job.state === "completed" },
			executeTabDownload: (job, options) => options.saveOutput(new Uint8Array([1]), { task: job }),
		},
		chrome: { runtime: {
			onMessage: { addListener: (listener) => listeners.push(listener) },
			async sendMessage(message) {
				if (message.action === "appya.site.offscreen.save")
					return new Promise((resolve) => replies.set(message.data.runId, resolve));
				results.push(message.data);
				return { success: true };
			},
		} },
	});
	run(context, "js/extension/download-output.js");
	run(context, "js/background/site-offscreen-document.js");
	const send = (message) => {
		let response;
		for (const listener of listeners) listener(message, {}, (value) => { response = value; });
		return response;
	};
	const command = (action, runId) => send({ target: "appya.site.offscreen", action, runId, job: task, taskId: task.taskId });
	const finish = (processingRunId) => send({
		action: "appya.media-job-update", job: { taskId: task.taskId, state: "completed", processingRunId },
	});
	assert.equal(command("run", "old").accepted, true);
	assert.equal(command("cancel", "old").success, true);
	assert.equal(command("run", "new").accepted, true);
	replies.get("old")({ success: false });
	await tick();
	finish("old");
	assert.deepEqual(revoked, ["blob:1"]);
	assert.equal(command("run", "third").success, false);
	replies.get("new")({ success: true });
	await tick();
	assert.deepEqual(results.map((result) => result.runId), ["new"]);
	assert.deepEqual(revoked, ["blob:1"]);
	finish("new");
	assert.deepEqual(revoked, ["blob:1", "blob:2"]);
});

test("site offscreen document saves a tagged track and keeps its Blob until Chrome finishes", async () => {
	const listeners = [];
	const revoked = [];
	const messages = [];
	const task = { taskId: "music:1", source: "yandex", processors: [{ type: "audio-tag" }],
		filename: "Album/01.flac" };
	const context = vm.createContext({
		AbortController, Blob, DOMException, setInterval, clearInterval,
		URL: {
			createObjectURL: () => "blob:chrome-extension://test/track",
			revokeObjectURL: (value) => revoked.push(value),
		},
		appYaCore: {
			validateDownloadTask: (value) => value,
			createMediaTaskId: (value) => value.taskId,
			sources: new Map([["yandex", { offscreenProcessing: true, fetchCredentials: "include" }]]),
			jobState: { isTerminal: (job) => job?.state === "completed" },
			async executeTabDownload(job, options) {
				assert.equal(options.fetchCredentials, "include");
				return options.saveOutput(new Uint8Array([1, 2, 3]), {
					task: job, filename: job.filename, mimeType: "audio/flac", signal: options.signal,
				});
			},
		},
		chrome: { runtime: {
			onMessage: { addListener: (listener) => listeners.push(listener) },
			sendMessage: async (message) => {
				messages.push(message);
				return { success: true };
			},
		} },
	});
	run(context, "js/extension/download-output.js");
	run(context, "js/background/site-offscreen-document.js");
	let accepted;
	for (const listener of listeners) {
		listener({ target: "appya.site.offscreen", action: "run", job: task, runId: "run-1" }, {},
			(value) => { accepted = value; });
	}
	assert.equal(accepted.accepted, true);
	await tick();
	assert.equal(messages.find((message) => message.action === "appya.site.offscreen.save").data.filename,
		"Album/01.flac");
	assert.equal(messages.find((message) => message.action === "appya.site.offscreen.result").data.pending,
		true);
	assert.deepEqual(revoked, []);
	for (const listener of listeners) {
		listener({ action: "appya.media-job-update", job: { taskId: task.taskId, processingRunId: "run-1", state: "completed" } },
			{}, () => {});
	}
	assert.deepEqual(revoked, ["blob:chrome-extension://test/track"]);
});
