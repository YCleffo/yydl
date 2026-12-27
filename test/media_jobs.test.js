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

test("the worker publishes versioned changes to the popup without echoing old progress or leaving subscriptions", async () => {
	let connect;
	let disconnect;
	const updates = [];
	const tabUpdates = [];
	const clone = (value) => structuredClone(value);
	const ctx = vm.createContext({
		Date, setTimeout, clearTimeout,
		appYaCore: { sources: new Map(), createMediaTaskId: (task) => task.taskId },
		chrome: {
			runtime: {
				getURL: (file) => `chrome-extension://test/${file}`,
				onConnect: { addListener(fn) { connect = fn; } },
			},
			storage: { local: { get: async () => ({}) } },
			tabs: { sendMessage: async (id, event) => tabUpdates.push([id, clone(event.job)]) },
		},
	});
	for (const file of ["js/core/job-state.js", "js/background/media-jobs.js"]) run(ctx, file);
	const tracker = ctx.mediaJobTracker;
	const makePort = (url, onMessage) => ({
		name: "appya.popup-updates", sender: { url }, postMessage: onMessage,
		onDisconnect: { addListener(fn) { disconnect = fn; } },
	});
	connect(makePort("https://example.test/", () => assert.fail("not the extension popup")));
	connect(makePort("chrome-extension://test/html/popup.html", (event) => updates.push(clone(event))));
	const task = { source: "youtube", taskId: "same-task", entityId: "clip", kind: "video" };
	const first = await tracker.queue(task, 17);
	await tracker.updateProgress(task, { phase: "downloading", percent: 30, bytesReceived: 30, progressAttempt: 2 });
	await tracker.updateProgress(task, { phase: "downloading", percent: 30, bytesReceived: 30, progressAttempt: 2 });
	await tracker.updateProgress(task, { phase: "downloading", percent: 99, bytesReceived: 99, progressAttempt: 1 });
	await tracker.fail(task, new Error("failure"));
	const retry = await tracker.queue(task, 17);
	assert.ok(retry.generation > first.generation);
	assert.deepEqual(updates.map((item) => [item.action, item.job.state, item.job.revision, item.job.tabId]), [
		["appya.media-popup-update", "queued", 1, 17],
		["appya.media-popup-update", "downloading", 2, 17],
		["appya.media-popup-update", "failed", 3, 17],
		["appya.media-popup-update", "queued", 1, 17],
	]);
	assert.equal(updates[1].job.percent, 30);
	assert.equal(tabUpdates.length, 4);
	assert.equal(await tracker.cancel(task.taskId, first.generation), false, "stale cancel cannot cancel a retry");
	disconnect();
	await tracker.cancel(task.taskId, retry.generation);
	assert.equal(updates.length, 4);
	assert.equal(tabUpdates.at(-1)[1].state, "cancelled");
});

