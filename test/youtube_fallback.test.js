const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("only an otherwise ready video may go directly to the browser on a late size limit", async () => {
	const task = {
		kind: "video", source: "youtube", container: "mp4", filename: "Video.mp4",
		url: "https://r.googlevideo.com/videoplayback?itag=18", processors: [{ type: "metadata" }],
	};
	const context = vm.createContext({ console, URL,
		appYaCore: { validateDownloadTask: value => value, createMediaTaskId: () => "video" } });
	for (const file of ["core/download-queue", "background/download-manager"])
		vm.runInContext(fs.readFileSync(path.join(__dirname, "../js", file + ".js"), "utf8"), context);
	const manager = context.downloadManager;
	let code = "PROCESSING_SIZE_LIMIT";
	manager.dispatchProcessed = async () => ({ success: false, code, error: "too large" });
	const direct = [];
	manager.startBrowserDownload = async value => {
		direct.push([value.url, value.filename, value.processors.length]);
		return { completion: "saved" };
	};
	assert.equal(await manager.downloadMediaTask(task, 1), "saved");
	await assert.rejects(manager.downloadMediaTask({ ...task, kind: "audio", processors: [{ type: "audio-tag" }] }, 1), { code });
	await assert.rejects(manager.downloadMediaTask({ ...task, requiresMerge: true, audioUrl: "audio" }, 1), { code });
	code = "MEDIA_FETCH_FAILED";
	await assert.rejects(manager.downloadMediaTask(task, 1), { code });
	assert.deepEqual(direct, [[task.url, task.filename, 0]]);
});

test("failed adaptive YouTube fetch retries a muxed direct format through the tab", async () => {
	const events = [];
	const task = {
		source: "youtube",
		entityId: "abcdefghijk",
		itemId: "abcdefghijk:0",
		kind: "video",
		formatId: "137",
		url: "https://r.googlevideo.com/videoplayback?itag=137",
		filename: "Video 1080p.mp4",
		requiresMerge: true,
		audioUrl: "https://r.googlevideo.com/videoplayback?itag=140",
		fallbackUrl: "https://r.googlevideo.com/videoplayback?itag=18",
		fallbackFormatId: "18",
		fallbackFilename: "Video 360p.mp4",
		fallbackContentLength: 2516758,
		processors: [{ type: "mux" }],
	};
	const context = vm.createContext({
		console,
		URL,
		appYaCore: {
			validateDownloadTask: (value) => value,
			createMediaTaskId: (value) => `${value.source}:${value.entityId}:${value.formatId}`,
		},
		mediaJobTracker: {
			registerPendingFilename(url, filename) { events.push(["filename", url, filename]); },
			async fail(value, _error, options) { events.push(["fail", value.formatId, options?.replacedByTaskId || null]); },
			async queue(value) { events.push(["queue", value.formatId]); },
			async waitForCompletion(value) {
				events.push(["completed", value.formatId]);
				return { state: "completed" };
			},
			async start(value, downloadId) {
				events.push(["start", value.formatId, downloadId, value.filename]);
			},
		},
		chrome: {
			runtime: {},
			tabs: {
				sendMessage(_tabId, message, callback) {
					events.push(["tab_download", message.job.formatId, message.job.processors[0]?.type, message.job.contentLength]);
					callback(message.job.requiresMerge
						? { success: false, code: "MEDIA_FETCH_FAILED", error: "Failed to fetch" }
						: { success: true, pending: true });
				},
			},
			downloads: {
				download(options, callback) {
					events.push(["download", options.url, options.filename]);
					callback(23);
				},
			},
		},
	});
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/download-queue.js"), "utf8"), context);
	const file = path.join(__dirname, "..", "js/background/download-manager.js");
	vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
	await context.downloadManager.downloadMediaTask(task, 9);
	assert.deepEqual(events, [
		["filename", task.url, task.filename],
		["tab_download", "137", "mux", undefined],
		["queue", "18"],
		["fail", "137", "youtube:abcdefghijk:18"],
		["filename", task.fallbackUrl, task.fallbackFilename],
		["tab_download", "18", "metadata", task.fallbackContentLength],
		["completed", "18"],
	]);
});
