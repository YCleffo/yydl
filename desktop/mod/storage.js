"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { validRoute } = require("./lyrics-route");
const { readDownloadCount } = require("../../js/core/download-queue.js");
const { QUALITY_PROFILES } = require("../../js/sites/yandex/download-common.js");
let electron;
try {
    electron = require("electron");
} catch (_) {
    electron = {};
}

const DEFAULT_SETTINGS = Object.freeze({
    audioQuality: "lossless",
    coverQuality: "400",
    downloadFolder: "",
    downloadCount: 4,
    numberingTracks: true,
    externalLyrics: true,
    lyricsRoute: "",
    lyricsProxyPort: 1080,
    lyricsAnalysis: true,
    lyricsMode: "accurate",
    lyricsDeepMode: "manual",
    lyricsBeforePlay: true,
    wallpaper: false,
    wallpaperAutoPause: true,
    wallpaperScreens: Object.freeze([]),
});

const ALLOWED_SETTING_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));
const VALID_QUALITIES = new Set(Object.keys(QUALITY_PROFILES));
const VALID_COVERS = new Set(["100", "200", "400", "600", "800", "1000"]);

function screenOptions(item) {
    const view = ["player", "clock", "off"].includes(item.view) ? item.view : "off";
    const clock = view === "clock";
    return {
        id: item.id,
        view,
        animation: ["wave", "pulse", "drift", "static"].includes(item.animation)
            ? item.animation : clock ? "drift" : "wave",
        background: ["liquid", "aurora", "prism", "bokeh", "classic"].includes(item.background) ? item.background : "liquid",
        fps: [15, 30, 60].includes(item.fps) ? item.fps : clock ? 30 : 60,
        portrait: item.portrait !== false,
        source: item.source !== false,
        queue: item.queue !== false,
        time: item.time !== false,
        clockPosition: ["center", "below", "bottom-right", "bottom-left", "top-left", "top-right"].includes(item.clockPosition)
            ? item.clockPosition : "center",
        clockWeight: [200, 300, 400, 500, 600, 700].includes(item.clockWeight) ? item.clockWeight : 400,
        date: item.date !== false,
        seconds: item.seconds === true,
        lyrics: item.lyrics !== false,
        interactiveLyrics: item.interactiveLyrics !== false,
        countdown: item.countdown !== false,
        progress: item.progress !== false,
        listeners: item.listeners !== false,
        likes: item.likes !== false,
        blur: Number.isInteger(item.blur) && item.blur >= 0 && item.blur <= 15 ? item.blur : 7,
        shade: Number.isInteger(item.shade) && item.shade >= 0 && item.shade <= 100 ? item.shade : 69,
    };
}

function readWallpaperScreens(value) {
    if (!Array.isArray(value)) return [];
    const screens = new Map();
    for (const item of value.slice(0, 64)) {
        if (!Number.isSafeInteger(item?.id)) continue;
        screens.set(item.id, screenOptions(item));
    }
    return [...screens.values()];
}

class StorageManager {
    constructor(appDataDir, options = {}) {
        this.dataDir =
            appDataDir ||
            path.join(
                process.env.LOCALAPPDATA || process.env.USERPROFILE || ".",
                "AppYa",
            );
        if (!fs.existsSync(this.dataDir)) {
            fs.mkdirSync(this.dataDir, { recursive: true });
        }
        this.settingsPath = path.join(this.dataDir, "settings.json");
        this.audioIndexPath = path.join(this.dataDir, "lyrics-files.json");
        this.tokenPath = path.join(this.dataDir, "token.enc");
        this._electron =
            options.electron !== undefined ? options.electron : electron;
        this._memoryToken = null;
    }