test("media jobs use format-specific IDs and report actual Chrome download progress", async () => {
	const memory = {};
	const item = {
		id: 23,
		state: "in_progress",
		bytesReceived: 12,
		totalBytes: -1,
	};
	const scheduled = [];
	let changed;
	const chrome = {
		runtime: {},
		storage: {
			session: {
				get: async (key) => ({ [key]: memory[key] }),
				set: async (value) => Object.assign(memory, value),
			},
			local: { get: async () => ({ app_setting: { savehistory: "1" } }) },
		},
		tabs: { sendMessage: async () => {} },
		downloads: {
			search(_query, callback) {
				callback([item]);
			},
			onChanged: {
				addListener(listener) {
					changed = listener;
				},
			},
		},
	};
	const context = vm.createContext({
		chrome,
		URL,
		Date,
		Math,
		console,
		setTimeout(callback) {
			scheduled.push(callback);
			return scheduled.length;
		},
	});
	run(context, "js/core/sources.js");
	run(context, "js/generated/source-catalog.js");
	run(context, "js/core/url-policy.js");
	run(context, "js/core/media.js");
	run(context, "js/core/job-state.js");
	run(context, "js/sites/youtube/media.js");
	run(context, "js/background/media-jobs.js");
	const task = {
		source: "youtube",
		entityId: "abcdefghijk",
		kind: "video",
		formatId: "22",
		url: "https://r.googlevideo.com/videoplayback",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		filename: "video.mp4",
	};
	const other = { ...task, formatId: "18" };
	assert.notEqual(
		context.appYaCore.createMediaTaskId(task),
		context.appYaCore.createMediaTaskId(other),
	);
	const tracker = context.mediaJobTracker;
	await tracker.queue(task, 7);
	let settled = false;
	const completion = tracker.start(task, 23, 7).then(() => {
		settled = true;
	});
	await new Promise((resolve) => setImmediate(resolve));
	let job = await tracker.getJob("youtube", task.entityId);
	assert.equal(job.state, "downloading");
	assert.equal(job.percent, null, "unknown total must remain indeterminate");
	assert.equal(
		settled,
		false,
		"Chrome accepted the download but has not finished it",
	);
	item.bytesReceived = 50;
	item.totalBytes = 100;
	job = await tracker.getJob("youtube", task.entityId);
	assert.equal(job.percent, 50);
	assert.equal(settled, false);
	assert.equal(
		Object.hasOwn(memory, "appYa_media_jobs"),
		false,
		"no media task data is written to extension storage",
	);
	assert.equal(
		tracker.jobs[context.appYaCore.createMediaTaskId(task)].filename,
		"video.mp4",
		"filename remains available in RAM during the download",
	);
	item.state = "complete";
	changed({ id: 23, state: { current: "complete" } });
	await completion;
	assert.equal(settled, true);
	assert.equal(
		(await tracker.getJob("youtube", task.entityId)).state,
		"completed",
	);
	assert.equal(Object.hasOwn(memory, "appYa_media_jobs"), false);
	assert.equal("appYa_download_history" in memory, false);
	await tracker.queue(other, 7);
	await tracker.fail(
		other,
		new Error("failed https://example.com/?token=secret"),
	);
	const failed = tracker.jobs[context.appYaCore.createMediaTaskId(other)];
	assert.equal(failed.error.includes("secret"), false);
	assert.equal(Object.hasOwn(memory, "appYa_media_jobs"), false);
	const coverTask = { ...task, formatId: "cover-error" };
	await tracker.queue(coverTask, 7);
	await tracker.fail(coverTask, Object.assign(new Error("https://private.invalid/cover"), {
		code: "COVER_FETCH_FAILED",
	}));
	const coverJob = tracker.jobs[context.appYaCore.createMediaTaskId(coverTask)];
	assert.match(coverJob.error, /обложк/);
	assert.doesNotMatch(coverJob.error, /private/);
	const forbiddenTask = { ...task, formatId: "forbidden-error" };
	await tracker.queue(forbiddenTask, 7);
	await tracker.fail(forbiddenTask, "SERVER_FORBIDDEN");
	const forbiddenJob = tracker.jobs[context.appYaCore.createMediaTaskId(forbiddenTask)];
	assert.match(forbiddenJob.error, /403/);
});

test("Blob handoff is completed only after the browser reports a saved download", async () => {
	const memory = {};
	const item = {
		id: 41,
		url: "blob:https://www.youtube.com/file",
		state: "in_progress",
		bytesReceived: 0,
		totalBytes: -1,
	};
	let onCreated;
	let onChanged;
	const chrome = {
		runtime: {},
		storage: {
			session: {
				get: async (key) => ({ [key]: memory[key] }),
				set: async (value) => Object.assign(memory, value),
			},
		},
		tabs: { sendMessage: async () => {} },
		downloads: {
			search(_query, callback) {
				callback([item]);
			},
			onCreated: {
				addListener(fn) {
					onCreated = fn;
				},
			},
			onChanged: {
				addListener(fn) {
					onChanged = fn;
				},
			},
		},
	};
	const context = vm.createContext({
		chrome,
		URL,
		Date,
		Math,
		console,
		setTimeout: () => 1,
		clearTimeout() {},
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/job-state.js",
		"js/sites/youtube/media.js",
		"js/background/media-jobs.js",
	])
		run(context, file);
	const task = {
		source: "youtube",
		entityId: "abcdefghijk",
		kind: "video",
		formatId: "137",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		url: "https://r.googlevideo.com/videoplayback",
		filename: "video.mp4",
	};
	const tracker = context.mediaJobTracker;
	await tracker.queue(task, 7);
	assert.equal(tracker.reserveBlob(task, 7, item.url), true);
	let settled = false;
	const completion = tracker.waitForCompletion(task).then(() => {
		settled = true;
	});
	onCreated(item);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(settled, false);
	assert.equal(
		(await tracker.getJob("youtube", task.entityId)).state,
		"downloading",
	);
	item.state = "complete";
	onChanged({ id: item.id, state: { current: "complete" } });
	await completion;
	assert.equal(settled, true);
	assert.equal(
		(await tracker.getJob("youtube", task.entityId)).state,
		"completed",
	);
});

