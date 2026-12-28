"use strict";

const crypto = require("node:crypto");
const rules = require("../../js/sites/yandex/download-common.js");

const requests = require("../../js/sites/yandex/track-request.js");
const { API_BASE, SECRET_KEY } = requests;
const { QUALITY_PROFILES, getQualityProfile } = rules;

class YandexMusicApi {
    constructor(tokenProvider, options = {}) {
        this.tokenProvider = tokenProvider;
        this.cookieProvider = options.cookieProvider || null;
        this.timeoutMs = options.timeoutMs || 15000;
        this.maxRetries =
            options.maxRetries !== undefined ? options.maxRetries : 2;
    }

    async _getAuthHeaders() {
        const headers = { ...requests.clientHeaders };
        let hasAuth = false;

        let token = null;
        if (typeof this.tokenProvider === "function") {
            try {
                token = await this.tokenProvider();
            } catch (_) { }
        } else {
            token = this.tokenProvider;
        }

        const tokenStr =
            typeof token === "object" ? token?.access_token : token;
        if (tokenStr && typeof tokenStr === "string" && tokenStr.trim()) {
            headers["Authorization"] = `OAuth ${tokenStr.trim()}`;
            hasAuth = true;
        }

        if (typeof this.cookieProvider === "function") {
            try {
                const cookies = await this.cookieProvider();
                if (cookies && typeof cookies === "string" && cookies.trim()) {
                    headers["Cookie"] = cookies.trim();
                    if (/Session_id|sessionid2/i.test(cookies)) {
                        hasAuth = true;
                    }
                }
            } catch (_) { }
        }

        if (!hasAuth) {
            const err = new Error(rules.errorMessages.SITE_LOGIN_REQUIRED);
            err.code = "SITE_LOGIN_REQUIRED";
            throw err;
        }

        return headers;
    }

    _generateSign(secretKey, data) {
        return crypto
            .createHmac("sha256", secretKey)
            .update(data)
            .digest("base64")
            .replace(/=+$/, "");
    }

    async _fetchWithRetry(url, { signal: parent, ...options } = {}) {
        for (let attempt = 0; ; attempt++) {
            const controller = new AbortController();
            const abort = () => controller.abort(parent?.reason);
            parent?.addEventListener("abort", abort, { once: true });
            if (parent?.aborted) abort();
            const timer = setTimeout(() => controller.abort(), this.timeoutMs);
            try {
                controller.signal.throwIfAborted();
                const res = await fetch(url, { ...options, signal: controller.signal });
                if (res.status === 401 || res.status === 403) {
                    throw Object.assign(new Error("Token expired or unauthorized"), { code: "AUTH_EXPIRED" });
                }
                if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries)
                    await res.body?.cancel?.();
                else return { ok: res.ok, status: res.status, data: res.ok ? await res.json() : null };
            } catch (err) {
                if (parent?.aborted || err.code === "AUTH_EXPIRED") throw err;
                if (attempt >= this.maxRetries) {
                    if (controller.signal.aborted)
                        throw Object.assign(new Error("Network request timed out"), { code: "NETWORK_ERROR" });
                    throw Object.assign(err, { code: err.code || "NETWORK_ERROR" });
                }
            } finally {
                clearTimeout(timer);
                parent?.removeEventListener("abort", abort);
            }
            await require("node:timers/promises").setTimeout(500 * (attempt + 1), undefined, { signal: parent });
        }
    }

    async getFileInfo(trackId, quality = "lossless", signal) {
        const headers = await this._getAuthHeaders();
        const profile = getQualityProfile(quality);
        const url = API_BASE + await requests.fileInfoPath(trackId, profile, this._generateSign);
        const res = await this._fetchWithRetry(url, { headers, signal });

        if (!res.ok) {
            const err = new Error(`get-file-info failed: HTTP ${res.status}`);
            err.code =
                res.status === 404 ? "TRACK_UNAVAILABLE" : "NETWORK_ERROR";
            throw err;
        }

        return { ...rules.responseMedia(res.data), requestedProfile: profile };
    }

    async getTrackInfo(trackId, signal) {
        const headers = await this._getAuthHeaders();
        const url = API_BASE + requests.trackInfoPath(trackId);
        const res = await this._fetchWithRetry(url, { headers, signal });
        if (!res.ok) {
            const err = new Error(`tracks failed: HTTP ${res.status}`);
            err.code =
                res.status === 404 ? "TRACK_UNAVAILABLE" : "NETWORK_ERROR";
            throw err;
        }
        const track = rules.responseTrack(res.data, trackId);
        if (track?.preview) rules.responseMedia({ result: { preview: true } });
        return rules.normalizeTrack(track);
    }

    async getCredits(trackId) {
        const headers = await this._getAuthHeaders();
        const url = API_BASE + requests.creditsPath(trackId);
        try {
            const res = await this._fetchWithRetry(url, { headers });
            if (!res.ok) return [];
            const data = res.data;
            return data.result?.credits || [];
        } catch (_) {
            return [];
        }
    }

    async getAlbum(albumId) {
        const headers = await this._getAuthHeaders();
        const url = `${API_BASE}albums/${albumId}/with-tracks?byVectorserver=1`;
        const res = await this._fetchWithRetry(url, { headers });
        if (!res.ok) {
            const err = new Error(`album failed: HTTP ${res.status}`);
            err.code = "NETWORK_ERROR";
            throw err;
        }
        const data = res.data;
        const result = data.result || null;
        if (!result) return null;

        // The API is authoritative, including repeated entries across volumes.
        const items = Array.isArray(result.volumes) ? result.volumes.flat() : result.tracks;
        result.authoritativeTrackIds = rules.collectionTrackIds(items, { deduplicate: false });
        return result;
    }

    async getPlaylist(owner, playlistKind) {
        const headers = await this._getAuthHeaders();
        const ownersToTry = owner ? [owner] : ["yamusic-default"];
        let lastError = null;

        for (const o of ownersToTry) {
            const url = `${API_BASE}users/${o}/playlists/${playlistKind}?byVectorserver=1`;
            try {
                const res = await this._fetchWithRetry(url, { headers });
                if (res.ok) {
                    const data = res.data;
                    const result = data.result || null;
                    if (result) {
                        result.authoritativeTrackIds = rules.collectionTrackIds(result.tracks, { deduplicate: false });
                        return result;
                    }
                }
            } catch (err) {
                lastError = err;
            }
        }
        throw lastError || new Error("playlist failed");
    }
}

module.exports = {
    YandexMusicApi,
    SECRET_KEY,
    QUALITY_PROFILES,
    getQualityProfile,
};
