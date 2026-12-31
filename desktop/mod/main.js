"use strict";

const fs = require("node:fs");
const path = require("node:path");
let electron;
try {
    electron = require("electron");
} catch (_) {
    electron = {};
}

const { StorageManager } = require("./storage.js");
const { YandexMusicApi } = require("./api.js");
const { DownloadManager } = require("./downloader.js");
const { DesktopOAuthFlow } = require("./oauth.js");
const { createWallpaper } = require("./wallpaper.js");
const { createLyricsRoute, localInterfaces } = require("./lyrics-route.js");
const { createLyricsLookup } = require("./lyrics.js");
const { lyricsSearchUrl, parseLyricsFile, importLyricsText, validQuery } = require("./lyrics-format.js");
const { updateTaskbar } = require("./taskbar.js");
const { isTrustedDesktopUrl, isTrustedSender } = require("./trusted-origin.js");
const { trackId } = require("../../js/sites/yandex/download-common.js");

console.log("[AppYa/main] Desktop mod initializing...");

let initialized = false;

function assertTrustedSender(event) {
    if (!isTrustedSender(event))
        throw Object.assign(new Error("ACCESS_DENIED: untrusted sender"), { code: "ACCESS_DENIED" });
}

function collectionRequest(payload) {
    const { type, id, owner, title } = payload || {};
    if (type !== "album" && type !== "playlist") throw new Error("Invalid collection type");
    const collectionId = trackId(id);
    if (!collectionId) throw new Error("Invalid collection ID");
    if (owner != null && (typeof owner !== "string" || !/^[\w.-]{1,128}$/.test(owner) || /^\.{1,2}$/.test(owner)))
        throw new Error("Invalid playlist owner");
    return {
        type, id: collectionId,
        ...(type === "playlist" && owner && { owner }),
        title: typeof title === "string" ? title.slice(0, 150) : type,
    };
}

async function authStatus(storage, sessionCookies) {
    const status = storage.getAuthStatus();
    if (status.authorized) return { ...status, source: "oauth" };
    const cookies = await sessionCookies();
    if (cookies.has("Session_id") || cookies.has("sessionid2"))
        return { authorized: true, source: "session", expiresAt: 0 };
    return status;
}

// Reuse successful steps when Chromium signals completion twice. A new document
// owns a fresh set, even if an old insertion is still in flight.
function attachDocument(contents, files) {
    let document = {};
    contents.on("did-start-navigation", (_event, details, inPlace, mainFrame) => {
        if ((details?.isMainFrame ?? mainFrame) && !(details?.isSameDocument ?? inPlace)) document = {};
    });
    contents.on("dom-ready", inject);
    contents.on("did-finish-load", inject);
    function inject() {
        const state = document;
        const valid = () => document === state && !contents.isDestroyed?.() && isTrustedDesktopUrl(contents.getURL());
        if (!valid()) return;
        if (state.pending) {
            state.retry = true;
            return state.pending;
        }
        async function apply(name, run) {
            if (state[name] || !valid()) return;
            try {
                const source = await fs.promises.readFile(files[name], "utf8");
                // A navigation may have finished while the disk was busy.
                if (!valid()) return;
                await run(source);
                state[name] = true;
            } catch (error) {
                console.warn("[AppYa/main]", name, error.message);
            }
        }
        const script = source => contents.executeJavaScript(source);
        const css = apply("styles", async source => {
            try { await contents.insertCSS(source); }
            catch (error) {
                if (!valid()) throw error;
                await contents.insertCSS(source, { cssOrigin: "user" });
            }
        });
        // Keep the first render styled even when the scripts are already cached.
        state.pending = css.then(() => apply("equalizer", script)).then(() => apply("renderer", script)).then(() => {
            state.pending = null;
            if (state.retry && valid()) {
                state.retry = false;
                return inject();
            }
        });
        return state.pending;
    }
    return inject;
}

