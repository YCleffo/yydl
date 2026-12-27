"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");

const { coverUrl } = require("../../js/sites/yandex/download-common.js");

function normalizeUpdate(data) {
	if (!data || typeof data.id !== "string" || !data.id || data.id.length > 400) return null;
	const update = {
		id: data.id,
		position: Number.isFinite(data.position) ? Math.max(0, data.position) : 0,
		duration: Number.isFinite(data.duration) ? Math.max(0, data.duration) : 0,
		playing: data.playing === true,
		speed: Number.isFinite(data.speed) && data.speed > 0 && data.speed <= 4 ? data.speed : 1,
	};
	if (typeof data.title !== "string" || !data.title) return update;
	update.title = data.title.slice(0, 400);
	update.artist = typeof data.artist === "string" ? data.artist.slice(0, 400) : "";
	update.cover = coverUrl(data.cover, 1000);
	update.photo = coverUrl(data.photo, 200);
	update.listeners = Number.isSafeInteger(data.listeners) && data.listeners > 0 ? data.listeners : 0;
	const lyrics = data.lyrics;
	if (Array.isArray(lyrics?.lines)) {
		update.lines = lyrics.lines.slice(0, 1000)
			.filter((line) => typeof line?.text === "string" && Number.isFinite(line.fromSec))
			.map(({ text, fromSec }) => ({ text: text.slice(0, 500), fromSec }))
			.sort((a, b) => a.fromSec - b.fromSec);
	} else if (typeof lyrics?.text === "string") {
		update.text = lyrics.text.slice(0, 32000);
	}
	return update;
}

