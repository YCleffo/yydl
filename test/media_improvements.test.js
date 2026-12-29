const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
const run = (ctx, file) => vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx, { filename: file });
function context(extra = {}) {
	const ctx = vm.createContext({ URL, TextEncoder, TextDecoder, Blob, Uint8Array, ArrayBuffer, DataView, console,
		setTimeout: () => ({ unref() {} }), clearTimeout() {}, ...extra });
	for (const file of ["sources", "url-policy", "media", "job-state", "format-planner", "filename-builder", "download-planner"])
		run(ctx, `js/core/${file}.js`);
	run(ctx, "ui/injected/actions.js");
	run(ctx, "js/generated/source-catalog.js");
	run(ctx, "js/sites/instagram/media.js");
	return ctx;
}

test("Instagram counters never replace a caption or become a Reel title", () => {
	const ctx = context();
	const api = ctx.appYaInstagramMedia;
	const ref = api.parsePageRef("https://www.instagram.com/reel/RealCaption/");
	let texts = ["48,7 тыс.", "1 млн", "5 873", "A real caption about this video"];
	const scope = { querySelector: () => null, querySelectorAll: (sel) => sel.includes('dir="auto"') ? texts.map((text) => ({ textContent: text })) : [] };
	const doc = { querySelector: () => null, querySelectorAll: () => [] };
	const payload = { rootMeta: { user: { username: "author" } }, bindings: [{ kind: "video", url: "https://video.fbcdn.net/reel.mp4", width: 480, height: 640, representations: [{ id: "video", kind: "video", role: "muxed", container: "mp4", url: "https://video.fbcdn.net/reel.mp4", hasAudio: true }] }] };
	assert.equal(api.resolveExternal(doc, scope, ref, payload).entity.title, "A real caption about this video");
	texts = ["48,7 тыс.", "1 млн", "5 873"];
	const fallback = api.resolveExternal(doc, scope, ref, payload).entity;
	assert.match(fallback.title, /author.*Reel.*RealCaption/);
	assert.doesNotMatch(fallback.title, /48,7|млн|873/);
	assert.deepEqual(Array.from(ctx.appYaCore.downloadPlanner.plan({ entity: fallback, item: fallback.items[0] }).processors), [], "ready muxed MP4 uses the browser directly");
});

test("Instagram audio plans select an actual audio stream or explicitly extract from a muxed MP4", () => {
	const core = context().appYaCore;
	const item = { id: "reel:1", kind: "video", representations: [{ id: "v720", role: "muxed", kind: "video", hasAudio: true, hasVideo: true, container: "mp4", url: "https://video.fbcdn.net/reel.mp4" }] };
	const entity = { source: "instagram", id: "reel", title: "Caption", author: "author", pageUrl: "https://www.instagram.com/reel/reel/", items: [item] };
	const plan = core.downloadPlanner.audioTrack({ entity, item });
	assert.equal(plan.kind, "audio");
	assert.match(plan.filename, /\.m4a$/);
	assert.equal(plan.url, item.representations[0].url);
	assert.equal(plan.processors[0].type, "audio-extract");
	item.representations.push({ id: "a128", role: "audio", kind: "audio", hasAudio: true, container: "m4a", url: "https://video.fbcdn.net/audio.m4a" });
	const direct = core.downloadPlanner.audioTrack({ entity, item });
	assert.equal(direct.url, "https://video.fbcdn.net/audio.m4a");
	assert.equal(direct.processors.length, 0);
	item.representations = [{ ...item.representations[0], role: "video", hasAudio: false }];
	assert.equal(core.downloadPlanner.audioTrack({ entity, item }), null);
});

