"use strict";

// Methods run on the site adapter in the isolated content world.
globalThis.createYoutubeControls = ({ core }) => {
	return {
		showToast(message) {
			return core.showToast(message, {
				className: "yyidl-toast youtube-toast",
				duration: 3500,
			});
		},

		setButtonState(button, options) {
			return core.setDownloadButtonState(button, options, {
				labelClassName: "youtube-button-label",
				...options,
			});
		},

		closeMenu() {
			if (this._menuListeners) {
				document.removeEventListener(
					"click",
					this._menuListeners.onClick,
					true,
				);
				document.removeEventListener(
					"keydown",
					this._menuListeners.onKeyDown,
					true,
				);
				if (typeof window !== "undefined") {
					window.removeEventListener(
						"resize",
						this._menuListeners.onResize,
						true,
					);
					window.removeEventListener(
						"scroll",
						this._menuListeners.onScroll,
						true,
					);
				}
				this._menuListeners = null;
			}
			const menu = document.querySelector?.(".youtube-popover");
			if (typeof menu?.remove === "function") menu.remove();
		},

		showMenu(trigger) {
			const existingMenu = document.querySelector?.(".youtube-popover");
			if (existingMenu) {
				this.closeMenu();
				return;
			}
			this.closeMenu();
			if (!document.body || !trigger?.getBoundingClientRect) return;
			const menu = document.createElement("div");
			menu.className = "youtube-popover";
			menu.setAttribute("role", "menu");
			const heading = (text) => {
				const el = document.createElement("div");
				el.className = "youtube-popover-heading";
				el.textContent = text;
				menu.appendChild(el);
			};
			const option = (label, click, disabled = false) => {
				const item = document.createElement("button");
				item.type = "button";
				item.className = "youtube-popover-item";
				item.setAttribute("role", "menuitem");
				item.textContent = label;
				item.disabled = disabled;
				if (!disabled)
					item.addEventListener("click", () => {
						click();
						this.closeMenu();
					});
				menu.appendChild(item);
			};
			const isShortsTrigger =
				trigger.classList?.contains("youtube-shorts-button") ||
				trigger.classList?.contains("youtube-shorts-quality-button") ||
				Boolean(
					trigger.closest?.(
						".youtube-shorts-download-host, .youtube-shorts-quality-host",
					),
				);
			const isShorts = this.getSurface() === "shorts" || isShortsTrigger;
			heading(isShorts ? "Видео (Shorts / Reels)" : "Видео");
			const applyVideoChoice = async (formatId = null) => {
				const selected = isShorts
					? this.selectShortsFormat(formatId)
					: formatId
						? await this.selectFormat(formatId)
						: await this.selectQuality("best");
				this.showToast(
					`Выбрано качество: ${selected?.qualityDisplay || selected?.quality || `${selected?.height || "?"}p`}`,
				);
				return selected;
			};
			const menuSelected = isShorts
				? this.getShortsSelectedMedia()
				: this.getSelectedMedia();
			option(
				`${isShorts ? (!this.shortsSelectedFormatId ? "Выбрано: " : "") : this.defaultQuality === "best" ? "Выбрано: " : ""}Лучшее поддерживаемое`,
				() => {
					applyVideoChoice().catch((e) =>
						this.showToast(e.message || "Ошибка выбора качества"),
					);
				},
				!this.hasReadyMedia(),
			);
			for (const format of this.getFormats()) {
				const isSelected = menuSelected?.id === format.id;
				const unavailable = format.capability?.canDownload === false;
				const label = `${isSelected ? "Выбрано: " : ""}${format.label || `${format.quality || `${format.height}p`} · ${format.container?.toUpperCase() || "MP4"}`}${unavailable ? ` · ${format.capability?.reason || "недоступно"}` : ""}`;
				option(
					label,
					() => {
						applyVideoChoice(format.id).catch((e) =>
							this.showToast(
								e.message || "Ошибка выбора качества",
							),
						);
					},
					unavailable,
				);
			}
			if (!this.getFormats().length)
				option(
					this.resolver.state === "resolving"
						? "Определяем форматы…"
						: "Готовых форматов нет",
					() => {},
					true,
				);
			const audioFormats = (
				this.currentEntity?.metadata?.adaptiveFormats || []
			).filter((item) => item.kind === "audio" && item.url);
			if (audioFormats.length) {
				menu.appendChild(document.createElement("hr")).className =
					"youtube-popover-separator";
				heading("Аудио");
				for (const audio of audioFormats.slice(0, 2)) {
					const label = `Скачать аудио (MP3)${audio.bitrate ? ` · источник ${Math.round(audio.bitrate / 1000)} kbps` : ""}`;
					option(label, () => {
						this.currentJob = null;
						this.requestDownload("audio", audio.id).catch((e) =>
							this.showToast(e.message || "Ошибка скачивания"),
						);
					});
				}
			}

			menu.appendChild(document.createElement("hr")).className =
				"youtube-popover-separator";
			heading("Обложка");
			const best = this.currentEntity?.bestThumbnail;
			option(
				best
					? `Максимальная проверенная · ${best.width} × ${best.height}`
					: "Проверяем доступные размеры…",
				() => {
					this.requestDownload("thumbnail").catch((e) =>
						this.showToast(e.message || "Ошибка скачивания"),
					);
				},
				false,
			);
			if (this.currentEntity?.description) {
				menu.appendChild(document.createElement("hr")).className =
					"youtube-popover-separator";
				heading("Описание");
				option("Скачать описание (.txt)", () => {
					this.requestDownload("description").catch((e) =>
						this.showToast(e.message || "Ошибка"),
					);
				});
			}
			document.body.appendChild(menu);
			if (!this.getFormats().length && this.resolver.attempt === 0) {
				const videoId = this.getVideoId();
				Promise.resolve().then(() => this.resolveEntity()).then(() => {
					if (this.getVideoId() === videoId && menu.isConnected) {
						this.closeMenu();
						this.showMenu(trigger);
					}
				}).catch(() => {});
			}

			const positionMenu = () => {
				const rect = trigger.getBoundingClientRect();
				const vh = globalThis.innerHeight || 800;
				const vw = globalThis.innerWidth || 1000;
				const triggerTop =
					rect.top != null ? rect.top : (rect.bottom || 0) - 36;
				const triggerBottom =
					rect.bottom != null ? rect.bottom : triggerTop + 36;
				const triggerLeft = rect.left != null ? rect.left : 12;

				const margin = 8;
				const gap = 6;
				const spaceBelow = vh - triggerBottom - margin;
				const spaceAbove = triggerTop - margin;

				const menuHeight =
					menu.offsetHeight || menu.scrollHeight || 320;
				const menuWidth = menu.offsetWidth || 280;

				const openUpwards =
					spaceBelow < menuHeight && spaceAbove > spaceBelow;
				const setPlacement = (p, top, maxH) => {
					if (menu.style) {
						menu.style.top = `${top}px`;
						menu.style.maxHeight = `${maxH}px`;
					}
					if (menu.dataset) menu.dataset.placement = p;
					menu.setAttribute?.("data-placement", p);
				};

				if (isShortsTrigger) {
					setPlacement(
						"left",
						Math.max(
							margin,
							Math.min(triggerTop - 20, vh - menuHeight - margin),
						),
						Math.max(140, Math.min(480, vh - margin * 2)),
					);
				} else if (openUpwards) {
					const maxH = Math.max(140, Math.min(440, spaceAbove - gap));
					const actualH =
						menu.offsetHeight || Math.min(menuHeight, maxH);
					setPlacement(
						"top",
						Math.max(margin, triggerTop - gap - actualH),
						maxH,
					);
				} else {
					setPlacement(
						"bottom",
						Math.min(triggerBottom + gap, vh - 60),
						Math.max(140, Math.min(440, spaceBelow - gap)),
					);
				}

				let left = triggerLeft;
				if (
					isShortsTrigger &&
					triggerLeft - menuWidth - gap >= margin
				) {
					left = triggerLeft - menuWidth - gap;
				} else if (left + menuWidth > vw - margin) {
					left = Math.max(margin, vw - menuWidth - margin);
				}
				if (left < margin) left = margin;
				menu.style.left = `${left}px`;
				core.fitMenuToViewport?.(menu);
			};

			positionMenu();

			const onClick = (event) => {
				if (
					!menu.contains(event.target) &&
					!trigger.contains(event.target)
				) {
					this.closeMenu();
				}
			};
			const onKeyDown = (event) => {
				if (event.key === "Escape") {
					this.closeMenu();
				}
			};
			const onScrollOrResize = (event) => {
				if (
					event?.type === "scroll" &&
					(event.target === menu ||
						(menu.contains && menu.contains(event.target)))
				) {
					return;
				}
				if (event?.type === "resize") {
					positionMenu();
					return;
				}
				this.closeMenu();
			};
			document.addEventListener("click", onClick, true);
			document.addEventListener("keydown", onKeyDown, true);
			if (typeof window !== "undefined") {
				window.addEventListener("resize", onScrollOrResize, true);
				window.addEventListener("scroll", onScrollOrResize, true);
			}
			this._menuListeners = {
				onClick,
				onKeyDown,
				onResize: onScrollOrResize,
				onScroll: onScrollOrResize,
			};
		},

		syncUi({ routeChanged = false } = {}) {
			const surface = this.getSurface();
			const videoId = this.invalidateIfChanged();
			if (!surface || !videoId) {
				for (const button of document.querySelectorAll?.(
					'[data-appya-download^="youtube-"]',
				) || [])
					button.remove();
				for (const host of document.querySelectorAll?.(
					".youtube-shorts-download-host, .youtube-shorts-quality-host, .youtube-shorts-playlist-host",
				) || [])
					host.remove();
				return;
			}
			if (!routeChanged && surface === "watch" &&
				this._syncedActionRoot?.isConnected &&
				this._syncedVideoId === videoId &&
				this._syncedActionRoot.querySelector?.('[data-appya-download="youtube-video"]') &&
				this._syncedActionRoot.querySelector?.('[data-appya-download="youtube-thumbnail"]'))
				return;
			const actionRoot = this.findYoutubeActionContainer(surface);
			if (actionRoot) {
				this._syncedActionRoot = actionRoot;
				this._syncedVideoId = videoId;
				if (surface === "shorts") {
					this.syncShortsButton(actionRoot, videoId);
				} else {
					this.syncButton(actionRoot, videoId, "video");
					this.syncButton(actionRoot, videoId, "thumbnail");
				}
			}
			this.updateButtons();
			this.loadQuality().catch(() => {});
			if (this.jobLookupKey !== videoId) {
				this.jobLookupKey = videoId;
				this.loadJob().catch(() => {});
			}
			// Resolving formats is demand driven: opening the page only mounts the button.
		},

		updateButtons() {
			const buttons = document.querySelectorAll?.('[data-appya-download^="youtube-"]');
			if (!buttons?.length) return;
			const currentVideoId = this.getVideoId();
			const formats = currentVideoId && this.currentEntity?.id === currentVideoId
				? this.getFormats().filter((format) => format.capability?.canDownload !== false) : [];
			for (const button of buttons) {
				const isCurrent = button.dataset.videoId === currentVideoId;
				if (button.dataset.appyaDownload === "youtube-thumbnail") {
					button.disabled = !isCurrent;
					button.title = "Форматы и обложка";
					continue;
				}

				const isShortsQuality =
					button.dataset.appyaDownload === "youtube-shorts-quality";
				if (isShortsQuality) {
					const selectedQuality = isCurrent ? this.getShortsSelectedMedia(formats) : null;
					button.disabled = !isCurrent;
					button.setAttribute("aria-busy", "false");
					button.setAttribute("aria-disabled", String(button.disabled));
					button.classList?.toggle?.("ytSpecButtonShapeNextDisabled", button.disabled);
					button.title = selectedQuality
						? `Качество Shorts: ${selectedQuality.quality || `${selectedQuality.height || "?"}p`}`
						: "Выбрать качество Shorts";
					continue;
				}

				const isShorts =
					button.dataset.appyaDownload === "youtube-shorts";
				const job =
					isCurrent && this.currentJob?.entityId === currentVideoId
						? this.currentJob
						: null;
				const view = core.jobState.presentation(job);
				const { active, percent: progress } = view;
				const starting = Boolean(
					this.startingDownload &&
					this.downloadStartVideoId === currentVideoId,
				);
				const mediaReady = isCurrent && formats.length > 0;
				const phase = active
					? ["muxing", "waiting_network"].includes(view.phase) ? view.phase
						: ["downloading", "processing", "saving"].includes(view.state) ? "downloading" : "queued"
					: starting ? "queued"
					: this.pendingIntent && !mediaReady ? "resolving"
					: view.success ? "completed" : view.retryable ? "interrupted"
					: mediaReady ? "ready" : this.resolver.state;
				const selected = isShorts
					? this.getShortsSelectedMedia(isCurrent ? formats : [])
					: this.getSelectedMedia(isCurrent ? formats : []);
				const is4K =
					/2160/i.test(selected?.quality || "") ||
					(selected?.height && selected.height >= 2160);
				const is2K =
					!is4K &&
					(/1440/i.test(selected?.quality || "") ||
						(selected?.height && selected.height >= 1440));
				const qualityText = is4K
					? "4K"
					: is2K
						? "2K"
						: selected?.quality || "видео";
				const label = active || view.terminal
					? core.jobState.describe({ ...job, kind: job.kind || "video", percent: progress })
					: starting ? "Запускаем…"
					: phase === "unsupported" ? "Недоступно"
					: phase === "resolving" ? "Определяем…"
					: isShorts ? "Скачать" : `Скачать ${qualityText}`;
				if (isShorts) {
					const host =
						button.closest?.(".youtube-shorts-download-host") ||
						button.parentNode;
					const labelSpan = host?.querySelector?.(
						".youtube-shorts-label",
					);
					const shortLabel = job?.state === "completed" ? "Готово"
						: view.retryable ? "Повторить"
						: active ? (job.state === "saving" ? "Сохранение"
							: ({ audio: "Звук…", muxing: "Сборка…", waiting_network: "Сеть…" })[job.phase]
								|| (Number.isFinite(progress) ? Math.floor(progress) + "%" : "Загрузка…"))
						: starting || phase === "resolving" ? "Загрузка…"
						: phase === "unsupported" ? "Недоступно" : "Скачать";
					if (labelSpan && labelSpan.textContent !== shortLabel)
						labelSpan.textContent = shortLabel;

					button.dataset.phase = phase;
					button.setAttribute(
						"aria-busy",
						[
							"resolving",
							"queued",
							"downloading",
							"waiting_network",
							"muxing",
						].includes(phase)
							? "true"
							: "false",
					);
				} else {
					this.setButtonState(button, { phase, progress, label });
				}

				button.disabled =
					!isCurrent ||
					active ||
					starting ||
					Boolean(this.pendingIntent && !mediaReady);
				if (isShorts) {
					button.setAttribute("aria-disabled", String(button.disabled));
					button.classList?.toggle?.("ytSpecButtonShapeNextDisabled", button.disabled);
				}
				button.title =
					this.resolver.error && !active && !mediaReady
						? this.resolver.error
						: isShorts
							? (job ? label : "Скачать Shorts · " + (selected?.quality || "лучшее качество"))
							: label;
			}
		},

		syncButton(actionRoot, videoId, kind) {
			const name =
				kind === "thumbnail" ? "youtube-thumbnail" : "youtube-video";
			const selector = `[data-appya-download="${name}"]`;
			const matches = Array.from(document.querySelectorAll(selector));
			let button = matches.shift();
			for (const extra of matches) extra.remove();
			if (!button) {
				button = core.createActionButton({
					downloadType: name,
					className: `yyidl-download-button youtube-${kind}-button`,
					ariaLabel:
						kind === "thumbnail"
							? "Форматы и обложка"
							: "Скачать видео",
					title:
						kind === "thumbnail" ? "Форматы и обложка" : "Скачать",
					icons: globalThis.appYa.icons,
				});
				button.type = "button";
				const reference = actionRoot.querySelector?.(
					"button.yt-spec-button-shape-next, yt-button-view-model button, ytd-button-renderer button",
				);
				core.copyNativeButtonClasses(button, reference, {
					exclude: ["disabled", "selected", "active", "focused"],
				});
				button.setAttribute("data-appya-source", "youtube");
				if (kind === "thumbnail") button.textContent = "▾";
				else
					this.setButtonState(button, {
						phase: "resolving",
						label: "Определяем…",
					});
				button.setAttribute(
					"aria-label",
					kind === "thumbnail"
						? "Форматы и обложка"
						: "Скачать видео",
				);
				button.title =
					kind === "thumbnail" ? "Форматы и обложка" : "Скачать";
				button.addEventListener("click", async (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (button.disabled) return;
					let version;
					try {
						this.syncClickedVideo(button);
						version = this.routeVersion;
						if (kind === "thumbnail") this.showMenu(button);
						else {

							const selected = this.getSelectedMedia();
							await this.requestDownload(
								"video",
								selected?.id || null,
							);
						}
					} catch (error) {
						if (version != null && !this.isCurrentRoute(version)) return;
						console.warn("[appYa/youtube]", error.message);
						this.resolver.error = error.message;
						this.setButtonState(button, {
							phase: "error",
							label: "Ошибка",
						});
						button.title =
							error.message || "Не удалось определить медиа";
						this.showToast(error.message || "Ошибка скачивания");
						if (typeof setTimeout === "function") {
							setTimeout(() => {
								if (version != null && !this.isCurrentRoute(version)) return;
								if (this.resolver.error !== error.message) return;
								this.resolver.error = null;
								this.updateButtons();
							}, 3000);
						}
					}
				});
			}
			button.dataset.videoId = videoId;
			if (button.parentNode !== actionRoot)
				actionRoot.appendChild(button);
		},

		createShortsAction(actionRoot, kind, text, title, onClick) {
			const quality = kind === "quality";
			const host = document.createElement("div");
			host.className = "ytSpecButtonViewModelHost ytwReelActionBarViewModelHostDesktopActionButton youtube-shorts-" + kind + "-host";
			const classes = "ytSpecButtonShapeNextHost ytSpecButtonShapeNextTonal ytSpecButtonShapeNextMono ytSpecButtonShapeNextSizeL ytSpecButtonShapeNextIconButton";
			const reference = Array.from(actionRoot.children || []).filter((child) =>
				!String(child.className || "").includes("youtube-shorts-"),
			).map((child) => child.querySelector?.("button.ytSpecButtonShapeNextTonal.ytSpecButtonShapeNextMono"))
				.find(Boolean);
			const modifiers = String(reference?.className || "").split(/\s+/).filter((cls) =>
				/^ytSpecButtonShapeNext(?:EnableBackdropFilterExperiment|MainstageIconSize|MainstagePadding)$/.test(cls),
			).join(" ");
			host.innerHTML = `
				<label class="ytSpecButtonShapeWithLabelHost">
					<button type="button" aria-disabled="false" data-appya-source="youtube">
						<div aria-hidden="true" class="ytSpecButtonShapeNextIcon ytSpecButtonShapeNextElevatedContent youtube-shorts-icon-container">
							<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path/></svg>
						</div>
					</button>
					<div class="ytSpecButtonShapeWithLabelLabel youtube-shorts-label-container"><span class="ytAttributedStringHost ytAttributedStringTextAlignmentCenter youtube-shorts-label" role="text"></span></div>
				</label>`;
			const button = host.querySelector("button");
			button.className = [classes, modifiers, quality ? "youtube-shorts-quality-button" : "youtube-shorts-button"].filter(Boolean).join(" ");
			button.setAttribute("aria-label", title);
			button.title = title;
			button.dataset.appyaDownload = quality ? "youtube-shorts-quality" : "youtube-shorts";
			button.querySelector("path").setAttribute("d", quality
				? "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm3 4v6m4-6v6m-4-3h4m3-3v6h1a3 3 0 1 0 0-6h-1"
				: "M12 3v12m-5-5 5 5 5-5M4 20h16");
			host.querySelector(".youtube-shorts-label").textContent = text;
			button.addEventListener("click", onClick);
			return { host, button };
		},

		syncShortsButton(actionRoot, videoId) {
			const keepOneHost = (selector) => {
				const hosts = Array.from(document.querySelectorAll?.(selector) || []);
				const first = hosts.shift() || null;
				for (const extra of hosts) extra.remove?.();
				return first;
			};
			let host = keepOneHost(".youtube-shorts-download-host");
			let qualityHost = keepOneHost(".youtube-shorts-quality-host");
			// Remove the legacy extension shortcut without touching YouTube’s Save action.
			for (const old of document.querySelectorAll?.(".youtube-shorts-playlist-host") || []) old.remove?.();

			for (const old of document.querySelectorAll?.(
				'[data-appya-download="youtube-video"], [data-appya-download="youtube-thumbnail"]',
			) || []) old.remove?.();

			let button = host?.querySelector?.('button[data-appya-download="youtube-shorts"]');
			if (!host || !button) {
				host?.remove?.();
				const download = this.createShortsAction(actionRoot, "download", "Скачать", "Скачать Shorts", async (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (button.disabled) return;
					let version;
					try {
						this.syncClickedVideo(button);
						version = this.routeVersion;
						const selected = this.getShortsSelectedMedia();
						await this.requestDownload("video", selected?.id || null, { preferBest: !this.shortsSelectedFormatId });
					} catch (error) {
						if (version != null && !this.isCurrentRoute(version)) return;
						console.warn("[appYa/youtube]", error.message);
						this.showToast(error.message || "Ошибка скачивания");
					}
				});
				({ host, button } = download);
			}

			let qualityButton = qualityHost?.querySelector?.('button[data-appya-download="youtube-shorts-quality"]');
			if (!qualityHost || !qualityButton) {
				qualityHost?.remove?.();
				const quality = this.createShortsAction(actionRoot, "quality", "Качество", "Выбрать качество Shorts", (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (qualityButton.disabled) return;
					try {
						this.syncClickedVideo(qualityButton);
						this.showMenu(qualityButton);
					} catch (error) {
						this.showToast(error.message || "Ошибка");
					}
				});
				qualityHost = quality.host;
				qualityButton = quality.button;
			}

			for (const node of [button, host, qualityButton, qualityHost]) {
				if (node) node.dataset.videoId = videoId;
			}
			const pivot = actionRoot.querySelector?.("pivot-button-view-model");
			for (const node of [host, qualityHost]) {
				if (!node || node.parentNode === actionRoot) continue;
				if (pivot) actionRoot.insertBefore(node, pivot);
				else actionRoot.appendChild(node);
			}
		},
	};
};
