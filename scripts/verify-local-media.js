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
const { id3, id3v4 } = require("../test/fixtures/audio");
let renderer;

// Node has no Web Audio. Run with Electron for its native decoder or use
// FFmpeg as a local decoder when running this file with Node.
class OfflineAudioContext {
	async decodeAudioData(bytes) {
		const input = Buffer.from(bytes);
		let data;
		if (renderer) {
			const js = 'new OfflineAudioContext(2, 1, 44100).decodeAudioData(Uint8Array.fromBase64("' +
				input.toString("base64") + '").buffer).then(audio => audio.getChannelData(0))';
			data = await renderer.executeJavaScript(js);
		} else {
			const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "f32le", "-ac", "1", "-ar", "44100", "-"],
				{ windowsHide: true, input });
			data = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
		}
		return { numberOfChannels: 1, sampleRate: 44100, length: data.length, getChannelData: () => data };
	}
}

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
	const packetOffsets = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_packets",
		"-show_entries", "packet=pos", "-of", "json", mp3], { windowsHide: true })).packets;
	const split = Number(packetOffsets[Math.floor(packetOffsets.length / 2)].pos);
	const sourceMp3 = fs.readFileSync(mp3);
	media.set("https://cf-media.sndcdn.com/mp3.m3u8", Buffer.from("#EXTM3U\none.mp3\ntwo.mp3\n#EXT-X-ENDLIST"));
	media.set("https://cf-media.sndcdn.com/one.mp3", Buffer.concat([id3, sourceMp3.subarray(0, split)]));
	media.set("https://cf-media.sndcdn.com/two.mp3", Buffer.concat([id3v4, sourceMp3.subarray(split)]));
	const flac = file("noise.flac", "https://test.yandex.net/test.flac", ...noise, "-c:a", "flac");
	const cover = file("cover.jpg", "https://i1.sndcdn.com/test.jpg", ...bars, "-frames:v", "1");
	media.set("https://avatars.yandex.net/test.jpg", fs.readFileSync(cover));
	media.set("https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg", fs.readFileSync(cover));
	media.set("https://i.ytimg.com/vi/abcdefghijk/missing.jpg", Buffer.from("<html>error</html>"));
	const fragment = ["-movflags", "+frag_keyframe+empty_moov+default_base_moof"];
	const video = file("video.mp4", "https://r.googlevideo.com/videoplayback?itag=137", ...bars, "-c:v", "libx264", ...fragment);
	const audio = file("audio.m4a", "https://r.googlevideo.com/videoplayback?itag=140", ...noise, "-c:a", "aac", ...fragment);
	file("audio.webm", "https://r.googlevideo.com/videoplayback?itag=251", ...noise, "-c:a", "libopus");
	const segment = ffmpeg(...noise, "-t", "0.5", "-c:a", "aac", "-f", "adts", "-");
	media.set("https://cf-media.sndcdn.com/test.m3u8", Buffer.from("#EXTM3U\none.aac\ntwo.aac\n#EXT-X-ENDLIST"));
	media.set("https://cf-media.sndcdn.com/one.aac", Buffer.concat([id3, segment]));
	media.set("https://cf-media.sndcdn.com/two.aac", Buffer.concat([id3v4, segment]));
	const movie = file("movie.mp4", "https://test.cdninstagram.com/movie.mp4", "-i", video, "-i", audio, "-c", "copy", "-movflags", "+faststart");
	media.set("https://r.googlevideo.com/videoplayback?itag=18", fs.readFileSync(movie));
	return { media, mp3, flac, video, audio };
}