test("lost onCreated is recovered from Chrome and still waits for completion", async () => {
	let registrationTimeout;
	let onChanged;
	const item = { id: 51, url: "blob:https://www.youtube.com/recover",
		state: "in_progress", bytesReceived: 0, totalBytes: 10 };
	const chrome = {
		runtime: {},
		storage: { session: { remove: async () => {} } },
		tabs: { sendMessage: async () => {} },
		downloads: {
			search(query, callback) {
				callback(query.url === item.url || query.id === item.id ? [item] : []);
			},
			onChanged: { addListener(fn) { onChanged = fn; } },
			onCreated: { addListener() {} },
		},
	};
	const context = vm.createContext({
		chrome, URL, Date, Math, console,
		setTimeout(fn, ms) {
			if (ms === 15000) registrationTimeout = fn;
			return 1;
		},
		clearTimeout() {},
	});
	for (const file of [
		"js/core/sources.js", "js/generated/source-catalog.js",
		"js/core/url-policy.js", "js/core/media.js", "js/core/job-state.js",
		"js/sites/youtube/media.js", "js/background/media-jobs.js",
	]) run(context, file);
	const task = { source: "youtube", entityId: "abcdefghijk", kind: "video",
		formatId: "137", url: "https://r.googlevideo.com/videoplayback",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		filename: "video.mp4" };
	const tracker = context.mediaJobTracker;
	await tracker.queue(task, 7);
	assert.equal(tracker.reserveBlob(task, 7, item.url), true);
	let settled = false;
	const completion = tracker.waitForCompletion(task).then(() => { settled = true; });
	await registrationTimeout();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(settled, false);
	assert.equal((await tracker.getJob("youtube", task.entityId)).downloadId, item.id);
	item.state = "complete";
	onChanged({ id: item.id, state: { current: "complete" } });
	await completion;
	assert.equal(settled, true);
	const missing = { ...task, formatId: "299" };
	await tracker.queue(missing, 7);
	assert.equal(tracker.reserveBlob(missing, 7, "blob:https://www.youtube.com/missing"), true);
	const rejected = tracker.waitForCompletion(missing);
	await registrationTimeout();
	await assert.rejects(rejected, /Браузер не подтвердил/);
	assert.equal(tracker.jobs[context.appYaCore.createMediaTaskId(missing)].state, "failed");
	const stalled = { ...task, formatId: "300" };
	item.state = "in_progress";
	await tracker.queue(stalled, 7);
	const waiting = tracker.start(stalled, item.id, 7);
	await new Promise((resolve) => setImmediate(resolve));
	const stalledJob = tracker.jobs[context.appYaCore.createMediaTaskId(stalled)];
	stalledJob.lastProgressAt = Date.now() - 300001;
	await tracker.refresh(stalledJob);
	await assert.rejects(waiting, /5 минут/);
	assert.equal(stalledJob.state, "interrupted");
});

test("worker restart clears legacy media storage; tab close interrupts RAM tasks but preserves native downloads", async () => {
	const taskId = "media:youtube:abcdefghijk:abcdefghijk:video:137";
	const memory = {
		appYa_media_jobs: {
			[taskId]: {
				taskId,
				source: "youtube",
				entityId: "abcdefghijk",
				state: "saving",
				phase: "saving",
				tabId: 7,
				downloadId: null,
				workerInstanceId: "old",
			},
		},
	};
	let onRemoved;
	let removed = null;
	const chrome = {
		runtime: {},
		storage: {
			session: {
				get: async (key) => ({ [key]: memory[key] }),
				set: async (value) => Object.assign(memory, value),
				remove: async (key) => {
					removed = key;
					delete memory[key];
				},
			},
		},
		tabs: {
			onRemoved: {
				addListener(fn) {
					onRemoved = fn;
				},
			},
			sendMessage: async () => {},
		},
		downloads: { onChanged: { addListener() {} } },
	};
	const context = vm.createContext({
		chrome,
		URL,
		Date,
		Math,
		console,
		setTimeout,
		clearTimeout,
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/job-state.js",
		"js/sites/youtube/media.js",
		"js/background/media-jobs.js",
	])
		run(context, file);
	await context.mediaJobTracker.resume();
	assert.equal(removed, "appYa_media_jobs");
	assert.equal(context.mediaJobTracker.jobs[taskId], undefined);
	assert.equal(Object.hasOwn(memory, "appYa_media_jobs"), false);
	const native = {
		taskId: "native",
		state: "downloading",
		tabId: 7,
		downloadId: 42,
	};
	const tabOnly = { ...native, taskId: "tab-only", downloadId: null };
	await context.mediaJobTracker.commit(native);
	await context.mediaJobTracker.commit(tabOnly);
	assert.equal(typeof onRemoved, "function");
	onRemoved(7);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(context.mediaJobTracker.jobs["native"].state, "downloading");
	assert.equal(context.mediaJobTracker.jobs["tab-only"].state, "interrupted");
});

