"use strict";

// Optional integration check after build:release. Only FFmpeg fixtures are used.
// Run both compiled processing pages without a site, a profile or network access.
const assert = require("node:assert/strict");
const { resolveObjectURL } = require("node:buffer");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

function ffmpeg(...args) {
	return execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-xerror", ...args], { windowsHide: true });
}

function fixtures(dir) {
	const media = new Map();
	const file = (name, url, ...args) => {
		const dest = path.join(dir, name);
		ffmpeg(...args, dest);
		media.set(url, fs.readFileSync(dest));
		return dest;
	};
	const noise = ["-f", "lavfi", "-i", "anoisesrc=seed=17:amplitude=0.01:sample_rate=44100:duration=1"];
	const bars = ["-f", "lavfi", "-i", "testsrc2=size=160x90:rate=15:duration=1"];
	const mp3 = file("noise.mp3", "https://cf-media.sndcdn.com/test.mp3", ...noise, "-c:a", "libmp3lame");
	const flac = file("noise.flac", "https://test.yandex.net/test.flac", ...noise, "-c:a", "flac");
	const cover = file("cover.jpg", "https://i1.sndcdn.com/test.jpg", ...bars, "-frames:v", "1");
	media.set("https://avatars.yandex.net/test.jpg", fs.readFileSync(cover));
	const fragment = ["-movflags", "+frag_keyframe+empty_moov+default_base_moof"];
	const video = file("video.mp4", "https://r.googlevideo.com/videoplayback?itag=137", ...bars, "-c:v", "libx264", ...fragment);
	const audio = file("audio.m4a", "https://r.googlevideo.com/videoplayback?itag=140", ...noise, "-c:a", "aac", ...fragment);
	file("movie.mp4", "https://test.cdninstagram.com/movie.mp4", "-i", video, "-i", audio, "-c", "copy");
	return { media, mp3, flac, video, audio };
}

function mockFetch(media) {
	return async (url, options) => {
		const bytes = media.get(String(url));
		assert.ok(bytes, "Unexpected fixture URL " + url);
		const range = new Headers(options?.headers).get("Range");
		if (!range) return new Response(bytes, { headers: { "Content-Length": bytes.length } });
		const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range);
		const end = Math.min(+to + 1, bytes.length);
		return new Response(bytes.subarray(+from, end), { status: 206, headers: {
			"Content-Range": "bytes " + from + "-" + (end - 1) + "/" + bytes.length,
			"Content-Length": end - from,
		} });
	};
}

const jobs = [
	{ source: "soundcloud", kind: "audio", container: "mp3", mime: "audio/mpeg",
		pageUrl: "https://soundcloud.com/test/fixture", url: "https://cf-media.sndcdn.com/test.mp3",
		coverUrl: "https://i1.sndcdn.com/test.jpg", processors: [{ type: "audio-tag" }] },
	{ source: "yandex", kind: "audio", container: "flac", mime: "audio/flac",
		pageUrl: "https://music.yandex.ru/track/1", url: "https://test.yandex.net/test.flac",
		coverUrl: "https://avatars.yandex.net/test.jpg", processors: [{ type: "audio-tag" }] },
	{ source: "youtube", kind: "video", container: "mp4", mime: "video/mp4",
		pageUrl: "https://www.youtube.com/watch?v=abcdefghijk", url: "https://r.googlevideo.com/videoplayback?itag=137",
		requiresMerge: true, audioUrl: "https://r.googlevideo.com/videoplayback?itag=140",
		audioContainer: "m4a", audioMime: "audio/mp4", processors: [{ type: "mux" }] },
	{ source: "instagram", kind: "audio", container: "m4a", mime: "audio/mp4",
		pageUrl: "https://www.instagram.com/reel/test/", url: "https://test.cdninstagram.com/movie.mp4",
		processors: [{ type: "audio-extract" }] },
];

