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

const yandexRules = globalThis.appYaYandexDownload;
const applySettings = (settings) => {
	try {
		localStorage.setItem("aYa_setting_aiSuspicion", settings?.aiSuspicion === true);
		window.dispatchEvent(new CustomEvent("appYa:ai-setting"));
	} catch (_) {}
};

chrome.storage.local.get("app_setting", (res) =>
	applySettings(res.app_setting),
);
chrome.storage.onChanged.addListener((changes, area) => {
	if (area === "local" && changes.app_setting)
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
	const toIds = yandexRules.collectionTrackIds;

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
	const dom = globalThis.appYaYandexDom;
	const id = player ? dom.playback(document).read(dom.trackLinkId(playerLink) || current?.id || null).id : null;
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
		const cover = track?.albums?.[0]?.coverUri || track?.coverUri;
		const thumbnail = yandexRules.coverUrl(cover, 300) || playerImage || undefined;
		const hdCover = yandexRules.coverUrl(cover, 1000) || undefined;
		entity = globalThis.appYaCore.normalizeMediaEntity({
			source: "yandex",
			type: "audio",
			id,
			pageUrl: `https://music.yandex.ru/track/${id}`,
			title: track?.title || playerTitle || `Трек ${id}`,
			author: yandexRules.trackMetadata(track).artist || playerArtist || "Яндекс Музыка",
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
	const id = yandexRules.trackId(trackId);
	if (!id) return null;
	return globalThis.appYaCore.downloadPlanner.defer({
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

const yandexSession = globalThis.appYaCore.createMediaSession({ source: "yandex", observe: false });

async function submitYandexDownload(data) {
	if (data.type === "track" || data.type === "audio") {
		const plan = yandexDeferredPlan(data.trackId);
		if (!plan) throw new Error("Медиа недоступно");
		return yandexSession.enqueuePlan(plan);
	}
	if (!["album", "playlist", "chart", "artist"].includes(data.type))
		throw new Error("Неизвестный тип коллекции");
	const ids = Array.isArray(data.trackIds) ? data.trackIds : [];
	const name = `${data.type}/${globalThis.appYaCore.sanitizeFilename(data.title || "collection")}`;
	const plans = [];
	const errors = [];
	for (const id of new Set(ids.map(String))) {
		const plan = yandexDeferredPlan(id, name);
		if (plan) plans.push(plan);
		else errors.push({ error: "Не удалось определить трек" });
	}
	return yandexSession.enqueuePlans(plans, { errors });
}

// The page only knows its own request ID. Batch IDs stay inside the extension.
const batchRequests = new Map();

function publishBatchUpdate(batch) {
	const requestId = batchRequests.get(batch?.batchId);
	if (!requestId) return;
	const { accepted, completed, failed, cancelled, pending, status } = batch;
	window.postMessage?.({
		source: "appya-yandex-content", type: "download-batch", requestId,
		batch: { accepted, completed, failed, cancelled, pending, status },
	}, location.origin);
	if (pending === 0) batchRequests.delete(batch.batchId);
}

async function queueYandexDownload(data) {
	if (!data || !["track", "album", "playlist"].includes(data.type)) return;
	let response;
	try {
		response = await submitYandexDownload(data);
	} catch (error) {
		response = { success: false, error: error.message || "Не удалось поставить скачивание в очередь." };
	}
	if (typeof data.requestId !== "string") return;
	const batchId = response.success && typeof response.batchId === "string" ? response.batchId : null;
	if (batchId) batchRequests.set(batchId, data.requestId);
	window.postMessage?.({
		source: "appya-yandex-content",
		type: "download-response",
		requestId: data.requestId,
		accepted: response.success === true,
		...(Number.isSafeInteger(response.accepted) && { count: response.accepted, failed: response.failed }),
		...(response.duplicates && { duplicates: response.duplicates }),
		...(batchId && { observeBatch: true }),
		...(Number.isSafeInteger(response.generation) && { generation: response.generation }),
		...(typeof response.taskId === "string" && { taskId: response.taskId }),
		error: response.error || "",
	}, location.origin);
	// A track may have finished before the initial acknowledgement reached the tab.
	if (batchId) {
		const current = await yandexSession.request("appya.media.batch.get", { batchId }).catch(() => null);
		if (current?.batch) publishBatchUpdate(current.batch);
	}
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

globalThis.appYaCore.registerContentAdapter({
	id: "yandex",
	onBatchUpdate: publishBatchUpdate,
	getPageContext: getYandexPageContext,
	onJobUpdate(job) {
		if (job.kind === "audio") publishYandexDownloadJob(job);
	},
	downloadCurrent(kind) {
		const { entity, collection } = getYandexPageContext();
		if (kind === "thumbnail") {
			const plan = globalThis.appYaCore.downloadPlanner.thumbnail(entity);
			if (!plan) throw new Error("Обложка недоступна");
			return yandexSession.enqueuePlan(plan);
		}
		if (kind === "collection" && collection) return submitYandexDownload(collection);
		if (kind === "track" || kind === "audio")
			return submitYandexDownload({ type: kind, trackId: entity?.id });
		throw new Error("Медиа недоступно");
	},
	actions: {
		async "appya.yandex.resolve-track"(message) {
			const trackId = String(message.trackId || "");
			if (!/^\d+$/.test(trackId)) return { success: false, code: "INVALID_TRACK" };
			try {
				const { result, code } = await requestSite("resolve", trackId, message.settings);
				return result ? { success: true, result } : { success: false, code };
			} catch {
				return { success: false, code: "SITE_SESSION_UNAVAILABLE" };
			}
		},
	},
});
