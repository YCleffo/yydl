const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const managerSource = ["js/core/download-queue.js", "js/background/download-manager.js"]
	.map((file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8")).join("\n");
const deferred = () => {
	let resolve;
	let reject;
	const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("YouTube work from two tabs shares one processed slot without tab messages", async () => {
	const started = [];
	const transport = new Map();
	const completion = new Map();
	let tabMessages = 0;
	const source = {
		survivesTabClose: true,
		dispatchProcessed(task, tabId) {
			started.push({ taskId: task.taskId, tabId });
			return transport.get(task.taskId).promise;
		},
	};
	const context = vm.createContext({
		console,
		setTimeout,
		clearTimeout,
		chrome: {
			action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
			storage: { local: { get: async () => ({ app_setting: { downlodadCount: 4 } }) } },
			tabs: { sendMessage() { tabMessages++; throw new Error("tab is gone"); } },
		},
		appYaCore: {
			validateDownloadTask: (task) => task,
			createMediaTaskId: (task) => task.taskId,
			sources: new Map([["youtube", source]]),
		},
		mediaJobTracker: {
			queue: async () => {},
			updateProgress: async () => {},
			registerPendingFilename() {},
			waitForCompletion(task) { return completion.get(task.taskId).promise; },
			fail: async () => { throw new Error("unexpected task failure"); },
		},
	});
	vm.runInContext(managerSource, context);
	const manager = context.downloadManager;
	const first = { taskId: "media:youtube:first", source: "youtube", url: "https://example.test/a", filename: "a.mp4", requiresMerge: true, audioUrl: "https://example.test/aa", processors: [] };
	const second = { ...first, taskId: "media:youtube:second", url: "https://example.test/b", filename: "b.mp4" };
	for (const task of [first, second]) {
		transport.set(task.taskId, deferred());
		completion.set(task.taskId, deferred());
	}
	assert.equal(manager.enqueue(first, 101), 1);
	assert.equal(manager.enqueue(second, 202), 1);
	await tick();
	await tick();
	assert.deepEqual(started, [{ taskId: first.taskId, tabId: 101 }]);
	assert.equal(manager.queue.length, 1);
	assert.equal(tabMessages, 0);
	const snapshot = await manager.getQueueSnapshot();
	assert.deepEqual(Array.from(snapshot, (job) => job.taskId), [first.taskId, second.taskId]);
	assert.equal(snapshot[1].state, "queued");
	assert.equal(JSON.stringify(snapshot).includes("example.test"), false);

	// The processor and queue have no dependency on a tab message after acceptance.
	transport.get(first.taskId).resolve({ success: true, pending: true });
	await tick();
	assert.equal(started.length, 1, "second download waits for the browser to finish saving the first");
	completion.get(first.taskId).resolve({ state: "completed" });
	await tick();
	await tick();
	assert.deepEqual(started, [
		{ taskId: first.taskId, tabId: 101 },
		{ taskId: second.taskId, tabId: 202 },
	]);
	transport.get(second.taskId).resolve({ success: true, pending: true });
	completion.get(second.taskId).resolve({ state: "completed" });
	await tick();
	await tick();
	assert.equal(manager.activeCount, 0);
	assert.equal(manager.queue.length, 0);
	assert.equal(tabMessages, 0);
});

test("YouTube adapter creates one offscreen worker for tabs opened together", async () => {
	let created = 0;
	let tabMessages = 0;
	let documentExists = false;
	const runIds = new Map();
	const handlers = new Map();
	const source = { offscreenProcessing: true };
	const context = vm.createContext({
		console,
		setTimeout,
		clearTimeout,
		URL,
		chrome: {
			runtime: {
				getURL: (file) => `chrome-extension://test/${file}`,
				getContexts: async () => documentExists ? [{}] : [],
				sendMessage: async (message) => {
					if (message.job) runIds.set(message.job.taskId, message.runId);
					return { success: true, accepted: true };
				},
			},
			offscreen: {
				async createDocument() { created++; documentExists = true; },
			},
			tabs: { sendMessage() { tabMessages++; } },
		},
		appYaCore: {
			sources: new Map([["youtube", source]]),
			createMediaTaskId: (task) => task.taskId,
		},
		messageRouter: { register(actions, handler) {
			for (const action of Array.isArray(actions) ? actions : [actions]) handlers.set(action, handler);
		} },
	});
	const adapterSource = fs.readFileSync(path.join(__dirname, "../js/sites/youtube/background.js"), "utf8");
	vm.runInContext(adapterSource, context);
	for (const file of ["response-timeout.js", "site-offscreen.js"])
		vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/background", file), "utf8"), context);
	const pendingA = source.dispatchProcessed({ taskId: "a" }, 101);
	const pendingB = source.dispatchProcessed({ taskId: "b" }, 202);
	await tick();
	const resultHandler = handlers.get("appya.site.offscreen.result");
	resultHandler({ data: { taskId: "a", runId: runIds.get("a"), success: true, pending: true } },
		{ url: "chrome-extension://test/html/media-offscreen.html" }, () => {});
	resultHandler({ data: { taskId: "b", runId: runIds.get("b"), success: true, pending: true } },
		{ url: "chrome-extension://test/html/media-offscreen.html" }, () => {});
	const [a, b] = await Promise.all([pendingA, pendingB]);
	assert.equal(a.pending, true);
	assert.equal(b.pending, true);
	assert.equal(created, 1);
	assert.equal(tabMessages, 0);
	assert.equal(source.survivesTabClose, true);
});

test("offscreen worker hands a Blob to the browser and retains it until download completion", async () => {
	const listeners = [];
	const revoked = [];
	let saved = null;
	let resultMessage = null;
	const task = { taskId: "media:youtube:first", source: "youtube", url: "https://example.test/a", filename: "a.mp4", processors: [{ type: "metadata" }] };
	const core = {
		sources: new Map([["youtube", { offscreenProcessing: true, fetchCredentials: "include" }]]),
		validateDownloadTask: (value) => value,
		createMediaTaskId: (value) => value.taskId,
		jobState: { isTerminal: (job) => job?.state === "completed" },
		async executeTabDownload(job, options) {
			return options.saveOutput(new Uint8Array([1, 2, 3]), {
				task: job, filename: job.filename, mimeType: "video/mp4", signal: options.signal,
			});
		},
	};
	const context = vm.createContext({
		appYaCore: core,
		AbortController,
		Blob,
		DOMException,
		URL: {
			createObjectURL: () => "blob:chrome-extension://test/one",
			revokeObjectURL: (url) => revoked.push(url),
		},
		chrome: { runtime: {
			onMessage: { addListener: (listener) => listeners.push(listener) },
			async sendMessage(message) {
				if (message.action === "appya.site.offscreen.save") saved = message.data;
				if (message.action === "appya.site.offscreen.result") resultMessage = message.data;
				return { success: true };
			},
		} },
		setInterval,
		clearInterval,
	});
	for (const file of ["extension/download-output.js", "background/site-offscreen-document.js"])
		vm.runInContext(fs.readFileSync(path.join(__dirname, "../js", file), "utf8"), context);
	const response = deferred();
	for (const listener of listeners) {
		listener({ target: "appya.site.offscreen", action: "run", job: task, runId: "run-1" }, {}, response.resolve);
	}
	const accepted = await response.promise;
	assert.equal(accepted.accepted, true);
	await tick();
	assert.equal(resultMessage.success, true);
	assert.equal(resultMessage.pending, true);
	assert.equal(resultMessage.runId, "run-1");
	assert.equal(saved.runId, "run-1");
	assert.equal(saved.task.taskId, task.taskId);
	assert.equal(saved.blobUrl, "blob:chrome-extension://test/one");
	assert.deepEqual(revoked, []);
	for (const listener of listeners) {
		listener({ action: "appya.media-job-update", job: { taskId: task.taskId, processingRunId: "run-1", state: "completed" } }, {}, () => {});
	}
	assert.deepEqual(revoked, ["blob:chrome-extension://test/one"]);
});

test("background accepts a finished offscreen Blob only from its own document", async () => {
	const task = { taskId: "media:youtube:first", source: "youtube", filename: "video.mp4" };
	const handlers = new Map();
	const downloads = [];
	const pendingFilenames = [];
	const tracked = [];
	const source = { offscreenProcessing: true };
	let runId;
	const context = vm.createContext({
		console,
		setTimeout, clearTimeout,
		chrome: {
			runtime: { getURL: (value) => `chrome-extension://test/${value}`,
				sendMessage: async (m) => { runId = m.runId; return { accepted: true }; } },
			offscreen: { createDocument: async () => {} },
			downloads: { download(options, callback) {
				assert.deepEqual(pendingFilenames, [{
					url: options.url, filename: options.filename, taskId: task.taskId,
				}], "the filename is registered before the browser starts the download");
				downloads.push(options);
				callback(55);
			} },
		},
		appYaCore: {
			validateDownloadTask: (value) => value,
			createMediaTaskId: (value) => value.taskId,
			jobState: { isActive: (job) => job?.state === "saving" },
			sources: new Map([["youtube", source]]),
		},
		mediaJobTracker: {
			jobs: { [task.taskId]: { state: "saving", tabId: 101 } },
			registerPendingFilename: (url, filename, taskId) => pendingFilenames.push({ url, filename, taskId }),
			start: async (value, downloadId, tabId) => { tracked.push({ value, downloadId, tabId }); },
		},
		messageRouter: { register(actions, handler) {
			for (const action of Array.isArray(actions) ? actions : [actions]) handlers.set(action, handler);
		} },
	});
	for (const file of ["core/download-queue.js", "background/download-manager.js",
		"sites/youtube/background.js", "background/response-timeout.js", "background/site-offscreen.js"])
		vm.runInContext(fs.readFileSync(path.join(__dirname, "../js", file), "utf8"), context);
	const running = source.dispatchProcessed(task, 101);
	await tick();
	const save = handlers.get("appya.site.offscreen.save");
	const data = { task, blobUrl: "blob:chrome-extension://test/one", runId };
	let rejected;
	save({ data }, { url: "https://www.youtube.com/watch?v=example" }, (reply) => { rejected = reply; });
	assert.equal(rejected.success, false);
	assert.equal(downloads.length, 0);
	assert.equal(pendingFilenames.length, 0);
	const response = deferred();
	save({ data }, { url: "chrome-extension://test/html/media-offscreen.html" }, response.resolve);
	assert.equal((await response.promise).downloadId, 55);
	assert.equal((await running).pending, true, "native handoff settles even without a worker result");
	assert.equal(downloads[0].filename, "video.mp4");
	await tick();
	assert.equal(tracked[0].tabId, 101);
});

test("queued YouTube URL is refreshed before use without changing the selected format", async () => {
	const source = { offscreenProcessing: true };
	const task = { source: "youtube", entityId: "abcdefghijk", itemId: "abcdefghijk:0",
		kind: "video", formatId: "137", url: "https://rr.googlevideo.com/v?expire=1",
		filename: "selected-4k.mp4", title: "Selected video",
		metadata: { title: "Selected title", album: "Selected album" },
		coverUrl: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
		coverAlternatives: ["https://i.ytimg.com/vi/zzzzzzzzzzz/hqdefault.jpg"] };
	const entity = { id: task.entityId, title: task.title, source: "youtube",
		metadata: {}, items: [{ id: task.itemId, representations: [{
			id: "137", url: "https://rr.googlevideo.com/v?expire=9999999999",
			hasVideo: true, hasAudio: true,
		}] }] };
	let plannedFormat = null;
	const context = vm.createContext({
		console,
		URL,
		Date,
		appYaYoutubeResolvePageData: async () => ({ entity }),
		appYaCore: {
			sources: new Map([["youtube", source]]),
			normalizeMediaEntity: (value) => value,
			validateDownloadTask: (value) => value,
			formatPlanner: { list: () => [{ id: "137", capability: { canDownload: true } }] },
			downloadPlanner: { plan({ selection }) {
				plannedFormat = selection.formatId;
				return { ...task, url: entity.items[0].representations[0].url,
					coverUrl: "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg",
					coverAlternatives: [], metadata: { album: "", artist: "Updated artist" } };
			} },
		},
	});
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/sites/youtube/media.js"), "utf8"), context);
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/sites/youtube/background.js"), "utf8"), context);
	const refreshed = await source.refreshQueuedTask(task, Date.now());
	assert.equal(plannedFormat, "137");
	assert.equal(refreshed.url, entity.items[0].representations[0].url);
	assert.equal(refreshed.filename, task.filename);
	assert.ok(refreshed.coverUrl.endsWith("/maxresdefault.jpg"));
	assert.deepEqual(Array.from(refreshed.coverAlternatives), [task.coverUrl]);
	assert.equal(refreshed.metadata.album, "Selected album");
	assert.equal(refreshed.metadata.artist, "Updated artist");
});
