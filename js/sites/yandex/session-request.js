// Yandex API requests run in the site's page context. The browser attaches its
// current site session; no credential value crosses this bridge.
(() => {
	if (globalThis.__appYaYandexSessionRequests) return;
	globalThis.__appYaYandexSessionRequests = true;
	const api = "https://api.music.yandex.ru/";
	const client = {
		"X-Yandex-Music-Client": "YandexMusicDesktopAppWindows/2",
	};
	const rules = globalThis.appYaYandexDownload;
	const safeId = rules.trackId;
	const loginError = () =>
		Object.assign(
			new Error("Войдите в Яндекс Музыку и повторите скачивание."),
			{
				code: "SITE_LOGIN_REQUIRED",
			},
		);
	async function request(path) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 10000);
		try {
			const response = await fetch(new URL(path, api), {
				credentials: "include",
				headers: client,
				cache: "no-store",
				signal: controller.signal,
			});
			if (response.status === 401 || response.status === 403) throw loginError();
			if (!response.ok) throw Object.assign(new Error(`Yandex API HTTP ${response.status}`), {
				code: response.status === 404 ? "TRACK_UNAVAILABLE" : "SITE_SESSION_UNAVAILABLE",
			});
			const data = await response.json();
			if (
				data?.error &&
				/auth|login|permission|forbidden/i.test(
					String(data.error?.name || data.error?.message || data.error),
				)
			)
				throw loginError();
			return data;
		} finally {
			clearTimeout(timer);
		}
	}
	function normalizeTrack(raw) {
		if (!raw || !safeId(raw.id)) return null;
		const album = raw.albums?.[0] || {};
		const coverUri = album.coverUri || raw.coverUri || "";
		return {
			id: String(raw.id),
			title: String(raw.title || "Track"),
			artists: (raw.artists || [])
				.map((a) => ({ name: String(a.name || "") }))
				.filter((a) => a.name),
			albums: [
				{
					title: String(album.title || ""),
					year: Number(album.year) || null,
					genre: String(album.genre || ""),
					coverUri: String(coverUri),
					trackCount: Number(album.trackCount) || null,
					trackPosition: {
						index: Number(album.trackPosition?.index) || null,
					},
				},
			],
		};
	}
	async function signature(trackId, quality, codec) {
		const ts = Math.floor(Date.now() / 1000);
		const input = `${ts}${trackId}${quality}${codec}raw`;
		const bytes = new TextEncoder();
		const key = await crypto.subtle.importKey(
			"raw",
			bytes.encode("kzqU4XhfCaY6B6JTHODeq5"),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const digest = new Uint8Array(
			await crypto.subtle.sign("HMAC", key, bytes.encode(input)),
		);
		const sign = btoa(String.fromCharCode(...digest)).replace(/=+$/, "");
		return new URLSearchParams({
			ts: String(ts),
			trackId,
			quality,
			codecs: codec,
			transports: "raw",
			sign,
			byVectorserver: "1",
		});
	}
	async function resolve(trackId, settings = {}) {
		const quality = rules.audioQuality(settings.audioQuality);
		const requestedCodec = quality === "lossless" ? "flac" : "mp3";
		const params = await signature(trackId, quality, requestedCodec);
		const [file, track] = await Promise.all([
			request(`get-file-info?${params}`),
			request(`tracks?trackIds=${trackId}&byVectorserver=1`).catch((error) => {
				if (error.code === "SITE_LOGIN_REQUIRED") throw error;
				return null;
			}),
		]);
		const rawTrack = rules.responseTrack(track, trackId);
		const downloadInfo = rules.responseMedia(rawTrack?.preview
			? { result: { preview: true } } : file);
		const codec = String(downloadInfo.codec || requestedCodec).toLowerCase();
		if (!["mp3", "flac"].includes(codec)) throw Object.assign(new Error("Unsupported audio codec"), {
			code: "AUDIO_FORMAT_UNSUPPORTED",
		});
		const trackinfo = normalizeTrack(rawTrack || { id: trackId, title: `Track ${trackId}` });
		const coverUri = trackinfo.albums[0].coverUri;
		const coverUrl = rules.coverUrl(coverUri, settings.coverQuality) || null;
		return { download: downloadInfo.url, codec, trackinfo, coverUrl };
	}
	async function info(trackId) {
		const track = await request(
			`tracks?trackIds=${trackId}&byVectorserver=1`,
		);
		const trackinfo = normalizeTrack(rules.responseTrack(track, trackId));
		if (!trackinfo) return { trackinfo: null };
		let credits;
		try {
			credits = await request(
				`tracks/${trackId}/credits/?byVectorserver=1`,
			);
		} catch (_) {
			credits = null;
		}
		trackinfo.credits = (credits?.result?.credits || []).map((entry) => ({
			title: String(entry.title || ""),
			value: String(entry.value || ""),
		}));
		return { trackinfo };
	}
	async function handleSiteRequest(data, reply) {
		const { requestId, type, trackId, settings } = data || {};
		if (
			typeof requestId !== "string" ||
			!safeId(trackId) ||
			!["resolve", "info"].includes(type)
		)
			return;
		let result = null,
			code = null;
		try {
			result =
				type === "resolve"
					? await resolve(String(trackId), settings)
					: await info(String(trackId));
		} catch (error) {
			code = error?.code || "SITE_SESSION_UNAVAILABLE";
		}
		reply({ requestId, result, code });
	}
	window.addEventListener("appYa:site-request", (event) => {
		return handleSiteRequest(event.detail, (detail) =>
			window.dispatchEvent(
				new CustomEvent("appYa:site-result", { detail }),
			),
		);
	});
	window.addEventListener("message", (event) => {
		if (
			event.source !== window ||
			event.origin !== location.origin ||
			event.data?.source !== "appya-yandex-content" ||
			event.data?.type !== "site-request"
		)
			return;
		return handleSiteRequest(
			{ ...event.data, type: event.data.operation },
			(detail) =>
				window.postMessage(
					{
						source: "appya-yandex-page",
						type: "site-result",
						...detail,
					},
					location.origin,
				),
		);
	});
	window.addEventListener("appYa:track-info-request", async (event) => {
		const { requestId, trackId } = event.detail || {};
		if (typeof requestId !== "string" || !safeId(trackId)) return;
		let value = null;
		try {
			value = JSON.stringify(await info(String(trackId)));
		} catch (_) {}
		window.dispatchEvent(
			new CustomEvent("appYa:track-info-result", {
				detail: { requestId, value },
			}),
		);
	});
})();
