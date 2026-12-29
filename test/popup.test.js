const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

const { compilePage, change, flush } = require("./helpers/ui.js");
let mount;
before(async () => { mount = await compilePage("popup"); });
const find = (node, predicate) => [...node.querySelectorAll("*")].find(predicate) || null;

function deferred() {
	let resolve;
	const promise = new Promise((done) => { resolve = done; });
	return { promise, resolve };
}

function setup(url, pageContext, { usePort = false } = {}) {
	const calls = { oauth: [], page: [], downloads: [] };
	const timers = new Map();
	const events = {};
	let timerId = 0;
	const port = {
		onMessage: { addListener: (fn) => { events.message = fn; } },
		onDisconnect: { addListener: (fn) => { events.disconnect = fn; } },
		disconnect() { events.closed = true; events.disconnect?.(); },
	};
	const chrome = {
		tabs: {
			query: async () => [{ id: 11, url }],
			sendMessage: async (_id, message) => {
				calls.page.push(message);
				if (message.action === "appya.download-current-media") {
					calls.downloads.push(message.kind);
					return { success: true };
				}
				return pageContext;
			},
			create: (value) => calls.oauth.push(value),
			onActivated: { addListener: (fn) => { events.activated = fn; }, removeListener: fn => { if (fn === events.activated) delete events.activated; } },
			onUpdated: { addListener: (fn) => { events.updated = fn; }, removeListener: fn => { if (fn === events.updated) delete events.updated; } },
		},
		storage: {
			local: { get: async () => ({}) },
			onChanged: { addListener() {} },
		},
		runtime: {
			...(usePort && { connect: (options) => { assert.equal(options.name, "appya.popup-updates"); return port; } }),
			sendMessage: async () => {
				return { success: true };
			},
			openOptionsPage() {},
		},
	};
	const { context, document, entry } = mount({
		chrome,
		setTimeout: (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; },
		clearTimeout: id => timers.delete(id),
	});
	const ids = new Proxy({}, { get: (_, id) => document.getElementById(id) });
	return { context, popup: entry.popup, ids, calls, timers, events };
}

test("Popup renders all available video qualities (including adaptive 1080p/4K) in quality-select dropdown", async () => {
	const entity = {
		source: "youtube",
		id: "mkbhdvideo1",
		title: "Apple Homeview Impressions: Not Convinced!",
		items: [
			{
				id: "video:0",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "18",
						kind: "video",
						url: "https://r.googlevideo.com/videoplayback?itag=18",
						height: 360,
						quality: "360p",
						hasAudio: true,
						hasVideo: true,
					},
				],
			},
		],
		metadata: {
			adaptiveFormats: [
				{
					id: "140",
					kind: "audio",
					url: "https://r.googlevideo.com/videoplayback?itag=140",
					mime: "audio/mp4",
					container: "m4a",
					hasAudio: true,
				},
				{
					id: "313",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=313",
					height: 2160,
					quality: "2160p",
				},
				{
					id: "137",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=137",
					height: 1080,
					quality: "1080p",
				},
				{
					id: "136",
					kind: "video",
					url: "https://r.googlevideo.com/videoplayback?itag=136",
					height: 720,
					quality: "720p",
				},
				{
					id: "140",
					kind: "audio",
					url: "https://r.googlevideo.com/videoplayback?itag=140",
				},
			],
		},
		bestThumbnail: {
			url: "https://i.ytimg.com/vi/mkbhdvideo1/maxres.jpg",
			width: 1280,
			height: 720,
		},
	};

	const env = setup("https://www.youtube.com/watch?v=mkbhdvideo1", {
		supported: true, source: "youtube", entity,
		capabilities: { downloadVideo: true, downloadAudio: true, downloadThumbnail: true },
	});
	await env.popup.refresh();
	const { ids } = env;
	const select = find(ids.mainView, (item) => item.localName === "select");
	assert.ok(select, "Select element must be rendered");

	// Verify options exist for 2160p, 1080p, 720p, 360p
	const options = [...select.children].map((opt) => opt.value);
	assert.ok(options.includes("313"), "2160p option exists");
	assert.ok(options.includes("137"), "1080p option exists");
	assert.ok(options.includes("136"), "720p option exists");
	assert.ok(options.includes("18"), "360p option exists");

	// Verify audio button is rendered
	const audioBtn = find(
		ids.mainView,
		(item) => item.dataset.label === "Скачать аудио",
	);
	assert.ok(audioBtn, "Audio download button must be rendered");
});

