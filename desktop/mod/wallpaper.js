"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");

const { screenOptions } = require("./storage.js");
const { coverUrl } = require("../../js/sites/yandex/download-common.js");

function normalizeQueue(items) {
    const neighbors = new Map();
    for (const item of items.slice(0, 4)) {
        if (![-1, 1, 2].includes(item?.offset) || typeof item.title !== "string" || !item.title.trim()) continue;
        neighbors.set(item.offset, {
            offset: item.offset,
            id: typeof item.id === "string" ? item.id.slice(0, 400) : "",
            title: item.title.slice(0, 400),
            artist: typeof item.artist === "string" ? item.artist.slice(0, 400) : "",
            cover: coverUrl(item.cover, 100),
            liked: item.liked === true,
        });
    }
    return Array.from(neighbors.values()).sort((a, b) => a.offset - b.offset);
}

function normalizeUpdate(data) {
    if (!data || typeof data.id !== "string" || !data.id || data.id.length > 400) return null;
    if (data.levels !== undefined) {
        if (!Array.isArray(data.levels) || data.levels.length !== 3 ||
            !data.levels.every((level) => Number.isFinite(level) && level >= 0 && level <= 1)) return null;
        return { id: data.id, levels: data.levels };
    }
    if (Array.isArray(data.queue) && !data.title) return { id: data.id, queue: normalizeQueue(data.queue) };
    const update = {
        id: data.id,
        position: Number.isFinite(data.position) ? Math.max(0, data.position) : 0,
        duration: Number.isFinite(data.duration) ? Math.max(0, data.duration) : 0,
        playing: data.playing === true,
        speed: Number.isFinite(data.speed) && data.speed > 0 && data.speed <= 4 ? data.speed : 1,
    };
    if (data.seek === true) update.seek = true;
    if (typeof data.title !== "string" || !data.title) return update;
    update.title = data.title.slice(0, 400);
    update.queue = normalizeQueue(Array.isArray(data.queue) ? data.queue : []);
    update.artist = typeof data.artist === "string" ? data.artist.slice(0, 400) : "";
    update.cover = coverUrl(data.cover, 1000);
    update.photo = coverUrl(data.photo, 800);
    update.cutout = typeof data.cutout === "string" ? coverUrl(data.cutout.replace("%%", "orig")) : "";
    update.source = typeof data.source === "string" ? data.source.trim().slice(0, 180) : "";
    update.liked = data.liked === true;
    update.listeners = Number.isSafeInteger(data.listeners) && data.listeners > 0 ? data.listeners : 0;
    if (data.hasLyrics === true) update.hasLyrics = true;
    const lyrics = data.lyrics;
    if (["LRCLIB", "Песни.net", "Lyricsnet", "lyrics.ovh", "TinyASR · черновик"].includes(lyrics?.provider)) {
        update.lyricsProvider = lyrics.provider;
        update.estimated = lyrics.estimated === true;
        if (update.estimated && ["manual", "voice"].includes(lyrics.adjusted)) update.adjusted = lyrics.adjusted;
    }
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

function attachWindow(win, exe) {
    const owner = Buffer.alloc(4);
    owner.writeUInt32LE(process.pid);
    const request = Buffer.concat([owner, win.getNativeWindowHandle()]);
    return new Promise((resolve) => {
        const child = spawn(exe, ["/wallpaper-window"], {
            stdio: ["pipe", "ignore", "ignore"],
            windowsHide: true,
            timeout: 5000,
        });
        child.on("error", () => resolve(false));
        child.stdin.on("error", () => resolve(false));
        child.on("close", (code) => resolve(code === 0));
        child.stdin.end(request);
    });
}

// A slow desktop compositor should only keep the newest pending frame in memory.
// When frames are skipped, send a full image so every changed region gets through.
function presentFrames(contents, exe, origin, onError) {
    const child = spawn(exe, ["/wallpaper"], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
    });
    let closed = false;
    let busy = false;
    let first = true;
    let pending = null;
    let details = "";
    let timeout;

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
            const header = Buffer.alloc(32);
            [width, height, rect.x, rect.y, rect.width, rect.height]
                .forEach((value, index) => header.writeUInt32LE(value, index * 4));
            header.writeInt32LE(origin.x, 24);
            header.writeInt32LE(origin.y, 28);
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
    // The renderer freezes its timeline. Keep the pipe available for the one
    // static repaint when a new cover changes the color under the taskbar.
    timeout = setTimeout(() => fail(new Error("No wallpaper frame")), 8000);
    contents.setFrameRate(12);
    contents.startPainting();
    return { close };
}

