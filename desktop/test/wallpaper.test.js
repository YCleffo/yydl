"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { observePlayer, readQueue, getLyrics, readTrack } = require("../mod/wallpaper-player");
const { lyricRows, lyricIndex, lyricWindow, introTime, nextLyricTime, createLyricStrip,
	createMotion, bindWallpaper, createRollingText, setQueueHeart, animateTrackHeading } = require("../mod/wallpaper-view");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { normalizeUpdate } = require("../mod/wallpaper");

function desktopFixture(t, autoPause = true) {
	const app = new EventEmitter();
	const powerMonitor = new EventEmitter();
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
			this.webContents.send = (name, data) => {
				if (name === "appya:wallpaper:ping") {
					if (!this.frozen) this.webContents.emit("ipc-message", {}, "appya:wallpaper:alive");
				} else this.messages.push([name, data]);
			};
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
	const monitors = [];
	const stills = [];
	t.mock.method(childProcess, "spawn", (_exe, [arg]) => {
		const child = new EventEmitter();
		child.stdin = new PassThrough();
		child.stdout = new PassThrough();
		child.stderr = new PassThrough();
		if (arg === "/wallpaper-visibility" || arg === "/wallpaper-events") monitors.push(child);
		else if (arg === "/wallpaper-still") stills.push(child);
		else queueMicrotask(() => child.emit("close", 0));
		return child;
	});
	const { createWallpaper } = require("../mod/wallpaper");
	require.cache[filename] = original;
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const settings = { wallpaper: true, wallpaperAutoPause: autoPause, wallpaperScreens: [] };
	const changes = [];
	const wallpaper = createWallpaper({ app, screen, BrowserWindow, powerMonitor }, {
		getSettings: () => settings,
		updateSettings() { assert.fail("a transient error must not change the user's settings"); },
	}, (channel, data) => {
		if (channel === "appya:wallpaper:screens-changed") changes.push(data);
	});
	t.after(() => app.emit("before-quit"));
	const spectrum = [];
	const sender = { isDestroyed: () => false, send: (_name, value) => spectrum.push(value) };
	const send = (position = 0, resumeRequest) =>
		wallpaper.update(sender, { id: "1", title: "First", playing: true, position, resumeRequest });
	async function present() {
		await new Promise(setImmediate);
		for (const win of windows) {
			if (!win.closed && !win.visible) win.webContents.emit("ipc-message", {}, "appya:wallpaper:ready");
		}
	}
	return { app, screen, powerMonitor, windows, primary, second, settings, wallpaper, monitors, stills, spectrum,
		sender, send, changes, present, setDisplays(list) { displays = list; },
		request: () => Math.max(0, ...wallpaper.getScreens().map(s => s.resumeRequest)) };
}

