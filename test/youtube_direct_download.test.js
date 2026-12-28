const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

test("large ready YouTube MP4 uses Downloads API without tab processing", async () => {
	const calls = { browser: [], tab: [], started: [] };
	const context = vm.createContext({
		URL,
		console,
		setTimeout,
		clearTimeout,
		chrome: {
			runtime: {},
			downloads: {
				download(options, done) {
					calls.browser.push(options);
					done(42);
				},
			},
			tabs: { sendMessage(...args) { calls.tab.push(args); } },
		},
		mediaJobTracker: {
			registerPendingFilename() {},
			start(task, id) {
				calls.started.push({ task, id });
				return Promise.resolve(id);
			},
		},
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/sites/youtube/media.js",
		"js/core/format-planner.js",
		"js/core/filename-builder.js",
		"js/core/download-planner.js",
		"js/core/download-queue.js",
		"js/background/download-manager.js",
	])
		vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, {
			filename: file,
		});

	const url = "https://r.googlevideo.com/videoplayback?id=ready";
	const entity = {
		source: "youtube",
		id: "abcdefghijk",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		title: "Ready video",
		author: "Creator",
		publishDate: "2026-10-20",
		description: "Optional description must not force byte processing.",
		items: [{
			id: "abcdefghijk:0",
			kind: "video",
			index: 0,
			embedVideoMetadata: false,
			representations: [{
				id: "18",
				kind: "video",
				role: "muxed",
				hasVideo: true,
				hasAudio: true,
				container: "mp4",
				mime: "video/mp4",
				url,
				contentLength: 300 * 1024 * 1024,
				quality: "720p",
			}],
		}],
	};
	const task = context.appYaCore.downloadPlanner.plan({
		entity,
		item: entity.items[0],
	});
	assert.ok(task);
	assert.equal(task.contentLength, 300 * 1024 * 1024);
	assert.equal(task.processors.length, 0);
	assert.equal(Boolean(task.requiresMerge), false);
	await context.downloadManager.downloadMediaTask(task, 7);
	assert.equal(calls.browser.length, 1);
	assert.equal(calls.browser[0].url, url);
	assert.match(calls.browser[0].filename, /Ready video.*\.mp4$/);
	assert.equal(calls.tab.length, 0);
	assert.equal(calls.started[0].id, 42);
});

test("YouTube quality list retains distinct FPS and codec variants", () => {
	const context = vm.createContext({ URL });
	vm.runInContext(fs.readFileSync(path.join(root, "js/core/format-planner.js"), "utf8"), context);
	const item = { kind: "video", representations: [
		{ id: "136", kind: "video", role: "muxed", url: "https://r.googlevideo.com/136", height: 720, fps: 30, container: "mp4", videoCodec: "avc1", hasAudio: true },
		{ id: "398", kind: "video", role: "muxed", url: "https://r.googlevideo.com/398", height: 720, fps: 60, container: "mp4", videoCodec: "av01", hasAudio: true },
	] };
	assert.equal(context.appYaCore.formatPlanner.list(item).length, 1);
	assert.equal(context.appYaCore.formatPlanner.list(item, { preserveVariants: true }).length, 2);
});

test("known oversized adaptive streams are unavailable while large direct MP4 remains usable", () => {
	const context = vm.createContext({ URL });
	vm.runInContext(fs.readFileSync(path.join(root, "js/core/format-planner.js"), "utf8"), context);
	const planner = context.appYaCore.formatPlanner;
	const direct = { kind: "video", role: "muxed", url: "https://r.googlevideo.com/direct", hasAudio: true, contentLength: 300 * 1024 * 1024 };
	const video = { kind: "video", url: "https://r.googlevideo.com/video", container: "mp4", contentLength: 300 * 1024 * 1024 };
	const audio = { kind: "audio", url: "https://r.googlevideo.com/audio", container: "m4a", contentLength: 8 * 1024 * 1024 };
	assert.equal(planner.capability(direct, { representations: [direct] }).canDownload, true);
	const unavailable = planner.capability(video, { metadata: { adaptiveFormats: [audio] } });
	assert.equal(unavailable.canDownload, false);
	assert.match(unavailable.reason, /256/);
	assert.equal(planner.select({ kind: "video", representations: [video, direct],
		metadata: { adaptiveFormats: [audio] } }).url, direct.url);
});

