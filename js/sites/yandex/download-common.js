// Canonical Yandex download rules shared by the extension and AppYa Desktop.
(() => {
	const trackId = (value) => {
		const id = String(value ?? "").trim();
		return /^\d+$/.test(id) ? id : null;
	};
	const rowSelectors = ["CommonTrack_root__", "HorizontalCardContainer_root__",
		"TrackCard_root__", "TrackPlaylist_root__", "TrackAlbum_root__", "TrackRow_root__"]
		.map((name) => `[class*="${name}"]`).join(", ");
	const findTrackRow = (node) => node?.closest?.(rowSelectors) || node?.closest?.("[data-track-id]") || null;
	const trackLinkId = (link) => trackId((link?.getAttribute?.("href") || link?.href || "")
		.match(/\/track\/(\d+)(?=[/?#]|$)/)?.[1]);
	const fiberKey = (node) =>
		Object.keys(node || {}).find((name) => name.startsWith("__reactFiber$"));
	function currentFiber(fiber) {
		if (!fiber) return null;
		let root = fiber;
		while (root?.return) root = root.return;
		if (fiber.alternate && root?.alternate && root.stateNode?.current === root.alternate)
			return fiber.alternate;
		return fiber;
	}
	function propsTrackId(props, { includeEntityMeta = false } = {}) {
		const candidates = includeEntityMeta
			? [props?.entityMeta, props?.track, props?.trackId]
			: [props?.track, props?.trackId];
		for (const value of candidates) {
			const id = trackId(value && typeof value === "object" ? value.id : value);
			if (id) return id;
		}
		return null;
	}
	function ancestorTrackId(node, options = {}, maxDepth = 12) {
		const key = fiberKey(node);
		if (!key) return null;
		let fiber = currentFiber(node[key]);
		for (let depth = 0; fiber && depth < maxDepth; depth++, fiber = fiber.return) {
			const host = fiber.stateNode;
			if (host?.nodeType === 1 && host !== node && !node.contains?.(host)) break;
			const id = propsTrackId(fiber.memoizedProps, options);
			if (id) return id;
		}
		return null;
	}
	function descendantTrackId(node, options = {}) {
		const key = fiberKey(node);
		if (!key) return null;
		const rootFiber = currentFiber(node[key]);
		if (!rootFiber?.child) return null;
		const stack = [[rootFiber.child, 0]];
		let visited = 0;
		while (stack.length && visited < 600) {
			const [fiber, depth] = stack.pop();
			visited++;
			const id = propsTrackId(fiber.memoizedProps, options);
			if (id) return id;
			if (depth >= 20) continue;
			if (fiber.sibling) stack.push([fiber.sibling, depth]);
			if (fiber.child) stack.push([fiber.child, depth + 1]);
		}
		return null;
	}
	function nativeRowTrackId(row) {
		// Some native cards render a title span instead of a track link, including offline cards.
		return ancestorTrackId(row);
	}
	function rowTrackId(row) {
		if (!row) return null;
		const marked = row?.querySelector?.("[data-track-id]");
		const link = row.querySelector?.('a[href*="/track/"]');
		return trackId(row.dataset?.trackId ?? row.getAttribute?.("data-track-id")) ||
			nativeRowTrackId(row) ||
			(!link || findTrackRow(link) === row ? trackLinkId(link) : null) ||
			(marked && findTrackRow(marked) === row
				? trackId(marked.dataset?.trackId ?? marked.getAttribute?.("data-track-id")) : null);
	}
	function playingTrackId(document) {
		const surfaces = ['[class*="PlayerBarDesktop"]', '[class*="VibePlayerBar"]',
			'section[class*="PlayerBar"]', '[class*="VibePage_player"]',
			'[class*="FullscreenPlayer"][class*="meta"]', '[class*="FullscreenPlayerDesktopControls"]'];
		for (const surface of surfaces) {
			const id = trackLinkId(document?.querySelector?.(`${surface} a[href*="/track/"]`));
			if (id) return id;
		}
		// Generative playback ("Моя волна") renders the player bar without a track link.
		// The player-bar React tree still receives the current entityMeta/track props.
		for (const surface of surfaces) {
			const node = document?.querySelector?.(surface);
			if (!node) continue;
			const id = ancestorTrackId(node, { includeEntityMeta: true }, 8) ||
				descendantTrackId(node, { includeEntityMeta: true });
			if (id) return id;
		}
		return null;
	}
	function menuTrackTarget(menu, document, getPlaying) {
		const triggerId = menu?.getAttribute?.("aria-labelledby");
		let trigger = triggerId ? document.getElementById(triggerId) : null;
		if (!trigger && menu?.id) {
			const escaped = globalThis.CSS?.escape?.(menu.id);
			if (escaped || /^[\w:-]+$/.test(menu.id))
				trigger = document.querySelector(`[aria-controls="${escaped || menu.id}"]`);
		}
		if (!trigger?.closest || trigger.isConnected === false) return null;
		const row = findTrackRow(trigger);
		if (row) return { type: "track", trackId: rowTrackId(row), trigger };
		const player = ['[class*="PlayerBarDesktop"]', '[class*="VibePlayerBar"]',
			'section[class*="PlayerBar"]', '[class*="VibePage_player"]',
			'[class*="FullscreenPlayer"]'].some((selector) => trigger.closest(selector));
		return player
			? { type: "player", trackId: trackId(getPlaying()), trigger }
			: { type: "other", trigger };
	}
	function collectionRoute(pathname) {
		const album = pathname?.match(/^\/album\/(\d+)(?:\/|$)/);
		if (album) return { type: "album", id: album[1] };
		const playlist = pathname?.match(/^\/(?:users\/([^/]+)\/)?playlists?\/(\d+)(?:\/|$)/);
		if (!playlist) return null;
		return { type: "playlist", id: playlist[2], owner: playlist[1] };
	}
	function buttonState(job) {
		if (!job) return "idle";
		const state = job.state || job.status;
		if (state === "completed") return "success";
		if (["failed", "cancelled", "interrupted", "completed_with_errors"].includes(state)) return "error";
		if (["saving", "processing"].includes(state) || ["saving", "waiting_network"].includes(job.phase)) return "pending";
		return Number(job.bytesReceived) > 0 ? "loading" : "pending";
	}
	function responseTrack(data, id) {
		return Array.isArray(data?.result)
			? data.result.find((item) => trackId(item?.id) === trackId(id)) || null
			: null;
	}
	function responseMedia(data) {
		const result = data?.result;
		const media = result?.downloadInfo;
		if (media?.preview || result?.preview) {
			throw Object.assign(new Error("Трек доступен только в превью. Проверьте подписку на Яндекс Музыку."),
				{ code: "TRACK_PREVIEW_ONLY" });
		}
		if (typeof media?.url !== "string" || !media.url) {
			throw Object.assign(new Error("Яндекс Музыка не вернула ссылку на этот трек."),
				{ code: "TRACK_UNAVAILABLE" });
		}
		return media;
	}
	function audioQuality(value) {
		const key = String(value || "").toLowerCase();
		if (key === "high" || key === "nq") return "nq";
		if (key === "standard" || key === "lq") return "lq";
		return "lossless";
	}
	function trackMetadata(track) {
		const album = track?.albums?.[0] || {};
		return {
			title: track?.title,
			artist: (track?.artists || []).map((artist) => artist.name).filter(Boolean).join(", "),
			album: album.title,
			year: album.year,
			genre: album.genre,
			trackNumber: album.trackPosition?.index,
			trackTotal: album.trackCount,
		};
	}
	function coverUrl(value, size = 400) {
		if (typeof value !== "string" || !value || value.length > 2048) return "";
		const px = /^\d{2,4}$/.test(String(size)) ? size : 400;
		const raw = value.replace("%%", px + "x" + px);
		try {
			const url = new URL(raw.includes("://") ? raw : "https://" + raw);
			if (url.protocol !== "https:" || url.username || url.password || url.port ||
				!/(^|\.)(avatars\.yandex\.net|avatars\.mds\.yandex\.net|storage\.yandex\.net|music\.yandex\.net)$/.test(url.hostname)) return "";
			return url.href;
		} catch {
			return "";
		}
	}
	const rules = Object.freeze({ trackId, findTrackRow, rowTrackId, playingTrackId, menuTrackTarget, buttonState,
		collectionRoute, responseTrack, responseMedia, audioQuality, trackMetadata, coverUrl });
	if (typeof module !== "undefined" && module.exports) module.exports = rules;
	else globalThis.appYaYandexDownload = rules;
})();