test("display settings and window coverage apply per monitor and resume the latest track", async (t) => {
	const { screen, windows, primary, second, settings, wallpaper, monitors, stills, spectrum, sender, setDisplays } = desktopFixture(t);
	await Promise.resolve();
	assert.deepEqual(wallpaper.getScreens().map(({ id, view, animation, fps }) => [id, view, animation, fps]), [
		[5, "player", "wave", 60], [-2, "clock", "drift", 30],
	]);
	wallpaper.update(sender, { id: "1", title: "First", playing: true });
	await new Promise(setImmediate);
	const [player, clock] = windows;
	let visibility = monitors.at(-1);
	assert.equal(player.query.view, "player");
	assert.equal(clock.query.view, "clock");
	assert.ok(windows.every(win => !win.visible), "HTML alone cannot be shown");
	let captures = 0;
	player.webContents.capturePage = async () => ({
		isEmpty: () => false, getScaleFactors: () => [1], getSize: () => ({ width: 2, height: 2 }),
		toBitmap: () => Buffer.alloc(16, ++captures),
	});
	for (const win of windows) win.webContents.emit("ipc-message", {}, "appya:wallpaper:ready");
	assert.ok(windows.every(win => win.visible));
	wallpaper.update(sender, null);
	t.mock.timers.tick(500);
	await new Promise(setImmediate);
	assert.equal(stills.length, 1, "one native still host for the direct compositor");
	const [still] = stills;
	assert.equal(still.stdin.read(12).readUInt32LE(), process.pid);
	assert.equal(still.stdin.read(32).readUInt32LE(), 2);
	assert.deepEqual(still.stdin.read(16), Buffer.alloc(16, 1));
	still.stdout.write("1");
	wallpaper.update(sender, { id: "1", title: "First", playing: true });
	assert.equal(windows.length, 2);
	assert.ok(windows.every(win => !win.closed));
	assert.equal(visibility.stdin.read(8).readInt32LE(0), 0);
	assert.equal(visibility.stdin.read(8).readInt32LE(0), -1280);
	visibility.stdout.write(Buffer.from([1, 0]));
	wallpaper.update(sender, { id: "2", title: "Second", playing: true });
	assert.equal(player.messages.at(-1)[1].paused, true);
	assert.equal(clock.messages.at(-1)[1].title, "Second");
	const cover = "avatars.yandex.net/test/%%";
	wallpaper.update(sender, { id: "2", title: "Second", cover, playing: true });
	assert.deepEqual(player.messages.at(-1), ["appya:wallpaper:backdrop", "https://avatars.yandex.net/test/1000x1000"]);
	const paints = player.messages.length;
	wallpaper.update(sender, { backdropOnly: true, cover });
	wallpaper.update(sender, { backdropOnly: true, cover: "https://example.org/no.jpg" });
	wallpaper.update({}, { backdropOnly: true, cover: "avatars.yandex.net/other/%%" });
	assert.equal(player.messages.length, paints);
	t.mock.timers.tick(600);
	await new Promise(setImmediate);
	assert.equal(stills.length, 1, "covering reuses the same still surface");
	assert.equal(still.stdin.read(32).readUInt32LE(), 2);
	assert.deepEqual(still.stdin.read(16), Buffer.alloc(16, 2));
	still.stdout.write("1");
	visibility.stdout.write(Buffer.from([0, 1]));
	const firstReveal = wallpaper.getScreens()[0].resumeRequest;
	assert.ok(firstReveal > 0);
	assert.equal(player.messages.length, paints, "keep the old frame until the fresh position arrives");
	t.mock.timers.tick(600);
	visibility.stdout.write(Buffer.from([1, 1]));
	t.mock.timers.tick(600);
	visibility.stdout.write(Buffer.from([0, 1]));
	const secondReveal = wallpaper.getScreens()[0].resumeRequest;
	assert.ok(secondReveal > firstReveal);
	const frozenCount = player.messages.length;
	wallpaper.update(sender, { id: "2", title: "Second", position: 11, resumeRequest: firstReveal });
	wallpaper.update(sender, { id: "2", position: 16, playing: true });
	assert.equal(player.messages.length, frozenCount);
	wallpaper.update(sender, { id: "2", title: "Second", position: 25, resumeRequest: secondReveal });
	assert.equal(player.messages.length, frozenCount + 2);
	assert.equal(player.messages.at(-2)[1].paused, false);
	assert.equal(player.messages.at(-1)[1].title, "Second");
	assert.equal(player.messages.at(-1)[1].position, 25);
	assert.equal(clock.messages.at(-1)[1].paused, true);
	wallpaper.setSettings({ ...settings, wallpaperAutoPause: false, wallpaperScreens: [
		{ id: 5, view: "player", animation: "static", fps: 15 }, { id: -2, view: "off" },
	] });
	assert.equal(clock.closed, true);
	assert.equal(player.closed, undefined);
	assert.equal(player.messages.at(-2)[1].animation, "static");
	assert.equal(spectrum.at(-1), false);
	assert.equal(visibility.stdin.destroyed, true);
	setDisplays([primary]);
	screen.emit("display-removed");
	setDisplays([primary, second]);
	screen.emit("display-added");
	assert.equal(windows.length, 2);
	await wallpaper.identify();
	assert.deepEqual(windows.slice(2).map((win) => win.query.number), ["1", "2"]);
	assert.ok(windows.slice(2).every((win) => win.visible && win.ignoreMouse));
	t.mock.timers.tick(2500);
	assert.ok(windows.slice(2).every((win) => win.closed));
	wallpaper.update(sender, null);
	t.mock.timers.tick(3000);
	assert.ok(!player.closed, "a missing track cannot reveal the OS wallpaper");
	assert.equal(player.messages.at(-1)[1].playing, false);
	wallpaper.setSettings({ ...settings, wallpaper: false });
	assert.ok(player.closed);
	assert.ok(still.stdin.destroyed);
	// If we start while maximized, Windows can report coverage before
	// loadFile and attachment have completed. A static frame is still needed.
	wallpaper.setSettings(settings);
	wallpaper.update(sender, { id: "3", title: "Covered from launch", playing: true });
	visibility = monitors.at(-1);
	visibility.stdout.write(Buffer.from([1, 1]));
	await new Promise(setImmediate);
	for (const win of windows.slice(-2)) {
		assert.equal(win.messages.at(-2)[1].paused, false);
		assert.equal(win.messages.at(-1)[1].title, "Covered from launch");
		win.webContents.emit("ipc-message", {}, "appya:wallpaper:ready");
		assert.ok(win.visible);
		assert.equal(win.messages.at(-1)[1].paused, true);
	}
	assert.ok(wallpaper.getScreens().every(options => options.paused));
});

test("monitor power, unlock and resume coalesce even when both displays retain the same IDs and size", async t => {
	const { send, present, request, monitors, windows, powerMonitor, wallpaper, sender } = desktopFixture(t);
	send(10);
	await present();
	const [watch] = monitors;
	// The control byte between two coverage responses must not consume the second one.
	watch.stdout.write(Buffer.from([0, 3, 0]));
	assert.ok(wallpaper.getScreens().every(s => s.paused));
	watch.stdout.write(Buffer.from([2]));
	powerMonitor.emit("resume");
	powerMonitor.emit("unlock-screen");
	t.mock.timers.tick(349);
	assert.equal(windows.length, 2);
	t.mock.timers.tick(1);
	await present();
	assert.equal(windows.length, 4);
	assert.ok(windows.slice(0, 2).every(w => w.closed));
	assert.ok(request() > 0);
	wallpaper.update(sender, { id: "2", title: "After wake", position: 87, playing: true, resumeRequest: request() });
	assert.equal(request(), 0);
	for (const win of windows.slice(2)) {
		assert.ok(win.visible);
		assert.equal(win.messages.at(-1)[1].title, "After wake");
		assert.equal(win.messages.at(-1)[1].position, 87);
		assert.equal(win.messages.at(-2)[1].paused, false);
	}
});