function initAppYa() {
    if (initialized || !electron.app) return;
    initialized = true;

    const { app, ipcMain, session, dialog, BrowserWindow } = electron;
    const modDir = __dirname;
    const preloadPath = path.join(modDir, "preload.js");
    const cssPath = path.join(modDir, "styles.css");
    const rendererPath = path.join(modDir, "renderer.js");
    const equalizerPath = path.join(modDir, "equalizer.js");

    const storage = new StorageManager();
    async function sessionCookies() {
        const result = new Map();
        const jar = session?.defaultSession?.cookies;
        if (!jar) return result;
        for (const target of [
            { domain: "yandex.ru" }, { domain: "yandex.com" }, { domain: "yandex.by" },
            { domain: "yandex.kz" }, { url: "https://api.music.yandex.ru" }, { url: "https://music.yandex.ru" },
        ]) {
            try {
                for (const cookie of await jar.get(target))
                    if (cookie?.name && cookie.value) result.set(cookie.name, cookie.value);
            } catch (_) { }
        }
        return result;
    }
    const api = new YandexMusicApi(() => storage.getToken(), {
        cookieProvider: async () => [...await sessionCookies()].map(([key, value]) => key + "=" + value).join("; "),
    });
    const oauth = new DesktopOAuthFlow(storage);

    const broadcast = (channel, data) => {
        try {
            for (const win of BrowserWindow.getAllWindows()) {
                if (!win.isDestroyed() && win.webContents) {
                    const url = win.webContents.getURL() || "";
                    if (isTrustedDesktopUrl(url)) {
                        win.webContents.send(channel, data);
                    }
                }
            }
        } catch (_) { }
    };

    const wallpaper = createWallpaper(electron, storage, broadcast);
    const downloadManager = new DownloadManager(api, storage, {
        onAudioReady: globalThis.__APPYA_LITE__ ? undefined : id => broadcast("appya:lyrics:available", id),
        onProgress: (progress) => {
            broadcast("appya:download:progress-event", progress);
        },
    });

    // --- 1. Session Preload Configuration ---
    const registerPreloadForSession = (sess) => {
        if (!sess || typeof sess.setPreloads !== "function") return;
        try {
            const existing = sess.getPreloads();
            if (!existing.includes(preloadPath)) {
                sess.setPreloads([...existing, preloadPath]);
                console.log("[AppYa/main] Preload registered in session");
            }
        } catch (e) {
            console.warn(
                "[AppYa/main] Could not set preloads on session:",
                e.message,
            );
        }
    };

    const setupPreload = () => {
        registerPreloadForSession(session.defaultSession);
    };

    if (app.isReady()) {
        setupPreload();
    } else {
        app.whenReady().then(setupPreload);
    }

    // --- 2. IPC Channels with Sender Validation (P0 Security) ---
    ipcMain.handle("appya:auth:status", async (event) => {
        assertTrustedSender(event);
        return authStatus(storage, sessionCookies);
    });

    ipcMain.handle("appya:auth:start", async (event) => {
        assertTrustedSender(event);
        const senderWin = BrowserWindow.fromWebContents(event.sender);
        const res = await oauth.startOAuth(senderWin);
        broadcast("appya:auth:changed-event", await authStatus(storage, sessionCookies));
        return res;
    });

    ipcMain.handle("appya:auth:logout", async (event) => {
        assertTrustedSender(event);
        storage.clearToken();
        const status = await authStatus(storage, sessionCookies);
        broadcast("appya:auth:changed-event", status);
        return { success: true, status };
    });

    let stopAnalysis;
    const clientSettings = settings => globalThis.__APPYA_LITE__ ? {
        ...settings, lyricsLite: true, lyricsAnalysis: false, lyricsBeforePlay: false, lyricsDeepMode: "manual",
    } : settings;
    ipcMain.handle("appya:settings:get", async (event) => {
        assertTrustedSender(event);
        return clientSettings(storage.getSettings());
    });

    ipcMain.handle("appya:settings:update", async (event, partial) => {
        assertTrustedSender(event);
        const updated = clientSettings(storage.updateSettings(partial));
        if (!updated.externalLyrics || partial?.lyricsRoute !== undefined || partial?.lyricsProxyPort !== undefined) {
            lookupLyrics?.clear();
            lookupLyrics = null;
        }
        if (!updated.externalLyrics || !updated.lyricsAnalysis) stopAnalysis?.();
        wallpaper.setSettings(updated);
        if (partial?.downloadCount !== undefined) {
            downloadManager.queue.setConcurrency(updated.downloadCount);
        }
        broadcast("appya:settings:changed-event", updated);
        return updated;
    });

    if (!globalThis.__APPYA_LITE__) {
        const { createInstalledRecognizer } = require("./lyrics-recognizer.js");
        const { createDeepRecognizer } = require("./lyrics-deep.js");
        const { createLyricsLibrary, formatLrc } = require("./lyrics-library.js");
        const recognizer = createInstalledRecognizer({
            onProgress: (name, percent) => broadcast("appya:lyrics:model", { name, percent }),
        });
        app.once("before-quit", recognizer.close);
        const library = createLyricsLibrary(storage.dataDir);
        ipcMain.handle("appya:lyrics:saved-ids", (event, ids) => {
            assertTrustedSender(event);
            const settings = storage.getSettings();
            return settings.externalLyrics && settings.lyricsAnalysis ? library.existing(ids) : [];
        });
        ipcMain.handle("appya:lyrics:library", (event, metadata) => {
            assertTrustedSender(event);
            const settings = storage.getSettings();
            return settings.externalLyrics && settings.lyricsAnalysis ? library.read(metadata) : null;
        });
        ipcMain.handle("appya:lyrics:save", (event, metadata, result) => {
            assertTrustedSender(event);
            const settings = storage.getSettings();
            return settings.externalLyrics && settings.lyricsAnalysis && library.save(metadata, result, true);
        });
        let exporting = false;
        ipcMain.handle("appya:lyrics:export", async (event, metadata, result) => {
            assertTrustedSender(event);
            if (exporting || !storage.getSettings().externalLyrics) return false;
            exporting = true;
            try {
                const data = formatLrc(metadata, result);
                const base = [metadata.artist, metadata.title].filter(Boolean).join(" - ")
                    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 150);
                const choice = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
                    title: "Экспорт текста с метками", defaultPath: path.join(app.getPath("music"), base + ".lrc"),
                    filters: [{ name: "Синхронизированный текст", extensions: ["lrc"] }],
                });
                if (choice.canceled) return null;
                if (path.extname(choice.filePath).toLowerCase() !== ".lrc") return false;
                await fs.promises.writeFile(choice.filePath, data, "utf8");
                return true;
            } catch { return false; }
            finally { exporting = false; }
        });
        const deep = createDeepRecognizer({ modDir });
        app.once("before-quit", deep.close);
        let deepOwner;
        ipcMain.handle("appya:lyrics:deep", async (event, request) => {
            assertTrustedSender(event);
            const settings = storage.getSettings();
            if (!settings.externalLyrics || !settings.lyricsAnalysis || !trackId(request?.id)) return null;
            if (request.background && settings.lyricsDeepMode === "manual") return null;
            const saved = library.read(request);
            if (saved && (request.background || saved.edited)) return saved;
            if (deepOwner) return { error: "Другой анализ ещё выполняется" };
            const sender = deepOwner = event.sender;
            sender.once("destroyed", deep.close);
            try {
                const result = await deep.recognize(request, progress => {
                    if (!sender.isDestroyed()) sender.send("appya:lyrics:deep-progress", request.id, progress);
                });
                if (result?.lines?.length) {
                    if (!library.save(request, result)) {
                        const previous = library.read(request);
                        if (previous?.edited) return previous;
                        result.unsaved = true;
                    }
                }
                return result;
            } finally {
                sender.removeListener("destroyed", deep.close);
                deepOwner = null;
            }
        });
        ipcMain.handle("appya:lyrics:deep-stop", event => {
            assertTrustedSender(event);
            if (event.sender === deepOwner) deep.close();
        });
        ipcMain.handle("appya:lyrics:audio", async (event, id, metadata) => {
            assertTrustedSender(event);
            const settings = storage.getSettings();
            const key = trackId(id);
            if (!settings.externalLyrics || !settings.lyricsAnalysis || !key) return null;
            return downloadManager.readLyricsAudio(key, metadata);
        });
        ipcMain.handle("appya:lyrics:prefetch", async (event, metadata) => {
            assertTrustedSender(event);
            const settings = storage.getSettings();
            const key = trackId(metadata?.id);
            if (!settings.externalLyrics || !settings.lyricsAnalysis || !key) return false;
            const title = typeof metadata?.title === "string" ? metadata.title.slice(0, 240) : "";
            const artist = typeof metadata?.artist === "string" ? metadata.artist.slice(0, 240) : "";
            return downloadManager.prefetchLyricsAudio(key, { title, artist, duration: Number(metadata?.duration) });
        });
        ipcMain.handle("appya:lyrics:choose", event => chooseLyricsInput(event));
        ipcMain.handle("appya:lyrics:recognize", (event, frame, warm) => {
            assertTrustedSender(event);
            const settings = storage.getSettings();
            return settings.externalLyrics && settings.lyricsAnalysis
                ? recognizer.run(frame, warm) : null;
        });
        stopAnalysis = () => { recognizer.close(); deep.close(); };
    }
    let picking = false;
    async function chooseLyricsInput(event, metadata) {
        assertTrustedSender(event);
        const text = metadata !== undefined;
        if (text && (!metadata || !validQuery(metadata))) return null;
        const enabled = () => {
            const settings = storage.getSettings();
            return settings.externalLyrics && (text || settings.lyricsAnalysis);
        };
        if (!enabled() || picking) return null;
        picking = true;
        try {
            const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender) || undefined, {
                title: text ? "Выберите текст для текущего трека" : "Выберите запись для фонового анализа",
                properties: ["openFile"],
                filters: [text ? { name: "Текст песни", extensions: ["lrc", "txt"] } :
                    { name: "Аудиофайлы", extensions: ["mp3", "flac", "m4a", "aac", "wav", "ogg", "opus"] }],
            });
            if (!enabled() || result.canceled || !result.filePaths.length) return null;
            assertTrustedSender(event);
            const filename = result.filePaths[0];
            const stat = await fs.promises.lstat(filename);
            if (!stat.isFile()) return false;
            if (text) {
                const ext = path.extname(filename).toLowerCase();
                if (![".lrc", ".txt"].includes(ext) || !stat.size || stat.size > 256 * 1024) return false;
                const bytes = await fs.promises.readFile(filename);
                return parseLyricsFile(bytes, ext, metadata) || false;
            }
            return await downloadManager.readAudioFile({ path: filename, ...stat }) || false;
        } finally { picking = false; }
    }
    ipcMain.handle("appya:lyrics:import", (event, metadata, text) => {
        if (text === undefined) return chooseLyricsInput(event, metadata ?? null);
        assertTrustedSender(event);
        return storage.getSettings().externalLyrics && importLyricsText(text, metadata) || false;
    });
    ipcMain.handle("appya:lyrics:interfaces", event => {
        assertTrustedSender(event);
        return localInterfaces();
    });
    let lookupLyrics;
    const makeLookup = settings => createLyricsLookup(globalThis.fetch, {
        fallback: createLyricsRoute(session, settings), route: settings.lyricsRoute,
        reportInstrumental: true,
        cookies: async origin => {
            const jar = session?.defaultSession?.cookies;
            if (!jar) return "";
            try {
                const list = await jar.get({ url: origin });
                return list.filter(item => item?.name && item.value)
                    .map(item => item.name + "=" + item.value).join("; ");
            } catch { return ""; }
        },
    });
    ipcMain.handle("appya:lyrics:diagnostics", (event, metadata) => {
        assertTrustedSender(event);
        return storage.getSettings().externalLyrics ? lookupLyrics?.details(metadata) || [] : [];
    });
    ipcMain.handle("appya:lyrics:lookup", async (event, metadata, playing) => {
        assertTrustedSender(event);
        const settings = storage.getSettings();
        if (!settings.externalLyrics) return null;
        lookupLyrics ??= makeLookup(settings);
        return lookupLyrics(metadata, playing);
    });
    ipcMain.handle("appya:lyrics:source", async (event, metadata, source) => {
        assertTrustedSender(event);
        const url = lyricsSearchUrl(metadata, source);
        if (!storage.getSettings().externalLyrics || !url) return false;
        await electron.shell.openExternal(url);
        return true;
    });
    ipcMain.handle("appya:wallpaper:screens", (event) => {
        assertTrustedSender(event);
        return wallpaper.getScreens();
    });
    ipcMain.handle("appya:wallpaper:identify", (event) => {
        assertTrustedSender(event);
        return wallpaper.identify();
    });
    ipcMain.on("appya:wallpaper:state", (event, data) => {
        if (isTrustedSender(event)) wallpaper.update(event.sender, data);
    });

    if (process.platform === "win32") {
        const navigationHandlers = new WeakMap();
        ipcMain.on("appya:settings:navigation", (event, active) => {
            if (!isTrustedSender(event)) return;
            const contents = event.sender;
            navigationHandlers.get(contents)?.();
            if (active !== true) return;
            const win = BrowserWindow.fromWebContents(contents);
            if (!win || win.webContents !== contents) return;
            function command(e, name) {
                if (name !== "browser-backward" && name !== "browser-forward") return;
                if (contents.isDestroyed() || !isTrustedDesktopUrl(contents.getURL())) return;
                e.preventDefault();
                contents.send("appya:settings:step", name === "browser-backward" ? -1 : 1);
            }
            function clear() {
                win.removeListener("app-command", command);
                contents.removeListener("destroyed", clear);
                contents.removeListener("did-navigate", clear);
                navigationHandlers.delete(contents);
            }
            navigationHandlers.set(contents, clear);
            win.prependListener("app-command", command);
            contents.once("destroyed", clear);
            contents.once("did-navigate", clear);
        });
        ipcMain.on("appya:taskbar:state", (event, state) => {
            if (isTrustedSender(event)) updateTaskbar(electron, event.sender, state);
        });
    }

    ipcMain.handle("appya:download:track", async (event, value) => {
        assertTrustedSender(event);
        const id = trackId(value);
        if (!id) throw new Error("Invalid track ID: digits required");
        return downloadManager.downloadSingleTrack(id);
    });

    ipcMain.handle("appya:download:collection", async (event, payload) => {
        assertTrustedSender(event);
        return downloadManager.downloadCollection(collectionRequest(payload));
    });

    ipcMain.handle("appya:download:state", async (event) => {
        assertTrustedSender(event);
        return downloadManager.queue.getState();
    });

    ipcMain.handle("appya:download:cancel", async (event, jobId) => {
        assertTrustedSender(event);
        if (typeof jobId !== "string" || !jobId) return { success: false, error: "Invalid jobId" };
        return { success: downloadManager.queue.cancelJob(jobId) };
    });

    ipcMain.handle("appya:download:retry", (event, jobId) => {
        assertTrustedSender(event);
        return downloadManager.retryFailed(jobId);
    });

    ipcMain.handle("appya:download:folder", async (event, jobId) => {
        assertTrustedSender(event);
        const folder = downloadManager.queue.jobs.get(jobId)?.targetDir;
        if (!folder || !(await fs.promises.stat(folder)).isDirectory()) return false;
        return (await electron.shell.openPath(folder)) === "";
    });

    ipcMain.handle("appya:folder:choose", async (event) => {
        assertTrustedSender(event);
        const win = BrowserWindow.fromWebContents(event.sender);
        const result = await dialog.showOpenDialog(win || undefined, {
            title: "Выберите папку для сохранения музыки",
            properties: ["openDirectory", "createDirectory"],
            defaultPath: downloadManager.getDownloadFolder(),
        });
        if (!result.canceled && result.filePaths.length > 0) {
            const chosen = result.filePaths[0];
            storage.updateSettings({ downloadFolder: chosen });
            broadcast("appya:settings:changed-event", clientSettings(storage.getSettings()));
            return { success: true, folder: chosen };
        }
        return { success: false, canceled: true };
    });

    // --- 3. Renderer & CSS Injection Lifecycle ---
    const attached = new WeakMap();
    function attach(contents) {
        if (!attached.has(contents)) {
            registerPreloadForSession(contents.session);
            attached.set(contents, attachDocument(contents, {
                styles: cssPath, renderer: rendererPath, equalizer: equalizerPath,
            }));
        }
        return attached.get(contents);
    }
    app.on("web-contents-created", (_event, contents) => { attach(contents); });
    if (app.isReady()) {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed() && win.webContents) attach(win.webContents)();
        }
    }

    console.log("[AppYa/main] Desktop mod ready.");
}

try {
    initAppYa();
} catch (e) {
    console.error("[AppYa/main] Initialization error:", e);
}

module.exports = {
    initAppYa, authStatus, attachDocument,
    assertTrustedSender,
    collectionRequest,
};
