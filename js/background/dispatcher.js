(() => {
	const handlers = new Map();

	function validTaskSender(task, sender) {
		const source = task && globalThis.appYaCore.sources.get(task.source);
		if (!source) return false;
		try {
			return !source.validateTaskSender || source.validateTaskSender(task, sender);
		} catch {
			return false;
		}
	}

	const messageRouter = (globalThis.messageRouter = {
		isSourceTab(source, sender) {
			if (!source || !sender?.tab?.id || !sender.tab.url) return false;
			try {
				return source.matchesLocation(new URL(sender.tab.url));
			} catch {
				return false;
			}
		},
		register(action, handler) {
			if (Array.isArray(action)) {
				for (const a of action) handlers.set(a, handler);
			} else {
				handlers.set(action, handler);
			}
		},
		handle(message, sender, sendResponse) {
			if (!message || !message.action) return false;
			const handler = handlers.get(message.action);
			if (handler) {
				try {
					return handler(message, sender, sendResponse);
				} catch (err) {
					console.error(
						"[appYa/dispatcher] Error handling action:",
						message.action,
						err?.code || err?.name || "error",
					);
					sendResponse({
						success: false,
						error: "Unable to handle media request",
					});
					return true;
				}
			}
			return false;
		},
	});

	messageRouter.register(
		"appya.media.download",
		(message, sender, sendResponse) => {
			const core = globalThis.appYaCore;
			const task = core.validateDownloadTask(
				message.data?.plan || message.data,
			);
			if (!task) {
				sendResponse({
					success: false,
					error: "Некорректная задача скачивания",
				});
				return true;
			}
			if (!validTaskSender(task, sender)) {
				sendResponse({
					success: false,
					error: "Некорректный отправитель задачи",
				});
				return true;
			}
			const accepted = globalThis.downloadManager?.enqueue?.(
				task,
				sender?.tab?.id,
			);
			const taskId = core.createMediaTaskId(task);
			const generation = accepted ? globalThis.downloadManager?.getJobGeneration?.(taskId) : undefined;
			sendResponse(
				accepted
					? {
							success: true,
							accepted: true,
							taskId,
							...(generation == null ? {} : { generation }),
						}
					: {
							success: false,
							error: "Этот файл уже загружается или недоступен",
						},
			);
			return true;
		},
	);

	messageRouter.register(
		"appya.media.download-many",
		(message, sender, sendResponse) => {
			const core = globalThis.appYaCore;
			const input = Array.isArray(message.data?.plans)
				? message.data.plans
				: [];
			if (!input.length || input.length > 5000) {
				sendResponse({
					success: false,
					error: "Некорректная коллекция медиа",
				});
				return true;
			}
			const plans = [];
			const errors = [];
			for (const candidate of input) {
				const task = core.validateDownloadTask(candidate);
				if (!validTaskSender(task, sender)) {
					errors.push({
						itemId: candidate?.itemId || null,
						error: "Некорректная задача скачивания",
					});
					continue;
				}
				plans.push(task);
			}
			const batch = globalThis.downloadManager?.enqueueMany(
				plans,
				sender?.tab?.id,
			) || { accepted: 0, rejected: plans.length };
			sendResponse({
				success: batch.accepted > 0,
				batchId: batch.batchId,
				accepted: batch.accepted,
				failed: errors.length + batch.rejected,
				...(batch.duplicates && { duplicates: batch.duplicates }),
				...(!batch.accepted && batch.duplicates && { error: "Эти треки уже загружаются. Дождитесь окончания и повторите для другой папки." }),
				errors,
			});
			return true;
		},
	);
	messageRouter.register(
		"appya.media.batch.get",
		(message, _sender, sendResponse) => {
			const batch = globalThis.downloadManager?.getBatch(
				message.data?.batchId,
			);
			sendResponse({ success: Boolean(batch), batch });
			return true;
		},
	);
	messageRouter.register("appya.media.queue.get", (_message, _sender, sendResponse) => {
		globalThis.downloadManager.getQueueSnapshot()
			.then((jobs) => sendResponse({ success: true, jobs }))
			.catch(() => sendResponse({ success: false, jobs: [] }));
		return true;
	});
	messageRouter.register(
		"appya.media.batch.cancel",
		(message, _sender, sendResponse) => {
			globalThis.downloadManager
				?.cancelBatch(message.data?.batchId)
				.then((batch) =>
					sendResponse({ success: Boolean(batch), batch }),
				)
				.catch(() => sendResponse({ success: false }));
			return true;
		},
	);

	messageRouter.register(
		"appya.media.progress",
		(message, sender, sendResponse) => {
			const payload = message.data || {};
			const task = payload.task || payload;
			const source = globalThis.appYaCore.sources?.get?.(task?.source);
			if (source?.acceptProcessingMessage && !source.acceptProcessingMessage(task, payload, sender)) {
				sendResponse({ success: false });
				return true;
			}
			if (globalThis.mediaJobTracker && task) {
				globalThis.mediaJobTracker
					.updateProgress(task, payload)
					.then((job) => sendResponse({ success: true, job }))
					.catch((err) =>
						sendResponse({ success: false, error: err.message }),
					);
				return true;
			}
			sendResponse({ success: false });
			return true;
		},
	);

	messageRouter.register(
		"appya.media.blob.reserve",
		(message, sender, sendResponse) => {
			// blob.reserve is only valid from a content-script sender with a tab URL.
			if (!sender?.tab?.url) {
				sendResponse({ success: false });
				return true;
			}
			const core = globalThis.appYaCore;
			const task = core.validateDownloadTask(message.data?.task);
			const blobUrl = String(message.data?.blobUrl || "");
			let sameOrigin = false;
			try {
				const pageOrigin = new URL(sender.tab.url).origin;
				sameOrigin = blobUrl.startsWith(`blob:${pageOrigin}/`);
			} catch (_) {}
			const source = task && core.sources.get(task.source);
			const senderAllowed = source?.validateTaskSender
				? validTaskSender(task, sender) : messageRouter.isSourceTab(source, sender);
			const success = Boolean(
				sameOrigin &&
				senderAllowed &&
					(!source.acceptProcessingMessage || source.acceptProcessingMessage(task, message.data, sender)) &&
				globalThis.mediaJobTracker?.reserveBlob(
					task,
					sender.tab.id,
					blobUrl,
				),
			);
			if (success && message.data?.runId) {
				const id = core.createMediaTaskId(task);
				const job = globalThis.mediaJobTracker.jobs?.[id];
				if (job) job.processingRunId = message.data.runId;
			}
			sendResponse({ success });
			return true;
		},
	);
	messageRouter.register(
		"appya.media.cancel",
		(message, _sender, sendResponse) => {
			const taskId = String(message.data?.taskId || "");
			if (!/^media:[a-z][a-z0-9_-]*:[^\s]{1,400}$/.test(taskId)) {
				sendResponse({ success: false, error: "Invalid task id" });
				return true;
			}
			const generation = message.data?.generation;
			globalThis.downloadManager
				.cancel(taskId, Number.isSafeInteger(generation) ? generation : undefined)
				.then((cancelled) => sendResponse({ success: cancelled }))
				.catch(() =>
					sendResponse({
						success: false,
						error: "Cancellation failed",
					}),
				);
			return true;
		},
	);

	messageRouter.register(
		"appya.media.job.get",
		(message, _sender, sendResponse) => {
			const core = globalThis.appYaCore;
			const source = String(message.data?.source || "");
			const entityId = String(message.data?.entityId || "").trim();
			const itemId = String(message.data?.itemId || "").trim() || null;
			if (
				!core.isSupportedSource(source) ||
				!entityId ||
				entityId.length > 160 ||
				!globalThis.mediaJobTracker
			) {
				sendResponse({ success: false, error: "Invalid media query" });
				return true;
			}
			globalThis.mediaJobTracker
				.getJob(source, entityId, itemId, { taskId: String(message.data?.taskId || ""), kind: String(message.data?.kind || "") })
				.then((job) => sendResponse({ success: true, job }))
				.catch((error) =>
					sendResponse({ success: false, error: error.message }),
				);
			return true;
		},
	);
	messageRouter.register(
		"appya.media.resolve",
		(message, sender, sendResponse) => {
			const source = globalThis.appYaCore.sources.get(message.data?.source);
			if (typeof source?.resolve !== "function") {
				sendResponse({ success: false, error: "Unknown media source" });
				return true;
			}
			if (!messageRouter.isSourceTab(source, sender)) {
				sendResponse({ success: false, error: "Некорректный отправитель запроса" });
				return true;
			}
			return source.resolve(message, sender, sendResponse);
		},
	);
})();
