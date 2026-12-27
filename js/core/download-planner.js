(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	function extension(rep, kind) {
		if (rep?.ext) return rep.ext;
		if (rep?.container)
			return rep.container === "jpeg" ? "jpg" : rep.container;
		const fromUrl = String(rep?.url || "")
			.split("?")[0]
			.match(/\.([a-z0-9]{2,5})$/i)?.[1];
		return (
			fromUrl ||
			(kind === "image" ? "jpg" : kind === "audio" ? "m4a" : "mp4")
		);
	}
	function plan({ entity, item, selection = {}, kind = item?.kind } = {}) {
		if (!entity || !item) return null;
		const chosen = core.formatPlanner.select({ ...item, kind }, selection);
		if (!chosen) return null;
		const cap = core.formatPlanner.capability(chosen, item);
		if (!cap.canDownload) return null;
		const ext = extension(chosen, kind);
		const baseFilename = core.buildMediaFilename({
			source: entity.source,
			author: entity.author,
			title: entity.title,
			publishDate: entity.publishDate,
			surface: entity.surface,
			kind,
			ext,
			quality:
				kind === "video"
					? chosen.quality ||
						(chosen.height ? `${chosen.height}p` : "")
					: "",
			index: item.index,
			totalItems: entity.items?.length || 1,
		});
		const folder = entity.outputFolder
			? core.sanitizePath(entity.outputFolder)
			: "";
		const numbered =
			entity.numberingTracks && Number.isInteger(item.index)
				? `${String(item.index + 1).padStart(2, "0")}. ${baseFilename}`
				: baseFilename;
		const filename = folder ? `${folder}/${numbered}` : numbered;
		const fallback = (item.representations || []).find(
			(rep) =>
				rep.url &&
				rep.url !== chosen.url &&
				rep.hasAudio === true &&
				rep.hasVideo === true,
		);
		const processors = cap.requiresMerge
			? [{ type: "mux" }]
			: kind === "audio" && ["mp3", "flac"].includes(ext) && item.metadata
				? [{ type: "audio-tag" }]
				: kind === "video" &&
						item.embedVideoMetadata !== false &&
						(entity.description || entity.publishDate || entity.author)
					? [{ type: "metadata" }]
					: [];
		const task = core.validateDownloadTask({
			source: entity.source,
			entityId: entity.id,
			itemId: item.id,
			kind,
			formatId: chosen.id || `${kind}-${item.index || 0}`,
			audioTrackId: entity.metadata?.audioTrackId,
			url: chosen.url,
			pageUrl: entity.pageUrl,
			filename,
			mime: chosen.mime,
			container: chosen.container,
			contentLength: chosen.contentLength,
			title: entity.title,
			author: entity.author,
			publishDate: entity.publishDate,
			description: entity.description,
			thumbnail: entity.bestThumbnail?.url || entity.thumbnail,
			coverUrl: item.coverUrl || null,
			requireCover: item.requireCover === true,
			metadata: item.metadata || {},
			...(fallback
				? {
						fallbackUrl: fallback.url,
						fallbackFormatId: fallback.id,
						fallbackContentLength: fallback.contentLength,
						fallbackFilename: core.buildMediaFilename({
							source: entity.source,
							author: entity.author,
							title: entity.title,
							publishDate: entity.publishDate,
							kind,
							ext: extension(fallback, kind),
							quality: fallback.quality,
						}),
					}
				: {}),
			...(cap.requiresMerge
				? {
						requiresMerge: true,
						audioUrl: cap.audio.url,
						audioFormatId: cap.audio.id,
						audioMime: cap.audio.mime,
						audioContainer: cap.audio.container,
						audioContentLength: cap.audio.contentLength,
					}
				: {}),
			processors,
		});
		const prepare = core.sources?.get?.(entity.source)?.prepareDownloadTask;
		return prepare && task ? core.validateDownloadTask(prepare(task, { entity, item })) : task;
	}
	function thumbnail(entity) {
		const image = entity?.bestThumbnail;
		if (!image?.url || !image.verified) return null;
		const ext = /\.webp(?:\?|$)/i.test(image.url) ? "webp" : "jpg";
		return plan({
			entity,
			item: {
				id: `${entity.id}:thumbnail`,
				kind: "image",
				index: 0,
				representations: [
					{
						id: `${image.width}x${image.height}`,
						kind: "image",
						role: "image",
						url: image.url,
						width: image.width,
						height: image.height,
						ext,
						mime: `image/${ext}`,
					},
				],
			},
		});
	}
	function defer({
		source,
		entityId,
		itemId = entityId,
		kind = "audio",
		pageUrl,
		formatId = "default",
		resolverData,
	} = {}) {
		return core.validateDownloadTask({
			source,
			entityId,
			itemId,
			kind,
			pageUrl,
			formatId,
			deferred: true,
			resolverData,
			filename: `${core.sanitizeFilename(itemId)}.${kind === "audio" ? "mp3" : "bin"}`,
		});
	}
	function audioTrack({ entity, item, selection = {} } = {}) {
		if (!entity || !item) return null;
		const audio = core.formatPlanner.select({ ...item, kind: "audio" }, {});
		if (audio) return plan({ entity, item: { ...item, kind: "audio" }, kind: "audio", selection: { formatId: audio.id } });
		const video = core.formatPlanner.select({ ...item, kind: "video" }, selection);
		if (!video?.url || video.hasAudio !== true || !/^(mp4|m4a)$/i.test(video.container || "")) return null;
		return core.validateDownloadTask({
			source: entity.source, entityId: entity.id, itemId: item.id, kind: "audio",
			formatId: `audio-${video.id || "mp4"}`, url: video.url, pageUrl: entity.pageUrl,
			filename: core.buildMediaFilename({ source: entity.source, author: entity.author, title: entity.title,
				publishDate: entity.publishDate, surface: entity.surface, kind: "audio", ext: "m4a", index: item.index }),
			container: "m4a", mime: "audio/mp4", contentLength: video.contentLength,
			title: entity.title, author: entity.author, description: entity.description,
			processors: [{ type: "audio-extract" }],
		});
	}
	core.downloadPlanner = { plan, thumbnail, defer, audioTrack };
})();