test("closing the popup releases the port, tab listeners and all timers even when a context is late", async () => {
    const env = setup("https://www.youtube.com/watch?v=abcdefghijk", youtubeContext(), { usePort: true });
    await flush();
    const late = deferred();
    env.context.chrome.tabs.sendMessage = () => late.promise;
    const pending = env.popup.pollContext();
    env.context.dispatchEvent(new env.context.Event("pagehide"));
    late.resolve(youtubeContext("Discard"));
    await pending;
    await flush();
    assert.equal(env.events.closed, true);
    assert.equal(env.events.activated, undefined);
    assert.equal(env.events.updated, undefined);
    assert.equal(env.timers.size, 0);
    assert.equal(env.ids.popup, null);
});

test("popup renders page metadata as text, never as HTML", async () => {
    const title = '<img src="bad"><b>Song</b>';
    const env = setup("https://www.youtube.com/watch?v=abcdefghijk", youtubeContext(title));
    await flush();
    assert.equal(env.ids.mainView.querySelector(".preview-title").textContent, title);
    assert.equal(env.ids.mainView.querySelector(".preview-title img"), null);
});

test("progress polling keeps the popup's preview and progress nodes and requests the exact task", async () => {
	const entity = { source: "youtube", type: "video", id: "abcdefghijk", title: "Stable preview" };
	const job = { source: "youtube", entityId: entity.id, kind: "video", taskId: "video-task", state: "downloading", phase: "video", percent: 10 };
	const env = setup("https://www.youtube.com/watch?v=abcdefghijk", { source: "youtube", supported: true, entity, capabilities: { downloadVideo: true }, job });
	await env.popup.refresh();
	await env.popup.pollJob();
	const preview = find(env.ids.mainView, (item) => item.className === "preview");
	const progress = find(env.ids.mainView, (item) => item.localName === "progress");
	let request;
	env.context.chrome.runtime.sendMessage = async (message) => { request = message; return { success: true, job: { ...job, percent: 23 } }; };
	await env.popup.pollJob();
	assert.equal(request.data.taskId, "video-task");
	assert.equal(request.data.kind, "video");
	assert.equal(find(env.ids.mainView, (item) => item.className === "preview"), preview);
	assert.equal(find(env.ids.mainView, (item) => item.localName === "progress"), progress);
	assert.equal(progress.value, 23);
});

const youtubeContext = (title = "Stable preview") => ({
	source: "youtube", supported: true, videoId: "abcdefghijk", selectedFormatId: "18",
	entity: { source: "youtube", id: "abcdefghijk", type: "video", title,
		items: [{ id: "abcdefghijk:0", kind: "video", representations: [
			{ id: "18", kind: "video", role: "muxed", hasAudio: true, height: 360, url: "https://r.googlevideo.com/a" },
			{ id: "22", kind: "video", role: "muxed", hasAudio: true, height: 720, url: "https://r.googlevideo.com/b" },
		] }] },
	resolver: { state: "resolving" }, capabilities: { downloadVideo: true },
});

test("popup continues polling when a detected video has no entity, then renders its formats", async () => {
	const later = youtubeContext("Resolved after opening");
	const env = setup("https://www.youtube.com/watch?v=abcdefghijk", { ...later, entity: null });
	await env.popup.refresh();
	assert.match(env.ids.mainView.textContent, /Видео обнаружено/);
	const timer = env.timers.get(env.popup.state.contextTimer);
	assert.ok(timer, "opening before format discovery must schedule an update");
	env.context.chrome.tabs.sendMessage = async () => ({ ...later, resolver: { state: "ready" } });
	await timer.fn();
	assert.match(env.ids.mainView.textContent, /Resolved after opening/);
	assert.ok(find(env.ids.mainView, (item) => item.localName === "select"));
});

