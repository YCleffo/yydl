(() => {
	const core = globalThis.appYaCore;
	const offscreen = globalThis.chrome?.offscreen;
	const hasOffscreen = typeof offscreen?.createDocument === "function";
	const path = "html/media-offscreen.html";
	const offscreenUrl = () => chrome.runtime.getURL(path);
	const target = "appya.site.offscreen";
	const runs = new Map();
	const phaseRank = { downloading: 0, video: 0, audio: 1, muxing: 2, tagging: 2, processing: 2, handoff: 3, saving: 3 };
	let creating = null;
	let nextRun = 0;

	function ensureOffscreen() {
		if (!creating) {
			creating = core.withResponseTimeout(async () => {
				const contexts = await chrome.runtime.getContexts?.({
					contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl()],
				});
				if (contexts?.length || (!contexts && await offscreen.hasDocument?.())) return;
				await offscreen.createDocument({
					url: path, reasons: ["BLOBS"],
					justification: "Process queued media after its source tab closes",
				});
			}, 10000).finally(() => { creating = null; });
		}
		return creating;
	}

	function matchesRun(taskId, runId, sender) {
		const run = runs.get(taskId);
		if (!run || run.closed || run.runId !== runId) return null;
		if (run.route === "offscreen" ? sender?.url !== offscreenUrl() || sender?.tab : sender?.tab?.id !== run.tabId)
			return null;
		return run;
	}

	function settle(run, result) {
		if (run.closed) return false;
		run.closed = true;
		clearTimeout(run.timer);
		if (run.keepAlive) clearInterval(run.keepAlive);
		run.resolve(result);
		return true;
	}

	function stop(run, error) {
		if (!settle(run, { success: false, code: error.code, error: error.message })) return;
		run.stopping = true;
		const { taskId, runId, tabId } = run;
		try {
			if (run.route === "offscreen")
				chrome.runtime.sendMessage({ target, action: "cancel", taskId, runId })?.catch?.(() => {});
			else chrome.tabs.sendMessage(tabId, { action: "appya.media.cancel-tab", taskId, runId },
				() => void chrome.runtime?.lastError)?.catch?.(() => {});
		} catch (_) {}
	}

	function armWatchdog(run) {
		clearTimeout(run.timer);
		run.timer = setTimeout(() => {
			const job = globalThis.mediaJobTracker?.jobs?.[run.taskId];
			if (Number.isInteger(job?.downloadId)) settle(run, { success: true, pending: true });
			else stop(run, { code: "SITE_DOWNLOAD_TIMEOUT", message: "Media processing stopped responding" });
		}, run.source.processedTimeoutMs || 300000);
	}

	function acceptProcessingMessage(task, data, sender) {
		const run = matchesRun(core.createMediaTaskId(task), data.runId, sender);
		if (!run) return false;
		if (run.source.extendTimeoutOnProgress) {
			// A heartbeat or a repeated byte count cannot keep a stalled transfer alive.
			const bytes = Number(data.bytesReceived) || 0;
			const stage = phaseRank[data.phase] ?? -1;
			const percent = Number.isFinite(data.percent) ? data.percent : -1;
			if (bytes > run.bytes || stage > run.stage || (stage >= 2 && stage === run.stage && percent > run.percent))
				armWatchdog(run);
			run.bytes = Math.max(run.bytes, bytes);
			if (stage > run.stage) run.percent = percent;
			else if (stage === run.stage) run.percent = Math.max(run.percent, percent);
			run.stage = Math.max(run.stage, stage);
		}
		return true;
	}

	async function submitOffscreen(run, task, result) {
		try {
			const reply = await core.withResponseTimeout(() => Promise.race([
				result,
				chrome.runtime.sendMessage({ target, action: "run", job: task, runId: run.runId }),
			]), 8000);
			if (!reply?.accepted)
				settle(run, reply || { success: false, error: "Offscreen worker did not accept the download" });
		} catch (error) {
			if (error?.code === "SITE_DOWNLOAD_TIMEOUT") stop(run, error);
			else settle(run, { success: false, unavailable: true, error: error?.message });
		}
	}

	function submitTab(run, task) {
		const respond = (response) => settle(run, response || {
			success: false, error: chrome.runtime?.lastError?.message || "Source tab did not answer",
		});
		const reject = (error) => settle(run, { success: false, error: error?.message });
		try {
			const sent = chrome.tabs.sendMessage(run.tabId,
				{ action: "appya.download-via-tab", job: task, runId: run.runId }, respond);
			sent?.then?.(respond, reject);
		} catch (error) {
			reject(error);
		}
	}

	async function processRun(source, task, tabId, route) {
		const taskId = core.createMediaTaskId(task);
		const runId = globalThis.crypto?.randomUUID?.() || `${Date.now()}:${++nextRun}`;
		const run = { taskId, tabId, route, runId, source, closed: false, stage: 0, bytes: 0, percent: -1 };
		const result = new Promise((resolve) => { run.resolve = resolve; });
		runs.set(taskId, run);
		const job = globalThis.mediaJobTracker?.jobs?.[taskId];
		if (job) job.processingRunId = runId;
		armWatchdog(run);
		if (hasOffscreen && chrome.runtime.getPlatformInfo)
			run.keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
		try {
			if (route === "offscreen") await submitOffscreen(run, task, result);
			else submitTab(run, task);
			const response = await result;
			if (route === "tab" && run.stopping && source.clearTabNetworkRule)
				await core.withResponseTimeout(() => source.clearTabNetworkRule(task, tabId, runId), 3000).catch(() => {});
			return response;
		} finally {
			if (runs.get(taskId) === run) runs.delete(taskId);
		}
	}

	async function dispatchProcessed(source, task, tabId) {
		const taskId = core.createMediaTaskId(task);
		const mayRun = () => {
			const job = globalThis.mediaJobTracker?.jobs?.[taskId];
			return !job || core.jobState.isActive(job);
		};
		let failure = { success: false, error: "Source tab is unavailable for processing" };
		if (hasOffscreen) {
			try {
				await ensureOffscreen();
				if (!mayRun()) return failure;
				failure = await processRun(source, task, tabId, "offscreen");
				if (!failure?.unavailable && failure?.code !== "MEDIA_FETCH_FAILED") return failure;
			} catch (error) {
				if (error.code === "SITE_DOWNLOAD_TIMEOUT") return { success: false, code: error.code, error: error.message };
			}
		}
		if (!mayRun()) return failure;
		try {
			if (source.getProcessingTabId) {
				tabId = await core.withResponseTimeout(() => source.getProcessingTabId(tabId, task), 10000);
			} else if (tabId && chrome.tabs?.get) {
				const tab = await core.withResponseTimeout(() => chrome.tabs.get(tabId), 8000);
				if (!source.validateTaskSender?.(task, { tab })) return failure;
			}
		} catch (_) { return failure; }
		if (!tabId || !mayRun()) return failure;
		return processRun(source, task, tabId, "tab");
	}

	for (const source of core.sources.list?.() || core.sources.values?.() || []) {
		if (!source.offscreenProcessing) continue;
		source.survivesTabClose = hasOffscreen;
		source.cancelHandlesTab = true;
		source.matchesProcessingRun = matchesRun;
		source.acceptProcessingMessage = acceptProcessingMessage;
		source.dispatchProcessed = (task, tabId) => dispatchProcessed(source, task, tabId);
		source.cancelProcessed = (taskId) => {
			const run = runs.get(taskId);
			if (run) stop(run, { code: "CANCELLED", message: "Download cancelled" });
		};
		source.onJobTerminal = (job) => {
			const run = runs.get(job.taskId);
			if (run && job.processingRunId === run.runId) {
				if (job.state === "completed") settle(run, { success: true, pending: true });
				else stop(run, { message: job.error || "Download interrupted" });
			}
			if (hasOffscreen) chrome.runtime.sendMessage({ action: "appya.media-job-update", job }).catch(() => {});
			source.closeIdleResolverTab?.();
		};
	}

	const router = globalThis.messageRouter;
	if (!hasOffscreen || !router?.register) return;
	router.register(target + ".heartbeat", (_message, sender, sendResponse) => {
		sendResponse({ success: sender?.url === offscreenUrl() && !sender?.tab });
		return true;
	});
	router.register(target + ".result", (message, sender, sendResponse) => {
		const run = matchesRun(message.data?.taskId, message.data?.runId, sender);
		sendResponse({ success: Boolean(run?.route === "offscreen" && settle(run, message.data)) });
		return true;
	});
	router.register(target + ".save", (message, sender, sendResponse) => {
		const task = core.validateDownloadTask(message.data?.task);
		const blobUrl = String(message.data?.blobUrl || "");
		const taskId = task && core.createMediaTaskId(task);
		const tracker = globalThis.mediaJobTracker;
		const job = tracker?.jobs?.[taskId];
		const run = matchesRun(taskId, message.data?.runId, sender);
		if (run?.route !== "offscreen" || run.saving || run.source !== core.sources.get(task?.source) ||
			!blobUrl.startsWith(`blob:${chrome.runtime.getURL("")}`) || !core.jobState.isActive(job)) {
			sendResponse({ success: false, error: "Invalid offscreen download" });
			return true;
		}
		run.saving = true;
		globalThis.downloadManager.startBrowserDownload(task, job.tabId, {
			url: blobUrl, isCurrent: () => !run.closed,
		}).then(({ downloadId, completion }) => {
			completion.catch((failure) => tracker.fail(task, failure, { generation: job.generation }));
			// Browser ownership is sufficient even if the document's final message is lost.
			settle(run, { success: true, pending: true });
			sendResponse({ success: true, downloadId });
		}, (error) => sendResponse({ success: false, error: error.message }));
		return true;
	});
})();
