const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup({ stalledCover = false, reserveSuccess = true, audioBytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64]) } = {}) {
	const clicks = [];
	const updates = [];
	const tags = [];
	const requests = [];
	const messages = [];
	let coverAborted = false;
	const context = vm.createContext({
		Blob,
		AbortController,
		Date,
		Math,
		console,
		setTimeout: (callback, ms) => setTimeout(callback, ms === 10000 ? 0 : ms),
		clearTimeout,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame() {},
		URL: {
			createObjectURL: () => "blob:https://music.yandex.ru/audio",
			revokeObjectURL() {},
		},
		document: {
			body: { appendChild() {} },
			createElement: () => ({
				click() { clicks.push(this.download); },
				remove() {},
			}),
		},
		fetch: async (url, options) => {
			requests.push({ url, credentials: options.credentials });
			if (url.includes("cover") && stalledCover)
				return new Promise((_, reject) => options.signal.addEventListener("abort", () => {
					coverAborted = true;
					reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
				}, { once: true }));
			const bytes = url.includes("cover")
				? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
				: audioBytes;
			let read = false;
			return {
				ok: true,
				status: 200,
				headers: { get: (name) => name === "content-length" ? String(bytes.length) : null },
				body: { getReader: () => ({
					read: async () => {
						if (read) return { done: true };
						read = true;
						return { done: false, value: bytes };
					},
				}) },
			};
		},
		chrome: {
			runtime: {
				onMessage: { addListener() {} },
				sendMessage: async (message) => {
					messages.push(message);
					return { success: reserveSuccess };
				},
			},
		},
		appYaCore: {
			createMediaTaskId: () => "media:yandex:track:mp3",
			tagAudioBuffer: (bytes, metadata, container) => {
				tags.push({ metadata, container });
				return bytes;
			},
		},
	});
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/audio-format.js"), "utf8"), context);
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/download-runner.js"), "utf8"), context);
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/extension/download-output.js"), "utf8"), context);
	const run = (overrides = {}) => context.appYaCore.executeTabDownload({
		source: "yandex",
		url: "https://storage.yandex.net/track.mp3",
		filename: "track.mp3",
		mime: "audio/mpeg",
		container: "mp3",
		coverUrl: "https://avatars.yandex.net/cover.jpg",
		requireCover: true,
		metadata: { title: "Track", artist: "Artist", album: "Album" },
		processors: [{ type: "audio-tag" }],
		...overrides,
	}, { onJobUpdate: (job) => updates.push(job.state) });
	return { run, clicks, updates, tags, requests, messages, get coverAborted() { return coverAborted; } };
}

test("Yandex audio embeds cover and tags before browser handoff", async () => {
	const h = setup();
	const result = await h.run();
	assert.equal(result.pending, true);
	assert.deepEqual(h.clicks, ["track.mp3"]);
	assert.equal(h.requests[0].credentials, "omit");
	assert.equal(h.requests[1].credentials, "omit");
	assert.deepEqual(Array.from(h.tags[0].metadata.coverData), [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
	assert.equal(h.tags[0].metadata.title, "Track");
	assert.equal(h.tags[0].container, "mp3");
	assert.ok(h.updates.includes("saving"));
});

test("Yandex tags the actual MP3 bytes and corrects the file extension when lossless falls back", async () => {
	const h = setup();
	await h.run({ container: "flac", mime: "audio/flac", filename: "track.flac" });
	assert.equal(h.tags[0].container, "mp3");
	assert.deepEqual(h.clicks, ["track.mp3"]);
	const reservation = h.messages.find((message) => message.action === "appya.media.blob.reserve");
	assert.equal(reservation.data.task.filename, "track.mp3");
	assert.equal(reservation.data.task.mime, "audio/mpeg");
});

test("Yandex audio does not save without a cover, even when its fetch stalls", async () => {
	const h = setup({ stalledCover: true });
	await assert.rejects(h.run(), (error) => error.code === "COVER_FETCH_FAILED");
	assert.equal(h.coverAborted, true);
	assert.deepEqual(h.clicks, []);
	assert.deepEqual(h.tags, []);
	assert.equal(h.requests[1].credentials, "omit");
});

test("Yandex preserves audio and text tags when optional artwork stalls", async () => {
	const h = setup({ stalledCover: true });
	assert.equal((await h.run({ requireCover: false })).pending, true);
	assert.equal(h.coverAborted, true);
	assert.deepEqual(h.clicks, ["track.mp3"]);
	assert.equal(h.tags[0].metadata.coverData, undefined);
	assert.equal(h.tags[0].metadata.artist, "Artist");
});

test("Yandex audio reports absent cover and rejected browser handoff", async () => {
	const missingCover = setup();
	await assert.rejects(missingCover.run({ coverUrl: null }), (error) => error.code === "COVER_UNAVAILABLE");
	assert.deepEqual(missingCover.clicks, []);
	const rejected = setup({ reserveSuccess: false });
	await assert.rejects(rejected.run(), (error) => error.code === "BROWSER_TRACKING_UNAVAILABLE");
	assert.deepEqual(rejected.clicks, []);
});

test("Yandex identifies a site document instead of audio before tagging or saving", async () => {
	const h = setup({ audioBytes: new TextEncoder().encode("<html>login</html>") });
	await assert.rejects(h.run(), (error) => error.code === "MEDIA_RESPONSE_NOT_AUDIO");
	assert.deepEqual(h.tags, []);
	assert.deepEqual(h.clicks, []);
});
