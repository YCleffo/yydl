(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const TYPES = new Set(["audio", "video", "image", "gallery", "playlist"]);
	const KINDS = new Set(["audio", "video", "image"]);
	const ROLES = new Set(["audio", "video", "image", "muxed"]);
	const SURFACES = new Set([
		"track",
		"album",
		"playlist",
		"watch",
		"shorts",
		"post",
		"reel",
		"reels_feed",
		"story",
		"audio",
	]);
	const cleanFormatId = (value) =>
		/^[\w:.-]{1,96}$/.test(String(value || "")) ? String(value) : null;
	const cleanAudioTrackId = (value) =>
		/^[\w.-]{1,48}$/.test(String(value || "")) ? String(value) : null;

	core.isSupportedSource = function (source) {
		const s = String(source || "")
			.trim()
			.toLowerCase();
		if (!s) return false;
		return core.sources.has(s);
	};

	core.sanitizeFilename = function (value, maxLength = 120, { replacement = " ", fallback = "media" } = {}) {
		const clean = String(value || "")
			.replace(/[\x00-\x1f\x7f-\x9f]/g, "")
			.replace(/[\\/:*?"<>|]/g, replacement)
			.replace(/\s+/g, " ")
			.trim()
			.replace(/[. ]+$/g, "")
			.slice(0, Math.max(1, maxLength))
			.replace(/[\uD800-\uDBFF]$/u, "")
			.replace(/[. ]+$/g, "");
		if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(clean))
			return ("_" + clean).slice(0, maxLength);
		return clean || fallback;
	};

	core.sanitizePath = function (text, { preserveExtension = false } = {}) {
		const parts = String(text || "")
			.split("/")
			.map((p) => p.trim())
			.filter(Boolean);
		if (!parts.length) return "unnamed";
		return parts.map((part, index) => {
			const extension = preserveExtension && index === parts.length - 1
				? part.match(/\.[a-z0-9]{1,12}$/i)?.[0] : null;
			return extension
				? core.sanitizeFilename(part.slice(0, -extension.length), 120 - extension.length) + extension
				: core.sanitizeFilename(part);
		}).join("/");
	};

	core.isHttpUrl = function (value) {
		try {
			const url = new URL(value);
			return url.protocol === "https:" || url.protocol === "http:";
		} catch (_) {
			return false;
		}
	};

	core.getUrlPolicy = function (source) {
		return core.sources?.get?.(source)?.urlPolicy || null;
	};

	const cleanThumbnail = (item, source = null) => {
		if (!item || typeof item !== "object" || !core.isHttpUrl(item.url))
			return null;
		const policy = source ? core.getUrlPolicy(source) : null;
		if (
			policy?.validateThumbnailUrl &&
			!policy.validateThumbnailUrl(item.url)
		)
			return null;
		return {
			url: String(item.url),
			width: Math.max(0, Number(item.width) || 0),
			height: Math.max(0, Number(item.height) || 0),
			...(item.source
				? { source: String(item.source).slice(0, 32) }
				: {}),
			verified: item.verified === true,
		};
	};

	function normalizeRepresentation(input, source) {
		if (!input || typeof input !== "object") return null;
		let role = String(input.role || "");
		let kind = String(input.kind || "");
		if (!role && KINDS.has(kind))
			role = kind === "video" && input.hasAudio === true ? "muxed" : kind;
		if (!kind && ROLES.has(role)) kind = role === "muxed" ? "video" : role;
		if (!KINDS.has(kind) || !ROLES.has(role)) return null;
		if (input.url && !core.isHttpUrl(input.url)) return null;
		const policy = core.getUrlPolicy(source);
		if (
			input.url &&
			policy?.validateMediaUrl &&
			!policy.validateMediaUrl(input.url, { ...input, kind, role })
		)
			return null;
		const id = cleanFormatId(input.id) || null;
		return {
			role,
			kind,
			...(id ? { id } : {}),
			...(input.url ? { url: String(input.url) } : {}),
			...(input.mime ? { mime: String(input.mime).slice(0, 120) } : {}),
			...(input.ext
				? {
						ext: core
							.sanitizeFilename(input.ext, 12)
							.replace(/^\./, ""),
					}
				: {}),
			...(input.container
				? {
						container: String(input.container)
							.slice(0, 16)
							.toLowerCase(),
					}
				: {}),
			...(Number.isFinite(Number(input.width))
				? { width: Number(input.width) }
				: {}),
			...(Number.isFinite(Number(input.height))
				? { height: Number(input.height) }
				: {}),
			...(Number.isFinite(Number(input.fps))
				? { fps: Number(input.fps) }
				: {}),
			...(Number.isFinite(Number(input.bitrate))
				? { bitrate: Number(input.bitrate) }
				: {}),
			...(Number.isFinite(Number(input.contentLength)) &&
			Number(input.contentLength) > 0
				? { contentLength: Number(input.contentLength) }
				: {}),
			...(input.quality
				? { quality: String(input.quality).slice(0, 32) }
				: {}),
			...(input.videoCodec
				? { videoCodec: String(input.videoCodec).slice(0, 48) }
				: {}),
			...(input.audioCodec
				? { audioCodec: String(input.audioCodec).slice(0, 48) }
				: {}),
			hasVideo:
				input.hasVideo === true || role === "video" || role === "muxed",
			hasAudio:
				input.hasAudio === true || role === "audio" || role === "muxed",
			delivery: input.delivery === "adaptive" ? "adaptive" : "direct",
			...(input.requiresMerge === true ? { requiresMerge: true } : {}),
			...(Number.isFinite(Number(input.expiresAt))
				? { expiresAt: Number(input.expiresAt) }
				: {}),
		};
	}

	core.normalizeMediaEntity = function (input) {
		if (!input || typeof input !== "object" || Array.isArray(input))
			return null;
		const source = String(input.source || "");
		const type = String(input.type || "");
		const id = String(input.id || "").trim();
		if (!core.isSupportedSource(source) || !TYPES.has(type) || !id)
			return null;
		const policy = core.getUrlPolicy(source);
		if (
			!core.isHttpUrl(input.pageUrl) ||
			(policy?.validatePageUrl && !policy.validatePageUrl(input.pageUrl))
		)
			return null;

		let items = [];
		if (Array.isArray(input.items)) {
			const seenIds = new Set();
			for (
				let index = 0;
				index < input.items.slice(0, 100).length;
				index++
			) {
				const raw = input.items[index];
				if (!raw || typeof raw !== "object") continue;
				const kind = String(raw.kind || "");
				if (!KINDS.has(kind)) continue;
				const itemId = String(raw.id || `${id}:${index}`)
					.trim()
					.slice(0, 160);
				if (!itemId || seenIds.has(itemId)) continue;
				const representations = (raw.representations || [])
					.slice(0, 60)
					.map((rep) => normalizeRepresentation(rep, source))
					.filter(Boolean);
				if (!representations.length) continue;
				seenIds.add(itemId);
				items.push({
					id: itemId,
					index:
						Number.isInteger(raw.index) && raw.index >= 0
							? raw.index
							: index,
					kind,
					...(raw.embedVideoMetadata === false ? { embedVideoMetadata: false } : {}),
					representations,
					thumbnails: Array.isArray(raw.thumbnails)
						? raw.thumbnails
								.slice(0, 20)
								.map((t) => cleanThumbnail(t, source))
								.filter(Boolean)
						: [],
				});
			}
		}
		const sourceDef = core.sources?.get(source);
		const allowEmptyMedia = Boolean(
			sourceDef?.capabilities?.deferredMedia ||
			sourceDef?.capabilities?.allowEmptyMedia ||
			type === "playlist" ||
			type === "collection" ||
			(Array.isArray(input.items) && input.items.length === 0),
		);
		if (!items.length && !allowEmptyMedia) return null;

		const adaptiveFormats = Array.isArray(input.metadata?.adaptiveFormats)
			? input.metadata.adaptiveFormats
					.slice(0, 100)
					.map((format) => normalizeRepresentation(format, source))
					.filter(Boolean)
					.map((rep) => ({ ...rep, delivery: "adaptive" }))
			: [];
		const audioTrackId = cleanAudioTrackId(input.metadata?.audioTrackId);
		const thumbnails = Array.isArray(input.thumbnails)
			? input.thumbnails
					.slice(0, 20)
					.map((t) => cleanThumbnail(t, source))
					.filter(Boolean)
			: [];
		const bestThumbnail = cleanThumbnail(input.bestThumbnail, source);
		const surface = SURFACES.has(String(input.surface || ""))
			? String(input.surface)
			: undefined;

		return {
			schemaVersion: 2,
			source,
			type,
			id: id.slice(0, 160),
			...(surface ? { surface } : {}),
			pageUrl: String(input.pageUrl),
			...(input.title
				? { title: String(input.title).slice(0, 300) }
				: {}),
			...(input.author
				? { author: String(input.author).slice(0, 160) }
				: {}),
			...(input.publishDate
				? { publishDate: String(input.publishDate).slice(0, 32) }
				: {}),
			...(input.description
				? { description: String(input.description).slice(0, 5000) }
				: {}),
			...(input.thumbnail &&
			core.isHttpUrl(input.thumbnail) &&
			(!policy?.validateThumbnailUrl ||
				policy.validateThumbnailUrl(input.thumbnail))
				? { thumbnail: String(input.thumbnail) }
				: {}),
			...(thumbnails.length ? { thumbnails } : {}),
			...(bestThumbnail ? { bestThumbnail } : {}),
			items,
			...(input.metadata &&
			typeof input.metadata === "object" &&
			!Array.isArray(input.metadata)
				? {
						metadata: {
							...(input.metadata.publishDate
								? {
										publishDate: String(
											input.metadata.publishDate,
										).slice(0, 32),
									}
								: {}),
							...(input.metadata.description
								? {
										description: String(
											input.metadata.description,
										).slice(0, 5000),
									}
								: {}),
							adaptiveFormats,
							...(audioTrackId ? { audioTrackId } : {}),
						},
					}
				: {}),
		};
	};

	core.validateDownloadTask = function (input) {
		if (!input || typeof input !== "object" || Array.isArray(input))
			return null;
		const source = String(input.source || "");
		const entityId = String(input.entityId || "").trim();
		const itemId = String(input.itemId || "").trim();
		const kind = String(input.kind || "");
		if (!core.isSupportedSource(source) || !entityId || !KINDS.has(kind))
			return null;
		const policy = core.getUrlPolicy(source);
		if (
			!policy ||
			!policy.validatePageUrl?.(input.pageUrl) ||
			(input.deferred !== true &&
				!policy.validateMediaUrl?.(input.url, { kind, role: kind })) ||
			(input.deferred === true &&
				!core.sources
					.get(source)
					?.validateDeferredRequest?.(input.resolverData))
		)
			return null;

		const filename = core.sanitizePath(input.filename, { preserveExtension: true });
		const resolverData =
			input.deferred === true &&
			input.resolverData &&
			typeof input.resolverData === "object" &&
			!Array.isArray(input.resolverData)
				? Object.fromEntries(
						Object.entries(input.resolverData)
							.slice(0, 12)
							.filter(
								([key, value]) =>
									/^[a-z][a-z0-9_]{0,39}$/i.test(key) &&
									!/(?:auth|token|cookie|credential|session|user|login|email)/i.test(
										key,
									) &&
									["string", "number", "boolean"].includes(
										typeof value,
									),
							)
							.map(([key, value]) => [
								key,
								String(value).slice(0, 160),
							]),
					)
				: null;
		const formatId = cleanFormatId(input.formatId) || "default";
		const audioTrackId = kind === "image" ? null : cleanAudioTrackId(input.audioTrackId);
		const requiresMerge = Boolean(input.requiresMerge);
		let audioUrl = null;
		let audioFormatId = null;
		let audioMime = null;
		let audioContainer = null;
		const contentLength =
			Number.isFinite(Number(input.contentLength)) &&
			Number(input.contentLength) > 0
				? Number(input.contentLength)
				: undefined;
		const audioContentLength =
			Number.isFinite(Number(input.audioContentLength)) &&
			Number(input.audioContentLength) > 0
				? Number(input.audioContentLength)
				: undefined;

		if (requiresMerge) {
			if (
				!input.audioUrl ||
				!policy.validateMediaUrl?.(input.audioUrl, {
					kind: "audio",
					role: "audio",
				})
			)
				return null;
			audioUrl = String(input.audioUrl);
			audioFormatId =
				cleanFormatId(input.audioFormatId) || "audio-default";
			if (input.audioMime)
				audioMime = String(input.audioMime).slice(0, 120);
			if (input.audioContainer)
				audioContainer = String(input.audioContainer).slice(0, 20);
		}

		return {
			schemaVersion: 2,
			source,
			entityId: entityId.slice(0, 160),
			...(itemId ? { itemId: itemId.slice(0, 160) } : {}),
			kind,
			formatId,
			...(audioTrackId ? { audioTrackId } : {}),
			url: input.deferred === true ? "" : String(input.url),
			...(input.deferred === true
				? { deferred: true, resolverData }
				: {}),
			pageUrl: String(input.pageUrl),
			filename,
			...(input.fallbackUrl &&
			policy.validateMediaUrl?.(input.fallbackUrl, { kind, role: kind })
				? {
					fallbackUrl: String(input.fallbackUrl),
					fallbackFormatId: cleanFormatId(input.fallbackFormatId) || "fallback",
				}
				: {}),
			...(input.fallbackFilename
				? {
						fallbackFilename: core.sanitizePath(
							input.fallbackFilename,
							{ preserveExtension: true },
						),
					}
				: {}),
			...(Number.isFinite(Number(input.fallbackContentLength)) &&
			Number(input.fallbackContentLength) > 0
				? { fallbackContentLength: Number(input.fallbackContentLength) }
				: {}),
			...(input.mime ? { mime: String(input.mime).slice(0, 120) } : {}),
			...(input.container
				? { container: String(input.container).slice(0, 20) }
				: {}),
			...(contentLength != null ? { contentLength } : {}),
			...(input.title
				? { title: String(input.title).slice(0, 300) }
				: {}),
			...(input.author
				? { author: String(input.author).slice(0, 160) }
				: {}),
			...(input.publishDate
				? { publishDate: String(input.publishDate).slice(0, 32) }
				: {}),
			...(input.description
				? { description: String(input.description).slice(0, 5000) }
				: {}),
			...(input.thumbnail &&
			(!policy.validateThumbnailUrl ||
				policy.validateThumbnailUrl(input.thumbnail))
				? { thumbnail: String(input.thumbnail) }
				: {}),
			processors: Array.isArray(input.processors)
				? input.processors
						.filter((p) =>
							["mux", "metadata", "audio-tag", "audio-extract"].includes(p?.type),
						)
						.map((p) => ({ type: p.type }))
				: [],
			...(input.coverUrl && policy.validateThumbnailUrl?.(input.coverUrl)
				? { coverUrl: String(input.coverUrl) }
				: {}),
			...(input.requireCover === true ? { requireCover: true } : {}),
			...(input.metadata && typeof input.metadata === "object"
				? {
						metadata: {
							title: String(input.metadata.title || "").slice(
								0,
								300,
							),
							artist: String(input.metadata.artist || "").slice(
								0,
								160,
							),
							album: String(input.metadata.album || "").slice(
								0,
								160,
							),
							year: String(input.metadata.year || "").slice(0, 8),
							genre: String(input.metadata.genre || "").slice(
								0,
								80,
							),
							trackNumber: String(
								input.metadata.trackNumber || "",
							).slice(0, 10),
							trackTotal: String(
								input.metadata.trackTotal || "",
							).slice(0, 10),
						},
					}
				: {}),
			...(requiresMerge
				? {
						requiresMerge: true,
						audioUrl,
						audioFormatId,
						...(audioMime ? { audioMime } : {}),
						...(audioContainer ? { audioContainer } : {}),
						...(audioContentLength != null
							? { audioContentLength }
							: {}),
					}
				: {}),
		};
	};

	core.createMediaTaskId = function (task) {
		const valid = core.validateDownloadTask(task);
		if (!valid) return null;
		const itemSegment = valid.itemId ? `:${valid.itemId}` : "";
		const audioSegment = valid.audioTrackId ? `:audio-${valid.audioTrackId}` : "";
		return `media:${valid.source}:${valid.entityId}${itemSegment}:${valid.kind}:${valid.formatId}${audioSegment}`;
	};
})();
