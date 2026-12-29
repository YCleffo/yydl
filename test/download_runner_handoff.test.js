const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { mp3Frame, id3, id3v4, flacHeader, flacFrame, invalidAudio } = require("./fixtures/audio");

function setup({ stalledCover = false, reserveSuccess = true, audioBytes = mp3Frame, realTags = false } = {}) {
	const clicks = [];
	const updates = [];
	const tags = [];
	const requests = [];
	const messages = [];
	let coverAborted = false;
	const context = vm.createContext({
		Blob,
		TextEncoder,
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
			const bytes = url.includes("broken-cover") ? new TextEncoder().encode("<html>Not an image</html>") : url.includes("cover")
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
			coverMime: require("../js/core/audio-tagger").coverMime,
			tagAudioBuffer: (bytes, metadata, container) => {
				tags.push({ metadata, container });
				return bytes;
			},
		},
	});
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/audio-format.js"), "utf8"), context);
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/mp4-muxer.js"), "utf8"), context);
	if (realTags) {
		for (const file of ["vendor/browser-id3-writer.6.0.0.js", "core/audio-tagger.js"])
			vm.runInContext(fs.readFileSync(path.join(__dirname, "../js", file), "utf8"), context);
	}
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/core/download-runner.js"), "utf8"), context);
	vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/extension/download-output.js"), "utf8"), context);
	const run = (overrides = {}, options = {}) => context.appYaCore.executeTabDownload({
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
	}, { onJobUpdate: (job) => updates.push(job.state), ...options });
	return { run, clicks, updates, tags, requests, messages, get coverAborted() { return coverAborted; } };
}

test("a successful HTTP response with HTML is never handed off as a tagged MP4", async () => {
	const h = setup({ audioBytes: new TextEncoder().encode("<html>not a movie</html>") });
	await assert.rejects(h.run({
		source: "youtube", kind: "video", mime: "video/mp4", container: "mp4",
		filename: "video.mp4", processors: [{ type: "metadata" }],
	}), { code: "MEDIA_RESPONSE_NOT_VIDEO" });
	assert.equal(h.requests.length, 1, "invalid media is rejected before fetching the cover");
	assert.equal(h.clicks.length, 0);
});

test("an invalid cover cannot replace a fallback image or become an APIC frame", async () => {
	const h = setup();
	const coverUrl = "https://avatars.yandex.net/broken-cover.jpg";
	await h.run({ coverUrl, coverAlternatives: ["https://avatars.yandex.net/cover.png"] });
	assert.equal(h.requests.length, 3);
	assert.equal(h.tags[0].metadata.coverData[0], 0x89);
	await assert.rejects(h.run({ coverUrl }), { code: "COVER_FETCH_FAILED" });
	assert.equal(h.clicks.length, 1);
});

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

test("incomplete frames, broken ID3 chains and metadata-only FLAC never reach tagging or handoff", async () => {
	for (const audioBytes of invalidAudio) {
		const h = setup({ audioBytes });
		await assert.rejects(h.run(), { code: "MEDIA_RESPONSE_NOT_AUDIO" });
		assert.equal(h.requests.length, 1, "reject before fetching the cover");
		assert.deepEqual(h.tags, []);
		assert.deepEqual(h.clicks, []);
		assert.ok(!h.updates.includes("saving"));
	}
});

test("real browser tagging replaces every leading tag and preserves audio frames", async () => {
	for (const prefix of [Buffer.alloc(0), id3, id3v4, Buffer.concat([id3, id3v4])]) {
		const h = setup({ audioBytes: Buffer.concat([prefix, mp3Frame]), realTags: true });
		let saved;
		await h.run({ requireCover: false, coverUrl: null }, { saveOutput(bytes) { saved = Buffer.from(bytes); } });
		assert.equal(saved.toString("ascii", 0, 3), "ID3");
		const length = saved.subarray(6, 10).reduce((size, n) => size * 128 + n, 0);
		assert.deepEqual(saved.subarray(10 + length), mp3Frame);
	}
	const h = setup({ audioBytes: Buffer.concat([flacHeader, flacFrame]), realTags: true });
	let flac;
	await h.run({ requireCover: false, coverUrl: null }, { saveOutput(bytes) { flac = Buffer.from(bytes); } });
	assert.equal(flac.toString("ascii", 0, 4), "fLaC");
	assert.deepEqual(flac.subarray(-flacFrame.length), flacFrame);
});

test("the first MP3 frame must include padding at each supported MPEG sample rate", async () => {
	const { inspectAudio } = require("../js/core/audio-format");
	for (const [header, size] of [
		["fffb9264", 418], // MPEG-1, 128 kbit/s, 44100 Hz + padding
		["fff38200", 209], // MPEG-2, 64 kbit/s, 22050 Hz + padding
		["ffe38200", 418], // MPEG-2.5, 64 kbit/s, 11025 Hz + padding
	]) {
		const frame = Buffer.alloc(size);
		frame.write(header, "hex");
		const read = (offset, length) => frame.subarray(offset, offset + length);
		assert.equal((await inspectAudio(size, read)).codec, "mp3");
		await assert.rejects(inspectAudio(size - 1, read), { code: "MEDIA_RESPONSE_NOT_AUDIO" });
	}
});