    getSettings() {
        try {
            if (fs.existsSync(this.settingsPath)) {
                const content = fs.readFileSync(this.settingsPath, "utf8");
                const parsed = JSON.parse(content);
                if (parsed && typeof parsed === "object") {
                    const sanitized = { ...DEFAULT_SETTINGS };
                    for (const [key, val] of Object.entries(parsed)) {
                        if (ALLOWED_SETTING_KEYS.has(key)) {
                            sanitized[key] = val;
                        }
                    }
                    sanitized.downloadCount = readDownloadCount(parsed, 16);
                    sanitized.coverQuality = VALID_COVERS.has(String(sanitized.coverQuality))
                        ? String(sanitized.coverQuality) : DEFAULT_SETTINGS.coverQuality;
                    if (!VALID_QUALITIES.has(sanitized.audioQuality)) sanitized.audioQuality = DEFAULT_SETTINGS.audioQuality;
                    if (typeof sanitized.numberingTracks !== "boolean") sanitized.numberingTracks = DEFAULT_SETTINGS.numberingTracks;
                    sanitized.externalLyrics = sanitized.externalLyrics !== false;
                    if (!validRoute(sanitized.lyricsRoute)) sanitized.lyricsRoute = "";
                    if (!Number.isInteger(sanitized.lyricsProxyPort) || sanitized.lyricsProxyPort < 1 ||
                        sanitized.lyricsProxyPort > 65535) sanitized.lyricsProxyPort = DEFAULT_SETTINGS.lyricsProxyPort;
                    sanitized.lyricsAnalysis = sanitized.lyricsAnalysis !== false;
                    if (!["fast", "accurate"].includes(sanitized.lyricsMode)) sanitized.lyricsMode = DEFAULT_SETTINGS.lyricsMode;
                    if (!["manual", "auto", "max"].includes(sanitized.lyricsDeepMode)) sanitized.lyricsDeepMode = "manual";
                    sanitized.lyricsBeforePlay = sanitized.lyricsBeforePlay !== false;
                    sanitized.wallpaper = sanitized.wallpaper === true;
                    sanitized.wallpaperAutoPause = sanitized.wallpaperAutoPause !== false;
                    sanitized.wallpaperScreens = readWallpaperScreens(sanitized.wallpaperScreens);
                    return sanitized;
                }
            }
        } catch (e) {
            console.warn(
                "[AppYa/storage] Error reading settings, using defaults:",
                e.message,
            );
        }
        return { ...DEFAULT_SETTINGS };
    }

    updateSettings(partial) {
        if (!partial || typeof partial !== "object") return this.getSettings();

        const current = this.getSettings();
        for (const [key, val] of Object.entries(partial)) {
            if (!ALLOWED_SETTING_KEYS.has(key)) {
                continue; // Reject unknown keys
            }

            if (key === "downloadCount") {
                const num = Number(val);
                if (Number.isSafeInteger(num) && num >= 1 && num <= 16) {
                    current[key] = num;
                }
            } else if (key === "wallpaperScreens") {
                current[key] = readWallpaperScreens(val);
            } else if (key === "lyricsRoute") {
                if (validRoute(val)) current[key] = val;
            } else if (key === "lyricsProxyPort") {
                if (Number.isInteger(val) && val >= 1 && val <= 65535) current[key] = val;
            } else if (key === "lyricsDeepMode") {
                if (["manual", "auto", "max"].includes(val)) current[key] = val;
            } else if (key === "lyricsMode") {
                if (val === "fast" || val === "accurate") current[key] = val;
            } else if (["wallpaper", "wallpaperAutoPause", "externalLyrics", "lyricsAnalysis", "lyricsBeforePlay"].includes(key)) {
                current[key] = val === true;
            } else if (key === "numberingTracks") {
                current[key] = Boolean(val);
            } else if (key === "audioQuality") {
                if (VALID_QUALITIES.has(String(val))) {
                    current[key] = String(val);
                }
            } else if (key === "coverQuality") {
                if (VALID_COVERS.has(String(val))) {
                    current[key] = String(val);
                }
            } else if (key === "downloadFolder") {
                if (typeof val === "string") {
                    const trimmed = val.trim();
                    if (trimmed === "") {
                        current[key] = "";
                    } else {
                        // Validate absolute path
                        const resolved = path.resolve(trimmed);
                        if (path.isAbsolute(resolved)) {
                            current[key] = resolved;
                        }
                    }
                }
            }
        }

        this._atomicSaveJson(this.settingsPath, current);
        return current;
    }

    _atomicSaveJson(filePath, data) {
        const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
        const json = JSON.stringify(data, null, 2);
        fs.writeFileSync(tmpPath, json, "utf8");
        fs.renameSync(tmpPath, filePath);
    }

    // Keep local paths in the main process, separate from renderer settings.
    readAudioIndex() {
        try {
            if (fs.statSync(this.audioIndexPath).size > 1024 * 1024) return [];
            const index = JSON.parse(fs.readFileSync(this.audioIndexPath, "utf8"));
            return Array.isArray(index) ? index.slice(-256) : [];
        } catch { return []; }
    }

