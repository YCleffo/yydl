"use strict";

(() => {
	function createYandexPlayerUI(appYa) {
		const yandexDownload = globalThis.appYaYandexDownload;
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
				onTrackChange(id, source);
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
				const rowTrackId = downloadType === "track" ? yandexDownload.rowTrackId(yandexDownload.findTrackRow(btn)) : null;
				if (rowTrackId && btn.dataset.appyaTrackId !== rowTrackId) {
					btn.dataset.appyaTrackId = rowTrackId;
					renderTrackDownloadButton(btn);
				}
				if (btn.disabled || btn.getAttribute("aria-busy") === "true")
					return;

				try {
					if (downloadType === "album" || downloadType === "playlist") {
						const info = getCurrentCollectionInfo();
						if (info?.type !== downloadType) throw new Error("Не удалось определить коллекцию.");
						await appYa.requestCollectionDownload(info, btn);
						return;
					}
					const activeTrackId = downloadType === "track" ? rowTrackId
						: getCurrentlyPlayingTrackId();
					if (!activeTrackId) throw new Error("Не удалось определить трек.");
					await appYa.downloadTrackById(String(activeTrackId), btn);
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

		function syncTrackRows(container = document) {
			if (!container || typeof container.querySelectorAll !== "function")
				return;

			const controlBars = container.querySelectorAll(
				'[class*="CommonControlsBar_controls__"], [class*="TrackPlaylist_controlsBarCell__"], [class*="TrackAlbum_controlsBarCell__"], [class*="controlsBarCell"]',
			);

			controlBars.forEach((controlsBar) => {
				const trackRow = yandexDownload.findTrackRow(controlsBar);

				if (!trackRow) return;
				const offlineWrapper = controlsBar.querySelector('[class*="CommonControlsBar_downloadIcon__"]');
				const offlineSprite = offlineWrapper?.querySelector("svg use");
				const offlineRef = offlineSprite?.getAttribute("href") || offlineSprite?.getAttribute("xlink:href");
				const offlineIcon = offlineRef?.endsWith("#downloaded_xxs") ? offlineSprite.parentElement : null;
				if (offlineIcon && offlineIcon.getAttribute("aria-label") !== "Офлайн-копия в Яндекс Музыке") {
					offlineIcon.setAttribute("aria-label", "Офлайн-копия в Яндекс Музыке");
					offlineIcon.parentElement?.setAttribute("title", "Офлайн-копия в Яндекс Музыке. Это не сохранённый аудиофайл.");
				}
				const trackId = yandexDownload.rowTrackId(trackRow);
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
				'button[aria-label*="Очередь" i], button[aria-label*="очередь" i], button[aria-label*="Настройки" i], button[aria-label*="настройки" i], button:not([data-appya-download]):not(:disabled)',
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

		function syncVibeRecommendationsGrid() {
			if (typeof document === "undefined") return;
			syncNavbarVibeRecsItem();

			const vibePage = document.querySelector('[class*="VibePage_root__"]');
			const vibeWheel = vibePage?.querySelector('[class*="VibePage_wheel__"]') ||
				document.querySelector('[class*="VibePage_wheel__"]') ||
				(appYa.desktop && document.querySelector('[class*="WheelDesktop_root__"]'));
			if (!vibeWheel || (!vibePage && !appYa.desktop)) return;
			const root = vibeWheel.querySelector('[class*="WheelDesktop_root__"]') || vibeWheel;
			const grid = vibeWheel;
			grid.classList.add("yandex-vibe-grid");
			root.classList.add("yandex-vibe-native-scroll");
			if (!grid.classList.contains("yandex-vibe-grid-hidden")) {
				try {
					if (localStorage.getItem("appYa_vibe_grid_closed") === "true")
						grid.classList.add("yandex-vibe-grid-hidden");
				} catch {}
			}

			const disableSwiper = (swiperRoot) => {
				const swiper = swiperRoot?.swiper;
				if (!swiper || swiperRoot.__appYaDisabledSwiper === swiper) return;
				try {
					swiper.mousewheel?.disable?.();
					swiper.keyboard?.disable?.();
					swiper.allowTouchMove = false;
					swiper.disable?.();
				} catch (_) {}
				swiperRoot.__appYaDisabledSwiper = swiper;
			};
			disableSwiper(root);
			if (root !== vibeWheel) disableSwiper(vibeWheel);

			const wrapper = vibeWheel.querySelector(
				'[class*="WheelDesktop_wrapper__"], .swiper-wrapper',
			);
			const slides = wrapper
				? Array.from(wrapper.children).filter(
						(s) =>
							s.className?.includes("WheelDesktop_slide__") ||
							s.classList?.contains("swiper-slide"),
					)
				: Array.from(root.querySelectorAll('[class*="WheelDesktop_slide__"]'));
			const seen = new Set();
			for (const slide of slides) {
				const identity = getVibeRecommendationIdentity(slide);
				const duplicate = identity && seen.has(identity);
				slide.classList.toggle("yandex-vibe-grid-duplicate", Boolean(duplicate));
				if (identity) seen.add(identity);
			}

			if (!grid.classList.contains("yandex-vibe-grid-hidden") && !grid.querySelector("[data-appya-vibe-grid-close]")) {
				const closeBtn = document.createElement("button");
				closeBtn.type = "button";
				closeBtn.setAttribute("data-appya-vibe-grid-close", "true");
				closeBtn.setAttribute("aria-label", "Закрыть рекомендации");
				closeBtn.title = "Закрыть";
				closeBtn.className = "yandex-vibe-grid-close";
				closeBtn.innerHTML = appYa.icons.get("close");
				grid.insertBefore(closeBtn, grid.firstChild);
				closeBtn.addEventListener("click", (e) => {
					e.preventDefault?.();
					grid.classList.add("yandex-vibe-grid-hidden");
					try { localStorage.setItem("appYa_vibe_grid_closed", "true"); } catch {}
					closeBtn.remove();
				});
			}
		}

		function openVibeRadioModal() {
			if (typeof document === "undefined") return;
			closeVibeRadioModal();

			const overlay = document.createElement("div");
			overlay.className = "yandex-radio-modal-overlay";
			const closeSvg = appYa.icons ? appYa.icons.get("close") : "";
			overlay.innerHTML = `<div class="yandex-radio-modal-card"><div class="yandex-radio-modal-header"><div class="yandex-radio-modal-title">Моя волна: станции и настроение</div><button type="button" class="yandex-radio-modal-close" aria-label="Закрыть">${closeSvg}</button></div><div class="yandex-radio-modal-grid"></div></div>`;
			const card = overlay.firstElementChild;
			card.querySelector(".yandex-radio-modal-close").addEventListener(
				"click",
				() => closeVibeRadioModal(),
			);
			const grid = card.querySelector(".yandex-radio-modal-grid");

			const seenTitles = new Set();
			const seenIdentities = new Set();
			let addedCount = 0;

			const populateStations = () => {
				const recsContainer =
					document.querySelector(".yandex-vibe-grid") ||
					document.querySelector('[class*="WheelDesktop_root__"]') ||
					document.querySelector('[class*="VibePage_wheel__"]');
				if (!recsContainer) return addedCount;

				const slides = Array.from(
					recsContainer.querySelectorAll(
						'[class*="WheelDesktop_slide__"], [class*="slide__" i], .swiper-slide',
					),
				);

				for (const slide of slides) {
					if (
						slide.classList?.contains("swiper-slide-duplicate") ||
						slide.querySelector?.('[class*="Shimmer"]')
					)
						continue;

					const identity =
						typeof getVibeRecommendationIdentity === "function"
							? getVibeRecommendationIdentity(slide)
							: null;
					if (identity && seenIdentities.has(identity)) continue;

					const titleEl =
						slide.querySelector(
							'[class*="Title"], [class*="text"], [class*="name"], p, span',
						) || slide;
					const titleText = (
						titleEl?.textContent ||
						slide.textContent ||
						""
					)
						.replace(/\s+/g, " ")
						.trim();
					if (!titleText) continue;

					const normTitle = titleText
						.toLowerCase()
						.replace(/[\s\-_.,!?:;]+/g, " ")
						.trim();
					if (seenTitles.has(normTitle)) continue;

					seenTitles.add(normTitle);
					if (identity) seenIdentities.add(identity);

					const imgEl = slide.querySelector("img");
					const svgEl = slide.querySelector("svg");
					const coverContainer = slide.querySelector(
						'[class*="cover"], [class*="Avatar"]',
					);

					const item = document.createElement("button");
					item.type = "button";
					item.className = "yandex-radio-item";
					item.setAttribute("title", titleText);
					item.setAttribute("aria-label", titleText);

					const cover = document.createElement("div");
					cover.className = "yandex-radio-item-cover";
					if (imgEl?.src) {
						const image = document.createElement("img");
						image.src = imgEl.src;
						image.alt = "";
						image.loading = "lazy";
						cover.appendChild(image);
					} else if (svgEl?.cloneNode) {
						cover.appendChild(svgEl.cloneNode(true));
					} else if (coverContainer?.cloneNode) {
						cover.appendChild(coverContainer.cloneNode(true));
					}
					const title = document.createElement("div");
					title.className = "yandex-radio-item-title";
					title.textContent = titleText;
					item.appendChild(cover);
					item.appendChild(title);
					item.addEventListener("click", (e) => {
						e?.stopPropagation?.();
						closeVibeRadioModal();
						const clickTarget =
							slide.querySelector('a, button, [role="link"]') ||
							slide;
						clickTarget?.click?.();
					});

					grid.querySelector(".yandex-radio-modal-empty")?.remove();
					grid.appendChild(item);
					addedCount++;
				}
				return addedCount;
			};

			populateStations();

			let pollTimer = null;
			let observer = null;
			const stopWaiting = () => {
				if (pollTimer) {
					clearInterval(pollTimer);
					pollTimer = null;
				}
				if (observer) {
					observer.disconnect();
					observer = null;
				}
			};

			if (addedCount === 0) {
				const spinnerSvg = appYa.icons ? appYa.icons.get("spinner") : "";
				grid.innerHTML = `<div class="yandex-radio-modal-empty">${spinnerSvg}Загрузка станций...</div>`;

				let attempts = 0;
				pollTimer = setInterval(() => {
					attempts++;
					const count = populateStations();
					if (count > 0 || attempts >= 50) {
						stopWaiting();
						if (
							count === 0 &&
							grid.querySelector(".yandex-radio-modal-empty")
						) {
							grid.innerHTML =
								'<div class="yandex-radio-modal-empty">Станции не загрузились. Попробуйте открыть рекомендации снова.</div>';
						}
					}
				}, 100);

				if (typeof MutationObserver !== "undefined" && document.body) {
					observer = new MutationObserver(() => {
						if (populateStations() > 0) stopWaiting();
					});
					observer.observe(document.body, {
						childList: true,
						subtree: true,
					});
				}
			}

			card.appendChild(grid);
			overlay.appendChild(card);
			document.body.appendChild(overlay);
			syncNavbarVibeRecsItem();

			const close = () => {
				stopWaiting();
				window.removeEventListener?.("keydown", onKeyDown);
				overlay.remove();
				syncNavbarVibeRecsItem();
			};
			const onKeyDown = (e) => { if (e.key === "Escape") close(); };
			overlay.__appYaClose = close;
			window.addEventListener?.("keydown", onKeyDown);
			overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
		}

		function closeVibeRadioModal() {
			if (typeof document === "undefined") return;
			const existing = document.querySelector(".yandex-radio-modal-overlay");
			existing?.__appYaClose();
		}

		function toggleVibeRadioModal() {
			if (typeof document === "undefined") return;
			if (document.querySelector(".yandex-radio-modal-overlay"))
				closeVibeRadioModal();
			else openVibeRadioModal();
		}

		const collapsedSidebarSelector = '[class*="Navbar_root_collapsed__"]';
		let dismissSidebarTooltip = null;

		const createSidebarItem = (className, label, icon, activate) => {
			const item = document.createElement("li");
			item.className = "appya-sidebar-item " + className;
			item.setAttribute("aria-current", "false");
			item.innerHTML = '<button type="button" class="appya-sidebar-button" aria-label="' + label + '">' +
				'<span class="appya-sidebar-icon" aria-hidden="true">' + icon + '</span>' +
				'<span class="appya-sidebar-label">' + label + '</span></button>';

			const button = item.querySelector("button");
			const iconAnchor = item.querySelector(".appya-sidebar-icon");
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

		const sidebarRecommendationsIcon =
			'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">' +
			'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/>' +
			'<rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';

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

			if (vibeNavItem && !vibeNavItem.__appYaVibeClickAttached) {
				vibeNavItem.__appYaVibeClickAttached = true;
				vibeNavItem.addEventListener("click", () => closeVibeRadioModal());
			}

			if (!recsNavItem && vibeNavItem) {
				recsNavItem = createSidebarItem("yandex-nav-vibe-recs", "Рекомендации", sidebarRecommendationsIcon, () => {
					const onVibe =
						Boolean(
							document.querySelector('[class*="VibePage_root__"]'),
						) ||
						(typeof window !== "undefined" &&
							window.location?.pathname === "/");
					if (!onVibe) {
						const vibeLink = vibeNavItem?.querySelector?.("a");
						if (vibeLink?.click) vibeLink.click();
						else if (typeof window !== "undefined" && window.location)
							window.location.pathname = "/";
						openVibeRadioModal();
					} else {
						toggleVibeRadioModal();
					}
				});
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
				const isOpen = Boolean(
					document.querySelector(".yandex-radio-modal-overlay"),
				);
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
			window.addEventListener?.("resize", position);
			window.addEventListener?.("scroll", position, true);

			activeVibePlaylistMenu = {
				trigger, menuBtn, parentMenu, submenu,
				cleanup() {
					observer?.disconnect();
					resizeObserver?.disconnect();
					window.removeEventListener?.("resize", position);
					window.removeEventListener?.("scroll", position, true);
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
				const anchor = dislikeBtn || vibePlayer.querySelector('[class*="VibePlayerbarMeta_root__"]');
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
				if (
					!container ||
					container.querySelector(`[data-appya-download="${cfg.type}"]`)
				)
					continue;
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
			const target = yandexDownload.menuTrackTarget(menu, document, getCurrentlyPlayingTrackId);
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
			const downloadSvg = appYa.icons ? appYa.icons.get("download") : "";
			if (referenceItem?.firstElementChild?.tagName === "SPAN") {
				const span = document.createElement("span");
				referenceItem.firstElementChild.classList.forEach((cls) =>
					span.classList.add(cls),
				);
				span.innerHTML = `${downloadSvg}${label}`;
				item.appendChild(span);
			} else item.innerHTML = `${downloadSvg}${label}`;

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

		function syncPlayerUI() {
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
			syncDesktopPlayer,
			getVibeRecommendationIdentity,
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
