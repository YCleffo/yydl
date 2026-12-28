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
	function isNativeSoundSettingsButton(btn) {
		if (!btn || (btn.nodeType !== undefined && btn.nodeType !== 1))
			return false;
		if (
			btn.dataset?.appyaVibeAction === "equalizer" ||
			btn.classList?.contains?.("yandex-vibe-equalizer-button") ||
			btn.getAttribute?.("data-appya-vibe-action") === "equalizer" ||
			btn.dataset?.appyaDownload
		)
			return false;
		const cls = String(btn.className || "");
		if (
			cls.includes(
				"PlayerBarDesktopWithBackgroundProgressBar_settingsButton",
			)
		)
			return true;
		const label = String(btn.getAttribute?.("aria-label") || "");
		if (label === "Настройки звука") return true;
		const parent = btn.closest?.('[class*="PlayerBarDesktop"]');
		if (
			parent &&
			(label === "Настройки" ||
				cls.includes("settingsButton") ||
				cls.includes("SettingsButton"))
		)
			return true;
		return false;
	}

	function findNativeSoundSettingsButton() {
		if (typeof document === "undefined") return null;
		const candidates = [
			document.querySelector(
				'button[class*="PlayerBarDesktopWithBackgroundProgressBar_settingsButton"]',
			),
			...Array.from(
				document.querySelectorAll?.(
					'[class*="PlayerBarDesktop"] button',
				) || [],
			),
			document.querySelector('button[aria-label="Настройки звука"]'),
		];
		for (const btn of candidates) {
			if (btn && isNativeSoundSettingsButton(btn)) return btn;
		}
		return null;
	}

	const playerSelector = [
		'section[aria-label="Плеер"]',
		'[class*="PlayerBarDesktop_root__"]',
		'[class*="PlayerBarDesktopWithBackgroundProgressBar_root__"]',
		'[class*="PlayerBar_root__"]',
		'[class*="BaseSonataControlsDesktop_root__"]',
		'[class*="VibePlayerControls_root__"]', '[class*="VibePlayerBar_root__"]',
		'[class*="VibePage_player__"]',
		'[class*="FullscreenPlayer_root__"]',
		'[class*="SonataFullscreenControlsDesktop_root__"]',
	].join(", ");
	const selectors = {
		previous: 'button[data-test-id="PREVIOUS_TRACK_BUTTON"], button[aria-label="Предыдущая песня"]',
		next: 'button[data-test-id="NEXT_TRACK_BUTTON"], button[aria-label="Следующая песня"]',
		pause: 'button[data-test-id="PAUSE_BUTTON"], button[aria-label="Пауза"]',
		play: 'button[data-test-id="PLAY_BUTTON"], button[aria-label="Воспроизведение"]',
	};
	const controls = Object.values(selectors).join(", ");

	function findControls(doc) {
		// Track rows have their own play buttons. Only use the active player's controls.
		for (const bar of doc.querySelectorAll?.(playerSelector) || []) {
			if (bar.closest?.('[hidden], [aria-hidden="true"]') || findTrackRow(bar)) continue;
			const pause = bar.querySelector(selectors.pause);
			const toggle = pause || bar.querySelector(selectors.play);
			if (toggle && !findTrackRow(toggle)) {
				const dislike = bar.querySelector('[aria-label="Не нравится"]:not([aria-pressed="true"])');
				return {
					bar, dislike, previous: bar.querySelector(selectors.previous),
					toggle,
					next: bar.querySelector(selectors.next),
					playing: Boolean(pause),
				};
			}
		}
		return null;
	}

	function enabled(button) {
		return Boolean(button && !button.disabled && button.getAttribute?.("aria-disabled") !== "true");
	}

	// Each JS world keeps one playback snapshot per document. Page-only metadata
	// can enrich the snapshot without exposing the audio URL to the isolated world.
	const players = new WeakMap();
	function playback(doc) {
		if (players.has(doc)) return players.get(doc);
		let value = { id: null, position: 0, paused: true, revision: 0 };
		function update(id, position, paused) {
			id = trackId(id);
			const change = id !== value.id;
			position = Number.isFinite(position) ? Math.max(0, position) : change ? 0 : value.position;
			paused = paused ?? (change ? true : value.paused);
			if (change || position !== value.position || paused !== value.paused)
				value = { id, position, paused, revision: value.revision + 1 };
			return value;
		}
		const player = {
			update,
			get current() { return value; },
			read(fallback = value.id) {
				const media = doc.querySelector?.("audio") || doc.querySelector?.("video");
				return update(playingTrackId(doc) || fallback, media?.currentTime, media?.paused);
			},
		};
		players.set(doc, player);
		return player;
	}

	const dom = Object.freeze({ playback, trackLinkId, findNativeSoundSettingsButton, playerSelector, findControls, controls, enabled, findTrackRow, rowTrackId, playingTrackId, menuTrackTarget });
	if (typeof module !== "undefined" && module.exports) module.exports = dom;
	else globalThis.appYaYandexDom = dom;
})();
