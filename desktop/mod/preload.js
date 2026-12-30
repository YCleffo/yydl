let electron = {};
try {
    electron = require("electron");
} catch (_) { }
const { contextBridge, ipcRenderer } = electron;

const { isTrustedDesktopUrl } = require("./trusted-origin.js");
const { createAudioAnalyzer } = require("./lyrics-audio.js");
const { validLanguage, modelName, languageDetector } = require("./lyrics-models.js");

function isTrustedOrigin() {
    try {
        return window === window.top && isTrustedDesktopUrl(window.location.href);
    } catch {
        return false;
    }
}

if (isTrustedOrigin()) {
    const recognizeLyrics = (frame, warm) => ipcRenderer.invoke("appya:lyrics:recognize", frame, warm);
    const analyze = createAudioAnalyzer((id, metadata) => ipcRenderer.invoke("appya:lyrics:audio", id, metadata), recognizeLyrics);
    const packages = new Map();
    ipcRenderer.on("appya:lyrics:model", (_event, { name, percent }) => {
        if (percent == null) packages.delete(name);
        else packages.set(name, percent);
    });
    ipcRenderer.on("appya:settings:changed-event", (_event, settings) => {
        if (!settings.externalLyrics || !settings.lyricsAnalysis) {
            analyze.clear();
            packages.clear();
        }
    });
    ipcRenderer.on("appya:lyrics:available", (_event, id) => analyze.clear(id));
    const bridge = {
        getAuthStatus: () => ipcRenderer.invoke("appya:auth:status"),
        startOAuth: () => ipcRenderer.invoke("appya:auth:start"),
        logout: () => ipcRenderer.invoke("appya:auth:logout"),

        getSettings: () => ipcRenderer.invoke("appya:settings:get"),
        updateSettings: (partial) =>
            ipcRenderer.invoke("appya:settings:update", partial),

        onSettingsNavigation: (callback) => {
            if (typeof callback !== "function") return () => {};
            const listener = (_event, direction) => callback(direction);
            ipcRenderer.on("appya:settings:step", listener);
            ipcRenderer.send("appya:settings:navigation", true);
            return () => {
                ipcRenderer.removeListener("appya:settings:step", listener);
                ipcRenderer.send("appya:settings:navigation", false);
            };
        },
        recognizeLyrics,
        lyricsModelProgress(language, partner, detect) {
            if (!packages.size || !validLanguage(language)) return null;
            const other = validLanguage(partner) ? modelName(partner, language) : null;
            const progress = packages.get(modelName(language, partner)) ?? packages.get(other) ?? packages.get("silero_vad.onnx.gz");
            return progress ?? (detect ? packages.get(languageDetector) : null);
        },
        warmLyrics: language => recognizeLyrics(null, language),
        analyzeLyricsAudio: (request, report) => analyze(request, report),
        prefetchLyricsAudio: metadata => ipcRenderer.invoke("appya:lyrics:prefetch", metadata),
        chooseLyricsAudio: (id, duration) => analyze.choose(id, duration, () => ipcRenderer.invoke("appya:lyrics:choose")),
        onLyricsAudioReady: callback => {
            if (typeof callback !== "function") return () => {};
            const listener = (_event, id) => callback(id);
            ipcRenderer.on("appya:lyrics:available", listener);
            return () => ipcRenderer.removeListener("appya:lyrics:available", listener);
        },
        lookupLyrics: (metadata, playing) => ipcRenderer.invoke("appya:lyrics:lookup", metadata, playing),
        openLyricsSource: (metadata, source) => ipcRenderer.invoke("appya:lyrics:source", metadata, source),
        importLyrics: (metadata, text) => ipcRenderer.invoke("appya:lyrics:import", metadata, text),
        getWallpaperScreens: () => ipcRenderer.invoke("appya:wallpaper:screens"),
        identifyWallpaperScreens: () => ipcRenderer.invoke("appya:wallpaper:identify"),
        onWallpaperScreensChanged: (callback) => {
            if (typeof callback !== "function") return () => { };
            const listener = (_event, screens) => callback(screens);
            ipcRenderer.on("appya:wallpaper:screens-changed", listener);
            return () => ipcRenderer.removeListener("appya:wallpaper:screens-changed", listener);
        },
        onWallpaperSpectrum: (callback) => {
            if (typeof callback !== "function") return;
            ipcRenderer.on("appya:wallpaper:spectrum", (_event, active) => callback(active));
        },
        sendWallpaper: (state) => ipcRenderer.send("appya:wallpaper:state", state),
        onWallpaperSeek: (callback) => {
            ipcRenderer.on("appya:wallpaper:seek", (_event, data) => callback(data));
        },
        sendTaskbar: (state) => ipcRenderer.send("appya:taskbar:state", state),
        onTaskbarCommand: (callback) => {
            if (typeof callback !== "function") return;
            ipcRenderer.on("appya:taskbar:command", (_event, command) => callback(command));
        },
        onWallpaperError: (callback) => {
            if (typeof callback !== "function") return;
            ipcRenderer.on("appya:wallpaper:error", (_event, message) => callback(message));
        },

        downloadTrack: (trackId) =>
            ipcRenderer.invoke("appya:download:track", trackId),
        downloadCollection: (payload) =>
            ipcRenderer.invoke("appya:download:collection", payload),

        getDownloadState: () => ipcRenderer.invoke("appya:download:state"),
        retryDownload: (jobId) => ipcRenderer.invoke("appya:download:retry", jobId),
        openDownloadFolder: (jobId) => ipcRenderer.invoke("appya:download:folder", jobId),
        cancelDownload: (jobId) =>
            ipcRenderer.invoke("appya:download:cancel", jobId),

        chooseDownloadFolder: () => ipcRenderer.invoke("appya:folder:choose"),

        onDownloadProgress: (callback) => {
            if (typeof callback !== "function") return () => { };
            const listener = (_event, data) => callback(data);
            ipcRenderer.on("appya:download:progress-event", listener);
            return () =>
                ipcRenderer.removeListener(
                    "appya:download:progress-event",
                    listener,
                );
        },

        onAuthChanged: (callback) => {
            if (typeof callback !== "function") return () => { };
            const listener = (_event, data) => callback(data);
            ipcRenderer.on("appya:auth:changed-event", listener);
            return () =>
                ipcRenderer.removeListener(
                    "appya:auth:changed-event",
                    listener,
                );
        },

        onSettingsChanged: (callback) => {
            if (typeof callback !== "function") return () => { };
            const listener = (_event, data) => callback(data);
            ipcRenderer.on("appya:settings:changed-event", listener);
            return () =>
                ipcRenderer.removeListener(
                    "appya:settings:changed-event",
                    listener,
                );
        },
    };

    try {
        contextBridge.exposeInMainWorld("appYaDesktop", bridge);
    } catch {
        window.appYaDesktop = bridge;
    }
} else {
    // Untrusted page (e.g. OAuth popup or external page): do not expose API!
    console.log(
        "[AppYa/preload] Untrusted origin, window.appYaDesktop withheld.",
    );
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = { isTrustedOrigin };
}