test("same-track Yandex poll updates progress and keeps the preview node mounted", async () => {
	const context = { supported: true, source: "yandex", entity: { source: "yandex", id: "1", type: "audio", title: "Song" },
		capabilities: { downloadAudio: true } };
	const env = setup("https://music.yandex.ru/home", context);
	await env.popup.refresh();
	const preview = find(env.ids.mainView, (item) => item.className === "preview");
	const progress = find(env.ids.mainView, (item) => item.localName === "progress");
	env.context.chrome.tabs.sendMessage = async () => ({ ...context, job: { source: "yandex", entityId: "1", taskId: "song", kind: "audio",
		state: "downloading", phase: "downloading", bytesReceived: 950, percent: 49 } });
	await env.popup.pollContext();
	assert.equal(progress.value, 49);
	assert.equal(progress.dataset.visible, "true");
	assert.equal(find(env.ids.mainView, (item) => item.className === "preview"), preview);
	assert.match(env.ids.mainView.textContent, /49%/);
});

test("a slow refresh and an old task reply cannot replace the active tab or paint its progress", async () => {
	const expiredContext = deferred();
	const expiredJob = deferred();
	const url = "https://www.youtube.com/watch?v=abcdefghijk";
	const env = setup(url, youtubeContext("Original"));
	const chrome = env.context.chrome;
	const popup = env.popup;
	await popup.refresh();
	await popup.pollJob();
	const job = { source: "youtube", entityId: "abcdefghijk", taskId: "same-task", kind: "video", state: "downloading", phase: "video", percent: 75 };
	chrome.runtime.sendMessage = () => expiredJob.promise;
	const oldJob = popup.pollJob();
	chrome.tabs.sendMessage = (id) => id === 11 ? expiredContext.promise : Promise.resolve(youtubeContext("Active tab"));
	const oldRefresh = popup.refresh();
	await flush();
	chrome.tabs.query = async () => [{ id: 22, url }];
	chrome.runtime.sendMessage = async () => ({ success: true });
	await popup.refresh();
	expiredJob.resolve({ success: true, job });
	expiredContext.resolve(youtubeContext("Expired tab"));
	await Promise.all([oldJob, oldRefresh]);
	assert.equal(popup.state.tabId, 22);
	assert.equal(popup.state.context.job, null);
	assert.match(env.ids.mainView.textContent, /Active tab/);
	assert.doesNotMatch(env.ids.mainView.textContent, /Expired tab|75%/);
});

test("popup port ignores other tabs, emits live progress on existing nodes, and falls back after disconnect", async () => {
	const env = setup("https://www.youtube.com/watch?v=abcdefghijk", youtubeContext(), { usePort: true });
	await flush();
	const findProgress = () => find(env.ids.mainView, (item) => item.localName === "progress");
	const progress = findProgress();
	const select = find(env.ids.mainView, (item) => item.localName === "select");
	const valid = { taskId: "clip", source: "youtube", entityId: "abcdefghijk", tabId: 11, kind: "video",
		state: "downloading", phase: "video", percent: 23 };
	const emit = (job) => env.events.message({ action: "appya.media-popup-update", job });
	emit({ ...valid, tabId: 22, percent: 81 });
	assert.equal(progress.hasAttribute("value"), false);
	emit(valid);
	await flush();
	assert.equal(progress.value, 23);
	env.context.chrome.tabs.sendMessage = async () => youtubeContext();
	await env.popup.pollContext();
	assert.equal(findProgress(), progress, "identical context poll must not rebuild progress or quality controls");
	assert.equal(find(env.ids.mainView, (item) => item.localName === "select"), select);
	env.context.chrome.runtime.sendMessage = async (message) => ({
		success: true, ...(message.action === "appya.media.job.get" && { job: { ...valid, percent: 44 } }),
	});
	env.events.disconnect();
	await flush();
	assert.equal(progress.value, 44);
});

