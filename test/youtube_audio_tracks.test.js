const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const videoId = "jxx854O-Y64";
const cdn = "https://r.googlevideo.com/videoplayback";
const audio = (id, tags, bitrate, defaults = {}) => ({
	itag: 140,
	mimeType: 'audio/mp4; codecs="mp4a.40.2"',
	audioQuality: "AUDIO_QUALITY_MEDIUM",
	audioTrack: { id, ...defaults },
	url: `${cdn}?itag=140&xtags=${encodeURIComponent(tags)}`,
	bitrate,
});

function setup() {
	const english = audio("en-US.10", "acont=dubbed-auto:lang=en-US", 160000,
		{ audioIsDefault: true, isAutoDubbed: true });
	const spanish = audio("es-US.10", "acont=dubbed-auto:lang=es-US", 140000,
		{ isAutoDubbed: true });
	const russian = audio("ru.4", "acont=original:lang=ru", 128000);
	const data = {
		videoDetails: { videoId, title: "Multiple audio tracks" },
		streamingData: {
			formats: [{ itag: 18, url: `${cdn}?itag=18`, width: 360, height: 640,
				mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"' }],
			adaptiveFormats: [english, spanish, russian, {
				itag: 299, url: `${cdn}?itag=299`, width: 1080, height: 1920, fps: 60, qualityLabel: "1080p60",
				mimeType: 'video/mp4; codecs="avc1.640028"',
			}],
		},
	};
	let selected = "und";
	const player = {
		getVideoData: () => ({ video_id: videoId }),
		getPlayerResponse: () => data,
		getAudioTrack: () => ({ id: "251;variant", dc: { id: selected } }),
	};
	const adjacent = { ...player, getVideoData: () => ({ video_id: "abcdefghijk" }),
		getAudioTrack: () => ({ dc: { id: "en-US.10" } }) };
	const context = vm.createContext({
		URL, console,
		location: new URL(`https://www.youtube.com/shorts/${videoId}`),
		document: { querySelector: () => player, querySelectorAll: () => [adjacent, player] },
	});
	for (const file of [
		"core/sources", "generated/source-catalog", "core/url-policy", "core/media",
		"core/filename-builder", "core/format-planner", "core/download-planner",
		"sites/youtube/media", "sites/youtube/main", "sites/youtube/background",
	]) vm.runInContext(fs.readFileSync(path.join(__dirname, "../js", `${file}.js`), "utf8"), context, { filename: file });
	const core = context.appYaCore;
	const resolve = () => context.appYaYoutubeResolveMedia(videoId);
	const plan = (entity) => core.downloadPlanner.plan({
		entity, item: { ...entity.items[0], metadata: entity.metadata }, kind: "video",
	});
	return { core, resolve, plan, data, english, spanish, russian, youtube: context.appYaYoutubeMedia,
		select: (id) => { selected = id; } };
}

test("Shared itags keep distinct languages and prefer the original until the current player selects another track", async () => {
	const fixture = setup();
	const { core, english, spanish, russian, youtube, resolve, plan, select } = fixture;
	const cipherRussian = { ...russian, url: undefined, signatureCipher: "s=signature" };
	const raw = youtube.mergeRawFormats([cipherRussian, english], [spanish, russian]);
	assert.deepEqual(Array.from(raw, (rep) => rep.audioTrack.id), ["ru.4", "en-US.10", "es-US.10"]);
	assert.equal(raw[0].url, russian.url, "A direct URL replaces only the cipher for the same language");

	const { entity } = await resolve();
	const defaultTask = plan(entity);
	assert.equal(defaultTask.audioTrackId, "ru.4");
	assert.equal(defaultTask.audioFormatId, "140:ru.4");
	assert.equal(defaultTask.audioUrl, russian.url);
	assert.equal(defaultTask.fallbackUrl, undefined, "Unlabeled muxed video cannot silently replace the chosen audio");

	select("es-US.10");
	const selectedTask = plan((await resolve()).entity);
	assert.equal(selectedTask.audioTrackId, "es-US.10");
	assert.equal(selectedTask.audioUrl, spanish.url);
	assert.equal(selectedTask.formatId, defaultTask.formatId);
	assert.notEqual(core.createMediaTaskId(selectedTask), core.createMediaTaskId(defaultTask));

	select("ru.4");
	const refreshed = await core.sources.get("youtube").refreshQueuedTask(selectedTask, 1);
	assert.equal(refreshed.audioUrl, spanish.url, "Refreshing signed URLs preserves the track queued earlier");
	assert.equal(core.createMediaTaskId(refreshed), core.createMediaTaskId(selectedTask));
});

test("An unavailable native selection never downloads an English dub in its place", async () => {
	const { select, resolve, plan } = setup();
	select("de.4");
	const result = await resolve();
	assert.equal(result.code, "AUDIO_TRACK_UNAVAILABLE");
	assert.equal(plan(result.entity), null);
});

test("profile pairs wait for the requested language and stop at the first playable pair", async () => {
	const { youtube, data, english, russian } = setup();
	const video = data.streamingData.adaptiveFormats.at(-1);
	for (const language of ["en-US.10", "ru.4", "es-US.10"]) {
		const seen = [];
		const result = await youtube.resolveProfiles([0,1,2,3,4], async index => {
			seen.push(index);
			return { streamingData: { adaptiveFormats: [[video], [english], [russian], []][index] } };
		}, { requestedAudioTrack: language });
		assert.deepEqual(seen, language === "en-US.10" ? [0,1] : [0,1,2,3]);
		assert.equal(youtube.hasUsableMedia([], result.adaptive, language), language !== "es-US.10");
	}
});