// A slow desktop compositor should only keep the newest pending frame in memory.
// When frames are skipped, send a full image so every changed region gets through.
function presentFrames(contents, exe, onError) {
	const child = spawn(exe, ["/wallpaper"], {
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	let closed = false;
	let busy = false;
	let first = true;
	let pending = null;
	let details = "";
	let timeout = setTimeout(() => fail(new Error("No wallpaper frame")), 8000);

	function fail(error) {
		if (closed) return;
		close();
		onError(error);
	}

	function send(image, dirty) {
		try {
			const scale = image.getScaleFactors()[0] || 1;
			const { width, height } = image.getSize(scale);
			const partial = !first && scale === 1 && dirty &&
				dirty.x >= 0 && dirty.y >= 0 && dirty.width > 0 && dirty.height > 0 &&
				dirty.x + dirty.width <= width && dirty.y + dirty.height <= height;
			const rect = partial ? dirty : { x: 0, y: 0, width, height };
			const pixels = partial ? image.crop(rect).toBitmap() : image.toBitmap({ scaleFactor: scale });
			if (pixels.length !== rect.width * rect.height * 4) {
				throw new Error("Invalid wallpaper frame size");
			}
			const header = Buffer.alloc(24);
			[width, height, rect.x, rect.y, rect.width, rect.height]
				.forEach((value, index) => header.writeUInt32LE(value, index * 4));
			first = false;
			busy = true;
			clearTimeout(timeout);
			timeout = setTimeout(() => fail(new Error("Wallpaper host timed out")), 8000);
			child.stdin.write(header);
			child.stdin.write(pixels);
		} catch (error) {
			fail(error);
		}
	}

	function paint(_event, dirty, image) {
		if (closed || image.isEmpty()) return;
		if (busy) pending = image;
		else send(image, dirty);
	}

	function close() {
		closed = true;
		clearTimeout(timeout);
		pending = null;
		contents.off("paint", paint);
		child.stdin.destroy();
	}

	child.on("error", fail);
	child.stdin.on("error", fail);
	child.stderr.on("data", (data) => { details = (details + data.toString()).slice(-500); });
	child.on("close", (code) => fail(new Error(details.trim() || "Wallpaper host exited: " + code)));
	child.stdout.on("data", (data) => {
		if (closed || data.toString() !== "1") return;
		clearTimeout(timeout);
		busy = false;
		if (pending) {
			const next = pending;
			pending = null;
			send(next);
		}
	});
	contents.on("paint", paint);
	contents.setFrameRate(12);
	return close;
}

function createWallpaper({ app, BrowserWindow, screen }, storage, broadcast) {
	let owner;
	let window;
	let stopPresenting;
	let track;
	let previousThrottling;
	let enabled = storage.getSettings().wallpaper === true;

	function closeWindow() {
		stopPresenting?.();
		stopPresenting = null;
		const win = window;
		window = null;
		if (win && !win.isDestroyed()) win.destroy();
	}

	function stop() {
		closeWindow();
		track = null;
		if (owner && !owner.isDestroyed()) owner.setBackgroundThrottling(previousThrottling);
		owner = null;
	}

	function fail(error) {
		console.warn("[AppYa/wallpaper]", error.message);
		enabled = false;
		stop();
		broadcast("appya:settings:changed-event", storage.updateSettings({ wallpaper: false }));
		broadcast("appya:wallpaper:error", "Не удалось показать обои на рабочем столе");
	}

	async function openWindow() {
		const win = new BrowserWindow({
			...screen.getPrimaryDisplay().bounds,
			title: "AppYa Wallpaper",
			show: false,
			frame: false,
			// On Windows the default window frame clips offscreen content to the work area.
			thickFrame: false,
			fullscreen: true,
			focusable: false,
			skipTaskbar: true,
			resizable: false,
			backgroundColor: "#101113",
			webPreferences: {
				preload: path.join(__dirname, "wallpaper-view.js"),
				partition: "appya-wallpaper",
				offscreen: true,
				nodeIntegration: false,
				contextIsolation: true,
				sandbox: true,
				backgroundThrottling: false,
			},
		});
		window = win;
		const contents = win.webContents;
		contents.setWindowOpenHandler(() => ({ action: "deny" }));
		contents.on("will-navigate", (event) => event.preventDefault());
		contents.on("render-process-gone", () => {
			if (window === win) fail(new Error("Wallpaper renderer stopped"));
		});
		win.on("closed", () => {
			if (window === win) stop();
		});
		try {
			await win.loadFile(path.join(__dirname, "wallpaper.html"));
			if (window !== win) return;
			stopPresenting = presentFrames(contents, path.join(storage.dataDir, "AppYa.exe"), fail);
			contents.send("appya:wallpaper:draw", track);
			contents.invalidate();
		} catch (error) {
			if (window === win) fail(error);
		}
	}

	function update(sender, data) {
		if (!enabled || (owner && owner !== sender)) return;
		const next = normalizeUpdate(data);
		if (!next) {
			stop();
			return;
		}
		if (!next.title && next.id !== track?.id) return;
		track = next.title ? next : { ...track, ...next };
		if (!owner) {
			owner = sender;
			previousThrottling = owner.getBackgroundThrottling();
			owner.setBackgroundThrottling(false);
		}
		if (!window) {
			openWindow().catch(fail);
		} else if (stopPresenting) {
			window.webContents.send("appya:wallpaper:draw", next);
		}
	}

	function refreshDisplay() {
		if (!track) return;
		closeWindow();
		openWindow().catch(fail);
	}

	app.on("before-quit", stop);
	app.on("web-contents-created", (_event, contents) => {
		const release = () => {
			if (owner === contents) stop();
		};
		contents.on("destroyed", release);
		contents.on("render-process-gone", release);
		contents.on("did-navigate", release);
	});
	app.whenReady().then(() => {
		for (const event of ["display-added", "display-removed", "display-metrics-changed"]) {
			screen.on(event, refreshDisplay);
		}
	});
	return {
		update,
		setEnabled(value) {
			enabled = value === true;
			if (!enabled) stop();
		},
	};
}

module.exports = { createWallpaper, normalizeUpdate };
