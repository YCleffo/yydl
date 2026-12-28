// Yandex API requests run in the site's page context. The browser attaches its
// current site session; no credential value crosses this bridge.
(() => {
	if (globalThis.__appYaYandexSessionRequests) return;
	globalThis.__appYaYandexSessionRequests = true;
	const requests = globalThis.appYaYandexRequests;
	const rules = globalThis.appYaYandexDownload;
	const safeId = rules.trackId;
	const loginError = () => Object.assign(new Error(rules.errorMessages.SITE_LOGIN_REQUIRED), {
		code: "SITE_LOGIN_REQUIRED",
	});
	async function request(path) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 10000);
		try {
			const response = await fetch(new URL(path, requests.API_BASE), {
				credentials: "include",
				headers: requests.clientHeaders,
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
	async function resolve(trackId, settings = {}) {
		const profile = rules.getQualityProfile(settings.audioQuality);
		const path = await requests.fileInfoPath(trackId, profile);
		const [file, track] = await Promise.all([
			request(path),
			request(requests.trackInfoPath(trackId)).catch((error) => {
				if (error.code === "SITE_LOGIN_REQUIRED") throw error;
				return null;
			}),
		]);
		const rawTrack = rules.responseTrack(track, trackId);
		const downloadInfo = rules.responseMedia(rawTrack?.preview
			? { result: { preview: true } } : file);
		const { codec } = rules.audioFormat(downloadInfo.codec, profile.id);
		const trackinfo = rules.normalizeTrack(rawTrack || { id: trackId, title: `Track ${trackId}` });
		const coverUrl = rules.coverUrl(trackinfo.albums[0].coverUri, settings.coverQuality) || null;
		return { download: downloadInfo.url, codec, trackinfo, coverUrl };
	}
	async function info(trackId) {
		const track = await request(requests.trackInfoPath(trackId));
		const trackinfo = rules.normalizeTrack(rules.responseTrack(track, trackId));
		if (!trackinfo) return { trackinfo: null };
		let credits;
		try {
			credits = await request(requests.creditsPath(trackId));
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
