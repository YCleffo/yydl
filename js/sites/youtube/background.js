(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	const dnr = globalThis.chrome?.declarativeNetRequest;
	const downloadRuleIds = [1002, 1003];
	const staleRules = Promise.allSettled([
		dnr?.updateDynamicRules?.({ removeRuleIds: [1001, 1002] }),
		// Preserve session rules for a live tab fetch across MV3 worker restart.
	]).then((results) => {
		for (const result of results) {
			if (result.status === "rejected")
				console.warn("[appYa/youtube] Failed to clear old network rule:",
					result.reason?.message || "error");
		}
		return results;
	});
	let activeDownloadRule = null;
	const currentRules = async () => (await dnr?.getSessionRules?.() || [])
		.filter((rule) => downloadRuleIds.includes(rule.id));
	const belongsTo = (rules, task, tabId) => {
		const urls = [...new Set([task.url, task.audioUrl].filter(Boolean))];
		return rules.length === urls.length && urls.every((url, index) => {
			const rule = rules.find((entry) => entry.id === downloadRuleIds[index]);
			return rule?.condition?.tabIds?.includes(tabId) &&
				new RegExp(rule.condition.regexFilter).test(new URL(url).href);
		});
	};

	async function setDownloadNetworkRule(task, tabId, runId) {
		if ((await staleRules).some((result) => result.status === "rejected"))
			throw new Error("Не удалось очистить старые правила YouTube");
		if (!dnr?.updateSessionRules)
			throw new Error("Правила сети для загрузки YouTube недоступны");
		const taskId = core.createMediaTaskId(task);
		const existing = await currentRules();
		if (existing.length) {
			if (!belongsTo(existing, task, tabId))
				throw new Error("Another YouTube download owns the network rule");
			activeDownloadRule = { taskId, tabId, runId };
			return;
		}
		if (activeDownloadRule && activeDownloadRule.taskId !== taskId)
			throw new Error("Другая загрузка YouTube уже обрабатывается");
		const urls = [...new Set([task.url, task.audioUrl].filter(Boolean))];
		const pageOrigin = new URL(task.pageUrl).origin;
		const rules = urls.map((url, index) => {
			const exactUrl = new URL(url).href;
			const regexFilter = `^${exactUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
			if (regexFilter.length > 1900)
				throw new Error("Ссылка YouTube слишком длинная для правила загрузки");
			return {
				id: downloadRuleIds[index],
				priority: 1,
				action: {
					type: "modifyHeaders",
					responseHeaders: [
						{ header: "Access-Control-Allow-Origin", operation: "set", value: pageOrigin },
						{ header: "Access-Control-Allow-Credentials", operation: "set", value: "true" },
						{ header: "Access-Control-Expose-Headers", operation: "set", value: "Content-Range, Content-Length, ETag, Last-Modified" },
					],
				},
				condition: {
					regexFilter,
					initiatorDomains: ["youtube.com"],
					resourceTypes: ["xmlhttprequest"],
					requestMethods: ["get"],
					tabIds: [tabId],
				},
			};
		});
		await dnr.updateSessionRules({
			removeRuleIds: downloadRuleIds,
			addRules: rules,
		});
		activeDownloadRule = { taskId, tabId, runId };
		if (runId && !matchesRun(taskId, runId, { tab: { id: tabId } }))
			await clearDownloadNetworkRule(task, tabId, runId);
	}

	async function clearDownloadNetworkRule(task, tabId, runId) {
		const existing = await currentRules();
		if (runId && activeDownloadRule?.runId !== runId) return;
		if (existing.length) {
			if (task ? !belongsTo(existing, task, tabId) :
				!existing.every((rule) => rule.condition?.tabIds?.includes(tabId))) return;
		} else if (!activeDownloadRule || activeDownloadRule.tabId !== tabId ||
			(task && activeDownloadRule.taskId !== core.createMediaTaskId(task))) return;
		await dnr.updateSessionRules({ removeRuleIds: downloadRuleIds });
		activeDownloadRule = null;
	}

	globalThis.chrome?.tabs?.onRemoved?.addListener?.((tabId) => {
		clearDownloadNetworkRule(null, tabId).catch(() => {});
	});
	globalThis.chrome?.tabs?.onUpdated?.addListener?.((tabId, changeInfo) => {
		if (changeInfo.status === "loading")
			clearDownloadNetworkRule(null, tabId).catch(() => {});
	});

	const mergeEntity = (baseEntity, fallbackEntity) => {
		if (!baseEntity) return fallbackEntity || null;
		if (!fallbackEntity) return baseEntity;

		const mediaKey = (item) =>
			`${item?.id || ""}:${item?.container || ""}:${item?.height || 0}:${item?.kind || ""}`;
		const mergeList = (a = [], b = []) => {
			const map = new Map();
			for (const item of [...a, ...b]) {
				if (!item) continue;
				const key = mediaKey(item);
				const prev = map.get(key);
				if (!prev || (!prev.url && item.url)) {
					map.set(key, item);
				}
			}
			return Array.from(map.values());
		};

		const thumbs = [];
		const thumbSeen = new Set();
		for (const item of [
			...(baseEntity.thumbnails || []),
			...(fallbackEntity.thumbnails || []),
		]) {
			if (!item?.url || thumbSeen.has(item.url)) continue;
			thumbSeen.add(item.url);
			thumbs.push(item);
		}
		thumbs.sort(
			(a, b) =>
				(b.width || 0) * (b.height || 0) -
				(a.width || 0) * (a.height || 0),
		);

		return {
			...fallbackEntity,
			...baseEntity,
			title: baseEntity.title || fallbackEntity.title,
			author: baseEntity.author || fallbackEntity.author,
			description:
				baseEntity.description || fallbackEntity.description || "",
			publishDate: baseEntity.publishDate || fallbackEntity.publishDate,
			thumbnail:
				baseEntity.thumbnail ||
				fallbackEntity.thumbnail ||
				thumbs[0]?.url,
			thumbnails: thumbs,
			items: [
				{
					id: `${baseEntity.id || fallbackEntity.id}:0`,
					index: 0,
					kind: "video",
					representations: mergeList(
						baseEntity.items?.[0]?.representations ||
							baseEntity.media,
						fallbackEntity.items?.[0]?.representations ||
							fallbackEntity.media,
					),
					thumbnails: thumbs,
				},
			],
			metadata: {
				...(fallbackEntity.metadata || {}),
				...(baseEntity.metadata || {}),
				adaptiveFormats: mergeList(
					baseEntity.metadata?.adaptiveFormats,
					fallbackEntity.metadata?.adaptiveFormats,
				),
				description:
					baseEntity.description || fallbackEntity.description || "",
			},
		};
	};

	const fetchInnertubeFallback = async (
		vid,
		baseEntity = null,
		runtimeMeta = {},
		requestedAudioTrack = null,
	) => {
		const ytMedia = globalThis.appYaYoutubeMedia;
		const profiles = ytMedia.getInnertubeClientProfiles();
		if (!profiles.length || typeof fetch !== "function") return null;

		const fetchProfile = async (profile) => {
			const request = ytMedia.buildInnertubePlayerRequest(
				profile,
				vid,
				runtimeMeta,
			);
			if (!request) return null;
			let timer = null;
			let controller = null;
			try {
				if (typeof AbortController !== "undefined") {
					controller = new AbortController();
					timer = setTimeout(() => controller.abort(), 3200);
				}
				const res = await fetch(request.url, {
					method: "POST",
					headers: request.headers,
					credentials: request.credentials || "omit",
					body: JSON.stringify(request.body),
					...(controller ? { signal: controller.signal } : {}),
				});
				if (!res.ok) {
					console.warn(
						"[appYa/youtube] Player request failed:",
						profile.id,
						res.status,
					);
					return null;
				}
				const data = await res.json();
				if (
					data?.playabilityStatus?.status &&
					data.playabilityStatus.status !== "OK"
				) {
					console.warn(
						"[appYa/youtube] Player unavailable:",
						profile.id,
						data.playabilityStatus.status,
					);
					return null;
				}
				return data;
			} catch (error) {
				console.warn(
					"[appYa/youtube] Player request error:",
					profile.id,
					error?.message || String(error),
				);
				return null;
			} finally {
				if (timer) clearTimeout(timer);
			}
		};

		const responses = [];
		const hasUsableMedia = () => {
			const rawFormats = responses.flatMap((data) => data?.streamingData?.formats || []);
			const rawAdaptive = responses.flatMap((data) => data?.streamingData?.adaptiveFormats || []);
			const preferred = ytMedia.preferredAudioTrack([...rawFormats, ...rawAdaptive], requestedAudioTrack);
			const matchesAudio = (rep) => !preferred || rep.audioTrackId === preferred;
			const formats = rawFormats
				.map((format) => ytMedia.describeFormat(format, "single"));
			const adaptive = rawAdaptive
				.map((format) => ytMedia.describeFormat(format, "adaptive"));
			return formats.some((rep) => rep?.url && rep.hasVideo && rep.hasAudio && matchesAudio(rep)) ||
				(adaptive.some((rep) => rep?.url && rep.kind === "video" && rep.container === "mp4") &&
				adaptive.some((rep) => rep?.url && rep.kind === "audio" && rep.container === "m4a" && matchesAudio(rep)));
		};
		for (let start = 0; start < Math.min(4, profiles.length); start += 2) {
			responses.push(...await Promise.all(profiles.slice(start, start + 2).map(fetchProfile)));
			if (hasUsableMedia()) break;
		}
		const validResponses = responses.filter(Boolean);
		if (!validResponses.length) return null;

		let rawFormats = [];
		let rawAdaptive = [];
		let details = {};
		let microformat = null;
		for (const data of validResponses) {
			rawFormats = ytMedia.mergeRawFormats(
				rawFormats,
				data?.streamingData?.formats,
			);
			rawAdaptive = ytMedia.mergeRawFormats(
				rawAdaptive,
				data?.streamingData?.adaptiveFormats,
			);
			if (data.videoDetails)
				details = { ...details, ...data.videoDetails };
			if (data.microformat && !microformat)
				microformat = data.microformat;
		}

		const describe = ytMedia.describeFormat;
		const playable = rawFormats
			.map((f) => describe(f, "single"))
			.filter(
				(f) =>
					f &&
					f.url &&
					f.kind === "video" &&
					f.hasVideo &&
					f.hasAudio,
			);
		const adaptive = rawAdaptive
			.map((f) => describe(f, "adaptive"))
			.filter(
				(f) => f && f.url && (f.kind === "video" || f.kind === "audio"),
			);

		const mediaList = [...playable];
		if (!mediaList.length) {
			const bestAdaptiveVideo = adaptive
				.filter((f) => f.kind === "video")
				.sort(
					(a, b) =>
						(b.height || 0) - (a.height || 0) ||
						(b.bitrate || 0) - (a.bitrate || 0),
				)[0];
			if (bestAdaptiveVideo) mediaList.push(bestAdaptiveVideo);
		}

		const playerThumbs = details.thumbnail?.thumbnails || [];
		const microformatThumbs =
			microformat?.playerMicroformatRenderer?.thumbnail?.thumbnails || [];
		const thumbs = ytMedia.buildThumbnailCandidates(
			vid,
			playerThumbs,
			microformatThumbs,
		);
		const publishDate =
			String(
				microformat?.playerMicroformatRenderer?.publishDate ||
					microformat?.playerMicroformatRenderer?.uploadDate ||
					baseEntity?.publishDate ||
					"",
			).match(/^\d{4}-\d{2}-\d{2}/)?.[0] || "";
		const description = String(
			details.shortDescription || baseEntity?.description || "",
		).slice(0, 5000);

		return {
			source: "youtube",
			type: "video",
			id: vid,
			pageUrl:
				baseEntity?.pageUrl || `https://www.youtube.com/watch?v=${vid}`,
			title: String(
				details.title || baseEntity?.title || "YouTube video",
			).slice(0, 300),
			author: String(
				details.author || baseEntity?.author || "YouTube",
			).slice(0, 160),
			publishDate,
			description,
			thumbnail: thumbs[0]?.url || baseEntity?.thumbnail,
			thumbnails: thumbs,
			items: [
				{
					id: `${vid}:0`,
					index: 0,
					kind: "video",
					representations: mediaList,
					thumbnails: thumbs,
				},
			],
			metadata: { adaptiveFormats: adaptive, publishDate, description,
				audioTrackId: ytMedia.preferredAudioTrack([...rawFormats, ...rawAdaptive], requestedAudioTrack) },
		};
	};

	async function resolveYoutubeMedia(videoId, options = {}) {
		let pageResult = options.pageResult;
		if (
			!pageResult &&
			typeof globalThis.appYaYoutubeResolvePageData === "function"
		) {
			try {
				pageResult =
					await globalThis.appYaYoutubeResolvePageData(videoId);
			} catch (_) {}
		}
		const pageEntity = pageResult?.entity || null;
		const ytMedia = globalThis.appYaYoutubeMedia;
		const preferred = options.audioTrackId || pageEntity?.metadata?.audioTrackId;
		const pageWithSelectedAudio = ytMedia.selectEntityAudio(pageEntity, preferred);
		if (pageResult?.error === "protected-media")
			return { entity: null, code: "DRM_PROTECTED", error: "Защищённый поток недоступен" };
		const runtimeMeta =
			options.runtimeMeta || pageResult?.resolverMeta || {};
		const pageAdaptive = pageEntity?.metadata?.adaptiveFormats || [];
		const hasDirectAdaptiveVideo = pageAdaptive.some(
			(item) => item?.kind === "video" && item?.url,
		);
		const hasDirectAdaptiveAudio = pageAdaptive.some(
			(item) => item?.kind === "audio" && item?.url,
		);
		const hasDirectPlayable = pageEntity?.items?.some((item) =>
			item?.representations?.some(
				(format) =>
					format?.url &&
					format?.hasVideo &&
					format?.hasAudio &&
					!format?.requiresMerge,
			),
		);
		const hasDownloadablePageFormat = Boolean(pageWithSelectedAudio?.items?.some((item) =>
			core.formatPlanner.list({ ...item, metadata: pageWithSelectedAudio.metadata },
				{ includeAdaptive: true, dedupe: false })
				.some((format) => format.capability.canDownload)));
		if (
			pageResult &&
			!hasDirectPlayable &&
			!(hasDirectAdaptiveVideo && hasDirectAdaptiveAudio)
		) {
			console.warn(
				"[appYa/youtube] Page formats unavailable:",
				pageResult.error || "no direct stream",
				pageResult.resolverMeta?.profileResults || [],
			);
		}

		const fallbackEntity = hasDownloadablePageFormat
			? null
			: await fetchInnertubeFallback(
						videoId,
						pageEntity,
						runtimeMeta,
						preferred,
					);
		const audioTrackId = preferred || fallbackEntity?.metadata?.audioTrackId;
		const entity = ytMedia.selectEntityAudio(mergeEntity(pageEntity, fallbackEntity), audioTrackId);
		const normalized = core.normalizeMediaEntity(entity);
		const usable = Boolean(normalized?.items?.some((item) =>
			core.formatPlanner.list({ ...item, metadata: normalized.metadata },
				{ includeAdaptive: true, dedupe: false })
				.some((format) => format.capability.canDownload)));
		const code = usable ? null
			: audioTrackId ? "AUDIO_TRACK_UNAVAILABLE"
			: pageResult?.resolverMeta?.pageCipherCount ? "SIGNATURE_UNSUPPORTED"
			: pageResult?.resolverMeta?.pageSabrOnly ? "SABR_ONLY"
			: "FORMAT_UNAVAILABLE";
		const errors = {
			AUDIO_TRACK_UNAVAILABLE: "Выбранная звуковая дорожка недоступна для скачивания",
			SIGNATURE_UNSUPPORTED: "Форматы требуют неподдерживаемой подписи",
			SABR_ONLY: "YouTube предоставил только поток SABR",
			FORMAT_UNAVAILABLE: "YouTube не отдал доступные форматы",
		};
		return { entity: normalized, code, error: code ? errors[code] : null };
	}
	globalThis.appYaYoutubeResolveMedia = resolveYoutubeMedia;

	function resolveYouTube(message, sender, sendResponse) {
		const senderUrl = sender?.tab?.url;
		const videoId = String(
			message.data?.videoId || message.data?.pageRef?.id || "",
		);
		let parsedSender;
		try {
			parsedSender = new URL(senderUrl);
		} catch (_) {}
		if (
			!sender?.tab?.id ||
			!parsedSender ||
			!/(^|\.)youtube\.com$/i.test(parsedSender.hostname) ||
			!/^[-\w]{11}$/.test(videoId)
		) {
			sendResponse({
				success: false,
				error: "Не удалось определить медиа",
			});
			return true;
		}

		const resolveFunc = globalThis.appYaYoutubeResolvePageData;
		if (typeof resolveFunc !== "function") {
			sendResponse({
				success: false,
				error: "YouTube resolver не загружен",
			});
			return true;
		}

		const pagePromise = chrome.scripting
			.executeScript({
				target: { tabId: sender.tab.id },
				files: ["js/sites/youtube/media.js"],
				world: "MAIN",
			})
			.then(() =>
				chrome.scripting.executeScript({
					target: { tabId: sender.tab.id },
					func: resolveFunc,
					args: [
						videoId,
						globalThis.appYaYoutubeMedia.getInnertubeClientProfiles(),
					],
					world: "MAIN",
				}),
			)
			.then((results) => results?.[0]?.result || null)
			.catch((error) => {
				console.warn(
					"[appYa/youtube] MAIN resolver failed:",
					error?.message || "unknown error",
				);
				return null;
			});

		let pageTimeoutId;
		const pageTimeout = new Promise((resolve) => {
			pageTimeoutId = setTimeout(() => resolve(null), 9000);
		});
		Promise.race([pagePromise, pageTimeout])
			.then(async (pageResult) => {
				const result = await resolveYoutubeMedia(videoId, {
					pageResult,
				});
				if (!result.entity) {
					sendResponse({
						success: false,
						code: result.code || "FORMAT_UNAVAILABLE",
						error:
							result.error ||
							"YouTube не отдал доступные форматы",
					});
					return;
				}
				sendResponse({ success: true, entity: result.entity,
					code: result.code, error: result.error });
			})
			.catch((error) => {
				console.warn(
					"[appYa/youtube] Resolver failed:",
					error?.message || "unknown error",
				);
				sendResponse({
					success: false,
					error: error?.message || "Не удалось определить медиа",
				});
			})
			.finally(() => clearTimeout(pageTimeoutId));
		return true;
	}

	if (core.sources?.get) {
		core.sources.get("youtube").resolve = resolveYouTube;
		const source = core.sources.get("youtube");
		source.refreshQueuedTask = async (task, enqueuedAt) => {
			if (!task || !["video", "audio"].includes(task.kind)) return task;
			const expiresSoon = [task.url, task.audioUrl].filter(Boolean).some((value) => {
				try {
					const expires = Number(new URL(value).searchParams.get("expire"));
					return expires > 0 && expires * 1000 <= Date.now() + 10 * 60 * 1000;
				} catch (_) { return false; }
			});
			if (!expiresSoon && Date.now() - (Number(enqueuedAt) || Date.now()) < 30 * 60 * 1000)
				return task;
			const { entity } = await resolveYoutubeMedia(task.entityId, { audioTrackId: task.audioTrackId });
			const item = entity?.items?.find((candidate) => candidate.id === task.itemId);
			const selected = item && core.formatPlanner.list({ ...item, kind: task.kind,
				metadata: entity.metadata }, { includeAdaptive: true, dedupe: false })
				.find((format) => format.id === task.formatId && format.capability.canDownload);
			if (!selected) throw new Error("Selected YouTube format is no longer available");
			const refreshed = core.downloadPlanner.plan({
				entity,
				item: { ...item, kind: task.kind, metadata: entity.metadata,
					embedVideoMetadata: false },
				selection: { formatId: task.formatId },
				kind: task.kind,
			});
			if (!refreshed || refreshed.formatId !== task.formatId)
				throw new Error("Selected YouTube format could not be refreshed");
			return core.validateDownloadTask({
				...refreshed,
				filename: task.kind === "audio" ? task.filename.replace(/\.[a-z0-9]+$/i, ".mp3") : task.filename,
				title: task.title,
				author: task.author,
				publishDate: task.publishDate,
				description: task.description,
			});
		};
	}
	const processor = core.sources?.get("youtube");
	const hasOffscreen = Boolean(globalThis.chrome?.offscreen?.createDocument);
	const offscreenPath = "html/media-offscreen.html";
	const offscreenUrl = () => chrome.runtime.getURL(offscreenPath);
	const runs = new Map();
	let nextRun = 0;
	const pendingSave = () => ({ success: true, pending: true });
	const timedOut = { success: false, code: "SITE_DOWNLOAD_TIMEOUT", error: "YouTube processing stopped responding" };
	const phases = { downloading: 0, video: 0, audio: 1, muxing: 2, tagging: 2, processing: 2, handoff: 3, saving: 3 };

	async function withDeadline(operation, milliseconds) {
		let timer;
		try {
			return await Promise.race([Promise.resolve().then(operation), new Promise((resolve) => {
				timer = setTimeout(() => resolve(timedOut), milliseconds);
			})]);
		} finally {
			clearTimeout(timer);
		}
	}

	function ensureOffscreen() {
		if (globalThis.appYaOffscreenCreating) return globalThis.appYaOffscreenCreating;
		const creating = withDeadline(async () => {
			const contexts = await chrome.runtime.getContexts?.({
				contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl()],
			});
			if (contexts?.length || (!contexts && await chrome.offscreen.hasDocument?.())) return;
			await chrome.offscreen.createDocument({
				url: offscreenPath, reasons: ["BLOBS"],
				justification: "Download and merge YouTube media after its tab navigates or closes",
			});
		}, 10000).finally(() => {
			if (globalThis.appYaOffscreenCreating === creating) globalThis.appYaOffscreenCreating = null;
		});
		globalThis.appYaOffscreenCreating = creating;
		return creating;
	}

	function matchesRun(taskId, runId, sender) {
		const run = runs.get(taskId);
		if (!run || run.closed || run.runId !== runId) return null;
		if (run.route === "offscreen" ? sender?.url !== offscreenUrl() : sender?.tab?.id !== run.tabId)
			return null;
		return run;
	}

	function settleRun(run, result) {
		if (run.closed) return false;
		run.closed = true;
		clearTimeout(run.timer);
		if (run.keepAlive) clearInterval(run.keepAlive);
		run.resolve(result);
		return true;
	}

	function stopRun(run) {
		run.stopping = true;
		try {
			if (run.route === "offscreen") {
				chrome.runtime.sendMessage({ target: "appya.youtube.offscreen",
					action: "cancel", taskId: run.taskId, runId: run.runId })?.catch?.(() => {});
			} else {
				chrome.tabs?.sendMessage(run.tabId,
					{ action: "appya.media.cancel-tab", taskId: run.taskId, runId: run.runId },
					() => void chrome.runtime?.lastError)?.catch?.(() => {});
			}
		} catch (_) {}
	}

	function armWatchdog(run) {
		clearTimeout(run.timer);
		run.timer = setTimeout(() => {
			const job = globalThis.mediaJobTracker?.jobs?.[run.taskId];
			// Once the browser owns the file, the normal download tracker monitors it.
			if (Number.isInteger(job?.downloadId)) settleRun(run, pendingSave());
			else if (settleRun(run, timedOut)) stopRun(run);
		}, 120000);
	}

	async function processRun(task, tabId, route) {
		const taskId = core.createMediaTaskId(task);
		const runId = globalThis.crypto?.randomUUID?.() || `${Date.now()}:${++nextRun}`;
		const run = { taskId, tabId, route, runId,
			closed: false, stage: 0, bytes: 0, percent: -1 };
		const result = new Promise((resolve) => { run.resolve = resolve; });
		runs.set(taskId, run);
		armWatchdog(run);
		// Keep the in-memory watchdog alive even if the offscreen document goes silent.
		if (hasOffscreen && chrome.runtime.getPlatformInfo)
			run.keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
		try {
			if (route === "offscreen") {
				const submit = async () => {
					try { return await chrome.runtime.sendMessage({ target: "appya.youtube.offscreen",
						action: "run", job: task, runId: run.runId }); }
					catch (error) { return { success: false, unavailable: true, error: error?.message }; }
				};
				const accepted = await withDeadline(() => Promise.race([result, submit()]), 8000);
				if (run.closed) return await result;
				if (accepted === timedOut) {
					settleRun(run, timedOut);
					stopRun(run);
				} else if (!accepted?.accepted) {
					settleRun(run, accepted || { success: false, error: "Offscreen worker did not accept the download" });
				}
			} else {
				try {
					const sent = chrome.tabs.sendMessage(tabId, { action: "appya.download-via-tab", job: task, runId: run.runId },
						(response) => settleRun(run, response || {
							success: false, error: chrome.runtime?.lastError?.message || "Video tab did not answer",
						}));
					sent?.then?.((response) => settleRun(run, response),
						(error) => settleRun(run, { success: false, error: error?.message }));
				} catch (error) {
					settleRun(run, { success: false, error: error?.message });
				}
			}
			const response = await result;
			if (route === "tab" && run.stopping && dnr)
				await withDeadline(() => clearDownloadNetworkRule(task, tabId, run.runId), 3000).catch(() => {});
			return response;
		} finally {
			if (runs.get(taskId) === run) runs.delete(taskId);
		}
	}

	if (processor) {
		processor.survivesTabClose = hasOffscreen;
		processor.cancelHandlesTab = true;
		processor.dispatchProcessed = async (task, tabId) => {
			const taskId = core.createMediaTaskId(task);
			const mayRun = () => {
				const job = globalThis.mediaJobTracker?.jobs?.[taskId];
				return !job || core.jobState?.isActive?.(job) !== false;
			};
			let failure = { success: false, error: "Video tab is unavailable for processing" };
			if (hasOffscreen) {
				try {
					const ready = await withDeadline(ensureOffscreen, 10000);
					if (ready === timedOut) return timedOut;
					if (!mayRun()) return { success: false, error: "Download cancelled" };
					failure = await processRun(task, tabId, "offscreen");
					if (!failure?.unavailable && failure?.code !== "MEDIA_FETCH_FAILED") return failure;
				} catch (error) {
					console.warn("[appYa/youtube] Offscreen processing unavailable:", error?.message || "error");
				}
			}
			if (!tabId || !mayRun()) return failure;
			if (chrome.tabs?.get) {
				try {
					const tab = await withDeadline(() => chrome.tabs.get(tabId), 8000);
					if (tab === timedOut || !processor.validateTaskSender?.(task, { tab })) return failure;
				} catch (_) { return failure; }
			}
			if (!mayRun()) return failure;
			return processRun(task, tabId, "tab");
		};
		processor.cancelProcessed = (taskId) => {
			const run = runs.get(taskId);
			if (run && !run.closed) stopRun(run);
		};
		processor.onJobTerminal = (job) => {
			const run = runs.get(job.taskId);
			if (run && !run.closed && !run.stopping && job.state !== "completed") stopRun(run);
			if (run) settleRun(run, job.state === "completed"
				? pendingSave() : { success: false, error: job.error || "Download interrupted" });
			if (hasOffscreen) chrome.runtime.sendMessage({ action: "appya.media-job-update", job }).catch(() => {});
		};
		processor.acceptProcessingMessage = (task, data, sender) => {
			const run = matchesRun(core.createMediaTaskId(task), data.runId, sender);
			if (!run) return false;
			// Only newer bytes or a forward processing phase count as activity.
			const bytes = Number(data.bytesReceived) || 0;
			const stage = phases[data.phase] ?? -1;
			const percent = Number.isFinite(data.percent) ? data.percent : -1;
			if (bytes > run.bytes || stage > run.stage || (stage >= 2 && stage === run.stage && percent > run.percent))
				armWatchdog(run);
			run.bytes = Math.max(run.bytes, bytes);
			if (stage > run.stage) run.percent = percent;
			else if (stage === run.stage) run.percent = Math.max(run.percent, percent);
			run.stage = Math.max(run.stage, stage);
			return true;
		};
	}

	if (globalThis.messageRouter?.register) {
		globalThis.messageRouter.register("appya.youtube.offscreen.heartbeat", (_message, sender, sendResponse) => {
			sendResponse({ success: sender?.url === chrome.runtime.getURL("html/media-offscreen.html") });
			return true;
		});
		globalThis.messageRouter.register("appya.youtube.offscreen.result", (message, sender, sendResponse) => {
			const run = matchesRun(message.data?.taskId, message.data?.runId, sender);
			sendResponse({ success: Boolean(run?.route === "offscreen" && settleRun(run, message.data)) });
			return true;
		});
		globalThis.messageRouter.register("appya.youtube.offscreen.save", (message, sender, sendResponse) => {
			const task = core.validateDownloadTask(message.data?.task);
			const blobUrl = String(message.data?.blobUrl || "");
			const taskId = task && core.createMediaTaskId(task);
			const job = globalThis.mediaJobTracker?.jobs?.[taskId];
			const run = matchesRun(taskId, message.data?.runId, sender);
			if (run?.route !== "offscreen" || task?.source !== "youtube" ||
				!blobUrl.startsWith(`blob:${chrome.runtime.getURL("")}`) ||
				!core.jobState.isActive(job)) {
				sendResponse({ success: false, error: "Invalid offscreen download" });
				return true;
			}
			job.processingRunId = run.runId;
			globalThis.mediaJobTracker.registerPendingFilename(blobUrl, task.filename, taskId);
			chrome.downloads.download({
				url: blobUrl,
				filename: task.filename,
				saveAs: false,
				conflictAction: "uniquify",
			}, (downloadId) => {
				const error = chrome.runtime.lastError?.message;
				if (error || !Number.isInteger(downloadId)) {
					sendResponse({ success: false, error: error || "Browser did not create a download" });
					return;
				}
				if (run.closed || !core.jobState.isActive(job)) {
					chrome.downloads.cancel?.(downloadId, () => void chrome.runtime?.lastError);
					sendResponse({ success: false, error: "Offscreen download expired" });
					return;
				}
				globalThis.mediaJobTracker.start(task, downloadId, job.tabId)
					.catch((failure) => globalThis.mediaJobTracker.fail(task, failure));
				// A confirmed browser handoff is enough even if the worker's result is lost.
				settleRun(run, pendingSave());
				sendResponse({ success: true, downloadId });
			});
			return true;
		});
		globalThis.messageRouter.register(
			["appya.youtube.network.acquire", "appya.youtube.network.release"],
			(message, sender, sendResponse) => {
				const task = core.validateDownloadTask(message.data?.task);
				const source = core.sources?.get("youtube");
				const runId = message.data?.runId;
				if (!task || task.source !== "youtube" || !sender?.tab?.id ||
					!source?.validateTaskSender?.(task, sender)) {
					sendResponse({ success: false, error: "Некорректная задача YouTube" });
					return true;
				}
				if (runId && message.action === "appya.youtube.network.acquire" &&
					!matchesRun(core.createMediaTaskId(task), runId, sender)) {
					sendResponse({ success: false, error: "Этот запуск загрузки завершён" });
					return true;
				}
				const operation = message.action === "appya.youtube.network.acquire"
					? setDownloadNetworkRule(task, sender.tab.id, runId)
					: clearDownloadNetworkRule(task, sender.tab.id, runId);
				operation.then(
					() => sendResponse({ success: true }),
					(error) => sendResponse({ success: false, error: error?.message || "Ошибка правил сети" }),
				);
				return true;
			},
		);
		globalThis.messageRouter.register(
			["appya.resolve-youtube"],
			(message, sender, sendResponse) => {
				return resolveYouTube(message, sender, sendResponse);
			},
		);
	}
})();
