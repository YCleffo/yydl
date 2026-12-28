(() => {
	const core = globalThis.appYaCore;
	core.mediaTransport = (action, data) => chrome.runtime.sendMessage({ action, data });

	core.qualityPreferences = {
		async load(key, fallback = "best") {
			try {
				const settings = await globalThis.chrome?.storage?.local?.get(key);
				return core.formatPlanner.normalizeQualityPreference(settings?.[key], fallback);
			} catch {
				return fallback;
			}
		},
		async save(key, value) {
			await globalThis.chrome?.storage?.local?.set({ [key]: String(value || "best") });
		},
	};

	// The popup and the worker use the same commands on every content script.
	core.registerContentAdapter = function (adapter) {
		const runtime = globalThis.chrome?.runtime;
		if (!runtime?.onMessage?.addListener) return;
		runtime.onMessage.addListener((message, _sender, sendResponse) => {
			if (message?.action === "appya.media-job-update") {
				if (message.job && (!message.job.source || message.job.source === adapter.id))
					adapter.onJobUpdate?.(message.job);
				return false;
			}
			if (message?.action === "appya.media-batch-update") {
				adapter.onBatchUpdate?.(message.batch);
				return false;
			}
			let handle;
			if (message?.action === "appya.get-page-context") handle = () => adapter.getPageContext();
			else if (message?.action === "appya.download-current-media")
				handle = () => adapter.downloadCurrent(message.kind, message.formatId);
			else if (adapter.actions && Object.hasOwn(adapter.actions, message?.action))
				handle = adapter.actions[message.action];
			if (typeof handle !== "function") return false;
			Promise.resolve()
				.then(() => handle(message))
				.then(sendResponse, (error) => {
					if (message.action === "appya.get-page-context") {
						sendResponse({
							source: adapter.id, supported: true, url: globalThis.location?.href,
							entity: null, capabilities: {}, error: error?.message,
						});
					} else {
						sendResponse({ success: false, error: error?.message || "Ошибка загрузки" });
					}
				});
			return true;
		});
	};
})();