test("YouTube audio plans encode MP3, keep available tags, and use this video's thumbnail", () => {
	const ctx = context();
	run(ctx, "js/sites/youtube/media.js");
	const core = ctx.appYaCore;
	const item = { id: "abcdefghijk:0", kind: "audio", metadata: { title: "Song", artist: "Artist", album: "Album", genre: "Rock", trackNumber: 2 },
		representations: [{ id: "140", role: "audio", kind: "audio", url: "https://rr.googlevideo.com/audio", container: "m4a", mime: "audio/mp4", hasAudio: true }] };
	const entity = { source: "youtube", id: "abcdefghijk", title: "Video title", author: "Channel", publishDate: "2026-10-30", pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
		thumbnail: "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg", items: [item],
		thumbnails: [{ url: "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg", source: "ytimg" }, { url: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg", source: "player" }] };
	const task = core.downloadPlanner.plan({ entity, item });
	assert.equal(task.container, "mp3");
	assert.equal(task.mime, "audio/mpeg");
	assert.match(task.filename, /\.mp3$/);
	assert.equal(task.formatId, "140");
	assert.equal(task.url, item.representations[0].url);
	assert.equal(task.processors[0].type, "audio-tag");
	assert.equal(task.coverUrl, entity.thumbnails[1].url);
	assert.equal(task.requireCover, true);
	assert.equal(task.metadata.title, "Song");
	assert.equal(task.metadata.artist, "Artist");
	assert.equal(task.metadata.album, "Album");
	assert.equal(task.metadata.genre, "Rock");
	assert.equal(task.metadata.trackNumber, "2");
	assert.equal(task.metadata.year, "2026");
	item.metadata = {};
	const fallback = core.downloadPlanner.plan({ entity, item });
	assert.equal(fallback.metadata.title, entity.title);
	assert.equal(fallback.metadata.artist, entity.author);
	assert.equal(fallback.metadata.album, "");
	entity.bestThumbnail = { url: "https://i.ytimg.com/vi/abcdefghijk/verified.jpg" };
	assert.equal(core.downloadPlanner.plan({ entity, item }).coverUrl, entity.bestThumbnail.url);
	assert.throws(() => core.sources.get("youtube").prepareAudioBytes(new ArrayBuffer(1)), /MP3/);
});

test("YouTube recognizes distributor credits without guessing from ordinary uploads", () => {
	const ctx = context();
	run(ctx, "js/sites/youtube/media.js");
	const { recordingTags } = ctx.appYaYoutubeMedia;
	const shortDescription = [
		"Provided to YouTube by Test Label", "Sample · Performer · Guest", "Release", "℗ 2020 Studio",
		"Released on: 2020-05-01", "Composer: Test Composer", "Auto-generated by YouTube.",
	].join("\r\n\r\n");
	const tags = recordingTags({ shortDescription, lengthSeconds: "152" }, { playerMicroformatRenderer: { category: "Music" } });
	assert.deepEqual({ ...tags }, { title: "Sample", artist: "Performer, Guest", album: "Release",
		publisher: "Test Label", copyright: "℗ 2020 Studio", composer: "Test Composer", year: "2020",
		durationMs: 152000, genre: "Music" });
	assert.deepEqual({ ...recordingTags({ shortDescription: "Review - Composer · Test\n\nReleased on: 2021-01-01" }) }, {});
});

test("YouTube progressive MP4 keeps credits and trusted artwork for this video only", () => {
	const ctx = context();
	run(ctx, "js/sites/youtube/media.js");
	const core = ctx.appYaCore;
	const id = "abcdefghijk";
	const pageUrl = "https://www.youtube.com/watch?v=" + id;
	const cover = "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg";
	const rep = { id: "18", kind: "video", role: "muxed", container: "mp4", hasAudio: true,
		hasVideo: true, mime: 'video/mp4; codecs="avc1"', url: "https://r.googlevideo.com/videoplayback?itag=18" };
	const item = { id: id + ":0", kind: "video", representations: [rep] };
	const entity = { source: "youtube", id, pageUrl, title: "Sample", author: "Artist - Topic", publishDate: "2025-01-01",
		items: [item], metadata: { album: "Release", publisher: "Label", comment: "test", durationMs: 10000 },
		bestThumbnail: { url: "https://i.ytimg.com/vi/otherVideo1/maxresdefault.jpg" },
		thumbnails: [{ source: "player", url: cover }, { url: "https://foreign.example/c.jpg" }, { url: cover }] };
	const task = core.downloadPlanner.plan({ entity, item });
	assert.equal(task.mime, "video/mp4");
	assert.equal(task.processors[0].type, "metadata");
	assert.equal(task.metadata.album, "Release");
	assert.equal(task.metadata.artist, "Artist");
	assert.equal(task.metadata.publisher, "Label");
	assert.equal(task.metadata.durationMs, "10000");
	assert.equal(task.coverUrl, cover);
	assert.equal(task.coverAlternatives, undefined);
	const source = core.sources.get("youtube");
	assert.equal(source.publicMediaUrl({ ...task, pageUrl: pageUrl + "&token=secret" }), pageUrl);
	rep.contentLength = core.formatPlanner.maxProcessedBytes + 1;
	assert.equal(core.downloadPlanner.plan({ entity, item }).processors.length, 0);
	rep.contentLength = 123;
	item.embedVideoMetadata = false;
	assert.equal(core.downloadPlanner.plan({ entity, item }).processors.length, 0);
});

test("audio tags omit unavailable track numbers rather than writing an empty slash", () => {
	const ctx = context();
	run(ctx, "js/vendor/browser-id3-writer.6.0.0.js");
	run(ctx, "js/core/audio-tagger.js");
	const bytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
	const noTrack = ctx.appYaCore.tagAudioBuffer(bytes, { title: "Title", trackNumber: "", trackTotal: "" }, "mp3");
	assert.equal(Buffer.from(noTrack).includes(Buffer.from("TRCK")), false);
	const withTrack = ctx.appYaCore.tagAudioBuffer(bytes, { trackNumber: "2", trackTotal: "" }, "mp3");
	assert.equal(Buffer.from(withTrack).includes(Buffer.from("TRCK")), true);
});

test("floating quality menus fit even a small visual viewport and oversized content", () => {
	const ctx = context({ document: { documentElement: {} }, window: { innerWidth: 1000, innerHeight: 800,
		visualViewport: { width: 300, height: 200, offsetLeft: 10, offsetTop: 20 } } });
	const menu = { style: { left: "290px", top: "190px", maxHeight: "480px" },
		getBoundingClientRect: () => ({ width: 320, height: 480 }) };
	ctx.appYaCore.fitMenuToViewport(menu);
	assert.equal(menu.style.maxWidth, "284px");
	assert.equal(menu.style.maxHeight, "184px");
	assert.ok(parseFloat(menu.style.left) >= 18);
	assert.ok(parseFloat(menu.style.left) + 284 <= 302);
	assert.ok(parseFloat(menu.style.top) >= 28);
	assert.ok(parseFloat(menu.style.top) + 184 <= 212);
});

test("job lookup cannot swap video and audio downloads of the same Reel", async () => {
	const ctx = context({ chrome: { runtime: {}, storage: { local: { get: async () => ({}) } } } });
	run(ctx, "js/background/media-jobs.js");
	const tracker = ctx.mediaJobTracker;
	const task = { source: "instagram", entityId: "same-reel", itemId: "same:1", formatId: "720", kind: "video", filename: "video.mp4",
		url: "https://video.fbcdn.net/reel.mp4", pageUrl: "https://www.instagram.com/reel/same-reel/" };
	const video = await tracker.queue(task, 1);
	const audio = await tracker.queue({ ...task, kind: "audio", filename: "audio.m4a" }, 1);
	assert.notEqual(video.taskId, audio.taskId);
	assert.equal((await tracker.getJob(task.source, task.entityId, null, { taskId: video.taskId })).kind, "video");
	assert.equal((await tracker.getJob(task.source, task.entityId, null, { kind: "audio" })).taskId, audio.taskId);
});

test("progress phases never revert on a delayed network update and status names the output type", () => {
	const states = context().appYaCore.jobState;
	const processing = { taskId: "one", kind: "audio", state: "processing", phase: "processing", percent: 45 };
	const stale = { ...processing, state: "processing", phase: "audio", percent: 98 };
	assert.equal(states.merge(processing, stale).percent, 45);
	assert.match(states.describe({ kind: "audio", state: "completed" }), /^Аудио/);
	assert.match(states.describe({ kind: "video", state: "completed" }), /^Видео/);
});

test("audio extraction produces a tagged audio-only MP4 from a real video without re-encoding", async () => {
	const ctx = context({ setTimeout, clearTimeout, DOMException, performance });
	run(ctx, "js/core/mp4-muxer.js");
	run(ctx, "js/sites/youtube/progressive.js");
	// Fixture: one second of generated black video plus a 440 Hz AAC tone.
	const input = new Uint8Array(fs.readFileSync(path.join(root, "test/fixtures/audio-extraction.mp4")));
	const output = await ctx.appYaMediaProcessing.extractAudio(input, { title: "Synthetic tone", author: "Fixture" });
	const mp4 = ctx.appYaMp4;
	const moov = mp4.parseBoxes(output).find((box) => box.type === "moov");
	const tracks = mp4.parseBoxes(output, moov.payloadOffset, moov.offset + moov.size).filter((box) => box.type === "trak");
	assert.equal(tracks.length, 1);
	assert.equal(mp4.getTrackKind(output, tracks[0]), "audio");
	assert.ok(Buffer.from(output).includes(Buffer.from("Synthetic tone")));
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(ctx.appYaMediaProcessing.extractAudio(input, { signal: controller.signal }), { name: "AbortError" });
});
