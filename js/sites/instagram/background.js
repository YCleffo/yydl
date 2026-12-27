(() => {
	const appYaInstagramNetworkCapture =
		(globalThis.appYaInstagramNetworkCapture =
			globalThis.appYaInstagramNetworkCapture || {
				byTab: new Map(),
				isTrusted(url) {
					try {
						const parsed = new URL(String(url || ""));
						if (parsed.protocol !== "https:") return false;
						const host = parsed.hostname.toLowerCase();
						return (
							host === "cdninstagram.com" ||
							host.endsWith(".cdninstagram.com") ||
							host === "fbcdn.net" ||
							host.endsWith(".fbcdn.net")
						);
					} catch (_) {
						return false;
					}
				},
				canonicalizeRangeUrl(value) {
					const raw = String(value || "");
					if (!raw) return raw;
					try {
						// Preserve every signed byte exactly as Instagram supplied it; remove only the
						// transient range selectors that turn a progressive MP4 into a partial chunk.
						const hashIndex = raw.indexOf("#");
						const hash = hashIndex >= 0 ? raw.slice(hashIndex) : "";
						const base =
							hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
						const qIndex = base.indexOf("?");
						if (qIndex < 0) return raw;
						const head = base.slice(0, qIndex);
						const parts = base
							.slice(qIndex + 1)
							.split("&")
							.filter(
								(part) =>
									!/^(?:bytestart|byteend)=/i.test(part),
							);
						return `${head}${parts.length ? `?${parts.join("&")}` : ""}${hash}`;
					} catch (_) {
						return raw;
					}
				},
				add(tabId, entry) {
					if (
						!Number.isInteger(tabId) ||
						tabId < 0 ||
						!entry ||
						!this.isTrusted(entry.url)
					)
						return;
					const list = this.byTab.get(tabId) || [];
					const url = String(entry.url);
					const canonicalUrl = this.canonicalizeRangeUrl(url);
					const now = Date.now();
					const value = {
						kind: "video",
						url: canonicalUrl || url,
						rawUrl: url,
						width: 0,
						height: 0,
						poster: null,
						sourceId: "",
						containerId: "",
						username: "",
						itemIndex: null,
						capturedAt: now,
						pagePath: "",
						origin: "webRequest",
						contentType: String(entry.contentType || ""),
					};
					const key = value.url;
					const existing = list.find((item) => item.url === key);
					if (existing) Object.assign(existing, value);
					else list.push(value);
					const cutoff = now - 2 * 60 * 1000;
					this.byTab.set(
						tabId,
						list
							.filter((item) => item.capturedAt >= cutoff)
							.slice(-80),
					);
				},
				get(tabId) {
					const now = Date.now();
					const list = this.byTab.get(tabId) || [];
					const fresh = list.filter(
						(item) => now - item.capturedAt < 2 * 60 * 1000,
					);
					this.byTab.set(tabId, fresh);
					return fresh.slice();
				},
			});

	if (
		typeof chrome !== "undefined" &&
		chrome.webRequest?.onHeadersReceived?.addListener
	) {
		try {
			chrome.webRequest.onHeadersReceived.addListener(
				(details) => {
					try {
						if (
							!details ||
							details.tabId < 0 ||
							!appYaInstagramNetworkCapture.isTrusted(details.url)
						)
							return;
						const headers = Array.isArray(details.responseHeaders)
							? details.responseHeaders
							: [];
						const readHeader = (name) =>
							String(
								headers.find(
									(header) =>
										String(
											header?.name || "",
										).toLowerCase() === name,
								)?.value || "",
							);
						const contentType =
							readHeader("content-type").toLowerCase();
						const url = String(details.url || "");
						const lower = url.toLowerCase();
						const looksVideo =
							contentType.startsWith("video/") ||
							/\.mp4(?:[?#]|$)|\/o1\/v\/|(?:[?&](?:bytestart|byteend)=)/.test(
								lower,
							);
						if (!looksVideo) return;
						appYaInstagramNetworkCapture.add(details.tabId, {
							url,
							contentType,
						});
					} catch (_) {}
				},
				{
					urls: [
						"https://*.cdninstagram.com/*",
						"https://*.fbcdn.net/*",
					],
					types: ["media", "xmlhttprequest", "other"],
				},
				["responseHeaders"],
			);
		} catch (_) {}
	}

	if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved?.addListener) {
		chrome.tabs.onRemoved.addListener((tabId) =>
			appYaInstagramNetworkCapture.byTab.delete(tabId),
		);
	}

	if (globalThis.messageRouter?.register) {
		globalThis.messageRouter.register(
			"appya.instagram.network-candidates",
			(message, sender, sendResponse) => {
				if (!sender?.tab?.id) {
					sendResponse({ success: false, candidates: [] });
					return true;
				}
				const candidates =
					globalThis.appYaInstagramNetworkCapture?.get?.(
						sender.tab.id,
					) || [];
				sendResponse({ success: true, candidates });
				return true;
			},
		);

		globalThis.messageRouter.register(
			"appya.instagram.resolve-main",
			(message, sender, sendResponse) => {
				const pageRef = message.data?.pageRef;
				const surface = String(pageRef?.surface || "");
				const entityId = String(pageRef?.id || "").trim();
				const activeDomSource = String(
					message.data?.activeDomSource || "",
				).slice(0, 4096);
				const activeKind = ["video", "image"].includes(
					String(message.data?.activeKind || ""),
				)
					? String(message.data.activeKind)
					: "";
				const hints =
					message.data?.hints &&
					typeof message.data.hints === "object"
						? message.data.hints
						: null;
				if (
					!sender?.tab?.id ||
					!entityId ||
					entityId.length > 160 ||
					!["post", "reel", "reels_feed", "story"].includes(surface)
				) {
					sendResponse({
						success: false,
						error: "Invalid Instagram resolver request",
					});
					return true;
				}
				const resolverFunc = (ref) =>
					globalThis.appYaResolveInstagramMainWorld?.(ref) || null;
				if (
					typeof chrome === "undefined" ||
					!chrome.scripting?.executeScript ||
					typeof resolverFunc !== "function"
				) {
					sendResponse({
						success: false,
						error: "MAIN-world resolver unavailable",
					});
					return true;
				}
				chrome.scripting
					.executeScript({
						target: { tabId: sender.tab.id },
						world: "MAIN",
						func: resolverFunc,
						args: [
							{
								source: "instagram",
								surface,
								id: entityId,
								canonicalPageUrl: String(
									pageRef.canonicalPageUrl || "",
								),
								storyKind: String(pageRef.storyKind || ""),
								username: String(pageRef.username || ""),
								activeItemIndex:
									pageRef.activeItemIndex != null &&
									Number.isInteger(
										Number(pageRef.activeItemIndex),
									)
										? Number(pageRef.activeItemIndex)
										: null,
								activeDomSource,
								activeKind,
								hints,
							},
						],
					})
					.then((results) => {
						const payload = results?.[0]?.result || null;
						sendResponse(
							payload?.bindings?.length
								? { success: true, payload }
								: {
										success: false,
										error: "Instagram video URL not found",
										payload,
									},
						);
					})
					.catch((error) =>
						sendResponse({
							success: false,
							error: error?.message || String(error),
						}),
					);
				return true;
			},
		);
	}
})();
