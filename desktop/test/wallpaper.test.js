"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { observePlayer } = require("../mod/wallpaper-player");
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
	assert.equal(updates.at(-1), null);
	setSettings({ wallpaper: false });
	root.sonataState.entityMeta = { id: "3", title: "Third" };
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1), null);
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
