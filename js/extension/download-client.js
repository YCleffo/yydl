(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	if (!globalThis.chrome?.runtime?.onMessage?.addListener) return;
	const activeDownloads = new Map();
	chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
		if (message?.action === "appya.media.cancel-tab") {
			const run = activeDownloads.get(message.taskId);
			const matches = run && run.runId === message.runId;
			if (matches) {
				activeDownloads.delete(message.taskId);
				run.controller.abort();
				core.downloadOutput.releaseBlob(message.taskId, run.runId);
			}
			sendResponse({ success: Boolean(matches) });
			return true;
		}
		if (message?.action !== "appya.download-via-tab") return false;
		const job = core.validateDownloadTask(message.job);
		const source = job && core.sources.get(job.source);
		if (
			!job ||
			job.deferred ||
			!source?.matchesLocation?.(globalThis.location) ||
			!job.processors?.length
		) {
			sendResponse({
				success: false,
				error: "Некорректный план обработки файла",
			});
			return true;
		}
		const taskId = core.createMediaTaskId(job);
		if (activeDownloads.has(taskId)) {
			sendResponse({
				success: false,
				error: "Download is already running",
			});
			return true;
		}
		const controller =
			typeof AbortController === "function"
				? new AbortController()
				: { signal: null, abort() {} };
		const run = { runId: message.runId, controller };
		activeDownloads.set(taskId, run);
		Promise.resolve()
			.then(async () => {
				try {
					await source.prepareTabDownload?.(job, run.runId);
					const diagnostics = (await chrome.storage?.local?.get?.(
						"appya_download_diagnostics",
					).catch?.(() => null))?.appya_download_diagnostics === true;
					return await core.executeTabDownload(job, {
						signal: controller.signal,
						runId: run.runId,
						diagnostics,
						fetchCredentials: source.fetchCredentials || "omit",
						fetchReferrer: source.getFetchReferrer?.(job) || null,
						postprocessMux: source.postprocessMux || null,
						onJobUpdate: (state) =>
							globalThis.appYaSites?.[job.source]
								?.getSession?.()
								?.updateProgress(state),
						showToast: (text) => core.showToast?.(text),
					});
				} finally {
					try {
						await source.finishTabDownload?.(job, run.runId);
					} catch (error) {
						console.warn("[appYa/download] Network cleanup failed", error?.message || "error");
					}
				}
			})
			.then((result) =>
				sendResponse({
					success: true,
					pending: Boolean(result?.pending),
				}),
			)
			.catch((error) =>
				sendResponse({
					success: false,
					error: error?.message || "Ошибка обработки файла",
					code: error?.code || null,
				}),
			)
			.finally(() => {
				if (activeDownloads.get(taskId) === run) activeDownloads.delete(taskId);
				controller.abort();
			});
		return true;
	});
})();