test("new worker starts without media metadata while Chrome keeps its native download", async () => {
	const stored = {};
	const item = { id: 42, state: "in_progress", bytesReceived: 8, totalBytes: 100 };
	const chrome = {
		runtime: {},
		storage: { session: {
			remove: async (key) => { delete stored[key]; },
			set: async (value) => Object.assign(stored, value),
			get: async (key) => ({ [key]: stored[key] }),
		} },
		tabs: { sendMessage: async () => {} },
		downloads: { search(_query, callback) { callback([item]); },
			onChanged: { addListener() {} } },
	};
	const boot = () => {
		const context = vm.createContext({ chrome, URL, Date, Math, console,
			setTimeout: () => 1, clearTimeout() {} });
		for (const file of ["js/core/sources.js", "js/generated/source-catalog.js",
			"js/core/url-policy.js", "js/core/media.js", "js/core/job-state.js",
			"js/sites/youtube/media.js", "js/background/media-jobs.js"])
			run(context, file);
		return context;
	};
	const first = boot();
	const task = { source: "youtube", entityId: "abcdefghijk", kind: "video",
		formatId: "18", filename: "private-title.mp4",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		url: "https://r.googlevideo.com/videoplayback" };
	await first.mediaJobTracker.queue(task, 7);
	assert.equal(first.mediaJobTracker.jobs[first.appYaCore.createMediaTaskId(task)].filename,
		"private-title.mp4");
	assert.equal(Object.hasOwn(stored, "appYa_media_jobs"), false);
	const second = boot();
	await second.mediaJobTracker.resume();
	assert.equal(Object.keys(second.mediaJobTracker.jobs).length, 0);
	assert.equal((await second.mediaJobTracker.search(42)).state, "in_progress",
		"the native Chrome download is still available after worker restart");
});

test("merged YouTube progress is monotonic and delayed downloading updates cannot overwrite muxing", async () => {
	const memory = {};
	const chrome = {
		runtime: {},
		storage: {
			session: {
				get: async (key) => ({ [key]: memory[key] }),
				set: async (value) => Object.assign(memory, value),
			},
			local: { get: async () => ({}) },
		},
		tabs: { sendMessage: async () => {} },
		downloads: { onChanged: { addListener() {} } },
	};
	const context = vm.createContext({
		chrome,
		URL,
		Date,
		Math,
		console,
		setTimeout,
		clearTimeout,
	});
	run(context, "js/core/sources.js");
	run(context, "js/generated/source-catalog.js");
	run(context, "js/core/url-policy.js");
	run(context, "js/core/media.js");
	run(context, "js/core/job-state.js");
	run(context, "js/sites/youtube/media.js");
	run(context, "js/background/media-jobs.js");
	const task = {
		source: "youtube",
		entityId: "abcdefghijk",
		kind: "video",
		formatId: "137",
		url: "https://r.googlevideo.com/video",
		audioUrl: "https://r.googlevideo.com/audio",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		filename: "video.mp4",
		requiresMerge: true,
	};
	const tracker = context.mediaJobTracker;
	await tracker.queue(task, 7);
	await tracker.updateProgress(task, {
		state: "in_progress",
		phase: "downloading",
		percent: 77,
		bytesReceived: 770,
		totalBytes: 1000,
	});
	await tracker.updateProgress(task, {
		state: "in_progress",
		phase: "downloading",
		percent: 61,
		bytesReceived: 610,
		totalBytes: 1000,
	});
	let job = await tracker.getJob("youtube", task.entityId);
	assert.equal(
		job.percent,
		77,
		"late progress message must not move percentage backwards",
	);
	assert.equal(job.bytesReceived, 770);
	await tracker.updateProgress(task, {
		state: "in_progress",
		phase: "muxing",
		percent: 99,
		bytesReceived: 1000,
		totalBytes: 1000,
	});
	await tracker.updateProgress(task, {
		state: "in_progress",
		phase: "downloading",
		percent: 85,
		bytesReceived: 850,
		totalBytes: 1000,
	});
	job = await tracker.getJob("youtube", task.entityId);
	assert.equal(
		job.phase,
		"muxing",
		"late downloading message must not regress muxing phase",
	);
	assert.equal(job.percent, 99);
});
