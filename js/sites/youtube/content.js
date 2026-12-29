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
		...globalThis.createYoutubeControls({ core }),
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
			if (this.qualityLoaded || !globalThis.chrome?.storage?.local) return;
			if (!this.qualityPromise)
				this.qualityPromise = (async () => {
					this.defaultQuality = await core.qualityPreferences.load("appya_youtube_quality");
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
			this.defaultQuality = core.formatPlanner.normalizeQualityPreference(value);
			this.selectedFormatId =
				this.defaultQuality === "best"
					? null
					: this.getFormats().find(
							(item) =>
								String(item.height) === this.defaultQuality,
						)?.id || null;
			await core.qualityPreferences.save("appya_youtube_quality", this.defaultQuality);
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
			await core.qualityPreferences.save("appya_youtube_quality", this.defaultQuality);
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
					action: "appya.media.resolve",
					data: { source: this.id, videoId },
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
		startJobPolling() {
			return this.getSession().startPolling(() => this.getVideoId(), 600);
		},
		_menuListeners: null,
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
		source.getFetchReferrer = () => globalThis.location.href;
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
	if (typeof document !== "undefined" && globalThis.chrome?.runtime && activeAdapter) {
		core.registerContentAdapter({
			id: adapter.id,
			getPageContext: () => adapter.getPageContext(),
			downloadCurrent: (kind, formatId) => adapter.requestDownload(kind || "video", formatId || null),
			onJobUpdate(job) {
				const id = adapter.invalidateIfChanged();
				if (id && job.entityId === id && !job.replacedByTaskId) adapter.getSession().setJob(job);
			},
			actions: {
				async "appya.set-youtube-quality"(message) {
					const format = await adapter.selectFormat(String(message.formatId || ""));
					return { success: true, formatId: format.id };
				},
				async "appya.set-youtube-default-quality"(message) {
					const format = await adapter.selectQuality(message.quality);
					return { success: true, formatId: format?.id || null };
				},
			},
		});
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