test("unplugging every screen and losing the reconnect event recovers the last song and native origin", async t => {
	const { send, present, request, windows, primary, screen, monitors, setDisplays, wallpaper } = desktopFixture(t, false);
	send(10);
	await present();
	assert.equal(monitors[0].stdin.readableLength, 0, "auto pause off never enumerates covering windows");
	monitors[0].stdout.write(Buffer.from([3]));
	setDisplays([]);
	screen.emit("display-removed");
	assert.deepEqual(wallpaper.getScreens(), []);
	assert.ok(windows.every(w => w.closed));
	setDisplays([primary]);
	t.mock.timers.tick(1500);
	t.mock.timers.tick(350);
	await present();
	assert.equal(windows.length, 3);
	assert.ok(request() > 0);
	send(72, request());
	assert.equal(windows[2].messages.at(-1)[1].position, 72);
	setDisplays([{ ...primary, nativeOrigin: { x: 3840, y: 0 } }]);
	screen.emit("display-metrics-changed");
	await present();
	assert.ok(windows[2].closed);
	assert.equal(windows.length, 4);
	assert.ok(windows.at(-1).visible);
});

test("disconnecting just the secondary display reattaches the surviving player and reconnects the clock", async t => {
	const { send, present, request, windows, primary, second, screen, setDisplays, wallpaper } = desktopFixture(t, false);
	send(10);
	await present();
	setDisplays([primary]);
	screen.emit("display-removed", {}, second);
	t.mock.timers.tick(350);
	await present();
	assert.ok(windows[0].closed && windows[1].closed);
	assert.equal(windows[2].query.view, "player");
	assert.ok(request());
	send(87, request());
	assert.equal(windows[2].messages.at(-1)[1].position, 87);
	setDisplays([primary, second]);
	screen.emit("display-added", {}, second);
	t.mock.timers.tick(350);
	await present();
	assert.ok(windows[2].closed);
	assert.deepEqual(windows.slice(3).map(w => w.query.view), ["player", "clock"]);
	assert.deepEqual(wallpaper.getScreens().map(s => s.id), [5, -2]);
});

test("lost player snapshots retry once and cannot permanently block ordinary playback updates", async t => {
	const { send, present, request, monitors, windows, changes, wallpaper, sender } = desktopFixture(t);
	send(10);
	await present();
	const [watch] = monitors;
	watch.stdout.write(Buffer.from([1, 0]));
	t.mock.timers.tick(200);
	watch.stdout.write(Buffer.from([0, 0]));
	const first = request();
	const before = changes.length;
	assert.ok(first > 0);
	t.mock.timers.tick(1200);
	assert.equal(changes.length, before + 1);
	assert.equal(request(), first);
	wallpaper.update(sender, { id: "1", position: 57, playing: true });
	t.mock.timers.tick(2000);
	assert.equal(request(), 0);
	assert.equal(windows[0].messages.at(-1)[1].position, 57);
	wallpaper.update(sender, { id: "1", position: 58, playing: true });
	assert.equal(windows[0].messages.at(-1)[1].position, 58);
});

test("a stalled coverage process releases the player, restarts and ignores late replies", async t => {
	const { send, present, request, monitors, wallpaper } = desktopFixture(t);
	send(10);
	await present();
	const [old] = monitors;
	old.stdout.write(Buffer.from([1, 1]));
	t.mock.timers.tick(200);
	t.mock.timers.tick(4000);
	assert.ok(old.stdin.destroyed);
	assert.ok(wallpaper.getScreens().every(s => !s.paused));
	send(72, request());
	t.mock.timers.tick(1000);
	assert.equal(monitors.length, 2);
	old.stdout.write(Buffer.from([3, 1, 1]));
	assert.ok(wallpaper.getScreens().every(s => !s.paused));
	monitors[1].stdout.write(Buffer.from([1, 0]));
	assert.deepEqual(wallpaper.getScreens().map(s => s.paused), [true, false]);
});