test("queue progress from the port is not undone by an older queue snapshot", async () => {
	const env = setup("https://www.youtube.com/watch?v=abcdefghijk", youtubeContext(), { usePort: true });
	const job = { taskId: "clip", generation: 1, revision: 1, title: "Clip", kind: "video", source: "youtube",
		entityId: "abcdefghijk", state: "downloading", phase: "video", percent: 10, tabId: 11, position: 1 };
	let stalePoll;
	env.context.chrome.runtime.sendMessage = async (message) => message.action === "appya.media.queue.get"
		? stalePoll?.promise || { success: true, jobs: [job] }
		: { success: true };
	await flush();
	const row = env.ids.queueView.children[1];
	stalePoll = deferred();
	env.events.message({ action: "appya.media-popup-update", job: null });
	const timer = env.timers.get(env.popup.state.queueTimer);
	const request = timer.fn();
	await flush();
	env.events.message({ action: "appya.media-popup-update", job: { ...job, revision: 2, percent: 72 } });
	stalePoll.resolve({ success: true, jobs: [job] });
	await request;
	assert.equal(env.ids.queueView.children[1], row);
	assert.match(row.textContent, /72%/);
});

test("an old cancel acknowledgment cannot cancel a new generation of the same popup job", async () => {
	const env = setup("https://www.youtube.com/watch?v=abcdefghijk", youtubeContext(), { usePort: true });
	const ack = deferred();
	let cancel;
	env.context.chrome.runtime.sendMessage = async (message) => {
		if (message.action === "appya.media.cancel") { cancel = message.data; return ack.promise; }
		return { success: true };
	};
	await flush();
	const emit = (job) => env.events.message({ action: "appya.media-popup-update", job });
	const first = { taskId: "clip", generation: 1, revision: 3, title: "Clip", kind: "video", source: "youtube",
		entityId: "abcdefghijk", state: "downloading", phase: "video", percent: 10, tabId: 11 };
	emit(first);
	await flush();
	const cancelButton = find(env.ids.mainView, (item) => item.localName === "button" && item.textContent === "Отменить");
	cancelButton.click();
	emit({ ...first, generation: 2, revision: 1, state: "queued", phase: "queued", percent: null });
	ack.resolve({ success: true });
	await flush();
	assert.equal(cancel.generation, 1);
	assert.equal(env.popup.state.context.job.generation, 2);
	assert.equal(env.popup.state.context.job.state, "queued");
});

test("latest quality choice wins despite a delayed emit and an older selection acknowledgment", async () => {
	const env = setup("https://www.youtube.com/watch?v=abcdefghijk", youtubeContext());
	await env.popup.refresh();
	const select = find(env.ids.mainView, (item) => item.localName === "select");
	const first = deferred();
	const last = deferred();
	const staleContext = deferred();
	env.context.chrome.tabs.sendMessage = (_id, message) => message.action === "appya.get-page-context"
		? staleContext.promise : message.formatId === "22" ? first.promise : last.promise;
	const pagePoll = env.popup.pollContext();
	const firstSelection = change(select, "22");
	const finalSelection = change(select, "18");
	last.resolve({ success: true, formatId: "18" });
	await finalSelection;
	first.resolve({ success: true, formatId: "22" });
	await firstSelection;
	staleContext.resolve({ ...youtubeContext(), selectedFormatId: "22" });
	await pagePoll;
	assert.equal(env.popup.state.context.selectedFormatId, "18");
	assert.equal(select.value, "18");
	assert.equal(find(env.ids.mainView, (item) => item.localName === "select"), select);
});

test("queue progress updates keep rows and label video and audio separately", async () => {
	const env = setup("https://example.com", {});
	await flush();
	const state = env.popup.state;
	state.queue = [{ taskId: "v", title: "Reel", kind: "video", state: "downloading", percent: 12 }, { taskId: "a", title: "Reel", kind: "audio", state: "queued", position: 2 }];
	await flush();
	const row = env.ids.queueView.children[1];
	assert.match(row.textContent, /Видео/);
	assert.match(env.ids.queueView.children[2].textContent, /Аудио/);
	state.queue = [{ ...state.queue[0], percent: 55 }, state.queue[1]];
	await flush();
	assert.equal(env.ids.queueView.children[1], row);
	assert.match(row.textContent, /55%/);
});

