(() => {
	if (globalThis.__yyidl_sc_capture_installed) return;
	globalThis.__yyidl_sc_capture_installed = true;

	const LOG_PREFIX = "[YYIdl/SoundCloud:Capture]";
	console.info(`${LOG_PREFIX} Page capture initialized`);

	let capturedClientId = null;
	const trackCache = new Map();

	function notifyClientId(id) {
		if (!id || id === capturedClientId) return;
		capturedClientId = id;
		globalThis.__yyidl_sc_client_id = id;
		console.info(`${LOG_PREFIX} Intercepted SoundCloud client_id:`, id);
		try {
			globalThis.postMessage(
				{
					source: "yyidl-sc-capture",
					type: "client-id",
					clientId: id,
				},
				"*",
			);
		} catch (_) {}
	}

	function checkUrlForClientId(urlStr) {
		try {
			if (!urlStr || typeof urlStr !== "string") return;
			const match = urlStr.match(/client_?[iI]d=([a-zA-Z0-9]{32})/);
			if (match && match[1]) {
				notifyClientId(match[1]);
			}
		} catch (_) {}
	}

	function registerTrack(track) {
		if (!track || typeof track !== "object" || !track.id) return;
		const idStr = String(track.id);
		const isNew = !trackCache.has(idStr);
		trackCache.set(idStr, track);
		if (track.permalink_url) trackCache.set(track.permalink_url, track);
		if (isNew) {
			console.info(
				`${LOG_PREFIX} Cached track #${idStr}: "${track.title || "Track"}" by ${
					track.user?.username || "SoundCloud"
				}`,
			);
		}
		try {
			globalThis.postMessage(
				{
					source: "yyidl-sc-capture",
					type: "track",
					data: track,
				},
				"*",
			);
		} catch (_) {}
	}

	function cacheResponseData(urlStr, data) {
		try {
			if (!data || typeof data !== "object") return;
			if (data.id && (data.kind === "track" || data.media?.transcodings)) {
				registerTrack(data);
			} else if (Array.isArray(data)) {
				for (const item of data) {
					if (item && item.id && (item.kind === "track" || item.media?.transcodings)) {
						registerTrack(item);
					}
				}
			} else if (Array.isArray(data.tracks)) {
				console.info(
					`${LOG_PREFIX} Intercepted playlist #${data.id || "?"}: "${
						data.title || "Playlist"
					}" (${data.tracks.length} tracks)`,
				);
				for (const item of data.tracks) {
					if (item && item.id) registerTrack(item);
				}
				globalThis.postMessage(
					{
						source: "yyidl-sc-capture",
						type: "playlist",
						data,
					},
					"*",
				);
			} else if (Array.isArray(data.collection)) {
				let tracksFound = 0;
				for (const entry of data.collection) {
					if (!entry || typeof entry !== "object") continue;
					if (entry.track) {
						registerTrack(entry.track);
						tracksFound++;
					} else if (entry.playlist && Array.isArray(entry.playlist.tracks)) {
						for (const pt of entry.playlist.tracks) {
							if (pt && pt.id) {
								registerTrack(pt);
								tracksFound++;
							}
						}
					} else if (entry.id && (entry.kind === "track" || entry.media?.transcodings)) {
						registerTrack(entry);
						tracksFound++;
					}
				}
				if (tracksFound > 0) {
					console.info(
						`${LOG_PREFIX} Extracted ${tracksFound} tracks from API collection (${data.collection.length} total entries)`,
					);
				}
			}
		} catch (_) {}
	}

	// Intercept fetch
	if (typeof globalThis.fetch === "function") {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async function (...args) {
			const resource = args[0];
			const url =
				typeof resource === "string" ? resource : resource?.url || "";
			checkUrlForClientId(url);

			const response = await originalFetch.apply(this, args);
			try {
				if (
					url &&
					url.includes("api-v2.soundcloud.com") &&
					response.ok
				) {
					const clone = response.clone();
					clone
						.json()
						.then((data) => cacheResponseData(url, data))
						.catch(() => {});
				}
			} catch (_) {}
			return response;
		};
	}

	// Intercept XMLHttpRequest
	if (typeof globalThis.XMLHttpRequest === "function") {
		const originalOpen = globalThis.XMLHttpRequest.prototype.open;
		const originalSend = globalThis.XMLHttpRequest.prototype.send;

		globalThis.XMLHttpRequest.prototype.open = function (
			method,
			url,
			...rest
		) {
			this.__yyidl_sc_url = url;
			checkUrlForClientId(url);
			return originalOpen.call(this, method, url, ...rest);
		};

		globalThis.XMLHttpRequest.prototype.send = function (...args) {
			this.addEventListener("load", () => {
				try {
					const url = this.__yyidl_sc_url;
					if (
						url &&
						typeof url === "string" &&
						url.includes("api-v2.soundcloud.com") &&
						this.status >= 200 &&
						this.status < 300
					) {
						const text = this.responseText;
						if (
							text &&
							(text.startsWith("{") || text.startsWith("["))
						) {
							cacheResponseData(url, JSON.parse(text));
						}
					}
				} catch (_) {}
			});
			return originalSend.apply(this, args);
		};
	}

	// Listen for queries from content script
	globalThis.addEventListener("message", (event) => {
		if (
			event.source === globalThis &&
			event.data?.source === "yyidl-sc-content"
		) {
			if (event.data.type === "get-client-id" && capturedClientId) {
				globalThis.postMessage(
					{
						source: "yyidl-sc-capture",
						type: "client-id",
						clientId: capturedClientId,
					},
					"*",
				);
			}
		}
	});

	// Check window.__sc_hydration
	function scanHydration() {
		try {
			if (Array.isArray(globalThis.__sc_hydration)) {
				for (const item of globalThis.__sc_hydration) {
					if (item?.data) cacheResponseData("", item.data);
				}
			}
		} catch (_) {}
	}
	scanHydration();
	if (typeof document !== "undefined") {
		if (document.readyState === "loading") {
			document.addEventListener("DOMContentLoaded", scanHydration, {
				once: true,
			});
		}
	}
})();

