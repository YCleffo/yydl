(() => {
	if (globalThis.appYaYoutubeCapturedPlayers) return;
	const players = new Map();
	globalThis.appYaYoutubeCapturedPlayers = players;

	const isPlayerRequest = (value) => {
		try {
			const url = new URL(String(value || ""), location.href);
			return /(^|\.)youtube\.com$/i.test(url.hostname) &&
				url.pathname === "/youtubei/v1/player";
		} catch (_) {
			return false;
		}
	};
	const capture = (data) => {
		const videoId = data?.videoDetails?.videoId;
		if (!/^[\w-]{11}$/.test(String(videoId || ""))) return;
		if (!data.streamingData ||
			(data.streamingData.drmFamilies?.length || data.streamingData.licenseInfos?.length))
			return;
		players.delete(videoId);
		players.set(videoId, data);
		while (players.size > 8) players.delete(players.keys().next().value);
	};

	try {
		const originalFetch = globalThis.fetch;
		if (typeof originalFetch === "function") {
			globalThis.fetch = function appYaYoutubeFetchCapture(...args) {
				const response = originalFetch.apply(this, args);
				const requestUrl = args[0]?.url || args[0];
				if (isPlayerRequest(requestUrl)) {
					Promise.resolve(response).then(async (result) => {
						if (!result?.ok ||
							Number(result.headers?.get?.("content-length") || 0) > 4_000_000)
								return;
						const raw = await result.clone().text();
						if (raw.length <= 4_000_000) capture(JSON.parse(raw));
					}).catch(() => {});
				}
				return response;
			};
		}
	} catch (_) {}

	try {
		const proto = globalThis.XMLHttpRequest?.prototype;
		if (!proto) return;
		const originalOpen = proto.open;
		const originalSend = proto.send;
		proto.open = function appYaYoutubeXhrOpen(method, url, ...rest) {
			this.__appYaYoutubePlayerRequest = isPlayerRequest(url);
			return originalOpen.call(this, method, url, ...rest);
		};
		proto.send = function appYaYoutubeXhrSend(...args) {
			if (this.__appYaYoutubePlayerRequest) {
				this.addEventListener("load", () => {
					try {
						if (this.status < 200 || this.status >= 300 ||
							Number(this.getResponseHeader?.("content-length") || 0) > 4_000_000)
								return;
						if (this.responseType === "json") capture(this.response);
						else if (!this.responseType || this.responseType === "text") {
							const raw = String(this.responseText || "");
							if (raw.length <= 4_000_000) capture(JSON.parse(raw));
						}
					} catch (_) {}
				}, { once: true });
			}
			return originalSend.apply(this, args);
		};
	} catch (_) {}
})();
