// Canonical Yandex download rules shared by the extension and AppYa Desktop.
(() => {
	const trackId = (value) => {
		const id = String(value ?? "").trim();
		return /^\d+$/.test(id) ? id : null;
	};
	const loginRequired = "Войдите в Яндекс Музыку и повторите скачивание.";
	const errorMessages = Object.freeze({
		AUTH_EXPIRED: loginRequired,
		SITE_LOGIN_REQUIRED: loginRequired,
		SITE_SESSION_UNAVAILABLE: "Не удалось получить ответ Яндекс Музыки. Повторите скачивание.",
		TRACK_PREVIEW_ONLY: "Доступно только превью трека. Проверьте подписку на Яндекс Музыку.",
		TRACK_UNAVAILABLE: "Яндекс Музыка не вернула ссылку на этот трек.",
		AUDIO_FORMAT_UNSUPPORTED: "Сайт вернул неподдерживаемый формат аудио вместо MP3 или FLAC.",
		MEDIA_RESPONSE_NOT_AUDIO: "Яндекс Музыка вернула пустой или неполный аудиофайл.",
		INVALID_PATH: "Не удалось открыть выбранную папку.",
		NETWORK_ERROR: "Скачивание остановилось из-за сетевой ошибки. Попробуйте ещё раз.",
		WRITE_FAILED: "Не удалось записать аудиофайл в папку сохранения.",
	});
	const profiles = Object.freeze({
		lossless: Object.freeze({
			id: "lossless",
			apiQuality: "lossless",
			codec: "flac",
			transport: "raw",
			ext: ".flac",
			mime: "audio/flac",
			description: "Lossless FLAC",
			metadataStrategy: "vorbis",
		}),
		nq: Object.freeze({
			id: "nq",
			apiQuality: "nq",
			codec: "mp3",
			transport: "raw",
			ext: ".mp3",
			mime: "audio/mpeg",
			description: "MP3 320 kbps",
			metadataStrategy: "id3v2",
		}),
		lq: Object.freeze({
			id: "lq",
			apiQuality: "lq",
			codec: "mp3",
			transport: "raw",
			ext: ".mp3",
			mime: "audio/mpeg",
			description: "MP3 192 kbps",
			metadataStrategy: "id3v2",
		}),
	});
	const QUALITY_PROFILES = Object.freeze({ ...profiles, high: profiles.nq, standard: profiles.lq });

	function getQualityProfile(value) {
		const key = String(value || "").toLowerCase();
		return Object.hasOwn(QUALITY_PROFILES, key) ? QUALITY_PROFILES[key] : profiles.lossless;
	}
	const audioQuality = (value) => getQualityProfile(value).apiQuality;

	function audioFormat(codec, quality, { allowM4a = false } = {}) {
		const actual = String(codec || getQualityProfile(quality).codec).toLowerCase();
		if (actual === "flac" || actual === "mp3") {
			const { ext, mime } = actual === "flac" ? profiles.lossless : profiles.nq;
			return { codec: actual, ext, mime };
		}
		if (allowM4a && (actual === "aac" || actual === "m4a"))
			return actual === "aac" ? { codec: actual, ext: ".aac", mime: "audio/aac" }
				: { codec: actual, ext: ".m4a", mime: "audio/mp4" };
		throw Object.assign(new Error(errorMessages.AUDIO_FORMAT_UNSUPPORTED), { code: "AUDIO_FORMAT_UNSUPPORTED" });
	}

	function collectionTrackIds(rawItems, { deduplicate = true } = {}) {
		const items = Array.isArray(rawItems) ? rawItems : Object.values(rawItems || {});
		const ids = items.map((item) => trackId(item?.track?.id ?? item?.id ?? item)).filter(Boolean);
		return deduplicate ? [...new Set(ids)] : ids;
	}
	function collectionRoute(pathname) {
		const album = pathname?.match(/^\/album\/(\d+)(?:\/|$)/);
		if (album) return { type: "album", id: album[1] };
		const playlist = pathname?.match(/^\/(?:users\/([^/]+)\/)?playlists?\/(\d+)(?:\/|$)/);
		if (!playlist) return null;
		return { type: "playlist", id: playlist[2], owner: playlist[1] };
	}
	function responseTrack(data, id) {
		return Array.isArray(data?.result)
			? data.result.find((item) => trackId(item?.id) === trackId(id)) || null
			: null;
	}
	function responseMedia(data) {
		const result = data?.result;
		const media = result?.downloadInfo;
		if (media?.preview || result?.preview) {
			throw Object.assign(new Error(errorMessages.TRACK_PREVIEW_ONLY),
				{ code: "TRACK_PREVIEW_ONLY" });
		}
		if (typeof media?.url !== "string" || !media.url) {
			throw Object.assign(new Error(errorMessages.TRACK_UNAVAILABLE),
				{ code: "TRACK_UNAVAILABLE" });
		}
		return media;
	}
	function normalizeTrack(raw) {
		if (!raw || !trackId(raw.id)) return null;
		const album = raw.albums?.[0] || {};
		const coverUri = album.coverUri || raw.coverUri || "";
		return {
			id: trackId(raw.id),
			title: String(raw.title || "Track"),
			artists: (Array.isArray(raw.artists) ? raw.artists : [])
				.map((a) => ({ name: String(a?.name || "") }))
				.filter((a) => a.name),
			albums: [
				{
					title: String(album.title || ""),
					year: Number(album.year) || null,
					genre: String(album.genre || ""),
					coverUri: String(coverUri),
					trackCount: Number(album.trackCount) || null,
					trackPosition: {
						index: Number(album.trackPosition?.index) || null,
					},
				},
			],
		};
	}
	// Both transports permit missing descriptive metadata, but never ignore access or preview errors.
	async function resolveTrack(id, getFile, getTrack) {
		const [media, track] = await Promise.all([
			getFile(),
			getTrack().catch(error => {
				if (["SITE_LOGIN_REQUIRED", "AUTH_EXPIRED", "TRACK_PREVIEW_ONLY"].includes(error?.code)) throw error;
				return null;
			}),
		]);
		const downloadInfo = responseMedia({ result: { downloadInfo: media, preview: track?.preview } });
		const trackInfo = normalizeTrack({ ...track, id: track?.id ?? id, title: track?.title || "Track " + id });
		return { downloadInfo, trackInfo };
	}
	function trackMetadata(track) {
		const album = track?.albums?.[0] || {};
		return {
			title: track?.title,
			artist: (Array.isArray(track?.artists) ? track.artists : []).map((artist) => artist?.name).filter(Boolean).join(", "),
			album: album.title,
			year: album.year,
			genre: album.genre,
			trackNumber: album.trackPosition?.index,
			trackTotal: album.trackCount,
		};
	}
	function coverUrl(value, size = 400) {
		if (typeof value !== "string" || !value || value.length > 2048) return "";
		const px = /^\d{2,4}$/.test(String(size)) ? size : 400;
		const raw = value.replace("%%", px + "x" + px);
		try {
			const url = new URL(raw.includes("://") ? raw : "https://" + raw);
			if (url.protocol !== "https:" || url.username || url.password || url.port ||
				!/(^|\.)(avatars\.yandex\.net|avatars\.mds\.yandex\.net|storage\.yandex\.net|music\.yandex\.net)$/.test(url.hostname)) return "";
			return url.href;
		} catch {
			return "";
		}
	}
	function trackFile(track, codec, settings = {}, collectionType, options) {
		const metadata = trackMetadata(track);
		const number = Number(metadata.trackNumber);
		return {
			...audioFormat(codec, settings.audioQuality, options),
			metadata,
			title: metadata.title || "Unknown Track",
			author: metadata.artist || "Unknown Artist",
			index: Number.isSafeInteger(number) && number > 0 ? number - 1 : null,
			numberingTracks: collectionType === "album" && settings.numberingTracks === true,
			coverUrl: coverUrl(track?.albums?.[0]?.coverUri || track?.coverUri, settings.coverQuality),
		};
	}
	const rules = Object.freeze({
		trackId, collectionRoute, collectionTrackIds, responseTrack, responseMedia, normalizeTrack, resolveTrack,
		QUALITY_PROFILES, getQualityProfile, audioQuality, audioFormat, trackMetadata, trackFile,
		coverUrl, errorMessages,
	});
	if (typeof module !== "undefined" && module.exports) module.exports = rules;
	else globalThis.appYaYandexDownload = rules;
})();
