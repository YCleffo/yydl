(() => {
	const core = globalThis.appYaCore;
	const active = new Map();
	const ownedBlobs = new Map();
	const target = "appya.youtube.offscreen";
	function releaseBlob(runId) {
		const url = ownedBlobs.get(runId);
		if (!url) return;
		ownedBlobs.delete(runId);
		URL.revokeObjectURL(url);
	}
	let heartbeat = null;
	const updateHeartbeat = () => {
		if (active.size && !heartbeat) {
			heartbeat = setInterval(() => {
				chrome.runtime.sendMessage({ action: "appya.youtube.offscreen.heartbeat" })
					.catch(() => {});
			}, 20000);
		} else if (!active.size && heartbeat) {
			clearInterval(heartbeat);
			heartbeat = null;
		}
	};

	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		if (message?.target !== target) return false;
		if (sender?.tab) return false;
		if (message.action === "cancel") {
			const run = active.get(message.taskId);
			const matches = run && run.runId === message.runId;
			if (matches) {
				active.delete(message.taskId);
				run.controller.abort();
				releaseBlob(run.runId);
				updateHeartbeat();
			}
			sendResponse({ success: Boolean(matches) });
			return false;
		}
		if (message.action !== "run") return false;
		const job = core.validateDownloadTask(message.job);
		const runId = message.runId;
		if (!job || typeof runId !== "string" || job.source !== "youtube" || job.deferred ||
			(!job.processors?.length && !job.requiresMerge)) {
			sendResponse({ success: false, error: "Invalid YouTube download task" });
			return false;
		}
		const taskId = core.createMediaTaskId(job);
		if (active.has(taskId)) {
			sendResponse({ success: false, error: "Download is already running" });
			return false;
		}
		const controller = new AbortController();
		const run = { runId, controller };
		active.set(taskId, run);
		updateHeartbeat();
		sendResponse({ success: true, accepted: true });
		const saveOutput = async (bytes, { task, filename, mimeType, signal }) => {
			if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");
			const blob = new Blob([bytes], { type: mimeType || "video/mp4" });
			const blobUrl = URL.createObjectURL(blob);
			ownedBlobs.set(runId, blobUrl);
			try {
				const reply = await chrome.runtime.sendMessage({
					action: "appya.youtube.offscreen.save",
					data: { task, filename, blobUrl, runId },
				});
				if (!reply?.success) throw new Error(reply?.error || "Browser did not start the download");
				return { success: true, pending: true, tracked: true };
			} catch (error) {
				releaseBlob(runId);
				throw error;
			}
		};
		core.executeTabDownload(job, {
			signal: controller.signal,
			runId,
			fetchCredentials: "include",
			// An extension page cannot impersonate the YouTube page's referrer.
			postprocessMux: (bytes) => globalThis.appYaYoutubeProgressive.remux(bytes),
			saveOutput,
		}).then((result) => ({ success: true, pending: Boolean(result?.pending) }),
			(error) => ({ success: false, error: error?.message || "Download failed", code: error?.code || null }))
			.then((result) => {
				if (active.get(taskId) === run) active.delete(taskId);
				updateHeartbeat();
				return chrome.runtime.sendMessage({
					action: "appya.youtube.offscreen.result", data: { taskId, runId, ...result },
				}).catch(() => {});
			});
		return false;
	});

	chrome.runtime.onMessage.addListener((message) => {
		if (message?.action !== "appya.media-job-update") return false;
		const job = message.job;
		if (!core.jobState.isTerminal(job)) return false;
		releaseBlob(job.processingRunId);
		return false;
	});
})();
