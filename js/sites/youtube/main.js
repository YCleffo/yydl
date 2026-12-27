(() => {
	async function resolvePageData(requestedVideoId, innertubeProfiles) {
		const host = globalThis.location?.hostname || "";
		if (!/(^|\.)youtube\.com$/i.test(host))
			return { error: "unsupported-site" };
		const url = new URL(globalThis.location.href);
		const match = url.pathname.match(/^\/shorts\/([\w-]{11})/);
		const videoId = match?.[1] || url.searchParams.get("v") || "";
		if (!/^[\w-]{11}$/.test(videoId) || videoId !== requestedVideoId) {
			return { error: "video-changed" };
		}

		const capturedPlayer = globalThis.appYaYoutubeCapturedPlayers?.get?.(videoId);
		const activeShortsRoot =
			document.querySelector?.(
				"ytd-reel-video-renderer[is-active], yt-shorts-video-view-model[is-active], ytd-shorts[is-active]",
			) || null;
		const candidates = [
			document
				.querySelector(".html5-video-player")
				?.getPlayerResponse?.(),
			document.querySelector("#shorts-player")?.getPlayerResponse?.(),
			document.getElementById?.("movie_player")?.getPlayerResponse?.(),
			document
				.querySelector("video")
				?.closest?.(".html5-video-player")
				?.getPlayerResponse?.(),
			activeShortsRoot?.data?.playerResponse,
			activeShortsRoot?.playerResponse,
			document.querySelector("ytd-reel-video-renderer[is-active]")?.data
				?.playerResponse,
			document.querySelector("ytd-reel-video-renderer[is-active]")
				?.playerResponse,
			document.querySelector("ytd-shorts[is-active]")?.data
				?.playerResponse,
			document
				.querySelector("reel-action-bar-view-model")
				?.closest?.(
					"ytd-reel-video-renderer, ytd-shorts, yt-shorts-video-view-model",
				)?.data?.playerResponse,
			document.querySelector("ytd-watch-flexy")?.playerResponse,
			globalThis.ytInitialPlayerResponse,
			capturedPlayer,
		];
		const matchingPlayers = candidates.filter(
			(item) => item?.videoDetails?.videoId === videoId,
		);
		if (matchingPlayers.some((item) =>
			item.streamingData?.drmFamilies?.length ||
			item.streamingData?.licenseInfos?.length))
			return { error: "protected-media" };
		const player = matchingPlayers[0] || null;
		const fallbackTitle = document
			.querySelector(
				"ytd-watch-metadata h1 yt-formatted-string, ytd-watch-metadata h1, ytd-reel-video-renderer[is-active] #overlay yt-formatted-string, ytd-reel-video-renderer[is-active] .title, ytd-reel-video-renderer[is-active] h2, yt-shorts-video-view-model[is-active] #overlay yt-formatted-string, yt-shorts-video-view-model[is-active] h2, ytd-shorts[is-active] #overlay yt-formatted-string, .ytwReelPlayerOverlayViewModelHostTitle",
			)
			?.textContent?.trim();
		const fallbackAuthor = document
			.querySelector(
				"ytd-watch-metadata #channel-name a, ytd-watch-metadata ytd-channel-name a, ytd-reel-video-renderer[is-active] #channel-name a, ytd-reel-video-renderer[is-active] ytd-channel-name a, ytd-reel-video-renderer[is-active] .channel-name a, yt-shorts-video-view-model[is-active] #channel-name a, yt-shorts-video-view-model[is-active] ytd-channel-name a, .ytwReelPlayerOverlayViewModelHostChannelName a",
			)
			?.textContent?.trim();
		const status = player?.playabilityStatus?.status;
		if (status && status !== "OK") return { error: "media-unavailable" };

		let details = player?.videoDetails || {};
		let microformat = player?.microformat || null;
		let rawFormats = Array.isArray(player?.streamingData?.formats)
			? player.streamingData.formats
			: [];
		let rawAdaptive = Array.isArray(player?.streamingData?.adaptiveFormats)
			? player.streamingData.adaptiveFormats
			: [];
		let publishDate =
			String(
				microformat?.playerMicroformatRenderer?.publishDate ||
					microformat?.playerMicroformatRenderer?.uploadDate ||
					document.querySelector?.('meta[itemprop="datePublished"]')
						?.content ||
					document.querySelector?.('meta[itemprop="uploadDate"]')
						?.content ||
					"",
			).match(/^\d{4}-\d{2}-\d{2}/)?.[0] || "";
		let description = String(
			details?.shortDescription ||
				document.querySelector?.('meta[itemprop="description"]')
					?.content ||
				document.querySelector?.(
					"#description-inline-expander, ytd-text-inline-expander",
				)?.textContent ||
				"",
		).trim();
		const protectedContent = Boolean(
			player?.streamingData?.drmFamilies?.length ||
			player?.streamingData?.licenseInfos?.length,
		);
		if (protectedContent) return { error: "protected-media" };

		const ytMedia = globalThis.appYaYoutubeMedia;
		const selectedAudioTrack = ytMedia.readPlayerAudioTrack(videoId);
		const preferredAudioTrack = () => ytMedia.preferredAudioTrack([...rawFormats, ...rawAdaptive], selectedAudioTrack);
		const makeResult = () => {
			const playable = (rawFormats || [])
				.map((format) => ytMedia.describeFormat(format, "single"))
				.filter(
					(format) =>
						format?.url &&
						ytMedia.isTrustedMediaUrl(format.url) &&
						format.kind === "video" &&
						format.hasVideo &&
						format.hasAudio,
				);

			const adaptiveFormats = (rawAdaptive || [])
				.map((format) => ytMedia.describeFormat(format, "adaptive"))
				.filter(
					(format) =>
						format?.url &&
						ytMedia.isTrustedMediaUrl(format.url) &&
						(format.kind === "audio" || format.kind === "video"),
				);

			const thumbnails =
				ytMedia.buildThumbnailCandidates(
					videoId,
					details.thumbnail?.thumbnails,
					microformat?.playerMicroformatRenderer?.thumbnail
						?.thumbnails,
				) || [];
			const thumbnail = thumbnails[0]?.url;

			const mediaList = [...playable];
			if (mediaList.length === 0) {
				const bestAdaptiveVideo = adaptiveFormats.find(
					(f) => f.kind === "video" && f.url,
				);
				if (bestAdaptiveVideo) mediaList.push(bestAdaptiveVideo);
			}

			let apiKey = "";
			let visitorData = "";
			let signatureTimestamp = 0;
			let playerJsUrl = "";
			try {
				apiKey = String(
					globalThis.ytcfg?.get?.("INNERTUBE_API_KEY") || "",
				);
				visitorData = String(
					globalThis.ytcfg?.get?.("VISITOR_DATA") ||
						globalThis.ytcfg?.get?.("INNERTUBE_CONTEXT")?.client
							?.visitorData ||
						"",
				);
				signatureTimestamp =
					Number(globalThis.ytcfg?.get?.("STS")) || 0;
				playerJsUrl = String(
					globalThis.ytcfg?.get?.("PLAYER_JS_URL") || "",
				);
				if (!playerJsUrl) {
					const configs = globalThis.ytcfg?.get?.(
						"WEB_PLAYER_CONTEXT_CONFIGS",
					);
					if (configs && typeof configs === "object") {
						for (const value of Object.values(configs)) {
							if (value?.jsUrl) {
								playerJsUrl = String(value.jsUrl);
								break;
							}
						}
					}
				}
			} catch (_) {}
			if (!playerJsUrl) {
				const script = Array.from(document.scripts || []).find((item) =>
					/\/s\/player\/.+\/(?:base|player[^/]*)\.js(?:\?|$)/.test(
						String(item?.src || ""),
					),
				);
				if (script?.src) playerJsUrl = String(script.src);
			}
			if (playerJsUrl && playerJsUrl.startsWith("/"))
				playerJsUrl = `https://www.youtube.com${playerJsUrl}`;

			return {
				entity: {
					source: "youtube",
					type: "video",
					id: videoId,
					pageUrl: globalThis.location.href,
					title: String(
						details.title || fallbackTitle || "YouTube video",
					).slice(0, 300),
					author: String(
						details.author || fallbackAuthor || "YouTube",
					).slice(0, 160),
					publishDate,
					description: description.slice(0, 5000),
					thumbnail,
					thumbnails,
					items: [
						{
							id: `${videoId}:0`,
							index: 0,
							kind: "video",
							representations: mediaList,
							thumbnails,
						},
					],
					metadata: {
						adaptiveFormats,
						audioTrackId: preferredAudioTrack(),
						publishDate,
						description: description.slice(0, 5000),
					},
				},
				resolverMeta: {
					apiKey,
					visitorData,
					signatureTimestamp,
					playerJsUrl,
					pageFormatCount: rawFormats.length,
					pageAdaptiveCount: rawAdaptive.length,
					pageCipherCount: [...rawFormats, ...rawAdaptive].filter(
						(item) => item?.signatureCipher || item?.cipher,
					).length,
					pageSabrOnly: Boolean(player?.streamingData?.serverAbrStreamingUrl) &&
						!rawFormats.some((item) => item?.url) &&
						!rawAdaptive.some((item) => item?.url),
				},
			};
		};

		const initialResult = makeResult();
		if (typeof fetch !== "function") return initialResult;
		const profiles =
			Array.isArray(innertubeProfiles) && innertubeProfiles.length
				? innertubeProfiles
				: ytMedia.getInnertubeClientProfiles();
		const profileResults = [];
		const fetchProfile = async (profile) => {
			const request = ytMedia.buildInnertubePlayerRequest(
				profile,
				videoId,
				initialResult.resolverMeta,
			);
			if (!request) return null;
			let timer;
			const controller =
				typeof AbortController === "function"
					? new AbortController()
					: null;
			try {
				if (controller)
					timer = setTimeout(() => controller.abort(), 3500);
				const response = await fetch(request.url, {
					method: "POST",
					headers: request.headers,
					credentials: "same-origin",
					body: JSON.stringify(request.body),
					...(controller ? { signal: controller.signal } : {}),
				});
				if (!response.ok) {
					profileResults.push(
						`${profile.id}:HTTP ${response.status}`,
					);
					return null;
				}
				const data = await response.json();
				const status = data?.playabilityStatus?.status || "OK";
				profileResults.push(`${profile.id}:${status}`);
				return status === "OK" ? data : null;
			} catch (error) {
				profileResults.push(`${profile.id}:${error?.name || "error"}`);
				return null;
			} finally {
				if (timer) clearTimeout(timer);
			}
		};
		let profileFormats = [];
		let profileAdaptive = [];
		const hasUsableMedia = () => {
			const preferred = preferredAudioTrack();
			const matchesAudio = (rep) => !preferred || rep.audioTrackId === preferred;
			const direct = profileFormats.some((format) => {
				const rep = ytMedia.describeFormat(format, "single");
				return rep?.url && rep.hasVideo && rep.hasAudio && matchesAudio(rep);
			});
			const adaptive = profileAdaptive.map((format) =>
				ytMedia.describeFormat(format, "adaptive"));
			return direct || (adaptive.some((rep) => rep?.url && rep.kind === "video" && rep.container === "mp4") &&
				adaptive.some((rep) => rep?.url && rep.kind === "audio" && rep.container === "m4a" && matchesAudio(rep)));
		};
		for (let start = 0; start < Math.min(4, profiles.length); start += 2) {
			const responses = await Promise.all(
				profiles.slice(start, start + 2).map(fetchProfile),
			);
			for (const data of responses) {
				if (!data) continue;
				profileFormats = ytMedia.mergeRawFormats(
					profileFormats, data.streamingData?.formats || [],
				);
				profileAdaptive = ytMedia.mergeRawFormats(
					profileAdaptive, data.streamingData?.adaptiveFormats || [],
				);
				rawFormats = ytMedia.mergeRawFormats(
					data.streamingData?.formats || [], rawFormats,
				);
				rawAdaptive = ytMedia.mergeRawFormats(
					data.streamingData?.adaptiveFormats || [], rawAdaptive,
				);
				if (data.videoDetails) {
					details = { ...details, ...data.videoDetails };
					if (!description && data.videoDetails.shortDescription)
						description = String(data.videoDetails.shortDescription);
				}
				if (data.microformat) microformat = data.microformat;
				const nextDate = String(
					data.microformat?.playerMicroformatRenderer?.publishDate ||
						data.microformat?.playerMicroformatRenderer?.uploadDate ||
						"",
				).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
				if (nextDate) publishDate = nextDate;
			}
			if (hasUsableMedia()) break;
		}
		const result = makeResult();
		result.resolverMeta.profileResults = profileResults;
		return result;
	}

	globalThis.appYaYoutubeResolvePageData = resolvePageData;
})();
