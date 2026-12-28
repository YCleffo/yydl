const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("Yandex content bridge returns normalized current media and uses the existing download action", async () => {
	const base = path.resolve(__dirname, "..");
	const values = new Map([
		[
			"aYa_cureitTrack",
			JSON.stringify({
				trackinfo: {
					id: 123,
					title: "Track title",
					artists: [{ name: "Artist" }],
					coverUri: "avatars.yandex.net/get-music-content/%%",
				},
			}),
		],
	]);
	let listener;
	const pageListeners = new Map();
	const actions = [];
	const posted = [];
	const chrome = {
		runtime: {
			lastError: null,
			sendMessage(message, callback) {
				actions.push(message);
				const result = message.action === "appya.media.download"
					? { success: true, generation: 42, taskId: "track-42" }
					: message.action === "appya.media.download-many"
						? { success: true, accepted: message.data.plans.length, failed: 0 }
					: { success: true };
				if (callback) callback(result);
				return Promise.resolve(result);
			},
			onMessage: {
				addListener(fn) {
					listener = fn;
				},
			},
		},
		storage: {
			local: {
				get(_key, callback) {
					const result = {};
					if (callback) callback(result);
					return Promise.resolve(result);
				},
			},
			onChanged: { addListener() {} },
		},
	};
	const localStorage = {
		getItem(key) {
			return values.get(key) || null;
		},
		removeItem(key) {
			values.delete(key);
		},
		setItem(key, value) {
			values.set(key, value);
		},
		get length() {
			return values.size;
		},
		key(index) {
			return Array.from(values.keys())[index];
		},
	};
	const location = new URL("https://music.yandex.ru/home");
	let player = null;
	const document = {
		querySelector(selector) {
			return selector.includes("PlayerBarDesktop") ? player : null;
		},
	};
	const context = vm.createContext({
		chrome,
		localStorage,
		location,
		document,
		crypto: { randomUUID: () => "request-1" },
		CustomEvent: class {
			constructor(type, options) {
				this.type = type;
				this.detail = options.detail;
			}
		},
		setTimeout,
		clearTimeout,
		window: {
			addEventListener(name, fn) {
				pageListeners.set(name, fn);
			},
			removeEventListener(name) {
				pageListeners.delete(name);
			},
			postMessage(message) {
				posted.push(message);
				if (message.type === "site-request")
					pageListeners.get("message")?.({
						source: this,
						origin: "https://music.yandex.ru",
						data: {
							source: "appya-yandex-page",
							type: "site-result",
							requestId: message.requestId,
							result: {
								download:
									"https://storage.yandex.net/media.mp3",
							},
						},
					});
			},
			dispatchEvent(event) {
				if (event.type === "appYa:site-request")
					pageListeners.get("appYa:site-result")?.({
						detail: {
							requestId: event.detail.requestId,
							result: {
								download:
									"https://storage.yandex.net/media.mp3",
							},
						},
					});
			},
		},
		URL,
		console,
	});
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/format-planner.js",
		"js/core/filename-builder.js",
		"js/core/download-planner.js",
		"js/core/media-session.js",
		"js/extension/content-client.js",
		"js/sites/yandex/download-common.js",
		"js/sites/yandex/media.js",
		"js/sites/yandex/player-dom.js",
		"js/sites/yandex/keyboard.js",
		"js/sites/yandex/content.js",
	]) {
		vm.runInContext(
			fs.readFileSync(path.join(base, file), "utf8"),
			context,
			{ filename: file },
		);
	}
	assert.equal(typeof listener, "function");
	const downloadMessageListener = pageListeners.get("message");
	const ask = (message) =>
		new Promise((resolve) => listener(message, {}, resolve));
	pageListeners.get("appYa:state-changed")({
		detail: {
			key: "aYa_cureitTrack",
			value: JSON.parse(values.get("aYa_cureitTrack")),
		},
	});
	player = {
		querySelector(selector) {
			if (selector.startsWith("a["))
				return {
					href: "https://music.yandex.ru/track/123",
					textContent: "Track title",
				};
			if (selector === "img")
				return { src: "https://avatars.yandex.net/player-cover.jpg" };
			return null;
		},
	};
	const resolved = await ask({
		action: "appya.yandex.resolve-track",
		trackId: "123",
	});
	assert.equal(resolved.success, true);
	assert.equal(
		resolved.result.download,
		"https://storage.yandex.net/media.mp3",
	);
	const page = await ask({ action: "appya.get-page-context" });
	assert.equal(page.source, "yandex");
	assert.equal(page.entity.id, "123");
	assert.equal(page.entity.title, "Track title");
	assert.equal(page.entity.author, "Artist");
	assert.equal(page.capabilities.downloadTrack, true);
	assert.equal(page.auth, undefined);
	const updateTrackInfo = (revision, title) => pageListeners.get("appYa:state-changed")({ detail: {
		key: "aYa_cureitTrack", value: title ? { trackinfo: { id: 123, title } } : null, revision,
	} });
	updateTrackInfo(7, "New title");
	updateTrackInfo(7, "Duplicate");
	updateTrackInfo(6, "Previous title");
	assert.equal((await ask({ action: "appya.get-page-context" })).entity.title, "New title");
	updateTrackInfo(8, null);
	updateTrackInfo(7, "New title");
	assert.equal((await ask({ action: "appya.get-page-context" })).entity.title, "Track title");
	const result = await ask({
		action: "appya.download-current-media",
		kind: "track",
	});
	assert.equal(result.success, true);
	listener({
		action: "appya.media-job-update",
		job: {
			source: "yandex",
			kind: "audio",
			entityId: "123",
			state: "downloading",
			phase: "downloading",
			bytesReceived: 1234,
			percent: 42,
			generation: 42,
			revision: 3,
			taskId: "track-42",
			url: "https://storage.yandex.net/private-media.mp3",
		},
	});
	const jobMessage = posted.find((item) => item.type === "download-job");
	assert.equal(jobMessage.job.entityId, "123");
	assert.equal(jobMessage.job.percent, 42);
	assert.equal(jobMessage.job.bytesReceived, 1234);
	assert.equal(jobMessage.job.generation, 42);
	assert.equal(jobMessage.job.revision, 3);
	assert.equal(jobMessage.job.taskId, "track-42");
	assert.equal(jobMessage.job.url, undefined);
	assert.ok(
		actions.some(
			(message) =>
				message.action === "appya.media.download" &&
				message.data.resolverData.trackId === "123",
		),
	);
	pageListeners.get("appYa:download-request")({
		detail: {
			type: "album",
			title: "Album",
			trackIds: ["123", "124"],
		},
	});
	await new Promise((resolve) => setImmediate(resolve));
	const batch = actions.find(
		(message) => message.action === "appya.media.download-many",
	);
	assert.ok(batch);
	assert.deepEqual(
		Array.from(batch.data.plans, (plan) => plan.entityId),
		["123", "124"],
	);
	await downloadMessageListener({
		source: context.window, origin: location.origin, data: {
			source: "appya-yandex-page", type: "download-request", requestId: "context-B",
			request: { type: "track", trackId: "456" },
		},
	});
	assert.ok(actions.some((m) => m.action === "appya.media.download" && m.data.entityId === "456"));
	const accepted = posted.find((m) => m.type === "download-response" && m.requestId === "context-B");
	assert.equal(accepted.accepted, true);
	assert.equal(accepted.generation, 42);
	assert.equal(accepted.taskId, "track-42");

	const send = chrome.runtime.sendMessage;
	chrome.runtime.sendMessage = async (message) => message.action === "appya.media.download-many"
		? { success: true, batchId: "album-1", accepted: 1, failed: 1 } : send(message);
	await downloadMessageListener({
		source: context.window, origin: location.origin, data: {
			source: "appya-yandex-page", type: "download-request", requestId: "album",
			request: { type: "album", trackIds: ["123", "123", "124"] },
		},
	});
	const albumReply = posted.find((item) => item.requestId === "album");
	assert.equal(albumReply.accepted, true);
	assert.equal(albumReply.count, 1);
	assert.equal(albumReply.failed, 1);
	assert.equal(albumReply.batchId, undefined);
	assert.equal(albumReply.observeBatch, true);
	assert.equal(actions.some((m) => m.action === "appya.media.batch.get" && m.data.batchId === "album-1"), true);
	const update = {
		batchId: "album-1", accepted: 1, completed: 1, failed: 0, cancelled: 0,
		pending: 0, status: "completed", path: "C:/private", token: "secret",
	};
	listener({ action: "appya.media-batch-update", batch: { ...update, batchId: "another" } });
	listener({ action: "appya.media-batch-update", batch: update });
	listener({ action: "appya.media-batch-update", batch: update });
	const summaries = posted.filter((item) => item.type === "download-batch");
	assert.equal(summaries.length, 1);
	assert.equal(summaries[0].requestId, "album");
	assert.deepEqual(structuredClone(summaries[0].batch), {
		accepted: 1, completed: 1, failed: 0, cancelled: 0, pending: 0, status: "completed",
	});
	chrome.runtime.sendMessage = send;

	location.pathname = "/album/38155818/track/142752326";
	player = {
		querySelector(selector) {
			if (selector.startsWith("a["))
				return {
					href: "https://music.yandex.ru/album/38155818/track/142752328",
					textContent: "worry Slowed",
				};
			if (selector === "img")
				return { src: "https://avatars.yandex.net/player-cover.jpg" };
			return null;
		},
	};
	const openedTrack = await ask({ action: "appya.get-page-context" });
	assert.equal(openedTrack.entity.id, "142752328");
	assert.equal(
		openedTrack.entity.pageUrl,
		"https://music.yandex.ru/track/142752328",
	);
	assert.equal(openedTrack.entity.title, "worry Slowed");
	assert.equal(
		openedTrack.entity.thumbnail,
		"https://avatars.yandex.net/player-cover.jpg",
	);
	assert.equal(
		openedTrack.entity.bestThumbnail.url,
		openedTrack.entity.thumbnail,
	);
	assert.notEqual(openedTrack.entity.title, "Track title");
	assert.equal(openedTrack.capabilities.downloadTrack, true);
	await ask({ action: "appya.download-current-media", kind: "track" });
	assert.ok(
		actions.some(
			(message) =>
				message.action === "appya.media.download" &&
				message.data.resolverData.trackId === "142752328",
		),
	);
	const coverResult = await ask({
		action: "appya.download-current-media",
		kind: "thumbnail",
	});
	assert.equal(coverResult.success, true);
	assert.ok(
		actions.some(
			(message) =>
				message.action === "appya.media.download" &&
				message.data.kind === "image" &&
				message.data.url ===
					"https://avatars.yandex.net/player-cover.jpg",
		),
	);
	player = null;
	const stopped = await ask({ action: "appya.get-page-context" });
	assert.equal(stopped.entity, null);
	assert.equal(stopped.capabilities.downloadAudio, false);
});
