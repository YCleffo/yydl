(() => {
	const YANDEX_PAGE_SCRIPTS =
		globalThis.appYaSourceCatalog?.find((source) => source.id === "yandex")
			?.pageScripts || [];
	const source = globalThis.appYaCore.sources.get("yandex");
	let resolverTabId = null;
	let openingResolverTab = null;
	const isYandexTab = (tab) => {
		try { return Boolean(tab?.id && tab.url && source.matchesLocation(new URL(tab.url))); }
		catch (_) { return false; }
	};
	const getResolverTab = async (preferredId, excludedId = null, pageUrl = null) => {
		let siteUrl = "https://music.yandex.ru/";
		try {
			const requested = new URL(pageUrl);
			if (source.matchesLocation(requested)) siteUrl = `${requested.origin}/`;
		} catch (_) {}
		for (const id of [preferredId, resolverTabId]) {
			if (!id || id === excludedId || !chrome.tabs?.get) continue;
			try {
				const tab = await chrome.tabs.get(id);
				if (isYandexTab(tab)) return tab.id;
			} catch (_) {}
		}
		if (chrome.tabs?.query) {
			const tabs = await chrome.tabs.query({ url: [
				"https://music.yandex.ru/*", "https://music.yandex.com/*",
				"https://music.yandex.kz/*", "https://music.yandex.by/*",
				"https://music.yandex.uz/*",
			] });
			const matches = tabs.filter((candidate) => candidate.id !== excludedId && isYandexTab(candidate));
			const tab = matches.find((candidate) => new URL(candidate.url).origin === new URL(siteUrl).origin) || matches[0];
			if (tab) return tab.id;
		}
		if (!chrome.tabs?.create) return preferredId || null;
		if (!openingResolverTab) {
			openingResolverTab = chrome.tabs.create({
				url: siteUrl, active: false,
			}).then((tab) => (resolverTabId = tab.id))
				.finally(() => { openingResolverTab = null; });
		}
		return openingResolverTab;
	};
	const requestTrack = (tabId, trackId, settings) => chrome.tabs.sendMessage(tabId, {
		action: "appya.yandex.resolve-track", trackId,
		settings: { audioQuality: settings.audioQuality, coverQuality: settings.coverQuality },
	});
	const beforeDeadline = async (start, delay) => {
		let timer;
		try {
			return await Promise.race([Promise.resolve().then(start), new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("Yandex page did not answer")), delay);
			})]);
		} finally { clearTimeout(timer); }
	};
	const closeIdleResolverTab = () => {
		if (!resolverTabId) return;
		setTimeout(async () => {
			const busy = [...(globalThis.downloadManager?.queue || []),
				...(globalThis.downloadManager?.activeItems?.values?.() || [])]
				.some((item) => item.request?.source === "yandex");
			if (busy || !resolverTabId) return;
			const id = resolverTabId;
			resolverTabId = null;
			try { await chrome.tabs.remove(id); } catch (_) {}
		}, 1500);
	};
	source.getProcessingTabId = (tabId, task) => getResolverTab(tabId, null, task?.pageUrl);
	source.closeIdleResolverTab = closeIdleResolverTab;

	const yandexResolver = {
		async resolveTrackInfo(trackId, tabId, settings = {}, pageUrl = null) {
			if (!chrome.tabs?.sendMessage)
				throw new Error("Yandex page is unavailable");
			settings = settings && typeof settings === "object" ? settings : {};
			let response = null;
			let target = await beforeDeadline(() => getResolverTab(tabId, null, pageUrl), 5000);
			const deadline = Date.now() + 30000;
			for (let attempt = 0; Date.now() < deadline; attempt++) {
				try {
					response = await beforeDeadline(() => requestTrack(target, trackId, settings),
						Math.min(16000, deadline - Date.now()));
					if (response?.success || response?.code) break;
				} catch (_) {}
				if (attempt === 0 && target !== resolverTabId && chrome.tabs?.create) {
					// A pre-existing tab may have navigated or lack the content script.
					try { target = await beforeDeadline(() => getResolverTab(null, target, pageUrl), 5000); } catch (_) {}
				}
				if (Date.now() < deadline)
					await new Promise((resolve) => setTimeout(resolve, 500));
			}
			if (!response?.success) {
				const error = new Error(
					response?.code === "SITE_LOGIN_REQUIRED"
						? "Войдите в Яндекс Музыку и повторите скачивание."
						: "Не удалось получить медиа через текущую сессию сайта.",
				);
				error.code = response?.code || "SITE_SESSION_UNAVAILABLE";
				throw error;
			}
			return response.result;
		},

		async resolveRequest(request, tabId, settings) {
			settings = settings && typeof settings === "object" ? settings : {};
			const trackId = request.resolverData.trackId;
			const inputData = await this.resolveTrackInfo(
				trackId,
				tabId,
				settings,
				request.pageUrl,
			);
			if (
				!inputData?.download ||
				!["mp3", "flac"].includes(inputData.codec)
			)
				throw new Error("Missing media URL for track " + trackId);
			const track = inputData.trackinfo || {};
			const album = track.albums?.[0] || {};
			const metadata = globalThis.appYaYandexDownload.trackMetadata(track);
			const { artist } = metadata;
			const folder = globalThis.appYaCore.buildMediaFolder(
				settings?.downloadFolder || "music/",
				{
					dir: request.resolverData.playlistName,
					genre: album.genre,
					year: album.year || new Date().getFullYear(),
					artist,
					first_artist: track.artists?.[0]?.name,
					album: album.title,
				},
			);
			const entity = {
				source: "yandex",
				id: trackId,
				pageUrl: request.pageUrl,
				title: track.title || "Track",
				author: artist,
				outputFolder: folder,
				numberingTracks: settings?.numberingTracks === true &&
					String(request.resolverData.playlistName || "").startsWith("album/"),
				items: [],
			};
			const item = {
				id: trackId,
				kind: "audio",
				index:
					Number(album.trackPosition?.index) > 0
						? Number(album.trackPosition.index) - 1
						: null,
				metadata,
				coverUrl: inputData.coverUrl,
				requireCover: false,
				representations: [
					{
						id: request.formatId,
						kind: "audio",
						role: "audio",
						url: inputData.download,
						container: inputData.codec,
						mime:
							inputData.codec === "flac"
								? "audio/flac"
								: "audio/mpeg",
						hasAudio: true,
						hasVideo: false,
					},
				],
			};
			entity.items.push(item);
			return globalThis.appYaCore.downloadPlanner.plan({ entity, item });
		},
	};

	globalThis.appYaCore.sources.get("yandex").resolveRequest = (
		request,
		tabId,
		settings,
	) => yandexResolver.resolveRequest(request, tabId, settings);

	if (globalThis.messageRouter?.register) {
		const router = globalThis.messageRouter;
		router.PAGE_SCRIPTS = YANDEX_PAGE_SCRIPTS;

		router.register("inject_parser", (_msg, sender, sendResponse) => {
			sendResponse({
				success: true,
				message: "modular parser OK",
				tabId: sender?.tab?.id,
			});
			if (!sender?.tab?.id || !chrome.scripting) return true;
			chrome.storage.local
				.get("app_setting")
				.then((store) => {
					chrome.scripting
						.executeScript({
							target: { tabId: sender.tab.id },
							files: YANDEX_PAGE_SCRIPTS,
							world: "MAIN",
						})
						.then(() => {
							chrome.scripting
								.executeScript({
									target: { tabId: sender.tab.id },
									func: (settings) => {
										if (
											typeof appYa !== "undefined" &&
											typeof appYa.init === "function"
										) {
											appYa.init(settings);
										}
									},
									args: [store.app_setting || null],
									world: "MAIN",
								})
								.catch(console.error);
						})
						.catch(console.error);
				})
				.catch(console.error);
			return true;
		});
	}
})();