    saveAudioIndex(entries) {
        this._atomicSaveJson(this.audioIndexPath, [...entries].slice(-256));
    }

    saveToken(tokenPayload) {
        if (!tokenPayload || !tokenPayload.access_token) {
            throw new Error("Missing access_token in token payload");
        }

        // Ensure token payload has obtained_at timestamp
        if (!tokenPayload.obtained_at) {
            tokenPayload.obtained_at = Date.now();
        }

        const tokenJson = JSON.stringify(tokenPayload);

        if (
            this._electron?.safeStorage &&
            this._electron.safeStorage.isEncryptionAvailable()
        ) {
            const encrypted =
                this._electron.safeStorage.encryptString(tokenJson);
            const tmpPath = `${this.tokenPath}.${Date.now()}.tmp`;
            fs.writeFileSync(tmpPath, encrypted);
            fs.renameSync(tmpPath, this.tokenPath);
            this._memoryToken = tokenPayload;
        } else {
            // STRICT SECURITY: Do NOT write plaintext token to disk!
            // Keep session-only in memory so current process can work, but no plaintext file on disk.
            this._memoryToken = tokenPayload;
            if (fs.existsSync(this.tokenPath)) {
                try {
                    fs.unlinkSync(this.tokenPath);
                } catch (_) { }
            }
        }
    }

    getToken() {
        // First check in-memory token
        if (this._memoryToken) {
            if (this._isTokenExpired(this._memoryToken)) {
                this._memoryToken = null;
                return null;
            }
            return this._memoryToken;
        }

        try {
            if (!fs.existsSync(this.tokenPath)) return null;
            const data = fs.readFileSync(this.tokenPath);
            if (data.length === 0) return null;

            if (
                this._electron?.safeStorage &&
                this._electron.safeStorage.isEncryptionAvailable()
            ) {
                try {
                    const jsonStr =
                        this._electron.safeStorage.decryptString(data);
                    const parsed = JSON.parse(jsonStr);
                    if (parsed && parsed.access_token) {
                        if (this._isTokenExpired(parsed)) {
                            this.clearToken();
                            return null;
                        }
                        this._memoryToken = parsed;
                        return parsed;
                    }
                } catch (e) {
                    console.warn(
                        "[AppYa/storage] Error decrypting token:",
                        e.message,
                    );
                    return null;
                }
            }
        } catch (e) {
            console.warn("[AppYa/storage] Error reading token:", e.message);
        }
        return null;
    }

    _isTokenExpired(token) {
        if (!token) return true;
        const obtained = token.obtained_at || Date.now();
        const expiresIn =
            typeof token.expires_in === "number" ? token.expires_in : 31536000;
        const expiresAt = obtained + expiresIn * 1000;
        return expiresAt <= Date.now();
    }

    clearToken() {
        this._memoryToken = null;
        try {
            if (fs.existsSync(this.tokenPath)) {
                fs.unlinkSync(this.tokenPath);
            }
        } catch (e) {
            console.warn("[AppYa/storage] Error deleting token:", e.message);
        }
    }

    getAuthStatus() {
        let token = this._memoryToken;
        if (!token && fs.existsSync(this.tokenPath)) {
            if (
                this._electron?.safeStorage &&
                this._electron.safeStorage.isEncryptionAvailable()
            ) {
                try {
                    const data = fs.readFileSync(this.tokenPath);
                    if (data.length > 0) {
                        const jsonStr =
                            this._electron.safeStorage.decryptString(data);
                        token = JSON.parse(jsonStr);
                    }
                } catch (_) { }
            }
        }

        if (!token) {
            return { authorized: false, expiresAt: 0 };
        }

        if (this._isTokenExpired(token)) {
            this.clearToken();
            return { authorized: false, expiresAt: 0, expired: true };
        }

        const obtained = token.obtained_at || Date.now();
        const expiresIn =
            typeof token.expires_in === "number" ? token.expires_in : 31536000;
        const expiresAt = obtained + expiresIn * 1000;

        return {
            authorized: true,
            expiresAt: expiresAt,
        };
    }
}

module.exports = {
    screenOptions,
    StorageManager,
    DEFAULT_SETTINGS,
    ALLOWED_SETTING_KEYS,
};
