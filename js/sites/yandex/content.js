// Remove old page-local credentials and unfiltered API snapshots.
try {
	for (const key of Object.keys(localStorage)) {
		if (
			key === "aYa_token" ||
			key === "aYa_db" ||
			key.startsWith("track_info_") ||
			key.startsWith("track_credits_") ||
			(key.startsWith("aYa_") &&
				key !== "aYa_equalizer_studio_settings" &&
				!key.startsWith("aYa_setting_"))
		)
			localStorage.removeItem(key);
	}
} catch (_) {}
chrome.runtime.sendMessage(
	{ action: "inject_parser" },
	() => void chrome.runtime.lastError,
);

const applySettings = (settings) => {
	if (!settings) return;
	const allowed = new Set([
		"downloadFolder",
		"coverQuality",
		"audioQuality",
		"downlodadCount",
		"numberingTracks",
		"aiSuspicion",
	]);
	for (const [k, v] of Object.entries(settings)) {
		if (!allowed.has(k)) continue;
		try {
			localStorage.setItem(`aYa_setting_${k}`, v);
		} catch (_) {}
	}
};

chrome.storage.local.get("app_setting", (res) =>
	applySettings(res.app_setting),
);
chrome.storage.onChanged.addListener((changes, area) => {
	if (area === "local" && changes.app_setting?.newValue)
		applySettings(changes.app_setting.newValue);
});

let currentMediaTrack = null;
let currentMediaPage = null;
const mediaStateRevisions = new Map();
function acceptMediaState(key, value, revision) {
	const previous = mediaStateRevisions.get(key);
	if (previous !== undefined && (!Number.isSafeInteger(revision) || revision <= previous)) return;
	if (key === "aYa_cureitTrack" && (value === null || /^\d+$/.test(String(value?.trackinfo?.id || ""))))
		currentMediaTrack = value?.trackinfo || null;
	else if (key === "aYa_page" && value?.location?.pathname === location.pathname)
		currentMediaPage = value;
	else return;
	if (Number.isSafeInteger(revision)) mediaStateRevisions.set(key, revision);
}
window.addEventListener("message", (event) => {
	if (
		event.source !== window ||
		event.origin !== location.origin ||
		event.data?.source !== "appya-yandex-page" ||
		event.data?.type !== "media-state"
	)
		return;
	acceptMediaState(event.data.key, event.data.value, event.data.revision);
});
window.addEventListener("appYa:state-changed", (event) => {
	acceptMediaState(event.detail?.key, event.detail?.value, event.detail?.revision);
});

function getYandexPageContext() {
	const toIds = (items) =>
		(Array.isArray(items) ? items : Object.values(items || {}))
			.map((item) => String(item?.id || item || ""))
			.filter((id) => /^\d+$/.test(id));

	const current = currentMediaTrack;
	const page = currentMediaPage;
	const pageMatches = page?.location?.pathname === location.pathname;
	const path = location.pathname.split("/").filter(Boolean);
	const isPlaylistPage = path[0] === "playlists" || path[0] === "playlist" ||
		(path[0] === "users" && path[2] === "playlists");
	const player =
		typeof document === "undefined"
			? null
			: document.querySelector(
					'[class*="PlayerBarDesktop"], [class*="VibePlayerBar"], [class*="FullscreenPlayer"]',
				);
	const playerLink = player?.querySelector?.('a[href*="/track/"]');
	const playerId =
		String(
			playerLink?.href || playerLink?.getAttribute?.("href") || "",
		).match(/\/track\/(\d+)/)?.[1] || null;
	const id = playerId || (player && current?.id ? String(current.id) : null);
	const track = id && String(current?.id) === id ? current : null;
	let entity = null;
	let collection = null;

	if (id) {
		const playerImage =
			player?.querySelector?.("img")?.currentSrc ||
			player?.querySelector?.("img")?.src ||
			"";
		const playerTitle = playerLink?.textContent?.trim() || "";
		const playerArtist =
			player
				?.querySelector?.('a[href*="/artist/"]')
				?.textContent?.trim() || "";
		const cover = track?.coverUri || track?.albums?.[0]?.coverUri;
		const thumbnail = cover
			? `https://${String(cover)
					.replace(/^https?:\/\//, "")
					.replace(/%%/g, "300x300")}`
			: playerImage || undefined;
		const hdCover = cover
			? `https://${String(cover)
					.replace(/^https?:\/\//, "")
					.replace(/%%/g, "1000x1000")}`
			: undefined;
		entity = appYaCore.normalizeMediaEntity({
			source: "yandex",
			type: "audio",
			id,
			pageUrl: `https://music.yandex.ru/track/${id}`,
			title: track?.title || playerTitle || `Трек ${id}`,
			author:
				(track?.artists || [])
					.map((a) => a.name)
					.filter(Boolean)
					.join(", ") ||
				playerArtist ||
				"Яндекс Музыка",
			thumbnail,
			items: [],
			bestThumbnail: hdCover
				? { url: hdCover, width: 1000, height: 1000, verified: true }
				: thumbnail
					? {
							url: thumbnail,
							width: 300,
							height: 300,
							verified: true,
						}
					: undefined,
		});
	}

	if (pageMatches && (path[0] === "album" || isPlaylistPage)) {
		const type = path[0] === "album" ? "album" : "playlist";
		const data = page[type];
		const ids = toIds(data?.items);
		if (ids.length) {
			collection = {
				type,
				title: data?.meta?.title || type,
				trackIds: ids,
			};
		}
	}

	if (pageMatches && path[0] === "chart") {
		const ids = toIds(page.tracksSubPage?.items);
		if (ids.length)
			collection = {
				type: "chart",
				title: page.tracksSubPage?.title || "Чарт",
				trackIds: ids,
			};
	}
	if (pageMatches && path[0] === "artist") {
		const artist = page.artist;
		const vibeIds = toIds(artist?.familiarSubpage?.vibeTracks);
		const ids = vibeIds.length ? vibeIds : toIds(artist?.fullTracksListSubpage?.ids);
		if (ids.length)
			collection = {
				type: "artist",
				title: artist?.meta?.artist?.name || "Исполнитель",
				trackIds: ids,
			};
	}
	// The popup represents playback; collection metadata remains available to page buttons.
	return {
		supported: true,
		source: "yandex",
		url: entity?.pageUrl || "https://music.yandex.ru/",
		entity,
		capabilities: {
			downloadAudio: entity?.type === "audio",
			downloadTrack: entity?.type === "audio",
			downloadThumbnail: Boolean(
				entity?.thumbnail || entity?.bestThumbnail,
			),
			downloadCollection: false,
		},
		collection,
	};
}