function loadBundle(browser, media) {
	const listeners = [];
	const runtime = { onMessage: { addListener: fn => listeners.push(fn) } };
	const ctx = vm.createContext({
		chrome: { runtime }, console, URL, URLSearchParams, TextEncoder, TextDecoder, Blob,
		AbortController, AbortSignal, DOMException, performance, setTimeout, clearTimeout, setInterval,
		clearInterval, queueMicrotask, Response, Headers, ReadableStream, WritableStream, fetch: mockFetch(media),
	});
	for (const name of ["mp3-encoder.js", "mp4-tools.js", "media-offscreen.js"]) {
		const src = path.resolve(__dirname, "../dist", browser, "assets", name);
		vm.runInContext(fs.readFileSync(src, "utf8"), ctx, { filename: name });
	}
	const target = "appya.site.offscreen";
	const send = message => {
		let reply;
		for (const listener of listeners) listener({ target, ...message }, {}, result => { reply = result; });
		return reply;
	};
	return async (spec, dir) => {
		const runId = browser + "-" + spec.source;
		const filename = runId + "." + spec.container;
		const job = { ...spec, entityId: "1", itemId: "1", formatId: spec.container, filename,
			metadata: { title: "Тест", artist: "yydl" }, requireCover: !!spec.coverUrl };
		const taskId = ctx.appYaCore.createMediaTaskId(job);
		const file = path.join(dir, filename);
		let url, timeout;
		const result = await new Promise((resolve, reject) => {
			timeout = setTimeout(() => {
				send({ action: "cancel", taskId, runId });
				reject(new Error("Timed out " + runId));
			}, 15000);
			runtime.sendMessage = async ({ action, data }) => {
				if (action === target + ".save") {
					assert.equal(data.runId, runId);
					assert.equal(data.filename, filename);
					url = data.blobUrl;
					const blob = resolveObjectURL(url);
					fs.writeFileSync(file, new Uint8Array(await blob.arrayBuffer()), { flag: "wx" });
				}
				if (action === target + ".result") resolve(data);
				return { success: true };
			};
			const reply = send({ action: "run", job, runId });
			assert.ok(reply?.accepted, runId + ": " + reply?.error);
		}).finally(() => clearTimeout(timeout));
		assert.ok(result.pending && result.success, runId + ": " + result.error);
		assert.equal(result.taskId, taskId);
		assert.equal(result.runId, runId);
		assert.ok(resolveObjectURL(url));
		assert.ok(send({ action: "cancel", taskId, runId }).success);
		assert.equal(resolveObjectURL(url), undefined);
		return file;
	};
}

function verify(file, job, inputs) {
	const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file],
		{ windowsHide: true, encoding: "utf8" }));
	const hash = (src, stream) => ffmpeg("-i", src, "-map", "0:" + stream + ":0",
		...(!job.coverUrl && stream === "a" ? ["-t", "1"] : []), "-f", "hash", "-").toString().trim();
	const tagged = Boolean(job.coverUrl);
	const audio = info.streams.filter(s => s.codec_type === "audio");
	assert.equal(audio.length, 1);
	assert.equal(audio[0].codec_name, tagged ? job.container : "aac");
	const original = tagged ? inputs[job.container] : inputs.audio;
	// Remuxing can signal the AAC encoder's end padding in an edit list.
	// Compare every encoded packet and the first full second of decoded PCM.
	if (!tagged) {
		const encoded = src => ffmpeg("-i", src, "-map", "0:a:0", "-c", "copy", "-f", "hash", "-").toString();
		assert.equal(encoded(file), encoded(original));
	}
	assert.equal(hash(file, "a"), hash(original, "a"));
	const video = info.streams.filter(s => s.codec_type === "video");
	if (tagged) {
		assert.equal(video[0]?.disposition.attached_pic, 1);
		const tags = Object.fromEntries(Object.entries(info.format.tags).map(([k, v]) => [k.toLowerCase(), v]));
		assert.equal(tags.title, "Тест");
		assert.equal(tags.artist, "yydl");
	} else if (job.requiresMerge) {
		assert.equal(video[0]?.codec_name, "h264");
		assert.equal(hash(file, "v"), hash(inputs.video, "v"));
	} else assert.equal(video.length, 0);
	console.log(path.basename(file), fs.statSync(file).size, "bytes OK");
}

async function main() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yydl-media-"));
	try {
		const inputs = fixtures(dir);
		for (const browser of ["chrome", "firefox"]) {
			const run = loadBundle(browser, inputs.media);
			for (const job of jobs) verify(await run(job, dir), job, inputs);
		}
	} finally {
		// Only the flat directory created by this invocation contains test outputs.
		for (const filename of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, filename));
		fs.rmdirSync(dir);
	}
}

main().catch(error => {
	console.error(String(error.stack || error).slice(-1000));
	process.exitCode = 1;
});
