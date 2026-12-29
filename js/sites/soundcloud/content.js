(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const sites = (globalThis.appYaSites = globalThis.appYaSites || {});
	const main = globalThis.appYaSoundcloudMain;
	const LOG_PREFIX = "[yydl/SoundCloud:Content]";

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
			adapter.paintBatch(button, "loading", "Обработано треков: " + done + " из " + batch.accepted,
				Math.floor(done * 100 / batch.accepted));
			return;
		}
		batches.delete(batch.batchId);
		const title = core.jobState.describeBatchResult({ ...batch, skipped });
		core.showToast?.(title);
		const state = batch.cancelled ? "cancelled" : batch.failed || skipped ? "error" : "success";
		adapter.paintBatch(button, state, title);
	}

	const adapter = {
		...globalThis.createSoundcloudControls({ core, main }),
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
			const key = this.trackKey(trackUrlOrId);
			if (this.pendingTracks.get(key)?.state === "resolving") return { success: true, pending: true };
			const known = this.jobsByTrack.get(String(this.trackIdsByUrl.get(key)));
			if (core.jobState.isActive(known)) return { success: true, pending: true, taskId: known.taskId };
			this.pendingTracks.set(key, { state: "resolving", phase: "resolving" });
			try {
				this.updateButtons();
				const clientId = await main.getClientId();
				const track = await main.resolveTrack(trackUrlOrId, clientId);
				if (!track)
					throw new Error(
						"Не удалось получить данные трека SoundCloud",
					);

				const stream = await main.resolveMediaStream(track, clientId);
				if (!stream?.streamUrl)
					throw new Error("Не удалось получить аудиопоток трека");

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

				if (button) {
					core.showToast?.("Скачивание трека начато…");
				}

				const session = this.getSession();
				if (core.jobState.isTerminal(session.getJob?.())) {
					session.setJob(null);
				}
				this.jobsByTrack.delete(String(track.id));
				const result = await session.enqueuePlan(task);
				this.pendingTracks.delete(key);
				this.updateButtons();
				return result;
			} catch (err) {
				this.pendingTracks.set(key, { state: "failed", phase: "failed" });
				console.error(`${LOG_PREFIX} downloadTrack error:`, err?.code || err?.name);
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
				this.paintBatch(button, "loading", "Подготавливаем плейлист…");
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
						metadata: item.metadata, coverUrl: item.coverUrl, coverAlternatives: item.coverAlternatives,
						requireCover: item.requireCover,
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
				} else this.paintBatch(button, "idle");
				return result;
			} catch (err) {
				this.paintBatch(button, "error", err.message);
				core.showToast?.(
					err.message || "Ошибка при скачивании плейлиста",
				);
				throw err;
			}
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
