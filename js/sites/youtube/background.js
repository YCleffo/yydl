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
		if (runId && !core.sources.get(task.source)?.matchesProcessingRun?.(taskId, runId, { tab: { id: tabId } }))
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
		const videoId = String(
			message.data?.videoId || message.data?.pageRef?.id || "",
		);
		if (!/^[-\w]{11}$/.test(videoId)) {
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

		core.withResponseTimeout(() => pagePromise, 9000)
			.catch(() => null)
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
			});
		return true;
	}

	if (core.sources?.get) {
		const source = core.sources.get("youtube");
		source.resolve = resolveYouTube;
		if (dnr) source.clearTabNetworkRule = clearDownloadNetworkRule;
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

	if (globalThis.messageRouter?.register) {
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
					!source.matchesProcessingRun?.(core.createMediaTaskId(task), runId, sender)) {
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
	}
})();
