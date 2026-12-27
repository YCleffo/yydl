(() => {
	// --- Core State & Notifications ---

	let isObserverInitialized = false;
	let syncRafId = null;
	let currentTrackId = null;
	let currentAudioStreamUrl = null;
	let playerInfoRequest = null;
	let playerInfoAt = -Infinity;
	let legacySkipTrackId = null;
	let currentTrackInfo = null;
	let currentMediaPage = null;
	let pageRequest = null;
	let mediaStateRevision = 0;
	const yandexDownload = globalThis.appYaYandexDownload;
	const trackJobs = new Map();
	const pendingTrackRequests = new Set();
	const downloadRequests = new Map();
	const dirtyTrackIds = new Set();
	let downloadRenderFrame = null;
	let downloadRequestCounter = 0;

	function notifyStateChange(key, value) {
		if (key === "aYa_page") currentMediaPage = value;
		if (key === "aYa_cureitTrack") currentTrackInfo = value;
		const isMedia = key === "aYa_cureitTrack" || key === "aYa_page";
		const revision = isMedia ? ++mediaStateRevision : undefined;
		try {
			if (
				typeof window !== "undefined" &&
				typeof window.dispatchEvent === "function"
			) {
				if (isMedia)
					window.postMessage?.(
						{
							source: "appya-yandex-page",
							type: "media-state",
							key,
							value,
							revision,
						},
						location.origin,
					);
				window.dispatchEvent(
					new CustomEvent("appYa:state-changed", {
						detail: { key, value, revision },
					}),
				);
			}
		} catch (e) {
			console.warn(
				"[appYa/core] Failed to dispatch state-changed event:",
				e,
			);
		}
	}

	function syncDownloadControls() {
		syncCurrentPlayerTrack();
		playerUI.syncPlayerUI();
	}

	function scheduleUiSync() {
		if (typeof window === "undefined" || !window.requestAnimationFrame) {
			if (typeof syncDownloadControls === "function") {
				syncDownloadControls();
			}
			return;
		}
		if (syncRafId) {
			return;
		}
		syncRafId = window.requestAnimationFrame(() => {
			syncRafId = null;
			if (typeof syncDownloadControls === "function") {
				syncDownloadControls();
			}
		});
	}

	function init(settings) {
		console.log("[appYa/core] Initializing AppYa universal UI");
		if (settings && typeof localStorage !== "undefined") {
			try {
				const allowed = new Set([
					"downloadFolder",
					"coverQuality",
					"audioQuality",
					"downlodadCount",
					"numberingTracks",
					"aiSuspicion",
				]);
				for (const [k, v] of Object.entries(settings))
					if (allowed.has(k))
						localStorage.setItem("aYa_setting_" + k, v);
			} catch (_) {}
		}
		monitorAudioConstructor();
		parsePage();

		if (!isObserverInitialized && globalThis.appYaCore?.startSiteRuntime) {
			const rootNode =
				typeof document !== "undefined"
					? document.body || document.documentElement
					: null;
			if (rootNode) {
				isObserverInitialized = true;
				globalThis.appYaCore.startSiteRuntime({
					root: rootNode,
					adapter: {
						syncUi({ routeChanged }) {
							if (routeChanged) parsePage();
							scheduleUiSync();
						},
					},
				});
			}
		}
		scheduleUiSync();
	}

	// --- Track information from the current site session ---

	function fetchTrackInfo(trackId) {
		return new Promise((resolve) => {
			const requestId = crypto.randomUUID();
			let timer;
			const finish = (value) => {
				clearTimeout(timer);
				window.removeEventListener("appYa:track-info-result", onResult);
				resolve(value);
			};
			const onResult = (event) => {
				if (event.detail?.requestId !== requestId) return;
				finish(event.detail?.value || null);
			};
			window.addEventListener("appYa:track-info-result", onResult);
			timer = setTimeout(() => finish(null), 10000);
			timer?.unref?.();
			window.dispatchEvent(
				new CustomEvent("appYa:track-info-request", {
					detail: { requestId, trackId },
				}),
			);
		});
	}

	// --- Player & Audio Monitoring ---


	function getCurrentlyPlayingTrackId() {
		if (typeof document === "undefined") return currentTrackId;
		const id = yandexDownload.playingTrackId(document);
		if (id) currentTrackId = id;
		return currentTrackId;
	}

	function syncCurrentPlayerTrack() {
		const id = getCurrentlyPlayingTrackId();
		if (!id || (playerInfoRequest?.id === id && Date.now() - playerInfoAt < 30000)) return;
		if (currentTrackInfo && yandexDownload.trackId(currentTrackInfo.trackinfo?.id) !== id)
			notifyStateChange("aYa_cureitTrack", null);
		const request = { id };
		playerInfoRequest = request;
		playerInfoAt = Date.now();
		Promise.resolve().then(() => appYa.fetchTrackInfo(id))
			.then((value) => {
				if (!value || playerInfoRequest !== request || getCurrentlyPlayingTrackId() !== id) return;
				try {
					const trackData = typeof value === "string" ? JSON.parse(value) : value;
					if (yandexDownload.trackId(trackData?.trackinfo?.id) !== id) return;
					notifyStateChange("aYa_cureitTrack", trackData);
					applyLegacyAiSkip(id, trackData);
				} catch (error) {
					console.warn(
						"[AppYa] Invalid current track metadata",
						error?.name || "error",
					);
				}
			})
			.catch(() => {});
	}

	function applyLegacyAiSkip(trackId, trackData) {
		if (legacySkipTrackId !== trackId || getCurrentlyPlayingTrackId() !== trackId ||
			yandexDownload.trackId(trackData?.trackinfo?.id) !== trackId) return;
		legacySkipTrackId = null;
		const credits = trackData.trackinfo.credits;
		if (!Array.isArray(credits) || !credits.some((item) =>
			item?.title === "Использование ИИ" ||
			String(item?.value || "").toLowerCase().includes("использование ии"))) return;
		const target = document.querySelector('[aria-label="Не нравится"]:not([aria-pressed="true"])') ||
			document.querySelector('[aria-label="Следующая песня"]');
		target?.click();
	}

	function monitorAudioConstructor() {
		let skipAi = false;
		try { skipAi = localStorage.getItem("aYa_setting_aiSuspicion") === "true"; } catch {}
		playerUI.observePlayback((id, source) => {
			currentTrackId = id;
			currentAudioStreamUrl = source;
			if (skipAi) {
				legacySkipTrackId = id;
				applyLegacyAiSkip(id, currentTrackInfo);
			}
			scheduleUiSync();
		});
	}

	// --- State & Page Parsing ---

	function safeParsePatch(pushData) {
		if (!pushData) return null;
		try {
			return JSON.parse(pushData);
		} catch (_) {
			try {
				const s = pushData
					.replace(/\bundefined\b/g, "null")
					.replace(/([{,]\s*)([a-zA-Z0-9_$]+)\s*:/g, '$1"$2":')
					.replace(/,\s*([}\]])/g, "$1");
				return JSON.parse(s);
			} catch (_) {
				return null;
			}
		}
	}

	async function parsePage() {
		if (typeof window === "undefined" || typeof fetch === "undefined")
			return;

		const { href, pathname } = window.location;
		if (pageRequest?.href === href) return;
		pageRequest?.controller?.abort();
		const request = { href, controller: typeof AbortController === "function" ? new AbortController() : null };
		pageRequest = request;
		const isCurrent = () => pageRequest === request && window.location.href === href;
		try {
			let url = href;
			if (url.includes("/artist") && !url.endsWith("/tracks")) {
				url = `${url}/tracks`;
			}

			const response = await fetch(url, request.controller ? { signal: request.controller.signal } : undefined);
			if (!response.ok || !isCurrent()) return;

			const html = await response.text();
			if (!isCurrent()) return;
			const parser = new DOMParser();
			const doc = parser.parseFromString(html, "text/html");
			const scriptElements = doc.querySelectorAll("script");

			const pushRegex =
				/window\.__(?:PAGE_)?STATE_PATCHES__(?:\[['"][^'"]+['"]\])?(?:\s*=\s*.*?|\s*\|\|\s*.*?)*\.push\(([\s\S]*?)\);/g;

			const mergedObject = [];

			scriptElements.forEach((script) => {
				const content = script.textContent;
				if (!content) return;

				pushRegex.lastIndex = 0;
				const matches = [...content.matchAll(pushRegex)];

				for (const match of matches) {
					const pushData = match[1]?.trim();
					if (!pushData) continue;

					const parsedData = safeParsePatch(pushData);
					if (parsedData) {
						mergedObject.push(parsedData);
					}
				}
			});

			const allPatches = mergedObject.flat(Infinity);
			const finalTree = {};

			allPatches.forEach((patch) => {
				if (!patch || typeof patch !== "object" || !patch.path) return;
				const keys = patch.path.split("/").filter(Boolean);
				let cur = finalTree;
				for (let i = 0; i < keys.length - 1; i++) {
					cur[keys[i]] =
						cur[keys[i]] && typeof cur[keys[i]] === "object"
							? cur[keys[i]]
							: {};
					cur = cur[keys[i]];
				}
				const last = keys[keys.length - 1];
				if (last !== undefined) {
					if (patch.op === "replace" || !cur[last])
						cur[last] = patch.value;
					else if (patch.op === "add")
						cur[last] = Array.isArray(cur[last])
							? [...cur[last], patch.value]
							: [cur[last], patch.value];
				}
			});

			// Keep only media fields. Page patches can contain the signed-in profile.
			const ids = (items) =>
				Array.isArray(items)
					? items
							.map((item) => String(item?.id || item || ""))
							.filter((id) => /^\d+$/.test(id))
					: [];
			const projectCollection = (value) =>
				value
					? {
							items: ids(value.items),
							meta: {
								title: String(value.meta?.title || ""),
								year: Number(value.meta?.year) || null,
								coverUri: String(value.meta?.coverUri || ""),
								artists: (value.meta?.artists || [])
									.map((artist) => ({
										name: String(artist.name || ""),
									}))
									.filter((artist) => artist.name),
							},
						}
					: undefined;
			const mediaPage = {
				location: { pathname },
				album: projectCollection(finalTree.album),
				playlist: projectCollection(finalTree.playlist),
				tracksSubPage: finalTree.tracksSubPage
					? {
							title: String(finalTree.tracksSubPage.title || ""),
							items: ids(finalTree.tracksSubPage.items),
						}
					: undefined,
				artist: finalTree.artist
					? {
							familiarSubpage: {
								vibeTracks: ids(
									finalTree.artist.familiarSubpage
										?.vibeTracks,
								),
							},
							fullTracksListSubpage: {
								ids: ids(
									finalTree.artist.fullTracksListSubpage?.ids,
								),
							},
						}
					: undefined,
			};
			appYa.notifyStateChange?.("aYa_page", mediaPage);

			if (typeof scheduleUiSync === "function") {
				scheduleUiSync();
			}
		} catch (_) {
			// Silent catch
		} finally {
			if (pageRequest === request) pageRequest = null;
		}
	}

	// --- Download Controls UI & Synchronizers ---

	function setButtonState(btn, state, options = {}) {
		if (!btn) return;
		globalThis.appYaCore.setDownloadButtonState(btn, state, {
			...options,
			icons: appYa.icons,
		});
	}

	function renderTrackDownloadButton(btn) {
		const trackId = btn.dataset.appyaTrackId || "";
		const job = trackJobs.get(trackId);
		const state = pendingTrackRequests.has(trackId) &&
			(!job || ["success", "error"].includes(yandexDownload.buttonState(job)))
			? "pending" : yandexDownload.buttonState(job);
		const percent = state === "loading" && Number.isFinite(job?.percent)
			? Math.max(0, Math.min(99, Math.floor(job.percent))) : null;
		const idle = btn.dataset.appyaDownload === "track" ? "Скачать трек как файл" : "Скачать текущий трек";
		const description = {
			idle, success: "Трек скачан", error: job?.error || "Не удалось скачать трек.",
			pending: job?.phase === "waiting_network" ? "Ожидаем сеть"
				: ["saving", "processing"].includes(job?.state) ? "Сохраняем файл"
					: job?.state === "queued" ? "В очереди" : "Подготовка скачивания",
			loading: percent === null ? "Скачиваем трек" : `Скачиваем трек: ${percent}%`,
		}[state];
		const signature = `${trackId}|${state}|${description}`;
		if (btn.dataset.appyaRenderKey === signature) return;
		setButtonState(btn, state, {
			label: percent === null ? undefined : `${percent}%`,
			labelClassName: "yandex-download-progress",
			progress: percent,
			title: description,
		});
		btn.setAttribute("aria-label", description);
		btn.title = description;
		btn.dataset.appyaRenderKey = signature;
	}

	function updateTrackButtons(trackId) {
		dirtyTrackIds.add(trackId);
		const refresh = () => {
			downloadRenderFrame = null;
			for (const btn of document.querySelectorAll?.("[data-appya-track-id]") || [])
				if (dirtyTrackIds.has(btn.dataset.appyaTrackId)) renderTrackDownloadButton(btn);
			dirtyTrackIds.clear();
		};
		if (!window.requestAnimationFrame) refresh();
		else if (downloadRenderFrame === null) downloadRenderFrame = window.requestAnimationFrame(refresh);
	}

	let downloadNoticeTimer;
	function showDownloadNotice(message, error = true) {
		if (!document.body) return;
		let notice = document.querySelector(".yandex-download-notice");
		if (!notice) {
			notice = document.createElement("div");
			notice.className = "yandex-download-notice";
			notice.dataset.appyaOwned = "true";
			document.body.appendChild(notice);
		}
		notice.setAttribute("role", error ? "alert" : "status");
		notice.textContent = message;
		clearTimeout(downloadNoticeTimer);
		downloadNoticeTimer = setTimeout(() => notice.remove(), 4500);
	}

	function acceptDownloadJob(id, job) {
		const previous = trackJobs.get(id);
		const next = globalThis.appYaCore.jobState.merge(previous, job);
		if (!next || next === previous) return;
		trackJobs.delete(id);
		trackJobs.set(id, next);
		if (trackJobs.size > 150) {
			const finished = [...trackJobs].find(([, entry]) =>
				["success", "error"].includes(yandexDownload.buttonState(entry)));
			if (finished) trackJobs.delete(finished[0]);
		}
		updateTrackButtons(id);
		if (next.state === "failed" && (previous?.state !== "failed" || previous?.generation !== next.generation))
			showDownloadNotice(next.error || "Не удалось скачать трек.");
	}

	window.addEventListener?.("message", (event) => {
		if (event.source !== window || event.origin !== location.origin ||
			event.data?.source !== "appya-yandex-content") return;
		if (event.data.type === "download-response") {
			downloadRequests.get(event.data.requestId)?.(event.data);
			return;
		}
		if (event.data.type !== "download-job") return;
		const job = event.data.job;
		const id = yandexDownload.trackId(job?.entityId);
		if (!id || job.source !== "yandex" || job.kind !== "audio") return;
		acceptDownloadJob(id, job);
	});

	function submitYandexDownload(data) {
		return new Promise((resolve, reject) => {
			const requestId = `download:${Date.now()}:${++downloadRequestCounter}`;
			const timer = setTimeout(() => finish(null), 8000);
			function finish(response) {
				downloadRequests.delete(requestId);
				clearTimeout(timer);
				if (response?.accepted) resolve(response);
				else reject(new Error(response?.error || "Расширение не подтвердило скачивание. Обновите страницу и повторите."));
			}
			downloadRequests.set(requestId, finish);
			try {
				if (typeof window.postMessage === "function")
					window.postMessage({ source: "appya-yandex-page", type: "download-request",
						requestId, request: data }, location.origin);
				else window.dispatchEvent(new CustomEvent("appYa:download-request", {
					detail: { ...data, requestId },
				}));
			} catch (_) { finish(null); }
		});
	}

	async function downloadTrackById(value) {
		const id = yandexDownload.trackId(value);
		if (!id) throw new Error("Не удалось определить трек.");
		if (pendingTrackRequests.has(id)) return true;
		pendingTrackRequests.add(id);
		updateTrackButtons(id);
		try {
			const response = await submitYandexDownload({ type: "track", trackId: id });
			if (Number.isSafeInteger(response.generation))
				acceptDownloadJob(id, { source: "yandex", kind: "audio", entityId: id,
					taskId: response.taskId, generation: response.generation, revision: 0, state: "queued", phase: "queued" });
			return true;
		}
		finally {
			pendingTrackRequests.delete(id);
			updateTrackButtons(id);
		}
	}

	const extractTrackIds = (rawItems) => {
		const items = Array.isArray(rawItems)
			? rawItems
			: Object.values(rawItems || {});
		return Array.from(
			new Set(
				items
					.map((t) => yandexDownload.trackId(t?.id ?? t))
					.filter(Boolean),
			),
		);
	};

	function getCurrentCollectionInfo() {
		const pageData = currentMediaPage;
		const pathname = window.location.pathname;
		if (pageData?.location?.pathname !== pathname) return null;
		const route = yandexDownload.collectionRoute(pathname);
		const collection = route && pageData[route.type];
		if (!collection) return null;
		const meta = collection.meta || {};
		const trackIds = extractTrackIds(collection.items);
		const title = route.type === "album"
			? ((meta.title || "Album").replace(/:/g, "_") + (meta.year ? ` - ${meta.year}` : "")).trim()
			: (meta.title || "Playlist").trim();
		return { type: route.type, title, trackIds, downloadName: `${route.type}/${title}`, total: trackIds.length };
	}

	async function requestCollectionDownload(info = getCurrentCollectionInfo(), button) {
		if (!info?.trackIds?.length) throw new Error("Не удалось определить треки коллекции.");
		setButtonState(button, "pending");
		try {
			await submitYandexDownload({ type: info.type, title: info.title, trackIds: info.trackIds });
			showDownloadNotice("Коллекция добавлена в очередь.", false);
			return true;
		} finally {
			setButtonState(button, "idle");
		}
	}

	const playerUI = globalThis.createYandexPlayerUI({
		icons: appYa.icons,
		equalizer: appYa.equalizer,
		getCurrentlyPlayingTrackId,
		getCurrentCollectionInfo,
		renderTrackDownloadButton,
		showDownloadNotice,
		downloadTrackById: (id) => appYa.downloadTrackById(id),
		requestCollectionDownload: (info, button) => appYa.requestCollectionDownload(info, button),
	});

	// Expose public API on appYa for tests and external scripts
	Object.defineProperty(appYa, "currentTrackId", {
		get: () => currentTrackId,
		set: (v) => {
			currentTrackId = v;
		},
		configurable: true,
		enumerable: true,
	});
	Object.defineProperty(appYa, "currentAudioStreamUrl", {
		get: () => currentAudioStreamUrl,
		set: (v) => {
			currentAudioStreamUrl = v;
		},
		configurable: true,
		enumerable: true,
	});
	Object.assign(appYa, {
		notifyStateChange,
		syncDownloadControls,
		scheduleUiSync,
		init,
		fetchTrackInfo,
		getCurrentlyPlayingTrackId,
		monitorAudioConstructor,
		safeParsePatch,
		parsePage,
		setButtonState,
		requestTrackDownload: downloadTrackById,
		downloadTrackById,
		getCurrentCollectionInfo,
		requestCollectionDownload,
		...playerUI,
	});
})();
