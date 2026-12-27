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
	]);

	const downloadManager = (globalThis.downloadManager = {
		queue: [],
		activeTrackIds: new Set(),
		activeItems: new Map(),
		batches: new Map(),
		batchByTask: new Map(),
		activeCount: 0,
		activeProcessedCount: 0,
		processedConcurrency: 1,
		isProcessing: false,
		concurrency: 4,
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
		enqueue(task, tabId) {
			const core = globalThis.appYaCore;
			const valid = core.validateDownloadTask(task);
			if (!valid) return 0;
			const taskId = core.createMediaTaskId(valid);
			if (this.activeTrackIds.has(taskId)) return 0;
			if (this.queue.length === 0 && this.activeCount === 0)
				this.cachedSettings = null;
			this.activeTrackIds.add(taskId);
			const tracker = globalThis.mediaJobTracker;
			const generation = tracker?.reserveGeneration?.();
			const jobReady =
				tracker?.queue(valid, tabId, generation) ||
				Promise.resolve();
			this.queue.push({
				trackId: taskId,
				request: valid,
				generation,
				tabId,
				enqueuedAt: Date.now(),
				jobReady,
				status: "pending",
			});
			this.updateBadge();
			this.processQueue();
			return 1;
		},
		getJobGeneration(taskId) {
			return (this.activeItems.get(taskId) || this.queue.find((item) => item.trackId === taskId))?.generation;
		},

		enqueueMany(tasks, tabId) {
			if (!Array.isArray(tasks)) return { accepted: 0, rejected: 0 };
			const batchId =
				globalThis.crypto?.randomUUID?.() ||
				`batch:${Date.now()}:${Math.random()}`;
			const batch = {
				batchId,
				total: tasks.length,
				accepted: 0,
				rejected: 0,
				completed: 0,
				failed: 0,
				cancelled: 0,
				taskIds: new Set(),
			};
			this.batches.set(batchId, batch);
			let accepted = 0;
			for (const task of tasks) {
				const taskId = globalThis.appYaCore.createMediaTaskId(task);
				const added = this.enqueue(task, tabId);
				accepted += added;
				batch.accepted += added;
				if (added) {
					batch.taskIds.add(taskId);
					this.batchByTask.set(taskId, batchId);
				}
			}
			batch.rejected = tasks.length - accepted;
			return { batchId, accepted, rejected: batch.rejected };
		},

		getBatch(batchId) {
			const batch = this.batches.get(batchId);
			if (!batch) return null;
			const { taskIds, ...summary } = batch;
			return {
				...summary,
				pending: Math.max(
					0,
					batch.accepted -
						batch.completed -
						batch.failed -
						batch.cancelled,
				),
			};
		},
		async getQueueSnapshot() {
			await globalThis.mediaJobTracker?.load?.();
			const trackerJobs = globalThis.mediaJobTracker?.jobs || {};
			return [...this.activeItems.values(), ...this.queue].map((item, index) => {
				let job = trackerJobs[item.trackId];
				if (job?.replacedByTaskId)
					job = trackerJobs[job.replacedByTaskId] || job;
				return {
					taskId: item.trackId,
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

		recordBatchTerminal(taskId, state) {
			const batchId = this.batchByTask.get(taskId);
			if (!batchId) return;
			this.batchByTask.delete(taskId);
			const batch = this.batches.get(batchId);
			if (!batch) return;
			if (state === "completed") batch.completed++;
			else if (state === "cancelled") batch.cancelled++;
			else batch.failed++;
			if (this.getBatch(batchId).pending === 0)
				setTimeout(
					() => this.batches.delete(batchId),
					60000,
				)?.unref?.();
		},

		async cancelBatch(batchId) {
			const batch = this.batches.get(batchId);
			if (!batch) return null;
			await Promise.all(
				[...batch.taskIds]
					.filter((taskId) => this.batchByTask.has(taskId))
					.map((taskId) => this.cancel(taskId)),
			);
			return this.getBatch(batchId);
		},

		async cancel(taskId, generation) {
			const matchesGeneration = (item) => generation == null || item?.generation === generation;
			const queued = this.queue.findIndex(
				(item) => item.trackId === taskId,
			);
			if (queued >= 0) {
				if (!matchesGeneration(this.queue[queued])) return false;
				const [item] = this.queue.splice(queued, 1);
				this.activeTrackIds.delete(taskId);
				this.updateBadge();
				await item.jobReady;
				return Boolean(
					await globalThis.mediaJobTracker?.cancel(taskId, item.generation ?? generation),
				);
			}
			const active = this.activeItems.get(taskId);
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
			if (typeof chrome !== "undefined" && chrome.action?.setBadgeText) {
				chrome.action.setBadgeText({
					text: total > 0 ? total.toString() : "",
				});
				if (
					total > 0 &&
					typeof badgeManager !== "undefined" &&
					badgeManager.getRandomColor
				) {
					chrome.action.setBadgeBackgroundColor({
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
				if (
					!settings &&
					typeof chrome !== "undefined" &&
					chrome.storage?.local
				) {
					try {
						const res =
							await chrome.storage.local.get("app_setting");
						settings = res?.app_setting || null;
						this.cachedSettings = settings;
					} catch (_) {}
				}
				let concurrency = parseInt(settings?.downlodadCount, 10);
				if (isNaN(concurrency) || concurrency < 1) concurrency = 4;
				if (concurrency > 8) concurrency = 8;
				this.concurrency = concurrency;

				while (
					this.activeCount < this.concurrency &&
					this.queue.length > 0
				) {
					const index = this.queue.findIndex((candidate) => {
						const processed = Boolean(
							candidate.request.deferred ||
							candidate.request.requiresMerge ||
							candidate.request.processors?.length,
						);
						return (
							!processed ||
							this.activeProcessedCount <
								this.processedConcurrency
						);
					});
					if (index < 0) break;
					const [item] = this.queue.splice(index, 1);
					if (!item) break;
					item.processedSlot = Boolean(
						item.request.deferred ||
						item.request.requiresMerge ||
						item.request.processors?.length,
					);
					this.activeCount++;
					if (item.processedSlot) this.activeProcessedCount++;
					this.activeItems.set(item.trackId, item);
					this.runItem(item, settings || {});
				}
			} finally {
				this.isProcessing = false;
			}
			this.updateBadge();
		},

		async runItem(item, settings) {
			item.status = "resolving";
			let task = item.request;
			try {
				await item.jobReady;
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
							item.trackId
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
					if (!refreshed || globalThis.appYaCore.createMediaTaskId(refreshed) !== item.trackId)
						throw new Error("Queued media refresh changed the selected format");
					task = refreshed;
				}
				if (item.cancelled) return;
				item.status = "downloading";
				await this.downloadMediaTask(task, item.tabId);
				item.status = "success";
			} catch (err) {
				await globalThis.mediaJobTracker?.fail(item.request, err);
				console.error(
					"[appYa/download] Task failed",
					err?.code || err?.name || "error",
					String(err?.message || "").slice(0, 240),
				);
				item.status = item.cancelled ? "cancelled" : "failed";
			} finally {
				this.activeCount--;
				if (item.processedSlot) this.activeProcessedCount--;
				this.activeItems.delete(item.trackId);
				this.activeTrackIds.delete(item.trackId);
				this.updateBadge();
				this.processQueue();
			}
		},

		downloadMediaTask(task, tabId) {
			const valid = globalThis.appYaCore.validateDownloadTask(task);
			if (!valid)
				return Promise.reject(new Error("Invalid media download task"));
			const tracker = globalThis.mediaJobTracker;
			tracker?.registerPendingFilename?.(
				valid.url,
				valid.filename,
				globalThis.appYaCore.createMediaTaskId(valid),
			);
			const fail = (reason) => {
				const error =
					reason instanceof Error ? reason : new Error(reason);
				return Promise.resolve()
					.then(() => tracker?.fail?.(valid, error))
					.then(
						() => Promise.reject(error),
						() => Promise.reject(error),
					);
			};
			const needsTab = valid.processors.length > 0 || valid.requiresMerge;
			if (!needsTab) return this._startChromeDownload(valid, tabId);
			if (valid.requiresMerge && !valid.audioUrl)
				return fail(
					"Не найдена совместимая аудиодорожка для объединения",
				);
			if (!tabId && !globalThis.appYaCore.sources?.get?.(valid.source)?.dispatchProcessed)
				return fail("Вкладка недоступна для обработки файла");
			tracker?.updateProgress?.(valid, {
				state: "downloading",
				percent: 0,
				phase: "downloading",
			});
			return new Promise((resolve, reject) => {
				this.dispatchProcessed(valid, tabId)
					.then((response) => {
						const error =
							(!response?.success
								? response?.error ||
									"Не удалось обработать файл"
								: null);
						if (error && response?.code === "MEDIA_FETCH_FAILED" &&
							valid.requiresMerge &&
							valid.fallbackUrl && valid.fallbackFilename &&
							!this.batchByTask.has(globalThis.appYaCore.createMediaTaskId(valid))) {
							const { requiresMerge, audioUrl, audioFormatId, audioMime,
								audioContainer, audioContentLength, fallbackUrl,
								fallbackFilename, fallbackFormatId, fallbackContentLength, ...base } = valid;
							const processInTab = !fallbackContentLength ||
								fallbackContentLength <= 256 * 1024 * 1024;
							const fallbackTask = globalThis.appYaCore.validateDownloadTask({
								...base,
								formatId: fallbackFormatId || "fallback",
								url: fallbackUrl,
								filename: fallbackFilename,
								contentLength: fallbackContentLength,
								mime: /\.webm$/i.test(fallbackFilename) ? "video/webm" : "video/mp4",
								container: /\.webm$/i.test(fallbackFilename) ? "webm" : "mp4",
								processors: processInTab ? [{ type: "metadata" }] : [],
							});
							if (fallbackTask) {
								(async () => {
									await tracker?.queue?.(fallbackTask, tabId);
									await tracker?.fail?.(valid, Object.assign(
										new Error(error), { code: "MEDIA_FETCH_FAILED" }), {
										replacedByTaskId: globalThis.appYaCore.createMediaTaskId(fallbackTask),
									});
									try {
										return await this.downloadMediaTask(fallbackTask, tabId);
									} catch (fallbackError) {
										await tracker?.fail?.(fallbackTask, fallbackError);
										throw fallbackError;
									}
								})().then(resolve, reject);
								return;
							}
						}
						if (error) {
							const failure = new Error(error);
							if (!tabErrorCodes.has(response?.code)) {
								failure.code = "TAB_DOWNLOAD_FAILED";
							} else {
								failure.code = response.code;
							}
							const next = fail(failure);
							next.then(resolve, reject);
							return;
						}
						if (response?.pending) {
							tracker
								?.waitForCompletion?.(valid)
								.then(resolve, reject);
						} else {
							fail("File save was not confirmed").then(
								resolve,
								reject,
							);
						}
					}, (error) => {
						fail(error).then(resolve, reject);
					});
			});
		},
		_startChromeDownload(valid, tabId) {
			if (typeof chrome === "undefined" || !chrome.downloads?.download) {
				return Promise.reject(new Error("Downloads API unavailable"));
			}
			return new Promise((resolve, reject) => {
				chrome.downloads.download(
					{
						url: valid.url,
						filename: valid.filename,
						saveAs: false,
						conflictAction: "uniquify",
					},
					(downloadId) => {
						if (chrome.runtime?.lastError)
							return reject(
								new Error(chrome.runtime.lastError.message),
							);
						if (!Number.isInteger(downloadId))
							return reject(
								new Error("Chrome did not create a download"),
							);
						resolve(
							globalThis.mediaJobTracker?.start(
								valid,
								downloadId,
								tabId,
							) || downloadId,
						);
					},
				);
			});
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