test("only a stalled surface is replaced, a crashed last window retries, explicit disable cancels recovery", async t => {
	const { app, send, present, request, windows, settings, wallpaper, powerMonitor } = desktopFixture(t, false);
	send(10);
	await present();
	const [player, clock] = windows;
	player.frozen = true;
	t.mock.timers.tick(5000);
	send(15);
	t.mock.timers.tick(5000);
	assert.ok(player.closed && !clock.closed);
	t.mock.timers.tick(500);
	await present();
	assert.equal(windows.length, 3);
	assert.ok(request());
	send(20, request());
	assert.equal(windows[2].messages.at(-1)[1].position, 20);
	assert.equal(clock.messages.at(-1)[1].position, 20);
	windows[2].webContents.emit("render-process-gone");
	clock.destroy();
	t.mock.timers.tick(1000);
	await present();
	assert.equal(windows.length, 5);
	assert.ok(windows.slice(-2).every(w => w.visible));
	send(30, request());
	windows[4].destroy();
	powerMonitor.emit("resume");
	wallpaper.setSettings({ ...settings, wallpaper: false });
	t.mock.timers.tick(60000);
	assert.equal(windows.length, 5);
	assert.ok(windows.every(w => w.closed));
	wallpaper.setSettings(settings);
	send(40);
	await present();
	powerMonitor.emit("unlock-screen");
	app.emit("before-quit");
	t.mock.timers.tick(60000);
	assert.equal(windows.length, 7);
	assert.ok(windows.every(w => w.closed));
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

test("lyrics follow seeks on pause and upgrade plain text to late timecodes for this track only", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const updates = [];
	let setSettings, notify;
	const progress = {
		value: { position: 0, duration: 100 },
		onChange(fn) { notify = fn; return () => { notify = null; }; },
	};
	const meta = { id: 8, title: "Test", isLyricsAvailable: true };
	const sync = { currentTrackId: "7", isResolved: true, lines: [{ text: "old", fromSec: 0 }] };
	const root = {
		isRootModel: true,
		sonataState: { isPlaying: false, entityMeta: meta, position: 2 },
		trackLyrics: { currentTrackId: "8", isResolved: true, lyrics: "a\nb\nc\nd\ne" },
		fullscreenPlayer: { syncLyrics: sync },
	};
	const bar = { __reactFiber$test: {
		memoizedProps: { value: root },
		dependencies: { firstContext: { memoizedValue: { state: { playerState: { progress } } } } },
	} };
	const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
	observePlayer({
		getSettings: async () => ({ wallpaper: true }),
		onSettingsChanged(fn) { setSettings = fn; },
		sendWallpaper(value) { updates.push(normalizeUpdate(value)); },
	}, doc);
	await Promise.resolve();
	const plain = lyricRows(updates[0]);
	assert.equal(plain.length, 5);
	assert.equal(updates[0].position, 0);
	t.mock.timers.tick(1000);
	assert.equal(updates.length, 1, "no repeat text broadcasts");
	progress.value.position = 85;
	notify();
	assert.equal(updates.at(-1).title, undefined);
	assert.equal(lyricIndex(plain, updates.at(-1).position), -1);
	Object.assign(sync, { currentTrackId: "8", lines: [
		{ text: "late", fromSec: 80 }, { text: "first", fromSec: 1 }, { text: "middle", fromSec: 4 },
	] });
	t.mock.timers.tick(250);
	const timed = lyricRows(updates.at(-1));
	assert.equal(updates.at(-1).text, undefined);
	assert.equal(timed[lyricIndex(timed, updates.at(-1).position, 100)].text, "late");
	progress.value.position = 5;
	notify();
	assert.equal(timed[lyricIndex(timed, updates.at(-1).position, 100)].text, "middle");
	root.sonataState.isPlaying = true;
	t.mock.timers.tick(250);
	progress.value.position = 91;
	notify();
	assert.equal(updates.at(-1).position, 91);
	progress.value.position = 0;
	notify();
	assert.equal(lyricIndex(timed, updates.at(-1).position, 100), -1);
	root.sonataState.entityMeta = { id: 9, title: "Next" };
	t.mock.timers.tick(250);
	assert.deepEqual(lyricRows(updates.at(-1)), []);
	setSettings({ wallpaper: false });
	assert.equal(notify, null);
});

test("the five lyric slots keep the current line second, with no wrap at either end", () => {
	const lines = lyricRows({ text: "one\ntwo\nthree\nfour\nfive\nsix" });
	for (const [index, expected] of [
		[-1, ["...", "", "one", "two", "three"]],
		[0, ["...", "one", "two", "three", "four"]],
		[2, ["two", "three", "four", "five", "six"]],
		[5, ["five", "six", "", "", ""]],
	]) {
		const rows = lyricWindow(lines, index);
		assert.deepEqual(rows.map(row => row.text), expected);
		assert.equal(rows.findIndex(row => row.active), index < 0 ? -1 : 1);
	}
});

test("native lyrics reach the wallpaper at the current position without opening search, even in a hidden player", async t => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
	const meta = { id: 91, title: "Учебная запись", artists: [{ name: "Студия" }],
		isLyricsAvailable: true, isSyncLyricsAvailable: true };
	const pending = Promise.withResolvers();
	const calls = [], updates = [];
	let change;
	const sync = {
		async getData(id) {
			calls.push(["native", id]);
			this.isLoading = true;
			await pending.promise;
			this.currentTrackId = String(id);
			this.lines = [{ text: "Вступительная фраза", fromSec: 2 }, { text: "Фраза на экране", fromSec: 86.7 },
				{ text: "Следующая фраза", fromSec: 89 }];
			this.isResolved = true;
			this.isLoading = false;
		},
	};
	const root = {
		isRootModel: true, fullscreenPlayer: { syncLyrics: sync },
		trackLyrics: { getLyrics() { calls.push("plain"); } },
		sonataState: { isPlaying: true, position: 87, duration: 189, entityMeta: meta },
	};
	const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
	observePlayer({
		getSettings: async () => ({ wallpaper: true, lyricsAnalysis: true, externalLyrics: true }),
		onSettingsChanged(fn) { change = fn; },
		lookupLyrics: async () => { calls.push("external"); },
		recognizeLyrics: async () => { calls.push("asr"); },
		sendWallpaper(value) { updates.push(normalizeUpdate(value)); },
	}, { hidden: true, querySelector: () => bar, addEventListener() {}, removeEventListener() {} });
	await new Promise(setImmediate);
	assert.deepEqual(calls, [["native", 91]]);
	pending.resolve();
	await new Promise(setImmediate);
	const update = updates.at(-1);
	const lines = lyricRows(update);
	assert.equal(lyricWindow(lines, lyricIndex(lines, update.position))[1].text, "Фраза на экране");
	t.mock.timers.tick(5000);
	assert.deepEqual(calls, [["native", 91]]);
	change({ wallpaper: false, externalLyrics: false });
});

