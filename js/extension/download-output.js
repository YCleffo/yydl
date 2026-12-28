// Browser object URLs belong to a single processing attempt, including the native save.
(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const outputs = new Map();

	function releaseBlob(taskId, runId) {
		const key = runId ?? taskId;
		const saved = outputs.get(key);
		if (!saved || saved.taskId !== taskId || saved.runId !== runId) return false;
		outputs.delete(key);
		URL.revokeObjectURL(saved.url);
		return true;
	}

	function createBlobUrl(bytes, { task, runId, mimeType = "application/octet-stream" }) {
		const taskId = task && core.createMediaTaskId(task);
		const key = runId ?? taskId;
		if (key && outputs.has(key)) throw new Error("Duplicate download output");
		const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mimeType });
		const url = URL.createObjectURL(blob);
		if (key) outputs.set(key, { taskId, runId, url });
		return url;
	}

	globalThis.chrome?.runtime?.onMessage?.addListener?.((message) => {
		const job = message?.job;
		if (message?.action === "appya.media-job-update" && core.jobState.isTerminal(job))
			releaseBlob(job.taskId, job.processingRunId);
		return false;
	});

	core.reportDownloadProgress = (data) => {
		chrome.runtime.sendMessage({ action: "appya.media.progress", data },
			() => void chrome.runtime.lastError)?.catch?.(() => {});
	};

	core.downloadOutput = { createBlobUrl, releaseBlob };

	core.saveBlob = async function (bytes, options = {}) {
		const { filename = "media.bin", task, signal, runId } = options;
		signal?.throwIfAborted();
		if (!globalThis.document?.body || !bytes) throw new Error("Document is unavailable for saving");
		const taskId = task && core.createMediaTaskId(task);
		const anchor = document.createElement("a");
		const blobUrl = createBlobUrl(bytes, options);
		try {
			if (task) {
				const reserved = await chrome.runtime.sendMessage({
					action: "appya.media.blob.reserve",
					data: { task, blobUrl, runId },
				});
				if (!reserved?.success)
					throw Object.assign(new Error("Browser download tracking is unavailable"),
						{ code: "BROWSER_TRACKING_UNAVAILABLE" });
			}
			signal?.throwIfAborted();
			anchor.href = blobUrl;
			anchor.download = filename;
			document.body.appendChild(anchor);
			anchor.click();
			if (!taskId) setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
			return { success: true, pending: true, tracked: Boolean(taskId) };
		} catch (error) {
			if (taskId) releaseBlob(taskId, runId);
			else URL.revokeObjectURL(blobUrl);
			throw error;
		} finally {
			anchor.remove();
		}
	};
})();
