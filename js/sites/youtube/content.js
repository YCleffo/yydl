(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const sites = (globalThis.appYaSites = globalThis.appYaSites || {});

	core.assertCapabilities(
		[
			"download.execute",
			"download.saveBlob",
			"ui.toast",
			"filename.build",
			"media.session",
		],
		"YouTubeAdapter",
	);

	if (!core.sources.get("youtube"))
		throw new Error("YouTube source definition not loaded");

	const resolvePageData = globalThis.appYaYoutubeResolvePageData;
	if (typeof resolvePageData !== "function")
		throw new Error("YouTube page resolver not loaded");

	const adapter = {
		id: "youtube",
		label: "YouTube",
		requiresAuth: false,
		currentKey: null,
		routeVersion: 0,
		routeSurface: null,
		currentEntity: null,
		resolvePromise: null,
		lastResolveAt: 0,
		resolver: { state: "idle", attempt: 0, error: null },
		intentKickPromise: null,
		session: null,
		getSession() {
			if (!this.session)
				this.session = core.createMediaSession({
					source: "youtube",
					adapter: this,
					isCurrentEntity: (id) => this.getVideoId() === id,
					onUpdate: (session) => {
						const job = session.getJob();
						if (!job || job.replacedByTaskId || !["failed", "interrupted"].includes(job.state) ||
							!["video", "audio"].includes(job.kind)) return;
						// The next retry resolves fresh URLs; rejected/duplicate events never reach this hook.
						this.currentEntity = null;
						this.resolver = { state: "unsupported", attempt: this.getResolveAttemptLimit(), error: job.error || null };
					},
				});
			return this.session;
		},
		currentJob: null,
		pendingIntent: null,
		startingDownload: false,
		downloadStartVideoId: null,
		downloadStartPromise: null,
		shortsSelectedFormatId: null,
		selectedFormatId: null,
		defaultQuality: "best",
		qualityLoaded: false,
		qualityPromise: null,
		jobLookupKey: null,
		thumbnailChecked: false,
		thumbnailPromise: null,
		matchesLocation(locationLike = globalThis.location) {
			return Boolean(
				locationLike &&
				/^(?:www\.|m\.)?youtube\.com$/i.test(
					locationLike.hostname || "",
				),
			);
		},
		getVideoId(locationLike = globalThis.location) {
			if (!locationLike) return null;
			const url = new URL(locationLike.href);
			const shortMatch = url.pathname.match(
				/^\/shorts\/([\w-]{11})(?:\/|$)/,
			);
			const id =
				shortMatch?.[1] ||
				(url.pathname === "/watch" ? url.searchParams.get("v") : null);
			return id && /^[\w-]{11}$/.test(id) ? id : null;
		},
		getSurface(locationLike = globalThis.location) {
			if (!this.getVideoId(locationLike)) return null;
			return /^\/shorts\//.test(locationLike.pathname)
				? "shorts"
				: "watch";
		},
		findYoutubeActionContainer(surface = this.getSurface()) {
			if (surface === "shorts") {
				const activeRoots = Array.from(
					document.querySelectorAll?.(
						"ytd-reel-video-renderer[is-active], yt-shorts-video-view-model[is-active], ytd-shorts[is-active]",
					) || [],
				);
				for (const root of activeRoots) {
					const local = root.querySelector?.(
						"reel-action-bar-view-model, .ytwReelActionBarViewModelHost, #actions",
					);
					if (local) return local;
				}
			}
			const selectors =
				surface === "shorts"
					? [
							"yt-shorts-video-view-model[is-active]",
							"ytd-reel-video-renderer[is-active]",
							"ytd-shorts[is-active]",
							"",
						].flatMap((r) =>
							[
								"reel-action-bar-view-model",
								".ytwReelActionBarViewModelHost",
								"#actions",
							].map((t) => (r ? `${r} ${t}` : t)),
						)
					: [
							"ytd-watch-metadata ytd-menu-renderer #top-level-buttons-computed",
							"ytd-watch-metadata #top-level-buttons-computed",
							"#below ytd-menu-renderer #top-level-buttons-computed",
							"ytd-watch-metadata ytd-menu-renderer",
						];
			for (const selector of selectors) {
				const candidate = document.querySelector(selector);
				if (candidate) return candidate;
			}
			return null;
		},
		invalidateIfChanged() {
			const videoId = this.getVideoId();
			const key = videoId ? `youtube:${videoId}` : null;
			const surface = this.getSurface();
			const surfaceChanged = this.routeSurface && this.routeSurface !== surface;
			this.routeSurface = surface;
			if (key !== this.currentKey || surfaceChanged) {
				this.routeVersion++;
				this._cancelThumbnailProbe?.();
				this._cancelThumbnailProbe = null;
				if (this.retryTimer && typeof clearTimeout === "function")
					clearTimeout(this.retryTimer);
				this.retryTimer = null;
				this.closeMenu?.();
				this.currentKey = key;
				this.currentEntity = null;
				this.resolvePromise = null;
				this.lastResolveAt = 0;
				this.resolver = {
					state: "idle",
					attempt: 0,
					error: null,
				};
				this.pendingIntent = null;
				this.intentKickPromise = null;
				this.startingDownload = false;
				this.downloadStartVideoId = null;
				this.downloadStartPromise = null;
				this.currentJob = null;
				this.selectedFormatId = null;
				this.shortsSelectedFormatId = null;
				this.jobLookupKey = null;
				this.thumbnailChecked = false;
				this.thumbnailPromise = null;
				this.session?.reset?.();
			}
			return videoId;
		},
		isCurrentRoute(version) {
			this.invalidateIfChanged();
			return this.routeVersion === version;
		},
		async loadQuality() {
			if (this.qualityLoaded || !chrome.storage?.local) return;
			if (!this.qualityPromise)
				this.qualityPromise = (async () => {
					try {
						const result = await chrome.storage.local.get(
							"appya_youtube_quality",
						);
						this.defaultQuality = /^\d{3,4}$/.test(
							String(result.appya_youtube_quality),
						)
							? String(result.appya_youtube_quality)
							: "best";
					} catch (_) {}
					this.qualityLoaded = true;
					this.qualityPromise = null;
					this.updateButtons();
				})();
			return this.qualityPromise;
		},
		getFormats() {
			const item = this.currentEntity?.items?.[0];
			return core.formatPlanner.list(
				{
					...item,
					kind: "video",
					metadata: this.currentEntity?.metadata,
				},
				{ includeAdaptive: true, preserveVariants: true },
			);
		},

		hasReadyMedia() {
			return Boolean(
				this.currentEntity?.id === this.getVideoId() &&
				this.getFormats().some((format) => format.capability?.canDownload !== false),
			);
		},

		getSelectedMedia(formats = this.getFormats().filter((format) => format.capability?.canDownload !== false)) {
			if (this.selectedFormatId) {
				const exact = formats.find(
					(item) => item.id === this.selectedFormatId,
				);
				if (exact) return exact;
			}
			const height = Number(this.defaultQuality);
			if (height && !Number.isNaN(height)) {
				const matched = formats.find(
					(item) => (item.height || 0) <= height,
				);
				if (matched) return matched;
			}
			return formats[0] || null;
		},
		getBestMedia() {
			return this.getFormats().find((format) => format.capability?.canDownload !== false) || null;
		},
		getShortsSelectedMedia(formats = this.getFormats().filter((format) => format.capability?.canDownload !== false)) {
			if (this.shortsSelectedFormatId) {
				const exact = formats.find(
					(item) => item.id === this.shortsSelectedFormatId,
				);
				if (exact) return exact;
			}
			return formats[0] || null;
		},
		selectShortsFormat(formatId = null) {
			const formats = this.getFormats().filter((format) => format.capability?.canDownload !== false);
			if (!formats.length) throw new Error("Форматы ещё не определены");
			if (!formatId) {
				this.shortsSelectedFormatId = null;
				this.updateButtons();
				return formats[0];
			}
			const format = formats.find((item) => item.id === formatId);
			if (!format) throw new Error("Формат недоступен");
			this.shortsSelectedFormatId = format.id;
			this.updateButtons();
			return format;
		},
		syncClickedVideo(button) {
			const currentVideoId = this.invalidateIfChanged();
			if (!currentVideoId) throw new Error("Видео не найдено");
			if (button?.dataset) button.dataset.videoId = currentVideoId;
			return currentVideoId;
		},
		async selectQuality(value) {
			await this.loadQuality();
			this.defaultQuality = /^\d{3,4}$/.test(String(value))
				? String(value)
				: "best";
			this.selectedFormatId =
				this.defaultQuality === "best"
					? null
					: this.getFormats().find(
							(item) =>
								String(item.height) === this.defaultQuality,
						)?.id || null;
			await chrome.storage?.local?.set({
				appya_youtube_quality: this.defaultQuality,
			});
			this.updateButtons();
			return this.getSelectedMedia();
		},
		async selectFormat(formatId) {
			this.invalidateIfChanged();
			const version = this.routeVersion;
			await this.loadQuality();
			if (!this.isCurrentRoute(version)) throw new Error("Видео сменилось");
			const format = this.getFormats().find(
				(item) => item.id === formatId,
			);
			if (!format) throw new Error("Формат недоступен");
			this.selectedFormatId = format.id;
			this.defaultQuality = String(format.height || "best");
			await chrome.storage?.local?.set({
				appya_youtube_quality: this.defaultQuality,
			});
			this.updateButtons();
			return format;
		},
		async verifyThumbnails(entity) {
			if (this.thumbnailPromise) return this.thumbnailPromise;
			const version = this.routeVersion;
			this.thumbnailPromise = (async () => {
				const candidates = [...(entity.thumbnails || [])].sort((a, b) =>
					(b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0),
				);
				if (typeof Image !== "function") return entity;
				for (let index = 0; index < candidates.length; index++) {
					const candidate = candidates[index];
					if (!this.isCurrentRoute(version)) return entity;
					const verified = await new Promise((resolve) => {
						const image = new Image();
						let settled = false;
						const finish = (value) => {
							if (settled) return;
							settled = true;
							clearTimeout(timeout);
							image.onload = image.onerror = null;
							image.removeAttribute?.("src");
							if (this._cancelThumbnailProbe === cancelProbe)
								this._cancelThumbnailProbe = null;
							resolve(value);
						};
						const cancelProbe = () => finish(null);
						this._cancelThumbnailProbe = cancelProbe;
						const timeout = setTimeout(() => finish(null), 2500);
						image.onload = () => {
							const width = image.naturalWidth || 0;
							const height = image.naturalHeight || 0;
							finish(width > 120 && height > 90
								? { ...candidate, width, height, verified: true }
								: null);
						};
						image.onerror = () => finish(null);
						image.src = candidate.url;
					});
					if (verified && this.isCurrentRoute(version) &&
						(!entity.bestThumbnail ||
							verified.width * verified.height > entity.bestThumbnail.width * entity.bestThumbnail.height))
						entity.bestThumbnail = verified;
					if (entity.bestThumbnail && candidates.slice(index + 1).every((next) =>
						(next.width || 0) > 0 && (next.height || 0) > 0 &&
						next.width * next.height <= entity.bestThumbnail.width * entity.bestThumbnail.height))
						break;
				}
				if (this.isCurrentRoute(version)) this.thumbnailChecked = true;
				return entity;
			})();
			try { return await this.thumbnailPromise; }
			finally { if (this.isCurrentRoute(version)) this.thumbnailPromise = null; }
		},
		getResolveAttemptLimit() {
			return this.pendingIntent ? 5 : 2;
		},
		scheduleRetry(key) {
			// A latched user click owns its retry loop. Do not race it with the passive resolver timer.
			if (
				this.pendingIntent ||
				this.retryTimer ||
				this.resolver.attempt >= this.getResolveAttemptLimit() ||
				this.currentKey !== key
			)
				return;
			if (typeof setTimeout === "function") {
				const version = this.routeVersion;
				this.retryTimer = setTimeout(() => {
					if (!this.isCurrentRoute(version)) return;
					this.retryTimer = null;
					this.resolveEntity({ force: true }).catch(() => {});
				}, 1500);
			}
		},
		async resolveEntity({ force = false } = {}) {
			const videoId = this.invalidateIfChanged();
			if (!videoId) throw new Error("Не удалось определить медиа");
			const hadReadyMedia = this.hasReadyMedia();
			if (hadReadyMedia && !force) return this.currentEntity;
			if (this.resolvePromise) return this.resolvePromise;
			const key = this.currentKey;
			const version = this.routeVersion;
			if (!hadReadyMedia) this.resolver.state = "resolving";
			this.resolver.attempt++;
			this.lastResolveAt = Date.now();
			this.updateButtons();

			let timeoutId = null;
			const request = Promise.resolve(
				chrome.runtime.sendMessage({
					action: "appya.resolve-youtube",
					data: { videoId },
				}),
			);
			const timeout =
				typeof setTimeout === "function"
					? new Promise((_, reject) => {
							timeoutId = setTimeout(
								() =>
									reject(
										new Error(
											"YouTube слишком долго определяет форматы",
										),
									),
								20000,
							);
						})
					: new Promise(() => {});

			this.resolvePromise = Promise.race([request, timeout])
				.then(async (response) => {
					if (!response?.success || !response.entity)
						throw Object.assign(
							new Error(response?.error || "Не удалось определить медиа"),
							{ code: response?.code || "FORMAT_UNAVAILABLE" },
						);
					const entity = core.normalizeMediaEntity(response.entity);
					if (
						!entity ||
						entity.id !== videoId ||
						!this.isCurrentRoute(version)
					)
						throw new Error("Видео сменилось");
					this.currentEntity = entity;
					this.resolver.state = this.hasReadyMedia()
						? "ready"
						: this.resolver.attempt >= this.getResolveAttemptLimit()
							? "unsupported"
							: "resolving";
					this.resolver.error =
						this.resolver.state === "unsupported"
							? response.error || "YouTube не отдал готовые прямые потоки для этого видео"
							: null;
					this.updateButtons();
					// A latched download may need a fresh player snapshot before enqueueing.
					if (this.hasReadyMedia()) this.drainIntent();
					else if (this.resolver.state === "resolving" &&
						this.pendingIntent?.kind !== "thumbnail")
						this.scheduleRetry(key);
					if (this.pendingIntent?.kind === "thumbnail")
						this.verifyThumbnails(entity).then(() => {
							if (!this.isCurrentRoute(version)) return;
							if (!entity.bestThumbnail) {
								this.pendingIntent = null;
								this.resolver.error = "Обложка недоступна";
							}
							this.updateButtons();
							this.drainIntent();
						}).catch(() => {});
					return entity;
				})
				.catch((error) => {
					if (this.isCurrentRoute(version)) {
						if (this.hasReadyMedia() || hadReadyMedia) {
							// A background refresh must never turn an already usable button back into
							// an endless “Определяем…”. Keep the last good format set usable.
							this.resolver.state = "ready";
							this.resolver.error = null;
						} else {
							const protectedMedia =
								error.code === "DRM_PROTECTED" ||
								/Защищённый поток/.test(error.message);
							this.resolver.state =
								protectedMedia ||
								this.resolver.attempt >=
									this.getResolveAttemptLimit()
									? "unsupported"
									: "resolving";
							this.resolver.error = error.message;
							if (this.resolver.state === "resolving")
								this.scheduleRetry(key);
						}
						this.updateButtons();
					}
					throw error;
				})
				.finally(() => {
					if (timeoutId && typeof clearTimeout === "function")
						clearTimeout(timeoutId);
					if (this.isCurrentRoute(version)) this.resolvePromise = null;
				});
			return this.resolvePromise;
		},
		drainIntent() {
			const intent = this.pendingIntent;
			if (!intent || intent.videoId !== this.getVideoId()) return null;
			if (
				((intent.kind === "video" || intent.kind === "audio") &&
					!this.hasReadyMedia()) ||
				(intent.kind === "thumbnail" &&
					!this.currentEntity?.bestThumbnail)
			)
				return null;

			let resolvedFormatId =
				intent.preferBest && intent.kind === "video"
					? this.getBestMedia()?.id || null
					: intent.formatId || null;
			if (
				intent.kind === "video" &&
				resolvedFormatId &&
				!this.getFormats().some((item) => item.id === resolvedFormatId)
			) {
				resolvedFormatId = intent.preferBest
					? this.getBestMedia()?.id || null
					: this.getSelectedMedia()?.id || null;
			}
			this.pendingIntent = null;
			const version = this.routeVersion;
			const start = this.requestDownload(
				intent.kind,
				resolvedFormatId,
			).catch((error) => {
				if (!this.isCurrentRoute(version)) throw error;
				this.resolver.error = error.message;
				this.updateButtons();
				this.showToast(error.message || "Ошибка скачивания");
				throw error;
			});
			start.catch(() => {});
			return start;
		},
		kickPendingIntent() {
			if (this.intentKickPromise) return this.intentKickPromise;
			const version = this.routeVersion;
			this.intentKickPromise = (async () => {
				let lastError = null;
				const maxAttempts = this.getResolveAttemptLimit();
				while (this.isCurrentRoute(version) && this.pendingIntent) {
					if (this.pendingIntent.kind === "thumbnail" &&
						this.currentEntity?.id === this.getVideoId()) {
						await this.verifyThumbnails(this.currentEntity);
						if (!this.isCurrentRoute(version)) return;
						if (this.currentEntity.bestThumbnail) await this.drainIntent();
						else {
							this.pendingIntent = null;
							this.resolver.error = "Обложка недоступна";
							this.showToast(this.resolver.error);
						}
						return;
					}
					if (this.hasReadyMedia()) {
						await this.drainIntent();
						return;
					}
					if (this.resolver.attempt >= maxAttempts) break;
					if (this.resolver.state === "unsupported")
						this.resolver.state = "resolving";
					try {
						await this.resolveEntity({ force: true });
					} catch (error) {
						lastError = error;
					}
					if (
						this.pendingIntent &&
						!this.hasReadyMedia() &&
						this.resolver.attempt < maxAttempts &&
						typeof setTimeout === "function"
					) {
						await new Promise((resolve) =>
							setTimeout(resolve, 150),
						);
					}
				}

				if (
					this.isCurrentRoute(version) && this.pendingIntent &&
					!this.hasReadyMedia()
				) {
					this.pendingIntent = null;
					this.resolver.state = "unsupported";
					this.resolver.error =
						lastError?.message ||
						this.resolver.error ||
						"YouTube не отдал готовые прямые потоки для этого видео";
					this.updateButtons();
					this.showToast(this.resolver.error);
				}
			})().finally(() => {
				if (this.isCurrentRoute(version)) this.intentKickPromise = null;
			});
			return this.intentKickPromise;
		},
		async requestDownload(
			kind = "video",
			formatId = null,
			{ preferBest = false } = {},
		) {
			const videoId = this.invalidateIfChanged();
			if (!videoId) throw new Error("Видео не найдено");
			const version = this.routeVersion;
			if (
				this.startingDownload &&
				this.downloadStartVideoId === videoId &&
				this.downloadStartPromise
			) {
				return this.downloadStartPromise;
			}
			if (
				(kind === "video" || kind === "audio") &&
				!this.hasReadyMedia()
			) {
				if (this.resolver.state === "unsupported") {
					this.resolver = {
						state: "resolving",
						attempt: 0,
						error: null,
					};
				}
				this.pendingIntent = {
					kind,
					formatId,
					videoId,
					preferBest: Boolean(preferBest),
				};
				this.updateButtons();
				this.showToast("Определяем формат видео…");
				this.kickPendingIntent();
				return { success: true, pending: true };
			}
			if (kind === "thumbnail" && !this.currentEntity?.bestThumbnail) {
				if (this.thumbnailChecked)
					throw new Error("Обложка недоступна");
				this.pendingIntent = { kind, videoId };
				this.showToast("Определяем обложку…");
				if (this.currentEntity?.id === videoId) {
					this.verifyThumbnails(this.currentEntity).then(() => {
						if (!this.isCurrentRoute(version)) return;
						if (this.currentEntity?.bestThumbnail) this.drainIntent();
						else {
							this.pendingIntent = null;
							this.resolver.error = "Обложка недоступна";
							this.showToast(this.resolver.error);
						}
					}).catch(() => {});
				} else this.kickPendingIntent();
				return { success: true, pending: true };
			}
			const resolvedFormatId =
				preferBest && kind === "video"
					? this.getBestMedia()?.id || null
					: formatId;
			this.startingDownload = true;
			this.downloadStartVideoId = videoId;
			this.updateButtons();
			const startPromise = Promise.resolve().then(() =>
				this.downloadCurrent(kind, resolvedFormatId, version),
			);
			this.downloadStartPromise = startPromise;
			try {
				return await startPromise;
			} finally {
				if (this.downloadStartPromise === startPromise) {
					this.downloadStartPromise = null;
					this.downloadStartVideoId = null;
					this.startingDownload = false;
					this.updateButtons();
				}
			}
		},
		async loadJob() {
			const videoId = this.getVideoId();
			if (!videoId) return null;
			return this.getSession().loadJob(videoId);
		},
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
		startJobPolling() {
			return this.getSession().startPolling(() => this.getVideoId(), 600);
		},
		_menuListeners: null,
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
				const active = Boolean(core.jobState.isActive(job));
				const starting = Boolean(
					this.startingDownload &&
					this.downloadStartVideoId === currentVideoId,
				);
				const mediaReady = isCurrent && formats.length > 0;
				const phase = active
					? job.phase === "muxing"
						? "muxing"
						: job.phase === "waiting_network"
							? "waiting_network"
							: ["downloading", "processing", "saving"].includes(
										job.state,
								  )
								? "downloading"
								: "queued"
					: starting
						? "queued"
						: this.pendingIntent && !mediaReady
							? "resolving"
							: job?.state === "completed"
								? "completed"
								: [
											"failed",
											"interrupted",
											"cancelled",
									  ].includes(job?.state)
									? "interrupted"
									: mediaReady
										? "ready"
										: this.resolver.state;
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
				const progress =
					active ? job?.percent : null;
				const phaseLabel = active ? ({
					video: "Скачиваем видео…",
					audio: "Видео загружено. Скачиваем аудио…",
					muxing: "Объединяем дорожки…",
					handoff: "Передаём файл браузеру…",
					saving: "Сохранение…",
				})[job.phase] : null;
				let label =
					job?.state === "completed"
						? "Скачано — 100%"
						: ["failed", "interrupted", "cancelled"].includes(
									job?.state,
							  )
							? "Повторить"
							: active
								? phaseLabel || (job.phase === "waiting_network"
										? "Ждём сеть…"
										: job.state === "queued"
											? "В очереди"
											: job.percent == null
												? "Скачивание…"
												: `${job.percent}%`)
								: starting
									? "Запускаем…"
									: phase === "unsupported"
										? "Недоступно"
										: phase === "resolving"
											? "Определяем…"
											: isShorts
												? "Скачать"
												: `Скачать ${qualityText}`;

				if (job && (active || core.jobState.isTerminal(job))) label = core.jobState.describe?.({ ...job, kind: job.kind || "video" }) || label;
				if (isShorts) {
					const host =
						button.closest?.(".youtube-shorts-download-host") ||
						button.parentNode;
					const labelSpan = host?.querySelector?.(
						".youtube-shorts-label",
					);
					const shortLabel = job?.state === "completed" ? "Готово"
						: ["failed", "interrupted", "cancelled"].includes(job?.state) ? "Повторить"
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
		async getPageContext() {
			const videoId = this.invalidateIfChanged();
			const version = this.routeVersion;
			if (!videoId) return this.pageContextSnapshot();
			await this.loadQuality();
			if (!this.isCurrentRoute(version)) return this.pageContextSnapshot();
			if (!this.resolvePromise && this.resolver.attempt === 0)
				this.resolveEntity({ force: true }).catch(() => {});
			if (this.resolvePromise && !this.hasReadyMedia())
				try { await this.resolvePromise; } catch (_) {}
			if (this.isCurrentRoute(version)) await this.loadJob();
			return this.pageContextSnapshot();
		},
		pageContextSnapshot() {
			const videoId = this.invalidateIfChanged();
			if (!videoId)
				return {
					supported: true,
					source: "youtube",
					url: location.href,
					entity: null,
					capabilities: { requiresAuth: false },
				};
			const entity =
				this.currentEntity?.id === videoId ? this.currentEntity : null;
			const mediaReady = this.hasReadyMedia();
			const resolver = {
				...this.resolver,
				state: mediaReady ? "ready" : this.resolver.state,
			};
			return {
				supported: true,
				source: "youtube",
				videoId,
				url: location.href,
				entity,
				resolver,
				thumbnailChecked: this.thumbnailChecked,
				selectedFormatId: this.getSelectedMedia()?.id || null,
				defaultQuality: this.defaultQuality,
				job: this.currentJob?.entityId === videoId ? this.currentJob : null,
				capabilities: {
					requiresAuth: false,
					downloadVideo: mediaReady,
					downloadAudio: Boolean(
						(entity?.metadata?.adaptiveFormats || []).some(
							(item) => item.kind === "audio" && item.url,
						),
					),
					downloadThumbnail: Boolean(entity?.bestThumbnail),
				},
			};
		},
		async downloadCurrent(kind = "video", formatId = null, version = null) {
			const requestedVideoId = this.invalidateIfChanged();
			const requestedVersion = version ?? this.routeVersion;
			await this.loadQuality();
			const videoId = this.invalidateIfChanged();
			let entity = this.currentEntity;
			if (!videoId || videoId !== requestedVideoId || this.routeVersion !== requestedVersion || entity?.id !== videoId)
				throw new Error("Видео сменилось, нажмите ещё раз");
			if ((kind === "video" || kind === "audio") && entity.metadata?.audioTrackId) {
				// A change in YouTube's own menu does not navigate or invalidate the cached formats.
				if (this.resolvePromise) await this.resolvePromise;
				if (!this.isCurrentRoute(requestedVersion)) throw new Error("Видео сменилось, нажмите ещё раз");
				entity = await this.resolveEntity({ force: true });
				if (entity?.id !== videoId || !this.isCurrentRoute(requestedVersion))
					throw new Error("Видео сменилось, нажмите ещё раз");
			}
			if (kind === "description") {
				const content = [
					`Название: ${entity.title}`,
					`Автор: ${entity.author}`,
					`Дата выхода: ${entity.publishDate || "не указана"}`,
					`Ссылка: ${entity.pageUrl}`,
					"",
					"Описание:",
					entity.description || "Описание отсутствует",
				].join("\r\n");
				const blob = new Blob([content], {
					type: "text/plain;charset=utf-8",
				});
				const result = await core.saveBlob(blob, {
					filename: `${core.sanitizeFilename(`${entity.author} - ${entity.title}`)} - description.txt`,
					mimeType: "text/plain",
				});
				this.showToast("Описание передано браузеру");
				return result;
			}
			const original = entity.items?.[0];
			let task;
			if (kind === "thumbnail") {
				task = core.downloadPlanner.thumbnail(entity);
				if (!task) throw new Error("Обложка недоступна");
			} else {
				const item = {
					...original,
					kind,
					metadata: entity.metadata,
					embedVideoMetadata: false,
				};
				task = core.downloadPlanner.plan({
					entity,
					item,
					selection: {
						formatId:
							formatId ||
							(kind === "video" ? this.selectedFormatId : null),
						quality:
							kind === "video" ? this.defaultQuality : "best",
					},
					kind,
				});
			}
			if (!task) throw new Error(entity.metadata?.audioTrackId && ["video", "audio"].includes(kind)
				? "Выбранная звуковая дорожка недоступна для скачивания" : "Формат недоступен");

			const response = await this.getSession().enqueuePlan(task);

			const kindLabel =
				kind === "thumbnail"
					? "обложки"
					: kind === "audio"
						? "аудио"
						: "видео";
			if (this.isCurrentRoute(requestedVersion)) this.showToast(`Скачивание начато: ${kindLabel}`);
			return response;
		},
		syncButton(actionRoot, videoId, kind) {
			const name =
				kind === "thumbnail" ? "youtube-thumbnail" : "youtube-video";
			const selector = `[data-appya-download="${name}"]`;
			const matches = Array.from(document.querySelectorAll(selector));
			let button = matches.shift();
			for (const extra of matches) extra.remove();
			if (!button) {
				button = appYaCore.createActionButton({
					downloadType: name,
					className: `yyidl-download-button youtube-${kind}-button`,
					ariaLabel:
						kind === "thumbnail"
							? "Форматы и обложка"
							: "Скачать видео",
					title:
						kind === "thumbnail" ? "Форматы и обложка" : "Скачать",
					icons: appYa.icons,
				});
				button.type = "button";
				const reference = actionRoot.querySelector?.(
					"button.yt-spec-button-shape-next, yt-button-view-model button, ytd-button-renderer button",
				);
				appYaCore.copyNativeButtonClasses(button, reference, {
					exclude: ["disabled", "selected", "active", "focused"],
				});
				button.setAttribute("data-appya-source", "youtube");
				if (kind === "thumbnail") button.innerHTML = "▾";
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
			const labelClass = "ytSpecButtonShapeWithLabelLabel youtube-shorts-label-container";
			const classes = "ytSpecButtonShapeNextHost ytSpecButtonShapeNextTonal ytSpecButtonShapeNextMono ytSpecButtonShapeNextSizeL ytSpecButtonShapeNextIconButton";
			const reference = Array.from(actionRoot.children || []).filter((child) =>
				!String(child.className || "").includes("youtube-shorts-"),
			).map((child) => child.querySelector?.("button.ytSpecButtonShapeNextTonal.ytSpecButtonShapeNextMono"))
				.find(Boolean);
			const modifiers = String(reference?.className || "").split(/\s+/).filter((cls) =>
				/^ytSpecButtonShapeNext(?:EnableBackdropFilterExperiment|MainstageIconSize|MainstagePadding)$/.test(cls),
			).join(" ");
			const icon = quality
				? '<path d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm3 4v6m4-6v6m-4-3h4m3-3v6h1a3 3 0 1 0 0-6h-1"/>'
				: '<path d="M12 3v12m-5-5 5 5 5-5M4 20h16"/>';
			host.innerHTML = `
				<label class="ytSpecButtonShapeWithLabelHost">
					<button class="${classes} ${modifiers} ${quality ? "youtube-shorts-quality-button" : "youtube-shorts-button"}" type="button" aria-label="${title}" title="${title}" aria-disabled="false" data-appya-download="youtube-shorts${quality ? "-quality" : ""}" data-appya-source="youtube">
						<div aria-hidden="true" class="ytSpecButtonShapeNextIcon ytSpecButtonShapeNextElevatedContent youtube-shorts-icon-container">
							<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" focusable="false">${icon}</svg>
						</div>
					</button>
					<div class="${labelClass}"><span class="ytAttributedStringHost ytAttributedStringTextAlignmentCenter youtube-shorts-label" role="text">${text}</span></div>
				</label>`;
			const button = host.querySelector("button");
			button?.addEventListener("click", onClick);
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

	sites.youtube = adapter;
	sites.youtube.resolvePageData = (vid) =>
		globalThis.appYaYoutubeResolveMedia
			? globalThis.appYaYoutubeResolveMedia(vid)
			: resolvePageData(vid);

	const activeAdapter = adapter.matchesLocation(globalThis.location)
		? adapter
		: null;
	if (activeAdapter) {
		const source = core.sources.get("youtube");
		source.fetchCredentials = "include";
		source.getFetchReferrer = () => globalThis.location.href;
		source.postprocessMux = (bytes) => {
			if (!globalThis.appYaYoutubeProgressive?.remux)
				throw new Error("MP4 finalizer is unavailable");
			return globalThis.appYaYoutubeProgressive.remux(bytes);
		};
		source.prepareTabDownload = async (task, runId) => {
			const response = await chrome.runtime.sendMessage({
				action: "appya.youtube.network.acquire",
				data: { task, runId },
			});
			if (!response?.success)
				throw new Error(response?.error || "Не удалось подготовить загрузку YouTube");
		};
		source.finishTabDownload = async (task, runId) => {
			const response = await chrome.runtime.sendMessage({
				action: "appya.youtube.network.release",
				data: { task, runId },
			});
			if (!response?.success)
				throw new Error(response?.error || "Не удалось очистить правило YouTube");
		};
	}
	if (
		typeof document !== "undefined" &&
		typeof chrome !== "undefined" &&
		chrome.runtime &&
		activeAdapter
	) {
		chrome.runtime.onMessage.addListener(
			(message, _sender, sendResponse) => {
				if (message?.action === "appya.media-job-update") {
					const job = message.job;
					const id = adapter.invalidateIfChanged();
					if (id && job?.entityId === id && (!job.source || job.source === "youtube") && !job.replacedByTaskId)
						adapter.getSession().setJob(job);
					return false;
				}
				if (message?.action === "appya.set-youtube-quality") {
					adapter
						.selectFormat(String(message.formatId || ""))
						.then((format) =>
							sendResponse({
								success: true,
								formatId: format.id,
							}),
						)
						.catch((error) =>
							sendResponse({
								success: false,
								error: error.message,
							}),
						);
					return true;
				}
				if (message?.action === "appya.set-youtube-default-quality") {
					adapter
						.selectQuality(message.quality)
						.then((format) =>
							sendResponse({
								success: true,
								formatId: format?.id || null,
							}),
						)
						.catch((error) =>
							sendResponse({
								success: false,
								error: error.message,
							}),
						);
					return true;
				}
				if (message?.action === "appya.get-page-context") {
					adapter
						.getPageContext()
						.then(sendResponse)
						.catch((error) =>
							sendResponse({
								supported: true,
								source: "youtube",
								videoId: adapter.getVideoId(),
								url: location.href,
								entity: null,
								capabilities: { requiresAuth: false },
								error: error.message,
							}),
						);
					return true;
				}
				if (message?.action === "appya.download-current-media") {
					adapter
						.requestDownload(
							message.kind || "video",
							message.formatId || null,
						)
						.then((result) => sendResponse(result))
						.catch((error) =>
							sendResponse({
								success: false,
								error: error.message,
							}),
						);
					return true;
				}

				return false;
			},
		);
		const runtime = core.startSiteRuntime
			? core.startSiteRuntime({ adapter: activeAdapter })
			: null;
		if (runtime && typeof document !== "undefined") {
			document.addEventListener?.("yt-navigate-finish", () =>
				runtime.schedule?.(),
			);
		}
		globalThis.__appYaYoutubeRuntime = runtime;
	}
})();
