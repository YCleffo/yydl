// Track identity from native player surfaces and virtualized rows.
(() => {
	const { trackId } = typeof module !== "undefined" && module.exports
		? require("./download-common.js") : globalThis.appYaYandexDownload;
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
	const dom = Object.freeze({ findTrackRow, rowTrackId, playingTrackId, menuTrackTarget });
	if (typeof module !== "undefined" && module.exports) module.exports = dom;
	else globalThis.appYaYandexDom = dom;
})();