test("provisional plain lyrics stay still until the native intro arrives, using the player's own clock", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const sync = { currentTrackId: 72, isLoading: true };
	const meta = { id: 72, title: "Пример", isLyricsAvailable: true, isSyncLyricsAvailable: true };
	const root = {
		isRootModel: true,
		sonataState: { isPlaying: true, entityMeta: meta, duration: 260 },
		trackLyrics: { currentTrackId: 72, isResolved: true, lyrics: "♪\n(Музыка)\nРаз\nДва\nТри\nЧетыре" },
		fullscreenPlayer: { syncLyrics: sync },
	};
	const progress = { value: { position: 0 } };
	const audio = { currentTime: 32, readyState: 4, playbackRate: 1 };
	const controller = { state: { playerState: { progress },
		currentMediaPlayer: { value: { currentAudioElement: { value: audio } } } } };
	const bar = { __reactFiber$test: { memoizedProps: { value: root },
		return: { memoizedProps: { value: controller } } } };
	let change, requests = 0;
	const updates = [];
	observePlayer({
		getSettings: async () => ({ wallpaper: true }),
		onSettingsChanged(fn) { change = fn; },
		lookupLyrics: async () => { requests++; },
		recognizeLyrics: async () => { requests++; },
		analyzeLyricsAudio: async () => { requests++; },
		sendWallpaper(value) { updates.push(normalizeUpdate(value)); },
	}, { querySelector: () => bar, addEventListener() {}, removeEventListener() {} });
	await new Promise(setImmediate);
	assert.equal(updates[0].untimed, true);
	assert.equal(updates[0].lines[0].text, "Раз");
	assert.equal(updates[0].position, 0);
	progress.value.position = 3;
	audio.currentTime = 34;
	Object.assign(sync, { isLoading: false, isResolved: true, lines: [
		{ text: "…", fromSec: 0 }, { text: "♪", fromSec: 2 }, { text: "Раз", fromSec: 19.5 },
		{ text: "Два", fromSec: 24 }, { text: "Три", fromSec: 29 }, { text: "Четыре", fromSec: 36 },
	] });
	t.mock.timers.tick(250);
	const exact = updates.at(-1);
	assert.equal(exact.untimed, undefined);
	assert.equal(exact.position, 3);
	assert.equal(introTime(exact.lines, exact.position), "0:17");
	assert.equal(lyricIndex(exact.lines, exact.position, 260), -1);
	sync.lines = sync.lines.slice(2).map(line => ({ ...line, fromSec: line.fromSec + 1 }));
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).lines[0].fromSec, 20.5);
	assert.equal(requests, 0, "native timecodes never compete with a decoder or catalog");
	// Plain lyrics can also arrive before the player drops the previous
	// media element. Its last position must not reach the new timeline.
	root.sonataState.entityMeta = { id: 73, title: "Другой трек", isLyricsAvailable: true };
	root.trackLyrics = { currentTrackId: 73, isResolved: true, lyrics: "Текст новой песни" };
	progress.value.position = 0;
	audio.currentTime = 187;
	audio.seeking = true;
	audio.playbackRate = 2;
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).id, "73");
	assert.equal(updates.at(-1).position, 0);
	assert.equal(updates.at(-1).untimed, true);
	assert.equal(updates.at(-1).playing, true);
	assert.equal(updates.at(-1).speed, 1);
	progress.value.position = 2;
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).position, 2);
	Object.assign(audio, { currentTime: 2.25, seeking: false, playbackRate: 1 });
	t.mock.timers.tick(250);
	assert.equal(updates.at(-1).position, 2.25, "keep high resolution for live listening after the handoff");
	change({ wallpaper: false, externalLyrics: false });
});

test("intro countdown uses the first timecode and never guesses a time from plain text", () => {
	const lines = [{ fromSec: 66.25, text: "first" }, { fromSec: 69, text: "second" }];
	assert.equal(introTime(lines, 1.1), "1:06");
	assert.equal(introTime(lines, 66), "0:01");
	assert.equal(introTime(lines, 66.25), "");
	assert.equal(introTime([{ text: "plain" }], 0), "");
	assert.deepEqual(lyricWindow(lines, -1, "0:01").map(row => row.text), ["...", "0:01", "first", "second", ""]);
	assert.equal(nextLyricTime(lines, -1, 200), 66.25);
	assert.equal(nextLyricTime(lines, 1, 200), Infinity);
	assert.equal(nextLyricTime([{ text: "a" }, { text: "b" }], 0), Infinity);
	assert.equal(lyricIndex([...lines, { fromSec: 69, text: "last" }], 69, 200), 2);
});

test("the strip fits ten lines beyond the viewport and never remeasures the visible text on a step", t => {
	const oldStyle = global.getComputedStyle;
	t.after(() => {
		if (!oldStyle) delete global.getComputedStyle;
		else global.getComputedStyle = oldStyle;
	});
	let layouts = 0;
	global.getComputedStyle = () => {
		layouts++;
		return { fontWeight: "550", fontSize: "30px", fontFamily: "sans-serif" };
	};
	const measured = [], moves = [];
	const context = { measureText(text) { measured.push(text); return { width: 900 }; } };
	function element() {
		const classes = new Set();
		return {
			style: {}, dataset: {}, children: [], classList: {
				toggle(name, active) { if (active) classes.add(name); else classes.delete(name); },
				add: name => classes.add(name),
				contains: name => classes.has(name),
			},
			get firstChild() { return this.children[0]; },
			appendChild(child) { this.children.push(child); child.parent = this; },
			replaceChildren(...nodes) { this.children = []; nodes.forEach(child => this.appendChild(child)); },
			remove() { this.parent.children = this.parent.children.filter(row => row !== this); },
			animate(frames) { moves.push(frames); return { cancel() {} }; },
			getContext() { return context; },
		};
	}
	const viewport = Object.assign(element(), { clientWidth: 720, ownerDocument: { createElement: element } });
	const strip = createLyricStrip(viewport, { lyrics: true });
	const track = { duration: 120, speed: 1 };
	const lines = Array.from({ length: 60 }, (_, i) => ({ text: "row " + i, fromSec: 2 * i }));
	strip.reset(lines);
	strip.show(10, track, true);
	const grid = viewport.firstChild;
	const previous = grid.children.slice();
	assert.equal(previous.length, 5);
	assert.equal(measured.length, 15);
	assert.equal(measured.at(-1), "row 18");
	const adjusted = lines.map((row, index) => index === 6 ? { ...row, fromSec: 11.5 } : row);
	strip.reset(adjusted, false, true);
	assert.equal(strip.show(10.3, track, false), 11.5);
	assert.equal(grid.children[1], previous[1]);
	assert.equal(measured.length, 15);
	strip.show(12, track, false);
	assert.equal(measured.length, 16);
	assert.equal(layouts, 1);
	assert.equal(moves.filter(frames => frames[0].transform).length, 1);
	assert.equal(grid.children[2], previous[2]);
	strip.show(12, track, true);
	assert.equal(grid.children.length, 5);
	assert.equal(grid.children[1], previous[2]);
	strip.show(88, track, true);
	assert.equal(grid.children[1].firstChild.textContent, "row 44");
	strip.show(0, track, true);
	assert.equal(grid.children[0].firstChild.textContent, "...");
	assert.equal(grid.children[1].firstChild.textContent, "row 0");
});

