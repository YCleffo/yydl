(() => {
	const badgeManager = (globalThis.badgeManager = {
		colors: [
			"#FF5733",
			"#33FF57",
			"#3357FF",
			"#FF33A1",
			"#FFBD33",
			"#33FFF4",
			"#B333FF",
			"#33FFA1",
			"#FFA133",
			"#A133FF",
			"#33A1FF",
			"#FFA1A1",
		],
		usedColors: [],
		getRandomColor() {
			if (this.usedColors.length === this.colors.length) {
				this.usedColors = [];
			}
			const availableColors = this.colors.filter(
				(color) => !this.usedColors.includes(color),
			);
			const randomColor =
				availableColors[
					Math.floor(Math.random() * availableColors.length)
				];
			this.usedColors.push(randomColor);
			return randomColor;
		},
	});
	const tabErrorCodes = new Set([
		"COVER_UNAVAILABLE",
		"COVER_FETCH_FAILED",
		"COVER_IMAGE_UNSUPPORTED",
		"AUDIO_FORMAT_UNSUPPORTED",
		"MEDIA_RESPONSE_NOT_AUDIO",
		"MEDIA_RESPONSE_NOT_VIDEO",
		"FLAC_STREAM_INVALID",
		"FLAC_TAG_FAILED",
		"ID3_TAG_FAILED",
		"AUDIO_TAG_FAILED",
		"ID3_WRITER_UNAVAILABLE",
		"BROWSER_HANDOFF_FAILED",
		"BROWSER_TRACKING_UNAVAILABLE",
		"MEDIA_FETCH_FAILED",
		"SITE_DOWNLOAD_TIMEOUT",
		"PROCESSING_SIZE_LIMIT",
		"PROCESSING_SIZE_UNKNOWN",
	]);

	const { TaskQueue, DownloadBatch } = globalThis.appYaCore;
	const tasks = new TaskQueue({ processedConcurrency: 1 });
	const downloadManager = (globalThis.downloadManager = {
		get queue() { return tasks.pending; },
		get activeItems() { return tasks.active; },
		get activeTrackIds() { return new Set(tasks.byId.keys()); },
		get activeCount() { return tasks.active.size; },
		get activeProcessedCount() { return tasks.processedCount; },
		get concurrency() { return tasks.concurrency; },
		batches: new Map(),
		batchByTask: new Map(),
		isProcessing: false,
		cachedSettings: null,
		async dispatchProcessed(task, tabId) {
			const source = globalThis.appYaCore.sources?.get?.(task.source);
			if (source?.dispatchProcessed)
				return source.dispatchProcessed(task, tabId);
			if (!tabId || !chrome.tabs?.sendMessage)
				throw new Error("Video tab is unavailable for processing");
			return new Promise((resolve, reject) => {
				chrome.tabs.sendMessage(tabId,
					{ action: "appya.download-via-tab", job: task },
					(response) => {
						const error = chrome.runtime?.lastError?.message;
						if (error) reject(new Error(error));
						else resolve(response);
					});
			});
		},
		async readSettings() {
			try {
				const res = await chrome.storage.local.get("app_setting");
				return res?.app_setting || null;
			} catch { return null; }
		},
		enqueue(task, tabId, batchSettings) {
			const core = globalThis.appYaCore;
			const valid = core.validateDownloadTask(task);
			if (!valid) return 0;
			const taskId = core.createMediaTaskId(valid);
			if (!taskId || tasks.byId.has(taskId)) return 0;
			if (!tasks.byId.size) this.cachedSettings = null;
			const tracker = globalThis.mediaJobTracker;
			const generation = tracker?.reserveGeneration?.();
			const jobReady = tracker?.queue(valid, tabId, generation) || Promise.resolve();
			tasks.enqueue({
				taskId, request: valid, generation, tabId, batchSettings, enqueuedAt: Date.now(), jobReady,
				processed: Boolean(valid.deferred || valid.requiresMerge || valid.processors?.length),
			});
			this.updateBadge();
			this.processQueue();
			return 1;
		},
		getJobGeneration(taskId) {
			return tasks.byId.get(taskId)?.generation;
		},

		hasPendingSource(source) {
			return tasks.pending.some((item) => item.request.source === source) ||
				Array.from(tasks.active.values()).some((item) => item.request.source === source);
		},

		enqueueMany(plans, tabId) {
			if (!Array.isArray(plans)) return { accepted: 0, rejected: 0 };
			const batchId =
				globalThis.crypto?.randomUUID?.() ||
				`batch:${Date.now()}:${Math.random()}`;
			const batch = new DownloadBatch(plans.length);
			batch.tabId = tabId;
			this.batches.set(batchId, batch);
			// Start a single immutable read before the first track enters the queue.
			const settings = plans.some(task => task?.deferred) ? this.readSettings().then(value => ({ ...value })) : null;
			let duplicates = 0;
			for (const task of plans) {
				if (!this.enqueue(task, tabId, settings)) {
					if (task && tasks.byId.has(globalThis.appYaCore.createMediaTaskId(task))) duplicates++;
					continue;
				}
				const taskId = globalThis.appYaCore.createMediaTaskId(task);
				batch.accept(taskId);
				this.batchByTask.set(taskId, { batchId, generation: this.getJobGeneration(taskId) });
			}
			if (!batch.accepted) this.batches.delete(batchId);
			return { batchId, accepted: batch.accepted, rejected: batch.rejected, ...(duplicates && { duplicates }) };
		},

		getBatch(batchId) {
			const batch = this.batches.get(batchId);
			return batch ? { batchId, ...batch.summary } : null;
		},
		async getQueueSnapshot() {
			await globalThis.mediaJobTracker?.load?.();
			const trackerJobs = globalThis.mediaJobTracker?.jobs || {};
			return [...this.activeItems.values(), ...this.queue].map((item, index) => {
				let job = trackerJobs[item.taskId];
				if (job?.replacedByTaskId)
					job = trackerJobs[job.replacedByTaskId] || job;
				return {
					taskId: item.taskId,
					generation: item.generation,
					revision: job?.revision,
					title: job?.title || item.request.title || item.request.filename,
					source: item.request.source,
					kind: job?.kind || item.request.kind,
					state: job?.state || "queued",
					phase: job?.phase || "queued",
					percent: job?.percent ?? null,
					position: index + 1,
				};
			});
		},

		recordBatchTerminal(taskId, state, generation) {
			const owner = this.batchByTask.get(taskId);
			if (!owner || (generation != null && owner.generation !== generation)) return;
			this.batchByTask.delete(taskId);
			const batch = this.batches.get(owner.batchId);
			if (!batch?.finish(taskId, state)) return;
			if (batch.tabId && globalThis.chrome?.tabs?.sendMessage) {
				const update = { action: "appya.media-batch-update", batch: this.getBatch(owner.batchId) };
				try {
					chrome.tabs.sendMessage(batch.tabId, update, () => void chrome.runtime?.lastError)?.catch?.(() => {});
				} catch (_) {}
			}
			if (!batch.pending)
				setTimeout(() => this.batches.delete(owner.batchId), 60000)?.unref?.();
		},

		async cancelBatch(batchId) {
			const batch = this.batches.get(batchId);
			if (!batch) return null;
			await Promise.all(
				[...batch.taskIds]
					.map((taskId) => this.cancel(taskId, this.batchByTask.get(taskId)?.generation)),
			);
			return this.getBatch(batchId);
		},

		async cancel(taskId, generation) {
			const matchesGeneration = (item) => generation == null || item?.generation === generation;
			const [queued] = tasks.removePending((item) => item.taskId === taskId && matchesGeneration(item));
			if (queued) {
				this.updateBadge();
				try {
					await queued.jobReady;
					return Boolean(await globalThis.mediaJobTracker?.cancel(taskId, queued.generation ?? generation));
				} finally {
					tasks.release(queued);
				}
			}
			const active = tasks.active.get(taskId);
			if (active) {
				if (!matchesGeneration(active)) return false;
				active.cancelled = true;
				await active.jobReady;
				if (this.activeItems.get(taskId) !== active) return false;
				const source = globalThis.appYaCore.sources?.get?.(active.request.source);
				source?.cancelProcessed?.(taskId);
				if (active.tabId && !source?.cancelHandlesTab) {
					try {
						const sent = chrome.tabs?.sendMessage?.(
							active.tabId,
							{ action: "appya.media.cancel-tab", taskId },
							() => void chrome.runtime?.lastError,
						);
						sent?.catch?.(() => {});
					} catch (_) {}
				}
			}
			return Boolean(await globalThis.mediaJobTracker?.cancel(taskId, active?.generation ?? generation));
		},

		updateBadge() {
			globalThis.mediaJobTracker?.notifyPopup?.();
			const total = this.queue.length + this.activeCount;
			const toolbar = globalThis.chrome?.browserAction ?? globalThis.chrome?.action;
			if (toolbar?.setBadgeText) {
				toolbar.setBadgeText({
					text: total > 0 ? total.toString() : "",
				});
				if (
					total > 0 &&
					typeof badgeManager !== "undefined" &&
					badgeManager.getRandomColor
				) {
					toolbar.setBadgeBackgroundColor?.({
						color: badgeManager.getRandomColor(),
					});
				}
			}
		},

		async processQueue() {
			if (this.isProcessing) return;
			this.isProcessing = true;
			try {
				let settings = this.cachedSettings;
				if (!settings) {
					settings = await this.readSettings();
					this.cachedSettings ||= settings;
				}
				tasks.concurrency = globalThis.appYaCore.readDownloadCount(settings);
				let item;
				while ((item = tasks.take())) {
					this.runItem(item, settings || {});
				}
			} finally {
				this.isProcessing = false;
			}
			this.updateBadge();
		},

		async runItem(item, settings) {
			let task = item.request;
			try {
				await item.jobReady;
				if (item.batchSettings) settings = await item.batchSettings;
				if (item.cancelled) return;
				if (task.deferred) {
					await globalThis.mediaJobTracker?.updateProgress(task, {
						state: "resolving",
						phase: "resolving",
					});
					const resolver = globalThis.appYaCore.sources.get(
						task.source,
					)?.resolveRequest;
					if (typeof resolver !== "function")
						throw new Error("Media resolver unavailable");
					task = globalThis.appYaCore.validateDownloadTask(
						await resolver(task, item.tabId, settings),
					);
					if (
						!task ||
						task.deferred ||
						globalThis.appYaCore.createMediaTaskId(task) !==
							item.taskId
					)
						throw new Error(
							"Resolver returned an invalid download plan",
						);
				}
				if (item.cancelled) return;
				const refreshQueuedTask = globalThis.appYaCore.sources?.get?.(task.source)?.refreshQueuedTask;
				if (typeof refreshQueuedTask === "function") {
					const refreshed = globalThis.appYaCore.validateDownloadTask(
						await refreshQueuedTask(task, item.enqueuedAt),
					);
					if (!refreshed || globalThis.appYaCore.createMediaTaskId(refreshed) !== item.taskId)
						throw new Error("Queued media refresh changed the selected format");
					task = refreshed;
				}
				if (item.cancelled) return;
				await this.downloadMediaTask(task, item.tabId);
			} catch (err) {
				if (item.cancelled) return;
				await globalThis.mediaJobTracker?.fail(item.request, err, { generation: item.generation });
				console.error(
					"[appYa/download] Task failed",
					err?.code || err?.name || "error",
					String(err?.message || "").slice(0, 240),
				);
			} finally {
				tasks.release(item);
				this.updateBadge();
				this.processQueue();
			}
		},

		async downloadMediaTask(task, tabId) {
			const core = globalThis.appYaCore;
			const valid = core.validateDownloadTask(task);
			if (!valid) throw new Error("Invalid media download task");
			const tracker = globalThis.mediaJobTracker;
			const taskId = core.createMediaTaskId(valid);
			try {
				if (!valid.processors.length && !valid.requiresMerge) {
					const { completion } = await this.startBrowserDownload(valid, tabId);
					return await completion;
				}
				tracker?.registerPendingFilename?.(valid.url, valid.filename, taskId);
				if (valid.requiresMerge && !valid.audioUrl)
					throw new Error("Не найдена совместимая аудиодорожка для объединения");
				if (!tabId && !core.sources?.get?.(valid.source)?.dispatchProcessed)
					throw new Error("Вкладка недоступна для обработки файла");
				await tracker?.updateProgress?.(valid, { state: "downloading", percent: 0, phase: "downloading" });
				const response = await this.dispatchProcessed(valid, tabId);
				if (response?.success) {
					if (!response.pending) throw new Error("File save was not confirmed");
					return await tracker?.waitForCompletion?.(valid);
				}

				const error = Object.assign(new Error(response?.error || "Не удалось обработать файл"), {
					code: tabErrorCodes.has(response?.code) ? response.code : "TAB_DOWNLOAD_FAILED",
				});
				// A progressive video can arrive without a declared length. Once the
				// size is known, apply the same direct-file policy as the planner.
				if (["PROCESSING_SIZE_LIMIT", "PROCESSING_SIZE_UNKNOWN"].includes(error.code) &&
					valid.kind === "video" && !valid.requiresMerge && valid.processors.length === 1 &&
					valid.processors[0].type === "metadata" && !tasks.active.get(taskId)?.cancelled) {
					const { completion } = await this.startBrowserDownload({ ...valid, processors: [] }, tabId);
					return await completion;
				}
				if (error.code !== "MEDIA_FETCH_FAILED" || !valid.requiresMerge ||
					!valid.fallbackUrl || !valid.fallbackFilename || this.batchByTask.has(taskId)) throw error;

				const { requiresMerge, audioUrl, audioFormatId, audioMime, audioContainer, audioContentLength,
					fallbackUrl, fallbackFilename, fallbackFormatId, fallbackContentLength, ...base } = valid;
				const container = /\.webm$/i.test(fallbackFilename) ? "webm" : "mp4";
				const processInTab = container === "mp4" &&
					(!fallbackContentLength || fallbackContentLength <= (core.formatPlanner?.maxProcessedBytes || 256 * 1024 * 1024));
				const fallbackTask = core.validateDownloadTask({
					...base, formatId: fallbackFormatId || "fallback",
					url: fallbackUrl, filename: fallbackFilename, contentLength: fallbackContentLength,
					mime: "video/" + container, container, processors: processInTab ? [{ type: "metadata" }] : [],
				});
				if (!fallbackTask || tasks.active.get(taskId)?.cancelled) throw error;
				await tracker?.queue?.(fallbackTask, tabId);
				await tracker?.fail?.(valid, error, { replacedByTaskId: core.createMediaTaskId(fallbackTask) });
				return this.downloadMediaTask(fallbackTask, tabId);
			} catch (error) {
				// Queue entries are reported by runItem with the generation reserved at admission.
				if (!tasks.active.has(taskId)) await tracker?.fail?.(valid, error);
				throw error;
			}
		},
		// Native downloads have two distinct milestones: receiving a browser ID and saving the file.
		async startBrowserDownload(task, tabId, { url = task.url, isCurrent } = {}) {
			if (!globalThis.chrome?.downloads?.download) throw new Error("Downloads API unavailable");
			const core = globalThis.appYaCore;
			const tracker = globalThis.mediaJobTracker;
			const taskId = core.createMediaTaskId(task);
			const job = tracker?.jobs?.[taskId];
			tracker?.registerPendingFilename?.(url, task.filename, taskId);
			const downloadId = await new Promise((resolve, reject) => {
				chrome.downloads.download({
					url, filename: task.filename, saveAs: false, conflictAction: "uniquify",
				}, (id) => {
					const error = chrome.runtime?.lastError?.message;
					if (error || !Number.isInteger(id))
						reject(Object.assign(new Error(error || "Browser did not create a download"), { code: "BROWSER_HANDOFF_FAILED" }));
					else resolve(id);
				});
			});
			if ((isCurrent && !isCurrent()) || (job && (tracker.jobs[taskId] !== job || !core.jobState.isActive(job)))) {
				chrome.downloads.cancel?.(downloadId, () => void chrome.runtime?.lastError);
				throw new Error("Download expired before browser handoff");
			}
			const completion = tracker?.start(task, downloadId, tabId) || downloadId;
			return { downloadId, completion };
		},
	});

	if (
		typeof chrome !== "undefined" &&
		chrome.storage?.onChanged?.addListener
	) {
		chrome.storage.onChanged.addListener((changes, area) => {
			if (area === "local" && changes.app_setting) {
				downloadManager.cachedSettings =
					changes.app_setting.newValue || null;
			}
		});
	}
})();
