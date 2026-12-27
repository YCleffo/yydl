const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

test("YouTube keeps captured formats available while checking the normal resolver profiles", async () => {
	const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
	assert.ok(manifest.content_scripts.some((entry) =>
		entry.world === "MAIN" && entry.run_at === "document_start" &&
		entry.js?.includes("js/sites/youtube/capture.js")));

	const videoId = "abcdefghijk";
	const player = {
		videoDetails: { videoId, title: "Captured video", author: "Channel" },
		streamingData: { formats: [{
			itag: 18,
			url: "https://r.googlevideo.com/videoplayback?itag=18",
			mimeType: 'video/mp4; codecs="avc1.42001e, mp4a.40.2"',
			height: 360,
		}] },
	};
	let fetchCalls = 0;
	let profileChecks = 0;
	const context = vm.createContext({
		URL,
		location: new URL(`https://www.youtube.com/watch?v=${videoId}`),
		fetch: () => {
			fetchCalls++;
			return Promise.resolve({
				ok: true,
				headers: { get: () => null },
				clone: () => ({ text: async () => JSON.stringify(player) }),
			});
		},
		document: { querySelector: () => null, getElementById: () => null },
	});
	for (const file of ["js/sites/youtube/capture.js", "js/sites/youtube/media.js", "js/sites/youtube/main.js"])
		vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
	context.appYaYoutubeMedia.getInnertubeClientProfiles = () => { profileChecks++; return []; };
	await context.fetch("https://www.youtube.com/youtubei/v1/player");
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(context.appYaYoutubeCapturedPlayers.get(videoId)?.videoDetails.title, "Captured video");
	const result = await context.appYaYoutubeResolvePageData(videoId);
	assert.equal(result.entity.title, "Captured video");
	assert.equal(result.entity.items[0].representations[0].id, "18");
	assert.equal(profileChecks, 1);
	assert.equal(fetchCalls, 1, "no profile requests are configured in this fixture");
});