function getDisplays(screen, settings) {
    const primary = screen.getPrimaryDisplay().id;
    const displays = [...screen.getAllDisplays()].sort((a, b) => Number(b.id === primary) - Number(a.id === primary));
    return displays.map((display, index) => {
        const saved = settings.wallpaperScreens?.find((item) => item.id === display.id);
        const options = saved || screenOptions({ id: display.id, view: ["player", "clock"][index] });
        const { bounds, workArea } = display;
        const bottomInset = workArea && bounds.height > 0
            ? Math.max(0, bounds.y + bounds.height - workArea.y - workArea.height) / bounds.height : 0;
        return { display, options: { ...options, bottomInset }, number: index + 1 };
    });
}

function needsSpectrum(options) {
    return (options.background === "liquid" && options.animation !== "static") ||
        options.animation === "wave" || options.animation === "pulse" ||
        (options.animation === "drift" && options.view === "clock" && options.queue);
}

function monitorOrigin(screen, display) {
    return display.nativeOrigin || screen.dipToScreenPoint?.(display.bounds) || display.bounds;
}

function watchVisibility(exe, screen, views, onChange) {
    const child = spawn(exe, ["/wallpaper-visibility"], {
        stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
    });
    let pending = [];
    let closed = false;
    function check() {
        if (closed || pending.length) return;
        pending = [...views.values()];
        for (const { display } of pending) {
            const { x, y } = monitorOrigin(screen, display);
            const point = Buffer.alloc(8);
            point.writeInt32LE(x);
            point.writeInt32LE(y, 4);
            child.stdin.write(point);
        }
    }
    const timer = setInterval(check, 600);
    function close() {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        child.stdin.destroy();
        pending = [];
        for (const view of views.values()) onChange(view, false);
    }
    child.stdin.on("error", close);
    child.on("error", close);
    child.on("close", close);
    child.stdout.on("data", (bytes) => {
        for (const byte of bytes) {
            const view = pending.shift();
            if (view && views.get(view.display.id) === view) onChange(view, byte === 1);
        }
    });
    check();
    return close;
}

