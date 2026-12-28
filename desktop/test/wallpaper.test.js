"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { observePlayer, readQueue } = require("../mod/wallpaper-player");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { normalizeUpdate } = require("../mod/wallpaper");

test("display settings and window coverage apply per monitor and resume the latest track", async (t) => {
	const app = new EventEmitter();
	app.whenReady = async () => {};
	const screen = new EventEmitter();
	const primary = { id: 5, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
	const second = { id: -2, bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 };
	let displays = [second, primary];
	screen.getPrimaryDisplay = () => primary;
	screen.getAllDisplays = () => displays;
	const windows = [];
	class BrowserWindow extends EventEmitter {
		constructor(options) {
			super();
			this.options = options;
			this.webContents = new EventEmitter();
			this.webContents.setWindowOpenHandler = () => {};
			this.messages = [];
			this.webContents.send = (name, data) => this.messages.push([name, data]);
			windows.push(this);
		}
		async loadFile(_file, { query }) { this.query = query; }
		showInactive() { this.visible = true; }
		setIgnoreMouseEvents(value) { this.ignoreMouse = value; }
		getNativeWindowHandle() { return Buffer.alloc(8); }
		isDestroyed() { return this.closed; }
		destroy() { this.closed = true; this.emit("closed"); }
	}
	const childProcess = require("node:child_process");
	const filename = require.resolve("../mod/wallpaper");
	const original = require.cache[filename];
	delete require.cache[filename];
	let visibility;
	t.mock.method(childProcess, "spawn", (_exe, [arg]) => {
		const child = new EventEmitter();
		child.stdin = new PassThrough();
		child.stdout = new PassThrough();
		if (arg === "/wallpaper-visibility") visibility = child;
		else queueMicrotask(() => child.emit("close", 0));
		return child;
	});
	const { createWallpaper } = require("../mod/wallpaper");
	require.cache[filename] = original;
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const settings = { wallpaper: true, wallpaperAutoPause: true, wallpaperScreens: [] };
	const wallpaper = createWallpaper({ app, screen, BrowserWindow }, { dataDir: ".", getSettings: () => settings }, () => {});
	t.after(() => app.emit("before-quit"));
	const spectrum = [];
	const sender = { isDestroyed: () => false, send: (_name, value) => spectrum.push(value) };
	await Promise.resolve();
	assert.deepEqual(wallpaper.getScreens().map(({ id, view, animation, fps }) => [id, view, animation, fps]), [
		[5, "player", "wave", 60], [-2, "clock", "drift", 30],
	]);
	wallpaper.update(sender, { id: "1", title: "First", playing: true });
	await new Promise(setImmediate);
	const [player, clock] = windows;
	assert.equal(player.query.view, "player");
	assert.equal(clock.query.view, "clock");
	assert.equal(visibility.stdin.read(8).readInt32LE(0), 0);
	assert.equal(visibility.stdin.read(8).readInt32LE(0), -1280);
	visibility.stdout.write(Buffer.from([1, 0]));
	wallpaper.update(sender, { id: "2", title: "Second", playing: true });
	assert.equal(player.messages.at(-1)[1].paused, true);
	assert.equal(clock.messages.at(-1)[1].title, "Second");
	t.mock.timers.tick(600);
	visibility.stdout.write(Buffer.from([0, 1]));
	assert.equal(player.messages.at(-1)[1].title, "Second");
	assert.equal(clock.messages.at(-1)[1].paused, true);
	wallpaper.setSettings({ ...settings, wallpaperAutoPause: false, wallpaperScreens: [
		{ id: 5, view: "player", animation: "static", fps: 15 }, { id: -2, view: "off" },
	] });
	assert.equal(clock.closed, true);
	assert.equal(player.closed, undefined);
	assert.equal(player.messages.at(-2)[1].animation, "static");
	assert.equal(spectrum.at(-1), false);
	assert.equal(visibility.stdin.destroyed, true);
	displays = [primary];
	screen.emit("display-removed");
	displays = [primary, second];
	screen.emit("display-added");
	assert.equal(windows.length, 2);
	await wallpaper.identify();
	assert.deepEqual(windows.slice(2).map((win) => win.query.number), ["1", "2"]);
	assert.ok(windows.slice(2).every((win) => win.visible && win.ignoreMouse));
	t.mock.timers.tick(2500);
	assert.ok(windows.slice(2).every((win) => win.closed));
});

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
	const likes = new Set(["2", "6"]);
	const meta = items[2].entity.data.meta;
	meta.artists[0].cutoutCover = { uri: "avatars.yandex.net/artist/%%" };
	meta.cutoutCover = { uri: "avatars.yandex.net/track/%%" };
	const root = {
		isRootModel: true,
		sonataState: { entityMeta: meta, contextType: "vibe" },
		library: { isTrackLiked: (id) => likes.has(id) },
	};
	const currentContext = { value: { data: {
		type: "vibe", meta: { session: { wave: { seeds: ["user:onyourwave"] } } },
	} } };
	const context = { memoizedValue: { state: { queueState: queue, currentContext } } };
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
	assert.equal(updates[0].source, "Моя волна");
	assert.equal(updates[0].cutout, "https://avatars.yandex.net/track/orig");
	assert.equal(updates[0].liked, true);
	assert.deepEqual(updates[0].queue.map((item) => item.liked), [true, false, false]);
	queue.order.value = [2, 3];
	queue.index.value = 0;
	t.mock.timers.tick(250);
	assert.equal(updates[1].queue.length, 1);
	assert.equal(updates[1].queue[0].title, "3");
	assert.equal(updates[1].title, undefined);
	queue.order.value = [2];
	t.mock.timers.tick(250);
	assert.deepEqual(updates[2], { id: "2", queue: [] });
	delete meta.cutoutCover;
	root.sonataState.contextType = "playlist";
	currentContext.value.data = { type: "playlist", meta: { title: "В дороге" } };
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).source, "В дороге");
	assert.equal(updates.at(-1).cutout, "https://avatars.yandex.net/artist/orig");
	root.sonataState.contextType = "artist";
	currentContext.value.data = { type: "artist", meta: { artist: { name: "IOWA" } } };
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).source, "IOWA");
	likes.delete("2");
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).liked, false);
	assert.equal(updates.at(-1).id, "2");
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
	let setReactive;
	const media = { metadata: { title: "Track" }, playbackState: "playing" };
	observePlayer({
		getSettings: async () => ({ wallpaper: true }),
		onSettingsChanged() {},
		sendWallpaper: (data) => updates.push(normalizeUpdate(data)),
		onWallpaperSpectrum: (fn) => { setReactive = fn; },
	}, {
		querySelector: (selector) => selector === "audio" ? audio : null,
		querySelectorAll: () => [],
		addEventListener() {},
	}, media);
	await Promise.resolve();
	t.mock.timers.tick(100);
	assert.deepEqual(updates.at(-1), { id: "Track", levels: [1, 128 / 255, 64 / 255] });
	assert.equal(updates.length, 2);
	assert.ok(connections.has(analyser));
	setReactive(false);
	assert.equal(connections.size, 0);
	t.mock.timers.tick(250);
	assert.equal(connections.size, 0);
	setReactive(true);
	t.mock.timers.tick(250);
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
		cutout: "https://avatars.yandex.net.example.org/cutout/%%",
		lyrics: { lines: [{ text: "late", fromSec: 5 }, { text: "early", fromSec: 1 }] },
	});
	assert.equal(update.cover, "https://avatars.yandex.net/cover/1000x1000");
	assert.equal(update.photo, "");
	assert.equal(update.cutout, "");
	assert.equal(update.position, 0);
	assert.equal(update.speed, 1);
	assert.equal(update.lines[0].text, "early");
});

