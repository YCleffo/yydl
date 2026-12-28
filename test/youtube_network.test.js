const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("YouTube leaves normal playback untouched and scopes CORS to an active tab download", async () => {
	const dynamicChanges = [];
	const sessionChanges = [];
	let sessionRules = [];
	const handlers = new Map();
	const context = vm.createContext({
		console,
		URL,
		appYaCore: {
			createMediaTaskId: (task) => `${task.source}:${task.entityId}`,
			validateDownloadTask: (task) => task,
			sources: { get: () => ({ validateTaskSender: () => true }) },
		},
		messageRouter: {
			register(actions, handler) {
				for (const action of actions) handlers.set(action, handler);
			},
		},
		chrome: {
			declarativeNetRequest: {
				getSessionRules: async () => sessionRules,
				updateDynamicRules(rules) {
					dynamicChanges.push(rules);
					return Promise.resolve();
				},
				updateSessionRules(rules) {
					sessionChanges.push(rules);
					sessionRules = sessionRules.filter((rule) => !rules.removeRuleIds?.includes(rule.id));
					sessionRules.push(...(rules.addRules || []));
					return Promise.resolve();
				},
			},
		},
	});
	vm.runInContext(read("js/sites/youtube/background.js"), context);
	assert.deepEqual(Array.from(dynamicChanges[0].removeRuleIds), [1001, 1002]);
	assert.equal(dynamicChanges[0].addRules, undefined);
	assert.equal(sessionChanges.length, 0, "worker startup keeps live session rules");
	const task = {
		source: "youtube",
		entityId: "axeNSZBf8sE",
		pageUrl: "https://www.youtube.com/watch?v=axeNSZBf8sE",
		url: "https://r1.googlevideo.com/videoplayback?itag=313&foo=bar",
		audioUrl: "https://r1.googlevideo.com/videoplayback?itag=140&foo=bar",
	};
	const sender = { tab: { id: 17 } };
	const call = (action) => new Promise((resolve) =>
		handlers.get(action)({ action, data: { task } }, sender, resolve),
	);
	assert.equal((await call("appya.youtube.network.acquire")).success, true);
	const activeRules = sessionChanges.at(-1).addRules;
	assert.equal(activeRules.length, 2);
	const corsRule = activeRules[0];
	assert.match(task.url, new RegExp(corsRule.condition.regexFilter));
	assert.doesNotMatch(task.audioUrl, new RegExp(corsRule.condition.regexFilter));
	assert.doesNotMatch("https://r1.googlevideo.com/videoplayback?itag=18", new RegExp(corsRule.condition.regexFilter));
	assert.match(task.audioUrl, new RegExp(activeRules[1].condition.regexFilter));
	assert.deepEqual(Array.from(corsRule.condition.initiatorDomains), ["youtube.com"]);
	assert.deepEqual(Array.from(corsRule.condition.resourceTypes), ["xmlhttprequest"]);
	assert.deepEqual(Array.from(corsRule.condition.requestMethods), ["get"]);
	assert.deepEqual(Array.from(corsRule.condition.tabIds), [17]);
	assert.equal(
		corsRule.action.responseHeaders.find(
			(header) => header.header === "Access-Control-Allow-Origin",
		)?.value,
		"https://www.youtube.com",
	);
	assert.equal(
		corsRule.action.responseHeaders.find(
			(header) => header.header === "Access-Control-Allow-Credentials",
		)?.value,
		"true",
	);
	assert.match(
		corsRule.action.responseHeaders.find(
			(header) => header.header === "Access-Control-Expose-Headers",
		)?.value || "",
		/Content-Range/,
	);
	const changesBeforeRestart = sessionChanges.length;
	vm.runInContext(read("js/sites/youtube/background.js"), context);
	assert.equal(sessionChanges.length, changesBeforeRestart,
		"worker restart must preserve an active media request rule");
	assert.equal((await call("appya.youtube.network.acquire")).success, true);
	assert.equal(sessionChanges.length, changesBeforeRestart,
		"reacquiring the same task does not interrupt the request");
	assert.equal((await call("appya.youtube.network.release")).success, true);
	assert.deepEqual(Array.from(sessionChanges.at(-1).removeRuleIds), [1002, 1003]);
	assert.equal(sessionChanges.at(-1).addRules, undefined);
});

test("YouTube format merge keeps the page's direct URL for the same format", () => {
	const context = vm.createContext({ console, URL });
	vm.runInContext(read("js/sites/youtube/media.js"), context);
	const page = {
		itag: 313,
		mimeType: 'video/mp4; codecs="avc1.640033"',
		height: 2160,
		bitrate: 1000,
		url: "https://r1.googlevideo.com/videoplayback?source=page",
	};
	const alternateClient = {
		...page,
		bitrate: 2000,
		url: "https://r1.googlevideo.com/videoplayback?source=other-client",
	};
	const formats = context.appYaYoutubeMedia.mergeRawFormats(
		[page],
		[alternateClient],
	);
	assert.equal(formats.length, 1);
	assert.equal(formats[0].url, page.url);
	const filled = context.appYaYoutubeMedia.mergeRawFormats(
		[{ ...page, url: undefined }],
		[alternateClient],
	);
	assert.equal(filled[0].url, alternateClient.url);
});

