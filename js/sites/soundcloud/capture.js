(() => {
	if (globalThis.__yyidl_sc_capture_installed) return;
	globalThis.__yyidl_sc_capture_installed = true;

	let capturedClientId = null;

	function notifyClientId(id) {
		if (!id || id === capturedClientId) return;
		capturedClientId = id;
		globalThis.__yyidl_sc_client_id = id;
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

	function publish(type, data) {
		if (!data?.id) return;
		try {
			globalThis.postMessage({ source: "yyidl-sc-capture", type, data }, "*");
		} catch (_) {}
	}

	function publishResponse(data) {
		if (!data || typeof data !== "object") return;
		const entries = Array.isArray(data) ? data : Array.isArray(data.collection) ? data.collection : [data];
		for (const entry of entries) {
			const item = entry?.track || entry?.playlist || entry;
			if (Array.isArray(item?.tracks)) publish("playlist", item);
			else if (entry?.track || item?.kind === "track" || item?.media?.transcodings) publish("track", item);
		}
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
						.then(publishResponse)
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
							publishResponse(JSON.parse(text));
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
					if (item?.data) publishResponse(item.data);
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