test("disabled or covered displays stop polling, resume with a snapshot and request only visible data", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const { screenOptions } = require("../mod/storage");
	assert.equal(screenOptions({ view: "clock", background: "unknown" }).background, "liquid");
	assert.equal(screenOptions({ view: "player", background: "prism" }).background, "prism");
	let change, reads = 0, lyrics = 0;
	const updates = [];
	const root = {
		isRootModel: true,
		sonataState: { isPlaying: true, entityMeta: { id: "15", title: "Yay Yay", isSyncLyricsAvailable: true } },
		fullscreenPlayer: { syncLyrics: { getData() { lyrics++; } } },
	};
	const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
	const doc = { querySelector() { reads++; return bar; }, addEventListener() {}, removeEventListener() {} };
	observePlayer({
		getSettings: async () => ({ wallpaper: true }),
		getWallpaperScreens: async () => [{ view: "off" }],
		onSettingsChanged() {},
		onWallpaperScreensChanged(fn) { change = fn; },
		sendWallpaper(value) { updates.push(value); },
	}, doc);
	await new Promise(setImmediate);
	t.mock.timers.tick(1000);
	assert.equal(reads, 0);
	change([{ view: "clock", queue: false, portrait: false }]);
	assert.equal(updates[0].title, "Yay Yay");
	assert.equal(updates[0].queue, undefined);
	assert.equal(lyrics, 0);
	change([{ view: "clock", paused: true }]);
	root.sonataState.position = 45;
	t.mock.timers.tick(1000);
	assert.equal(updates.length, 1);
	change([{ view: "player", lyrics: true }, { view: "clock", queue: true }]);
	assert.equal(updates.at(-1).title, "Yay Yay");
	assert.equal(updates.at(-1).position, 45);
	assert.deepEqual(updates.at(-1).queue, []);
	assert.equal(lyrics, 1);
	change([]);
});
