(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const sites = (globalThis.appYaSites = globalThis.appYaSites || {});
	const main = globalThis.appYaSoundcloudMain;
	const LOG_PREFIX = "[YYIdl/SoundCloud:Content]";
	console.info(`${LOG_PREFIX} SoundCloud content script loaded on`, globalThis.location?.href);

	core.assertCapabilities(
		[
			"download.execute",
			"download.saveBlob",
			"ui.toast",
			"filename.build",
			"media.session",
			"runtime.start",
		],
		"SoundCloudAdapter",
	);

	if (!core.sources.get("soundcloud")) {
		throw new Error("SoundCloud source definition not loaded");
	}

	const batches = new Map();
	function updateBatch(batch) {
		const entry = batches.get(batch?.batchId);
		if (!entry) return;
		const { button, skipped } = entry;
		const done = batch.completed + batch.failed + batch.cancelled;
		if (done < entry.done) return;
		entry.done = done;
		if (batch.pending > 0) {
			if (button) core.setDownloadButtonState(button, "loading", {
				progress: Math.floor(done * 100 / batch.accepted),
				title: `Обработано треков: ${done} из ${batch.accepted}`,
			});
			return;
		}
		batches.delete(batch.batchId);
		const title = core.jobState.describeBatchResult(batch) + (skipped ? `, пропущено: ${skipped}` : "");
		core.showToast?.(title);
		if (button) {
			const state = batch.cancelled ? "cancelled" : batch.failed || skipped ? "error" : "success";
			core.setDownloadButtonState(button, state, { title });
			setTimeout(() => {
				if (button.dataset?.state === state) core.setDownloadButtonState(button, "idle");
			}, 2500);
		}
	}

	const adapter = {
		id: "soundcloud",
		label: "SoundCloud",
		requiresAuth: false,
		session: null,
		currentJob: null,
		trackIdsByUrl: new Map(),
		jobsByTrack: new Map(),
		pendingTracks: new Map(),

		trackKey(value) {
			try {
				const url = new URL(String(value), "https://soundcloud.com");
				return `https://soundcloud.com${url.pathname.replace(/\/$/, "")}`;
			} catch (_) { return String(value || ""); }
		},

		rememberJob(job) {
			if (job?.source !== "soundcloud" || job.kind !== "audio") return;
			const id = String(job.itemId || job.entityId || "");
			if (!id) return;
			const previous = this.jobsByTrack.get(id);
			const next = core.jobState.merge(previous, job);
			if (next === previous) return false;
			this.jobsByTrack.set(id, next);
			return true;
		},

		getSession() {
			if (!this.session) {
				this.session = core.createMediaSession({
					source: "soundcloud",
					adapter: this,
					isCurrentEntity: () => true,
					onUpdate: (session) => this.rememberJob(session.getJob()),
				});
			}
			return this.session;
		},

		updateButtons() {
			if (typeof document === "undefined") return;
			this.rememberJob(this.currentJob);
			const href = this.getPlayingTrackHref();
			const key = href ? this.trackKey(href) : "";
			const id = this.trackIdsByUrl.get(key) || main.trackCache?.get(key)?.id;
			const job = this.pendingTracks.get(key) || this.jobsByTrack.get(String(id));
			const playerBtn = document.querySelector(".yyidl-sc-player-button");
			if (!playerBtn) return;
			const { phase, percent } = core.jobState.presentation(job);
			const titles = {
				idle: "Скачать текущий трек (AppYa)", queued: "Трек в очереди",
				resolving: "Получаем ссылку на трек…", downloading: "Скачивание трека",
				processing: "Преобразование в MP3", tagging: "Записываем теги и обложку…",
				handoff: "Передаём файл браузеру…", saving: "Сохраняем файл…",
				completed: "Трек скачан", failed: "Ошибка скачивания. Нажмите, чтобы повторить",
				interrupted: "Загрузка прервана. Нажмите, чтобы повторить",
				cancelled: "Загрузка отменена", waiting_network: "Ожидаем сеть…",
			};
			const showPercent = ["downloading", "processing"].includes(phase) && percent !== null;
			const label = showPercent ? `${percent}%` : phase === "processing" ? "MP3" : undefined;
			const title = `${titles[phase] || "Подготавливаем трек…"}${showPercent ? `: ${percent}%` : ""}`;
			const signature = JSON.stringify([key, phase, percent, title]);
			if (playerBtn.dataset.scStatus === signature) return;
			playerBtn.dataset.scStatus = signature;
			// Tagging is an active processing phase; Core already owns its spinner/disabled state.
			core.setDownloadButtonState(playerBtn, phase === "tagging" ? "processing" : phase === "handoff" ? "saving" : phase, {
				icons: core.icons, progress: showPercent ? percent : null, label,
				labelClassName: "yyidl-sc-progress", title,
			});
			playerBtn.dataset.phase = phase;
			if (label) playerBtn.classList.add("yyidl-sc-has-progress");
			else playerBtn.classList.remove("yyidl-sc-has-progress");
			playerBtn.title = title;
			playerBtn.setAttribute("aria-label", title);
		},

		matchesLocation(locationLike = globalThis.location) {
			try {
				const url = new URL(locationLike?.href || String(locationLike));
				return (
					url.protocol === "https:" &&
					/^(?:www\.|m\.)?soundcloud\.com$/i.test(url.hostname)
				);
			} catch (_) {
				return false;
			}
		},

		getPlayingTrackHref() {
			try {
				const candidates = [
					document.querySelector(".playbackSoundBadge__titleLink"),
					document.querySelector(".playbackSoundBadge__title a"),
					document.querySelector(
						".playControls .playbackSoundBadge a.playbackSoundBadge__avatar",
					),
					document.querySelector(
						".playbackSoundBadge a[href*='/']:not(.playbackSoundBadge__lightLink)",
					),
				];
				for (const el of candidates) {
					if (!el) continue;
					const href = el.getAttribute("href") || el.href || "";
					if (!href) continue;
					const parsed = new URL(href, "https://soundcloud.com");
					const pathname = parsed.pathname;
					if (!pathname || pathname === "/" || pathname === "#")
						continue;
					if (
						/^\/(?:discover|stream|search|charts|settings|you|upload|messages|imprint|terms|pages)(?:\/|$)/i.test(
							pathname,
						)
					) {
						continue;
					}
					const parts = pathname.split("/").filter(Boolean);
					if (parts.length >= 2) {
						return `${parsed.origin}/${parts[0]}/${parts[1]}`;
					}
				}
				return null;
			} catch (_) {
				return null;
			}
		},

		getPageKind() {
			try {
				const path = globalThis.location?.pathname || "";
				if (path.includes("/sets/")) return "playlist";
				const parts = path.split("/").filter(Boolean);
				if (
					parts.length === 2 &&
					!/^(?:discover|stream|search|charts|settings|you|upload|messages|imprint|terms|pages)$/i.test(
						parts[0],
					)
				) {
					return "track";
				}
				return "browse";
			} catch (_) {
				return "browse";
			}
		},

		async downloadTrack(trackUrlOrId, button = null, options = {}) {
			console.info(`${LOG_PREFIX} downloadTrack started for:`, trackUrlOrId);
			const key = this.trackKey(trackUrlOrId);
			if (this.pendingTracks.get(key)?.state === "resolving") return { success: true, pending: true };
			const known = this.jobsByTrack.get(String(this.trackIdsByUrl.get(key)));
			if (core.jobState.isActive(known)) return { success: true, pending: true, taskId: known.taskId };
			this.pendingTracks.set(key, { state: "resolving", phase: "resolving" });
			try {
				if (button) core.setDownloadButtonState(button, "loading");
				this.updateButtons();
				const clientId = await main.getClientId();
				console.info(`${LOG_PREFIX} Using client_id:`, clientId);
				const track = await main.resolveTrack(trackUrlOrId, clientId);
				if (!track)
					throw new Error(
						"Не удалось получить данные трека SoundCloud",
					);
				console.info(
					`${LOG_PREFIX} Track resolved: #${track.id} "${track.title}" by ${track.user?.username}`,
				);

				const stream = await main.resolveMediaStream(track, clientId);
				if (!stream?.streamUrl)
					throw new Error("Не удалось получить аудиопоток трека");
				console.info(
					`${LOG_PREFIX} Media stream resolved: ${stream.container} (${stream.ext}), isBlob: ${Boolean(
						stream.blob,
					)}`,
				);

				const entity = main.buildTrackMediaEntity(
					track,
					stream.streamUrl,
					{
						...options,
						container: stream.container,
						ext: stream.ext,
						mime: stream.mime,
					},
				);
				const item = entity.items[0];
				this.trackIdsByUrl.set(key, String(track.id));
				this.trackIdsByUrl.set(this.trackKey(entity.pageUrl), String(track.id));
				const task = core.downloadPlanner.plan({
					entity,
					item,
					kind: "audio",
				});

				if (!task)
					throw new Error("Не удалось составить план загрузки трека");

				console.info(`${LOG_PREFIX} Download task planned: "${task.filename}"`);

				if (button) {
					core.showToast?.("Скачивание трека начато…");
				}

				console.info(
					`${LOG_PREFIX} Enqueuing download task to Core background queue...`,
				);
				const session = this.getSession();
				if (core.jobState.isTerminal(session.getJob?.())) {
					session.setJob(null);
				}
				this.jobsByTrack.delete(String(track.id));
				const result = await session.enqueuePlan(task);
				this.pendingTracks.delete(key);
				console.info(`${LOG_PREFIX} Task accepted by Core session:`, result);
				if (button && !button.classList.contains("yyidl-sc-player-button")) {
					core.setDownloadButtonState(button, "loading");
				}
				this.updateButtons();
				return result;
			} catch (err) {
				this.pendingTracks.set(key, { state: "failed", phase: "failed" });
				console.error(`${LOG_PREFIX} downloadTrack error:`, err);
				if (button && !button.classList.contains("yyidl-sc-player-button")) {
					core.setDownloadButtonState(button, "error");
					setTimeout(() => {
						core.setDownloadButtonState(button, "idle");
					}, 3000);
				}
				this.updateButtons();
				core.showToast?.(err.message || "Ошибка при скачивании трека");
				throw err;
			} finally {
				// Failed requests remain visible but must be retryable.
				if (this.pendingTracks.get(key)?.state !== "failed") this.pendingTracks.delete(key);
			}
		},

		async downloadPlaylist(playlistUrlOrId, button = null) {
			try {
				if (button) core.setDownloadButtonState(button, "loading");
				core.showToast?.("Определяем треки альбома/плейлиста…");

				const clientId = await main.getClientId();
				const playlist = await main.resolvePlaylist(
					playlistUrlOrId,
					clientId,
				);
				if (
					!playlist ||
					!Array.isArray(playlist.tracks) ||
					!playlist.tracks.length
				) {
					throw new Error(
						"Альбом/плейлист пуст или не содержит доступных треков",
					);
				}

				const collection = main.buildPlaylistMediaEntity(playlist, { pageUrl: globalThis.location?.href });
				const plans = [];
				const errors = playlist.tracks.filter(track => !track?.id).map(() => ({ error: "Трек недоступен" }));
				for (const item of collection.items) {
					const { title, artist: author } = item.metadata;
					const task = core.downloadPlanner.defer({
						source: this.id, entityId: item.id, pageUrl: item.resolverData.url,
						resolverData: item.resolverData, formatId: "mp3", container: "mp3", mime: "audio/mpeg",
						title, author,
						filename: core.buildMediaPath({
							source: this.id, title, author, kind: "audio", ext: "mp3",
							outputFolder: collection.outputFolder, index: item.index, numberingTracks: true,
						}),
						metadata: item.metadata, coverUrl: item.coverUrl, requireCover: item.requireCover,
						processors: [{ type: "audio-tag" }],
					});
					if (task) plans.push(task);
					else errors.push({ itemId: item.id, error: "Трек недоступен" });
				}
				const session = this.getSession();
				const result = await session.enqueuePlans(plans, { errors });
				core.showToast?.(core.jobState.describeBatch(result));
				if (result.batchId) {
					const batchId = result.batchId;
					batches.set(batchId, { button, skipped: result.failed, done: 0 });
					const snapshot = await session.request("appya.media.batch.get", { batchId }).catch(() => null);
					if (snapshot?.batch) updateBatch(snapshot.batch);
				} else if (button) core.setDownloadButtonState(button, "idle");
				return result;
			} catch (err) {
				if (button) {
					core.setDownloadButtonState(button, "error");
					setTimeout(() => {
						core.setDownloadButtonState(button, "idle");
					}, 3000);
				}
				core.showToast?.(
					err.message || "Ошибка при скачивании плейлиста",
				);
				throw err;
			}
		},

		syncUi() {
			if (typeof document === "undefined") return;

			// Clean up any improperly placed player buttons from prior versions
			const strayButtons = document.querySelectorAll(
				".playControls__elements > .yyidl-sc-player-button, .playControls > .yyidl-sc-player-button",
			);
			strayButtons.forEach((btn) => btn.remove());

			// 1. Persistent Player Bar Button
			const playerActions = document.querySelector(
				".playbackSoundBadge__actions",
			);
			if (
				playerActions &&
				!playerActions.querySelector(".yyidl-sc-player-button")
			) {
				const playerBtn = document.createElement("button");
				playerBtn.type = "button";
				playerBtn.className =
					"sc-button sc-button-secondary sc-button-small sc-button-icon sc-button-responsive sc-mr-1x yyidl-sc-player-button yyidl-owned";
				playerBtn.dataset.yyidlOwned = "true";
				playerBtn.title = "Скачать текущий трек (AppYa)";
				playerBtn.setAttribute("aria-label", "Скачать текущий трек");
				playerBtn.innerHTML = `<div>${
					core.icons?.get("download") || ""
				}</div>`;
				playerBtn.addEventListener("click", async (e) => {
					e.preventDefault();
					e.stopPropagation();
					if (playerBtn.disabled) return;
					const playingHref = this.getPlayingTrackHref();
					console.info(
						`${LOG_PREFIX} Player download button clicked. Track URL:`,
						playingHref,
					);
					if (!playingHref) {
						console.warn(
							`${LOG_PREFIX} Player download button clicked, but playing track link was not found in DOM`,
						);
						core.showToast?.("Трек в плеере не обнаружен");
						return;
					}
					await this.downloadTrack(playingHref, playerBtn).catch(() => {});
				});

				const queueBtn = playerActions.querySelector(
					".playbackSoundBadge__showQueue",
				);
				if (queueBtn) {
					playerActions.insertBefore(playerBtn, queueBtn);
				} else {
					playerActions.appendChild(playerBtn);
				}
			}

			// 2. Playlist / Album Page Header Button
			const pageKind = this.getPageKind();
			if (pageKind === "playlist") {
				const playlistActions = document.querySelector(
					".listenSection .soundActions, .fullListenHero .soundActions, .sound__actions .soundActions",
				);
				if (
					playlistActions &&
					!playlistActions.querySelector(".yyidl-sc-collection-button")
				) {
					const collBtn = document.createElement("button");
					collBtn.type = "button";
					collBtn.className =
						"yyidl-sc-collection-button sc-button sc-button-medium yyidl-owned";
					collBtn.dataset.yyidlOwned = "true";
					collBtn.title = "Скачать альбом/плейлист целиком";
					collBtn.innerHTML = `${
						core.icons?.get("download") || ""
					}<span class="yyidl-sc-label">Скачать все</span>`;
					collBtn.addEventListener("click", async (e) => {
						e.preventDefault();
						e.stopPropagation();
						await this.downloadPlaylist(
							globalThis.location.href,
							collBtn,
						);
					});
					playlistActions.appendChild(collBtn);
				}
			}

			// 3. Single Track Page Header Button
			if (pageKind === "track") {
				const heroActions = document.querySelector(
					".fullListenHero .soundActions, .listenSection .soundActions, .sound__actions .soundActions, .soundActions",
				);
				if (
					heroActions &&
					!heroActions.querySelector(".yyidl-sc-hero-button") &&
					!heroActions.querySelector(".yyidl-sc-collection-button")
				) {
					const heroBtn = document.createElement("button");
					heroBtn.type = "button";
					heroBtn.className =
						"yyidl-sc-btn yyidl-sc-hero-button sc-button sc-button-medium yyidl-owned";
					heroBtn.dataset.yyidlOwned = "true";
					heroBtn.title = "Скачать трек";
					heroBtn.innerHTML = `${
						core.icons?.get("download") || ""
					}<span class="yyidl-sc-label">Скачать</span>`;
					heroBtn.addEventListener("click", async (e) => {
						e.preventDefault();
						e.stopPropagation();
						await this.downloadTrack(
							globalThis.location.href,
							heroBtn,
						);
					});
					heroActions.appendChild(heroBtn);
				}
			}

			// 4. Tracklist Rows in Playlists / Sets
			const trackRows = document.querySelectorAll(
				".trackItem, .trackList__item",
			);
			for (const row of trackRows) {
				const rowActions = row.querySelector(
					".trackItem__actions, .trackItem__additionalActions",
				);
				if (
					rowActions &&
					!rowActions.querySelector(".yyidl-sc-track-button")
				) {
					const rowBtn = document.createElement("button");
					rowBtn.type = "button";
					rowBtn.className =
						"yyidl-sc-track-button sc-button sc-button-small yyidl-owned";
					rowBtn.dataset.yyidlOwned = "true";
					rowBtn.title = "Скачать этот трек";
					rowBtn.innerHTML = core.icons?.get("download") || "";
					rowBtn.addEventListener("click", async (e) => {
						e.preventDefault();
						e.stopPropagation();
						const link = row.querySelector(
							".trackItem__trackTitle, a[href]",
						);
						const href =
							link?.getAttribute("href") || link?.href || null;
						if (!href) return;
						const trackUrl = new URL(
							href,
							"https://soundcloud.com",
						).href;
						await this.downloadTrack(trackUrl, rowBtn);
					});
					rowActions.appendChild(rowBtn);
				}
			}

			// 5. Track Cards in Stream / Charts / Search / Artist profiles / Library
			const cards = document.querySelectorAll(
				".playableTile, .audibleTile, .soundList__item, .searchList__item, .userStreamItem, .sound:not(.fullListenHero)",
			);
			for (const card of cards) {
				// Modern SoundCloud Playable Tiles (e.g. /you/library, Discover, Charts)
				if (
					card.classList.contains("playableTile") ||
					card.classList.contains("audibleTile") ||
					card.querySelector(".playableTile__artwork")
				) {
					let actionWrapper = card.querySelector(
						".playableTile__actionWrapper, .playableTile__actions",
					);
					if (!actionWrapper) {
						const artwork = card.querySelector(".playableTile__artwork");
						if (artwork) {
							const actions = document.createElement("div");
							actions.className = "playableTile__actions";
							actionWrapper = document.createElement("div");
							actionWrapper.className = "playableTile__actionWrapper";
							actions.appendChild(actionWrapper);
							artwork.appendChild(actions);
						}
					}
					if (
						actionWrapper &&
						!actionWrapper.querySelector(".yyidl-sc-tile-button")
					) {
						const tileBtn = document.createElement("button");
						tileBtn.type = "button";
						tileBtn.className =
							"sc-button sc-button-small sc-button-icon sc-button-secondary yyidl-sc-tile-button yyidl-owned";
						tileBtn.dataset.yyidlOwned = "true";
						tileBtn.title = "Скачать (AppYa)";
						tileBtn.setAttribute("aria-label", "Скачать");
						tileBtn.innerHTML = `<div>${
							core.icons?.get("download") || ""
						}</div>`;
						tileBtn.addEventListener("click", async (e) => {
							e.preventDefault();
							e.stopPropagation();
							const link = card.querySelector(
								"a.playableTile__mainHeading, a.playableTile__heading, a.playableTile__image, a[href]",
							);
							const href =
								link?.getAttribute("href") || link?.href || null;
							if (!href) return;
							const itemUrl = new URL(
								href,
								"https://soundcloud.com",
							).href;
							if (itemUrl.includes("/sets/")) {
								await this.downloadPlaylist(itemUrl, tileBtn);
							} else {
								await this.downloadTrack(itemUrl, tileBtn);
							}
						});
						if (actionWrapper.firstChild) {
							actionWrapper.insertBefore(tileBtn, actionWrapper.firstChild);
						} else {
							actionWrapper.appendChild(tileBtn);
						}
					}
					continue;
				}

				// Standard sound items (soundList__item, searchList__item, soundActions)
				const cardActions = card.querySelector(
					".soundActions, .sound__actions",
				);
				if (
					cardActions &&
					!cardActions.querySelector(".yyidl-sc-card-button") &&
					!cardActions.querySelector(".yyidl-sc-collection-button")
				) {
					const cardBtn = document.createElement("button");
					cardBtn.type = "button";
					cardBtn.className =
						"yyidl-sc-btn yyidl-sc-card-button sc-button sc-button-small sc-button-responsive yyidl-owned";
					cardBtn.dataset.yyidlOwned = "true";
					cardBtn.title = "Скачать";
					cardBtn.innerHTML = `${
						core.icons?.get("download") || ""
					}<span class="yyidl-sc-label">Скачать</span>`;
					cardBtn.addEventListener("click", async (e) => {
						e.preventDefault();
						e.stopPropagation();
						const titleLink = card.querySelector(
							".soundTitle__title, a.soundTitle__title, .sound__header a[href]",
						);
						const href =
							titleLink?.getAttribute("href") ||
							titleLink?.href ||
							null;
						if (!href) return;
						const itemUrl = new URL(
							href,
							"https://soundcloud.com",
						).href;
						if (itemUrl.includes("/sets/")) {
							await this.downloadPlaylist(itemUrl, cardBtn);
						} else {
							await this.downloadTrack(itemUrl, cardBtn);
						}
					});
					cardActions.appendChild(cardBtn);
				}
			}
			this.updateButtons();
		},

		cleanup() {
			document
				.querySelectorAll(".yyidl-owned")
				.forEach((node) => node.remove());
		},
	};

	sites.soundcloud = adapter;

	// Start Runtime with MutationObserver
	core.startSiteRuntime({ adapter });

	function currentTarget() {
		const playing = adapter.getPlayingTrackHref();
		if (playing) return { url: playing, playlist: false };
		const page = adapter.getPageKind();
		return {
			url: page === "track" || page === "playlist" ? globalThis.location.href : null,
			playlist: page === "playlist",
		};
	}

	async function resolveEntity({ url, playlist }) {
		if (!url) return null;
		const clientId = await main.getClientId();
		if (playlist) return main.buildPlaylistMediaEntity(await main.resolvePlaylist(url, clientId));
		const track = await main.resolveTrack(url, clientId);
		return main.buildTrackMediaEntity(track, null, { pageUrl: url });
	}

	core.registerContentAdapter({
		id: adapter.id,
		onBatchUpdate: updateBatch,
		onJobUpdate(job) {
			if (adapter.session?.getJob()?.taskId === job.taskId) adapter.session.setJob(job);
			else if (adapter.rememberJob(job)) adapter.updateButtons();
		},
		async getPageContext() {
			const target = currentTarget();
			const entity = await resolveEntity(target).catch(() => null);
			return {
				source: adapter.id, supported: true, entity,
				capabilities: {
					downloadAudio: Boolean(entity),
					downloadTrack: Boolean(entity),
					downloadThumbnail: Boolean(entity?.bestThumbnail),
					downloadCollection: Boolean(target.playlist && entity),
				},
				job: adapter.currentJob || null,
			};
		},
		async downloadCurrent(kind) {
			const target = currentTarget();
			if (!target.url) throw new Error("Включите трек в SoundCloud или откройте страницу трека");
			if (kind === "thumbnail") {
				const task = core.downloadPlanner.thumbnail(await resolveEntity(target));
				if (!task) throw new Error("Обложка недоступна");
				return adapter.getSession().enqueuePlan(task);
			}
			if (kind === "collection" || target.playlist) return adapter.downloadPlaylist(target.url);
			return adapter.downloadTrack(target.url);
		},
	});
})();
