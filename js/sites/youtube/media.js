(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	const INNERTUBE_CLIENT_PROFILES = Object.freeze([
		// Prefer clients which currently expose ordinary HTTPS formats without a mandatory
		// GVS PO token. Keep the exact client user-agent in the request context: YouTube
		// uses it when deciding which playback representation to return.
		Object.freeze({
			id: "visionos",
			clientNameId: 101,
			requireJsPlayer: false,
			client: Object.freeze({
				clientName: "VISIONOS",
				clientVersion: "1.02",
				deviceMake: "Apple",
				deviceModel: "RealityDevice17,1",
				userAgent:
					"Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
				osName: "visionOS",
				osVersion: "26.5.23O471",
			}),
		}),
		Object.freeze({
			id: "android",
			clientNameId: 3,
			requireJsPlayer: false,
			client: Object.freeze({
				clientName: "ANDROID",
				clientVersion: "21.26.364",
				androidSdkVersion: 30,
				userAgent:
					"com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip",
				osName: "Android",
				osVersion: "11",
			}),
		}),
		Object.freeze({
			id: "web_embedded",
			clientNameId: 56,
			client: Object.freeze({
				clientName: "WEB_EMBEDDED_PLAYER",
				clientVersion: "2.20260708.00.00",
				userAgent:
					"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.5 Safari/605.1.15,gzip(gfe)",
			}),
			thirdParty: Object.freeze({ embedUrl: "https://www.reddit.com/" }),
		}),
		Object.freeze({
			id: "tv_downgraded",
			clientNameId: 7,
			client: Object.freeze({
				clientName: "TVHTML5",
				clientVersion: "5.20260707",
				userAgent: "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
			}),
		}),
		Object.freeze({
			id: "tv",
			clientNameId: 7,
			client: Object.freeze({
				clientName: "TVHTML5",
				clientVersion: "7.20260707.07.00",
				userAgent:
					"Mozilla/5.0 (ChromiumStylePlatform) Cobalt/25.lts.30.1034943-gold (unlike Gecko), Unknown_TV_Unknown_0/Unknown (Unknown, Unknown)",
			}),
		}),
	]);

	function getInnertubeClientProfiles() {
		const preferred = ["visionos", "web_embedded", "android", "tv_downgraded", "tv"];
		return [...INNERTUBE_CLIENT_PROFILES]
			.sort((a, b) => preferred.indexOf(a.id) - preferred.indexOf(b.id))
			.map((profile) => ({
				...profile,
				client: { ...profile.client },
				...(profile.thirdParty
					? { thirdParty: { ...profile.thirdParty } }
					: {}),
			}));
	}

	function buildInnertubePlayerRequest(profile, videoId, runtimeMeta = {}) {
		if (
			!profile?.client?.clientName ||
			!profile?.client?.clientVersion ||
			!/^[\w-]{11}$/.test(String(videoId || ""))
		)
			return null;
		const client = { ...profile.client, hl: "en", gl: "US" };
		if (runtimeMeta.visitorData && !client.visitorData)
			client.visitorData = String(runtimeMeta.visitorData);
		const context = { client };
		if (profile.thirdParty) context.thirdParty = { ...profile.thirdParty };

		const body = {
			context,
			videoId: String(videoId),
			contentCheckOk: true,
			racyCheckOk: true,
		};
		const playback = { html5Preference: "HTML5_PREF_WANTS" };
		const signatureTimestamp = Number(runtimeMeta.signatureTimestamp) || 0;
		if (signatureTimestamp > 0 && profile.requireJsPlayer !== false)
			playback.signatureTimestamp = signatureTimestamp;
		body.playbackContext = { contentPlaybackContext: playback };

		const headers = {
			"Content-Type": "application/json",
			"X-YouTube-Client-Name": String(profile.clientNameId || ""),
			"X-YouTube-Client-Version": String(client.clientVersion),
		};
		if (runtimeMeta.visitorData)
			headers["X-Goog-Visitor-Id"] = String(runtimeMeta.visitorData);
		const apiKey = String(
			runtimeMeta.apiKey || "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8",
		);

		return {
			url: `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`,
			headers,
			body,
			credentials: "omit",
		};
	}

	function parseVideoId(input) {
		if (!input) return null;
		if (typeof input !== "string") {
			if (input.href) input = input.href;
			else return null;
		}
		const str = String(input).trim();
		if (/^[\w-]{11}$/.test(str)) return str;
		try {
			const parsed = new URL(str, "https://www.youtube.com");
			const shortMatch = parsed.pathname.match(
				/^\/shorts\/([\w-]{11})(?:\/|$)/,
			);
			if (shortMatch && /^[\w-]{11}$/.test(shortMatch[1]))
				return shortMatch[1];
			if (parsed.hostname === "youtu.be") {
				const id = parsed.pathname.slice(1).split("/")[0];
				if (/^[\w-]{11}$/.test(id)) return id;
			}
			const v = parsed.searchParams.get("v");
			if (v && /^[\w-]{11}$/.test(v)) return v;
		} catch (_) {}
		return null;
	}

	function isTrustedMediaUrl(value) {
		if (!value || typeof value !== "string") return false;
		try {
			const parsed = new URL(value);
			return (
				parsed.protocol === "https:" &&
				/(^|\.)googlevideo\.com$/i.test(parsed.hostname)
			);
		} catch (_) {
			return false;
		}
	}

	function isTrustedThumbnailUrl(value) {
		if (!value || typeof value !== "string") return false;
		try {
			const parsed = new URL(value);
			return (
				parsed.protocol === "https:" &&
				(parsed.hostname === "i.ytimg.com" ||
					parsed.hostname.endsWith(".ytimg.com"))
			);
		} catch (_) {
			return false;
		}
	}

	const cleanAudioTrackId = (value) => /^[\w-]+\.\d+$/.test(String(value || ""))
		? String(value) : null;

	function readPlayerAudioTrack(videoId) {
		for (const player of document.querySelectorAll?.(".html5-video-player, #movie_player, #shorts-player") || []) {
			const currentId = player.getVideoData?.()?.video_id ||
				player.getPlayerResponse?.()?.videoDetails?.videoId;
			if (currentId !== videoId) continue;
			const track = player.getAudioTrack?.();
			const id = cleanAudioTrackId(track?.dc?.id || track?.audioTrackId || track?.id);
			if (id) return id;
		}
		return null;
	}

	function preferredAudioTrack(formats, selected) {
		const active = cleanAudioTrackId(selected);
		if (active) return active;
		const tracks = formats.filter((format) => cleanAudioTrackId(format?.audioTrack?.id));
		// A fallback client's default can itself be a dub. Prefer the original across profiles.
		const original = tracks.find((format) => {
			const tags = isTrustedMediaUrl(format.url) && new URL(format.url).searchParams.get("xtags");
			return tags && tags.split(":").includes("acont=original");
		});
		return (original || tracks.find((f) => f.audioTrack.audioIsDefault && !f.audioTrack.isAutoDubbed) ||
			tracks.find((f) => f.audioTrack.audioIsDefault) || tracks[0])?.audioTrack.id || null;
	}

	function describeFormat(format, delivery) {
		if (!format || typeof format !== "object") return null;
		// If URL is encrypted with signatureCipher and not deciphered, do NOT forge a downloadable URL
		const hasCipher = Boolean(format.signatureCipher || format.cipher);
		let url = format.url;
		if (!url && hasCipher) {
			// Encrypted signatureCipher without deciphering is unusable for direct download
			url = null;
		}
		if (url && !isTrustedMediaUrl(url)) {
			url = null;
		}
		const expireSeconds = url ? Number(new URL(url).searchParams.get("expire")) : 0;

		const mimeType = String(format.mimeType || "");
		const mime = mimeType.split(";")[0].trim().toLowerCase();
		const codecs = (mimeType.match(/codecs="([^"]+)"/)?.[1] || "")
			.split(",")
			.map((part) => part.trim().toLowerCase());
		const videoCodec =
			codecs.find((part) => /^(?:avc1|vp0?9|av01)/i.test(part)) || "";
		const audioCodec =
			codecs.find((part) => /^(?:mp4a|opus|vorbis)/i.test(part)) || "";
		const isVideoMime = mime.startsWith("video/");
		const isAudioMime = mime.startsWith("audio/");
		const kind = isAudioMime ? "audio" : "video";
		const container = mime.includes("webm") ? "webm" : isAudioMime ? "m4a" : "mp4";

		const hasVideo = isVideoMime || Boolean(videoCodec);
		const hasAudio =
			isAudioMime ||
			Boolean(audioCodec) ||
			mimeType.toLowerCase().includes("mp4a") ||
			mimeType.toLowerCase().includes("opus");
		const audioTrackId = cleanAudioTrackId(format.audioTrack?.id);
		const id = format.itag || `${delivery}:${format.height || 0}:${container}`;

		return {
			id: audioTrackId ? `${id}:${audioTrackId}` : String(id),
			...(audioTrackId ? { audioTrackId } : {}),
			kind,
			url: url || null,
			mime,
			container,
			ext: container,
			width: Number(format.width) || undefined,
			height: Number(format.height) || undefined,
			fps: Number(format.fps) || undefined,
			bitrate: Number(format.bitrate) || undefined,
			contentLength: Number(format.contentLength) || undefined,
			...(Number.isFinite(expireSeconds) && expireSeconds > 0
				? { expiresAt: expireSeconds * 1000 }
				: {}),
			quality: String(
				format.qualityLabel ||
					format.audioQuality ||
					(format.height ? `${format.height}p` : ""),
			),
			videoCodec,
			audioCodec,
			hasVideo,
			hasAudio,
			delivery,
			requiresMerge: delivery === "adaptive",
			isEncrypted: hasCipher && !format.url,
		};
	}

	function buildThumbnailCandidates(
		videoId,
		playerThumbnails = [],
		microformatThumbnails = [],
	) {
		if (!videoId) return [];
		const list = [];
		const seen = new Map();

		const add = (candidate) => {
			if (!candidate?.url || !isTrustedThumbnailUrl(candidate.url))
				return;
			const previous = seen.get(candidate.url);
			if (previous && !["player", "microformat"].includes(candidate.source)) return;
			const item = previous || {};
			Object.assign(item, {
				url: candidate.url,
				width: Number(candidate.width) || item.width || 0,
				height: Number(candidate.height) || item.height || 0,
				source: candidate.source || "canonical",
			});
			if (!previous) {
				seen.set(candidate.url, item);
				list.push(item);
			}
		};

		// 1. Highest resolution canonical candidates (jpg and webp)
		const standardNames = [
			{ name: "maxresdefault", w: 1280, h: 720 },
			{ name: "hq720", w: 1280, h: 720 },
			{ name: "sddefault", w: 640, h: 480 },
			{ name: "hqdefault", w: 480, h: 360 },
			{ name: "mqdefault", w: 320, h: 180 },
			{ name: "default", w: 120, h: 90 },
		];

		for (const std of standardNames) {
			add({
				url: `https://i.ytimg.com/vi/${videoId}/${std.name}.jpg`,
				width: std.w,
				height: std.h,
				source: "ytimg",
			});
			add({
				url: `https://i.ytimg.com/vi_webp/${videoId}/${std.name}.webp`,
				width: std.w,
				height: std.h,
				source: "ytimg_webp",
			});
		}

		// 2. Player thumbnail data
		for (const t of playerThumbnails || []) {
			add({
				url: t.url,
				width: t.width,
				height: t.height,
				source: "player",
			});
		}

		// 3. Microformat thumbnail data
		for (const t of microformatThumbnails || []) {
			add({
				url: t.url,
				width: t.width,
				height: t.height,
				source: "microformat",
			});
		}

		// Prefer thumbnails supplied by the player at the same reported size.
		const priority = { player: 0, microformat: 1 };
		return list.sort((a, b) =>
			b.width * b.height - a.width * a.height ||
			(priority[a.source] ?? 2) - (priority[b.source] ?? 2));
	}

	function mergeRawFormats(current = [], incoming = []) {
		const map = new Map();
		for (const format of [...(current || []), ...(incoming || [])]) {
			if (!format) continue;
			const key = `${format.itag || ""}:${format.mimeType || ""}:${format.height || ""}:${format.audioQuality || ""}:${cleanAudioTrackId(format.audioTrack?.id) || ""}`;
			const existing = map.get(key);
			const existingDirect = Boolean(
				existing?.url && isTrustedMediaUrl(existing.url),
			);
			const nextDirect = Boolean(
				format.url && isTrustedMediaUrl(format.url),
			);
			if (!existing || (!existingDirect && nextDirect)) {
				map.set(key, format);
			}
		}
		return Array.from(map.values());
	}

	function hasUsableMedia(formats, adaptive, preferred) {
		const matches = rep => !preferred || rep.audioTrackId === preferred;
		if (formats.some(format => {
			const rep = describeFormat(format, "single");
			return rep?.url && rep.hasVideo && rep.hasAudio && matches(rep);
		})) return true;
		const reps = adaptive.map(format => describeFormat(format, "adaptive"));
		return reps.some(rep => rep?.url && rep.kind === "video" && rep.container === "mp4") &&
			reps.some(rep => rep?.url && rep.kind === "audio" && rep.container === "m4a" && matches(rep));
	}

	async function resolveProfiles(profiles, fetchProfile, { requestedAudioTrack, consume, preferred } = {}) {
		const responses = [];
		let formats = [], adaptive = [];
		for (let start = 0; start < Math.min(4, profiles.length); start += 2) {
			const pair = await Promise.all(profiles.slice(start, start + 2).map(fetchProfile));
			for (const data of pair) {
				if (!data) continue;
				responses.push(data);
				formats = mergeRawFormats(formats, data.streamingData?.formats);
				adaptive = mergeRawFormats(adaptive, data.streamingData?.adaptiveFormats);
				consume?.(data);
			}
			const audio = preferred ? preferred() : preferredAudioTrack([...formats, ...adaptive], requestedAudioTrack);
			if (hasUsableMedia(formats, adaptive, audio)) break;
		}
		return { responses, formats, adaptive };
	}

	function selectEntityAudio(entity, audioTrackId) {
		if (!entity || !audioTrackId) return entity;
		// An unlabeled combined stream may contain the dub, so never use it as a fallback.
		const matches = (rep) => !(rep.kind === "audio" || rep.hasAudio) || rep.audioTrackId === audioTrackId;
		const adaptiveFormats = (entity.metadata?.adaptiveFormats || []).filter(matches);
		const alternateVideo = adaptiveFormats.find((rep) => rep.kind === "video");
		return {
			...entity,
			items: entity.items.map((item) => {
				const representations = item.representations.filter(matches);
				return { ...item, representations: representations.length || !alternateVideo
					? representations : [alternateVideo] };
			}),
			metadata: { ...entity.metadata, audioTrackId, adaptiveFormats },
		};
	}

	function recordingTags(details, microformat) {
		const tags = {};
		const duration = Number(details?.lengthSeconds);
		if (Number.isFinite(duration) && duration > 0) tags.durationMs = Math.round(duration * 1000);
		const genre = microformat?.playerMicroformatRenderer?.category;
		if (genre) tags.genre = genre;
		// Read explicit distributor credits only. An ordinary video's description
		// or a hyphen in its title is not a reliable artist/album separator.
		const description = String(details?.shortDescription || "").slice(0, 5000).trim();
		const sections = description.split(/\r?\n\s*\r?\n/);
		if (!/^Provided to YouTube by .+/i.test(sections[0]) || !/Auto-generated by YouTube\.?$/i.test(description)) return tags;
		const [title, ...artists] = (sections[1] || "").split(/\s+·\s+/);
		if (!title || !artists.length) return tags;
		tags.title = title;
		tags.artist = artists.join(", ");
		tags.publisher = sections[0].replace(/^Provided to YouTube by\s+/i, "");
		if (sections[2] && !/^(?:℗|©|Released on:|Auto-generated by)|[\r\n]/i.test(sections[2])) tags.album = sections[2];
		tags.year = description.match(/^Released on:\s*(\d{4})-/im)?.[1];
		tags.copyright = description.match(/^℗[^\r\n]+/m)?.[0];
		tags.composer = description.match(/^Composer:\s*([^\r\n]+)/im)?.[1];
		return tags;
	}

	function coverCandidates(entity) {
		const thumbs = entity.thumbnails || [];
		const reported = thumbs.filter(image => ["player", "microformat"].includes(image?.source))
			.sort((a, b) => b.width * b.height - a.width * a.height);
		const urls = [entity.bestThumbnail?.url, reported[0]?.url,
			thumbs.find(image => /\/hqdefault\.jpg(?:\?|$)/.test(image?.url))?.url,
			entity.thumbnail, ...reported.map(image => image.url), ...thumbs.map(image => image?.url)];
		return artworkFor(entity.id, urls);
	}

	function artworkFor(videoId, urls) {
		return [...new Set(urls.filter(url => {
			if (!isTrustedThumbnailUrl(url)) return false;
			const id = new URL(url).pathname.match(/^\/(?:vi|vi_webp)\/([^/]+)\//)?.[1];
			return !id || id === videoId;
		}))];
	}

	const youtubeMedia = {
		recordingTags,
		artworkFor,
		getInnertubeClientProfiles,
		buildInnertubePlayerRequest,
		parseVideoId,
		isTrustedMediaUrl,
		isTrustedThumbnailUrl,
		describeFormat, hasUsableMedia, resolveProfiles,
		buildThumbnailCandidates,
		mergeRawFormats,
		readPlayerAudioTrack,
		preferredAudioTrack,
		selectEntityAudio,
	};

	globalThis.appYaYoutubeMedia = youtubeMedia;

	// Register YouTube URL policy, filename strategy and source definition with Core
	if (core && core.urlPolicy && core.sources) {
		const { hostMatches, httpsUrl } = core.urlPolicy;

		const youtubePolicy = {
			validatePageUrl(value) {
				const url = httpsUrl(value);
				return Boolean(
					url && core.sources.get("youtube")?.matchesLocation(url),
				);
			},
			validateMediaUrl(value, representation = {}) {
				const url = httpsUrl(value);
				if (!url) return false;
				const host = url.hostname.toLowerCase();
				return representation.kind === "image" ||
					representation.role === "image"
					? hostMatches(host, "ytimg.com")
					: hostMatches(host, "googlevideo.com");
			},
			validateThumbnailUrl(value) {
				const url = httpsUrl(value);
				return Boolean(
					url && hostMatches(url.hostname.toLowerCase(), "ytimg.com"),
				);
			},
		};

		if (!core.sources.has("youtube")) {
			core.sources.register({
				id: "youtube",
				offscreenProcessing: true,
				processedTimeoutMs: 120000,
				extendTimeoutOnProgress: true,
				fetchCredentials: "include",
				postprocessMux(bytes) {
					if (!globalThis.appYaYoutubeProgressive?.remux)
						throw new Error("MP4 finalizer is unavailable");
					return globalThis.appYaYoutubeProgressive.remux(bytes);
				},
				urlPolicy: youtubePolicy,
				publicMediaUrl({ entityId }) {
					if (/^[\w-]{11}$/.test(entityId)) return "https://www.youtube.com/watch?v=" + entityId;
				},
				// Short audio tracks can stall on a plain GET. Request small, resumable ranges.
				mergeAudioRangeChunkBytes: 512 * 1024,
				filenameStrategy(params, { sanitize, extractDatePrefix, maxBaseLength }) {
					const { author, title, publishDate, quality, kind } = params;
					const date = extractDatePrefix(publishDate);
					const datePart = date ? " (" + date + ")" : "";
					const prefix = author ? sanitize(author, 60) + " - " : "";
					const suffix = kind === "audio" ? " - audio"
						: kind === "video" && quality ? " - " + sanitize(String(quality), 24) : "";
					return sanitize(prefix + (title || "video"), maxBaseLength - datePart.length - suffix.length) + datePart + suffix;
				},
				validateTaskSender(task, sender) {
					if (!task || !sender?.tab?.url) return false;
					if (
						!youtubePolicy.validatePageUrl(sender.tab.url) ||
						!youtubePolicy.validatePageUrl(task.pageUrl)
					)
						return false;
					try {
						const senderUrl = new URL(sender.tab.url);
						const taskUrl = new URL(task.pageUrl);
						const senderEntity =
							senderUrl.pathname.match(
								/^\/shorts\/([\w-]{11})(?:\/|$)/,
							)?.[1] ||
							senderUrl.searchParams.get("v") ||
							null;
						const taskEntity =
							taskUrl.pathname.match(
								/^\/shorts\/([\w-]{11})(?:\/|$)/,
							)?.[1] ||
							taskUrl.searchParams.get("v") ||
							null;
						return Boolean(
							senderEntity &&
							taskEntity &&
							senderEntity === task.entityId &&
							taskEntity === task.entityId,
						);
					} catch (_) {
						return false;
					}
				},
			});
		}
		const source = core.sources.get("youtube");
		source.prepareAudioBytes = (...args) => {
			if (!core.audioEncoder) throw new Error("MP3-кодировщик не загружен");
			return core.audioEncoder.prepareAudioBytes(...args);
		};
		source.prepareDownloadTask = (task, { entity, item }) => {
			if (task.kind === "image") return task;
			const audio = task.kind === "audio";
			if (!audio && (task.container !== "mp4" || (!task.requiresMerge &&
				(item?.embedVideoMetadata === false || task.contentLength > core.formatPlanner.maxProcessedBytes)))) {
				return { ...task, processors: task.requiresMerge ? task.processors : [] };
			}
			const tags = task.metadata || {};
			const [coverUrl, ...coverAlternatives] = coverCandidates(entity);
			return {
				...task,
				container: audio ? "mp3" : "mp4",
				mime: audio ? "audio/mpeg" : "video/mp4",
				filename: audio ? task.filename.replace(/\.[a-z0-9]+$/i, ".mp3") : task.filename,
				processors: [{ type: audio ? "audio-tag" : task.requiresMerge ? "mux" : "metadata" }],
				coverUrl, coverAlternatives,
				requireCover: audio && Boolean(coverUrl),
				metadata: {
					...tags,
					title: tags.title || entity.title,
					artist: tags.artist || entity.author?.replace(/\s+-\s+Topic$/i, ""),
					year: tags.year || String(entity.publishDate || "").match(/^\d{4}/)?.[0],
					comment: tags.comment || entity.description,
				},
			};
		};
	}

	if (typeof module !== "undefined" && module.exports) {
		module.exports = youtubeMedia;
	}
})();
