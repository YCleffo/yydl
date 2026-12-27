"use strict";

const crypto = require("node:crypto");
const rules = require("../../js/sites/yandex/download-common.js");

const API_BASE = "https://api.music.yandex.ru/";
const SECRET_KEY = "kzqU4XhfCaY6B6JTHODeq5";

const QUALITY_PROFILES = Object.freeze({
	lossless: Object.freeze({
		id: "lossless",
		apiQuality: "lossless",
		codec: "flac",
		transport: "raw",
		ext: ".flac",
		mime: "audio/flac",
		description: "Lossless FLAC",
		metadataStrategy: "vorbis",
	}),
	nq: Object.freeze({
		id: "nq",
		apiQuality: "nq",
		codec: "mp3",
		transport: "raw",
		ext: ".mp3",
		mime: "audio/mpeg",
		description: "MP3 320 kbps",
		metadataStrategy: "id3v2",
	}),
	lq: Object.freeze({
		id: "lq",
		apiQuality: "lq",
		codec: "mp3",
		transport: "raw",
		ext: ".mp3",
		mime: "audio/mpeg",
		description: "MP3 192 kbps",
		metadataStrategy: "id3v2",
	}),
	high: Object.freeze({
		id: "nq",
		apiQuality: "nq",
		codec: "mp3",
		transport: "raw",
		ext: ".mp3",
		mime: "audio/mpeg",
		description: "MP3 320 kbps",
		metadataStrategy: "id3v2",
	}),
	standard: Object.freeze({
		id: "lq",
		apiQuality: "lq",
		codec: "mp3",
		transport: "raw",
		ext: ".mp3",
		mime: "audio/mpeg",
		description: "MP3 192 kbps",
		metadataStrategy: "id3v2",
	}),
});

function getQualityProfile(qualityKey) {
	return QUALITY_PROFILES[rules.audioQuality(qualityKey)];
}

class YandexMusicApi {
	constructor(tokenProvider, options = {}) {
		this.tokenProvider = tokenProvider;
		this.cookieProvider = options.cookieProvider || null;
		this.timeoutMs = options.timeoutMs || 15000;
		this.maxRetries =
			options.maxRetries !== undefined ? options.maxRetries : 2;
	}

	_getToken() {
		const token =
			typeof this.tokenProvider === "function"
				? this.tokenProvider()
				: this.tokenProvider;
		if (!token) {
			const err = new Error("Authorization required");
			err.code = "AUTH_REQUIRED";
			throw err;
		}
		const tokenStr = typeof token === "object" ? token.access_token : token;
		if (!tokenStr) {
			const err = new Error("Authorization required");
			err.code = "AUTH_REQUIRED";
			throw err;
		}
		return tokenStr;
	}

	async _getAuthHeaders() {
		const headers = {
			"X-Yandex-Music-Client": "YandexMusicDesktopAppWindows/2",
		};
		let hasAuth = false;

		let token = null;
		if (typeof this.tokenProvider === "function") {
			try {
				token = await this.tokenProvider();
			} catch (_) {}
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
			} catch (_) {}
		}

		if (!hasAuth) {
			const err = new Error(
				"Войдите в Яндекс Музыку и повторите скачивание.",
			);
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
		const ts = Math.floor(Date.now() / 1000);
		const dataToSign = `${ts}${trackId}${profile.apiQuality}${profile.codec}${profile.transport}`;
		const sign = this._generateSign(SECRET_KEY, dataToSign);

		const params = new URLSearchParams({
			ts: String(ts),
			trackId: String(trackId),
			quality: profile.apiQuality,
			codecs: profile.codec,
			transports: profile.transport,
			sign: sign,
		});

		const url = `${API_BASE}get-file-info?${params.toString()}&byVectorserver=1`;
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
		const url = `${API_BASE}tracks?trackIds=${trackId}&byVectorserver=1`;
		const res = await this._fetchWithRetry(url, { headers, signal });
		if (!res.ok) {
			const err = new Error(`tracks failed: HTTP ${res.status}`);
			err.code =
				res.status === 404 ? "TRACK_UNAVAILABLE" : "NETWORK_ERROR";
			throw err;
		}
		const track = rules.responseTrack(res.data, trackId);
		if (track?.preview) rules.responseMedia({ result: { preview: true } });
		return track;
	}

	async getCredits(trackId) {
		const headers = await this._getAuthHeaders();
		const url = `${API_BASE}tracks/${trackId}/credits/?byVectorserver=1`;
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

		// Extract authoritative track IDs list
		const trackIds = [];
		if (Array.isArray(result.volumes)) {
			for (const vol of result.volumes) {
				if (Array.isArray(vol)) {
					for (const t of vol) {
						if (t && t.id) trackIds.push(String(t.id));
					}
				}
			}
		} else if (Array.isArray(result.tracks)) {
			for (const t of result.tracks) {
				if (t && t.id) trackIds.push(String(t.id));
			}
		}
		result.authoritativeTrackIds = trackIds;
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
						const trackIds = [];
						if (Array.isArray(result.tracks)) {
							for (const item of result.tracks) {
								const t = item.track || item;
								if (t && (t.id || item.id)) {
									trackIds.push(String(t.id || item.id));
								}
							}
						}
						result.authoritativeTrackIds = trackIds;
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