test("resolver tries a second bounded profile batch when the first has no media", async () => {
	const calls = [];
	const videoId = "abcdefghijk";
	const context = vm.createContext({
		URL,
		setTimeout,
		clearTimeout,
		location: new URL(`https://www.youtube.com/watch?v=${videoId}`),
		document: { querySelector() { return null; }, scripts: [] },
		ytInitialPlayerResponse: {
			playabilityStatus: { status: "OK" },
			videoDetails: { videoId, title: "Fallback" },
			streamingData: {},
		},
		fetch: async (_url, options) => {
			const name = JSON.parse(options.body).context.client.clientName;
			calls.push(name);
			return { ok: true, json: async () => ({
				playabilityStatus: { status: "OK" },
				streamingData: name === "ANDROID" ? {
					formats: [{ itag: 18, mimeType: 'video/mp4; codecs="avc1.42001e, mp4a.40.2"', url: "https://r.googlevideo.com/fallback", height: 360 }],
				} : {},
			}) };
		},
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/sites/youtube/media.js",
		"js/sites/youtube/main.js",
	])
		vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
	const result = await context.appYaYoutubeResolvePageData(videoId);
	assert.equal(calls.length, 4);
	assert.deepEqual(calls, ["VISIONOS", "WEB_EMBEDDED_PLAYER", "ANDROID", "TVHTML5"]);
	assert.equal(result.entity.items[0].representations[0].url, "https://r.googlevideo.com/fallback");
});

test("expired signed media URL is excluded before download selection", () => {
	const context = vm.createContext({ URL, Date });
	for (const file of ["js/core/format-planner.js", "js/sites/youtube/media.js"])
		vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
	const expired = Math.floor(Date.now() / 1000) - 60;
	const rep = context.appYaYoutubeMedia.describeFormat({
		itag: 18,
		mimeType: 'video/mp4; codecs="avc1.42001e, mp4a.40.2"',
		url: `https://r.googlevideo.com/videoplayback?expire=${expired}`,
	}, "single");
	assert.ok(rep.expiresAt < Date.now());
	assert.equal(context.appYaCore.formatPlanner.capability(rep, { representations: [rep] }).canDownload, false);
	const audio = context.appYaYoutubeMedia.describeFormat({
		itag: 140,
		mimeType: 'audio/mp4; codecs="mp4a.40.2"',
		url: "https://r.googlevideo.com/audio",
	}, "adaptive");
	assert.equal(audio.container, "m4a");
	assert.equal(audio.ext, "m4a");
});

test("SABR-only and cipher-only responses report distinct unavailable reasons", async () => {
	const context = vm.createContext({
		URL, console, setTimeout, clearTimeout,
		fetch: async () => ({ ok: true, json: async () => ({ streamingData: {} }) }),
	});
	for (const file of [
		"js/core/sources.js", "js/generated/source-catalog.js",
		"js/core/url-policy.js", "js/core/media.js",
		"js/core/format-planner.js", "js/sites/youtube/media.js",
		"js/sites/youtube/background.js",
	])
		vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
	const resolve = context.appYaYoutubeResolveMedia;
	const sabr = await resolve("abcdefghijk", {
		pageResult: { resolverMeta: { pageSabrOnly: true } },
	});
	assert.equal(sabr.code, "SABR_ONLY");
	const cipher = await resolve("abcdefghijk", {
		pageResult: { resolverMeta: { pageCipherCount: 2 } },
	});
	assert.equal(cipher.code, "SIGNATURE_UNSUPPORTED");
});
