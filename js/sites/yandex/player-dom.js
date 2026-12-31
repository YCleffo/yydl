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
		'[data-test-id="PLAYERBAR_DESKTOP"]',
		'[data-test-id="VIBE_PLAYERBAR"]',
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

	// The transport and root store can sit in separate React providers.
	// Read only the live transport. Never copy the queue or resolve audio URLs.
	function soundPlayer(doc) {
		for (const node of doc.querySelectorAll?.(playerSelector + ", body > div, main") || []) {
			for (let fiber = currentFiber(node[fiberKey(node)]); fiber; fiber = fiber.return) {
				const direct = fiber.memoizedProps?.value?.state?.currentMediaPlayer?.value;
				if (direct?.firstMediaPlayer) return direct;
				for (let ctx = fiber.dependencies?.firstContext; ctx; ctx = ctx.next) {
					const deck = ctx.memoizedValue?.state?.currentMediaPlayer?.value;
					if (deck?.firstMediaPlayer) return deck;
				}
			}
		}
		return null;
	}

	function fromPlayerRoot(doc, read) {
		const fromRoot = root => root?.isRootModel && read(root);
		function fromNode(node) {
			for (let fiber = currentFiber(node[fiberKey(node)]); fiber; fiber = fiber.return) {
				const props = fiber.memoizedProps;
				const entity = props?.entityMeta || props?.track;
				const value = fromRoot(props?.value) || fromRoot(entity?.$treenode?.root?.storedValue);
				if (value) return value;
				for (let ctx = fiber.dependencies?.firstContext; ctx; ctx = ctx.next) {
					const nested = fromRoot(ctx.memoizedValue);
					if (nested) return nested;
				}
			}
		}
		const main = doc?.querySelector?.("main");
		const direct = main && fromNode(main);
		if (direct) return direct;
		for (const node of doc?.querySelectorAll?.(playerSelector + ", body > div, main") || []) {
			if (node === main) continue;
			const value = fromNode(node);
			if (value) return value;
		}
		return null;
	}

	function qualityModal(doc) {
		return fromPlayerRoot(doc, root => typeof root.quality?.modal?.open === "function" && root.quality.modal);
	}

	// The redesigned Wave puts reset inside a lazily mounted menu. Both
	// variants pass the action to the badge component, above its host div.
	function stationReset(badge) {
		const host = currentFiber(badge?.[fiberKey(badge)]);
		for (let fiber = host?.return; fiber && !fiber.stateNode; fiber = fiber.return) {
			const props = fiber.memoizedProps;
			if (typeof props?.isResetAvailable !== "boolean") continue;
			if (!props.context || props.isHidden) return null;
			if (!props.isResetAvailable) {
				// The session can still say "Моя волна" while the current
				// station has its own seeds. Never restart a plain Wave.
				let selected = false;
				for (let ctx = fiber.dependencies?.firstContext; ctx; ctx = ctx.next) {
					const model = ctx.memoizedValue;
					if (!model?.isRootModel || !model.sonataState?.isVibeContext) continue;
					selected = model.vibe?.meta?.seeds?.some?.(seed => seed && seed !== "user:onyourwave");
					break;
				}
				if (!selected) return null;
			}
			const reset = props.onReset ?? props.onClick;
			return typeof reset === "function" ? reset : null;
		}
		return null;
	}

	// The Swiper slide wraps WheelDesktopItem. Its position is repeated for
	// short wheels, so use the actual item id rather than a slide index.
	function stationItem(slide) {
		let fiber = currentFiber(slide?.[fiberKey(slide)]);
		for (let depth = 0; fiber && depth < 8; depth++, fiber = fiber.child) {
			const props = fiber.memoizedProps;
			const item = props?.item || props?.children?.props?.item;
			if (item?.id != null || item?.type) return item;
		}
		return null;
	}

	function stationImage(uri) {
		if (typeof uri !== "string") return "";
		const path = uri.replace(/^(?:https?:)?\/\//i, "").replace("%%", "100x100");
		return /^[\w.-]+\.[a-z]{2,}\//i.test(path) ? "https://" + path : "";
	}

	function stationItems(items) {
		const result = [], seen = new Set();
		for (const [index, item] of items.entries()) {
			if (!item?.data || item.isDisabled || item.type !== "WAVE") continue;
			// The resource returns data.wave.name, the wheel stores data.title.
			// Only the outer description is visible, data.description is for alt text.
			const { data, type } = item;
			const entity = data.wave || data;
			const name = entity.title || entity.name;
			if (!name) continue;
			const description = item.style === "CONTROL_ACCENT" ? "" : item.description;
			const title = [description, name].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
			const key = title.toLowerCase().replace(/[\s\-_.,!?:;]+/g, " ").trim();
			if (!key || seen.has(key)) continue;
			seen.add(key);
			const seeds = entity.seeds?.slice() || [];
			const artist = /^artist:/i.test(seeds[0]) || /^(?:в стиле артиста|in the style of)/i.test(title);
			const image = stationImage(data.agent?.cover?.uri || entity.coverUri || entity.cover?.uri);
			result.push({ key, id: item.id == null ? null : String(item.id), index, type, title, artist, image, seeds });
		}
		return result;
	}

	async function loadCatalog(catalog, resource, context) {
		try {
			const response = await resource.wheelNew({ context, feedbacks: [] });
			catalog.items = stationItems(response.items);
		} catch {
			// The native wheel may still become available later.
		} finally {
			catalog.loading = false;
		}
	}

	const catalogs = new WeakMap();
	function stationCatalog(doc, refresh = false) {
		const root = fromPlayerRoot(doc, model => model.wheel && model);
		if (!root) return null;
		const { wheel } = root;
		if (wheel.items?.length) return { items: stationItems(wheel.items), loading: !!wheel.isLoading };
		if (wheel.isLoading) return { items: [], loading: true };
		const cached = catalogs.get(wheel);
		if (cached && (!refresh || cached.loading)) return cached;

		// wheel.getData also flushes pending feedback and resets activeIndex.
		// Use only the client's catalog resource, with an isolated result. Never
		// navigate, edit the native wheel or send its pending events on a read.
		const resource = (wheel.$treenode || root.$treenode)?.root?.environment?.wheelResource;
		if (typeof resource?.wheelNew !== "function" ||
			root.experiments?.checkExperiment?.("WebNextProductWithoutRecommendation", "on")) return null;
		const state = root.sonataState;
		const seeds = (state?.isVibeContext || state?.contextType === "vibe") && root.vibe?.meta?.seeds;
		const context = seeds?.length ? { type: "WAVE", data: { seeds: seeds.slice() } } : { type: "EMPTY" };
		const catalog = { items: [], loading: true };
		catalogs.set(wheel, catalog);
		void loadCatalog(catalog, resource, context);
		return catalog;
	}

	const dom = Object.freeze({ qualityModal, stationCatalog, stationReset, stationItem, soundPlayer, playback, trackLinkId, findNativeSoundSettingsButton, playerSelector, findControls, controls, enabled, findTrackRow, rowTrackId, playingTrackId, menuTrackTarget });
	if (typeof module !== "undefined" && module.exports) module.exports = dom;
	else globalThis.appYaYandexDom = dom;
})();