function yandexDeferredPlan(trackId, playlistName = "") {
	const id = String(trackId || "");
	if (!/^\d+$/.test(id)) return null;
	return appYaCore.downloadPlanner.defer({
		source: "yandex",
		entityId: id,
		itemId: id,
		kind: "audio",
		pageUrl: `${globalThis.location?.origin || "https://music.yandex.ru"}/track/${id}`,
		resolverData: {
			trackId: id,
			playlistName: String(playlistName).slice(0, 160),
		},
	});
}

function yandexCollectionPlans(collection) {
	const ids = Array.isArray(collection?.trackIds) ? collection.trackIds : [];
	const name = `${collection?.type || "collection"}/${appYaCore.sanitizeFilename(collection?.title || "collection")}`;
	return Array.from(new Set(ids.map(String).filter((id) => /^\d+$/.test(id))))
		.map((id) => yandexDeferredPlan(id, name))
		.filter(Boolean);
}

async function queueYandexDownload(data = {}) {
	if (!data || typeof data !== "object") return;
	const plan = data.type === "track" ? yandexDeferredPlan(data.trackId) : null;
	const plans = ["album", "playlist"].includes(data.type) ? yandexCollectionPlans(data) : [];
	let response;
	try {
		response = plan || plans.length ? await chrome.runtime.sendMessage(plan
			? { action: "appya.media.download", data: plan }
			: { action: "appya.media.download-many", data: { plans } }) : null;
	} catch (_) {}
	if (typeof data.requestId !== "string") return;
	window.postMessage?.({
		source: "appya-yandex-content",
		type: "download-response",
		requestId: data.requestId,
		accepted: response?.success === true,
		...(Number.isSafeInteger(response?.generation) && { generation: response.generation }),
		...(typeof response?.taskId === "string" && { taskId: response.taskId }),
		error: response?.success ? "" : response?.error || "Не удалось поставить скачивание в очередь.",
	}, location.origin);
}

window.addEventListener("appYa:download-request", (event) => queueYandexDownload(event.detail));
window.addEventListener("message", (event) => {
	if (event.source !== window || event.origin !== location.origin ||
		event.data?.source !== "appya-yandex-page" || event.data.type !== "download-request" ||
		typeof event.data.requestId !== "string") return;
	return queueYandexDownload({ ...event.data.request, requestId: event.data.requestId });
});

