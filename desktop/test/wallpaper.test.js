"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { observePlayer, readQueue } = require("../mod/wallpaper-player");
const { normalizeUpdate } = require("../mod/wallpaper");

test("observation follows the player, ignores stale artist data and stops when disabled", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const updates = [];
	const requests = [];
	let setSettings;
	let resolveArtist;
	const root = {
		isRootModel: true,
		sonataState: {
			entityMeta: {
				id: "1", title: "First", artists: [{ id: "9", name: "Artist" }],
				isSyncLyricsAvailable: true,
			},
			isPlaying: true, position: 1, duration: 100,
		},
		fullscreenPlayer: {
			syncLyrics: { getData(id) { requests.push(id); } },
		},
		trackLyrics: { getLyrics(id) { requests.push(id); } },
		$treenode: { root: { environment: { artistsResource: {
			getInfo: () => new Promise((resolve) => { resolveArtist = resolve; }),
		} } } },
	};
	const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
	const doc = {
		querySelector: (selector) => selector === "audio" ? null : bar,
		addEventListener() {},
		removeEventListener() {},
	};
	observePlayer({
		getSettings: async () => ({ wallpaper: false }),
		onSettingsChanged: (fn) => { setSettings = fn; },
		sendWallpaper: (data) => updates.push(data),
	}, doc);
	await Promise.resolve();
	t.mock.timers.tick(500);
	assert.equal(updates.length, 0);
	setSettings({ wallpaper: true });
	t.mock.timers.tick(500);
	assert.deepEqual(requests, ["1"]);
	assert.equal(updates[0].title, "First");

	Object.assign(root.fullscreenPlayer.syncLyrics, {
		currentTrackId: "1", isResolved: true, lines: [{ fromSec: 2, text: "test line" }],
	});
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).lyrics.lines[0].text, "test line");
	root.sonataState.position = 18;
	root.sonataState.isPlaying = false;
	t.mock.timers.tick(250);
	assert.deepEqual(updates.at(-1), { id: "1", position: 18, playing: false, duration: 100, speed: 1 });

	root.sonataState.entityMeta = { id: "2", title: "Second", isLyricsAvailable: true };
	t.mock.timers.tick(250);
	resolveArtist({ stats: { lastMonthListeners: 200 } });
	await Promise.resolve();
	await Promise.resolve();
	t.mock.timers.tick(250);
	assert.deepEqual(requests, ["1", "2"]);
	assert.equal(updates.at(-1).lyrics, null);
	assert.equal(updates.at(-1).listeners, undefined);
	Object.assign(root.trackLyrics, { currentTrackId: "2", isResolved: true, lyrics: "plain" });
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).lyrics.text, "plain");

	root.sonataState.entityMeta = null;
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).id, "2");
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1), null);
	setSettings({ wallpaper: false });
	root.sonataState.entityMeta = { id: "3", title: "Third" };
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1), null);
});

test("the second screen follows shuffled playback order and short queues", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const updates = [];
	const items = Array.from({ length: 7 }, (_, id) => ({
		entity: { data: { meta: { id, title: String(id), artists: [{ name: "Artist" }] } } },
	}));
	const queue = {
		entityList: { value: items },
		order: { value: [5, 1, 6, 2, 4, 3, 0] },
		index: { value: 3 },
	};
	const root = { isRootModel: true, sonataState: { entityMeta: items[2].entity.data.meta } };
	const context = { memoizedValue: { state: { queueState: queue } } };
	const bar = {
		__reactFiber$test: {
			memoizedProps: { value: root },
			return: { dependencies: { firstContext: context } },
		},
	};
	observePlayer({
		getSettings: async () => ({ wallpaper: true }),
		onSettingsChanged() {},
		sendWallpaper: (data) => updates.push(normalizeUpdate(data)),
	}, { querySelector: (selector) => selector === "audio" ? null : bar, addEventListener() {} });
	await Promise.resolve();
	assert.deepEqual(updates[0].queue.map((item) => item.title), ["6", "4", "3"]);
	assert.deepEqual(readQueue(queue, "4"), []);
	queue.order.value = [2, 3];
	queue.index.value = 0;
	t.mock.timers.tick(250);
	assert.equal(updates[1].queue.length, 1);
	assert.equal(updates[1].queue[0].title, "3");
	assert.equal(updates[1].title, undefined);
	queue.order.value = [2];
	t.mock.timers.tick(250);
	assert.deepEqual(updates[2], { id: "2", queue: [] });
});

test("wallpaper samples the active source separately from the playback clock", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const updates = [];
	const analyser = {
		frequencyBinCount: 1024,
		getByteFrequencyData(bins) {
			bins[5] = 255;
			bins[40] = 128;
			bins[150] = 64;
		},
	};
	const connections = new Set();
	const audio = {
		__appYaSourceNode: {
			context: { sampleRate: 48000, createAnalyser: () => analyser },
			connect: (node) => connections.add(node),
			disconnect: (node) => connections.delete(node),
		},
	};
	const media = { metadata: { title: "Track" }, playbackState: "playing" };
	observePlayer({
		getSettings: async () => ({ wallpaper: true }),
		onSettingsChanged() {},
		sendWallpaper: (data) => updates.push(normalizeUpdate(data)),
	}, {
		querySelector: (selector) => selector === "audio" ? audio : null,
		querySelectorAll: () => [],
		addEventListener() {},
	}, media);
	await Promise.resolve();
	t.mock.timers.tick(100);
	assert.deepEqual(updates.at(-1), { id: "Track", levels: [1, 128 / 255, 64 / 255] });
	assert.ok(connections.has(analyser));
	media.playbackState = "paused";
	t.mock.timers.tick(500);
	assert.equal(connections.size, 0);
	assert.equal(updates.at(-1).playing, false);
	assert.equal(normalizeUpdate({ id: "Track", levels: [1, NaN, 0] }), null);
});

test("wallpaper only accepts Yandex image URLs and bounds the playback clock", () => {
	const update = normalizeUpdate({
		id: "3", title: "Title", cover: "avatars.yandex.net/cover/%%",
		photo: "https://avatars.yandex.net.example.org/photo", position: -4, speed: NaN,
		lyrics: { lines: [{ text: "late", fromSec: 5 }, { text: "early", fromSec: 1 }] },
	});
	assert.equal(update.cover, "https://avatars.yandex.net/cover/1000x1000");
	assert.equal(update.photo, "");
	assert.equal(update.position, 0);
	assert.equal(update.speed, 1);
	assert.equal(update.lines[0].text, "early");
});