test("Instagram Reel popup offers a separate audio-track download", async () => {
	const entity = { source: "instagram", id: "AudioReel", type: "video", title: "Caption", items: [{ id: "AudioReel:1", kind: "video", representations: [] }] };
	const env = setup("https://www.instagram.com/reel/AudioReel/", { source: "instagram", supported: true, entity,
		activeItemId: "AudioReel:1", capabilities: { downloadMedia: true, downloadVideo: true, downloadAudio: true } });
	await env.popup.refresh();
	const audio = find(env.ids.mainView, (item) => item.dataset.label === "Скачать аудиодорожку");
	assert.ok(audio);
	audio.click();
	await flush();
	assert.deepEqual(env.calls.downloads, ["audio"]);
});

describe("Site aware popup", () => {
	test("YouTube preview and download use page adapter without Yandex OAuth", async () => {
		const entity = {
			source: "youtube",
			type: "video",
			id: "abcdefghijk",
			title: "Video title",
			author: "Author",
			thumbnail: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
		};
		const env = setup("https://www.youtube.com/watch?v=abcdefghijk", {
			supported: true,
			source: "youtube",
			entity,
			capabilities: {
				downloadVideo: true,
				downloadThumbnail: true,
				requiresAuth: false,
			},
		});
		await env.popup.refresh();
		assert.equal(env.ids.sourceBadge.textContent, "YouTube");
		assert.match(env.ids.mainView.textContent, /Video title/);
		assert.match(env.ids.mainView.textContent, /Author/);
		assert.equal(
			find(env.ids.mainView, (item) => item.localName === "img").src,
			entity.thumbnail,
		);
		assert.equal(
			find(env.ids.mainView, (item) => item.className === "auth-card"),
			null,
		);
		const download = find(
			env.ids.mainView,
			(item) => item.dataset.label === "Скачать видео",
		);
		download.click();
		await flush();
		assert.deepEqual(env.calls.downloads, ["video"]);
		assert.match(env.ids.mainView.textContent, /Видео в очереди/);
		assert.equal(env.calls.oauth.length, 0);
	});

	test("YouTube popup shows the page-selected format and real job progress", async () => {
		const env = setup("https://www.youtube.com/watch?v=abcdefghijk", {
			supported: true,
			source: "youtube",
			selectedFormatId: "18",
			entity: {
				source: "youtube",
				id: "abcdefghijk",
				title: "Video",
				items: [
					{
						id: "abcdefghijk:0",
						index: 0,
						kind: "video",
						representations: [
							{
								id: "22",
								kind: "video",
								url: "https://r.googlevideo.com/a",
								height: 720,
								quality: "720p",
							},
							{
								id: "18",
								kind: "video",
								url: "https://r.googlevideo.com/b",
								height: 360,
								quality: "360p",
							},
						],
					},
				],
				bestThumbnail: {
					url: "https://i.ytimg.com/vi/abcdefghijk/maxres.jpg",
					width: 1280,
					height: 720,
				},
			},
			job: {
				taskId: "media:youtube:abcdefghijk:video:18",
				state: "downloading",
				bytesReceived: 37,
				totalBytes: 100,
				percent: 37,
			},
			capabilities: {
				downloadVideo: true,
				downloadThumbnail: true,
				requiresAuth: false,
			},
		});
		await env.popup.refresh();
		const select = find(
			env.ids.mainView,
			(item) => item.localName === "select",
		);
		assert.equal(select.value, "18");
		assert.match(env.ids.mainView.textContent, /Видео: скачивание: 37%/);
		assert.match(env.ids.mainView.textContent, /1280 × 720/);
		assert.equal(
			find(env.ids.mainView, (item) => item.localName === "progress").value,
			37,
		);
	});

	test("Yandex popup names audio tagging and browser saving stages", async () => {
		for (const [jobState, phase, label] of [
			["processing", "tagging", "Аудио: добавляем теги и обложку…"],
			["saving", "saving", "Аудио: сохраняем файл…"],
		]) {
			const env = setup("https://music.yandex.ru/collection", {
				supported: true,
				source: "yandex",
				entity: { source: "yandex", id: "123", type: "audio", title: "Track" },
				capabilities: { downloadAudio: true },
				job: { taskId: "media:yandex:123:mp3", state: jobState, phase, percent: 99 },
			});
			await env.popup.refresh();
			assert.ok(env.ids.mainView.textContent.includes(label));
			assert.equal(find(env.ids.mainView, (item) => item.localName === "progress").hasAttribute("value"), false);
		}
	});

	test("interrupted media can be retried from the popup", async () => {
		const env = setup("https://www.youtube.com/watch?v=abcdefghijk", {
			supported: true,
			source: "youtube",
			entity: {
				source: "youtube",
				id: "abcdefghijk",
				title: "Video",
				items: [
					{ id: "abcdefghijk", kind: "video", representations: [] },
				],
			},
			job: {
				taskId: "media:youtube:abcdefghijk:abcdefghijk:video:18",
				state: "interrupted",
				kind: "video",
				error: "Загрузка прервана",
			},
			capabilities: { downloadVideo: true },
		});
		await env.popup.refresh();
		const retry = find(
			env.ids.mainView,
			(item) => item.dataset?.label === "Повторить",
		);
		assert.ok(retry);
		retry.click();
		await flush();
		assert.deepEqual(env.calls.downloads, ["video"]);
	});

	test("Yandex popup does not expose account connection controls", async () => {
		const env = setup("https://music.yandex.ru/home", {
			supported: true,
			source: "yandex",
			entity: null,
			capabilities: {},
		});
		await env.popup.refresh();
		assert.equal(env.popup.state.auth, undefined);
		assert.equal(
			find(env.ids.mainView, (item) => item.className === "auth-card"),
			null,
		);
		assert.equal(env.calls.oauth.length, 0);
	});

	test("Unsupported site has generic screen without content message or OAuth", async () => {
		const env = setup("https://github.com/example", null);
		await env.popup.refresh();
		assert.equal(env.popup.state.phase, "unsupported");
		assert.match(env.ids.mainView.textContent, /На этой странице AppYa/);
		assert.equal(env.calls.page.length, 0);
		assert.equal(env.calls.oauth.length, 0);
	});

	test("Supported page without entity has an empty state", async () => {
		const env = setup("https://www.youtube.com/", {
			supported: true,
			source: "youtube",
			entity: null,
			capabilities: { requiresAuth: false },
		});
		await env.popup.refresh();
		assert.match(env.ids.mainView.textContent, /видео пока не обнаружено/);
	});

	test("YouTube popup distinguishes a detected video from unavailable formats", async () => {
		const env = setup("https://www.youtube.com/watch?v=CqDmoDqaboc", {
			supported: true,
			source: "youtube",
			videoId: "CqDmoDqaboc",
			entity: null,
			resolver: { state: "unsupported", error: "Нет прямого URL потока" },
			capabilities: { requiresAuth: false },
		});
		await env.popup.refresh();
		assert.match(env.ids.mainView.textContent, /Видео обнаружено/);
		assert.match(env.ids.mainView.textContent, /Нет прямого URL потока/);
	});

	test("Yandex track shows 'Скачать аудио' and 'Скачать обложку' buttons and cover downloads without OAuth", async () => {
		const entity = {
			source: "yandex",
			type: "audio",
			id: "12345",
			title: "∞",
			author: "Земфира",
			thumbnail:
				"https://avatars.yandex.net/get-music-content/123/300x300",
		};
		const env = setup("https://music.yandex.ru/home", {
			supported: true,
			source: "yandex",
			entity,
			capabilities: {
				requiresAuth: true,
				downloadAudio: true,
				downloadThumbnail: true,
				downloadTrack: true,
			},
		});
		await env.popup.refresh();
		assert.equal(env.ids.sourceBadge.textContent, "Яндекс Музыка");
		assert.match(env.ids.mainView.textContent, /Земфира/);

		const audioBtn = find(
			env.ids.mainView,
			(item) => item.dataset?.label === "Скачать аудио",
		);
		const coverBtn = find(
			env.ids.mainView,
			(item) => item.dataset?.label === "Скачать обложку",
		);
		assert.ok(audioBtn, "Must show 'Скачать аудио' button");
		assert.ok(coverBtn, "Must show 'Скачать обложку' button");

		// Cover download does not require OAuth
		coverBtn.click();
		await flush();
		assert.deepEqual(env.calls.downloads, ["thumbnail"]);
		assert.match(
			env.ids.mainView.textContent,
			/Добавлено в очередь загрузок/,
		);
		assert.equal(env.calls.oauth.length, 0);

		audioBtn.click();
		await flush();
		assert.deepEqual(env.calls.downloads, ["thumbnail", "audio"]);
		assert.equal(env.calls.oauth.length, 0);
	});

	test("Yandex connected user clicking 'Скачать аудио' enqueues audio track download", async () => {
		const entity = {
			source: "yandex",
			type: "audio",
			id: "12345",
			title: "∞",
			author: "Земфира",
			thumbnail:
				"https://avatars.yandex.net/get-music-content/123/300x300",
		};
		const env = setup("https://music.yandex.ru/home", {
			supported: true,
			source: "yandex",
			entity,
			capabilities: {
				requiresAuth: true,
				downloadAudio: true,
				downloadThumbnail: true,
				downloadTrack: true,
			},
		});
		await env.popup.refresh();

		const audioBtn = find(
			env.ids.mainView,
			(item) => item.dataset?.label === "Скачать аудио",
		);
		assert.ok(audioBtn);
		audioBtn.click();
		await flush();
		assert.deepEqual(env.calls.downloads, ["audio"]);
		assert.match(env.ids.mainView.textContent, /Аудио в очереди/);
		assert.equal(env.calls.oauth.length, 0);
	});

	test("Instagram popup shows Reel quality and passes the exact selected format into download", async () => {
		const entity = {
			source: "instagram",
			type: "video",
			surface: "reel",
			id: "DeE7BxHurKO",
			title: "Reel",
			author: "gevorgyassha",
			pageUrl: "https://www.instagram.com/reel/DeE7BxHurKO/",
			items: [
				{
					id: "DeE7BxHurKO:1",
					index: 0,
					kind: "video",
					representations: [
						{
							id: "v1080",
							role: "video",
							kind: "video",
							url: "https://scontent.cdninstagram.com/v1080.mp4",
							height: 1080,
							container: "mp4",
						},
						{
							id: "v720",
							role: "muxed",
							kind: "video",
							url: "https://scontent.cdninstagram.com/v720.mp4",
							height: 720,
							container: "mp4",
							hasAudio: true,
						},
					],
				},
			],
		};
		const env = setup("https://www.instagram.com/reel/DeE7BxHurKO/", {
			supported: true,
			source: "instagram",
			entity,
			activeItemId: "DeE7BxHurKO:1",
			selectedFormatId: "v1080",
			capabilities: {
				downloadMedia: true,
				downloadVideo: true,
				requiresAuth: false,
			},
		});
		await env.popup.refresh();
		assert.equal(env.ids.sourceBadge.textContent, "Instagram");
		assert.match(env.ids.mainView.textContent, /Качество Instagram/);
		const select = find(
			env.ids.mainView,
			(item) => item.localName === "select",
		);
		assert.ok(select);
		assert.equal(select.value, "v720");
		assert.equal(select.children[1].disabled, true);
		const download = find(
			env.ids.mainView,
			(item) => item.dataset?.label === "Скачать видео",
		);
		assert.ok(download);
		download.click();
		await flush();
		const request = env.calls.page.find(
			(message) => message.action === "appya.download-current-media",
		);
		assert.ok(request);
		assert.equal(request.kind, "media");
		assert.equal(request.formatId, "v720");
	});

	test("Instagram audio-library popup exposes a dedicated audio download action", async () => {
		const entity = {
			source: "instagram",
			type: "audio",
			surface: "audio",
			id: "828971752769860",
			title: "Оригинальное аудио",
			author: "artist",
			items: [
				{
					id: "828971752769860:1",
					index: 0,
					kind: "audio",
					representations: [
						{
							id: "a1",
							role: "audio",
							kind: "audio",
							url: "https://scontent.cdninstagram.com/a.m4a",
						},
					],
				},
			],
		};
		const env = setup(
			"https://www.instagram.com/reels/audio/828971752769860/",
			{
				supported: true,
				source: "instagram",
				entity,
				activeItemId: "828971752769860:1",
				capabilities: {
					downloadMedia: true,
					downloadAudio: true,
					requiresAuth: false,
				},
			},
		);
		await env.popup.refresh();
		assert.match(env.ids.mainView.textContent, /Аудиодорожка Instagram/);
		const audio = find(
			env.ids.mainView,
			(item) => item.dataset?.label === "Скачать аудио",
		);
		assert.ok(audio);
		audio.click();
		await flush();
		assert.deepEqual(env.calls.downloads, ["audio"]);
	});
});