test("a new heading replaces a running slide and restores without replaying it", () => {
	const makeElement = () => {
		const effects = new Set();
		return {
			getAnimations: () => [...effects],
			animate(keys, options) {
				const effect = { keys, options, cancel: () => effects.delete(effect) };
				effects.add(effect);
			},
		};
	};
	const title = makeElement(), artist = makeElement();
	animateTrackHeading(title, artist, 1, {});
	animateTrackHeading(title, artist, -1, {});
	assert.deepEqual(title.getAnimations().map(a => a.keys[0].transform), ["translateX(-4%)"]);
	assert.deepEqual(artist.getAnimations().map(a => a.options.delay), [65]);
	animateTrackHeading(title, artist, 1, { skipTransition: true });
	assert.equal(title.getAnimations().length, 0);
	assert.equal(artist.getAnimations().length, 0);
});

test("queue hearts animate only actual changes and respect static mode and restores", () => {
	const frames = [];
	let cancelled = 0;
	const heart = {
		hidden: true,
		getAnimations: () => frames.length ? [{ cancel() { cancelled++; } }] : [],
		animate: keys => frames.push(keys),
	};
	setQueueHeart(heart, true, {});
	setQueueHeart(heart, true, {});
	assert.equal(heart.hidden, false);
	assert.equal(frames.length, 1);
	assert.equal(frames[0][0].opacity, 0);
	setQueueHeart(heart, false, {});
	assert.equal(cancelled, 1);
	assert.equal(frames[1].at(-1).opacity, 0);
	assert.equal(heart.hidden, true);
	setQueueHeart(heart, true, { skipTransition: true });
	assert.equal(heart.hidden, false);
	setQueueHeart(heart, true, { likes: false, skipTransition: true });
	assert.equal(heart.hidden, true);
	assert.equal(frames.length, 2);
});

test("a named wave uses the active station chip even if the session still has a generic seed", () => {
    const root = { sonataState: { entityMeta: { id: 8, title: "Смесь" }, contextType: "vibe" },
        vibe: { meta: { stationType: "track", title: "Obrigado" } } };
    const context = { type: "vibe", meta: { session: { wave: { seeds: ["user:onyourwave"] } } } };
    const state = { currentContext: { value: { data: context } } };
    const source = () => readTrack(root, null, null, state).source;
    assert.equal(source(), "Obrigado");
    root.vibe.meta.stationType = null;
    assert.equal(source(), "Моя волна");
    root.vibe.meta = { stationType: "artist", title: "Другой источник" };
    assert.equal(source(), "Другой источник");
    root.sonataState.contextType = context.type = "playlist";
    context.meta.title = "Подборка";
    assert.equal(source(), "Подборка");
});

test("plain lyrics never guess the current line from the playback fraction", () => {
	const rows = lyricRows({ text: "  a \r\nb\n\n c\rd\ne\n" });
	assert.deepEqual(rows.map(row => row.text), ["a", "b", "c", "d", "e"]);
	for (const position of [0, 104, 353]) assert.equal(lyricIndex(rows, position), -1);
	assert.equal(lyricIndex([], 1), -1);
});

test("native plain lyrics wait only for their own timecodes and retry a transient failure once", async t => {
	t.mock.timers.enable({ apis: ["Date"] });
	const meta = { id: 91, isLyricsAvailable: true, isSyncLyricsAvailable: true };
	const pending = Promise.withResolvers(), requests = [];
	const sync = { getData(id) { requests.push(["sync", id]); return pending.promise; } };
	const plain = { getLyrics(id) { requests.push(["plain", id]); this.isRejected = true; } };
	const root = { sonataState: { entityMeta: meta }, fullscreenPlayer: { syncLyrics: sync }, trackLyrics: plain };
	const requested = {};
	getLyrics(root, requested);
	getLyrics(root, requested);
	assert.deepEqual(requests, [["sync", 91]], "no second load before the model reports isLoading");
	sync.isLoading = true;
	meta.id = 92;
	meta.isSyncLyricsAvailable = false;
	const next = {};
	getLyrics(root, next);
	pending.resolve();
	await new Promise(setImmediate);
	assert.deepEqual(requests, [["sync", 91], ["plain", 92]]);
	for (let i = 0; i < 3; i++) {
		t.mock.timers.tick(5000);
		getLyrics(root, next);
		await new Promise(setImmediate);
	}
	assert.deepEqual(requests, [["sync", 91], ["plain", 92], ["plain", 92]]);
});

