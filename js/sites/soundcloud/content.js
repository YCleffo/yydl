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
			const phase = core.jobState.isTerminal(job) ? job.state : job?.phase || job?.state || "idle";
			const percent = Number.isFinite(job?.percent) ? Math.min(99, Math.max(0, Math.floor(job.percent))) : null;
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

				const total = playlist.tracks.length;
				core.showToast?.(
					`Найдено треков: ${total}. Подготовка к загрузке…`,
				);

				const isAlbum =
					playlist.is_album === true || playlist.set_type === "album";
				const albumTitle =
					playlist.title || (isAlbum ? "Album" : "Playlist");
				const artist =
					playlist.user?.username || "SoundCloud Artist";
				const folder = `${artist} - ${albumTitle}`;

				const tasks = [];
				for (let i = 0; i < playlist.tracks.length; i++) {
					const track = playlist.tracks[i];
					if (!track || !track.id) continue;

					const entity = main.buildTrackMediaEntity(
						track,
						null,
						{
							albumTitle,
							trackNumber: i + 1,
							trackTotal: total,
							index: i,
							pageUrl:
								track.permalink_url || playlist.permalink_url,
						},
					);

					if (entity && entity.items[0]) {
						const item = entity.items[0];
						entity.outputFolder = folder;
						entity.numberingTracks = true;

						// Deferred task to be resolved in background
						const baseFilename = core.buildMediaFilename({
							source: "soundcloud",
							author: entity.author,
							title: entity.title,
							kind: "audio",
							ext: "mp3",
						});
						const numbered = `${String(i + 1).padStart(
							2,
							"0",
						)}. ${baseFilename}`;
						const filename = `${core.sanitizePath(
							folder,
						)}/${numbered}`;
						const deferredTask = core.validateDownloadTask({
							source: "soundcloud",
							entityId: String(track.id),
							itemId: String(track.id),
							kind: "audio",
							pageUrl:
								track.permalink_url ||
								playlist.permalink_url ||
								globalThis.location.href,
							deferred: true,
							resolverData: {
								trackId: String(track.id),
								albumTitle,
								trackNumber: i + 1,
								trackTotal: total,
							},
							filename,
							formatId: "mp3",
							mime: "audio/mpeg",
							container: "mp3",
							title: entity.title,
							author: entity.author,
							coverUrl: item.coverUrl,
							requireCover: item.requireCover,
							metadata: item.metadata,
							processors: [{ type: "audio-tag" }],
						});
						if (deferredTask) tasks.push(deferredTask);
					}
				}

				if (!tasks.length) {
					throw new Error(
						"Не удалось сформировать список задач для скачивания",
					);
				}

				globalThis.chrome?.runtime?.sendMessage?.({
					action: "appya.media.download-many",
					data: { plans: tasks },
				});

				core.showToast?.(
					`Добавлено в очередь загрузок: ${tasks.length} треков`,
				);

				if (button) {
					core.setDownloadButtonState(button, "success");
					setTimeout(() => {
						core.setDownloadButtonState(button, "idle");
					}, 2500);
				}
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

	// Runtime Message Listener for Popup and Background
	if (globalThis.chrome?.runtime?.onMessage?.addListener) {
		chrome.runtime.onMessage.addListener(
			(message, _sender, sendResponse) => {
				if (message?.action === "appya.media-job-update" && message.job?.source === "soundcloud") {
					if (adapter.session?.getJob()?.taskId === message.job.taskId) adapter.session.setJob(message.job);
					else if (adapter.rememberJob(message.job)) adapter.updateButtons();
					return false;
				}
				if (message?.action === "appya.get-page-context") {
					Promise.resolve()
						.then(async () => {
							const playingHref = adapter.getPlayingTrackHref();
							const pageKind = adapter.getPageKind();
							const isPlaylist =
								!playingHref && pageKind === "playlist";
							const isSingleTrack =
								!playingHref && pageKind === "track";
							const targetUrl =
								playingHref ||
								(isPlaylist || isSingleTrack
									? globalThis.location.href
									: null);

							let entity = null;
							if (targetUrl) {
								try {
									const clientId = await main.getClientId();
									if (isPlaylist) {
										const playlist =
											await main.resolvePlaylist(
												targetUrl,
												clientId,
											);
										entity =
											main.buildPlaylistMediaEntity(
												playlist,
											);
									} else {
										const track = await main.resolveTrack(
											targetUrl,
											clientId,
										);
										entity = main.buildTrackMediaEntity(
											track,
											null,
											{ pageUrl: targetUrl },
										);
									}
								} catch (err) {
									console.warn(
										`${LOG_PREFIX} Context resolution error:`,
										err,
									);
								}
							}

							return {
								source: "soundcloud",
								supported: true,
								entity,
								capabilities: {
									downloadAudio: Boolean(entity),
									downloadTrack: Boolean(entity),
									downloadThumbnail: Boolean(
										entity?.thumbnail ||
											entity?.bestThumbnail,
									),
									downloadCollection: Boolean(
										isPlaylist && entity,
									),
								},
								job: adapter.currentJob || null,
							};
						})
						.then(sendResponse)
						.catch(() =>
							sendResponse({
								source: "soundcloud",
								supported: true,
								entity: null,
								capabilities: { downloadAudio: false },
								job: null,
							}),
						);
					return true;
				}

				if (message?.action === "appya.download-current-media") {
					Promise.resolve()
						.then(async () => {
							const kind = message.kind || "audio";
							const playingHref = adapter.getPlayingTrackHref();
							const pageKind = adapter.getPageKind();
							const isPlaylist =
								!playingHref && pageKind === "playlist";
							const isSingleTrack =
								!playingHref && pageKind === "track";
							const targetUrl =
								playingHref ||
								(isPlaylist || isSingleTrack
									? globalThis.location.href
									: null);

							if (!targetUrl) {
								throw new Error(
									"Включите трек в SoundCloud или откройте страницу трека",
								);
							}

							if (
								kind === "collection" ||
								(!playingHref && pageKind === "playlist")
							) {
								await adapter.downloadPlaylist(targetUrl);
								return { success: true };
							}

							if (kind === "thumbnail") {
								const clientId = await main.getClientId();
								const track = await main.resolveTrack(
									targetUrl,
									clientId,
								);
								const rawCover =
									track.artwork_url ||
									track.user?.avatar_url;
								const coverUrl = main.normalizeArtworkUrl(
									rawCover,
									"t500x500",
								);
								if (!coverUrl)
									throw new Error("Обложка недоступна");
								const artist =
									track.user?.username || "SoundCloud";
								const title = track.title || "Track";
								const res = await fetch(coverUrl);
								const blob = await res.blob();
								await core.saveBlob(blob, {
									filename: `${core.sanitizeFilename(
										`${artist} - ${title}`,
									)} - cover.jpg`,
									mimeType: "image/jpeg",
								});
								return { success: true };
							}

							await adapter.downloadTrack(targetUrl);
							return { success: true };
						})
						.then(sendResponse)
						.catch((err) =>
							sendResponse({
								success: false,
								error: err.message || "Ошибка загрузки",
							}),
						);
					return true;
				}

				return false;
			},
		);
	}
})();
