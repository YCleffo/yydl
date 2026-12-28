(() => {
	const core = globalThis.appYaCore;
	const { createBlobUrl, releaseBlob } = core.downloadOutput;
	const active = new Map();
	const target = "appya.site.offscreen";
	let heartbeat = null;

	function updateHeartbeat() {
		if (active.size && !heartbeat) {
			heartbeat = setInterval(() => {
				chrome.runtime.sendMessage({ action: target + ".heartbeat" }).catch(() => {});
			}, 20000);
		} else if (!active.size && heartbeat) {
			clearInterval(heartbeat);
			heartbeat = null;
		}
	}

	function cancel(taskId, runId) {
		const run = active.get(taskId);
		if (run && run.runId === runId) {
			active.delete(taskId);
			run.controller.abort();
			releaseBlob(taskId, runId);
			updateHeartbeat();
			return true;
		}
		return releaseBlob(taskId, runId);
	}

	async function execute(job, source, taskId, run) {
		const { runId, controller } = run;
		const saveOutput = async (bytes, options) => {
			controller.signal.throwIfAborted();
			const blobUrl = createBlobUrl(bytes, { ...options, runId });
			const reply = await chrome.runtime.sendMessage({
				action: target + ".save",
				data: { task: options.task, filename: options.filename, blobUrl, runId },
			});
			if (!reply?.success)
				throw Object.assign(new Error(reply?.error || "Browser did not start the download"),
					{ code: "BROWSER_HANDOFF_FAILED" });
			return { success: true, pending: true, tracked: true };
		};
		let result;
		try {
			const output = await core.executeTabDownload(job, {
				signal: controller.signal, runId, saveOutput,
				fetchCredentials: source.fetchCredentials || "omit",
				postprocessMux: source.postprocessMux,
			});
			result = { success: true, pending: Boolean(output?.pending) };
		} catch (error) {
			result = { success: false, error: error?.message || "Download failed", code: error?.code || null };
		}
		if (!result.pending) releaseBlob(taskId, runId);
		if (active.get(taskId) !== run) return;
		active.delete(taskId);
		updateHeartbeat();
		await chrome.runtime.sendMessage({
			action: target + ".result", data: { taskId, runId, ...result },
		}).catch(() => {});
	}

	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		if (message?.target !== target || sender?.tab) return false;
		if (message.action === "cancel") {
			sendResponse({ success: cancel(message.taskId, message.runId) });
			return false;
		}
		if (message.action !== "run") return false;
		const job = core.validateDownloadTask(message.job);
		const source = job && core.sources.get(job.source);
		const runId = message.runId;
		if (!source?.offscreenProcessing || job.deferred || typeof runId !== "string" || !runId ||
			(!job.processors?.length && !job.requiresMerge)) {
			sendResponse({ success: false, error: "Invalid site download task" });
			return false;
		}
		const taskId = core.createMediaTaskId(job);
		if (active.has(taskId)) {
			sendResponse({ success: false, error: "Download is already running" });
			return false;
		}
		const run = { runId, controller: new AbortController() };
		active.set(taskId, run);
		updateHeartbeat();
		sendResponse({ success: true, accepted: true });
		execute(job, source, taskId, run);
		return false;
	});
})();
