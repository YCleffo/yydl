(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const mediaApi = globalThis.appYaInstagramMedia;
	const sites = (globalThis.appYaSites = globalThis.appYaSites || {});
	if (!mediaApi) return;

	const DOWNLOAD_SVG =
		'<svg class="instagram-download-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v10.17l3.59-3.58L18 11l-6 6-6-6 1.41-1.41L11 13.17V3zm-5 16h12v2H6v-2z"/></svg>';
	const cardStates = new WeakMap();
	const reelStates = new WeakMap();
	const trackedCards = new Set();
	core.assertCapabilities(
		[
			"download.execute",
			"download.saveBlob",
			"download.fetchBinary",
			"ui.toast",
			"ui.qualityMenu",
			"bridge.create",
			"filename.build",
			"format.planner",
			"media.session",
		],
		"InstagramAdapter",
	);

	function normalizeInstagramId(value) {
		const raw = String(value || "").trim();
		if (!raw) return "";
		return raw.split("_")[0].replace(/^(?:highlight|reel|story)[:_-]/i, "");
	}

	function instagramCacheIdentity(value) {
		try {
			const url = new URL(
				String(value || ""),
				globalThis.location?.origin || "https://www.instagram.com/",
			);
			const raw = String(
				url.searchParams.get("ig_cache_key") || "",
			).split(".")[0];
			if (!raw) return "";
			const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
			const padded =
				normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
			const decoded =
				typeof atob === "function"
					? atob(padded)
					: typeof Buffer !== "undefined"
						? Buffer.from(padded, "base64").toString("utf8")
						: "";
			return /^\d{12,}$/.test(decoded) ? decoded : "";
		} catch (_) {
			return "";
		}
	}

	const instagramBridge = core.createPageBridge({
		sourceOut: "appya-instagram-extension",
		sourceIn: "appya-instagram-page",
		defaultTimeoutMs: 450,
	});

	function requestInstagramCaptureSnapshot(timeoutMs = 450) {
		return instagramBridge
			.request({ type: "snapshot" }, timeoutMs)
			.then((data) => (Array.isArray(data?.records) ? data.records : []))
			.catch(() => []);
	}

	function isInstagramLocation(locationLike = globalThis.location) {
		try {
			const value = locationLike?.href || String(locationLike || "");
			return mediaApi.isInstagramUrl(value);
		} catch (_) {
			return false;
		}
	}

	function addEvents(el, events, handler, options) {
		if (el?.addEventListener)
			events.forEach((ev) => el.addEventListener(ev, handler, options));
	}
	function removeEvents(el, events, handler, options) {
		if (el?.removeEventListener && handler)
			events.forEach((ev) =>
				el.removeEventListener(ev, handler, options),
			);
	}
	function removeAll(parentOrSelector, maybeSelector) {
		const parent = maybeSelector ? parentOrSelector : document;
		const sel = maybeSelector || parentOrSelector;
		for (const node of Array.from(parent.querySelectorAll?.(sel) || []))
			node.remove();
	}
	function stopAll(e) {
		e?.stopPropagation?.();
		e?.stopImmediatePropagation?.();
	}

	const REEL_ACTION_LABELS = [
		"Сохранить",
		"Save",
		"Сохранено",
		"Saved",
		"Удалить",
		"Remove",
		"Поделиться",
		"Share",
		"Сделать репост",
		"Repost",
		"Комментировать",
		"Comment",
		"Нравится",
		"Like",
		"Не нравится",
		"Unlike",
	];
	const REEL_MORE_LABELS = [
		"Ещё",
		"More",
		"Меню",
		"Menu",
		"Параметры",
		"Options",
		"Дополнительно",
	];
	function buildAriaSelector(
		labels,
		tags = ["svg", '[role="button"]', "button"],
	) {
		return tags
			.flatMap((t) => labels.map((l) => `${t}[aria-label="${l}"]`))
			.join(", ");
	}

	const adapter = {
		source: "instagram",
		pageKey: null,
		entity: null,
		bindings: [],
		resolvePromise: null,
		resolveToken: 0,
		lastResolveAt: 0,
		storySignature: "",
		session: null,
		getSession() {
			if (!this.session)
				this.session = core.createMediaSession({
					source: "instagram",
					adapter: this,
				});
			return this.session;
		},
		currentJob: null,
		updateButtons() {
			const job = this.currentJob;
			if (!job) return;
			for (const controls of document.querySelectorAll?.(".instagram-reel-controls") || []) {
				if (controls.dataset.entityId !== String(job.entityId)) continue;
				for (const button of controls.querySelectorAll?.(".instagram-reel-download, .instagram-reel-audio") || []) {
					if (button.dataset.kind !== job.kind) continue;
					const name = core.jobState.kindLabel(job.kind);
					const active = core.jobState.isActive(job);
					const text = job.state === "completed" ? `${name} скачано` : active
						? `${name} · ${Number.isFinite(job.percent) && job.state === "downloading" ? `${job.percent}%` : job.state === "queued" ? "в очереди" : job.state === "saving" ? "сохранение" : job.state === "downloading" ? "загрузка" : "обработка"}`
						: "Повторить";
					const label = button.querySelector?.("span");
					if (label && label.textContent !== text) label.textContent = text;
					button.disabled = active;
					button.dataset.state = job.state;
					button.title = core.jobState.describe(job);
				}
			}
		},
		selectedFormatId: null,
		selectedQuality: null,
		defaultQuality: "best",
		qualityLoaded: false,
		lastMenuContext: null,
		menuHooksInstalled: false,
		menuObserver: null,
		activeReelScope: null,
		activeReelRevision: 0,
		reelListenersInstalled: false,
		reelIntersectionObserver: null,

		matchesLocation(locationLike = globalThis.location) {
			return isInstagramLocation(locationLike);
		},
		getPageRef() {
			const ref = mediaApi.parsePageRef(globalThis.location?.href || "");
			if (ref?.surface === "story") {
				const scope =
					mediaApi.storyViewerScope?.(document) || document.body;
				const activeItemIndex = mediaApi.storyActiveIndex?.(scope);
				if (activeItemIndex != null)
					ref.activeItemIndex = activeItemIndex;
			}
			return ref;
		},

		async ensureQualityPreference() {
			if (this.qualityLoaded) return this.defaultQuality;
			this.defaultQuality =
				await core.formatPlanner.loadQualityPreference(
					"appya_instagram_quality",
					"best",
				);
			this.qualityLoaded = true;
			return this.defaultQuality;
		},

		async enqueueItem(entity, item, formatId = null) {
			return this.getSession().download(entity, item, {
				formatId: formatId || this.selectedFormatId,
				quality: this.selectedQuality || this.defaultQuality,
			});
		},
		async enqueueAudio(entity, item, formatId = null) {
			const task = core.downloadPlanner.audioTrack({ entity, item,
				selection: { formatId: formatId || this.selectedFormatId, quality: this.selectedQuality || this.defaultQuality } });
			if (!task) throw new Error("У этого видео нет доступной аудиодорожки");
			return this.getSession().enqueuePlan(task);
		},

		async enqueueEntity(entity, items) {
			const result = await this.getSession().downloadMany(
				entity,
				Array.isArray(items) ? items : entity?.items || [],
				{ quality: this.selectedQuality || this.defaultQuality },
			);
			this.showToast(
				result.failed
					? `Добавлено: ${result.accepted}, пропущено: ${result.failed}`
					: result.accepted > 1
						? `Добавлено в загрузки: ${result.accepted}`
						: "Добавлено в загрузки",
			);
			return result;
		},

		async resolveCurrent(force = false) {
			const pageRef = this.getPageRef();
			if (!pageRef) {
				const state = this.getPrimaryCardState();
				this.entity = state?.entity || null;
				this.bindings = state?.bindings || [];
				return this.entity;
			}
			const key = `${pageRef.surface}:${pageRef.id}`;
			if (!force && this.entity && this.pageKey === key)
				return this.entity;
			if (!force && this.resolvePromise && this.pageKey === key)
				return this.resolvePromise;
			this.pageKey = key;
			const token = ++this.resolveToken;
			this.lastResolveAt = Date.now();
			this.resolvePromise = Promise.resolve()
				.then(async () => {
					let result;
					let scope;
					if (
						pageRef.surface === "reels_feed" ||
						pageRef.surface === "reel"
					) {
						scope =
							this.findActiveReelScope() ||
							(pageRef.surface === "reel"
								? this.findArticleForRef(pageRef) ||
									document.body
								: document.body);
						const reelState = await this.resolveReelScope(
							scope,
							pageRef,
							force,
						);
						result = {
							entity: reelState?.entity || null,
							bindings: reelState?.bindings || [],
						};
					} else if (pageRef.surface !== "story") {
						const article = this.findArticleForRef(pageRef);
						scope = article || document.body;
						result = article
							? mediaApi.resolveScope(
									document,
									article,
									pageRef,
									{ allowMetaFallback: true },
								)
							: mediaApi.resolveDocument(document, location.href);
					} else {
						scope =
							mediaApi.storyViewerScope?.(document) ||
							document.querySelector?.('[role="dialog"]') ||
							document.body;
						result = mediaApi.resolveScope(
							document,
							scope,
							pageRef,
							{ allowMetaFallback: false },
						);
					}
					if (
						pageRef.surface !== "audio" &&
						pageRef.surface !== "reels_feed" &&
						pageRef.surface !== "reel" &&
						(!result?.entity ||
							this.needsMainVideoResolution(scope, result))
					) {
						const mainResult = await this.resolveMainVideo(
							scope,
							pageRef,
						);
						if (mainResult?.entity) result = mainResult;
					}
					if (token !== this.resolveToken) return this.entity;
					this.entity = result?.entity || null;
					this.bindings = result?.bindings || [];
					return this.entity;
				})
				.finally(() => {
					if (token === this.resolveToken) this.resolvePromise = null;
				});
			return this.resolvePromise;
		},

		findArticleForRef(pageRef) {
			for (const article of Array.from(
				document.querySelectorAll?.("article") || [],
			)) {
				const ref = mediaApi.findPageRefInScope(article, location.href);
				if (ref?.id === pageRef.id) return article;
			}
			return document.querySelector?.("article") || null;
		},

		needsMainVideoResolution(scope, result) {
			const hasVideo = Boolean(
				result?.entity?.items?.some((item) => item.kind === "video"),
			);
			if (hasVideo || !scope?.querySelectorAll) return false;
			return Array.from(scope.querySelectorAll("video") || []).some(
				(video) => {
					try {
						const rect = video.getBoundingClientRect?.();
						return (
							!rect ||
							(rect.width || 0) * (rect.height || 0) >= 10000
						);
					} catch (_) {
						return true;
					}
				},
			);
		},

		scopeMediaHints(scope) {
			const result = {
				posterKeys: new Set(),
				cacheIdentities: new Set(),
				activeDomSource: "",
				username: "",
				shortcode: "",
			};
			if (!scope?.querySelectorAll) return result;
			const videos = Array.from(scope.querySelectorAll("video") || [])
				.filter((video) => {
					try {
						const r = video.getBoundingClientRect?.();
						return (
							r &&
							r.width >= 180 &&
							r.height >= 240 &&
							r.width * r.height >= 60000
						);
					} catch (_) {
						return false;
					}
				})
				.sort((a, b) => {
					try {
						const ar = a.getBoundingClientRect();
						const br = b.getBoundingClientRect();
						return br.width * br.height - ar.width * ar.height;
					} catch (_) {
						return 0;
					}
				});
			const video = videos[0] || null;
			if (video)
				result.activeDomSource = String(
					video.currentSrc ||
						video.src ||
						video.getAttribute?.("src") ||
						"",
				);
			let root = video || scope;
			for (let hop = 0; root?.parentElement && hop < 7; hop++)
				root = root.parentElement;
			let videoRect = null;
			try {
				videoRect = video?.getBoundingClientRect?.() || null;
			} catch (_) {}
			const images = Array.from(
				root?.querySelectorAll?.("img") ||
					scope.querySelectorAll("img") ||
					[],
			).filter((img) => {
				try {
					const r = img.getBoundingClientRect?.();
					if (
						!r ||
						r.width < 180 ||
						r.height < 180 ||
						r.width * r.height < 50000
					)
						return false;
					if (!videoRect) return true;
					const overlapW = Math.max(
						0,
						Math.min(r.right, videoRect.right) -
							Math.max(r.left, videoRect.left),
					);
					const overlapH = Math.max(
						0,
						Math.min(r.bottom, videoRect.bottom) -
							Math.max(r.top, videoRect.top),
					);
					return (
						overlapW * overlapH >=
						Math.min(
							r.width * r.height,
							videoRect.width * videoRect.height,
						) *
							0.45
					);
				} catch (_) {
					return false;
				}
			});
			for (const img of images) {
				const url = mediaApi.imageUrl?.(img);
				const key = mediaApi.mediaAssetKey?.(url);
				if (key) result.posterKeys.add(key);
				const cacheIdentity = instagramCacheIdentity(url);
				if (cacheIdentity) result.cacheIdentities.add(cacheIdentity);
			}
			for (const candidate of [
				video?.poster,
				video?.getAttribute?.("poster"),
			]) {
				const cacheIdentity = instagramCacheIdentity(candidate);
				if (cacheIdentity) result.cacheIdentities.add(cacheIdentity);
			}
			const reelAnchor = Array.from(
				scope.querySelectorAll?.(
					'a[href*="/reel/"], a[href*="/reels/"]',
				) || [],
			).find((anchor) => {
				const href = String(
					anchor.getAttribute?.("href") || anchor.href || "",
				);
				return (
					/\/(?:reel|reels)\/[^/?#]+\/?/i.test(href) &&
					!/\/reels\/audio\//i.test(href)
				);
			});
			if (reelAnchor) {
				try {
					const ref = mediaApi.parsePageRef?.(
						new URL(
							reelAnchor.getAttribute?.("href") ||
								reelAnchor.href,
							location.href,
						).href,
					);
					if (ref?.surface === "reel")
						result.shortcode = String(ref.id || "");
				} catch (_) {}
			}
			const profile = scope.querySelector?.(
				'a[aria-label*="Reels от"], a[aria-label*="Reels by"]',
			);
			const aria = String(profile?.getAttribute?.("aria-label") || "");
			result.username = (
				aria.match(/(?:Reels от|Reels by)\s+([^\s]+)/i)?.[1] || ""
			).toLowerCase();
			return result;
		},

		selectCapturedVideo(records, pageRef, allowLoose = false, hints = {}) {
			if (!Array.isArray(records) || !pageRef) return null;
			const now = Date.now();
			const wantedId = normalizeInstagramId(pageRef.id);
			const wantedUser = String(
				pageRef.username || hints.username || "",
			).toLowerCase();
			const wantedIndex = Number.isInteger(
				Number(pageRef.activeItemIndex),
			)
				? Number(pageRef.activeItemIndex)
				: null;
			const wantedPath = String(globalThis.location?.pathname || "");
			const posterKeys =
				hints.posterKeys instanceof Set
					? hints.posterKeys
					: new Set(hints.posterKeys || []);
			const cacheIdentities =
				hints.cacheIdentities instanceof Set
					? hints.cacheIdentities
					: new Set(hints.cacheIdentities || []);
			const hintedShortcode = String(hints.shortcode || "");
			let best = null;
			for (const record of records) {
				if (
					!record ||
					record.kind !== "video" ||
					!mediaApi.trustedMediaUrl?.(record.url)
				)
					continue;
				const age = Math.max(0, now - (Number(record.capturedAt) || 0));
				if (age > 20 * 60 * 1000) continue;
				const sourceId = normalizeInstagramId(record.sourceId);
				const containerId = normalizeInstagramId(record.containerId);
				const shortcode = String(record.shortcode || "");
				const username = String(record.username || "").toLowerCase();
				const posterKey = mediaApi.mediaAssetKey?.(record.poster) || "";
				const exactShortcode = Boolean(
					shortcode &&
					(shortcode === String(pageRef.id) ||
						(hintedShortcode && shortcode === hintedShortcode)),
				);
				const exactId = Boolean(
					wantedId &&
					wantedId !== "reels" &&
					((sourceId && sourceId === wantedId) ||
						(containerId && containerId === wantedId)),
				);
				const exactPoster = Boolean(
					posterKey && posterKeys.has(posterKey),
				);
				const exactCache = Boolean(
					sourceId &&
					Array.from(cacheIdentities).some(
						(identity) =>
							identity === sourceId ||
							identity.startsWith(sourceId) ||
							sourceId.startsWith(identity),
					),
				);
				let score = Math.max(0, 20 * 60 * 1000 - age) / 1000;
				if (exactShortcode) score += 1_800_000;
				if (exactId) score += 1_500_000;
				if (exactCache) score += 1_300_000;
				if (exactPoster) score += 1_100_000;
				if (wantedUser && username === wantedUser) score += 120_000;
				if (
					wantedIndex != null &&
					Number(record.itemIndex) === wantedIndex
				)
					score += 120_000;
				if (record.pagePath && String(record.pagePath) === wantedPath)
					score += 30_000;
				if (record.origin === "json") score += 20_000;
				else if (record.origin === "resource") score -= 15_000;
				if (!best || score > best.score)
					best = {
						score,
						record,
						exactShortcode,
						exactId,
						exactPoster,
						exactCache,
						sameUser: Boolean(
							wantedUser && username === wantedUser,
						),
					};
			}
			if (!best) return null;
			if (
				["reel", "post"].includes(pageRef.surface) &&
				!(
					best.exactShortcode ||
					best.exactId ||
					best.exactPoster ||
					(allowLoose &&
						(best.exactCache ||
							now - Number(best.record.capturedAt || 0) < 30_000))
				)
			)
				return null;
			if (
				pageRef.surface === "reels_feed" &&
				!(
					best.exactShortcode ||
					best.exactId ||
					best.exactCache ||
					best.exactPoster
				)
			)
				return null;
			if (
				pageRef.surface === "story" &&
				!(best.exactId || best.sameUser) &&
				!(
					allowLoose &&
					now - (Number(best.record.capturedAt) || 0) < 15_000
				)
			)
				return null;
			return best.record;
		},

		selectCapturedCollection(records, pageRef, expectedCount = 0) {
			if (
				!Array.isArray(records) ||
				!pageRef ||
				!["post", "reel"].includes(pageRef.surface)
			)
				return [];
			const wantedShortcode = String(pageRef.id || "");
			const cutoff = Date.now() - 20 * 60 * 1000;
			const exact = records.filter(
				(record) =>
					record &&
					["image", "video"].includes(record.kind) &&
					mediaApi.trustedMediaUrl?.(record.url) &&
					Number(record.capturedAt || 0) >= cutoff &&
					String(record.shortcode || "") === wantedShortcode,
			);
			if (!exact.length) return [];

			const indexed = new Map();
			for (const record of exact) {
				const index = Number(record.itemIndex);
				if (!Number.isInteger(index) || index < 0 || index > 99)
					continue;
				const current = indexed.get(index);
				if (
					!current ||
					Number(record.capturedAt || 0) >
						Number(current.capturedAt || 0)
				)
					indexed.set(index, record);
			}
			let selected = Array.from(indexed.entries())
				.sort((a, b) => a[0] - b[0])
				.map((entry) => entry[1]);
			if (
				selected.length >= 2 &&
				(!expectedCount || selected.length >= expectedCount)
			)
				return selected.slice(0, expectedCount || selected.length);

			const dedup = new Map();
			for (const record of exact.sort(
				(a, b) => Number(b.capturedAt || 0) - Number(a.capturedAt || 0),
			)) {
				const key =
					normalizeInstagramId(record.sourceId) ||
					mediaApi.mediaAssetKey?.(record.url) ||
					record.url;
				if (!dedup.has(key)) dedup.set(key, record);
			}
			if (dedup.size > selected.length)
				selected = Array.from(dedup.values()).reverse();
			return expectedCount ? selected.slice(0, expectedCount) : selected;
		},

		async resolveCapturedCollection(scope, pageRef, expectedCount = 0) {
			const records = await requestInstagramCaptureSnapshot(650);
			const selected = this.selectCapturedCollection(
				records,
				pageRef,
				expectedCount,
			);
			if (!selected.length) return null;
			return (
				mediaApi.resolveExternal?.(document, scope, pageRef, {
					bindings: selected.map((record) => ({
						kind: record.kind,
						url: record.url,
						representations: record.representations,
						width: record.width || 0,
						height: record.height || 0,
						poster: record.poster || null,
						sourceId:
							record.sourceId ||
							`capture-${record.itemIndex ?? "item"}`,
						shortcode: record.shortcode || "",
					})),
					rootMeta: selected[0]?.username
						? {
								user: { username: selected[0].username },
								code: String(pageRef.id || ""),
							}
						: { code: String(pageRef.id || "") },
				}) || null
			);
		},

		async resolveMain(
			scope,
			pageRef,
			{
				activeDomSource = "",
				activeKind = "",
				hints = null,
				mustHaveVideo = false,
			} = {},
		) {
			if (
				!pageRef?.id ||
				typeof chrome === "undefined" ||
				!chrome.runtime?.sendMessage
			)
				return null;
			const h = hints || this.scopeMediaHints(scope);
			try {
				const response = await chrome.runtime.sendMessage({
					action: "appya.instagram.resolve-main",
					data: {
						pageRef,
						activeDomSource,
						activeKind,
						hints: {
							shortcode: h?.shortcode || pageRef.id || "",
							posterKeys: Array.from(h?.posterKeys || []),
							cacheIdentities: Array.from(
								h?.cacheIdentities || [],
							),
							username: h?.username || "",
						},
					},
				});
				if (!response?.success || !response.payload?.bindings?.length)
					return null;
				const main =
					mediaApi.resolveExternal?.(
						document,
						scope,
						pageRef,
						response.payload,
					) || null;
				if (
					mustHaveVideo &&
					!main?.entity?.items?.some((item) => item.kind === "video")
				)
					return null;
				return main;
			} catch (_) {
				return null;
			}
		},

		async resolveCapturedVideo(scope, pageRef, options = {}) {
			const allowLoose = Boolean(options.allowLoose);
			const includeNetwork = Boolean(options.includeNetwork);
			const hints = options.hints || this.scopeMediaHints(scope);
			let records = await requestInstagramCaptureSnapshot(550);
			let selected = this.selectCapturedVideo(
				records,
				pageRef,
				allowLoose,
				hints,
			);
			if (
				!selected &&
				includeNetwork &&
				typeof chrome !== "undefined" &&
				chrome.runtime?.sendMessage
			) {
				try {
					const response = await chrome.runtime.sendMessage({
						action: "appya.instagram.network-candidates",
						data: { pageRef },
					});
					if (
						response?.success &&
						Array.isArray(response.candidates)
					) {
						records = records.concat(response.candidates);
						selected = this.selectCapturedVideo(
							records,
							pageRef,
							allowLoose,
							hints,
						);
					}
				} catch (_) {}
			}
			if (!selected) return null;
			const realId = String(
				selected.shortcode ||
					(selected.sourceId !== "reels" ? selected.sourceId : "") ||
					"",
			);
			const effectiveRef =
				pageRef.surface === "reels_feed" && realId
					? {
							source: "instagram",
							surface: "reel",
							id: realId,
							canonicalPageUrl: selected.shortcode
								? `${location.origin}/reel/${selected.shortcode}/`
								: pageRef.canonicalPageUrl,
						}
					: pageRef;
			return (
				mediaApi.resolveExternal?.(document, scope, effectiveRef, {
					bindings: [
						{
							kind: "video",
							url: selected.url,
							representations: selected.representations,
							width: selected.width || 0,
							height: selected.height || 0,
							poster: selected.poster || null,
							sourceId:
								selected.sourceId ||
								selected.containerId ||
								"capture",
							shortcode: selected.shortcode || "",
						},
					],
					rootMeta: selected.username
						? {
								user: { username: selected.username },
								code: selected.shortcode || undefined,
							}
						: null,
				}) || null
			);
		},

		async resolveMainVideo(scope, pageRef) {
			if (!pageRef?.id) return null;
			try {
				// First use captured API/GraphQL JSON only when it identifies the exact story
				// (or at least the same story owner). This avoids grabbing a preloaded neighbour.
				const captured = await this.resolveCapturedVideo(
					scope,
					pageRef,
					{ allowLoose: false, includeNetwork: false },
				);
				if (
					captured?.entity?.items?.some(
						(item) => item.kind === "video",
					)
				)
					return captured;

				let activeDomSource = "";
				let activeKind = "";
				if (scope?.querySelectorAll) {
					const media = Array.from(
						scope.querySelectorAll("video, img") || [],
					)
						.filter((element) => {
							try {
								const rect = element.getBoundingClientRect?.();
								return (
									!rect ||
									(rect.width || 0) * (rect.height || 0) >=
										10000
								);
							} catch (_) {
								return true;
							}
						})
						.sort((a, b) => {
							if (a.tagName === "VIDEO" && b.tagName !== "VIDEO")
								return -1;
							if (b.tagName === "VIDEO" && a.tagName !== "VIDEO")
								return 1;
							try {
								const ar = a.getBoundingClientRect?.();
								const br = b.getBoundingClientRect?.();
								return (
									(br?.width || 0) * (br?.height || 0) -
									(ar?.width || 0) * (ar?.height || 0)
								);
							} catch (_) {
								return 0;
							}
						});
					const active = media[0];
					if (active) {
						activeDomSource = String(
							active.currentSrc ||
								active.src ||
								active.getAttribute?.("src") ||
								"",
						).slice(0, 4096);
						activeKind =
							active.tagName === "VIDEO"
								? "video"
								: active.tagName === "IMG"
									? "image"
									: "";
					}
				}
				const hints = this.scopeMediaHints(scope);

				const main = await this.resolveMain(scope, pageRef, {
					activeDomSource,
					activeKind,
					hints,
					mustHaveVideo: true,
				});
				if (main) return main;

				// Last resort: use the freshest intercepted CDN request (including MediaSource
				// byte-range traffic). This is intentionally after the exact-id resolvers.
				return await this.resolveCapturedVideo(scope, pageRef, {
					allowLoose: true,
					includeNetwork: true,
				});
			} catch (_) {
				return null;
			}
		},

		async resolveArticle(article, force = false) {
			if (
				!article?.isConnected &&
				typeof article?.isConnected === "boolean"
			)
				return null;
			const pageRef = mediaApi.findPageRefInScope(article, location.href);
			if (!pageRef) return null;
			const key = `${pageRef.surface}:${pageRef.id}`;
			const signature = mediaApi.scopeSignature(article);
			let state = cardStates.get(article);
			if (!state || state.key !== key) {
				state = {
					key,
					pageRef,
					entity: null,
					bindings: [],
					signature: "",
					resolvePromise: null,
					lastResolveAt: 0,
					expectedCount: 0,
				};
				cardStates.set(article, state);
				trackedCards.add(article);
			}
			if (!force && state.resolvePromise) return state.resolvePromise;
			if (!force && state.entity && state.signature === signature) {
				this.mountArticleUi(article, state);
				return state;
			}
			state.lastResolveAt = Date.now();
			state.signature = signature;
			state.resolvePromise = Promise.resolve()
				.then(async () => {
					let result = mediaApi.resolveScope(
						document,
						article,
						pageRef,
						{ allowMetaFallback: false },
					);
					const expectedCount = Number(
						mediaApi.carouselExpectedCount?.(article) || 0,
					);
					state.expectedCount = expectedCount;

					// Instagram only mounts the current and next carousel slides in the DOM. If the
					// dot indicator says there are more items, recover the exact full post from the
					// captured API payload first, then React/Fiber state. Never call a 2-item DOM
					// window a complete 5-item publication.
					if (
						["post", "reel"].includes(pageRef.surface) &&
						expectedCount >
							Number(result?.entity?.items?.length || 0)
					) {
						const captured = await this.resolveCapturedCollection(
							article,
							pageRef,
							expectedCount,
						);
						if (
							captured?.entity?.items?.length >
							Number(result?.entity?.items?.length || 0)
						)
							result = captured;
						if (
							Number(result?.entity?.items?.length || 0) <
							expectedCount
						) {
							const mainEntity = await this.resolveMain(
								article,
								pageRef,
							);
							if (
								mainEntity?.entity?.items?.length >
								Number(result?.entity?.items?.length || 0)
							)
								result = mainEntity;
						}
					}

					if (
						!result?.entity ||
						this.needsMainVideoResolution(article, result)
					) {
						const mainResult = await this.resolveMainVideo(
							article,
							pageRef,
						);
						if (
							mainResult?.entity &&
							mainResult.entity.items.length >=
								Number(result?.entity?.items?.length || 0)
						)
							result = mainResult;
					}
					return result;
				})
				.then((result) => {
					state.entity = result?.entity || null;
					state.bindings = result?.bindings || [];
					state.pageRef = result?.pageRef || pageRef;
					this.mountArticleUi(article, state);
					return state;
				})
				.catch(() => state)
				.finally(() => {
					state.resolvePromise = null;
				});
			return state.resolvePromise;
		},

		mediaHost(element, article) {
			if (!element) return null;
			let node = element.parentElement || null;
			if (node?.tagName === "PICTURE") node = node.parentElement;
			let best = node;
			for (
				let i = 0;
				node && node !== article && i < 5;
				i++, node = node.parentElement
			) {
				try {
					const rect = node.getBoundingClientRect?.();
					if (rect && rect.width >= 180 && rect.height >= 180) {
						best = node;
						break;
					}
				} catch (_) {}
			}
			return best;
		},

		findToolbarTarget(article) {
			let saveSvg = article?.querySelector?.(
				'svg[aria-label="Сохранить"], svg[aria-label="Save"], svg[aria-label="Сохранено"], svg[aria-label="Saved"], svg[aria-label="Удалить"], svg[aria-label="Remove"], svg[aria-label*="сохранен" i], svg[aria-label*="Сохранен" i], svg[aria-label*="saved" i], svg[aria-label*="Saved" i]',
			);
			if (!saveSvg && article?.querySelectorAll) {
				const svgs = article.querySelectorAll("svg");
				for (const s of svgs) {
					const poly =
						s.querySelector?.("polygon") ||
						(s.tagName === "POLYGON" ? s : null);
					const path =
						s.querySelector?.("path") ||
						(s.tagName === "PATH" ? s : null);
					const pts = poly?.getAttribute?.("points") || "";
					const d = path?.getAttribute?.("d") || "";
					if (
						pts.includes("20 21 12 13.44") ||
						d.includes("12 14.815") ||
						(d.startsWith("M20 22") &&
							d.includes("1 1-1h16a1 1 0 0 1 1 1v18"))
					) {
						saveSvg = s;
						break;
					}
				}
			}
			if (!saveSvg) return null;
			const section = saveSvg.closest?.("section");
			if (!section) return null;
			let cell = saveSvg;
			while (cell.parentElement && cell.parentElement !== section)
				cell = cell.parentElement;
			return cell.parentElement === section
				? { section, saveCell: cell }
				: null;
		},

		mountToolbarButton(article, state) {
			const target = this.findToolbarTarget(article);
			if (!target || !state.entity?.items?.length) return;
			target.saveCell.classList?.add("instagram-save-group");
			let slot = target.saveCell.querySelector?.(
				":scope > .instagram-toolbar-slot",
			);
			if (!slot) {
				slot = document.createElement("div");
				slot.className = "instagram-ui instagram-toolbar-slot";
				target.saveCell.insertBefore(
					slot,
					target.saveCell.firstChild || null,
				);
			}
			let button = slot.querySelector?.(".instagram-toolbar-button");
			if (!button) {
				button = core.createActionButton({
					className: "instagram-toolbar-button",
					html: DOWNLOAD_SVG,
					onClick: async () => {
						try {
							const fresh = await this.resolveArticle(
								article,
								true,
							);
							if (!fresh?.entity?.items?.length)
								throw new Error(
									"Instagram пока не отдал файлы этой карточки",
								);
							const expected = Number(
								fresh.expectedCount ||
									mediaApi.carouselExpectedCount?.(article) ||
									0,
							);
							if (expected > fresh.entity.items.length)
								throw new Error(
									"Instagram пока отдал " +
										fresh.entity.items.length +
										" из " +
										expected +
										" файлов карусели — откройте следующий слайд и повторите",
								);
							await this.enqueueEntity(
								fresh.entity,
								fresh.entity.items,
							);
						} catch (error) {
							this.showToast(error?.message || "Ошибка загрузки");
						}
					},
				});
				slot.appendChild(button);
			}
			button.dataset.entityId = state.entity.id;
			const expected = Number(
				state.expectedCount ||
					mediaApi.carouselExpectedCount?.(article) ||
					0,
			);
			const found = state.entity.items.length;
			const label =
				expected > found
					? "Скачать публикацию — найдено " +
						found +
						" из " +
						expected
					: found > 1
						? "Скачать всю публикацию (" + found + ")"
						: "Скачать публикацию";
			button.setAttribute("aria-label", label);
			button.title = label;
		},

		mountArticleUi(article, state) {
			if (!article || !state.entity) return;
			this.mountToolbarButton(article, state);
			const live = new Set((state.bindings || []).map((b) => b.itemId));
			for (const old of Array.from(
				article.querySelectorAll?.(".instagram-item-button") || [],
			)) {
				if (!live.has(old.dataset.itemId)) old.remove();
			}
			for (const binding of state.bindings || []) {
				const host = this.mediaHost(binding.element, article);
				if (!host || !binding.itemId) continue;
				host.classList?.add("instagram-media-host");
				let button = Array.from(host.children || []).find(
					(child) =>
						child.classList?.contains("instagram-item-button") &&
						child.dataset.itemId === binding.itemId,
				);
				if (!button) {
					button = core.createActionButton({
						className: "instagram-ui instagram-item-button",
						html: DOWNLOAD_SVG,
						onClick: async () => {
							try {
								const fresh = await this.resolveArticle(
									article,
									true,
								);
								const item = fresh?.entity?.items?.find(
									(x) => x.id === button.dataset.itemId,
								);
								if (!item)
									throw new Error(
										"Слайд изменился — нажмите ещё раз",
									);
								await this.enqueueItem(fresh.entity, item);
								this.showToast(
									item.kind === "video"
										? "Видео добавлено в загрузки"
										: "Фото добавлено в загрузки",
								);
							} catch (error) {
								this.showToast(
									error?.message || "Ошибка загрузки",
								);
							}
						},
					});
					host.appendChild(button);
				}
				if (
					binding.kind === "video" ||
					binding.element?.tagName === "VIDEO"
				) {
					this.mountVideoControls(binding.element, host);
				}
				button.dataset.itemId = binding.itemId;
				const label =
					binding.kind === "video" ? "Скачать видео" : "Скачать фото";
				button.setAttribute("aria-label", label);
				button.title = label;
			}
		},

		formatVideoTime(sec) {
			if (!sec || isNaN(sec) || sec < 0) return "0:00";
			const t = Math.floor(sec),
				h = Math.floor(t / 3600),
				m = Math.floor((t % 3600) / 60),
				s = t % 60;
			const ss = s < 10 ? "0" + s : s;
			return h > 0
				? h + ":" + (m < 10 ? "0" + m : m) + ":" + ss
				: m + ":" + ss;
		},

		hideNativeSoundButton(video, host) {
			const selector =
				'[aria-label*="громкост" i], [aria-label*="volume" i], [aria-label*="Аудио" i], [aria-label*="Audio" i]';
			const findNative = (root) => {
				const matches = root?.querySelectorAll
					? Array.from(root.querySelectorAll(selector))
					: [root?.querySelector?.(selector)];
				return matches.find((node) => node && !node.closest?.(".instagram-ui"));
			};
			const soundEl = findNative(host) || findNative(host.parentElement) ||
				findNative(video.closest?.('article, [role="presentation"]'));
			if (!soundEl) return;
			const nativeControl = soundEl.getAttribute?.("role") === "slider"
				? soundEl
				: soundEl.closest?.('[role="button"]') || soundEl;
			nativeControl.classList?.add("instagram-native-sound-hidden");
		},

		mountVideoControls(video, host) {
			if (!video || !host) return;
			if (this.getPageRef()?.surface === "story") return;

			let effectiveHost = host;
			const overlay =
				host.querySelector?.(
					'[data-instancekey], [aria-label="Video player"]',
				) ||
				host.parentElement?.querySelector?.(
					'[data-instancekey], [aria-label="Video player"]',
				) ||
				host.parentElement?.parentElement?.querySelector?.(
					'[data-instancekey], [aria-label="Video player"]',
				) ||
				video
					.closest?.('[class*="x13t61ll"]')
					?.querySelector?.(
						'[data-instancekey], [aria-label="Video player"]',
					) ||
				video
					.closest?.('article, [role="presentation"]')
					?.querySelector?.(
						'[data-instancekey], [aria-label="Video player"]',
					);
			if (overlay && (overlay.nodeType === 1 || overlay.tagName)) {
				const playerRole =
					overlay.getAttribute?.("aria-label") === "Video player"
						? overlay
						: overlay.querySelector?.(
								'[aria-label="Video player"]',
							) || overlay;
				effectiveHost = playerRole;
			}
			this.hideNativeSoundButton(video, effectiveHost);

			let controls =
				Array.from(effectiveHost.children || []).find((c) =>
					c.classList?.contains?.("instagram-video-controls"),
				) ||
				Array.from(host.children || []).find((c) =>
					c.classList?.contains?.("instagram-video-controls"),
				) ||
				host.querySelector?.(".instagram-video-controls") ||
				effectiveHost.querySelector?.(".instagram-video-controls");
			if (controls && controls._boundVideo === video) {
				if (controls.parentElement !== effectiveHost)
					effectiveHost.appendChild(controls);
				controls._bindActivity?.(host, effectiveHost);
				if (controls._updateUi) controls._updateUi();
				return;
			}
			if (controls) {
				if (controls._cleanupActivity) controls._cleanupActivity();
				if (typeof controls.remove === "function") controls.remove();
				else if (controls.parentElement?.removeChild)
					controls.parentElement.removeChild(controls);
			}

			controls = document.createElement("div");
			controls.className =
				"instagram-ui instagram-video-controls instagram-controls-active";
			controls._boundVideo = video;

			let isSeeking = false;
			let scrubPointerActive = false;
			let resumeAfterScrub = false;
			let scrubSound = null;
			let soundActionVersion = 0;
			let scrubGeneration = 0;
			let hideTimer = null;
			let pointerInsideVideo = false;
			// Feed controls can sit inside a draggable Reel link. Its dragstart targets
			// the link, so capture the initial pointer target before slider handlers run.
			let pointerStartedOnControls = false;
			const trackControlPointer = (e) => {
				pointerStartedOnControls = controls.contains?.(e.target) || false;
			};
			const preventLinkDrag = (e) => {
				const enclosingLink = controls.closest?.("a[href]");
				if (!pointerStartedOnControls || !enclosingLink?.contains?.(e.target))
					return;
				e?.preventDefault?.();
				stopAll(e);
			};
			const endControlPointer = () => {
				pointerStartedOnControls = false;
			};
			// Feed controls live inside Instagram's Reel link. Stopping propagation
			// does not cancel the link's default click navigation.
			controls.addEventListener("click", (e) => {
				if (controls.closest?.("a[href]")) e.preventDefault?.();
			}, true);
			addEvents(
				document,
				["pointerdown", "mousedown", "touchstart"],
				trackControlPointer,
				true,
			);
			document.addEventListener?.("dragstart", preventLinkDrag, true);
			addEvents(
				document,
				["pointerup", "mouseup", "touchend", "touchcancel"],
				endControlPointer,
				true,
			);

			const showControls = () => {
				controls.classList.remove("instagram-controls-hidden");
				controls.classList.add("instagram-controls-active");
				if (hideTimer) {
					clearTimeout(hideTimer);
					hideTimer = null;
				}
				if (!isSeeking) {
					hideTimer = setTimeout(() => {
						if (!isSeeking) {
							controls.classList.add("instagram-controls-hidden");
							controls.classList.remove(
								"instagram-controls-active",
							);
						}
					}, 2000);
				}
			};

			const hideControls = () => {
				if (hideTimer) {
					clearTimeout(hideTimer);
					hideTimer = null;
				}
				if (!isSeeking) {
					controls.classList.add("instagram-controls-hidden");
					controls.classList.remove("instagram-controls-active");
				}
			};

			controls._showControls = showControls;
			controls._hideControls = hideControls;
			let onFsChange = null;
			let onDocumentScrubEnd = null;
			let onVideoActivity = null;
			let onVideoLeave = null;
			let onDocumentLeave = null;
			let activityHosts = [];
			controls._cleanupActivity = () => {
				if (onDocumentScrubEnd)
					removeEvents(
						document,
						[
							"pointerup",
							"mouseup",
							"touchend",
							"pointercancel",
							"touchcancel",
						],
						onDocumentScrubEnd,
						true,
					);
				for (const activityHost of activityHosts) {
					removeEvents(
						activityHost,
						["pointermove", "mousemove", "pointerenter", "mouseenter"],
						onVideoActivity,
					);
					removeEvents(
						activityHost,
						["pointerleave", "mouseleave"],
						onVideoLeave,
					);
				}
				if (onDocumentLeave)
					document.removeEventListener?.("mouseleave", onDocumentLeave);
				if (typeof window !== "undefined")
					window.removeEventListener?.("blur", hideControls);
				removeEvents(
					document,
					["pointerdown", "mousedown", "touchstart"],
					trackControlPointer,
					true,
				);
				document.removeEventListener?.("dragstart", preventLinkDrag, true);
				removeEvents(
					document,
					["pointerup", "mouseup", "touchend", "touchcancel"],
					endControlPointer,
					true,
				);
				if (hideTimer) {
					clearTimeout(hideTimer);
					hideTimer = null;
				}
				if (
					onFsChange &&
					typeof document !== "undefined" &&
					typeof document.removeEventListener === "function"
				) {
					document.removeEventListener(
						"fullscreenchange",
						onFsChange,
					);
					document.removeEventListener(
						"webkitfullscreenchange",
						onFsChange,
					);
				}
			};

			const playBtn = document.createElement("button");
			playBtn.type = "button";
			playBtn.className = "instagram-ctrl-btn instagram-ctrl-play";
			playBtn.setAttribute("aria-label", "Воспроизведение");
			playBtn.title = "Воспроизведение / Пауза";
			playBtn.addEventListener("click", (e) => {
				e?.preventDefault?.();
				stopAll(e);
				if (video.paused) {
					if (typeof video.play === "function")
						video.play().catch?.(() => {});
				} else {
					if (typeof video.pause === "function") video.pause();
				}
				showControls();
			});

			const timeSpan = document.createElement("span");
			timeSpan.className = "instagram-ctrl-time";
			timeSpan.textContent = "0:00 / 0:00";

			const sliderWrap = document.createElement("div");
			sliderWrap.className = "instagram-ctrl-slider-wrap";

			const slider = document.createElement("input");
			slider.type = "range";
			slider.className = "instagram-ctrl-slider";
			slider.min = "0";
			slider.max = "100";
			slider.step = "0.1";
			slider.value = "0";
			slider.setAttribute("aria-label", "Перемотка видео");

			const updateSliderFill = (cur, dur) => {
				const pct =
					dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
				slider.style?.setProperty?.("--seek-pct", pct + "%");
			};

			const startScrub = (e) => {
				stopAll(e);
				if (!scrubPointerActive) {
					scrubPointerActive = true;
					scrubGeneration++;
					resumeAfterScrub = !video.paused;
					scrubSound = {
						volume: video.volume,
						muted: video.muted,
						version: soundActionVersion,
						generation: scrubGeneration,
					};
					if (resumeAfterScrub) video.pause?.();
				}
				isSeeking = true;
				pointerInsideVideo = true;
				showControls();
			};
			const endScrub = (e) => {
				if (e?.currentTarget === slider) stopAll(e);
				const val = Number(slider.value) || 0;
				try {
					video.currentTime = val;
				} catch (_) {}
				updateSliderFill(val, Number(video.duration) || 0);
				const shouldResume = scrubPointerActive && resumeAfterScrub;
				const soundToRestore = scrubSound;
				const restoreSound = () => {
					if (!soundToRestore || soundToRestore.version !== soundActionVersion ||
						soundToRestore.generation !== scrubGeneration) return;
					if (video.volume !== soundToRestore.volume) video.volume = soundToRestore.volume;
					if (video.muted !== soundToRestore.muted) video.muted = soundToRestore.muted;
				};
				scrubPointerActive = false;
				resumeAfterScrub = false;
				scrubSound = null;
				isSeeking = false;
				restoreSound();
				if (shouldResume && typeof video.play === "function") {
					try {
						Promise.resolve(video.play()).then(restoreSound, restoreSound);
					} catch (_) {
						restoreSound();
					}
				}
				if (pointerInsideVideo) showControls();
				else hideControls();
			};
			addEvents(slider, ["mousedown", "pointerdown"], startScrub);
			slider.addEventListener("touchstart", startScrub, {
				passive: true,
			});
			addEvents(
				slider,
				[
					"mouseup",
					"pointerup",
					"pointercancel",
					"touchend",
					"touchcancel",
					"change",
				],
				endScrub,
			);
			onDocumentScrubEnd = (e) => {
				if (scrubPointerActive) endScrub(e);
			};
			addEvents(
				document,
				["pointerup", "mouseup", "touchend", "pointercancel", "touchcancel"],
				onDocumentScrubEnd,
				true,
			);
			slider.addEventListener("input", (e) => {
				stopAll(e);
				isSeeking = true;
				showControls();
				const val = Number(slider.value) || 0;
				const dur = Number(video.duration) || 0;
				timeSpan.textContent =
					this.formatVideoTime(val) +
					" / " +
					this.formatVideoTime(dur);
				updateSliderFill(val, dur);
				try {
					video.currentTime = val;
				} catch (_) {}
			});

			sliderWrap.appendChild(slider);

			const volumeWrap = document.createElement("div");
			volumeWrap.className = "instagram-ctrl-volume-wrap";
			const volumeBtn = document.createElement("button");
			volumeBtn.type = "button";
			volumeBtn.className = "instagram-ctrl-btn instagram-ctrl-volume";
			volumeBtn.title = "Включить / выключить звук";
			const volumeSlider = document.createElement("input");
			volumeSlider.type = "range";
			volumeSlider.className = "instagram-ctrl-volume-slider";
			volumeSlider.min = "0";
			volumeSlider.max = "1";
			volumeSlider.step = "0.05";
			volumeSlider.setAttribute("aria-label", "Громкость");
			const updateVolumeUi = () => {
				const level = Number.isFinite(Number(video.volume))
					? Math.min(1, Math.max(0, Number(video.volume))) : 1;
				const muted = Boolean(video.muted) || level === 0;
				volumeBtn.setAttribute("aria-label", muted ? "Включить звук" : "Выключить звук");
				volumeBtn.setAttribute("aria-pressed", String(muted));
				volumeBtn.innerHTML = muted
					? '<svg viewBox="0 0 24 24" class="instagram-ctrl-icon" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3zm13 1 4 4m0-4-4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
					: '<svg viewBox="0 0 24 24" class="instagram-ctrl-icon" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
				volumeSlider.value = String(muted ? 0 : level);
				volumeSlider.style?.setProperty?.("--volume-pct", (muted ? 0 : level * 100) + "%");
			};
			volumeBtn.addEventListener("click", (e) => {
				e?.preventDefault?.();
				stopAll(e);
				soundActionVersion++;
				const turnOn = video.muted || Number(video.volume) === 0;
				video.volume = turnOn ? 1 : 0;
				video.muted = !turnOn;
				updateVolumeUi();
				showControls();
			});
			volumeSlider.addEventListener("input", (e) => {
				stopAll(e);
				soundActionVersion++;
				const level = Math.min(1, Math.max(0, Number(volumeSlider.value) || 0));
				video.volume = level;
				video.muted = level === 0;
				updateVolumeUi();
				showControls();
			});
			volumeWrap.appendChild(volumeBtn);
			volumeWrap.appendChild(volumeSlider);

			const isCurrentlyFullscreen = () =>
				Boolean(
					typeof document !== "undefined" &&
					(document.fullscreenElement ||
						document.webkitFullscreenElement ||
						document.mozFullScreenElement ||
						document.msFullscreenElement),
				);

			const fsBtn = document.createElement("button");
			fsBtn.type = "button";
			fsBtn.className = "instagram-ctrl-btn instagram-ctrl-fs";
			fsBtn.setAttribute("aria-label", "Во весь экран");
			fsBtn.title = "Во весь экран";
			fsBtn.addEventListener("click", (e) => {
				e?.preventDefault?.();
				stopAll(e);
				if (isCurrentlyFullscreen()) {
					if (typeof document.exitFullscreen === "function") {
						document.exitFullscreen().catch?.(() => {});
					} else if (
						typeof document.webkitExitFullscreen === "function"
					) {
						document.webkitExitFullscreen();
					}
				} else {
					const liveVideo = controls._boundVideo || video;
					const liveHost =
						liveVideo?.closest?.(".instagram-media-host") ||
						(host?.classList?.contains?.("instagram-media-host")
							? host
							: null) ||
						host ||
						liveVideo?.parentElement;
					let fullscreenHost = liveHost;
					if (!fullscreenHost?.contains?.(controls)) {
						for (let ancestor = liveVideo?.parentElement;
							ancestor && ancestor !== document.body &&
							ancestor !== document.documentElement;
							ancestor = ancestor.parentElement) {
							if (ancestor.contains?.(liveVideo) &&
								ancestor.contains?.(controls)) {
								fullscreenHost = ancestor;
								break;
							}
						}
					}
					if (fullscreenHost?.contains?.(liveVideo) &&
						fullscreenHost?.contains?.(controls))
						fullscreenHost.classList?.add("instagram-fullscreen-host");
					let liveEffective = liveHost;
					if (liveHost) {
						const overlay =
							liveHost.querySelector?.(
								'[data-instancekey], [aria-label="Video player"]',
							) ||
							liveHost.parentElement?.querySelector?.(
								'[data-instancekey], [aria-label="Video player"]',
							);
						if (overlay && overlay.isConnected) {
							const playerRole =
								overlay.getAttribute?.("aria-label") ===
								"Video player"
									? overlay
									: overlay.querySelector?.(
											'[aria-label="Video player"]',
										) || overlay;
							if (playerRole?.isConnected)
								liveEffective = playerRole;
						}
					}

					const target =
						fullscreenHost?.isConnected &&
						fullscreenHost?.contains?.(liveVideo) &&
						fullscreenHost?.contains?.(controls) &&
						typeof fullscreenHost.requestFullscreen === "function"
						? fullscreenHost
						: liveHost?.isConnected &&
						liveHost?.contains?.(liveVideo) &&
						typeof liveHost.requestFullscreen === "function"
							? liveHost
							: liveEffective?.isConnected &&
								  liveEffective?.contains?.(liveVideo) &&
								  typeof liveEffective.requestFullscreen ===
										"function"
								? liveEffective
								: effectiveHost?.isConnected &&
									  effectiveHost?.contains?.(liveVideo) &&
									  typeof effectiveHost.requestFullscreen ===
											"function"
									? effectiveHost
									: host?.isConnected &&
										  host?.contains?.(liveVideo) &&
										  typeof host.requestFullscreen ===
												"function"
										? host
										: liveVideo;

					const req = (el) => {
						if (!el) return Promise.reject(new Error("no target"));
						if (typeof el.requestFullscreen === "function")
							return Promise.resolve(el.requestFullscreen());
						if (typeof el.webkitRequestFullscreen === "function")
							return Promise.resolve(
								el.webkitRequestFullscreen(),
							);
						if (typeof el.webkitEnterFullscreen === "function")
							return Promise.resolve(el.webkitEnterFullscreen());
						return Promise.reject(new Error("unsupported"));
					};

					// Fullscreen requires transient user activation. Invoke it in the click
					// handler, before any promise callback can lose that activation.
					try {
						const result = req(target);
						result.catch(() => {});
					} catch (_) {}
				}
				showControls();
			});

			// Stop event propagation across all controls
			const stopEvs = [
				"click",
				"mousedown",
				"pointerdown",
				"mouseup",
				"pointerup",
				"touchstart",
				"touchend",
			];
			[controls, playBtn, sliderWrap, slider, volumeWrap, volumeBtn, volumeSlider, fsBtn].forEach((el) =>
				addEvents(el, stopEvs, stopAll),
			);

			controls.appendChild(playBtn);
			controls.appendChild(timeSpan);
			controls.appendChild(sliderWrap);
			controls.appendChild(volumeWrap);
			controls.appendChild(fsBtn);

			const updateUi = () => {
				const cur = Number(video.currentTime) || 0;
				const dur = Number(video.duration) || 0;
				if (dur > 0 && isFinite(dur)) {
					slider.max = String(dur);
					slider.disabled = false;
				} else {
					slider.disabled = true;
				}
				if (!isSeeking) {
					slider.value = String(cur);
					updateSliderFill(cur, dur);
				}
				timeSpan.textContent =
					this.formatVideoTime(cur) +
					" / " +
					this.formatVideoTime(dur);
				const isPaused = Boolean(video.paused);
				playBtn.innerHTML = isPaused
					? '<svg viewBox="0 0 24 24" class="instagram-ctrl-icon" aria-hidden="true"><polygon points="6,4 20,12 6,20" fill="currentColor"/></svg>'
					: '<svg viewBox="0 0 24 24" class="instagram-ctrl-icon" aria-hidden="true"><rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/></svg>';
				playBtn.setAttribute(
					"aria-label",
					isPaused ? "Воспроизведение" : "Пауза",
				);
				updateVolumeUi();

				const isFs = isCurrentlyFullscreen();
				fsBtn.innerHTML = isFs
					? '<svg viewBox="0 0 24 24" class="instagram-ctrl-icon" aria-hidden="true"><path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" fill="currentColor"/></svg>'
					: '<svg viewBox="0 0 24 24" class="instagram-ctrl-icon" aria-hidden="true"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" fill="currentColor"/></svg>';
			};

			controls._updateUi = updateUi;
			updateUi();

			onFsChange = () => {
				updateUi();
				showControls();
			};
			if (
				typeof document !== "undefined" &&
				typeof document.addEventListener === "function"
			) {
				document.addEventListener("fullscreenchange", onFsChange);
				document.addEventListener("webkitfullscreenchange", onFsChange);
			}

			if (typeof video.addEventListener === "function") {
				["timeupdate", "durationchange", "loadedmetadata"].forEach(
					(ev) => video.addEventListener(ev, updateUi),
				);
				["play", "pause", "ended"].forEach((ev) =>
					video.addEventListener(ev, () => {
						if (ev === "play" && scrubPointerActive) video.pause?.();
						updateUi();
						if (pointerInsideVideo || isSeeking) showControls();
					}),
				);
				video.addEventListener("volumechange", updateVolumeUi);
			}

			const showEvs = [
				"pointermove",
				"mousemove",
				"pointerenter",
				"mouseenter",
			];
			const hideEvs = ["pointerleave", "mouseleave"];
			onVideoActivity = () => {
				pointerInsideVideo = true;
				showControls();
			};
			onVideoLeave = (e) => {
				const next = e?.relatedTarget || e?.toElement;
				if (
					next &&
					activityHosts.some((activityHost) => activityHost.contains?.(next))
				)
					return;
				pointerInsideVideo = false;
				hideControls();
			};
			controls._bindActivity = (nextHost, nextEffectiveHost) => {
				const nextHosts = Array.from(
					new Set([nextHost, nextEffectiveHost]),
				).filter(Boolean);
				if (
					nextHosts.length === activityHosts.length &&
					nextHosts.every((entry, index) => entry === activityHosts[index])
				)
					return;
				for (const activityHost of activityHosts) {
					removeEvents(activityHost, showEvs, onVideoActivity);
					removeEvents(activityHost, hideEvs, onVideoLeave);
				}
				activityHosts = nextHosts;
				for (const activityHost of activityHosts) {
					addEvents(activityHost, showEvs, onVideoActivity);
					addEvents(activityHost, hideEvs, onVideoLeave);
				}
			};
			controls._bindActivity(host, effectiveHost);

			if (
				typeof document !== "undefined" &&
				typeof document.addEventListener === "function"
			) {
				onDocumentLeave = (e) => {
					if (!e?.relatedTarget && !e?.toElement) {
						pointerInsideVideo = false;
						hideControls();
					}
				};
				document.addEventListener("mouseleave", onDocumentLeave);
			}
			if (
				typeof window !== "undefined" &&
				typeof window.addEventListener === "function"
			) {
				window.addEventListener("blur", hideControls);
			}

			effectiveHost.appendChild(controls);
			showControls();
		},

		syncVideoControls() {
			if (this.getPageRef()?.surface === "story") return;
			const videos = Array.from(
				document.querySelectorAll?.("video") || [],
			);
			for (const video of videos) {
				try {
					if (
						video.closest?.(
							'[role="presentation"], [class*="story"], [class*="Story"]',
						)
					)
						continue;
					const rect = video.getBoundingClientRect?.();
					if (rect && (rect.width < 120 || rect.height < 120))
						continue;
					const host =
						this.mediaHost(video, document.body) ||
						video.parentElement;
					if (!host) continue;
					host.classList?.add("instagram-media-host");
					this.mountVideoControls(video, host);
				} catch (_) {}
			}
		},

		storyScopeFromNode(node) {
			for (
				let current = node, depth = 0;
				current && depth < 14;
				current = current.parentElement, depth++
			) {
				if (!current.querySelectorAll) continue;
				const media = Array.from(
					current.querySelectorAll("video, img") || [],
				).filter((element) => {
					try {
						const rect = element.getBoundingClientRect?.();
						return (
							rect &&
							rect.width >= 180 &&
							rect.height >= 260 &&
							(rect.width || 0) * (rect.height || 0) >= 80000
						);
					} catch (_) {
						return false;
					}
				});
				if (!media.length) continue;
				try {
					const rect = current.getBoundingClientRect?.();
					if (
						rect &&
						rect.width >= 240 &&
						rect.height >= 320 &&
						rect.width <= 950
					)
						return current;
				} catch (_) {}
			}
			return (
				mediaApi.storyViewerScope?.(document) ||
				document.body ||
				document.documentElement
			);
		},

		findStoryToolbarTarget() {
			// Image stories do not always render the volume slider. The menu button, however,
			// belongs to the active story header. Start from it so we never fall back to
			// one of Instagram's small neighbour/preview cards.
			const menuSelectors = [
				'svg[aria-label="Меню"]',
				'svg[aria-label="Menu"]',
				'svg[aria-label="More"]',
				'svg[aria-label="More options"]',
				'svg[aria-label="Дополнительно"]',
			].join(", ");
			const targets = [];
			for (const menuSvg of Array.from(
				document.querySelectorAll?.(menuSelectors) || [],
			)) {
				const menuButton =
					menuSvg.closest?.('[role="button"]') ||
					menuSvg.parentElement;
				if (!menuButton) continue;
				for (
					let row = menuButton.parentElement, depth = 0;
					row && depth < 5;
					row = row.parentElement, depth++
				) {
					const scope = this.storyScopeFromNode(row);
					if (!scope || !(scope === row || scope.contains?.(row)))
						continue;
					let scopeRect = null;
					let rowRect = null;
					try {
						scopeRect = scope.getBoundingClientRect?.() || null;
						rowRect = row.getBoundingClientRect?.() || null;
					} catch (_) {}
					if (
						!scopeRect ||
						scopeRect.width < 240 ||
						scopeRect.height < 320 ||
						scopeRect.width > 950
					)
						continue;
					// Header controls must live near the top of the full-size active card.
					if (
						rowRect &&
						rowRect.top >
							scopeRect.top +
								Math.max(170, scopeRect.height * 0.38)
					)
						continue;
					const mediaArea = Array.from(
						scope.querySelectorAll?.("video, img") || [],
					).reduce((best, element) => {
						try {
							const rect = element.getBoundingClientRect?.();
							const area =
								rect && rect.width >= 240 && rect.height >= 320
									? rect.width * rect.height
									: 0;
							return Math.max(best, area);
						} catch (_) {
							return best;
						}
					}, 0);
					if (mediaArea < 80000) continue;
					const viewportWidth = Number(
						globalThis.innerWidth ||
							document.documentElement?.clientWidth ||
							0,
					);
					const centerDistance =
						viewportWidth > 0
							? Math.abs(
									scopeRect.left +
										scopeRect.width / 2 -
										viewportWidth / 2,
								)
							: 0;
					const score =
						mediaArea -
						centerDistance * Math.max(200, scopeRect.height);
					targets.push({ row, menuButton, scope, score });
					break;
				}
			}
			if (targets.length)
				return targets.sort((a, b) => b.score - a.score)[0];

			const sliders = Array.from(
				document.querySelectorAll?.(
					'[role="slider"][aria-label="Регулировать громкость"], [role="slider"][aria-label="Adjust volume"], [role="slider"][aria-valuemax="100"]',
				) || [],
			);
			for (const volume of sliders) {
				for (
					let row = volume.parentElement, depth = 0;
					row && depth < 7;
					row = row.parentElement, depth++
				) {
					const menuSvg = row.querySelector?.(menuSelectors);
					if (!menuSvg) continue;
					const menuButton =
						menuSvg.closest?.('[role="button"]') ||
						menuSvg.parentElement;
					if (!menuButton) continue;
					const scope = this.storyScopeFromNode(row);
					if (!scope || !(scope === row || scope.contains?.(row)))
						continue;
					return { row, menuButton, scope };
				}
			}
			return null;
		},

		storyVisibleItemId(bindings = this.bindings) {
			return (
				bindings
					?.slice?.()
					.sort(
						(a, b) => (b.visibleArea || 0) - (a.visibleArea || 0),
					)[0]?.itemId || null
			);
		},

		async resolveStoryScope(scope) {
			const pageRef = mediaApi.parsePageRef(
				globalThis.location?.href || "",
			);
			if (pageRef?.surface !== "story")
				return { pageRef, entity: null, bindings: [] };
			const storyScope =
				scope || mediaApi.storyViewerScope?.(document) || document.body;
			const activeItemIndex = mediaApi.storyActiveIndex?.(storyScope);
			if (activeItemIndex != null)
				pageRef.activeItemIndex = activeItemIndex;
			let result = mediaApi.resolveScope(document, storyScope, pageRef, {
				allowMetaFallback: false,
			});
			if (
				!result?.entity ||
				this.needsMainVideoResolution(storyScope, result)
			) {
				const mainResult = await this.resolveMainVideo(
					storyScope,
					pageRef,
				);
				if (mainResult?.entity) result = mainResult;
			}
			this.pageKey = `${pageRef.surface}:${pageRef.id}`;
			this.lastResolveAt = Date.now();
			this.storySignature =
				mediaApi.scopeSignature?.(storyScope, pageRef) ||
				this.storySignature;
			this.entity = result?.entity || null;
			this.bindings = result?.bindings || [];
			return result || { pageRef, entity: null, bindings: [] };
		},

		async downloadStoryFromScope(scope, preferredItemId = null) {
			// Always resolve the live story first. Story rails reuse DOM nodes while the
			// neighbouring previews move, so a cached item id may belong to another card.
			const cachedEntity = this.entity;
			const cachedVisibleId = this.storyVisibleItemId(this.bindings);
			const cachedItem =
				cachedEntity?.items?.find(
					(item) => item.id === cachedVisibleId,
				) ||
				cachedEntity?.items?.[0] ||
				null;
			const liveScope =
				scope ||
				this.findStoryToolbarTarget()?.scope ||
				mediaApi.storyViewerScope?.(document) ||
				document.body;
			const result = await this.resolveStoryScope(liveScope);
			let entity = result?.entity || this.entity;
			const visibleId = this.storyVisibleItemId(
				result?.bindings || this.bindings,
			);
			let item = visibleId
				? entity?.items?.find(
						(candidate) => candidate.id === visibleId,
					) || null
				: null;
			if (!item && preferredItemId)
				item =
					entity?.items?.find(
						(candidate) => candidate.id === preferredItemId,
					) || null;
			if (!item) item = entity?.items?.[0] || null;
			if ((!entity || !item) && cachedEntity && cachedItem) {
				entity = cachedEntity;
				item = cachedItem;
			}
			if (!entity || !item)
				throw new Error("Instagram пока не отдал текущую историю");
			const response = await this.enqueueItem(entity, item);
			this.showToast(
				item.kind === "video"
					? "Видео истории добавлено в загрузки"
					: "Фото истории добавлено в загрузки",
			);
			return response;
		},

		mountStoryToolbarButton() {
			const pageRef = this.getPageRef();
			if (pageRef?.surface !== "story") return null;
			const target = this.findStoryToolbarTarget();
			if (!target) return null;
			const menuCell = target.menuButton?.parentElement;
			const controlsRow = menuCell?.parentElement;
			const hasOtherControl = (parent, excluded) =>
				Array.from(parent?.children || []).some(
					(child) => child !== excluded && child.getAttribute?.("role") === "button",
				);
			const useOuterRow =
				controlsRow &&
				!hasOtherControl(menuCell, target.menuButton) &&
				hasOtherControl(controlsRow, menuCell);
			const row = useOuterRow ? controlsRow : target.row;
			const before = useOuterRow ? menuCell : target.menuButton;

			for (const stale of Array.from(
				document.querySelectorAll?.(".instagram-story-slot") || [],
			)) {
				stale.remove();
			}
			for (const stale of Array.from(
				document.querySelectorAll?.(".instagram-story-toolbar-button") || [],
			)) {
				if (stale.parentElement !== row) stale.remove();
			}
			removeAll(".instagram-story-fallback-button");

			let button = Array.from(row.children || []).find((child) =>
				child.classList?.contains("instagram-story-toolbar-button"),
			);
			if (!button) {
				button = core.createActionButton({
					className: "instagram-ui instagram-story-button instagram-story-toolbar-button",
					html: DOWNLOAD_SVG,
					ariaLabel: "Скачать историю",
					title: "Скачать историю",
					onClick: async () => {
						try {
							const liveTarget = this.findStoryToolbarTarget();
							const liveScope =
								liveTarget?.scope ||
								this.storyScopeFromNode(button) ||
								target.scope;
							await this.downloadStoryFromScope(liveScope, null);
						} catch (error) {
							this.showToast(
								error?.message || "Не удалось скачать историю",
							);
						}
					},
				});
			}
			const children = Array.from(row.children || []);
			if (children.indexOf(button) !== children.indexOf(before) - 1) {
				row.insertBefore(button, before || null);
			}
			delete button.dataset.itemId;
			return { ...target, row, button };
		},

		mountStoryFallbackButton(scope) {
			removeAll(".instagram-story-fallback-button");
			if (!scope || !this.entity) return;
			try {
				const rect = scope.getBoundingClientRect?.();
				if (
					!rect ||
					rect.width < 240 ||
					rect.height < 320 ||
					rect.width > 950
				)
					return;
			} catch (_) {
				return;
			}
			scope.classList?.add(
				"instagram-media-host",
				"instagram-story-active-host",
			);
			const button = core.createActionButton({
				className:
					"instagram-ui instagram-story-button instagram-story-fallback-button",
				html: DOWNLOAD_SVG,
				ariaLabel: "Скачать историю",
				title: "Скачать историю",
				onClick: async () => {
					try {
						await this.downloadStoryFromScope(scope, null);
					} catch (error) {
						this.showToast(
							error?.message || "Не удалось скачать историю",
						);
					}
				},
			});
			scope.appendChild(button);
		},

		findActiveReelScope() {
			const actionSvgSelector = buildAriaSelector(REEL_ACTION_LABELS, [
				"svg",
			]);
			const moreSvgSelector = buildAriaSelector(REEL_MORE_LABELS, [
				"svg",
			]);
			const findScope = (video, stopAt = null) => {
				let fallback = video.parentElement || video;
				for (
					let node = video.parentElement, depth = 0;
					node && node !== stopAt && depth < 18;
					node = node.parentElement, depth++
				) {
					fallback = node;
					if (
						node.querySelector?.(actionSvgSelector) &&
						node.querySelector?.(moreSvgSelector)
					)
						return node;
				}
				return fallback;
			};
			const dialog = document.querySelector?.('[role="dialog"]');
			if (dialog?.querySelector?.("video")) {
				const dialogVideos = Array.from(
					dialog.querySelectorAll("video"),
				).filter((v) => {
					try {
						const r = v.getBoundingClientRect?.();
						return !r || r.width * r.height >= 50000;
					} catch (_) {
						return true;
					}
				});
				if (dialogVideos.length)
					return findScope(dialogVideos[0], dialog.parentElement);
			}
			const videos = Array.from(
				document.querySelectorAll?.("video") || [],
			)
				.filter((video) => {
					try {
						const r = video.getBoundingClientRect?.();
						if (
							!r ||
							r.width < 220 ||
							r.height < 300 ||
							r.bottom <= 0 ||
							r.top >= (innerHeight || 10_000)
						)
							return false;
						return r.width * r.height >= 100000;
					} catch (_) {
						return false;
					}
				})
				.sort((a, b) => {
					try {
						const ar = a.getBoundingClientRect();
						const br = b.getBoundingClientRect();
						const vh =
							innerHeight ||
							document.documentElement?.clientHeight ||
							0;
						const aCenter = (ar.top + ar.bottom) / 2;
						const bCenter = (br.top + br.bottom) / 2;
						const aContainsCenter =
							ar.top <= vh / 2 && ar.bottom >= vh / 2;
						const bContainsCenter =
							br.top <= vh / 2 && br.bottom >= vh / 2;
						if (aContainsCenter !== bContainsCenter)
							return aContainsCenter ? -1 : 1;
						const centerDelta =
							Math.abs(aCenter - vh / 2) -
							Math.abs(bCenter - vh / 2);
						if (Math.abs(centerDelta) > 1) return centerDelta;
						return (
							Math.max(
								0,
								Math.min(br.bottom, vh) - Math.max(br.top, 0),
							) *
								br.width -
							Math.max(
								0,
								Math.min(ar.bottom, vh) - Math.max(ar.top, 0),
							) *
								ar.width
						);
					} catch (_) {
						return 0;
					}
				});
			return videos[0] ? findScope(videos[0]) : null;
		},

		findReelActionTarget(scope = this.findActiveReelScope()) {
			if (!scope?.querySelector) return null;
			const actionSelectors = buildAriaSelector(REEL_ACTION_LABELS);
			const moreSelectors = buildAriaSelector(REEL_MORE_LABELS);
			const saveEl = scope.querySelector(actionSelectors);
			const moreEl = scope.querySelector(moreSelectors);
			if (!saveEl || !moreEl) return null;
			const saveButton =
				saveEl.closest?.('[role="button"], button') ||
				saveEl.parentElement;
			const moreButton =
				moreEl.closest?.('[role="button"], button') ||
				moreEl.parentElement;
			if (!saveButton || !moreButton) return null;
			let container = moreButton.parentElement;
			for (
				let depth = 0;
				container && depth < 8;
				depth++, container = container.parentElement
			) {
				if (!container.contains?.(saveButton)) continue;
				let saveCell = saveButton;
				while (
					saveCell.parentElement &&
					saveCell.parentElement !== container
				)
					saveCell = saveCell.parentElement;
				let moreCell = moreButton;
				while (
					moreCell.parentElement &&
					moreCell.parentElement !== container
				)
					moreCell = moreCell.parentElement;
				if (
					saveCell.parentElement === container &&
					moreCell.parentElement === container
				) {
					return {
						scope,
						container,
						saveCell,
						moreCell,
						saveButton,
						moreButton,
					};
				}
			}
			return null;
		},

		getLiveReelContext(scope = this.findActiveReelScope()) {
			if (!scope) return null;
			const hints = this.scopeMediaHints(scope);
			const video = scope.querySelector?.("video") || null;
			const activeDomSource = String(
				video?.currentSrc ||
					video?.src ||
					video?.getAttribute?.("src") ||
					hints.activeDomSource ||
					"",
			);
			const shortcode = String(hints.shortcode || "");
			let mediaPk = "";
			for (const cacheId of hints.cacheIdentities || []) {
				if (cacheId) {
					mediaPk = cacheId;
					break;
				}
			}
			const posterKey = hints.posterKeys?.size
				? Array.from(hints.posterKeys)[0]
				: "";
			const key =
				shortcode ||
				mediaPk ||
				posterKey ||
				(activeDomSource ? `blob:${activeDomSource}` : "");
			return {
				scope,
				video,
				actionTarget: this.findReelActionTarget(scope),
				shortcode,
				mediaPk,
				posterKeys: hints.posterKeys,
				cacheIdentities: hints.cacheIdentities,
				activeDomSource,
				username: hints.username || "",
				hints,
				key,
			};
		},

		async resolveReelScope(
			scope = this.findActiveReelScope(),
			pageRef = this.getPageRef(),
			force = false,
		) {
			if (!scope) return null;
			const pageSurface = pageRef?.surface || "reels_feed";
			const isModalReel = Boolean(
				scope.closest?.('[role="dialog"]') ||
				this.findReelActionTarget(scope),
			);
			if (!["reel", "reels_feed"].includes(pageSurface) && !isModalReel)
				return null;

			let state = reelStates.get(scope);
			const liveContext = this.getLiveReelContext(scope);
			const currentKey = liveContext?.key || "";

			if (!state || state.key !== currentKey) {
				state = {
					scope,
					key: currentKey,
					revision: (state?.revision || 0) + 1,
					entity: null,
					bindings: [],
					selectedFormatId: null,
					resolvePromise: null,
					lastResolveAt: 0,
					status: "resolving",
				};
				reelStates.set(scope, state);
			}

			if (!force && state.entity && state.key === currentKey) {
				this.entity = state.entity;
				this.bindings = state.bindings;
				return state;
			}
			if (
				!force &&
				state.status === "error" &&
				state.key === currentKey &&
				Date.now() - (state.lastResolveAt || 0) < 3000
			) {
				return state;
			}
			if (!force && state.resolvePromise) return state.resolvePromise;

			const resolveRevision = ++state.revision;
			state.lastResolveAt = Date.now();
			state.status = "resolving";

			state.resolvePromise = (async () => {
				let result = null;

				// 1. Single /reel/<shortcode>/ URL exact resolution
				if (
					pageSurface === "reel" &&
					pageRef?.id &&
					pageRef.id !== "reels"
				) {
					result =
						mediaApi.resolveScope?.(document, scope, pageRef, {
							allowMetaFallback: false,
						}) || null;
				}

				// 2. Strict captured API/GraphQL JSON matching exact shortcode/mediaPk/cache/poster
				if (
					!result?.entity?.items?.some(
						(item) => item.kind === "video",
					)
				) {
					const hints =
						liveContext?.hints || this.scopeMediaHints(scope);
					result = await this.resolveCapturedVideo(scope, pageRef, {
						allowLoose: false,
						includeNetwork: false,
						hints,
					});
				}

				// 3. Exact MAIN React/Fiber resolver from the active video DOM element
				if (
					!result?.entity?.items?.some(
						(item) => item.kind === "video",
					)
				) {
					const effectiveId = String(
						liveContext?.shortcode ||
							(pageRef?.id !== "reels" ? pageRef?.id : "") ||
							liveContext?.mediaPk ||
							"reels",
					);
					const mainResult = await this.resolveMain(
						scope,
						{
							source: "instagram",
							surface: pageSurface,
							id: effectiveId,
							canonicalPageUrl: liveContext?.shortcode
								? `${location.origin}/reel/${liveContext.shortcode}/`
								: String(
										pageRef?.canonicalPageUrl ||
											`${location.origin}/reels/`,
									),
						},
						{
							activeDomSource: liveContext?.activeDomSource || "",
							activeKind: "video",
							hints: liveContext?.hints,
							mustHaveVideo: true,
						},
					);
					if (
						mainResult?.entity?.items?.some(
							(item) => item.kind === "video",
						)
					) {
						result = mainResult;
					}
				}

				// Discard stale result if user scrolled / transitioned to another Reel
				if (state.revision !== resolveRevision) {
					return state;
				}

				if (
					result?.entity?.items?.some((item) => item.kind === "video")
				) {
					const videoItem = result.entity.items.find(
						(item) => item.kind === "video",
					);
					const realShortcode = String(
						result.rootMeta?.code ||
							videoItem?.shortcode ||
							liveContext?.shortcode ||
							(pageSurface === "reel" && pageRef.id !== "reels"
								? pageRef.id
								: "") ||
							"",
					);
					const realPk = String(
						result.rootMeta?.pk ||
							videoItem?.sourceId ||
							liveContext?.mediaPk ||
							"",
					);
					const realId = realShortcode || realPk;

					if (realId && realId !== "reels") {
						result.entity.id = realId;
						if (realShortcode) {
							result.entity.pageUrl = `${location.origin}/reel/${realShortcode}/`;
						}
					}

					state.entity = result.entity;
					state.bindings = result.bindings || [];
					state.status = "ready";

					const chosenFormat = core.formatPlanner.select(videoItem, {
						quality: this.selectedQuality || this.defaultQuality,
					});
					state.selectedFormatId = chosenFormat?.id || null;

					if (this.findActiveReelScope() === scope) {
						this.entity = state.entity;
						this.bindings = state.bindings;
						this.selectedFormatId = state.selectedFormatId;
					}
				} else {
					state.entity = null;
					state.bindings = [];
					state.status = "error";
				}

				this.mountReelControls(scope);
				return state;
			})().finally(() => {
				if (state.revision === resolveRevision) {
					state.resolvePromise = null;
				}
			});

			return state.resolvePromise;
		},

		closeQualityMenu() {
			for (const menu of Array.from(
				document.querySelectorAll?.(".instagram-quality-menu") || [],
			))
				menu.remove();
		},

		openReelQualityMenu(anchor, reelState, entity, item) {
			this.closeQualityMenu();
			const formats = core.formatPlanner
				.list(item)
				.filter(
					(rep) => rep.capability?.canDownload !== false && rep.url,
				);
			if (!formats.length) return;
			const currentSelected =
				reelState?.selectedFormatId || this.selectedFormatId;
			const menu = core.createQualityMenu({
				anchor,
				options: formats.map((rep) => ({
					id: rep.id,
					label: core.formatPlanner.label(rep),
					rep,
				})),
				selectedId: currentSelected,
				menuClassName: "instagram-ui instagram-quality-menu",
				optionClassName: "instagram-quality-option",
				onSelect: (opt) => {
					const rep = opt.rep;
					if (reelState) reelState.selectedFormatId = rep.id || null;
					this.selectedFormatId = rep.id || null;
					const q = core.formatPlanner.getNumericQuality(rep);
					this.selectedQuality = q || null;
					this.defaultQuality = q ? `${q}` : "best";
					try {
						chrome.storage?.local?.set({
							appya_instagram_quality: this.defaultQuality,
						});
					} catch (_) {}
					const fl = core.formatPlanner.label(rep);
					anchor.dataset.quality = fl;
					anchor
						.querySelector?.(".instagram-quality-label")
						?.replaceChildren(document.createTextNode(fl));
					this.closeQualityMenu();
				},
			});
			if (menu) menu.classList.add("instagram-ui");
		},

		mountReelControls(scope = this.findActiveReelScope()) {
			if (!scope) return null;
			const target = this.findReelActionTarget(scope);
			if (!target) return null;

			const reelVideo = scope?.querySelector?.("video");
			if (reelVideo) {
				const reelHost =
					this.mediaHost(reelVideo, scope) || reelVideo.parentElement;
				if (reelHost) {
					reelHost.classList?.add("instagram-media-host");
					this.mountVideoControls(reelVideo, reelHost);
				}
			}

			// Ensure only ONE active Reel control block exists on the entire page
			for (const stale of Array.from(
				document.querySelectorAll?.(".instagram-reel-controls") || [],
			)) {
				if (stale.parentElement !== target.container) stale.remove();
			}

			let controls = Array.from(target.container.children || []).find(
				(child) => child.classList?.contains("instagram-reel-controls"),
			);
			if (!controls) {
				controls = document.createElement("div");
				controls.className = "instagram-ui instagram-reel-controls";
				const insertBeforeTarget =
					target.moreCell?.parentElement === target.container
						? target.moreCell
						: target.saveCell?.nextSibling || target.saveCell;
				target.container.insertBefore(
					controls,
					insertBeforeTarget || null,
				);
			}

			const state = reelStates.get(scope);
			const entity =
				state?.entity ||
				(this.findActiveReelScope() === scope ? this.entity : null);
			const item =
				entity?.items?.find(
					(candidate) => candidate.kind === "video",
				) || null;
			const isReady = Boolean(entity && item && entity.id !== "reels");

			let download = controls.querySelector?.(".instagram-reel-download");
			if (!download) {
				download = document.createElement("button");
				download.type = "button";
				download.className =
					"instagram-reel-action instagram-reel-download";
				download.innerHTML = `${DOWNLOAD_SVG}<span></span>`;
				download.addEventListener("click", async (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (download.disabled) return;
					const currentScope = this.findActiveReelScope() || scope;
					const liveContext = this.getLiveReelContext(currentScope);
					let liveState = reelStates.get(currentScope) || state;
					const isRetry = Boolean(
						liveState?.status === "error" ||
						state?.status === "error",
					);

					download.disabled = true;
					const span = download.querySelector("span");
					if (span) span.textContent = "Определяем…";
					download.dataset.state = "resolving";

					try {
						if (
							isRetry ||
							!liveState?.entity ||
							liveState.key !== liveContext.key ||
							liveState.entity.id === "reels"
						) {
							liveState = await this.resolveReelScope(
								currentScope,
								this.getPageRef(),
								true,
							);
						}

						const liveEntity = liveState?.entity;
						const liveVideo = liveEntity?.items?.find(
							(candidate) => candidate.kind === "video",
						);

						if (
							!liveEntity ||
							!liveVideo ||
							liveEntity.id === "reels"
						) {
							throw new Error(
								"Не удалось точно определить текущий Reel",
							);
						}

						const formatId =
							liveState.selectedFormatId ||
							core.formatPlanner.select(liveVideo, {
								quality:
									this.selectedQuality || this.defaultQuality,
							})?.id ||
							null;
						await this.enqueueItem(liveEntity, liveVideo, formatId);
						this.showToast("Reel добавлен в загрузки");
					} catch (error) {
						this.showToast(error?.message || "Ошибка загрузки");
						if (liveState) liveState.status = "error";
						this.mountReelControls(currentScope);
					} finally {
						const readyNow = Boolean(
							liveState?.entity &&
							liveState.entity.id !== "reels",
						);
						download.disabled =
							!readyNow && liveState?.status !== "error";
					}
				});
				controls.appendChild(download);
			}

			const isError = !isReady && state?.status === "error";
			controls.dataset.entityId = String(entity?.id || "");
			download.dataset.kind = "video";
			download.disabled = !isReady && !isError;
			const text = isReady
				? "Скачать"
				: isError
					? "Повторить"
					: "Определяем…";
			const title = isReady
				? "Скачать Reel"
				: isError
					? "Не удалось определить Reel — нажать для повтора"
					: "Определяем…";
			download.setAttribute("aria-label", title);
			download.setAttribute("title", title);
			const labelSpan = download.querySelector("span");
			if (labelSpan && labelSpan.textContent !== text)
				labelSpan.textContent = text;
			if (isReady) {
				if (download.dataset.state) delete download.dataset.state;
			} else {
				download.dataset.state = isError ? "error" : "resolving";
			}

			let quality = controls.querySelector?.(".instagram-reel-quality");
			if (isReady) {
				const formats = core.formatPlanner
					.list(item)
					.filter(
						(rep) =>
							rep.capability?.canDownload !== false && rep.url,
					);
				const selected =
					(formats.length
						? core.formatPlanner.select(item, {
								formatId: state?.selectedFormatId,
								quality:
									this.selectedQuality || this.defaultQuality,
							}) || formats[0]
						: null) ||
					item?.representations?.[0] ||
					null;
				if (formats.length >= 1 || selected) {
					if (!quality) {
						quality = document.createElement("button");
						quality.type = "button";
						quality.className =
							"instagram-reel-action instagram-reel-quality";
						quality.innerHTML =
							'<span class="instagram-quality-glyph">HD</span><span class="instagram-quality-label"></span>';
						quality.addEventListener("click", (event) => {
							event.preventDefault();
							event.stopPropagation();
							const liveScope =
								this.findActiveReelScope() || scope;
							const liveState =
								reelStates.get(liveScope) || state;
							const liveEntity = liveState?.entity || entity;
							const liveItem =
								liveEntity?.items?.find(
									(candidate) => candidate.kind === "video",
								) || item;
							this.openReelQualityMenu(
								quality,
								liveState,
								liveEntity,
								liveItem,
							);
						});
						controls.appendChild(quality);
					}
					const labelEl = quality.querySelector?.(
						".instagram-quality-label",
					);
					const labelText = selected
						? core.formatPlanner.label(selected)
						: quality.dataset.quality || "Качество";
					if (labelEl && labelEl.textContent !== labelText) {
						labelEl.replaceChildren(
							document.createTextNode(labelText),
						);
					}
					quality.dataset.quality = labelText;
				} else if (
					quality &&
					formats.length === 0 &&
					!item?.representations?.length
				) {
					quality.remove();
				}
			}

			let audioButton = controls.querySelector?.(".instagram-reel-audio");
			const audioAvailable = isReady && Boolean(core.downloadPlanner.audioTrack({ entity, item }));
			if (audioAvailable && !audioButton) {
				audioButton = document.createElement("button");
				audioButton.type = "button";
				audioButton.className = "instagram-reel-action instagram-reel-audio";
				audioButton.dataset.kind = "audio";
				audioButton.innerHTML = `${DOWNLOAD_SVG}<span>Аудио</span>`;
				audioButton.title = "Скачать аудиодорожку (M4A)";
				audioButton.addEventListener("click", async (event) => {
					event.preventDefault(); event.stopPropagation();
					if (audioButton.disabled) return;
					audioButton.disabled = true;
					try { await this.downloadCurrent("audio"); }
					catch (error) { this.showToast(error.message || "Ошибка загрузки аудио"); }
					finally { audioButton.disabled = false; }
				});
				controls.appendChild(audioButton);
			}
			if (audioButton) audioButton.hidden = !audioAvailable;
			this.updateButtons();
			return controls;
		},

		mountAudioPageButton() {
			const pageRef = this.getPageRef();
			if (
				pageRef?.surface !== "audio" ||
				!this.entity?.items?.some((item) => item.kind === "audio")
			)
				return null;
			let button = document.querySelector?.(".instagram-audio-download");
			if (button) return button;
			const main = document.querySelector?.("main") || document.body;
			const heading =
				main?.querySelector?.("h1, h2") ||
				main?.firstElementChild ||
				main;
			if (!heading?.parentElement) return null;
			button = core.createActionButton({
				className: "instagram-ui instagram-audio-download",
				html: DOWNLOAD_SVG + "<span>Скачать аудио</span>",
				onClick: async () => {
					try {
						await this.downloadCurrent("audio");
						this.showToast("Аудио добавлено в загрузки");
					} catch (error) {
						this.showToast(
							error?.message || "Не удалось скачать аудио",
						);
					}
				},
			});
			heading.parentElement.insertBefore(button, heading.nextSibling);
			return button;
		},

		installMenuHooks() {
			if (this.menuHooksInstalled || !document?.addEventListener) return;
			this.menuHooksInstalled = true;
			if (
				typeof MutationObserver === "function" &&
				document.documentElement
			) {
				this.menuObserver = new MutationObserver((mutations) => {
					if (!this.lastMenuContext) return;
					for (const mutation of mutations) {
						if (mutation.addedNodes?.length) {
							if (typeof queueMicrotask === "function")
								queueMicrotask(() =>
									this.mountContextMenuDownloads(),
								);
							else
								setTimeout(
									() => this.mountContextMenuDownloads(),
									0,
								);
							break;
						}
					}
				});
				this.menuObserver.observe(document.documentElement, {
					childList: true,
					subtree: true,
				});
			}
			this.onMenuContextCapture = (event) => {
				const trigger = event.target?.closest?.(
					'[role="button"], button',
				);
				const svg =
					trigger?.querySelector?.(
						'svg[aria-label="Ещё"], svg[aria-label="More"], svg[aria-label="Меню"], svg[aria-label="Menu"]',
					) ||
					event.target?.closest?.(
						'svg[aria-label="Ещё"], svg[aria-label="More"], svg[aria-label="Меню"], svg[aria-label="Menu"]',
					);
				if (!svg) return;
				const pageRef = this.getPageRef();
				const storyScope =
					pageRef?.surface === "story"
						? this.findStoryToolbarTarget()?.scope
						: null;
				let reelScope = null;
				if (
					pageRef &&
					["reel", "reels_feed"].includes(pageRef.surface)
				) {
					let node = trigger;
					for (
						let depth = 0;
						node && depth < 20;
						depth++, node = node.parentElement
					) {
						if (node.querySelector?.("video")) {
							reelScope = node;
							break;
						}
					}
					if (!reelScope) reelScope = this.findActiveReelScope();
				}
				// Capture the scope before Instagram mounts the dialog. pointerdown runs
				// before React's click handler, which makes first-open menu injection
				// deterministic instead of depending on a second click.
				const scope =
					trigger?.closest?.("article") ||
					storyScope ||
					reelScope ||
					this.findActiveReelScope() ||
					document.body;
				const isReel = Boolean(
					pageRef && ["reel", "reels_feed"].includes(pageRef.surface),
				);
				const liveContext = isReel
					? this.getLiveReelContext(scope)
					: null;
				const reelState =
					isReel && scope ? reelStates.get(scope) : null;
				this.lastMenuContext = {
					scope,
					pageRef,
					hints:
						liveContext?.hints ||
						(isReel ? this.scopeMediaHints(scope) : null),
					reelKey: liveContext?.key || "",
					shortcode: liveContext?.shortcode || "",
					mediaPk: liveContext?.mediaPk || "",
					cacheIdentities: Array.from(
						liveContext?.cacheIdentities || [],
					),
					revision: reelState?.revision || 0,
					frozenEntity: reelState?.entity || null,
					frozenItem:
						reelState?.entity?.items?.find(
							(i) => i.kind === "video",
						) || null,
					selectedFormatId:
						reelState?.selectedFormatId ||
						this.selectedFormatId ||
						null,
					capturedAt: Date.now(),
				};
				for (const delay of [0, 16, 40, 90, 180])
					setTimeout(() => this.mountContextMenuDownloads(), delay);
			};
			document.addEventListener(
				"pointerdown",
				this.onMenuContextCapture,
				true,
			);
			document.addEventListener("click", this.onMenuContextCapture, true);
		},

		async downloadMenuContext(context = this.lastMenuContext) {
			if (!context || Date.now() - Number(context.capturedAt || 0) > 8000)
				throw new Error("Контекст медиа устарел");
			const pageRef = context.pageRef || this.getPageRef();
			if (pageRef?.surface === "story")
				return this.downloadStoryFromScope(context.scope, null);
			if (context.scope?.tagName === "ARTICLE") {
				const state = await this.resolveArticle(context.scope, true);
				const entity = state?.entity;
				if (!entity?.items?.length)
					throw new Error("Не удалось определить медиа этого меню");
				const visibleId = state.bindings
					?.slice()
					.sort(
						(a, b) => (b.visibleArea || 0) - (a.visibleArea || 0),
					)[0]?.itemId;
				const item =
					entity.items.find(
						(candidate) => candidate.id === visibleId,
					) || entity.items[0];
				return this.enqueueItem(entity, item, this.selectedFormatId);
			}
			if (pageRef && ["reel", "reels_feed"].includes(pageRef.surface)) {
				let entity = context.frozenEntity;
				let item = context.frozenItem;
				if (!entity || !item || entity.id === "reels") {
					let result = null;
					if (context.hints)
						result = await this.resolveCapturedVideo(
							context.scope,
							pageRef,
							{
								allowLoose: false,
								includeNetwork: false,
								hints: context.hints,
							},
						);
					if (!result?.entity) {
						const liveState = await this.resolveReelScope(
							context.scope,
							pageRef,
							true,
						);
						result = liveState?.entity
							? { entity: liveState.entity }
							: null;
					}
					entity = result?.entity;
					item = entity?.items?.find(
						(candidate) => candidate.kind === "video",
					);
				}
				if (!entity || !item || entity.id === "reels")
					throw new Error(
						"Не удалось точно определить Reel этого меню",
					);
				const formatId =
					context.selectedFormatId || this.selectedFormatId;
				return this.enqueueItem(entity, item, formatId);
			}
			await this.resolveCurrent(true);
			const item =
				this.entity?.items?.find(
					(candidate) => candidate.kind === "video",
				) || this.entity?.items?.[0];
			if (!this.entity || !item)
				throw new Error("Не удалось точно определить текущее медиа");
			return this.enqueueItem(this.entity, item, this.selectedFormatId);
		},

		mountContextMenuDownloads() {
			const context = this.lastMenuContext;
			if (!context || Date.now() - Number(context.capturedAt || 0) > 8000)
				return;
			for (const dialog of Array.from(
				document.querySelectorAll?.('[role="dialog"], [role="menu"]') ||
					[],
			)) {
				if (dialog.querySelector?.(".instagram-context-download"))
					continue;
				const text = String(dialog.textContent || "");
				if (
					!/(Пожаловаться|Об аккаунте|Копировать ссылку|Поделиться|Отмена|Report|About this account|Copy link|Share|Cancel)/i.test(
						text,
					)
				)
					continue;
				const rows = Array.from(
					dialog.querySelectorAll?.(
						'button, [role="button"], a[role="link"]',
					) || [],
				).filter(
					(row) =>
						!row.closest?.(".instagram-ui") &&
						String(row.textContent || "").trim(),
				);
				const template = rows[0];
				if (!template?.parentElement) continue;
				const button = document.createElement("button");
				button.type = "button";
				button.className =
					`${template.className || ""} instagram-ui instagram-context-download`.trim();
				button.textContent = "Скачать";
				button.setAttribute("aria-label", "Скачать");
				button.dataset.appyaContext = "download";
				button.addEventListener("click", async (event) => {
					event.preventDefault();
					event.stopPropagation();
					if (button.disabled) return;
					button.disabled = true;
					try {
						await this.downloadMenuContext(context);
						this.showToast("Добавлено в загрузки");
					} catch (error) {
						this.showToast(error?.message || "Ошибка загрузки");
					} finally {
						button.disabled = false;
					}
				});
				template.parentElement.insertBefore(button, template);
			}
		},

		mountRouteUi() {
			const pageRef = this.getPageRef();
			if (pageRef?.surface === "story") {
				const toolbar = this.mountStoryToolbarButton();
				const scope =
					toolbar?.scope ||
					mediaApi.storyViewerScope?.(document) ||
					document.body;
				for (const old of Array.from(
					document.querySelectorAll?.(".instagram-item-button") || [],
				))
					old.remove();
				if (toolbar) {
					for (const old of Array.from(
						document.querySelectorAll?.(
							".instagram-story-fallback-button",
						) || [],
					))
						old.remove();
				} else if (this.entity) {
					this.mountStoryFallbackButton(scope);
				}
				return;
			}
			const activeScope = this.findActiveReelScope();
			const hasReelActionTarget = Boolean(
				activeScope && this.findReelActionTarget(activeScope),
			);
			if (
				pageRef?.surface === "reel" ||
				pageRef?.surface === "reels_feed" ||
				hasReelActionTarget
			) {
				for (const old of Array.from(
					document.querySelectorAll?.(".instagram-item-button") || [],
				))
					old.remove();
				this.mountReelControls(activeScope || document.body);
				return;
			}
			if (!this.entity) return;
			if (pageRef?.surface === "audio") {
				this.mountAudioPageButton();
				return;
			}
			const scope = this.findArticleForRef(pageRef) || document.body;
			const state = { entity: this.entity, bindings: this.bindings };
			if (scope?.tagName === "ARTICLE") this.mountArticleUi(scope, state);
			else {
				for (const binding of this.bindings) {
					const host = this.mediaHost(binding.element, scope);
					if (!host || !binding.itemId) continue;
					host.classList?.add("instagram-media-host");
					if (
						binding.kind === "video" ||
						binding.element?.tagName === "VIDEO"
					) {
						this.mountVideoControls(binding.element, host);
					}
					if (
						Array.from(host.children || []).some((child) =>
							child.classList?.contains("instagram-item-button"),
						)
					)
						continue;
					const button = document.createElement("button");
					button.type = "button";
					button.className = "instagram-ui instagram-item-button";
					button.innerHTML = DOWNLOAD_SVG;
					button.dataset.itemId = binding.itemId;
					button.title =
						binding.kind === "video"
							? "Скачать видео"
							: "Скачать фото";
					button.addEventListener("click", async (event) => {
						event.preventDefault();
						event.stopPropagation();
						try {
							await this.resolveCurrent(true);
							const item = this.entity?.items?.find(
								(x) => x.id === button.dataset.itemId,
							);
							if (!item) throw new Error("Элемент изменился");
							await this.enqueueItem(this.entity, item);
							this.showToast("Добавлено в загрузки");
						} catch (error) {
							this.showToast(error?.message || "Ошибка загрузки");
						}
					});
					host.appendChild(button);
				}
			}
		},

		async syncFeed() {
			const articles = Array.from(
				document.querySelectorAll?.("article") || [],
			);
			for (const article of articles)
				this.resolveArticle(article).catch(() => {});
			for (const tracked of Array.from(trackedCards)) {
				if (tracked?.isConnected === false)
					trackedCards.delete(tracked);
			}
		},

		getPrimaryCardState() {
			let best = null;
			let bestScore = -1;
			for (const article of trackedCards) {
				const state = cardStates.get(article);
				if (!state?.entity) continue;
				let score = 1;
				try {
					const rect = article.getBoundingClientRect?.();
					if (rect)
						score =
							Math.max(
								0,
								Math.min(rect.bottom, innerHeight || 0) -
									Math.max(rect.top, 0),
							) * Math.max(0, rect.width || 0);
				} catch (_) {}
				if (score > bestScore) {
					best = state;
					bestScore = score;
				}
			}
			return best;
		},

		async downloadCurrent(kind = "media", formatId = null) {
			const pageRef = this.getPageRef();
			if (pageRef?.surface === "story" && kind !== "all" && kind !== "audio") {
				const scope =
					this.findStoryToolbarTarget()?.scope ||
					mediaApi.storyViewerScope?.(document) ||
					document.body;
				return this.downloadStoryFromScope(scope, null);
			}
			if (pageRef && ["reel", "reels_feed"].includes(pageRef.surface)) {
				const scope = this.findActiveReelScope() || document.body;
				const state = await this.resolveReelScope(scope, pageRef, true);
				const entity = state?.entity || this.entity;
				const item =
					entity?.items?.find((x) => x.kind === "video") ||
					entity?.items?.[0];
				if (!entity || !item || entity.id === "reels")
					throw new Error(
						"Instagram пока не отдал медиа текущего Reel",
					);
				const chosenFormatId =
					formatId ||
					state?.selectedFormatId ||
					this.selectedFormatId;
				if (kind === "audio") return this.enqueueAudio(entity, item, chosenFormatId);
				const response = await this.enqueueItem(
					entity,
					item,
					chosenFormatId,
				);
				return {
					...response,
					formatId:
						core.formatPlanner.select(item, {
							formatId: chosenFormatId,
							quality:
								this.selectedQuality || this.defaultQuality,
						})?.id || null,
				};
			}
			if (pageRef) await this.resolveCurrent(true);
			else await this.syncFeed();
			const state = pageRef
				? { entity: this.entity, bindings: this.bindings }
				: this.getPrimaryCardState();
			const entity = state?.entity;
			if (!entity?.items?.length)
				throw new Error(
					"Instagram пока не отдал медиа текущей публикации",
				);
			if (kind === "all") return this.enqueueEntity(entity, entity.items);
			let item =
				kind === "image"
					? entity.items.find((x) => x.kind === "image")
					: kind === "video"
						? entity.items.find((x) => x.kind === "video")
						: kind === "audio"
							? entity.items.find((x) => x.kind === "audio")
							: null;
			if (!item) {
				const visibleId = state?.bindings
					?.slice()
					.sort(
						(a, b) => (b.visibleArea || 0) - (a.visibleArea || 0),
					)[0]?.itemId;
				item =
					entity.items.find((x) => x.id === visibleId) ||
					entity.items[0];
			}
			if (kind === "audio") return this.enqueueAudio(entity, item, formatId || this.selectedFormatId);
			const response = await this.enqueueItem(
				entity,
				item,
				formatId || this.selectedFormatId,
			);
			return {
				...response,
				formatId:
					core.formatPlanner.select(item, {
						formatId: formatId || this.selectedFormatId,
						quality: this.selectedQuality || this.defaultQuality,
					})?.id || null,
			};
		},

		showToast(message) {
			return core.showToast(message, {
				className: "instagram-ui instagram-toast",
				duration: 2600,
			});
		},

		activeItem(state = null) {
			const actual = state || {
				entity: this.entity,
				bindings: this.bindings,
			};
			const entity = actual?.entity;
			if (!entity?.items?.length) return null;
			const visibleId = actual.bindings
				?.slice?.()
				.sort(
					(a, b) => (b.visibleArea || 0) - (a.visibleArea || 0),
				)[0]?.itemId;
			return (
				entity.items.find((item) => item.id === visibleId) ||
				entity.items.find((item) => item.kind === "video") ||
				entity.items[0]
			);
		},

		async setQuality(formatId) {
			const pageRef = this.getPageRef();
			if (pageRef) await this.resolveCurrent();
			else await this.syncFeed();
			const state = pageRef
				? { entity: this.entity, bindings: this.bindings }
				: this.getPrimaryCardState();
			const item = this.activeItem(state);
			const format = core.formatPlanner
				.list(item)
				.find(
					(rep) =>
						String(rep.id || "") === String(formatId || "") &&
						rep.capability?.canDownload !== false,
				);
			if (!format)
				return { success: false, error: "Формат Instagram недоступен" };
			this.selectedFormatId = format.id;
			this.selectedQuality =
				core.formatPlanner.getNumericQuality(format) || null;
			this.mountRouteUi();
			return { success: true, formatId: format.id };
		},

		async setDefaultQuality(quality) {
			const value = String(quality || "best");
			this.defaultQuality = value;
			this.qualityLoaded = true;
			this.selectedFormatId = null;
			this.selectedQuality = null;
			try {
				await chrome.storage.local.set({
					appya_instagram_quality: value,
				});
			} catch (_) {}
			const pageRef = this.getPageRef();
			if (pageRef) await this.resolveCurrent();
			else await this.syncFeed();
			const state = pageRef
				? { entity: this.entity, bindings: this.bindings }
				: this.getPrimaryCardState();
			const item = this.activeItem(state);
			const format = core.formatPlanner.select(item, { quality: value });
			if (format) this.selectedFormatId = format.id;
			this.mountRouteUi();
			return { success: true, formatId: this.selectedFormatId };
		},

		async getPageContext() {
			await this.ensureQualityPreference();
			const pageRef = this.getPageRef();
			if (pageRef) await this.resolveCurrent();
			else await this.syncFeed();
			const state = pageRef
				? { entity: this.entity, bindings: this.bindings }
				: this.getPrimaryCardState();
			const entity = state?.entity || null;
			const activeItem = this.activeItem(state);
			if (activeItem) {
				const selected = core.formatPlanner.select(activeItem, {
					formatId: this.selectedFormatId,
					quality: this.selectedQuality || this.defaultQuality,
				});
				this.selectedFormatId = selected?.id || null;
			}
			return {
				supported: true,
				source: "instagram",
				url: location.href,
				entity,
				resolver: { state: entity ? "ready" : "resolving" },
				activeItemId: activeItem?.id || null,
				selectedFormatId: this.selectedFormatId,
				capabilities: {
					requiresAuth: false,
					downloadMedia: Boolean(entity),
					downloadAll: Boolean(entity?.items?.length > 1),
					downloadImage: Boolean(
						entity?.items?.some((x) => x.kind === "image"),
					),
					downloadVideo: Boolean(
						entity?.items?.some((x) => x.kind === "video"),
					),
					downloadAudio: Boolean(
						entity?.items?.some((item) => core.downloadPlanner.audioTrack({ entity, item })),
					),
				},
				job: this.currentJob?.entityId === entity?.id &&
					(!this.currentJob?.itemId || this.currentJob.itemId === activeItem?.id) ? this.currentJob : null,
			};
		},

		installReelListeners() {
			if (
				this.reelListenersInstalled ||
				typeof document === "undefined" ||
				!document.addEventListener
			)
				return;
			this.reelListenersInstalled = true;
			this.lastReelMediaEventAt = 0;

			this.onReelMediaEvent = (event) => {
				const target = event.target;
				if (target?.tagName !== "VIDEO") return;
				const pageRef = this.getPageRef();
				if (
					!pageRef ||
					!["reel", "reels_feed"].includes(pageRef.surface)
				)
					return;
				const now = Date.now();
				if (now - this.lastReelMediaEventAt < 250) return;
				this.lastReelMediaEventAt = now;
				this.checkActiveReelChange();
			};

			document.addEventListener("play", this.onReelMediaEvent, true);
			document.addEventListener(
				"loadedmetadata",
				this.onReelMediaEvent,
				true,
			);

			if (typeof IntersectionObserver === "function") {
				this.reelIntersectionObserver = new IntersectionObserver(
					(entries) => {
						for (const entry of entries) {
							if (
								entry.isIntersecting &&
								(entry.intersectionRatio || 0) >= 0.4
							) {
								this.checkActiveReelChange();
								break;
							}
						}
					},
					{ threshold: [0.3, 0.5, 0.7] },
				);
			}
		},

		checkActiveReelChange() {
			const pageRef = this.getPageRef();
			if (!pageRef || !["reel", "reels_feed"].includes(pageRef.surface))
				return;
			const activeScope = this.findActiveReelScope();
			if (!activeScope) return;

			if (
				this.reelIntersectionObserver &&
				activeScope &&
				!activeScope._appyaObserved
			) {
				try {
					this.reelIntersectionObserver.observe(activeScope);
					activeScope._appyaObserved = true;
				} catch (_) {}
			}

			const liveContext = this.getLiveReelContext(activeScope);
			const currentKey = liveContext?.key || "";
			const scopeChanged = activeScope !== this.activeReelScope;
			const keyChanged = Boolean(
				currentKey && currentKey !== this.activeReelKey,
			);

			if (scopeChanged || keyChanged) {
				this.activeReelScope = activeScope;
				this.activeReelKey = currentKey;
				this.mountReelControls(activeScope);
				this.resolveReelScope(activeScope, pageRef)
					.then((state) => {
						if (
							this.activeReelScope === activeScope &&
							state?.entity
						) {
							this.entity = state.entity;
							this.bindings = state.bindings || [];
						}
					})
					.catch(() => {});
			}
		},

		syncUi({ routeChanged } = {}) {
			if (!this.matchesLocation(globalThis.location)) {
				this.cleanup();
				return;
			}
			this.installMenuHooks();
			this.mountContextMenuDownloads();
			const pageRef = this.getPageRef();
			if (pageRef?.surface === "story") {
				this.mountStoryToolbarButton();
				const key = `${pageRef.surface}:${pageRef.id}`;
				const scope =
					mediaApi.storyViewerScope?.(document) || document.body;
				const nextSignature =
					mediaApi.scopeSignature?.(scope, pageRef) || "";
				const storyChanged = Boolean(
					nextSignature && nextSignature !== this.storySignature,
				);
				const identityChanged =
					routeChanged || key !== this.pageKey || storyChanged;
				if (identityChanged) {
					this.entity = null;
					this.bindings = [];
					this.pageKey = key;
					this.storySignature = nextSignature;
					this.resolveToken++;
				}
				this.resolveCurrent(
					identityChanged ||
						!this.entity ||
						Date.now() - this.lastResolveAt > 750,
				)
					.then(() => this.mountRouteUi())
					.catch(() => {});
				return;
			}
			this.syncVideoControls();
			if (routeChanged) {
				this.entity = null;
				this.bindings = [];
				this.selectedFormatId = null;
				this.pageKey = pageRef
					? `${pageRef.surface}:${pageRef.id}`
					: null;
				this.storySignature = "";
				this.resolveToken++;
			}
			if (pageRef && ["reel", "reels_feed"].includes(pageRef.surface)) {
				this.installReelListeners();
				const activeScope = this.findActiveReelScope() || document.body;
				if (
					this.reelIntersectionObserver &&
					activeScope &&
					!activeScope._appyaObserved
				) {
					try {
						this.reelIntersectionObserver.observe(activeScope);
						activeScope._appyaObserved = true;
					} catch (_) {}
				}
				this.mountReelControls(activeScope);
				const existingState = reelStates.get(activeScope);
				const liveContext = this.getLiveReelContext(activeScope);
				const currentKey = liveContext?.key || "";
				const needsResolve =
					routeChanged ||
					!existingState ||
					existingState.key !== currentKey ||
					(!existingState.entity &&
						existingState.status !== "error" &&
						!existingState.resolvePromise);
				if (needsResolve) {
					this.ensureQualityPreference()
						.then(() =>
							this.resolveReelScope(
								activeScope,
								pageRef,
								routeChanged,
							),
						)
						.then(() => this.mountRouteUi())
						.catch(() => {});
				}
				return;
			}
			if (pageRef && pageRef.surface === "audio") {
				this.ensureQualityPreference()
					.then(() =>
						this.resolveCurrent(
							routeChanged ||
								!this.entity ||
								Date.now() - this.lastResolveAt > 800,
						),
					)
					.then(() => this.mountRouteUi())
					.catch(() => {});
				return;
			}
			this.syncFeed()
				.then(() => this.mountContextMenuDownloads())
				.catch(() => {});
		},

		cleanup() {
			removeAll(".instagram-ui");
			if (this.menuObserver) {
				try {
					this.menuObserver.disconnect();
				} catch (_) {}
				this.menuObserver = null;
				this.menuHooksInstalled = false;
			}
			removeEvents(
				document,
				["pointerdown", "click"],
				this.onMenuContextCapture,
			);
			this.onMenuContextCapture = null;
			if (this.reelIntersectionObserver) {
				try {
					this.reelIntersectionObserver.disconnect();
				} catch (_) {}
				this.reelIntersectionObserver = null;
			}
			removeEvents(
				document,
				["play", "loadedmetadata"],
				this.onReelMediaEvent,
			);
			this.onReelMediaEvent = null;
			this.reelListenersInstalled = false;
			this.activeReelScope = null;
			this.activeReelKey = null;
			for (const host of document.querySelectorAll?.(
				".instagram-media-host",
			) || []) {
				host.classList.remove(
					"instagram-media-host",
					"instagram-story-active-host",
				);
			}
			this.entity = null;
			this.bindings = [];
			this.resolvePromise = null;
			this.storySignature = "";
		},
	};

	sites.instagram = adapter;
	const activeAdapter = adapter.matchesLocation(globalThis.location)
		? adapter
		: null;
	if (
		typeof document !== "undefined" &&
		typeof chrome !== "undefined" &&
		chrome.runtime &&
		activeAdapter
	) {
		chrome.runtime.onMessage.addListener(
			(message, _sender, sendResponse) => {
				if (message?.action === "appya.media-job-update") {
					if (message.job?.source === "instagram") {
						adapter.getSession().setJob(message.job);
					}
					return false;
				}
				if (message?.action === "appya.get-page-context") {
					adapter
						.getPageContext()
						.then(sendResponse)
						.catch((error) =>
							sendResponse({
								supported: true,
								source: "instagram",
								url: location.href,
								entity: null,
								capabilities: { requiresAuth: false },
								error: error.message,
							}),
						);
					return true;
				}

				if (message?.action === "appya.set-instagram-quality") {
					adapter
						.setQuality(message.formatId)
						.then(sendResponse)
						.catch((error) =>
							sendResponse({
								success: false,
								error: error.message,
							}),
						);
					return true;
				}
				if (message?.action === "appya.set-instagram-default-quality") {
					adapter
						.setDefaultQuality(message.quality)
						.then(sendResponse)
						.catch((error) =>
							sendResponse({
								success: false,
								error: error.message,
							}),
						);
					return true;
				}
				if (message?.action === "appya.download-current-media") {
					adapter
						.downloadCurrent(
							message.kind || "media",
							message.formatId || null,
						)
						.then(sendResponse)
						.catch((error) =>
							sendResponse({
								success: false,
								error: error.message,
							}),
						);
					return true;
				}
				return false;
			},
		);
		globalThis.__appYaInstagramRuntime = core.startSiteRuntime
			? core.startSiteRuntime({ adapter: activeAdapter })
			: null;
	}
})();
