(() => {
	const core = globalThis.appYaCore;
	const active = new Map();
	const ownedBlobs = new Map();
	let heartbeat = null;
	const updateHeartbeat = () => {
		if (active.size && !heartbeat) {
			heartbeat = setInterval(() => {
				chrome.runtime.sendMessage({ action: "appya.site.offscreen.heartbeat" }).catch(() => {});
			}, 20000);
		} else if (!active.size && heartbeat) {
			clearInterval(heartbeat);
			heartbeat = null;
		}
	};
	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		if (message?.target !== "appya.site.offscreen" || sender?.tab) return false;
		if (message.action === "cancel") {
			const entry = active.get(message.taskId);
			const matches = entry && entry.runId === message.runId;
			if (matches) entry.controller.abort();
			sendResponse({ success: Boolean(matches) });
			return false;
		}
		if (message.action !== "run") return false;
		const job = core.validateDownloadTask(message.job);
		if (!job || !core.sources.get(job.source)?.offscreenProcessing || job.deferred ||
			(!job.processors?.length && !job.requiresMerge)) {
			sendResponse({ success: false, error: "Invalid site download task" });
			return false;
		}
		const taskId = core.createMediaTaskId(job);
		if (active.has(taskId)) {
			sendResponse({ success: false, error: "Download is already running" });
			return false;
		}
		const controller = new AbortController();
		const runId = message.runId;
		active.set(taskId, { runId, controller });
		updateHeartbeat();
		sendResponse({ success: true, accepted: true });
		const saveOutput = async (bytes, { task, filename, mimeType, signal }) => {
			if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");
			const blobUrl = URL.createObjectURL(new Blob([bytes], {
				type: mimeType || "application/octet-stream",
			}));
			ownedBlobs.set(taskId, blobUrl);
			try {
				const reply = await chrome.runtime.sendMessage({
					action: "appya.site.offscreen.save",
					data: { task, filename, blobUrl, runId },
				});
				if (!reply?.success) throw new Error(reply?.error || "Browser did not start the download");
				return { success: true, pending: true, tracked: true };
			} catch (error) {
				ownedBlobs.delete(taskId);
				URL.revokeObjectURL(blobUrl);
				throw error;
			}
		};
		core.executeTabDownload(job, {
			signal: controller.signal,
			fetchCredentials: core.sources.get(job.source)?.fetchCredentials || "omit",
			saveOutput,
		}).then(
			(result) => ({ success: true, pending: Boolean(result?.pending) }),
			(error) => ({ success: false, error: error?.message || "Download failed", code: error?.code || null }),
		).then((result) => {
			active.delete(taskId);
			updateHeartbeat();
			return chrome.runtime.sendMessage({
				action: "appya.site.offscreen.result", data: { taskId, runId, ...result },
			}).catch(() => {});
		});
		return false;
	});
	chrome.runtime.onMessage.addListener((message) => {
		if (message?.action !== "appya.media-job-update") return false;
		const job = message.job;
		if (!core.jobState.isTerminal(job)) return false;
		const blobUrl = ownedBlobs.get(job.taskId);
		if (blobUrl) {
			ownedBlobs.delete(job.taskId);
			URL.revokeObjectURL(blobUrl);
		}
		return false;
	});
})();