test("failed sync request retries once, without hiding plain text or reloading a resolved track", t => {
	t.mock.timers.enable({ apis: ["Date"] });
	let attempts = 0;
	const sync = { isRejected: true, getData() { attempts++; } };
	const root = {
		sonataState: { entityMeta: { id: "4", isLyricsAvailable: true, isSyncLyricsAvailable: true } },
		trackLyrics: { currentTrackId: 4, isResolved: true, lyrics: "plain" },
		fullscreenPlayer: { syncLyrics: sync },
	};
	const requested = {};
	const fallback = getLyrics(root, requested);
	assert.equal(fallback.text, "plain");
	for (let i = 0; i < 80; i++) {
		t.mock.timers.tick(250);
		assert.equal(getLyrics(root, requested, fallback), fallback);
		assert.equal(attempts, i < 19 ? 1 : 2);
	}
	Object.assign(sync, { isRejected: false, currentTrackId: 4, isResolved: true, lines: [
		{ text: "ok", fromSec: 2 }, { text: "", fromSec: 3 }, { text: "bad", fromSec: NaN },
	] });
	assert.deepEqual(getLyrics(root, requested, fallback), { lines: [{ text: "ok", fromSec: 2 }] });
	assert.equal(attempts, 2);
});

test("only the active audio element can override the model position when live progress is unavailable", () => {
	const root = { sonataState: { entityMeta: { id: "1", title: "Test" }, position: 10 } };
	const audio = { currentTime: 50, paused: true };
	const player = { currentMediaPlayer: { value: { currentAudioElement: { value: audio } } } };
	assert.equal(readTrack(root, null, audio, player).position, 50);
	assert.equal(readTrack(root, null, { currentTime: 100 }, {}).position, 10);
	player.playerState = { progress: { value: { position: 0 } } };
	assert.equal(readTrack(root, null, audio, player).position, 0);
});

