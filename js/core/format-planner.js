(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const MAX_PROCESSED_BYTES = 256 * 1024 * 1024;
	const quality = (rep) => {
		const height = Number(rep?.height) || 0;
		const width = Number(rep?.width) || 0;
		const named = String(rep?.quality || rep?.qualityLabel || "").match(
			/(\d{3,4})\s*p?\b/i,
		);
		return (
			Number(named?.[1]) ||
			(height && width ? Math.min(height, width) : height || width)
		);
	};
	const isMp4 = (rep) =>
		/^(mp4|m4a)$/i.test(String(rep?.container || "")) ||
		/\b(?:mp4|m4a)\b/i.test(String(rep?.mime || ""));
	const isVideo = (rep) =>
		rep?.kind === "video" || rep?.role === "video" || rep?.role === "muxed";
	const isAudio = (rep) => rep?.kind === "audio" || rep?.role === "audio";
	const isImage = (rep) => rep?.kind === "image" || rep?.role === "image";
	const directScore = (rep) =>
		rep?.hasAudio === true || rep?.role === "muxed"
			? 2
			: rep?.delivery === "direct"
				? 1
				: 0;
	const audioList = (item) =>
		[
			...(item?.representations || []),
			...(item?.metadata?.adaptiveFormats || []),
		].filter((rep) => rep?.url && isAudio(rep));
	function selectAudio(video, item) {
		if (!video?.url || video.hasAudio === true || !isMp4(video))
			return null;
		const compatible = audioList(item)
			.filter(isMp4)
			.filter((audio) => !Number(audio.expiresAt) ||
				Number(audio.expiresAt) > Date.now() + 30000)
			.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
		const videoSize = Number(video.contentLength) || 0;
		return compatible.find((audio) => {
			const audioSize = Number(audio.contentLength) || 0;
			return !(videoSize > 0 && audioSize > 0 &&
				videoSize + audioSize > MAX_PROCESSED_BYTES);
		}) || compatible[0] || null;
	}
	function capability(rep, item) {
		const mediaItem = Array.isArray(item)
			? { representations: item }
			: item;
		if (!rep?.url)
			return { canDownload: false, reason: "Прямой URL недоступен" };
		if (Number(rep.expiresAt) > 0 && Number(rep.expiresAt) <= Date.now() + 30000)
			return { canDownload: false, reason: "Срок действия ссылки истёк" };
		if (isImage(rep) || isAudio(rep))
			return { canDownload: true, requiresMerge: false };
		if (!isVideo(rep))
			return { canDownload: false, reason: "Неизвестный формат" };
		if (rep.hasAudio === true || rep.role === "muxed")
			return { canDownload: true, requiresMerge: false };
		const audio = selectAudio(rep, mediaItem);
		if (audio) {
			const total = (Number(rep.contentLength) || 0) +
				(Number(audio.contentLength) || 0);
			if (total > MAX_PROCESSED_BYTES)
				return {
					canDownload: false,
					requiresMerge: true,
					reason: "Файл превышает лимит обработки 256 МиБ",
				};
			return { canDownload: true, requiresMerge: true, audio };
		}
		return {
			canDownload: false,
			requiresMerge: true,
			reason: isMp4(rep)
				? "Нет совместимой аудиодорожки"
				: "Для этого формата нет поддерживаемого объединения аудио",
		};
	}
	function label(rep) {
		if (isAudio(rep))
			return rep.bitrate
				? `Аудио (${Math.round(rep.bitrate / 1000)} kbps)`
				: "Аудио";
		if (isImage(rep))
			return rep.width && rep.height
				? `Фото · ${rep.width}x${rep.height}`
				: "Фото";
		const q = quality(rep);
		const resolution =
			q >= 2160 ? "4K" : q >= 1440 ? "2K" : q ? `${q}p` : "Видео";
		return [
			resolution,
			Number(rep.fps) >= 50 ? `${rep.fps}fps` : "",
			(rep.container || "mp4").toUpperCase(),
		]
			.filter(Boolean)
			.join(" · ");
	}
	function list(item, options = {}) {
		const reps = [
			...(item?.representations || []),
			...(options.includeAdaptive
				? item?.metadata?.adaptiveFormats || []
				: []),
		];
		const kind = options.kind || item?.kind;
		const filtered = reps.filter(
			(rep) =>
				rep?.url &&
				(!kind ||
					(kind === "video" && isVideo(rep)) ||
					(kind === "audio" && isAudio(rep)) ||
					(kind === "image" && isImage(rep))),
		);
		const ranked = filtered
			.map((rep) => ({ ...rep, capability: capability(rep, item) }))
			.sort(
				(a, b) =>
					Number(b.capability.canDownload) -
						Number(a.capability.canDownload) ||
					(isImage(a)
						? (Number(b.width) || 0) * (Number(b.height) || 0) -
							(Number(a.width) || 0) * (Number(a.height) || 0)
						: isAudio(a)
							? (Number(b.bitrate) || 0) -
								(Number(a.bitrate) || 0)
							: quality(b) - quality(a) ||
								(Number(b.fps) || 0) - (Number(a.fps) || 0) ||
								directScore(b) - directScore(a) ||
								Number(isMp4(b)) - Number(isMp4(a)) ||
								(Number(b.bitrate) || 0) -
									(Number(a.bitrate) || 0)),
			);
		if (options.dedupe === false) return ranked;
		const seen = new Set();
		return ranked.filter((rep) => {
			const key = isVideo(rep)
				? options.preserveVariants
					? `${quality(rep) || rep.id}:${rep.fps || 0}:${rep.container || ""}:${rep.videoCodec || ""}:${rep.hasAudio === true}`
					: `${quality(rep) || rep.id}`
				: isImage(rep)
					? `${rep.width}x${rep.height}`
					: rep.id || rep.url;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}
	function select(item, options = {}) {
		const opts =
			typeof options === "string" ? { preference: options } : options;
		const formats = list(item, {
			...opts,
			includeAdaptive: true,
			dedupe: false,
		}).filter((rep) => rep.capability.canDownload);
		if (opts.formatId) {
			const exact = formats.find(
				(rep) => String(rep.id) === String(opts.formatId),
			);
			if (exact) return exact;
		}
		const target = Number(opts.quality || opts.preference);
		if (target > 0)
			return (
				formats.find((rep) => quality(rep) <= target) ||
				formats.at(-1) ||
				null
			);
		return formats[0] || null;
	}
	function options(item) {
		return list(item).map((rep) => ({
			id: rep.id,
			label: label(rep),
			quality: quality(rep),
			supported: rep.capability.canDownload,
			reason: rep.capability.reason,
		}));
	}
	async function loadQualityPreference(storageKey, defaultQuality = "best") {
		if (typeof chrome === "undefined" || !chrome.storage?.local)
			return defaultQuality;
		try {
			const val = (await chrome.storage.local.get(storageKey))?.[
				storageKey
			];
			if (val && (/^\d{3,4}$/.test(String(val)) || val === "best"))
				return String(val);
		} catch (_) {}
		return defaultQuality;
	}
	async function saveQualityPreference(storageKey, value) {
		if (typeof chrome !== "undefined" && chrome.storage?.local)
			await chrome.storage.local.set({
				[storageKey]: String(value || "best"),
			});
	}
	core.formatPlanner = {
		list,
		select,
		options,
		capability,
		selectAudio,
		label,
		getNumericQuality: quality,
		loadQualityPreference,
		saveQualityPreference,
	};
})();
