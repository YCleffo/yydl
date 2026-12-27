(() => {
	const hasOffscreen = Boolean(globalThis.chrome?.offscreen?.createDocument);
	const core = globalThis.appYaCore;
	const offscreenPath = "html/media-offscreen.html";
	const offscreenUrl = () => chrome.runtime.getURL(offscreenPath);
	let creating = null;
	let nextRun = 0;
	const waiting = new Map();
	const fallbackTabs = new Map();
	const timeoutError = () => Object.assign(new Error("Media processing stopped responding"),
		{ code: "SITE_DOWNLOAD_TIMEOUT" });
	async function bounded(operation, ms, error = timeoutError) {
		let timer;
		try {
			return await Promise.race([Promise.resolve().then(operation), new Promise((_, reject) => {
				timer = setTimeout(() => reject(error()), ms);
			})]);
		} finally { clearTimeout(timer); }
	}
	function cancelOffscreen(taskId, runId) {
		return chrome.runtime.sendMessage({ target: "appya.site.offscreen", action: "cancel", taskId, runId }).catch(() => {});
	}
	function cancelTab(taskId, tabId) {
		try {
			chrome.tabs.sendMessage(tabId, { action: "appya.media.cancel-tab", taskId },
				() => void chrome.runtime.lastError)?.catch?.(() => {});
		} catch (_) {}
	}
	const ensureOffscreen = () => {
		if (creating || globalThis.appYaOffscreenCreating)
			return creating || globalThis.appYaOffscreenCreating;
		creating = bounded(async () => {
			const contexts = await chrome.runtime.getContexts?.({
				contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl()],
			});
			if (contexts?.length || (!contexts && await chrome.offscreen.hasDocument?.())) return;
			await chrome.offscreen.createDocument({
				url: offscreenPath, reasons: ["BLOBS"],
				justification: "Process queued media after its source tab closes",
			});
		}, 10000, () => new Error("Offscreen startup did not respond")).finally(() => {
			creating = null;
			globalThis.appYaOffscreenCreating = null;
		});
		globalThis.appYaOffscreenCreating = creating;
		return creating;
	};
	const sendViaTab = (task, tabId) => new Promise((resolve, reject) => {
		if (!tabId) return reject(new Error("Source tab is unavailable for processing"));
		chrome.tabs.sendMessage(tabId,
			{ action: "appya.download-via-tab", job: task },
			(response) => {
				const error = chrome.runtime.lastError?.message;
				if (error) reject(new Error(error));
				else resolve(response);
			});
	});
	for (const source of core.sources.list?.() || core.sources.values?.() || []) {
		if (!source.offscreenProcessing) continue;
		source.survivesTabClose = hasOffscreen;
		source.dispatchProcessed = async (task, originalTabId) => {
			const taskId = core.createMediaTaskId(task);
			const timeout = source.processedTimeoutMs || 300000;
			const runId = `${Date.now()}:${++nextRun}`;
			let offscreenFailure = { success: false, error: "Source tab is unavailable for processing" };
			if (hasOffscreen) try {
				await ensureOffscreen();
				let receive;
				const result = new Promise((resolve) => { receive = resolve; });
				waiting.set(taskId, { receive, runId });
				const accepted = await bounded(() => chrome.runtime.sendMessage({
					target: "appya.site.offscreen", action: "run", job: task, runId,
				}), 8000);
				if (!accepted?.accepted) {
					return accepted || { success: false, error: "Offscreen worker did not accept the download" };
				}
				const response = await bounded(() => result, timeout);
				if (response?.success || response?.code !== "MEDIA_FETCH_FAILED") return response;
				offscreenFailure = response;
			} catch (error) {
				if (error?.code === "SITE_DOWNLOAD_TIMEOUT") {
					cancelOffscreen(taskId, runId);
					return { success: false, code: error.code, error: error.message };
				}
				offscreenFailure = { success: false, error: error?.message || "Offscreen processing unavailable" };
			} finally {
				if (waiting.get(taskId)?.runId === runId) waiting.delete(taskId);
			}
			let tabId = originalTabId;
			if (source.getProcessingTabId) {
				try { tabId = await bounded(() => source.getProcessingTabId(originalTabId, task), 10000); }
				catch (_) { return offscreenFailure; }
			} else if (tabId && chrome.tabs?.get) {
				try {
					const tab = await bounded(() => chrome.tabs.get(tabId), 10000);
					if (!source.validateTaskSender(task, { tab })) return offscreenFailure;
				} catch (_) { return offscreenFailure; }
			}
			if (!tabId) return offscreenFailure;
			fallbackTabs.set(taskId, tabId);
			try { return await bounded(() => sendViaTab(task, tabId), timeout); }
			catch (error) {
				if (error?.code === "SITE_DOWNLOAD_TIMEOUT") cancelTab(taskId, tabId);
				return { success: false, code: error?.code, error: error.message };
			} finally { fallbackTabs.delete(taskId); }
		};
		source.cancelProcessed = (taskId) => {
			const active = waiting.get(taskId);
			if (active) cancelOffscreen(taskId, active.runId);
			if (fallbackTabs.has(taskId)) cancelTab(taskId, fallbackTabs.get(taskId));
		};
		source.onJobTerminal = (job) => {
			const active = waiting.get(job.taskId);
			if (active) {
				active.receive(job.state === "completed"
					? { success: true, pending: true }
					: { success: false, error: job.error || "Download interrupted" });
			}
			chrome.runtime.sendMessage({ action: "appya.media-job-update", job }).catch(() => {});
			source.closeIdleResolverTab?.();
		};
	}
	if (!hasOffscreen || !globalThis.messageRouter?.register) return;
	const validSender = (sender) => sender?.url === offscreenUrl();
	globalThis.messageRouter.register("appya.site.offscreen.heartbeat", (_message, sender, sendResponse) => {
		sendResponse({ success: validSender(sender) });
		return true;
	});
	globalThis.messageRouter.register("appya.site.offscreen.result", (message, sender, sendResponse) => {
		const current = validSender(sender) && waiting.get(message.data?.taskId);
		const accepted = current && current.runId === message.data.runId;
		if (accepted) {
			current.receive(message.data);
		}
		sendResponse({ success: Boolean(accepted) });
		return true;
	});
	globalThis.messageRouter.register("appya.site.offscreen.save", (message, sender, sendResponse) => {
		const task = core.validateDownloadTask(message.data?.task);
		const blobUrl = String(message.data?.blobUrl || "");
		const taskId = task && core.createMediaTaskId(task);
		const job = globalThis.mediaJobTracker?.jobs?.[taskId];
		if (!validSender(sender) || !core.sources.get(task?.source)?.offscreenProcessing ||
			!waiting.has(taskId) || waiting.get(taskId).runId !== message.data.runId ||
			!blobUrl.startsWith(`blob:${chrome.runtime.getURL("")}`) ||
			!core.jobState.isActive(job)) {
			sendResponse({ success: false, error: "Invalid offscreen download" });
			return true;
		}
		// Deferred jobs can still have a placeholder when Chrome chooses the name.
		// Register the resolved filename before starting the browser download.
		globalThis.mediaJobTracker.registerPendingFilename(blobUrl, task.filename, taskId);
		chrome.downloads.download({
			url: blobUrl, filename: task.filename, saveAs: false, conflictAction: "uniquify",
		}, (downloadId) => {
			const error = chrome.runtime.lastError?.message;
			if (error || !Number.isInteger(downloadId)) {
				sendResponse({ success: false, error: error || "Browser did not create a download" });
				return;
			}
			globalThis.mediaJobTracker.start(task, downloadId, job.tabId)
				.catch((failure) => globalThis.mediaJobTracker.fail(task, failure));
			sendResponse({ success: true, downloadId });
		});
		return true;
	});
})();