function mockFetch(media) {
	return async (url, options) => {
		const bytes = media.get(String(url));
		if (!bytes) throw new Error("Unexpected fixture URL " + url);
		if (!url.includes("googlevideo.com") && options.credentials !== "omit") throw new Error("Unexpected credentials for " + url);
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

const youtube = {
	source: "youtube", pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
	coverUrl: "https://i.ytimg.com/vi/abcdefghijk/missing.jpg",
	coverAlternatives: ["https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"],
};
const jobs = [
	{ source: "soundcloud", kind: "audio", container: "mp3", mime: "audio/mpeg",
		pageUrl: "https://soundcloud.com/test/fixture", url: "https://cf-media.sndcdn.com/test.mp3",
		coverUrl: "https://i1.sndcdn.com/test.jpg", processors: [{ type: "audio-tag" }] },
	{ source: "soundcloud", kind: "audio", container: "mp3", mime: "audio/mpeg", variant: "hls-mp3",
		pageUrl: "https://soundcloud.com/test/fixture", url: "https://cf-media.sndcdn.com/mp3.m3u8",
		coverUrl: "https://i1.sndcdn.com/test.jpg", processors: [{ type: "audio-tag" }] },
	{ source: "soundcloud", kind: "audio", container: "mp3", mime: "audio/mpeg", transcode: true,
		pageUrl: "https://soundcloud.com/test/fixture", url: "https://cf-media.sndcdn.com/test.m3u8",
		coverUrl: "https://i1.sndcdn.com/test.jpg", processors: [{ type: "audio-tag" }] },
	{ source: "yandex", kind: "audio", container: "flac", mime: "audio/flac",
		pageUrl: "https://music.yandex.ru/track/1", url: "https://test.yandex.net/test.flac",
		coverUrl: "https://avatars.yandex.net/test.jpg", processors: [{ type: "audio-tag" }] },
	{ ...youtube, kind: "audio", container: "mp3", mime: "audio/mpeg", transcode: true,
		url: "https://r.googlevideo.com/videoplayback?itag=140", processors: [{ type: "audio-tag" }] },
	{ ...youtube, kind: "audio", container: "mp3", mime: "audio/mpeg", transcode: true, variant: "opus",
		url: "https://r.googlevideo.com/videoplayback?itag=251", processors: [{ type: "audio-tag" }] },
	{ ...youtube, kind: "video", container: "mp4", mime: "video/mp4",
		url: "https://r.googlevideo.com/videoplayback?itag=18", processors: [{ type: "metadata" }] },
	{ ...youtube, kind: "video", container: "mp4", mime: "video/mp4",
		url: "https://r.googlevideo.com/videoplayback?itag=137",
		requiresMerge: true, audioUrl: "https://r.googlevideo.com/videoplayback?itag=140",
		audioContainer: "m4a", audioMime: "audio/mp4", processors: [{ type: "mux" }] },
	{ source: "instagram", kind: "audio", container: "m4a", mime: "audio/mp4",
		pageUrl: "https://www.instagram.com/reel/test/", url: "https://test.cdninstagram.com/movie.mp4",
		processors: [{ type: "audio-extract" }] },
];

const bundleNames = ["mp3-encoder.js", "mp4-tools.js", "media-offscreen.js"];
const bundleFile = (browser, name) => path.resolve(__dirname, "../dist", browser, "assets", name);

function fixtureTask(browser, spec) {
	const runId = [browser, spec.source, spec.processors[0].type, spec.variant || (spec.transcode && "aac")].filter(Boolean).join("-");
	const filename = runId + "." + spec.container;
	const job = { ...spec, entityId: spec.source === "youtube" ? "abcdefghijk" : "1", itemId: "1", formatId: spec.container, filename,
		metadata: { title: "Тест", artist: "yydl", album: "Демо", albumArtist: "Студия", year: 2026,
			genre: "Test", trackNumber: 2, trackTotal: 7, composer: "Автор", comment: "Описание",
			isrc: "XX-ABC-26-12345", bpm: 115, durationMs: 1000, publisher: "Издатель" }, requireCover: !!spec.coverUrl };
	return { job, runId };
}

function loadBundle(browser, media) {
	const listeners = [];
	const runtime = { onMessage: { addListener: fn => listeners.push(fn) } };
	const ctx = vm.createContext({
		chrome: { runtime }, console, URL, URLSearchParams, TextEncoder, TextDecoder, Blob, OfflineAudioContext,
		AbortController, AbortSignal, DOMException, performance, setTimeout, clearTimeout, setInterval,
		clearInterval, queueMicrotask, Response, Headers, ReadableStream, WritableStream, fetch: mockFetch(media),
	});
	for (const name of bundleNames) {
		const src = bundleFile(browser, name);
		vm.runInContext(fs.readFileSync(src, "utf8"), ctx, { filename: name });
	}
	const target = "appya.site.offscreen";
	const send = message => {
		let reply;
		for (const listener of listeners) listener({ target, ...message }, {}, result => { reply = result; });
		return reply;
	};
	return async (spec, dir) => {
		const { job, runId } = fixtureTask(browser, spec);
		const { filename } = job;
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
					assert.equal(blob.type, spec.mime);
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
		...(aac && stream === "a" ? ["-t", "1"] : []), "-f", "hash", "-").toString().trim();
	const aac = ["mp4", "m4a"].includes(job.container);
	const audio = info.streams.filter(s => s.codec_type === "audio");
	assert.equal(audio.length, 1);
	assert.equal(audio[0].codec_name, aac ? "aac" : job.container);
	const original = aac ? inputs.audio : inputs[job.container];
	// Remuxing can signal the AAC encoder's end padding in an edit list.
	// Compare every encoded packet and the first full second of decoded PCM.
	if (aac) {
		const encoded = src => ffmpeg("-i", src, "-map", "0:a:0", "-c", "copy", "-f", "hash", "-").toString();
		assert.equal(encoded(file), encoded(original));
	}
	if (job.transcode) {
		// Lossy encoding changes every sample. Check for full-length, non-silent audio.
		const pcm = ffmpeg("-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "44100", "-f", "f32le", "-");
		const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
		assert.ok(samples.length >= 44100 * .95 && samples.length < 44100 * 1.2);
		for (const part of [samples.subarray(0, 22050), samples.subarray(22050)])
			assert.ok(part.reduce((sum, n) => sum + n * n, 0) > .01);
	} else assert.equal(hash(file, "a"), hash(original, "a"));
	const video = info.streams.filter(s => s.codec_type === "video" && !s.disposition.attached_pic);
	if (job.coverUrl) {
		const covers = info.streams.filter(s => s.disposition.attached_pic);
		assert.equal(covers.length, 1);
		assert.equal(covers[0].codec_name, job.coverCodec || "mjpeg");
		const tags = Object.fromEntries(Object.entries(info.format.tags).map(([k, v]) => [k.toLowerCase(), v]));
		assert.equal(tags.title, "Тест");
		assert.equal(tags.artist, "yydl");
		assert.equal(tags.album, "Демо");
		assert.equal(tags.album_artist, "Студия");
		assert.equal(tags.genre, "Test");
		assert.equal(tags.date, "2026");
		assert.equal(tags.composer, "Автор");
		assert.equal(tags.comment ?? tags["comment-und"], "Описание");
		assert.equal(tags.track, job.container === "flac" ? "2" : "2/7");
		if (job.container === "mp3") {
			const bytes = fs.readFileSync(file);
			for (const tag of ["WOAS", "TSRC", "TBPM", "TLEN", "TPUB", job.coverCodec === "png" ? "image/png" : "image/jpeg"])
				assert.ok(bytes.includes(Buffer.from(tag)), tag);
		}
	}
	if (job.kind === "video") {
		assert.equal(video[0]?.codec_name, "h264");
		assert.equal(hash(file, "v"), hash(inputs.video, "v"));
	} else assert.equal(video.length, 0);
	console.log(path.basename(file), fs.statSync(file).size, "bytes OK");
}

// Optional real browsers: node scripts/verify-local-media.js <path-to-playwright-core>
// Only blob: reads go through the native fetch implementation. All fixture
// responses, including byte ranges, come from the same in-memory map as in Node.
async function checkBrowser(engine, browser, inputs, dir) {
	const instance = await engine.launch({ headless: true, ...(browser === "chrome" && { channel: "chrome" }) });
	try {
		const page = await instance.newPage();
		await page.route("**/*", route => route.abort());
		const webp = "https://i.ytimg.com/vi_webp/abcdefghijk/test.webp";
		const truncated = "https://i.ytimg.com/vi/abcdefghijk/truncated.jpg";
		inputs.media.set(truncated, Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]));
		inputs.media.set(webp, ffmpeg("-i", path.join(dir, "cover.jpg"), "-frames:v", "1", "-f", "webp", "-"));
		await page.evaluate(entries => {
			globalThis.fixtureMedia = new Map(entries.map(([url, bytes]) => [url, Uint8Array.fromBase64(bytes)]));
			globalThis.readFixtureBlob = globalThis.fetch.bind(globalThis);
			(globalThis.chrome ||= {}).runtime = { onMessage: { addListener() {} } };
		}, Array.from(inputs.media, ([url, contents]) => [url, contents.toString("base64")]));
		await page.addScriptTag({ content: "globalThis.fetch = (" + mockFetch + ")(globalThis.fixtureMedia);" });
		for (const name of bundleNames) await page.addScriptTag({ path: bundleFile(browser, name) });
		console.log(browser, instance.version());
		for (const entry of jobs) {
			const spec = entry.source === "youtube" ? { ...entry, coverAlternatives: [truncated, webp], coverCodec: "png" } : entry;
			const task = fixtureTask(browser, spec);
			const [download, output] = await Promise.all([
				page.waitForEvent("download", { timeout: 20000 }),
				page.evaluate(async ({ job, runId }) => {
					const core = globalThis.appYaCore;
					const source = core.sources.get(job.source);
					const valid = core.validateDownloadTask(job);
					let mime;
					globalThis.chrome.runtime.sendMessage = async ({ action, data }) => {
						if (action !== "appya.media.blob.reserve") return { success: false };
						const blob = await (await globalThis.readFixtureBlob(data.blobUrl)).blob();
						mime = blob.type;
						return { success: true };
					};
					await core.executeTabDownload(valid, {
						runId, fetchCredentials: source.fetchCredentials || "omit",
						postprocessMux: source.postprocessMux, signal: AbortSignal.timeout(15000), reportProgress() {},
					});
					return { mime, id: core.createMediaTaskId(valid), runId };
				}, task),
			]);
			assert.equal(output.mime, spec.mime);
			assert.equal(download.suggestedFilename(), task.job.filename);
			const file = path.join(dir, task.job.filename);
			await download.saveAs(file);
			assert.ok(await page.evaluate(({ id, runId }) => globalThis.appYaCore.downloadOutput.releaseBlob(id, runId), output));
			verify(file, spec, inputs);
		}
	} finally { await instance.close(); }
}

async function main() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yydl-media-"));
	try {
		const inputs = fixtures(dir);
		const playwright = !process.versions.electron && process.argv[2] && require(process.argv[2]);
		for (const browser of ["chrome", "firefox"]) {
			if (playwright) {
				await checkBrowser(browser === "chrome" ? playwright.chromium : playwright.firefox, browser, inputs, dir);
				continue;
			}
			const run = loadBundle(browser, inputs.media);
			for (const job of jobs) verify(await run(job, dir), job, inputs);
		}
	} finally {
		// Only the flat directory created by this invocation contains test outputs.
		for (const filename of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, filename));
		fs.rmdirSync(dir);
	}
}

async function check() {
	if (!process.versions.electron) return main();
	const { app, BrowserWindow } = require("electron");
	app.setPath("userData", path.resolve(__dirname, "../.cache/verification/appya-local-media"));
	await app.whenReady();
	const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true } });
	renderer = win.webContents;
	await win.loadURL("about:blank");
	await main();
	app.exit(0);
}

check().catch(error => {
	console.error(String(error.stack || error).slice(-1000));
	if (process.versions.electron) require("electron").app.exit(1);
	process.exitCode = 1;
});
