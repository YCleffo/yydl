"use strict";

(() => {
	function createYandexPlayerUI(appYa) {
		const playerDom = globalThis.appYaYandexDom;
		const { getCurrentlyPlayingTrackId, getCurrentCollectionInfo,
			renderTrackDownloadButton, showDownloadNotice } = appYa;

		function observePlayback(onTrackChange) {
			if (typeof HTMLMediaElement === "undefined") return;
			const proto = HTMLMediaElement.prototype;
			if (proto.originalPlay) return;
			const watched = new WeakSet();
			let lastSource = "";
			const update = (media) => {
				const source = media.currentSrc || media.src;
				if (!source || source === lastSource) return;
				const id = source.match(/\.(\d+)\/(?:aac|mp3|mp4|flac|m4a)\b/)?.[1];
				if (!id) return;
				lastSource = source;
				onTrackChange(id, source, media);
			};
			proto.originalPlay = proto.play;
			proto.play = function (...args) {
				if (!watched.has(this)) {
					watched.add(this);
					for (const event of ["play", "playing", "loadstart"]) {
						this.addEventListener(event, () => update(this));
					}
					this.addEventListener("timeupdate", () => {
						if (!getCurrentlyPlayingTrackId()) update(this);
					});
				}
				update(this);
				appYa.equalizer?.connectMediaElement?.(this);
				return proto.originalPlay.apply(this, args);
			};
		}

		function createDownloadButton(trackId, downloadType, ariaLabel) {
			const defaultLabels = {
				player: "Скачать текущий трек",
				"vibe-player": "Скачать текущий трек",
				"fullscreen-player": "Скачать текущий трек",
				album: "Скачать альбом",
				playlist: "Скачать плейлист",
			};
			const label = ariaLabel || defaultLabels[downloadType] || "Скачать трек как файл";
			const btn = globalThis.appYaCore.createActionButton({
				downloadType,
				className: "yyidl-download-button",
				ariaLabel: label,
				title: label,
				icons: appYa.icons,
			});
			if (trackId) btn.dataset.appyaTrackId = trackId;

			btn.addEventListener("click", async (event) => {
				event.preventDefault();
				event.stopPropagation();
				const collection = downloadType === "album" || downloadType === "playlist";
				const id = downloadType === "track" ? playerDom.rowTrackId(playerDom.findTrackRow(btn))
					: collection ? null : getCurrentlyPlayingTrackId();
				if (id && btn.dataset.appyaTrackId !== String(id)) {
					btn.dataset.appyaTrackId = String(id);
					renderTrackDownloadButton(btn);
				}
				if (btn.disabled || btn.getAttribute("aria-busy") === "true") return;

				try {
					if (collection) {
						const info = getCurrentCollectionInfo();
						if (info?.type !== downloadType) throw new Error("Не удалось определить коллекцию.");
						await appYa.requestCollectionDownload(info, btn);
						return;
					}
					if (!id) throw new Error("Не удалось определить трек.");
					await appYa.downloadTrackById(String(id), btn);
				} catch (error) {
					showDownloadNotice(error.message);
				}
			});
			return btn;
		}

		function applyNativeButtonClasses(button, referenceButton, options = {}) {
			if (!button || !referenceButton || !referenceButton.classList) return;

			let surface = "track";
			let extraClass = "";
			if (typeof options === "string") {
				if (options.startsWith("yandex-") || options.startsWith("appYa-")) {
					extraClass = options;
					if (options.includes("track")) surface = "track";
					else if (options.includes("player")) surface = "player";
					else if (options.includes("vibe")) surface = "vibe";
					else if (options.includes("fullscreen")) surface = "fullscreen";
					else if (options.includes("collection")) surface = "collection";
				} else {
					surface = options;
				}
			} else if (options && typeof options === "object") {
				surface = options.surface || "track";
				extraClass = options.extraClass || "";
			}

			const ownClasses = Array.from(button.classList).filter(
				(c) =>
					c.startsWith("yyidl-") ||
					c.startsWith("yandex-") ||
					c.startsWith("appYa-"),
			);
			const classes = new Set();

			const RE_MOD =
				/_(visible|hidden|selected|active|pressed|disabled|checked|focused|important)(__|$)|-(visible|hidden|selected|active|pressed|disabled|checked|focused|important)/i;
			const RE_SEM =
				/trailerIcon|likeIcon|contextMenu|pinControl|menuControl|pinOrDonationControl|playControl|dislikeIcon|favoriteIcon|playQueueButton|likeButton|menuButton|moreButton|queueButton/;
			const RE_COL =
				/PageHeaderPlaylist_(pinControl|menuControl)|PageHeaderAlbumControls_(pin|menu)/;

			referenceButton.classList.forEach((cls) => {
				if (
					!cls ||
					cls === "undefined" ||
					cls === "null" ||
					cls.startsWith("yyidl-") ||
					cls.startsWith("yandex-") ||
					cls.startsWith("appYa-")
				)
					return;
				if (RE_MOD.test(cls) || RE_SEM.test(cls)) return;
				if (
					surface === "track" &&
					cls.startsWith("CommonControlsBar_") &&
					!cls.startsWith("CommonControlsBar_item__")
				)
					return;
				if (surface === "collection" && RE_COL.test(cls)) return;
				classes.add(cls);
			});

			ownClasses.forEach((cls) => classes.add(cls));

			const s = surface?.replace(/-player$/, "");
			if (["track", "player", "vibe", "fullscreen", "collection"].includes(s))
				classes.add(`yandex-${s}-download-button`);
			if (extraClass) classes.add(extraClass);
			const nextClassName = [...classes].join(" ");
			if (button.className !== nextClassName) button.className = nextClassName;
		}

		function syncPlayerControl({
			container,
			surface,
			selector,
			refBtn,
			insert,
		}) {
			if (!container) return null;
			const currentId = getCurrentlyPlayingTrackId();

			const surfaceKey = surface?.replace(/-player$/, "") || surface;
			let btn = container.querySelector(selector);
			if (btn) {
				if (btn.dataset.appyaTrackId !== String(currentId || "")) {
					btn.dataset.appyaTrackId = String(currentId || "");
				}
				if (refBtn) {
					applyNativeButtonClasses(btn, refBtn, {
						surface: surfaceKey,
					});
				}
				renderTrackDownloadButton(btn);
				return btn;
			}

			btn = createDownloadButton(currentId, surface, "Скачать текущий трек");
			if (refBtn) {
				applyNativeButtonClasses(btn, refBtn, {
					surface: surfaceKey,
				});
			}
			btn.classList.add(`yandex-${surfaceKey}-download-button`);
			if (typeof insert === "function") insert(btn, container);
			else container.appendChild(btn);
			renderTrackDownloadButton(btn);
			return btn;
		}

		// Virtual lists replace only a few entries per scroll event. Do not
		// read every row or re-open the player/search integrations for these.
		const playlistLists = '[class*="ContextMenuPlaylistsList_"], [class*="ContextMenuAddTracksToPlaylistItem_virtualPlaylistList__"], [class*="PlaylistSelectionMenuContent_menuItems__"]';
		const clocks = '[class*="TimecodeTooltip_timecode__"], [class*="TimecodeGroup_timecode__"], [class*="VibePlayerbarTimecodeWithOverlay_timecode__"]';
		function syncListChanges(records) {
			const rows = new Set();
			for (const { target, addedNodes, removedNodes } of records) {
				if (target.closest?.(playlistLists) || target.closest?.(clocks)) continue;
				if (target.closest?.('[class*="WheelDesktop_wrapper__"], [class*="WheelDesktop_slide__"]')) continue;
				const row = playerDom.findTrackRow(target);
				if (row && !target.closest?.('[role="menu"]')) {
					rows.add(row);
					continue;
				}
				for (const nodes of [addedNodes, removedNodes]) {
					for (const node of nodes) {
						if (node.nodeType !== 1) return false;
						if (node.matches(playlistLists)) continue;
						// Only accept a native row or a virtual row wrapper.
						// A larger subtree could also contain a new page or player.
						if (playerDom.findTrackRow(node) !== node &&
							!(node.hasAttribute("data-index") || node.hasAttribute("data-item-index") ||
								node.matches('[class*="PlaylistPageDnDItemWrapper_root__"], [class*="PlayQueueDnDTrackWrapper_root__"]')))
							return false;
						if (nodes === addedNodes) rows.add(node);
					}
				}
			}
			for (const row of rows) if (row.isConnected) syncTrackRows(row);
			return true;
		}

		function syncTrackRows(container = document) {
			if (!container || typeof container.querySelectorAll !== "function")
				return;

			const controlBars = container.querySelectorAll(
				'[class*="CommonControlsBar_controls__"], [class*="TrackPlaylist_controlsBarCell__"], [class*="TrackAlbum_controlsBarCell__"], [class*="controlsBarCell"]',
			);

			controlBars.forEach((controlsBar) => {
				const trackRow = playerDom.findTrackRow(controlsBar);

				if (!trackRow) return;
				const offlineWrapper = controlsBar.querySelector('[class*="CommonControlsBar_downloadIcon__"]');
				const offlineSprite = offlineWrapper?.querySelector("svg use");
				const offlineRef = offlineSprite?.getAttribute("href") || offlineSprite?.getAttribute("xlink:href");
				const offlineIcon = offlineRef?.endsWith("#downloaded_xxs") ? offlineSprite.parentElement : null;
				if (offlineIcon && offlineIcon.getAttribute("aria-label") !== "Офлайн-копия в Яндекс Музыке") {
					offlineIcon.setAttribute("aria-label", "Офлайн-копия в Яндекс Музыке");
					offlineIcon.parentElement?.setAttribute("title", "Офлайн-копия в Яндекс Музыке. Это не сохранённый аудиофайл.");
				}
				const trackId = playerDom.rowTrackId(trackRow);
				if (!trackId) {
					controlsBar.querySelector('[data-appya-download="track"]')?.remove();
					return;
				}

				const refBtn =
					controlsBar.querySelector(
						'button[aria-label*="трейлер" i], button[aria-label*="Трейлер"]',
					) ||
					controlsBar.querySelector(
						'button[aria-label*="Нравится" i], button[aria-label*="нравится" i]',
					) ||
					controlsBar.querySelector("button:not([data-appya-download])");

				let existingBtn = controlsBar.querySelector(
					'[data-appya-download="track"]',
				);

				if (existingBtn) {
					if (existingBtn.dataset.appyaTrackId !== trackId) {
						existingBtn.dataset.appyaTrackId = trackId;
						renderTrackDownloadButton(existingBtn);
					}
					if (refBtn) {
						applyNativeButtonClasses(existingBtn, refBtn, {
							surface: "track",
						});
					}
					renderTrackDownloadButton(existingBtn);
					return;
				}

				const btn = createDownloadButton(trackId, "track");
				renderTrackDownloadButton(btn);

				if (refBtn) {
					applyNativeButtonClasses(btn, refBtn, {
						surface: "track",
					});
				} else {
					btn.classList.add("yandex-track-download-button");
				}

				const contextMenuWrapper =
					controlsBar.querySelector(
						'[class*="CommonControlsBar_contextMenuWrapper__"]',
					) ||
					controlsBar.querySelector('[class*="contextMenuWrapper"]') ||
					controlsBar.querySelector(
						'[class*="CommonControlsBar_item__"]:last-child',
					);

				if (
					contextMenuWrapper &&
					contextMenuWrapper.parentNode === controlsBar
				) {
					controlsBar.insertBefore(btn, contextMenuWrapper);
				} else {
					controlsBar.appendChild(btn);
				}
			});
		}

		function syncDesktopPlayer() {
			if (typeof document === "undefined") return;
			const metaContainer = document.querySelector(
				'[class*="PlayerBarDesktopWithBackgroundProgressBar_meta__"], [class*="PlayerBarDesktop_meta__"], section[class*="PlayerBarDesktop"] [class*="_meta__"]',
			);
			if (!metaContainer) return;
			const refBtn = metaContainer.querySelector(
				'button[aria-label*="Очередь" i], button[aria-label*="очередь" i], button[aria-label*="Настройки" i], button[aria-label*="настройки" i], button:not([data-appya-download]):not(.appYa-lyrics-trigger):not(:disabled)',
			);
			syncPlayerControl({
				container: metaContainer,
				surface: "player",
				selector: '[data-appya-download="player"]',
				refBtn,
				insert: (btn, c) =>
					c.firstChild
						? c.insertBefore(btn, c.firstChild)
						: c.appendChild(btn),
			});
		}

		function getVibeRecommendationIdentity(slide) {
			if (!slide) return null;
			const link = slide.querySelector?.("a[href]");
			const href = link?.getAttribute?.("href") || link?.href;
			if (href) {
				const clean = String(href).split(/[?#]/)[0];
				if (clean.startsWith("/")) return `href:${clean}`;
				try {
					const url = new URL(href, globalThis.location?.href);
					return `href:${url.pathname}`;
				} catch (_) {
					return `href:${clean}`;
				}
			}

			for (const name of [
				"data-track-id",
				"data-album-id",
				"data-playlist-id",
				"data-vibe-id",
				"data-entity-id",
				"data-card-id",
				"data-id",
			]) {
				const value = slide.getAttribute?.(name) || slide.querySelector?.(`[${name}]`)?.getAttribute?.(name);
				if (value) return `${name === "data-id" ? name : name.slice(5, -3)}:${value}`;
			}

			const swiperIndex = slide.getAttribute?.("data-swiper-slide-index") ?? slide.dataset?.swiperSlideIndex;
			if (swiperIndex !== null && swiperIndex !== undefined)
				return `swiper:${swiperIndex}`;

			const ariaLabel = (slide.getAttribute?.("aria-label") ||
				slide.querySelector?.("[aria-label]")?.getAttribute?.("aria-label"))?.trim();
			if (ariaLabel) return `aria:${ariaLabel}`;

			const text = slide.textContent?.trim().replace(/\s+/g, " ");
			return text ? `text:${text}` : null;
		}

		const wheelSelector = '[class*="VibePage_wheel__"], [class*="WheelDesktop_root__"]';
		const slides = '[class*="WheelDesktop_slide__"], .swiper-slide';
		function wheelRoot() {
			const page = document.querySelector('[class*="VibePage_root__"]');
			return page?.querySelector(wheelSelector) || document.querySelector('[class*="VibePage_wheel__"]') ||
				(appYa.desktop ? document.querySelector('[class*="WheelDesktop_root__"]') : null);
		}

		function pauseWheel(node) {
			const swiper = node?.swiper;
			if (!swiper || swiper.destroyed || node.__appYaDisabledSwiper === swiper) return;
			swiper.autoplay?.stop?.();
			swiper.mousewheel?.disable?.();
			swiper.keyboard?.disable?.();
			swiper.allowTouchMove = false;
			swiper.disable?.();
			node.__appYaDisabledSwiper = swiper;
		}

		function updateStationReset(badge) {
			const extra = badge.querySelector(".appya-station-reset");
			// Leave the inline and separate native controls in charge. A menu
			// item lives in a portal and is only present while the menu is open.
			const inline = badge.querySelector('button[class*="VibeResetButton_button__"], button[data-test-id="RESET_VIBE_CONTEXT_BUTTON"]:not([role="menuitem"])');
			if (inline || !playerDom.stationReset?.(badge)) {
				extra?.remove();
				return;
			}
			if (extra) return;
			const button = document.createElement("button");
			button.type = "button";
			button.className = "appya-station-reset";
			button.setAttribute("aria-label", "Сбросить станцию");
			button.innerHTML = '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
			button.addEventListener("click", event => {
				event.preventDefault();
				event.stopPropagation();
				// React may have reused the same node for a different station.
				if (button.isConnected) playerDom.stationReset(badge)?.();
			});
			badge.appendChild(button);
		}

		let stationBadge, stationObserver;
		const refreshStationReset = () => updateStationReset(stationBadge);
		function syncStationReset() {
			if (stationBadge?.isConnected) return;
			stationBadge?.removeEventListener("pointerenter", refreshStationReset);
			stationObserver?.disconnect();
			stationObserver = null;
			stationBadge = document.querySelector('[class*="VibeResetButton_root__"]');
			if (!stationBadge) return;
			// React can reuse the entire badge and only change its text. Watch
			// that node alone, never the visualizer's constantly changing style.
			stationBadge.addEventListener("pointerenter", refreshStationReset);
			if (typeof MutationObserver === "function") {
				stationObserver = new MutationObserver(refreshStationReset);
				stationObserver.observe(stationBadge, { subtree: true, childList: true, characterData: true,
					attributes: true, attributeFilter: ["aria-hidden", "aria-label", "inert"] });
			}
			refreshStationReset();
		}

		function syncVibeRecommendationsGrid() {
			if (typeof document === "undefined") return;
			syncNavbarVibeRecsItem();
			syncStationReset();
			const grid = wheelRoot();
			if (!grid) return;
			const root = grid.querySelector('[class*="WheelDesktop_root__"]') || grid;
			if (!grid.classList.contains("yandex-vibe-grid")) grid.classList.add("yandex-vibe-grid");
			if (!root.classList.contains("yandex-vibe-native-scroll")) root.classList.add("yandex-vibe-native-scroll");
			pauseWheel(root);
			if (root !== grid) pauseWheel(grid);
		}

		function activateStation(root, slide, active) {
			const choose = () => {
				if (!active() || slide.isConnected === false) return false;
				const item = slide.querySelector('[class*="WheelItem_root__"]') ||
					slide.querySelector('a, button, [role="link"], [role="button"]') || slide;
				item.click?.();
				return true;
			};
			const swiper = root.swiper || root.querySelector('[class*="WheelDesktop_root__"]')?.swiper;
			const index = Number.parseInt(slide.getAttribute("data-swiper-slide-index"), 10);
			if (!swiper?.slideToLoop || swiper.destroyed || !Number.isInteger(index) ||
				!Number.isInteger(swiper.realIndex) || Math.abs(swiper.realIndex - index) < 3) return choose();

			// A distant native slide consumes the first click to centre itself.
			// Centre it once, then wait for the new React click handler.
			const resume = swiper.enabled === false;
			return (async () => {
				try {
					if (resume) swiper.enable?.();
					swiper.slideToLoop(index, 0);
					for (let i = 0; i < 18; i++) {
						await new Promise(resolve => window.requestAnimationFrame(resolve));
						if (!active() || swiper.destroyed || root.isConnected === false) return false;
						if (swiper.realIndex === index) {
							await new Promise(resolve => window.requestAnimationFrame(resolve));
							return choose();
						}
					}
					return false;
				} finally {
					if (resume && !swiper.destroyed) swiper.disable?.();
				}
			})();
		}

		function waveLink() {
			const group = document.querySelector('[class*="NavbarDesktop_navigationGroup__"]');
			return group?.querySelector('[data-test-id="NAVBAR_NAVIGATION_ITEM_HOME"]') ||
				group?.querySelector('a[href="/"], a[href="/home"]') ||
				group?.querySelector(".yandex-nav-vibe-recs")?.previousElementSibling?.querySelector('a, [role="link"]');
		}

		async function selectCatalogStation(station, active, visitWave) {
			if (!active()) return false;
			if ((!wheelRoot() || window.location?.hash === "#appya/stations") && !visitWave(waveLink())) return false;
			// The SPA may replace its content asynchronously. Resolve the
			// requested card against the new wheel, never by its old position.
			for (let attempt = 0; attempt < 50 && active(); attempt++) {
				const root = wheelRoot();
				if (root) {
					const { stations } = nativeStations(root);
					const match = (station.id && stations.find(item => item.id === station.id)) ||
						stations.find(item => item.key === station.key);
					if (match) return match.activate(active);
				}
				await new Promise(resolve => setTimeout(resolve, 100));
			}
			return false;
		}

		function nativeStations(root) {
			const stations = [];
			const seen = new Set();
			for (const slide of root.querySelectorAll(slides)) {
				if (slide.classList.contains("swiper-slide-duplicate") || slide.querySelector('[class*="Shimmer"]') ||
					slide.hasAttribute?.("inert")) continue;
				const item = playerDom.stationItem?.(slide);
				if (item?.isDisabled || (item?.type && item.type !== "WAVE")) continue;
				const parts = Array.from(slide.querySelectorAll('[class*="WheelItem_title__"], [class*="WheelItem_description__"]'),
					node => node.textContent?.trim()).filter(Boolean);
				const titleNode = !parts.length && slide.querySelector('[class*="Title"], [class*="text"], [class*="name"], p, span');
				const title = (parts.join(" ") || titleNode?.textContent || slide.textContent || "")
					.replace(/(в стиле артиста)(?=\S)/i, "$1 ").replace(/\s+/g, " ").trim();
				const key = title.toLowerCase().replace(/[\s\-_.,!?:;]+/g, " ").trim();
				if (!key || seen.has(key)) continue;
				const identity = getVibeRecommendationIdentity(slide);
				if (identity && seen.has(identity)) continue;
				seen.add(key);
				if (identity) seen.add(identity);
				const img = slide.querySelector("img");
				stations.push({
					key, title, id: item?.id == null ? null : String(item.id), image: img?.currentSrc || img?.src, index: stations.length,
					artist: /^(?:в стиле артиста|in the style of)/i.test(title),
					icon: img ? null : slide.querySelector("svg"),
					activate: (active = () => true) => activateStation(root, slide, active),
				});
			}
			return { root, stations };
		}

		function readStations(refresh = false, leavingWave = false) {
			const root = wheelRoot();
			if (root && !leavingWave) return nativeStations(root);
			// A station opened from the Wave may outlive the slides it came
			// from. Keep scalar identities and resolve the live slide on play.
			const cards = root && nativeStations(root).stations.map(({ id, key, title, image, artist, icon }) =>
				({ id, key, title, image, artist, icon: icon?.cloneNode?.(true) }));
			const items = cards?.length ? cards : playerDom.stationCatalog?.(document, refresh)?.items;
			const stations = (items || []).map((item, index) => ({
				...item, index,
				activate: (active = () => true, visitWave) => selectCatalogStation(item, active, visitWave),
			}));
			const canVisit = !stations.length && !["/", "/home"].includes(window.location?.pathname) && waveLink();
			return { root: null, stations, openWave: canVisit ? () => waveLink()?.click() : null };
		}

		let closeStations;
		function openVibeRadioModal() {
			if (typeof document === "undefined" || closeStations) return;
			closeStations = loadAppYaUI().openStations(readStations, (opened, close) => {
				closeStations = opened ? close : null;
				syncNavbarVibeRecsItem();
			});
		}

		function closeVibeRadioModal() {
			closeStations?.();
		}

		function toggleVibeRadioModal() {
			if (closeStations) closeVibeRadioModal();
			else openVibeRadioModal();
		}

		const collapsedSidebarSelector = '[class*="Navbar_root_collapsed__"]';
		let dismissSidebarTooltip = null;

		const createSidebarItem = (className, label, renderIcon, activate) => {
			const item = document.createElement("li");
			item.className = "appya-sidebar-item " + className;
			item.setAttribute("aria-current", "false");
			item.innerHTML = '<button type="button" class="appya-sidebar-button"><span class="appya-sidebar-icon" aria-hidden="true"></span><span class="appya-sidebar-label"></span></button>';

			const button = item.querySelector("button");
			button.setAttribute("aria-label", label);
			item.querySelector(".appya-sidebar-label").textContent = label;
			const iconAnchor = item.querySelector(".appya-sidebar-icon");
			renderIcon(iconAnchor);
			let hideTooltip = null;
			const show = () => {
				const navbar = item.closest(collapsedSidebarSelector);
				if (!navbar || !iconAnchor) return;
				dismissSidebarTooltip?.();
				const tooltip = document.createElement("div");
				tooltip.className = "appya-sidebar-tooltip";
				tooltip.setAttribute("role", "tooltip");
				tooltip.textContent = label;
				document.body.appendChild(tooltip);

				const rect = iconAnchor.getBoundingClientRect();
				const { width, height } = tooltip.getBoundingClientRect();
				// Native navigation anchors its tooltip to the icon with an 8px gap.
				const gap = 8;
				const vw = window.innerWidth;
				const vh = window.innerHeight;
				const left = rect.right + gap + width <= vw - gap
					? rect.right + gap : Math.max(gap, rect.left - gap - width);
				const top = Math.max(gap, Math.min(
					rect.top + (rect.height - height) / 2, vh - height - gap,
				));
				tooltip.style.left = Math.round(left) + "px";
				tooltip.style.top = Math.round(top) + "px";

				const onKey = (event) => { if (event.key === "Escape") hide(); };
				const observer = typeof MutationObserver === "function"
					? new MutationObserver(() => {
						if (!item.closest(collapsedSidebarSelector)) hide();
					}) : null;
				observer?.observe(navbar, {
					attributes: true, attributeFilter: ["class"],
				});
				window.addEventListener?.("scroll", hide, true);
				window.addEventListener?.("resize", hide);
				window.addEventListener?.("keydown", onKey);
				function hide() {
					observer?.disconnect();
					tooltip.remove();
					window.removeEventListener?.("scroll", hide, true);
					window.removeEventListener?.("resize", hide);
					window.removeEventListener?.("keydown", onKey);
					hideTooltip = null;
					if (dismissSidebarTooltip === hide) dismissSidebarTooltip = null;
				}
				dismissSidebarTooltip = hideTooltip = hide;
			};
			button?.addEventListener("mouseenter", () => {
				if (!item.closest(collapsedSidebarSelector)) return;
				dismissSidebarTooltip?.();
				const timer = setTimeout(() => {
					hideTooltip = dismissSidebarTooltip = null;
					if (item.isConnected !== false) show();
				}, 200);
				dismissSidebarTooltip = hideTooltip = () => {
					clearTimeout(timer);
					dismissSidebarTooltip = hideTooltip = null;
				};
			});
			button?.addEventListener("mouseleave", () => hideTooltip?.());
			button?.addEventListener("focus", () => {
				if (button.matches(":focus-visible")) show();
			});
			button?.addEventListener("blur", () => hideTooltip?.());
			item.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				dismissSidebarTooltip?.();
				return activate();
			});
			return item;
		};

		const renderRecommendationsIcon = (anchor) => {
			anchor.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">' +
				'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/>' +
				'<rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
		};

		function syncNavbarVibeRecsItem() {
			if (typeof document === "undefined") return;
			const navGroup = document.querySelector(
				'[class*="NavbarDesktop_navigationGroup__"]',
			);
			if (!navGroup) return;

			let recsNavItem = navGroup.querySelector(".yandex-nav-vibe-recs");
			const items = Array.from(navGroup.children);
			const vibeNavItem =
				items.find((li) => {
					if (li.classList.contains("yandex-nav-vibe-recs") || li.classList.contains("appYa-nav-settings")) return false;
					const text = li.textContent?.trim().toLowerCase() || "";
					const hasIcon = Boolean(
						li.querySelector?.(
							'use[*|href*="navigationMyVibe"], use[*|href*="vibe"], svg[class*="vibe" i]',
						),
					);
					const href = li.querySelector?.("a")?.getAttribute?.("href");
					return (
						text.includes("моя волна") ||
						text.includes("my vibe") ||
						text.includes("главное") ||
						hasIcon ||
						href === "/" ||
						href === "/home"
					);
				}) ||
				items.find(
					(li) => !li.classList.contains("yandex-nav-vibe-recs") && !li.classList.contains("appYa-nav-settings"),
				) ||
				items[0];

			if (!recsNavItem && vibeNavItem) {
				recsNavItem = createSidebarItem("yandex-nav-vibe-recs", "Рекомендации", renderRecommendationsIcon, toggleVibeRadioModal);
				recsNavItem.setAttribute("data-appya-nav-recs", "true");
				vibeNavItem.parentNode.insertBefore(
					recsNavItem,
					vibeNavItem.nextSibling,
				);
			}

			if (recsNavItem && vibeNavItem && recsNavItem.previousElementSibling !== vibeNavItem) {
				vibeNavItem.parentNode.insertBefore(recsNavItem, vibeNavItem.nextSibling);
			}
			if (recsNavItem) {
				const isOpen = document.documentElement
					? document.documentElement.getAttribute("data-appya-page") === "stations"
					: Boolean(document.querySelector(".appya-stations-page"));
				if (isOpen) {
					recsNavItem.classList.add("yandex-nav-vibe-recs-active");
				} else {
					recsNavItem.classList.remove("yandex-nav-vibe-recs-active");
				}
				recsNavItem.setAttribute("aria-current", isOpen ? "page" : "false");
			}
		}

		// Let the native player bind its current track to the playlist action.
		// The similarly named VIBE_PAGE_CONTEXT_MENU controls the station, not the track.
		const vibeContextButtonSelector = 'button[data-test-id="VIBE_CONTEXT_MENU_BUTTON"]';
		const vibeContextMenuSelector = '[data-test-id="VIBE_CONTEXT_MENU"]';
		const addToPlaylistSelector = '[data-test-id="TRACK_CONTEXT_MENU_ADD_TO_PLAYLIST_BUTTON"]';
		const playlistPanelSelector = '[data-test-id="TRACK_SUBMENU"]';
		const playlistContainerSelector = '[role="dialog"], [role="menu"]';
		let activeVibePlaylistMenu = null;
		let cancelPendingPlaylistOpen = null;

		const findVibeContextMenuButton = (vibePlayer) =>
			vibePlayer?.querySelector(vibeContextButtonSelector) ||
			Array.from(vibePlayer?.querySelectorAll(
				'button[aria-haspopup="menu"][aria-label*="Контекст" i], button[aria-haspopup="menu"][aria-label*="Действия" i], button[aria-haspopup="menu"][aria-label*="Ещё" i], button[aria-haspopup="menu"][aria-label*="Еще" i], button[aria-haspopup="menu"][aria-label*="More" i]',
			) || []).find((button) =>
				button.getAttribute("data-test-id") !== "VIBE_PAGE_CONTEXT_MENU_BUTTON",
			) || null;

		const isNativeVibeMenuOpen = (button) =>
			button.getAttribute("aria-expanded") === "true" || button.getAttribute("data-open") !== null;

		const getControlledMenu = (button, selector) => {
			const controls = button?.getAttribute("aria-controls");
			const controlled = controls && document.getElementById?.(controls);
			if (controlled?.matches?.(selector) && document.body.contains(controlled)) return controlled;
			if (!button?.id) return null;
			return Array.from(document.querySelectorAll(selector)).find(
				(menu) => menu.getAttribute("aria-labelledby") === button.id,
			) || null;
		};

		const findNativeAddToPlaylistItem = (menuBtn) => {
			const nativeContent = document.querySelector(vibeContextMenuSelector);
			const menu = getControlledMenu(menuBtn, '[role="menu"]') || nativeContent;
			return menu?.querySelector(addToPlaylistSelector) ||
				Array.from(menu?.querySelectorAll('[role="menuitem"]') || []).find(
					(item) => /добавить в плейлист|add to playlist/i.test(
						(item.getAttribute("aria-label") || "") + " " + (item.textContent || ""),
					),
				) || null;
		};

		const findNativePlaylistSubmenu = (item, existingPanels = new Set()) => {
			const controlled = getControlledMenu(item, playlistContainerSelector);
			if (controlled) return controlled;
			// Current desktop markup has TRACK_SUBMENU on the content, inside
			// the floating dialog. The nested role=menu only contains the rows.
			for (const content of document.querySelectorAll(playlistPanelSelector)) {
				if (existingPanels.has(content)) continue;
				const panel = content.closest(playlistContainerSelector);
				if (panel && panel !== item.closest('[role="menu"]')) return panel;
			}
			return null;
		};

		const closeVibePlaylistMenu = (closeNative = false) => {
			cancelPendingPlaylistOpen?.(closeNative);
			if (!activeVibePlaylistMenu) return;
			const { menuBtn, parentMenu, cleanup } = activeVibePlaylistMenu;
			activeVibePlaylistMenu = null;
			cleanup();
			if (closeNative && document.body.contains(parentMenu) && isNativeVibeMenuOpen(menuBtn)) menuBtn.click();
		};

		const anchorVibePlaylistMenu = (trigger, menuBtn, parentItem, submenu) => {
			const parentMenu = parentItem.closest('[role="menu"]');
			if (!parentMenu || submenu === parentMenu) return false;

			const position = () => {
				const rect = trigger.getBoundingClientRect();
				const viewWidth = window.innerWidth || document.documentElement?.clientWidth || 1000;
				const viewHeight = window.innerHeight || document.documentElement?.clientHeight || 800;
				const margin = 8;
				const width = submenu.offsetWidth || submenu.getBoundingClientRect().width || 280;
				const height = Math.max(submenu.scrollHeight || 0, submenu.getBoundingClientRect().height || 0, submenu.offsetHeight || 0);
				const left = Math.max(margin, Math.min(rect.left, viewWidth - width - margin));
				const below = viewHeight - rect.bottom - 2 * margin;
				const above = rect.top - 2 * margin;
				const placeBelow = below >= height || below >= above;
				const maxHeight = Math.max(0, placeBelow ? below : above);
				const top = placeBelow ? rect.bottom + margin
					: Math.max(margin, rect.top - margin - Math.min(height, maxHeight));
				submenu.style.setProperty("--appya-playlist-left", left + "px");
				submenu.style.setProperty("--appya-playlist-top", top + "px");
				submenu.style.setProperty("--appya-playlist-max-height", maxHeight + "px");
			};
			position();
			submenu.setAttribute("data-appya-vibe-playlist-menu", "");
			parentMenu.setAttribute("data-appya-vibe-playlist-parent", "");
			const observer = typeof MutationObserver === "function"
				? new MutationObserver(() => {
					if (![trigger, parentMenu, submenu].every((node) => document.body.contains(node))) {
						closeVibePlaylistMenu(true);
					}
				}) : null;
			observer?.observe(document.body, { childList: true, subtree: true });
			const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(position) : null;
			resizeObserver?.observe(submenu);
			const onScroll = event => {
				// Scrolling inside the popup never changes its anchor.
				if (event.target?.contains?.(trigger)) position();
			};
			window.addEventListener?.("resize", position);
			window.addEventListener?.("scroll", onScroll, { capture: true, passive: true });

			activeVibePlaylistMenu = {
				trigger, menuBtn, parentMenu, submenu,
				cleanup() {
					observer?.disconnect();
					resizeObserver?.disconnect();
					window.removeEventListener?.("resize", position);
					window.removeEventListener?.("scroll", onScroll, true);
					parentMenu.removeAttribute("data-appya-vibe-playlist-parent");
					submenu.removeAttribute("data-appya-vibe-playlist-menu");
					for (const name of ["left", "top", "max-height"])
						submenu.style.removeProperty?.("--appya-playlist-" + name);
				},
			};
			return true;
		};

		const openVibeAddToPlaylist = (vibePlayer, trigger) => {
			if (!vibePlayer || typeof document === "undefined") return false;
			if (activeVibePlaylistMenu?.trigger === trigger) {
				closeVibePlaylistMenu(true);
				return true;
			}
			const menuBtn = findVibeContextMenuButton(vibePlayer);
			if (!menuBtn || menuBtn.disabled) return false;
			closeVibePlaylistMenu(true);

			const firstItem = findNativeAddToPlaylistItem(menuBtn);
			const existingPanels = new Set(document.querySelectorAll(playlistPanelSelector));
			// A submenu the user already opened can be reused if ARIA links it to this item.
			let openedItem = null;
			let finished = false;
			let observer;
			let timeout;
			const finish = (closeNative = false) => {
				finished = true;
				observer?.disconnect();
				clearTimeout(timeout);
				cancelPendingPlaylistOpen = null;
				if (closeNative && isNativeVibeMenuOpen(menuBtn)) menuBtn.click();
			};
			cancelPendingPlaylistOpen = finish;

			const openSubmenu = () => {
				const item = findNativeAddToPlaylistItem(menuBtn);
				if (!item) return false;
				if (item.disabled || item.getAttribute("aria-disabled") === "true") {
					finish(true);
					return false;
				}
				const submenu = findNativePlaylistSubmenu(item, existingPanels);
				if (submenu && item.getAttribute("aria-expanded") !== "false") {
					finish();
					return anchorVibePlaylistMenu(trigger, menuBtn, item, submenu);
				}
				if (openedItem === item) return false;
				openedItem = item;

				const activate = () => {
					if (finished || !document.body.contains(item)) return;
					item.focus?.({ preventScroll: true });
					// HTMLElement.click() sends detail=0, the native submenu's keyboard path.
					item.click();
					openSubmenu();
				};
				// Let FloatingFocusManager place focus in the outer menu first.
				// Opening in the same mutation callback lets it steal focus back
				// from the playlist search and dismiss the dialog before it paints.
				if (typeof window.requestAnimationFrame === "function") {
					window.requestAnimationFrame(() => window.requestAnimationFrame(activate));
				} else {
					activate();
				}
				return false;
			};

			if (typeof MutationObserver === "function") {
				observer = new MutationObserver(openSubmenu);
				observer.observe(document.body, { childList: true, subtree: true, attributes: true,
					attributeFilter: ["aria-controls", "aria-expanded", "data-test-id"] });
				timeout = setTimeout(() => finish(true), 2000);
			}
			if (!firstItem && !isNativeVibeMenuOpen(menuBtn)) menuBtn.click();
			openSubmenu();
			return true;
		};

		function createVibePlaylistButton(vibePlayer, refBtn) {
			const btn = globalThis.appYaCore.createActionButton({
				className: "yandex-vibe-playlist-button",
				ariaLabel: "Добавить текущий трек в плейлист",
				title: "Добавить в плейлист",
				icons: appYa.icons,
			});
			btn.dataset.appyaVibeAction = "add-to-playlist";
			btn.innerHTML = `<svg class="yyidl-vibe-action-icon" aria-hidden="true" focusable="false"><use href="/icons/sprite.svg#addToPlaylist_xxs"></use></svg>`;
			if (refBtn) {
				applyNativeButtonClasses(btn, refBtn, { surface: "vibe" });
				btn.classList.remove("yandex-vibe-download-button");
			}
			btn.classList.add("yandex-vibe-playlist-button");
			btn.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				openVibeAddToPlaylist(vibePlayer, btn);
			});
			return btn;
		}

		const { findNativeSoundSettingsButton } = playerDom;

		function toggleVibeSoundSettings(trigger) {
			const equalizer = window.appYaEqualizer || appYa.equalizer;
			const nativeSettings = findNativeSoundSettingsButton();
			if (!document.querySelector(".appya-vibe-settings-overlay") && nativeSettings &&
				(!nativeSettings.getClientRects || nativeSettings.getClientRects().length)) {
				nativeSettings.click();
			} else {
				equalizer?.toggleDesktopModal(trigger);
			}
		}

		function syncVibePlayer() {
			if (typeof document === "undefined") return;
			const vibePlayer = document.querySelector(
				'section[class*="VibePlayerBar_root__"], section[class*="VibePage_player__"], [class*="VibePlayerBar_root__"]',
			);
			if (!vibePlayer) return;
			const coverContainer = vibePlayer.querySelector(
				'[class*="AlbumCover_coverContainer__"]',
			);
			if (coverContainer?.querySelector('[class*="AlbumCover_link__"]')) {
				coverContainer.classList.add("appya-vibe-cover-container");
				if (!coverContainer.querySelector('[data-appya-vibe-action="fullscreen"]')) {
					const fullscreenBtn = document.createElement("button");
					fullscreenBtn.type = "button";
					fullscreenBtn.className = "appya-vibe-cover-fullscreen";
					fullscreenBtn.dataset.appyaVibeAction = "fullscreen";
					fullscreenBtn.setAttribute("data-appya-vibe-action", "fullscreen");
					fullscreenBtn.setAttribute("aria-label", "Открыть большой плеер");
					fullscreenBtn.title = "Плеер на весь экран";
					fullscreenBtn.innerHTML = '<svg viewBox="0 0 16 16" focusable="false" aria-hidden="true"><use xlink:href="/icons/sprite.svg#fullscreen_xs"></use></svg>';
					fullscreenBtn.addEventListener("click", (event) => {
						event.preventDefault();
						event.stopPropagation();
						// The compact player is not mounted on every Vibe page.
						const nativeButton = document.querySelector(
							'button[class*="FullscreenPlayerDesktopButton_button__"], button[aria-label="Плеер на весь экран"]',
						);
						if (nativeButton && nativeButton !== fullscreenBtn) {
							nativeButton.click();
							return;
						}
						const fullscreenTarget =
							vibePlayer.closest('[class*="VibePage_root__"]') || vibePlayer;
						if (typeof fullscreenTarget.requestFullscreen === "function") {
							Promise.resolve(fullscreenTarget.requestFullscreen()).catch((error) => {
								console.warn("[appYa/vibe] Could not open fullscreen player:", error);
							});
						}
					});
					coverContainer.appendChild(fullscreenBtn);
				}
			}
			const dislikeBtn = vibePlayer.querySelector(
				'button[aria-label*="Не нравится" i], button[aria-label*="Dislike" i]',
			);
			const likeBtn = vibePlayer.querySelector(
				'button[aria-label*="Нравится" i], button[aria-label*="Like" i]',
			);
			const contextMenu = findVibeContextMenuButton(vibePlayer);
			const refBtn =
				likeBtn ||
				dislikeBtn ||
				contextMenu ||
				vibePlayer.querySelector("button:not([data-appya-download])");

			if (dislikeBtn) {
				dislikeBtn.style.setProperty("display", "none", "important");
				dislikeBtn.classList.add("yandex-vibe-hide-dislike");
			}

			let playlistBtn = vibePlayer.querySelector(
				'[data-appya-vibe-action="add-to-playlist"]',
			);
			if (!playlistBtn) {
				playlistBtn = createVibePlaylistButton(vibePlayer, refBtn);
				const anchor = dislikeBtn || vibePlayer.querySelector('[class*="VibePlayerbarMeta_root__"], [class*="VibePlayerbarTimecodeContent_root__"]');
				if (anchor?.parentNode) anchor.parentNode.insertBefore(playlistBtn, anchor);
				else vibePlayer.appendChild(playlistBtn);
			} else if (refBtn) {
				applyNativeButtonClasses(playlistBtn, refBtn, {
					surface: "vibe",
				});
				playlistBtn.classList.remove("yandex-vibe-download-button");
				playlistBtn.classList.add("yandex-vibe-playlist-button");
			}

			let eqBtn = vibePlayer.querySelector(
				'[data-appya-vibe-action="equalizer"]',
			);
			if (!eqBtn) {
				eqBtn = globalThis.appYaCore.createActionButton({
					className: "yandex-vibe-equalizer-button",
					ariaLabel: "Настройки звука",
					title: "Эквалайзер",
					icons: appYa.icons,
				});
				eqBtn.dataset.appyaVibeAction = "equalizer";
				eqBtn.setAttribute("data-appya-vibe-action", "equalizer");
				eqBtn.setAttribute("aria-live", "off");
				eqBtn.innerHTML = `<svg class="yandex-vibe-action-icon" aria-hidden="true" focusable="false"><use href="/icons/sprite.svg#settings_xs"></use></svg>`;
				if (refBtn) {
					applyNativeButtonClasses(eqBtn, refBtn, { surface: "vibe" });
				}
				eqBtn.classList.remove("yandex-vibe-download-button");
				eqBtn.classList.add("yandex-vibe-equalizer-button");
				eqBtn.addEventListener("click", (e) => {
					e.preventDefault();
					e.stopPropagation();
					toggleVibeSoundSettings(eqBtn);
				});
				if (dislikeBtn?.parentNode) {
					dislikeBtn.parentNode.insertBefore(eqBtn, dislikeBtn);
				} else if (playlistBtn?.parentNode) {
					playlistBtn.parentNode.insertBefore(
						eqBtn,
						playlistBtn.nextSibling,
					);
				} else {
					vibePlayer.appendChild(eqBtn);
				}
			} else if (refBtn) {
				applyNativeButtonClasses(eqBtn, refBtn, { surface: "vibe" });
				eqBtn.classList.add("yandex-vibe-equalizer-button");
			}

			if (dislikeBtn?.parentNode && dislikeBtn.parentNode === eqBtn.parentNode && eqBtn.nextSibling !== dislikeBtn)
				dislikeBtn.parentNode.insertBefore(eqBtn, dislikeBtn);
			if (playlistBtn.parentNode === eqBtn.parentNode && playlistBtn.nextSibling !== eqBtn)
				eqBtn.parentNode.insertBefore(playlistBtn, eqBtn);

			const progressContainer = vibePlayer.querySelector(
				'[class*="VibePlayerBar_progress__"]',
			);
			const control = (button) => {
				const parent = button?.parentElement;
				return parent?.tagName === "DIV" && parent !== vibePlayer && parent !== progressContainer
					? parent : button;
			};
			const anchor = control(contextMenu);
			const like = control(likeBtn);
			const btn = syncPlayerControl({
				container: vibePlayer,
				surface: "vibe-player",
				selector: '[data-appya-download="vibe-player"]',
				refBtn,
			});
			const parent = anchor?.parentNode || like?.parentNode || progressContainer || vibePlayer;
			const before = anchor || like?.nextSibling || null;
			if (btn !== before && (btn.parentNode !== parent || btn.nextSibling !== before)) {
				parent.insertBefore(btn, before);
			}
		}

		function syncFullscreenPlayer() {
			if (typeof document === "undefined") return;
			const fullscreenControls = document.querySelector(
				'[class*="FullscreenPlayerDesktopControls_root__"]',
			);
			if (!fullscreenControls) return;
			const refBtn = fullscreenControls.querySelector(
				'[class*="FullscreenPlayerDesktopControls_playQueueButton__"], button[aria-label*="Очередь" i], button[aria-label*="очередь" i], button:not([data-appya-download])',
			);
			syncPlayerControl({
				container: fullscreenControls,
				surface: "fullscreen-player",
				selector: '[data-appya-download="fullscreen-player"]',
				refBtn,
				insert: (btn, c) => c.appendChild(btn),
			});
		}

		const HEADER_CONFIGS = [
			{
				type: "playlist",
				label: "Скачать плейлист",
				containerSel:
					'[class*="PageHeaderPlaylist_mainControls__"], [class*="PageHeaderPlaylist_controls__"]',
				pinSel: 'button[aria-label*="Закрепить" i], button[aria-label*="закрепить" i], [class*="pinControl"], button[aria-haspopup="menu"]',
			},
			{
				type: "album",
				label: "Скачать альбом",
				containerSel:
					'[class*="CommonPageHeader_controls__"], [class*="PageHeaderAlbum_controls__"]',
				pinSel: 'button[aria-label*="Закрепить" i], button[aria-label*="закрепить" i], [class*="pinOrDonationControl"], [class*="pinControl"], button[aria-haspopup="menu"]',
			},
		];

		function syncCollectionHeader() {
			if (typeof document === "undefined") return;
			for (const cfg of HEADER_CONFIGS) {
				const container = document.querySelector(cfg.containerSel);
				if (!container) continue;
				const existing = container.querySelector(`[data-appya-download="${cfg.type}"]`);
				if (existing) {
					appYa.syncCollectionButton(existing);
					continue;
				}
				const btn = createDownloadButton(null, cfg.type, cfg.label);
				const refBtn = container.querySelector(
					'button[aria-label*="Закрепить" i], button[aria-label*="Нравится" i], button[aria-haspopup="menu"], button:not([data-appya-download])',
				);
				if (refBtn)
					applyNativeButtonClasses(btn, refBtn, {
						surface: "collection",
					});
				else btn.classList.add("yandex-collection-download-button");

				const pin = container.querySelector(cfg.pinSel);
				if (pin && pin.parentNode === container)
					container.insertBefore(btn, pin);
				else if (cfg.type === "playlist" && container.children.length > 1)
					container.insertBefore(btn, container.children[1]);
				else container.appendChild(btn);
			}
		}

		function getMenuItemsContainer(menu) {
			if (!menu) return null;
			const refItem = menu.querySelector(
				'button[role="menuitem"], button[role="menuitemcheckbox"], [role="menuitem"], [role="menuitemcheckbox"]',
			);
			if (refItem?.parentElement && menu.contains(refItem.parentElement)) {
				return refItem.parentElement;
			}
			return menu.firstElementChild || menu;
		}

		function resolveContextMenuTarget(menu) {
			const target = playerDom.menuTrackTarget(menu, document, getCurrentlyPlayingTrackId);
			if (!target) return null;
			if (target.type !== "other") return target.trackId ? {
				...target, label: target.type === "track" ? "Скачать трек" : "Скачать текущий трек",
			} : null;
			const { trigger } = target;
			const col = getCurrentCollectionInfo();
			const isAlbum = trigger.closest(
				'[class*="CommonPageHeader_controls__"], [class*="PageHeaderAlbum"], [class*="PageHeaderAlbumControls_menuControl__"]',
			);
			const isPlaylist = trigger.closest(
				'[class*="PageHeaderPlaylist"], [class*="PageHeaderPlaylist_menuControl__"], [class*="PageHeaderBase_controls__"]',
			);
			if (
				isAlbum &&
				col?.type === "album"
			)
				return {
					type: "album",
					collectionInfo: col,
					label: "Скачать альбом",
					trigger,
				};
			if (
				isPlaylist &&
				col?.type === "playlist"
			)
				return {
					type: "playlist",
					collectionInfo: col,
					label: "Скачать плейлист",
					trigger,
				};
			return null;
		}

		function createDownloadMenuItem({
			label,
			type,
			onClick,
			referenceItem,
			menu,
		}) {
			const item = globalThis.appYaCore.createMenuItem({
				role: "menuitem",
				className: "yandex-menu-item",
				tabIndex: "-1",
			});
			item.dataset.appyaOwned = "true";
			item.dataset.yandexDownloadMenu = type;
			item.dataset.appyaDownloadMenu = type;
			if (referenceItem?.classList) {
				const ignored = [
					"selected",
					"active",
					"pressed",
					"disabled",
					"checked",
					"focused",
					"important",
				];
				referenceItem.classList.forEach((cls) => {
					const lower = cls.toLowerCase();
					if (!ignored.some((ig) => lower.includes(ig)))
						item.classList.add(cls);
				});
			}
			item.classList.add("yandex-menu-item");
			let content = item;
			if (referenceItem?.firstElementChild?.tagName === "SPAN") {
				const span = document.createElement("span");
				referenceItem.firstElementChild.classList.forEach((cls) =>
					span.classList.add(cls),
				);
				content = item.appendChild(span);
			}
			appYa.icons.render(content, "download");
			content.append(label);

			item.addEventListener("click", async (e) => {
				e.preventDefault();
				e.stopPropagation();
				try {
					if (typeof onClick === "function") await onClick();
				} finally {
					try {
						menu?.dispatchEvent?.(
							new KeyboardEvent("keydown", {
								key: "Escape",
								code: "Escape",
								bubbles: true,
							}),
						);
					} catch (_) {}
				}
			});
			return item;
		}

		function syncContextMenus() {
			if (typeof document === "undefined") return;

			document.querySelectorAll('[role="menu"]').forEach((menu) => {
				try {
					const existing = menu.querySelector("[data-appya-download-menu]");
					const target = resolveContextMenuTarget(menu);
					if (existing && (!target || existing.dataset.appyaDownloadMenu !== target.type))
						existing.remove();
					else if (existing) return;
					if (!target) return;

					const itemsContainer = getMenuItemsContainer(menu);
					if (!itemsContainer) return;

					const referenceItem = itemsContainer.querySelector(
						'button[role="menuitem"], button[role="menuitemcheckbox"], [role="menuitem"], [role="menuitemcheckbox"]',
					);

					const clickHandler = async () => {
						const live = resolveContextMenuTarget(menu);
						if (!live || live.type !== target.type) return;
						try {
							if (live.trackId) await appYa.downloadTrackById(live.trackId);
							else await appYa.requestCollectionDownload(live.collectionInfo);
						} catch (error) { showDownloadNotice(error.message); }
					};

					const menuItem = createDownloadMenuItem({
						label: target.label,
						type: target.type,
						referenceItem,
						menu,
						onClick: clickHandler,
					});

					if (target.type === "track" || target.type === "player") {
						_insertTrackMenuItem(itemsContainer, menuItem);
					} else {
						_insertHeaderMenuItem(itemsContainer, menuItem);
					}
				} catch (error) {
					console.error(
						"[appYa/context-menu] Error syncing menu item:",
						error,
					);
				}
			});
		}

		function _insertTrackMenuItem(itemsContainer, menuItem) {
			const items = Array.from(
				itemsContainer.querySelectorAll(
					'button[role="menuitem"], button[role="menuitemcheckbox"], [role="menuitem"], [role="menuitemcheckbox"]',
				),
			).filter((el) => el.parentElement === itemsContainer);

			const trailerItem = items.find(
				(el) =>
					el.querySelector(
						'use[href*="trailer_xxs"], use[xlink\\:href*="trailer_xxs"]',
					) || el.textContent?.toLowerCase().includes("трейлер"),
			);
			const vibeItem = items.find(
				(el) =>
					el.querySelector(
						'use[href*="vibe_xxs"], use[xlink\\:href*="vibe_xxs"]',
					) || el.textContent?.toLowerCase().includes("моя волна"),
			);
			const likeItem = items.find(
				(el) =>
					el.getAttribute("role") === "menuitemcheckbox" ||
					el.textContent?.toLowerCase().includes("нравится"),
			);
			const nestedItem = items.find(
				(el) =>
					el.getAttribute("aria-haspopup") === "menu" ||
					el.dataset?.nested,
			);

			if (trailerItem) {
				if (trailerItem.nextSibling)
					itemsContainer.insertBefore(menuItem, trailerItem.nextSibling);
				else itemsContainer.appendChild(menuItem);
			} else if (vibeItem) {
				itemsContainer.insertBefore(menuItem, vibeItem);
			} else if (likeItem) {
				if (likeItem.nextSibling)
					itemsContainer.insertBefore(menuItem, likeItem.nextSibling);
				else itemsContainer.appendChild(menuItem);
			} else if (nestedItem) {
				itemsContainer.insertBefore(menuItem, nestedItem);
			} else if (items.length > 2) {
				itemsContainer.insertBefore(menuItem, items[2]);
			} else {
				itemsContainer.appendChild(menuItem);
			}
		}

		function _insertHeaderMenuItem(itemsContainer, menuItem) {
			const items = Array.from(
				itemsContainer.querySelectorAll(
					'button[role="menuitem"], button[role="menuitemcheckbox"], [role="menuitem"], [role="menuitemcheckbox"]',
				),
			).filter((el) => el.parentElement === itemsContainer);

			if (items.length > 1) {
				itemsContainer.insertBefore(menuItem, items[1]);
			} else if (items.length > 0) {
				if (items[0].nextSibling)
					itemsContainer.insertBefore(menuItem, items[0].nextSibling);
				else itemsContainer.appendChild(menuItem);
			} else {
				itemsContainer.appendChild(menuItem);
			}
		}

		// Keep Vue lazy on first load. A restored AppYa route may be the
		// first URL in a fresh renderer, before its page factory is registered.
		let lastPath;
		function syncRoute() {
			const { pathname, hash } = window.location || {};
			const active = document.documentElement?.getAttribute?.("data-appya-page");
			const fromPath = lastPath;
			const changed = lastPath !== pathname;
			lastPath = pathname;
			if (hash === "#appya/stations" && active !== "stations") openVibeRadioModal();
			else if (hash === "#appya/settings" && active !== "settings") appYa.openSettings?.();
			else if (active || (fromPath && changed)) loadAppYaUI().syncPage({ fromPath });
		}

		function syncPlayerUI() {
			syncRoute();
			syncTrackRows();
			syncDesktopPlayer();
			syncVibePlayer();
			syncVibeRecommendationsGrid();
			syncFullscreenPlayer();
			syncCollectionHeader();
			syncContextMenus();
			appYa.equalizer?.syncUi?.();
		}

		return {
			observePlayback,
			syncPlayerUI,
			createDownloadButton,
			createSidebarItem,
			findNativeSoundSettingsButton,
			toggleVibeSoundSettings,
			findNativePlaylistSubmenu,
			closeVibePlaylistMenu,
			applyNativeButtonClasses,
			syncPlayerControl,
			syncTrackRows,
			syncListChanges,
			syncDesktopPlayer,
			getVibeRecommendationIdentity,
			readStations,
			syncVibeRecommendationsGrid,
			openVibeRadioModal,
			closeVibeRadioModal,
			toggleVibeRadioModal,
			syncNavbarVibeRecsItem,
			findNativeAddToPlaylistItem,
			openVibeAddToPlaylist,
			createVibePlaylistButton,
			syncVibePlayer,
			syncFullscreenPlayer,
			syncCollectionHeader,
			getMenuItemsContainer,
			resolveContextMenuTarget,
			createDownloadMenuItem,
			syncContextMenus,
			_insertTrackMenuItem,
			_insertHeaderMenuItem,
		};
	}

	if (typeof module !== "undefined" && module.exports) module.exports = createYandexPlayerUI;
	else globalThis.createYandexPlayerUI = createYandexPlayerUI;
})();
