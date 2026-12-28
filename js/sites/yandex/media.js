(() => {
	const sites = (globalThis.appYaSites = globalThis.appYaSites || {});
	const appYa = (globalThis.appYa = globalThis.appYa || {});
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	const yandexPolicy = {
		validatePageUrl(url) {
			try {
				return Boolean(
					core.sources.get("yandex")?.matchesLocation(new URL(url)),
				);
			} catch (_) {
				return false;
			}
		},
		validateMediaUrl(url) {
			try {
				const u = new URL(url);
				if (u.protocol !== "https:") return false;
				const host = u.hostname.toLowerCase();
				const matches = (domain) =>
					core.urlPolicy?.hostMatches(host, domain);
				return (
					matches("yandex.net") ||
					matches("yandex.ru") ||
					matches("yandex.com") ||
					matches("yandex.kz") ||
					matches("yandex.by") ||
					matches("yandex.uz") ||
					matches("yastatic.net")
				);
			} catch (_) {
				return false;
			}
		},
		validateThumbnailUrl(url) {
			return this.validateMediaUrl(url);
		},
	};
	const validateDeferredRequest = (data) =>
		/^\d+$/.test(String(data?.trackId || ""));

	sites.yandex = {
		syncUi() {
			if (typeof appYa.syncDownloadControls === "function") {
				appYa.syncDownloadControls();
			}
		},
	};

	if (!core.sources.has("yandex")) {
		core.sources.register({
			id: "yandex",
			offscreenProcessing: true,
			processedTimeoutMs: 120000,
			validateDeferredRequest,
			urlPolicy: yandexPolicy,
			session: {
				requiredFor: ["audio", "track", "collection"],
				loginRequiredMessage: globalThis.appYaYandexDownload?.errorMessages.SITE_LOGIN_REQUIRED,
			},
			validateTaskSender(task, sender) {
				if (!task || !sender?.tab?.url) return false;
				return (
					yandexPolicy.validatePageUrl(sender.tab.url) &&
					yandexPolicy.validatePageUrl(task.pageUrl)
				);
			},
		});
	}
})();
