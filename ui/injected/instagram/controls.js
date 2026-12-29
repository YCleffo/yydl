"use strict";

// Methods run on the site adapter in the isolated content world.
globalThis.createInstagramControls = ({ core, mediaApi, reelStates, removeAll }) => {
	function renderDownloadIcon(button, label) {
		button.innerHTML = '<svg class="instagram-download-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v10.17l3.59-3.58L18 11l-6 6-6-6 1.41-1.41L11 13.17V3zm-5 16h12v2H6v-2z"/></svg>';
		if (label !== undefined) {
			const span = document.createElement("span");
			span.textContent = label;
			button.appendChild(span);
		}
	}

	return {
		updateButtons() {
			const job = this.currentJob;
			if (!job) return;
			for (const controls of document.querySelectorAll?.(".instagram-reel-controls") || []) {
				if (controls.dataset.entityId !== String(job.entityId)) continue;
				for (const button of controls.querySelectorAll?.(".instagram-reel-download, .instagram-reel-audio") || []) {
					if (button.dataset.kind !== job.kind) continue;
					const name = core.jobState.kindLabel(job.kind);
					const active = core.jobState.isActive(job);
					const text = job.state === "completed" ? `${name} скачано` : active
						? `${name} · ${Number.isFinite(job.percent) && job.state === "downloading" ? `${job.percent}%` : job.state === "queued" ? "в очереди" : job.state === "saving" ? "сохранение" : job.state === "downloading" ? "загрузка" : "обработка"}`
						: "Повторить";
					const label = button.querySelector?.("span");
					if (label && label.textContent !== text) label.textContent = text;
					button.disabled = active;
					button.dataset.state = job.state;
					button.title = core.jobState.describe(job);
				}
			}
		},

		mountToolbarButton(article, state) {
			const target = this.findToolbarTarget(article);
			if (!target || !state.entity?.items?.length) return;
			target.saveCell.classList?.add("instagram-save-group");
			let slot = target.saveCell.querySelector?.(
				":scope > .instagram-toolbar-slot",
			);
			if (!slot) {
				slot = document.createElement("div");
				slot.className = "instagram-ui instagram-toolbar-slot";
				target.saveCell.insertBefore(
					slot,
					target.saveCell.firstChild || null,
				);
			}
			let button = slot.querySelector?.(".instagram-toolbar-button");
			if (!button) {
				button = core.createActionButton({
					className: "instagram-toolbar-button",
					renderIcon: renderDownloadIcon,
					onClick: async () => {
						try {
							const fresh = await this.resolveArticle(
								article,
								true,
							);
							if (!fresh?.entity?.items?.length)
								throw new Error(
									"Instagram пока не отдал файлы этой карточки",
								);
							const expected = Number(
								fresh.expectedCount ||
									mediaApi.carouselExpectedCount?.(article) ||
									0,
							);
							if (expected > fresh.entity.items.length)
								throw new Error(
									"Instagram пока отдал " +
										fresh.entity.items.length +
										" из " +
										expected +
										" файлов карусели — откройте следующий слайд и повторите",
								);
							await this.enqueueEntity(
								fresh.entity,
								fresh.entity.items,
							);
						} catch (error) {
							this.showToast(error?.message || "Ошибка загрузки");
						}
					},
				});
				slot.appendChild(button);
			}
			button.dataset.entityId = state.entity.id;
			const expected = Number(
				state.expectedCount ||
					mediaApi.carouselExpectedCount?.(article) ||
					0,
			);
			const found = state.entity.items.length;
			const label =
				expected > found
					? "Скачать публикацию — найдено " +
						found +
						" из " +
						expected
					: found > 1
						? "Скачать всю публикацию (" + found + ")"
						: "Скачать публикацию";
			button.setAttribute("aria-label", label);
			button.title = label;
		},

		mountArticleUi(article, state) {
			if (!article || !state.entity) return;
			this.mountToolbarButton(article, state);
			const live = new Set((state.bindings || []).map((b) => b.itemId));
			for (const old of Array.from(
				article.querySelectorAll?.(".instagram-item-button") || [],
			)) {
				if (!live.has(old.dataset.itemId)) old.remove();
			}
			for (const binding of state.bindings || []) {
				const host = this.mediaHost(binding.element, article);
				if (!host || !binding.itemId) continue;
				host.classList?.add("instagram-media-host");
				let button = Array.from(host.children || []).find(
					(child) =>
						child.classList?.contains("instagram-item-button") &&
						child.dataset.itemId === binding.itemId,
				);
				if (!button) {
					button = core.createActionButton({
						className: "instagram-ui instagram-item-button",
						renderIcon: renderDownloadIcon,
						onClick: async () => {
							try {
								const fresh = await this.resolveArticle(
									article,
									true,
								);
								const item = fresh?.entity?.items?.find(
									(x) => x.id === button.dataset.itemId,
								);
								if (!item)
									throw new Error(
										"Слайд изменился — нажмите ещё раз",
									);
								await this.enqueueItem(fresh.entity, item);
								this.showToast(
									item.kind === "video"
										? "Видео добавлено в загрузки"
										: "Фото добавлено в загрузки",
								);
							} catch (error) {
								this.showToast(
									error?.message || "Ошибка загрузки",
								);
							}
						},
					});
					host.appendChild(button);
				}
				if (
					binding.kind === "video" ||
					binding.element?.tagName === "VIDEO"
				) {
					this.mountVideoControls(binding.element, host);
				}
				button.dataset.itemId = binding.itemId;
				const label =
					binding.kind === "video" ? "Скачать видео" : "Скачать фото";
				button.setAttribute("aria-label", label);
				button.title = label;
			}
		},

		mountStoryToolbarButton() {
			const pageRef = this.getPageRef();
			if (pageRef?.surface !== "story") return null;
			const target = this.findStoryToolbarTarget();
			if (!target) return null;
			const menuCell = target.menuButton?.parentElement;
			const controlsRow = menuCell?.parentElement;
			const hasOtherControl = (parent, excluded) =>
				Array.from(parent?.children || []).some(
					(child) => child !== excluded && child.getAttribute?.("role") === "button",
				);
			const useOuterRow =
				controlsRow &&
				!hasOtherControl(menuCell, target.menuButton) &&
				hasOtherControl(controlsRow, menuCell);
			const row = useOuterRow ? controlsRow : target.row;
			const before = useOuterRow ? menuCell : target.menuButton;

			for (const stale of Array.from(
				document.querySelectorAll?.(".instagram-story-slot") || [],
			)) {
				stale.remove();
			}
			for (const stale of Array.from(
				document.querySelectorAll?.(".instagram-story-toolbar-button") || [],
			)) {
				if (stale.parentElement !== row) stale.remove();
			}
			removeAll(".instagram-story-fallback-button");

			let button = Array.from(row.children || []).find((child) =>
				child.classList?.contains("instagram-story-toolbar-button"),
			);
			if (!button) {
				button = core.createActionButton({
					className: "instagram-ui instagram-story-button instagram-story-toolbar-button",
					renderIcon: renderDownloadIcon,
					ariaLabel: "Скачать историю",
					title: "Скачать историю",
					onClick: async () => {
						try {
							const liveTarget = this.findStoryToolbarTarget();
							const liveScope =
								liveTarget?.scope ||
								this.storyScopeFromNode(button) ||
								target.scope;
							await this.downloadStoryFromScope(liveScope, null);
						} catch (error) {
							this.showToast(
								error?.message || "Не удалось скачать историю",
							);
						}
					},
				});
			}
			const children = Array.from(row.children || []);
			if (children.indexOf(button) !== children.indexOf(before) - 1) {
				row.insertBefore(button, before || null);
			}
			delete button.dataset.itemId;
			return { ...target, row, button };
		},

		mountStoryFallbackButton(scope) {
			removeAll(".instagram-story-fallback-button");
			if (!scope || !this.entity) return;
			try {
				const rect = scope.getBoundingClientRect?.();
				if (
					!rect ||
					rect.width < 240 ||
					rect.height < 320 ||
					rect.width > 950
				)
					return;
			} catch (_) {
				return;
			}
			scope.classList?.add(
				"instagram-media-host",
				"instagram-story-active-host",
			);
			const button = core.createActionButton({
				className:
					"instagram-ui instagram-story-button instagram-story-fallback-button",
				renderIcon: renderDownloadIcon,
				ariaLabel: "Скачать историю",
				title: "Скачать историю",
				onClick: async () => {
					try {
						await this.downloadStoryFromScope(scope, null);
					} catch (error) {
						this.showToast(
							error?.message || "Не удалось скачать историю",
						);
					}
				},
			});
			scope.appendChild(button);
		},

		closeQualityMenu() {
			removeAll(".instagram-quality-menu");
		},

		openReelQualityMenu(anchor, reelState, item) {
			this.closeQualityMenu();
			const formats = core.formatPlanner
				.list(item)
				.filter(
					(rep) => rep.capability?.canDownload !== false && rep.url,
				);
			if (!formats.length) return;
			const currentSelected =
				reelState?.selectedFormatId || this.selectedFormatId;
			const menu = core.createQualityMenu({
				anchor,
				options: formats.map((rep) => ({
					id: rep.id,
					label: core.formatPlanner.label(rep),
					rep,
				})),
				selectedId: currentSelected,
				menuClassName: "instagram-ui instagram-quality-menu",
				optionClassName: "instagram-quality-option",
				onSelect: (opt) => {
					const rep = opt.rep;
					if (reelState) reelState.selectedFormatId = rep.id || null;
					this.selectedFormatId = rep.id || null;
					const q = core.formatPlanner.getNumericQuality(rep);
					this.selectedQuality = q || null;
					this.defaultQuality = q ? `${q}` : "best";
					core.qualityPreferences.save("appya_instagram_quality", this.defaultQuality).catch(() => {});
					const fl = core.formatPlanner.label(rep);
					anchor.dataset.quality = fl;
					anchor
						.querySelector?.(".instagram-quality-label")
						?.replaceChildren(document.createTextNode(fl));
					this.closeQualityMenu();
				},
			});
			if (menu) menu.classList.add("instagram-ui");
		},

		mountReelControls(scope = this.findActiveReelScope()) {
			if (!scope) return null;
			const target = this.findReelActionTarget(scope);
			if (!target) return null;

			const reelVideo = scope?.querySelector?.("video");
			if (reelVideo) {
				const reelHost =
					this.mediaHost(reelVideo, scope) || reelVideo.parentElement;
				if (reelHost) {
					reelHost.classList?.add("instagram-media-host");
					this.mountVideoControls(reelVideo, reelHost);
				}
			}

			// Ensure only ONE active Reel control block exists on the entire page
			for (const stale of Array.from(
				document.querySelectorAll?.(".instagram-reel-controls") || [],
			)) {
				if (stale.parentElement !== target.container) stale.remove();
			}

			let controls = Array.from(target.container.children || []).find(
				(child) => child.classList?.contains("instagram-reel-controls"),
			);
			if (!controls) {
				controls = document.createElement("div");
				controls.className = "instagram-ui instagram-reel-controls";
				const insertBeforeTarget =
					target.moreCell?.parentElement === target.container
						? target.moreCell
						: target.saveCell?.nextSibling || target.saveCell;
				target.container.insertBefore(
					controls,
					insertBeforeTarget || null,
				);
			}

			const state = reelStates.get(scope);
			const entity =
				state?.entity ||
				(this.findActiveReelScope() === scope ? this.entity : null);
			const item =
				entity?.items?.find(
					(candidate) => candidate.kind === "video",
				) || null;
			const isReady = Boolean(entity && item && entity.id !== "reels");

			let download = controls.querySelector?.(".instagram-reel-download");
			if (!download) {
				download = document.createElement("button");
				download.type = "button";
				download.className =
					"instagram-reel-action instagram-reel-download";
				renderDownloadIcon(download, "");
				download.addEventListener("click", async (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (download.disabled) return;
					const currentScope = this.findActiveReelScope() || scope;
					const liveContext = this.getLiveReelContext(currentScope);
					let liveState = reelStates.get(currentScope) || state;
					const isRetry = Boolean(
						liveState?.status === "error" ||
						state?.status === "error",
					);

					download.disabled = true;
					const span = download.querySelector("span");
					if (span) span.textContent = "Определяем…";
					download.dataset.state = "resolving";

					try {
						if (
							isRetry ||
							!liveState?.entity ||
							liveState.key !== liveContext.key ||
							liveState.entity.id === "reels"
						) {
							liveState = await this.resolveReelScope(
								currentScope,
								this.getPageRef(),
								true,
							);
						}

						const liveEntity = liveState?.entity;
						const liveVideo = liveEntity?.items?.find(
							(candidate) => candidate.kind === "video",
						);

						if (
							!liveEntity ||
							!liveVideo ||
							liveEntity.id === "reels"
						) {
							throw new Error(
								"Не удалось точно определить текущий Reel",
							);
						}

						const formatId =
							liveState.selectedFormatId ||
							core.formatPlanner.select(liveVideo, {
								quality:
									this.selectedQuality || this.defaultQuality,
							})?.id ||
							null;
						await this.enqueueItem(liveEntity, liveVideo, formatId);
						this.showToast("Reel добавлен в загрузки");
					} catch (error) {
						this.showToast(error?.message || "Ошибка загрузки");
						if (liveState) liveState.status = "error";
						this.mountReelControls(currentScope);
					} finally {
						const readyNow = Boolean(
							liveState?.entity &&
							liveState.entity.id !== "reels",
						);
						download.disabled =
							!readyNow && liveState?.status !== "error";
					}
				});
				controls.appendChild(download);
			}

			const isError = !isReady && state?.status === "error";
			controls.dataset.entityId = String(entity?.id || "");
			download.dataset.kind = "video";
			download.disabled = !isReady && !isError;
			const text = isReady
				? "Скачать"
				: isError
					? "Повторить"
					: "Определяем…";
			const title = isReady
				? "Скачать Reel"
				: isError
					? "Не удалось определить Reel — нажать для повтора"
					: "Определяем…";
			download.setAttribute("aria-label", title);
			download.setAttribute("title", title);
			const labelSpan = download.querySelector("span");
			if (labelSpan && labelSpan.textContent !== text)
				labelSpan.textContent = text;
			if (isReady) {
				if (download.dataset.state) delete download.dataset.state;
			} else {
				download.dataset.state = isError ? "error" : "resolving";
			}

			let quality = controls.querySelector?.(".instagram-reel-quality");
			if (isReady) {
				const formats = core.formatPlanner
					.list(item)
					.filter(
						(rep) =>
							rep.capability?.canDownload !== false && rep.url,
					);
				const selected =
					(formats.length
						? core.formatPlanner.select(item, {
								formatId: state?.selectedFormatId,
								quality:
									this.selectedQuality || this.defaultQuality,
							}) || formats[0]
						: null) ||
					item?.representations?.[0] ||
					null;
				if (formats.length >= 1 || selected) {
					if (!quality) {
						quality = document.createElement("button");
						quality.type = "button";
						quality.className =
							"instagram-reel-action instagram-reel-quality";
						quality.innerHTML =
							'<span class="instagram-quality-glyph">HD</span><span class="instagram-quality-label"></span>';
						quality.addEventListener("click", (event) => {
							event.preventDefault();
							event.stopPropagation();
							const liveScope =
								this.findActiveReelScope() || scope;
							const liveState =
								reelStates.get(liveScope) || state;
							const liveEntity = liveState?.entity || entity;
							const liveItem =
								liveEntity?.items?.find(
									(candidate) => candidate.kind === "video",
								) || item;
							this.openReelQualityMenu(quality, liveState, liveItem);
						});
						controls.appendChild(quality);
					}
					const labelEl = quality.querySelector?.(
						".instagram-quality-label",
					);
					const labelText = selected
						? core.formatPlanner.label(selected)
						: quality.dataset.quality || "Качество";
					if (labelEl && labelEl.textContent !== labelText) {
						labelEl.replaceChildren(
							document.createTextNode(labelText),
						);
					}
					quality.dataset.quality = labelText;
				} else if (
					quality &&
					formats.length === 0 &&
					!item?.representations?.length
				) {
					quality.remove();
				}
			}

			let audioButton = controls.querySelector?.(".instagram-reel-audio");
			const audioAvailable = isReady && Boolean(core.downloadPlanner.audioTrack({ entity, item }));
			if (audioAvailable && !audioButton) {
				audioButton = document.createElement("button");
				audioButton.type = "button";
				audioButton.className = "instagram-reel-action instagram-reel-audio";
				audioButton.dataset.kind = "audio";
				renderDownloadIcon(audioButton, "Аудио");
				audioButton.title = "Скачать аудиодорожку (M4A)";
				audioButton.addEventListener("click", async (event) => {
					event.preventDefault(); event.stopPropagation();
					if (audioButton.disabled) return;
					audioButton.disabled = true;
					try { await this.downloadCurrent("audio"); }
					catch (error) { this.showToast(error.message || "Ошибка загрузки аудио"); }
					finally { audioButton.disabled = false; }
				});
				controls.appendChild(audioButton);
			}
			if (audioButton) audioButton.hidden = !audioAvailable;
			this.updateButtons();
			return controls;
		},

		mountAudioPageButton() {
			const pageRef = this.getPageRef();
			if (
				pageRef?.surface !== "audio" ||
				!this.entity?.items?.some((item) => item.kind === "audio")
			)
				return null;
			let button = document.querySelector?.(".instagram-audio-download");
			if (button) return button;
			const main = document.querySelector?.("main") || document.body;
			const heading =
				main?.querySelector?.("h1, h2") ||
				main?.firstElementChild ||
				main;
			if (!heading?.parentElement) return null;
			button = core.createActionButton({
				className: "instagram-ui instagram-audio-download",
				renderIcon: (node) => renderDownloadIcon(node, "Скачать аудио"),
				onClick: async () => {
					try {
						await this.downloadCurrent("audio");
						this.showToast("Аудио добавлено в загрузки");
					} catch (error) {
						this.showToast(
							error?.message || "Не удалось скачать аудио",
						);
					}
				},
			});
			heading.parentElement.insertBefore(button, heading.nextSibling);
			return button;
		},

		mountContextMenuDownloads() {
			const context = this.lastMenuContext;
			if (!context || Date.now() - Number(context.capturedAt || 0) > 8000)
				return;
			for (const dialog of Array.from(
				document.querySelectorAll?.('[role="dialog"], [role="menu"]') ||
					[],
			)) {
				if (dialog.querySelector?.(".instagram-context-download"))
					continue;
				const text = String(dialog.textContent || "");
				if (
					!/(Пожаловаться|Об аккаунте|Копировать ссылку|Поделиться|Отмена|Report|About this account|Copy link|Share|Cancel)/i.test(
						text,
					)
				)
					continue;
				const rows = Array.from(
					dialog.querySelectorAll?.(
						'button, [role="button"], a[role="link"]',
					) || [],
				).filter(
					(row) =>
						!row.closest?.(".instagram-ui") &&
						String(row.textContent || "").trim(),
				);
				const template = rows[0];
				if (!template?.parentElement) continue;
				const button = document.createElement("button");
				button.type = "button";
				button.className =
					`${template.className || ""} instagram-ui instagram-context-download`.trim();
				button.textContent = "Скачать";
				button.setAttribute("aria-label", "Скачать");
				button.dataset.appyaContext = "download";
				button.addEventListener("click", async (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (button.disabled) return;
					button.disabled = true;
					try {
						await this.downloadMenuContext(context);
						this.showToast("Добавлено в загрузки");
					} catch (error) {
						this.showToast(error?.message || "Ошибка загрузки");
					} finally {
						button.disabled = false;
					}
				});
				template.parentElement.insertBefore(button, template);
			}
		},

		mountRouteUi() {
			const pageRef = this.getPageRef();
			if (pageRef?.surface === "story") {
				const toolbar = this.mountStoryToolbarButton();
				const scope =
					toolbar?.scope ||
					mediaApi.storyViewerScope?.(document) ||
					document.body;
				for (const old of Array.from(
					document.querySelectorAll?.(".instagram-item-button") || [],
				))
					old.remove();
				if (toolbar) {
					for (const old of Array.from(
						document.querySelectorAll?.(
							".instagram-story-fallback-button",
						) || [],
					))
						old.remove();
				} else if (this.entity) {
					this.mountStoryFallbackButton(scope);
				}
				return;
			}
			const activeScope = this.findActiveReelScope();
			const hasReelActionTarget = Boolean(
				activeScope && this.findReelActionTarget(activeScope),
			);
			if (
				pageRef?.surface === "reel" ||
				pageRef?.surface === "reels_feed" ||
				hasReelActionTarget
			) {
				for (const old of Array.from(
					document.querySelectorAll?.(".instagram-item-button") || [],
				))
					old.remove();
				this.mountReelControls(activeScope || document.body);
				return;
			}
			if (!this.entity) return;
			if (pageRef?.surface === "audio") {
				this.mountAudioPageButton();
				return;
			}
			const scope = this.findArticleForRef(pageRef) || document.body;
			const state = { entity: this.entity, bindings: this.bindings };
			if (scope?.tagName === "ARTICLE") this.mountArticleUi(scope, state);
			else {
				for (const binding of this.bindings) {
					const host = this.mediaHost(binding.element, scope);
					if (!host || !binding.itemId) continue;
					host.classList?.add("instagram-media-host");
					if (
						binding.kind === "video" ||
						binding.element?.tagName === "VIDEO"
					) {
						this.mountVideoControls(binding.element, host);
					}
					if (
						Array.from(host.children || []).some((child) =>
							child.classList?.contains("instagram-item-button"),
						)
					)
						continue;
					const button = document.createElement("button");
					button.type = "button";
					button.className = "instagram-ui instagram-item-button";
					renderDownloadIcon(button);
					button.dataset.itemId = binding.itemId;
					button.title =
						binding.kind === "video"
							? "Скачать видео"
							: "Скачать фото";
					button.addEventListener("click", async (event) => {
						event.preventDefault();
						event.stopPropagation();
						try {
							await this.resolveCurrent(true);
							const item = this.entity?.items?.find(
								(x) => x.id === button.dataset.itemId,
							);
							if (!item) throw new Error("Элемент изменился");
							await this.enqueueItem(this.entity, item);
							this.showToast("Добавлено в загрузки");
						} catch (error) {
							this.showToast(error?.message || "Ошибка загрузки");
						}
					});
					host.appendChild(button);
				}
			}
		},

		showToast(message) {
			return core.showToast(message, {
				className: "instagram-ui instagram-toast",
				duration: 2600,
			});
		},

		syncUi({ routeChanged } = {}) {
			if (!this.matchesLocation(globalThis.location)) {
				this.cleanup();
				return;
			}
			this.installMenuHooks();
			this.mountContextMenuDownloads();
			const pageRef = this.getPageRef();
			const isReel = ["reel", "reels_feed"].includes(pageRef?.surface);
			if (!isReel && this.reelListenersInstalled) this.stopReelListeners();
			if (pageRef?.surface === "story") {
				this.clearVideoControls();
				this.mountStoryToolbarButton();
				const key = `${pageRef.surface}:${pageRef.id}`;
				const scope =
					mediaApi.storyViewerScope?.(document) || document.body;
				const nextSignature =
					mediaApi.scopeSignature?.(scope, pageRef) || "";
				const storyChanged = Boolean(
					nextSignature && nextSignature !== this.storySignature,
				);
				const identityChanged =
					routeChanged || key !== this.pageKey || storyChanged;
				if (identityChanged) {
					this.entity = null;
					this.bindings = [];
					this.pageKey = key;
					this.storySignature = nextSignature;
					this.resolveToken++;
				}
				this.resolveCurrent(
					identityChanged ||
						!this.entity ||
						Date.now() - this.lastResolveAt > 750,
				)
					.then(() => this.mountRouteUi())
					.catch(() => {});
				return;
			}
			this.syncVideoControls();
			if (routeChanged) {
				this.entity = null;
				this.bindings = [];
				this.selectedFormatId = null;
				this.pageKey = pageRef
					? `${pageRef.surface}:${pageRef.id}`
					: null;
				this.storySignature = "";
				this.resolveToken++;
			}
			if (isReel) {
				this.installReelListeners();
				const activeScope = this.findActiveReelScope() || document.body;
				this.observeReelScope(activeScope);
				this.mountReelControls(activeScope);
				const existingState = reelStates.get(activeScope);
				const liveContext = this.getLiveReelContext(activeScope);
				const currentKey = liveContext?.key || "";
				const needsResolve =
					routeChanged ||
					!existingState ||
					existingState.key !== currentKey ||
					(!existingState.entity &&
						existingState.status !== "error" &&
						!existingState.resolvePromise);
				if (needsResolve) {
					this.ensureQualityPreference()
						.then(() =>
							this.resolveReelScope(
								activeScope,
								pageRef,
								routeChanged,
							),
						)
						.then(() => this.mountRouteUi())
						.catch(() => {});
				}
				return;
			}
			if (pageRef && pageRef.surface === "audio") {
				this.ensureQualityPreference()
					.then(() =>
						this.resolveCurrent(
							routeChanged ||
								!this.entity ||
								Date.now() - this.lastResolveAt > 800,
						),
					)
					.then(() => this.mountRouteUi())
					.catch(() => {});
				return;
			}
			this.syncFeed()
				.then(() => this.mountContextMenuDownloads())
				.catch(() => {});
		},
	};
};