test("Tab download releases temporary YouTube network access after success or failure", async () => {
	const operations = [];
	let listener;
	let failDownload = false;
	const source = {
		matchesLocation: () => true,
		fetchCredentials: "include",
		getFetchReferrer: () => "https://www.youtube.com/watch?v=axeNSZBf8sE",
		postprocessMux: async (bytes) => bytes,
		async prepareTabDownload() { operations.push("acquire"); },
		async finishTabDownload() { operations.push("release"); },
	};
	const context = vm.createContext({
		console,
		AbortController,
		location: { href: "https://www.youtube.com/watch?v=axeNSZBf8sE" },
		appYaCore: {
			validateDownloadTask: (job) => job,
			createMediaTaskId: () => "youtube:axeNSZBf8sE",
			sources: { get: () => source },
			async executeTabDownload(_job, options) {
				operations.push("download");
				assert.equal(options.fetchCredentials, "include");
				assert.equal(options.fetchReferrer, "https://www.youtube.com/watch?v=axeNSZBf8sE");
				assert.equal(options.postprocessMux, source.postprocessMux);
				if (failDownload) throw new Error("network error");
				return { pending: true };
			},
		},
		chrome: { runtime: { onMessage: { addListener(fn) { listener = fn; } } } },
	});
	vm.runInContext(read("js/extension/download-client.js"), context);
	const job = { source: "youtube", processors: [{ type: "mux" }] };
	const run = () => new Promise((resolve) =>
		listener({ action: "appya.download-via-tab", job }, {}, resolve),
	);
	assert.equal((await run()).pending, true);
	assert.deepEqual(operations, ["acquire", "download", "release"]);
	await new Promise((resolve) => setImmediate(resolve));
	operations.length = 0;
	failDownload = true;
	assert.equal((await run()).success, false);
	assert.deepEqual(operations, ["acquire", "download", "release"]);
});

test("Adaptive YouTube download fetches video and audio without overlapping network streams", async () => {
	let activeStreams = 0;
	let maxActiveStreams = 0;
	const requests = [];
	const progressUpdates = [];
	let failAudio = false;
	let saves = 0;
	let finalized = 0;
	const context = vm.createContext({
		console,
		Blob,
		AbortController,
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		URL: {
			createObjectURL: () => "blob:https://www.youtube.com/test",
			revokeObjectURL() {},
		},
		document: {
			body: { appendChild() {} },
			createElement: () => ({ click() { saves++; }, remove() {} }),
		},
		fetch: async (url, options) => {
			requests.push({ url, credentials: options.credentials, referrer: options.referrer });
			if (failAudio && url.includes("audio"))
				return { ok: false, status: 403, headers: { get: () => null } };
			activeStreams++;
			maxActiveStreams = Math.max(maxActiveStreams, activeStreams);
			const bytes = new Uint8Array(url.includes("audio") ? [2] : [1]);
			let readCount = 0;
			return {
				ok: true,
				status: 200,
				headers: { get: (name) => name === "content-length" && !url.includes("audio") ? "1" : null },
				body: { getReader: () => ({
					async read() {
						await new Promise((resolve) => setTimeout(resolve, 1));
						if (readCount++ === 0) return { done: false, value: bytes };
						activeStreams--;
						return { done: true };
					},
				}) },
			};
		},
		chrome: {
			runtime: {
				onMessage: { addListener() {} },
				sendMessage: (message, callback) => {
					if (message.action === "appya.media.progress") progressUpdates.push(message.data);
					callback?.();
					return Promise.resolve({ success: true });
				},
			},
		},
		appYaCore: {
			createMediaTaskId: () => "youtube:test:video:4k",
			muxerRegistry: { resolve: () => ({ mux: () => new Uint8Array([1, 2]) }) },
		},
	});
	vm.runInContext(read("js/core/download-runner.js"), context);
	vm.runInContext(read("js/extension/download-output.js"), context);
	const job = {
		source: "youtube",
		entityId: "axeNSZBf8sE",
		kind: "video",
		formatId: "137",
		url: "https://r1.googlevideo.com/video",
		audioUrl: "https://r1.googlevideo.com/audio",
		audioFormatId: "140",
		requiresMerge: true,
		container: "mp4",
		audioContainer: "m4a",
		processors: [{ type: "mux" }],
		filename: "video.mp4",
	};
	const fetchOptions = {
		fetchCredentials: "include",
		fetchReferrer: "https://www.youtube.com/watch?v=axeNSZBf8sE",
		postprocessMux: async (bytes) => {
			assert.equal(bytes.byteLength, 2);
			finalized++;
			return bytes;
		},
	};
	const result = await context.appYaCore.executeTabDownload(job, fetchOptions);
	assert.equal(result.pending, true);
	assert.equal(finalized, 1);
	assert.equal(maxActiveStreams, 1);
	assert.ok(progressUpdates.some((update) => update.phase === "video" && update.percent === null));
	assert.ok(progressUpdates.some((update) => update.phase === "audio" && update.percent === null));
	assert.equal(progressUpdates.some((update) => update.percent === 97), false);
	assert.deepEqual(requests, [
		{ url: "https://r1.googlevideo.com/video", credentials: "include", referrer: fetchOptions.fetchReferrer },
		{ url: "https://r1.googlevideo.com/audio", credentials: "include", referrer: fetchOptions.fetchReferrer },
	]);
	await assert.rejects(context.appYaCore.executeTabDownload(job, {
		...fetchOptions,
		postprocessMux: async () => { throw new Error("finalizer failed"); },
	}), /finalizer failed/);
	assert.equal(saves, 1, "failed finalization must not save a broken MP4");
	failAudio = true;
	await assert.rejects(context.appYaCore.executeTabDownload(job, fetchOptions),
		/HTTP 403 \(audio, format 140\)/);
	assert.equal(finalized, 1, "incomplete media is never finalized");
	assert.equal(saves, 1, "audio failure cannot start muxing or save an incomplete file");
});
