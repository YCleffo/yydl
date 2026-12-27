const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync, spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name));
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

test("YouTube finalizes merged video and audio as seekable progressive MP4",
	{ skip: hasFfmpeg ? false : "ffmpeg is unavailable" }, async () => {
	const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-mp4-test-"));
	const videoPath = path.join(fixtureDir, "video.mp4");
	const audioPath = path.join(fixtureDir, "audio.mp4");
	try {
		execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi",
			"-i", "testsrc2=size=64x64:rate=5", "-t", "1", "-c:v", "libx264",
			"-pix_fmt", "yuv420p", "-an", "-movflags", "+frag_keyframe+empty_moov",
			"-y", videoPath]);
		execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi",
			"-i", "sine=frequency=440:sample_rate=44100", "-t", "1", "-c:a", "aac",
			"-b:a", "64k", "-vn", "-movflags", "+frag_keyframe+empty_moov",
			"-y", audioPath]);
		const context = vm.createContext({ TextEncoder, TextDecoder, Blob, performance, console });
		vm.runInContext(read("js/core/mp4-muxer.js").toString("utf8"), context);
		vm.runInContext(read("js/sites/youtube/progressive.js").toString("utf8"), context);
		const video = fs.readFileSync(videoPath);
		const audio = fs.readFileSync(audioPath);
		const merged = context.appYaMp4.muxMp4(video, audio);
		assert.ok(context.appYaMp4.parseBoxes(merged).some((box) => box.type === "moof"));

		const result = await context.appYaYoutubeProgressive.remux(merged);
		const boxes = context.appYaMp4.parseBoxes(result);
		const moov = boxes.find((box) => box.type === "moov");
		const mdat = boxes.find((box) => box.type === "mdat");
		assert.ok(moov && mdat);
		assert.ok(moov.offset < mdat.offset, "sample index precedes media data");
		assert.equal(boxes.some((box) => box.type === "moof"), false);
		const tracks = context.appYaMp4.parseBoxes(result, moov.payloadOffset,
			moov.offset + moov.size).filter((box) => box.type === "trak");
		assert.equal(tracks.length, 2, "video and audio tracks are preserved");
	} finally {
		for (const file of [videoPath, audioPath]) {
			if (fs.existsSync(file)) fs.unlinkSync(file);
		}
		fs.rmdirSync(fixtureDir);
	}
});