test("the second screen keeps one upcoming wave track and two in playlists, in playback order", async (t) => {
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
	assert.deepEqual(updates[0].queue.map((item) => item.title), ["6", "4"]);
	assert.deepEqual(readQueue(queue, "2").map(item => item.title), ["6", "4", "3"]);
	const previous = { wave: true, id: "2", title: "2", neighbors: updates[0].queue };
	assert.deepEqual(readQueue(queue, "4", null, true, previous).map(item => item.id), ["2"]);
	queue.order.value[5] = 5;
	t.mock.timers.tick(250);
	assert.equal(updates.length, 1, "an unconfirmed second recommendation must not redraw the queue");
	assert.deepEqual(readQueue(queue, "4"), []);
	assert.equal(updates[0].source, "Моя волна");
	assert.equal(updates[0].cutout, "https://avatars.yandex.net/track/orig");
	assert.equal(updates[0].liked, true);
	assert.deepEqual(updates[0].queue.map((item) => item.liked), [true, false]);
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

test("clock rolls changed places right to left within one second and never animates a format switch", () => {
	const rolls = [];
	const doc = { createElement: () => ({
		ownerDocument: doc, getAnimations: () => [], setAttribute() {},
		replaceChildren(first) { this.firstElementChild = first; }, append() {},
		animate(_frames, timing) {
			if (this.className !== "outgoing") rolls.push([this.textContent, timing.delay, timing.duration]);
			return {};
		},
	}) };
	const motion = {};
	const show = createRollingText({ id: "clock-time", ownerDocument: doc, replaceChildren() {} }, motion);
	show("12:34");
	show("12:34:59");
	assert.deepEqual(rolls, []);
	show("12:35:00");
	assert.deepEqual(rolls.map(([digit, delay]) => [digit, delay]), [["0", 0], ["0", 145], ["5", 290]]);
	rolls.length = 0;
	show("12:35:01");
	assert.deepEqual(rolls, [["1", 0, 460]]);
	rolls.length = 0;
	motion.skipTransition = true;
	show("23:59:59");
	motion.skipTransition = false;
	show("00:00:00");
	assert.deepEqual(rolls.map(([, delay]) => delay), [0, 100, 200, 300, 400, 500]);
	assert.ok(rolls.every(([, delay, duration]) => delay + duration < 1000));
	rolls.length = 0;
	show("00:00");
	assert.deepEqual(rolls, []);
});

test("covering the desktop holds finite animations instead of forcing the last frame", t => {
	const previous = global.window;
	t.after(() => { if (previous === undefined) delete global.window; else global.window = previous; });
	global.window = { matchMedia: () => ({ matches: false }) };
	const calls = [];
	const moving = {
		playState: "running", currentTime: 175,
		effect: { getComputedTiming: () => ({ endTime: 500 }) },
		pause() { calls.push("pause"); this.playState = "paused"; },
		play() { calls.push("play"); this.playState = "running"; },
		finish() { calls.push("finish"); },
	};
	const stopped = { ...moving, playState: "paused" };
	const motion = createMotion({
		body: { dataset: {}, classList: { toggle() {} }, style: { setProperty() {} } },
		getAnimations: () => [moving, stopped],
	});
	motion.set({ paused: true });
	motion.set({ paused: true });
	assert.equal(moving.currentTime, 175);
	assert.deepEqual(calls, ["pause"]);
	motion.set({ paused: false });
	assert.deepEqual(calls, ["pause", "play"]);
	assert.equal(stopped.playState, "paused");
});

test("capture visibility and native coverage coalesce changes into one frame without playing them back", () => {
	const ipc = new EventEmitter();
	const draw = data => ipc.emit("appya:wallpaper:draw", null, data);
	const pause = paused => ipc.emit("appya:wallpaper:options", null, { paused });
	const doc = new EventEmitter();
	doc.addEventListener = doc.on;
	doc.body = { classList: { toggle() {} } };
	const visibility = hidden => {
		doc.hidden = hidden;
		doc.emit("visibilitychange");
	};
	const motion = { set(options) { Object.assign(this, options); } };
	const rendered = [];
	bindWallpaper(doc, ipc, motion, () => {}, data => {
		if (!motion.paused) rendered.push({ ...data, instant: !!motion.restoring });
	});
	pause(false);
	draw({ id: "1", title: "First", position: 15 });
	visibility(true);
	for (let i = 16; i <= 25; i++) draw({ id: "1", position: i });
	draw({ id: "1", levels: [1, 0, 0] });
	assert.equal(rendered.length, 1);
	visibility(false);
	assert.deepEqual(rendered[1], { id: "1", title: "First", position: 25, instant: true });
	pause(true);
	visibility(true);
	pause(false);
	visibility(false);
	draw({ id: "1", position: 35 });
	assert.equal(rendered.length, 2, "native resume must wait for a fresh full snapshot");
	draw({ id: "2", title: "Second", position: 2 });
	assert.deepEqual(rendered[2], { id: "2", title: "Second", position: 2, instant: true });
	visibility(true);
	pause(true);
	visibility(false);
	pause(false);
	draw({ id: "3", title: "Third", position: 0 });
	draw({ id: "3", position: 1 });
	assert.equal(rendered.length, 5);
	assert.equal(rendered[3].instant, true);
	assert.equal(rendered[4].instant, false);
});

test("revealing the same track preserves source, artist and lyrics and publishes one fresh snapshot", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	let change, requests = 0;
	const updates = [];
	const meta = { id: "4", title: "First", artists: [{ id: "1", name: "Artist" }], isSyncLyricsAvailable: true };
	const root = {
		isRootModel: true,
		sonataState: { isPlaying: true, position: 7, duration: 200, entityMeta: meta, contextType: "playlist" },
		fullscreenPlayer: { syncLyrics: { currentTrackId: "4", isResolved: true, lines: [{ text: "line", fromSec: 1 }] } },
		$treenode: { root: { environment: { artistsResource: { getInfo: async () => {
			requests++;
			return { artist: { cover: { uri: "photo" } }, stats: { lastMonthListeners: 75 } };
		} } } } },
	};
	const state = { queueState: {}, currentContext: { value: { data: { type: "playlist", meta: { title: "Source" } } } } };
	const bar = { __reactFiber$test: { memoizedProps: { value: root }, dependencies: { firstContext: { memoizedValue: { state } } } } };
	observePlayer({
		getSettings: async () => ({ wallpaper: true, wallpaperScreens: [{ view: "player" }] }),
		onSettingsChanged() {},
		onWallpaperScreensChanged(fn) { change = fn; },
		sendWallpaper(value) { updates.push(value); },
	}, { querySelector: () => bar, addEventListener() {}, removeEventListener() {} });
	await new Promise(setImmediate);
	t.mock.timers.tick(250);
	const last = updates.at(-1);
	assert.equal(last.listeners, 75);
	assert.equal(last.source, "Source");
	for (let i = 1; i <= 8; i++) {
		const count = updates.length;
		change([{ view: "player", paused: true }]);
		root.sonataState.position += 10;
		t.mock.timers.tick(10000);
		assert.equal(updates.length, count);
		change([{ view: "player", resumeRequest: i }]);
		assert.equal(updates.length, count + 1);
		assert.deepEqual(updates.at(-1), { ...last, position: 7 + 10 * i, resumeRequest: i });
		t.mock.timers.tick(500);
		assert.equal(updates.length, count + 1);
	}
	assert.equal(requests, 1);
	change([{ view: "player", paused: true }]);
	root.sonataState.entityMeta = { id: "7", title: "Next" };
	change([{ view: "player", resumeRequest: 9 }]);
	assert.equal(updates.at(-1).title, "Next");
	assert.equal(updates.at(-1).lyrics, null);
	assert.equal(updates.at(-1).listeners, undefined);
	change([]);
});

test("a reveal request survives an empty player until its first complete track snapshot", async t => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"] });
	const updates = [];
	const state = { entityMeta: { id: "8", title: "First" }, position: 11, duration: 96 };
	const root = { isRootModel: true, sonataState: state };
	const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
	let change;
	observePlayer({
		getSettings: async () => ({ wallpaper: true, wallpaperScreens: [{ view: "player" }] }),
		onSettingsChanged() {},
		onWallpaperScreensChanged(fn) { change = fn; },
		sendWallpaper(value) { updates.push(value); },
	}, { querySelector: () => bar, addEventListener() {}, removeEventListener() {} });
	await new Promise(setImmediate);
	assert.equal(updates[0].title, "First");
	for (const [request, missing] of [[1, 1000], [2, 4500]]) {
		change([{ view: "player", paused: true }]);
		state.entityMeta = null;
		change([{ view: "player", resumeRequest: request }]);
		t.mock.timers.tick(missing);
		assert.equal(updates.at(-1), null);
		const count = updates.length;
		state.entityMeta = { id: "8", title: "First" };
		state.position += 20;
		t.mock.timers.tick(1000);
		assert.equal(updates.length, count + 1);
		assert.equal(updates.at(-1).title, "First");
		assert.equal(updates.at(-1).position, state.position);
		assert.equal(updates.at(-1).resumeRequest, request);
	}
	change([]);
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
	root.sonataState.entityMeta.coverUri = "avatars.yandex.net/test/%%";
	t.mock.timers.tick(5000);
	assert.deepEqual(updates.slice(1), [{ backdropOnly: true, cover: "avatars.yandex.net/test/%%" }]);
	assert.equal(lyrics, 0);
	change([{ view: "player", lyrics: true }, { view: "clock", queue: true }]);
	assert.equal(updates.at(-1).title, "Yay Yay");
	assert.equal(updates.at(-1).position, 45);
	assert.deepEqual(updates.at(-1).queue, []);
	assert.equal(lyrics, 1);
	change([]);
});