function publishYandexDownloadJob(job) {
	if (!/^\d+$/.test(String(job?.entityId || ""))) return;
	window.postMessage?.(
		{
			source: "appya-yandex-content",
			type: "download-job",
			job: {
				source: "yandex",
				kind: "audio",
				entityId: String(job.entityId),
				...(typeof job.taskId === "string" && { taskId: job.taskId }),
				...(Number.isSafeInteger(job.generation) && { generation: job.generation }),
				...(Number.isSafeInteger(job.revision) && { revision: job.revision }),
				...(Number.isFinite(job.updatedAt) && { updatedAt: job.updatedAt }),
				...(Number.isSafeInteger(job.progressAttempt) && { progressAttempt: job.progressAttempt }),
				state: String(job.state || "queued"),
				phase: String(job.phase || ""),
				bytesReceived: Number(job.bytesReceived) || 0,
				percent: Number.isFinite(job.percent) ? job.percent : null,
				error: String(job.error || ""),
			},
		},
		location.origin,
	);
}

function requestSite(type, trackId, settings = {}) {
	return new Promise((resolve) => {
		const requestId = crypto.randomUUID();
		let timer;
		const finish = (detail) => {
			clearTimeout(timer);
			window.removeEventListener("appYa:site-result", onResult);
			window.removeEventListener("message", onMessage);
			resolve({
				result: detail.result || null,
				code: detail.code || null,
			});
		};
		const onResult = (event) => {
			if (event.detail?.requestId !== requestId) return;
			finish(event.detail);
		};
		const onMessage = (event) => {
			if (
				event.source !== window ||
				event.origin !== location.origin ||
				event.data?.source !== "appya-yandex-page" ||
				event.data?.type !== "site-result" ||
				event.data?.requestId !== requestId
			)
				return;
			finish(event.data);
		};
		window.addEventListener("appYa:site-result", onResult);
		window.addEventListener("message", onMessage);
		timer = setTimeout(() => {
			window.removeEventListener("appYa:site-result", onResult);
			window.removeEventListener("message", onMessage);
			resolve({ result: null, code: "SITE_SESSION_UNAVAILABLE" });
		}, 15000);
		if (typeof window.postMessage === "function")
			window.postMessage(
				{
					source: "appya-yandex-content",
					type: "site-request",
					requestId,
					operation: type,
					trackId,
					settings: settings || {},
				},
				location.origin,
			);
		else
			window.dispatchEvent(
				new CustomEvent("appYa:site-request", {
					detail: {
						requestId,
						type,
						trackId,
						settings: settings || {},
					},
				}),
			);
	});
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	if (message?.action === "appya.media-job-update") {
		if (message.job?.source === "yandex" && message.job.kind === "audio")
			publishYandexDownloadJob(message.job);
		return false;
	}
	if (message?.action === "appya.get-page-context") {
		const context = getYandexPageContext();
		sendResponse(context);
		return true;
	}
	if (message?.action === "appya.yandex.resolve-track") {
		const trackId = String(message.trackId || "");
		if (!/^\d+$/.test(trackId)) {
			sendResponse({ success: false, code: "INVALID_TRACK" });
			return true;
		}
		requestSite("resolve", trackId, message.settings)
			.then(({ result, code }) =>
				sendResponse(
					result
						? { success: true, result }
						: { success: false, code },
				),
			)
			.catch(() =>
				sendResponse({
					success: false,
					code: "SITE_SESSION_UNAVAILABLE",
				}),
			);
		return true;
	}
	if (message?.action === "appya.download-current-media") {
		const context = getYandexPageContext();
		if (message.kind === "thumbnail") {
			const entity = context.entity;
			const plan = appYaCore.downloadPlanner?.thumbnail(entity);
			if (!plan) {
				sendResponse({ success: false, error: "Обложка недоступна" });
				return true;
			}
			chrome.runtime
				.sendMessage({
					action: "appya.media.download",
					data: plan,
				})
				.then((res) => sendResponse(res || { success: true }))
				.catch((err) =>
					sendResponse({
						success: false,
						error: err?.message || "Ошибка скачивания обложки",
					}),
				);
			return true;
		}

		Promise.resolve()
			.then(async () => {
				if (message.kind === "collection" && context.collection) {
					const plans = yandexCollectionPlans(context.collection);
					const res = await chrome.runtime.sendMessage({
						action: "appya.media.download-many",
						data: { plans },
					});
					if (!res?.success)
						throw new Error(
							res?.error || "Не удалось начать скачивание",
						);
					return res;
				} else if (
					(message.kind === "track" || message.kind === "audio") &&
					context.entity
				) {
					const plan = yandexDeferredPlan(context.entity.id);
					if (!plan) throw new Error("Медиа недоступно");
					const res = await chrome.runtime.sendMessage({
						action: "appya.media.download",
						data: plan,
					});
					if (!res?.success)
						throw new Error(
							res?.error || "Не удалось начать скачивание",
						);
					return res;
				} else throw new Error("Медиа недоступно");
			})
			.then(sendResponse)
			.catch((err) =>
				sendResponse({ success: false, error: err.message }),
			);
		return true;
	}
	return false;
});
