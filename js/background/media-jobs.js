(() => {
	const core = globalThis.appYaCore;
	const stateMachine = core.jobState;
	const popupPorts = new Set();
	let lastGeneration = 0;
	globalThis.chrome?.runtime?.onConnect?.addListener((port) => {
		if (port.name !== "appya.popup-updates" ||
			port.sender?.url !== chrome.runtime.getURL("html/popup.html")) return;
		popupPorts.add(port);
		port.onDisconnect.addListener(() => popupPorts.delete(port));
	});
	const safeError = (error, source) => {
		const messages = {
			SITE_DOWNLOAD_TIMEOUT: "Загрузка не ответила вовремя. Очередь продолжит работу.",
			COVER_UNAVAILABLE: "У трека нет обложки. Файл без обложки не сохранён.",
			COVER_FETCH_FAILED: "Не удалось загрузить обложку. Файл без обложки не сохранён.",
			COVER_IMAGE_UNSUPPORTED: "Формат обложки не поддерживается. Файл без обложки не сохранён.",
			AUDIO_FORMAT_UNSUPPORTED: "Сайт вернул неподдерживаемый формат аудио.",
			MEDIA_RESPONSE_NOT_AUDIO: "Сайт не вернул аудиоданные или передал неполный файл.",
			MEDIA_RESPONSE_NOT_VIDEO: "Сайт не вернул видео MP4 или передал неполный файл.",
			FLAC_STREAM_INVALID: "Полученный FLAC-файл повреждён или имеет другой формат.",
			FLAC_TAG_FAILED: "Не удалось добавить теги и обложку в FLAC-файл.",
			ID3_TAG_FAILED: "Не удалось добавить ID3-теги и обложку в MP3-файл.",
			ID3_WRITER_UNAVAILABLE: "Не удалось добавить ID3-теги. Файл без тегов не сохранён.",
			AUDIO_TAG_FAILED: "Не удалось добавить теги к аудио. Файл без тегов не сохранён.",
			BROWSER_TRACKING_UNAVAILABLE: "Браузер не подтвердил начало сохранения файла.",
			BROWSER_HANDOFF_FAILED: "Не удалось передать файл браузеру для сохранения.",
			MEDIA_FETCH_FAILED: "Не удалось получить медиапоток. При повторе ссылка будет обновлена.",
			PROCESSING_SIZE_LIMIT: "Файл слишком большой для обработки в браузере.",
			SERVER_FORBIDDEN: "Сервер отклонил ссылку на видео (403). Повторите загрузку, чтобы обновить ссылку.",
			SERVER_UNAUTHORIZED: "Сервер отклонил доступ к видео. Повторите загрузку, чтобы обновить ссылку.",
			NETWORK_FAILED: "Сетевая ошибка при сохранении файла браузером.",
		};
		const code = error?.code || (typeof error === "string" ? error : null);
		const siteMessages = core.sources?.get(source)?.errorMessages;
		if (siteMessages && Object.hasOwn(siteMessages, code)) return siteMessages[code];
		if (Object.hasOwn(messages, code)) return messages[code];
		const message = String(error?.message || error || "");
		return /^HTTP [45]\d\d$/.test(message)
			? message
			: "Не удалось скачать файл.";
	};
	const tracker = (globalThis.mediaJobTracker = {
		jobs: {},
		reserveGeneration() {
			lastGeneration = Math.max(Date.now() * 1024, lastGeneration + 1);
			return lastGeneration;
		},
		notifyPopup(job = null) {
			for (const port of popupPorts) {
				try { port.postMessage({ action: "appya.media-popup-update", job }); }
				catch (_) { popupPorts.delete(port); }
			}
		},
		loaded: false,
		diagnostics: false,
		trace(event, fields) {
			if (this.diagnostics)
				console.info("[appYa/download-diagnostic]", { event, ...fields, at: Date.now() });
		},
		loadPromise: null,
		waiters: new Map(),
		pollTimer: null,
		// Media metadata and task IDs live only for this worker lifetime. Chrome owns
		// native downloads after the worker stops; downloadId is only a RAM handle.
		pendingFilenames: new Map(),
		pendingUrlsByTask: new Map(),
		blobReservations: new Map(),
		blobUrlByTask: new Map(),

		reserveBlob(task, tabId, blobUrl) {
			const taskId = core.createMediaTaskId(task);
			if (!taskId || !blobUrl || this.blobReservations.has(blobUrl))
				return false;
			const timer = setTimeout(async () => {
				const reservation = this.blobReservations.get(blobUrl);
				if (!reservation) return;
				let item = null;
				try {
					if (chrome.downloads?.search)
						item = await this.search({ url: blobUrl });
				} catch (_) {}
				if (item?.url !== blobUrl) item = null;
				if (this.blobReservations.get(blobUrl) !== reservation) return;
				this.blobReservations.delete(blobUrl);
				if (Number.isInteger(item?.id)) {
					this.start(task, item.id, tabId).catch(() => {});
					return;
				}
				this.blobUrlByTask.delete(taskId);
				this.pendingFilenames.delete(blobUrl);
				this.fail(task, Object.assign(new Error("Browser did not start the file download"),
					{ code: "BROWSER_TRACKING_UNAVAILABLE" }));
			}, 15000);
			this.blobReservations.set(blobUrl, { task, tabId, timer });
			this.blobUrlByTask.set(taskId, blobUrl);
			this.registerPendingFilename(blobUrl, task.filename, taskId);
			this.trace("blob_reserved", { taskId, formatId: task.formatId || null,
				videoId: task.entityId || null });
			return true;
		},

		async waitForCompletion(task) {
			const taskId = core.createMediaTaskId(task);
			await this.load();
			const job = this.jobs[taskId];
			if (job?.state === "completed") return job;
			if (job && stateMachine.isTerminal(job))
				throw new Error(job.error || "Download interrupted");
			return new Promise((resolve, reject) => {
				const list = this.waiters.get(taskId) || [];
				list.push({ resolve, reject });
				this.waiters.set(taskId, list);
			});
		},

		registerPendingFilename(url, filename, taskId = null) {
			if (!url || !filename) return;
			this.pendingFilenames.set(url, filename);
			if (taskId) this.pendingUrlsByTask.set(taskId, url);
			try {
				const parsed = new URL(url);
				this.pendingFilenames.set(
					parsed.pathname + parsed.search,
					filename,
				);
			} catch (_) {}
		},

		getPendingFilename(item) {
			if (!item) return null;
			if (item.url && this.pendingFilenames.has(item.url)) {
				return this.pendingFilenames.get(item.url);
			}
			try {
				const parsed = new URL(item.url);
				const key = parsed.pathname + parsed.search;
				if (this.pendingFilenames.has(key))
					return this.pendingFilenames.get(key);
			} catch (_) {}
			const job = Object.values(this.jobs).find(
				(j) =>
					(j.downloadId != null && j.downloadId === item.id) ||
					(j.url && j.url === item.url),
			);
			if (job?.filename) return job.filename;
			if (
				item.filename &&
				!/^videoplayback(?:\s*\(\d+\))?\.mp4$/i.test(item.filename)
			) {
				return item.filename;
			}
			return null;
		},

		async load() {
			if (this.loaded) return this.jobs;
			if (!this.loadPromise)
				this.loadPromise = Promise.resolve()
					// Remove legacy stored job metadata without ever reading it.
					.then(() =>
						chrome.storage?.session?.remove?.("appYa_media_jobs"),
					)
					.catch(() => {})
					.then(async () => {
						try {
							const settings = await chrome.storage?.local?.get?.("appya_download_diagnostics");
							this.diagnostics = settings?.appya_download_diagnostics === true;
						} catch (_) {}
						this.loaded = true;
						return this.jobs;
					});
			return this.loadPromise;
		},

		async commit(job) {
			await this.load();
			const current = this.jobs[job.taskId];
			if (current && current !== job && current.generation >= job.generation) return current;
			job.updatedAt = Date.now();
			job.revision = (job.revision || 0) + 1;
			this.jobs[job.taskId] = job;
			// A collection can have more than 40 queued tracks. Never evict an
			// unfinished task: the queue still needs its state and completion waiter.
			const active = [];
			const recentTerminal = [];
			for (const item of Object.values(this.jobs)) {
				if (stateMachine.isActive(item)) active.push(item);
				else recentTerminal.push(item);
			}
			recentTerminal.sort((a, b) => b.updatedAt - a.updatedAt);
			this.jobs = Object.fromEntries(
				[...active, ...recentTerminal.slice(0, 40)]
					.map((item) => [item.taskId, item]),
			);
			if (job.tabId && chrome.tabs?.sendMessage) {
				try {
					const sent = chrome.tabs.sendMessage(
						job.tabId,
						{ action: "appya.media-job-update", job },
						() => void chrome.runtime?.lastError,
					);
					if (sent?.catch) sent.catch(() => {});
				} catch (_) {}
			}
			if (stateMachine.isTerminal(job))
				core.sources.get(job.source)?.onJobTerminal?.(job);
			this.notifyPopup(job);
			return job;
		},

		async updateProgress(task, data = {}) {
			const taskId = core.createMediaTaskId(task);
			if (!taskId) return null;
			await this.load();
			const job = this.jobs[taskId];
			if (!job || !stateMachine.isActive(job)) return job || null;
			if (data.runId && job.processingRunId !== data.runId) return job;
			if (Number.isFinite(data.progressAttempt) && data.progressAttempt < (job.progressAttempt || 0)) return job;

			const target =
				data.phase === "muxing" || data.phase === "tagging"
					? "processing"
					: data.phase === "handoff" ? "saving"
					: ["waiting_network", "video", "audio"].includes(data.phase)
						? "downloading"
						: data.phase || data.state;
			const advanced = stateMachine.advance(job, target);
			if (!advanced) return job;
			const next = stateMachine.applyProgress(advanced, data);
			if (Object.keys(next).every((key) => Object.is(job[key], next[key]))) return job;
			Object.assign(job, next);
			await this.commit(job);
			return job;
		},

		async queue(task, tabId, generation = this.reserveGeneration()) {
			const taskId = core.createMediaTaskId(task);
			if (!taskId) return null;
			const job = stateMachine.transition({ taskId }, "queued", {
				taskId,
				generation,
				source: task.source,
				entityId: task.entityId,
				itemId: task.itemId || null,
				kind: task.kind,
				formatId: task.formatId || "default",
				tabId: tabId || null,
				requiresMerge: Boolean(task.requiresMerge),
				audioFormatId: task.audioFormatId || "",
				audioMime: task.audioMime || "",
				audioContainer: task.audioContainer || "",
				fallbackFilename: task.fallbackFilename || "",
				phase: "queued",
				downloadId: null,
				bytesReceived: 0,
				totalBytes: task.requiresMerge &&
					!(Number(task.contentLength) > 0 && Number(task.audioContentLength) > 0)
					? -1 : (Number(task.contentLength) || 0) +
						(Number(task.audioContentLength) || 0) || -1,
				percent: null,
				filename: task.filename,
				title: task.title || "",
			});
			return this.commit(job);
		},

		async start(task, downloadId, tabId) {
			const taskId = core.createMediaTaskId(task);
			await this.load();
			const job = this.jobs[taskId] || (await this.queue(task, tabId));
			if (!stateMachine.isActive(job))
				throw new Error(job.error || "Download already finished");
			const next = stateMachine.advance(
				job,
				job.state === "saving" ? "saving" : "downloading",
			);
			if (!next) throw new Error("Invalid download state");
			Object.assign(job, next, { downloadId, phase: next.state,
				filename: task.filename, title: task.title || job.title,
				bytesReceived: 0, totalBytes: -1, percent: null,
				lastProgressAt: Date.now() });
			this.trace("browser_started", { taskId, downloadId, phase: next.state });
			await this.commit(job);
			this.schedulePoll();
			const completion = new Promise((resolve, reject) => {
				const list = this.waiters.get(taskId) || [];
				list.push({ resolve, reject });
				this.waiters.set(taskId, list);
			});
			await this.refresh(job);
			return completion;
		},

		async fail(task, error, options = {}) {
			await this.load();
			const job = this.jobs[core.createMediaTaskId(task)];
			if (!job || !stateMachine.isActive(job) ||
				(options.generation != null && job.generation !== options.generation)) return;
			Object.assign(
				job,
				stateMachine.transition(job, "failed", {
					phase: "failed",
					error: safeError(error, job.source),
					...(options.replacedByTaskId
						? { replacedByTaskId: options.replacedByTaskId }
						: {}),
				}),
			);
			await this.commit(job);
			await this.finish(job);
		},

		async cancel(taskId, generation) {
			await this.load();
			const job = this.jobs[taskId];
			if (!job || (generation != null && job.generation !== generation) || !stateMachine.isActive(job)) return false;
			Object.assign(
				job,
				stateMachine.transition(job, "cancelled", {
					phase: "cancelled",
					error: "Загрузка отменена",
				}),
			);
			if (job.downloadId != null && chrome.downloads?.cancel)
				chrome.downloads.cancel(
					job.downloadId,
					() => void chrome.runtime?.lastError,
				);
			await this.commit(job);
			await this.finish(job);
			return true;
		},

		search(downloadIdOrQuery) {
			return new Promise((resolve, reject) => {
				let settled = false;
				const timeout = setTimeout(() => {
					if (settled) return;
					settled = true;
					resolve(null);
				}, 5000);
				const done = (items) => {
					if (settled) return;
					settled = true;
					if (typeof clearTimeout === "function") clearTimeout(timeout);
					if (chrome.runtime?.lastError)
						reject(new Error(chrome.runtime.lastError.message));
					else resolve(items?.[0] || null);
				};
				try {
					const result = chrome.downloads.search(
						typeof downloadIdOrQuery === "number"
							? { id: downloadIdOrQuery } : downloadIdOrQuery,
						done,
					);
					if (result?.then) result.then(done, (error) => {
						if (settled) return;
						settled = true;
						if (typeof clearTimeout === "function") clearTimeout(timeout);
						reject(error);
					});
				} catch (error) {
					if (typeof clearTimeout === "function") clearTimeout(timeout);
					reject(error);
				}
			});
		},

		async refresh(job, forcedState) {
			if (this.jobs[job.taskId] !== job || !stateMachine.isActive(job)) return this.jobs[job.taskId] || job;
			if (job.downloadId == null || !chrome.downloads?.search) return job;
			let item;
			try {
				item = await this.search(job.downloadId);
			} catch (_) { item = null; }
			if (this.jobs[job.taskId] !== job || !stateMachine.isActive(job)) return this.jobs[job.taskId] || job;
			if (!item) {
				job.missingSince ||= Date.now();
				if (Date.now() - job.missingSince >= 30000) {
					Object.assign(job, stateMachine.transition(job, "interrupted", {
						phase: "interrupted",
						error: "Не удалось получить состояние загрузки в браузере",
					}));
					await this.commit(job);
					await this.finish(job);
				}
				return job;
			}
			delete job.missingSince;
			const state = forcedState || item.state;
			const bytesReceived = Math.max(0, Number(item.bytesReceived) || 0);
			if (bytesReceived > (job.browserBytesReceived || 0)) {
				job.lastProgressAt = Date.now();
				this.trace("browser_progress", { taskId: job.taskId,
					downloadId: job.downloadId, received: bytesReceived,
					expected: Number(item.totalBytes) || null,
					lastByteAt: job.lastProgressAt });
			}
			job.browserBytesReceived = bytesReceived;
			if (state === "in_progress" && !item.paused &&
				Date.now() - (job.lastProgressAt || Date.now()) >= 300000) {
				chrome.downloads?.cancel?.(job.downloadId, () => void chrome.runtime?.lastError);
				Object.assign(job, stateMachine.transition(job, "interrupted", {
					phase: "interrupted",
					error: "Сохранение в браузере остановилось: 5 минут без новых байтов",
				}));
				await this.commit(job);
				await this.finish(job);
				return job;
			}
			const totalBytes = Number.isFinite(Number(item.totalBytes))
				? Number(item.totalBytes)
				: -1;
			const percent =
				totalBytes > 0
					? Math.min(
							100,
							Math.floor((bytesReceived / totalBytes) * 100),
						)
					: null;
			if (
				((state === "complete" && job.state === "completed") ||
					(state === "in_progress" && stateMachine.isActive(job))) &&
				job.bytesReceived === bytesReceived &&
				job.totalBytes === totalBytes
			)
				return job;
			const nextState =
				state === "complete"
					? "completed"
					: state === "interrupted"
						? "interrupted"
						: job.state === "saving"
							? "saving"
							: "downloading";
			const advanced = stateMachine.advance(job, nextState);
			if (!advanced) return job;
			Object.assign(job, advanced, {
				bytesReceived,
				totalBytes,
				percent:
					nextState === "completed"
						? 100
						: percent == null
							? null
							: Math.min(99, percent),
			});
			if (job.state === "interrupted") {
				console.warn("[appYa/download] Browser download interrupted", item.error || "unknown");
				job.error = safeError(item.error, job.source);
				if (
					job.downloadId &&
					["SERVER_FORBIDDEN", "NETWORK_FAILED"].includes(item.error)
				)
					chrome.downloads?.erase?.({ id: job.downloadId }, () => {});
			}
			await this.commit(job);
			if (!stateMachine.isActive(job)) await this.finish(job);
			return job;
		},

		async finish(job) {
			this.trace("terminal", { taskId: job.taskId, downloadId: job.downloadId,
				state: job.state });
			const originalUrl = this.pendingUrlsByTask.get(job.taskId);
			if (originalUrl) {
				this.pendingUrlsByTask.delete(job.taskId);
				this.pendingFilenames.delete(originalUrl);
				try {
					const parsed = new URL(originalUrl);
					this.pendingFilenames.delete(
						parsed.pathname + parsed.search,
					);
				} catch (_) {}
			}
			globalThis.downloadManager?.recordBatchTerminal?.(
				job.taskId,
				job.state,
				job.generation,
			);
			const blobUrl = this.blobUrlByTask.get(job.taskId);
			if (blobUrl) {
				this.blobUrlByTask.delete(job.taskId);
				this.pendingFilenames.delete(blobUrl);
				const reservation = this.blobReservations.get(blobUrl);
				if (reservation) {
					clearTimeout(reservation.timer);
					this.blobReservations.delete(blobUrl);
				}
			}
			for (const waiter of this.waiters.get(job.taskId) || []) {
				if (job.state === "completed") waiter.resolve(job);
				else waiter.reject(new Error(job.error || "Загрузка прервана"));
			}
			this.waiters.delete(job.taskId);
			const cleanupTimer = setTimeout(() => {
				if (
					this.jobs[job.taskId] === job &&
					!stateMachine.isActive(job)
				)
					delete this.jobs[job.taskId];
			}, 60000);
			cleanupTimer?.unref?.();
		},

		async getJob(source, entityId, itemId = null, selection = {}) {
			await this.load();
			const jobs = Object.values(this.jobs).filter(
				(job) =>
					job.source === source &&
					job.entityId === entityId &&
					(!itemId || job.itemId === itemId) &&
					(!selection.taskId || job.taskId === selection.taskId) &&
					(!selection.kind || job.kind === selection.kind),
			);
			jobs.sort(
				(a, b) =>
					stateMachine.isActive(b) - stateMachine.isActive(a) ||
					b.updatedAt - a.updatedAt,
			);
			let job = jobs[0] || null;
			if (job?.replacedByTaskId) job = this.jobs[job.replacedByTaskId] || job;
			if (job && stateMachine.isActive(job)) job = await this.refresh(job);
			return job;
		},

		schedulePoll() {
			if (this.pollTimer || !chrome.downloads?.search) return;
			if (
				!Object.values(this.jobs).some(
					(job) =>
						stateMachine.isActive(job) && job.downloadId != null,
				)
			)
				return;
			this.pollTimer = setTimeout(async () => {
				this.pollTimer = null;
				await Promise.all(
					Object.values(this.jobs)
						.filter(
							(job) =>
								stateMachine.isActive(job) &&
								job.downloadId != null,
						)
						.map((job) => this.refresh(job)),
				);
				this.schedulePoll();
			}, 450);
		},

		async resume() {
			await this.load();
			await Promise.all(
				Object.values(this.jobs)
					.filter(
						(job) =>
							stateMachine.isActive(job) &&
							job.downloadId != null,
					)
					.map((job) => this.refresh(job)),
			);
			this.schedulePoll();
		},

		async interruptTab(tabId) {
			await this.load();
			await Promise.all(
				Object.values(this.jobs)
					.filter(
						(job) =>
						job.tabId === tabId &&
						!core.sources.get(job.source)?.survivesTabClose &&
							stateMachine.isActive(job) &&
							job.downloadId == null,
					)
					.map(async (job) => {
						Object.assign(
							job,
							stateMachine.transition(job, "interrupted", {
								phase: "interrupted",
								error: "Вкладка закрыта до передачи файла браузеру",
							}),
						);
						await this.commit(job);
						await this.finish(job);
					}),
			);
		},
	});

	if (
		typeof chrome !== "undefined" &&
		chrome.downloads?.onChanged?.addListener
	) {
		// onCreated is not available in Firefox MV3; guard separately.
		if (chrome.downloads?.onCreated?.addListener) chrome.downloads.onCreated.addListener((item) => {
			const reservation = tracker.blobReservations.get(item.url);
			if (!reservation) return;
			clearTimeout(reservation.timer);
			tracker.blobReservations.delete(item.url);
			tracker
				.start(reservation.task, item.id, reservation.tabId)
				.catch(() => {});
		});
		chrome.downloads.onChanged.addListener((delta) => {
			if (!delta.state) return;
			tracker
				.load()
				.then(() => {
					const job = Object.values(tracker.jobs).find(
						(candidate) => candidate.downloadId === delta.id,
					);
					if (job) return tracker.refresh(job, delta.state.current);
				})
				.catch(() => {});
		});
		tracker.resume().catch(() => {});
	}
	globalThis.chrome?.tabs?.onRemoved?.addListener?.((tabId) => {
		tracker.interruptTab(tabId).catch(() => {});
	});

	// Firefox uses the filename passed to downloads.download directly.
	const filenameEvent = globalThis.chrome?.downloads?.onDeterminingFilename;
	if (filenameEvent?.addListener) {
		filenameEvent.addListener((item, suggest) => {
			if (item.filename && /\.txt$/i.test(item.filename)) {
				tracker
					.load()
					.then(() => {
						const job = Object.values(tracker.jobs).find(
							(candidate) => candidate.downloadId === item.id,
						);
						if (
							job &&
							(job.kind === "video" || job.kind === "audio")
						) {
							chrome.downloads.cancel(item.id, () => {
								chrome.downloads.erase(
									{ id: item.id },
									() => {},
								);
							});
						}
					})
					.catch(() => {});
			}
			const target = tracker.getPendingFilename(item);
			if (typeof suggest === "function") {
				if (target) {
					suggest({ filename: target, conflictAction: "uniquify" });
				} else if (
					item.filename &&
					!/^videoplayback(?:\s*\(\d+\))?\.mp4$/i.test(item.filename)
				) {
					suggest({
						filename: item.filename,
						conflictAction: "uniquify",
					});
				} else {
					suggest();
				}
			}
		});
	}
})();