function createWallpaper({ app, BrowserWindow, screen }, storage, broadcast) {
    const exe = path.join(storage.dataDir, "AppYa.exe");
    const views = new Map();
    const labels = new Set();
    let settings = storage.getSettings();
    let track;
    let owner;
    let watching;
    let reactive;
    let stopTimer;
    let resumeSequence = 0;

    function getScreens() {
        return getDisplays(screen, settings).map(({ display, options, number }) => ({
            ...options, paused: views.get(display.id)?.paused === true, number, label: display.label || "",
            resumeRequest: views.get(display.id)?.resumeRequest || 0,
            width: Math.round(display.bounds.width * (display.scaleFactor || 1)),
            height: Math.round(display.bounds.height * (display.scaleFactor || 1)),
        }));
    }

    function clearLabels() {
        for (const win of labels) win.destroy();
        labels.clear();
    }

    async function identify() {
        clearLabels();
        await Promise.all(getDisplays(screen, settings).map(async ({ display, number }) => {
            const { x, y, width, height } = display.bounds;
            const size = Math.min(160, width, height);
            const win = new BrowserWindow({
                x: x + Math.round((width - size) / 2), y: y + Math.round((height - size) / 2),
                width: size, height: size, frame: false, show: false, skipTaskbar: true,
                focusable: false, alwaysOnTop: true, resizable: false, transparent: true,
                webPreferences: {
                    sandbox: true, contextIsolation: true, nodeIntegration: false,
                    partition: "appya-wallpaper", preload: path.join(__dirname, "wallpaper-view.js")
                },
            });
            labels.add(win);
            win.setIgnoreMouseEvents(true);
            const timer = setTimeout(() => win.destroy(), 2500);
            win.on("closed", () => {
                clearTimeout(timer);
                labels.delete(win);
            });
            try {
                await win.loadFile(path.join(__dirname, "wallpaper.html"), { query: { number: String(number) } });
                if (labels.has(win)) win.showInactive();
            } catch (error) {
                if (labels.has(win)) {
                    win.destroy();
                    throw error;
                }
            }
        }));
    }

    function updateSpectrum() {
        const active = [...views.values()].some(({ options, paused }) => !paused && needsSpectrum(options));
        if (owner && !owner.isDestroyed() && active !== reactive) {
            reactive = active;
            owner.send("appya:wallpaper:spectrum", active);
        }
    }

    function configure(view) {
        if (!view.ready || view.resumeRequest) return;
        const contents = view.win.webContents;
        const { options, paused } = view;
        contents.send("appya:wallpaper:options", { ...options, paused });
        if (!paused) {
            view.lastCover = track.cover;
            contents.send("appya:wallpaper:draw", track);
            if (view.offscreen) contents.invalidate();
        }
    }

    function setPaused(view, paused) {
        if (view.paused === paused) return;
        view.paused = paused;
        // Keep the last frame until the observer replies with the current
        // track and position. A reply for an earlier reveal cannot thaw it.
        view.resumeRequest = paused ? 0 : ++resumeSequence;
        configure(view);
        updateSpectrum();
        broadcast("appya:wallpaper:screens-changed", getScreens());
    }

    function updateVisibility() {
        if (settings.wallpaperAutoPause !== false && views.size) {
            if (!watching) watching = watchVisibility(exe, screen, views, setPaused);
        } else if (watching) {
            watching();
            watching = null;
        }
    }

    function closeWindow(view) {
        views.delete(view.display.id);
        view.presenter?.close();
        if (!view.win.isDestroyed()) view.win.destroy();
    }

    function stop() {
        clearTimeout(stopTimer);
        stopTimer = null;
        if (reactive === false && owner && !owner.isDestroyed()) owner.send("appya:wallpaper:spectrum", true);
        for (const view of views.values()) closeWindow(view);
        updateVisibility();
        track = owner = reactive = null;
    }

    function fail(error) {
        console.warn("[AppYa/wallpaper]", error.message);
        stop();
        settings = storage.updateSettings({ wallpaper: false });
        broadcast("appya:settings:changed-event", settings);
        broadcast("appya:wallpaper:error", "Не удалось показать обои на рабочем столе");
    }

    async function openWindow(display, options, offscreen = false, paused = false) {
        const win = new BrowserWindow({
            ...display.bounds,
            title: "AppYa Wallpaper",
            show: false,
            frame: false,
            // On Windows the default window frame clips offscreen content to the work area.
            thickFrame: false,
            fullscreen: offscreen,
            focusable: false,
            skipTaskbar: true,
            resizable: false,
            backgroundColor: "#101113",
            webPreferences: {
                preload: path.join(__dirname, "wallpaper-view.js"),
                partition: "appya-wallpaper",
                offscreen,
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                backgroundThrottling: false,
            },
        });
        const view = { display, win, options, offscreen, paused, ready: false };
        views.set(display.id, view);
        const isCurrent = () => views.get(display.id) === view;
        const onError = (error) => {
            if (!isCurrent()) return;
            closeWindow(view);
            if (!views.size) return fail(error);
            console.warn("[AppYa/wallpaper]", error.message);
            updateSpectrum();
            broadcast("appya:wallpaper:error", "Не удалось показать обои на одном из экранов");
        };
        const contents = win.webContents;
        contents.setWindowOpenHandler(() => ({ action: "deny" }));
        contents.on("will-navigate", (event) => event.preventDefault());
        contents.on("render-process-gone", () => onError(new Error("Wallpaper renderer stopped")));
        win.on("closed", () => onError(new Error("Wallpaper window closed")));
        try {
            await win.loadFile(path.join(__dirname, "wallpaper.html"), { query: { view: options.view } });
            if (!isCurrent()) return;
            if (!offscreen) {
                const attached = await attachWindow(win, exe);
                if (!isCurrent()) return;
                if (!attached) {
                    console.warn("[AppYa/wallpaper] Desktop attachment failed, using offscreen rendering");
                    closeWindow(view);
                    return openWindow(display, view.options, true, view.paused);
                }
            }
            // loadFile resolves before the first track arrives. A covered window
            // may stay in this state until a fresh snapshot is requested.
            function present(_event, channel) {
                if (channel !== "appya:wallpaper:ready" || !isCurrent()) return;
                contents.off("ipc-message", present);
                if (offscreen) {
                    view.presenter = presentFrames(contents, exe, monitorOrigin(screen, display), onError);
                    contents.invalidate();
                } else win.showInactive();
            }
            contents.on("ipc-message", present);
            view.ready = true;
            configure(view);
        } catch (error) {
            onError(error);
        }
    }

    function refreshDisplays() {
        if (!track) return;
        const displays = getDisplays(screen, settings).filter(({ options }) => options.view !== "off");
        for (const view of views.values()) {
            const next = displays.find(({ display }) => display.id === view.display.id);
            if (!next || next.options.view !== view.options.view ||
                JSON.stringify(next.display.bounds) !== JSON.stringify(view.display.bounds) ||
                next.display.scaleFactor !== view.display.scaleFactor) closeWindow(view);
        }
        for (const { display, options } of displays) {
            const view = views.get(display.id);
            if (!view) openWindow(display, options).catch(fail);
            else if (JSON.stringify(options) !== JSON.stringify(view.options)) {
                view.options = options;
                configure(view);
            }
        }
        updateVisibility();
        updateSpectrum();
    }

    function updateBackdrop(view, cover) {
        if (!view.ready || !view.paused || !cover || view.lastCover === cover) return;
        view.lastCover = cover;
        view.win.webContents.send("appya:wallpaper:backdrop", cover);
    }

    function update(sender, data) {
        if (settings.wallpaper !== true || (owner && owner !== sender)) return;
        if (data?.backdropOnly === true) {
            if (owner !== sender || !track) return;
            const cover = coverUrl(data.cover, 1000);
            for (const view of views.values()) updateBackdrop(view, cover);
            return;
        }
        const next = normalizeUpdate(data);
        if (!next) {
            // Metadata can disappear briefly on minimize/restore or a player remount.
            // Retain the last surface through that gap instead of recreating both windows.
            if (data === null && owner && !stopTimer) stopTimer = setTimeout(stop, 3000);
            return;
        }
        if (!next.title && next.id !== track?.id) return;
        if (next.levels && !track.playing) return;
        const playbackChanged = track?.playing !== next.playing;
        if (next.title && stopTimer) {
            clearTimeout(stopTimer);
            stopTimer = null;
        }
        if (!next.levels) track = next.title ? next : { ...track, ...next };
        if (!owner) {
            owner = sender;
            refreshDisplays();
            return;
        }
        for (const view of views.values()) {
            const { win, ready, paused, options } = view;
            if (view.resumeRequest) {
                if (next.title && data.resumeRequest >= view.resumeRequest) {
                    view.resumeRequest = 0;
                    configure(view);
                }
                continue;
            }
            if (!ready) continue;
            if (paused) {
                if (next.title) updateBackdrop(view, next.cover);
                continue;
            }
            if (next.title) view.lastCover = next.cover;
            if (next.levels && !needsSpectrum(options)) continue;
            if (options.view === "clock" && !next.title && !next.levels && !next.queue && !playbackChanged) continue;
            win.webContents.send("appya:wallpaper:draw", next);
        }
    }

    app.on("before-quit", () => {
        clearLabels();
        stop();
    });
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
            screen.on(event, () => {
                clearLabels();
                refreshDisplays();
                broadcast("appya:wallpaper:screens-changed", getScreens());
            });
        }
    });
    return {
        update, getScreens, identify,
        setSettings(updated) {
            settings = updated;
            if (settings.wallpaper === true) refreshDisplays();
            else stop();
        },
    };
}

module.exports = { createWallpaper, normalizeUpdate };
