(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	let globalSeq = 0;

	function createPageBridge({
		requestSource = null,
		responseSource = null,
		sourceOut = null,
		sourceIn = null,
		defaultTimeoutMs = 450,
	} = {}) {
		const reqSrc = requestSource || sourceOut || "appya-extension";
		const respSrc = responseSource || sourceIn || "appya-page";
		const waiters = new Map();

		function onMessage(event) {
			if (
				typeof window === "undefined" ||
				(event?.source && event.source !== window)
			)
				return;
			const data = event?.data;
			if (!data || data.source !== respSrc) return;
			const waiter = waiters.get(String(data.requestId || ""));
			if (waiter) {
				waiters.delete(String(data.requestId || ""));
				waiter(data);
			}
		}

		if (
			typeof window !== "undefined" &&
			typeof window.addEventListener === "function"
		) {
			window.addEventListener("message", onMessage);
		}

		function request(
			typeOrOptions,
			payload = {},
			timeoutMs = defaultTimeoutMs,
		) {
			if (
				typeof window === "undefined" ||
				typeof window.postMessage !== "function"
			) {
				return Promise.resolve(null);
			}
			let type = typeOrOptions;
			let actualPayload = payload;
			let timeout = defaultTimeoutMs;
			if (typeof typeOrOptions === "object" && typeOrOptions !== null) {
				type = typeOrOptions.type || "request";
				actualPayload = typeOrOptions.payload || typeOrOptions;
				timeout = Math.max(
					80,
					Number(payload) ||
						Number(typeOrOptions.timeoutMs) ||
						defaultTimeoutMs,
				);
			} else {
				timeout = Math.max(80, Number(timeoutMs) || defaultTimeoutMs);
			}
			const requestId = `appya-${Date.now()}-${++globalSeq}`;

			return new Promise((resolve) => {
				const timer = setTimeout(() => {
					waiters.delete(requestId);
					resolve(null);
				}, timeout);

				waiters.set(requestId, (response) => {
					clearTimeout(timer);
					resolve(response);
				});

				try {
					window.postMessage(
						{
							source: reqSrc,
							type,
							requestId,
							...(actualPayload &&
							typeof actualPayload === "object"
								? actualPayload
								: { data: actualPayload }),
						},
						"*",
					);
				} catch (_) {
					clearTimeout(timer);
					waiters.delete(requestId);
					resolve(null);
				}
			});
		}

		function destroy() {
			waiters.clear();
			if (
				typeof window !== "undefined" &&
				typeof window.removeEventListener === "function"
			) {
				window.removeEventListener("message", onMessage);
			}
		}

		return {
			request,
			destroy,
			get pendingCount() {
				return waiters.size;
			},
		};
	}

	core.createPageBridge = createPageBridge;
})();