test("fixture adapter uses the generic popup without changing popup code", async () => {
	const entity = {
		source: "fixture-site",
		id: "collection",
		type: "gallery",
		title: "Fixture Collection",
		items: [{ id: "movie", kind: "video" }],
	};
	const env = setup("https://fixture.example/collection", {
		supported: true,
		source: "fixture-site",
		entity,
		capabilities: { downloadVideo: true, downloadCollection: true },
	});
	vm.runInContext(
		fs.readFileSync(
			path.join(root, "test/fixtures/fixture-site/media.js"),
			"utf8",
		),
		env.context,
	);
	await env.popup.refresh();
	assert.equal(env.ids.sourceBadge.textContent, "Fixture Site");
	assert.match(env.ids.mainView.textContent, /Fixture Collection/);
	const button = find(
		env.ids.mainView,
		(item) => item.dataset.label === "Скачать видео",
	);
	assert.ok(button);
	button.click();
	await flush();
	assert.deepEqual(env.calls.downloads, ["video"]);
});

test("Instagram popup shows one option per quality and prefers direct muxed video", async () => {
	const entity = {
		source: "instagram",
		type: "video",
		surface: "reel",
		id: "QUALITY2",
		title: "Reel",
		author: "user",
		items: [
			{
				id: "QUALITY2:1",
				index: 0,
				kind: "video",
				representations: [
					{
						id: "dash720",
						role: "video",
						kind: "video",
						url: "https://scontent.cdninstagram.com/v720.mp4",
						width: 720,
						height: 1280,
						quality: "720p",
						container: "mp4",
						bitrate: 3000000,
					},
					{
						id: "direct720",
						role: "muxed",
						kind: "video",
						url: "https://scontent.cdninstagram.com/direct720.mp4",
						width: 720,
						height: 1280,
						quality: "720p",
						container: "mp4",
						bitrate: 1800000,
						hasAudio: true,
						delivery: "direct",
					},
					{
						id: "dash1080",
						role: "video",
						kind: "video",
						url: "https://scontent.cdninstagram.com/v1080.mp4",
						width: 1080,
						height: 1920,
						quality: "1080p",
						container: "mp4",
						bitrate: 5000000,
					},
				],
			},
		],
	};
	const env = setup("https://www.instagram.com/reel/QUALITY2/", {
		supported: true,
		source: "instagram",
		entity,
		activeItemId: "QUALITY2:1",
		capabilities: { downloadMedia: true, downloadVideo: true },
	});
	await env.popup.refresh();
	const select = find(env.ids.mainView, (item) => item.localName === "select");
	assert.ok(select);
	assert.equal(select.children.length, 2);
	assert.equal(select.children[0].value, "direct720");
	assert.equal(select.children[1].value, "dash1080");
	assert.equal(select.children[1].disabled, true);
	assert.equal(select.value, "direct720");
});
