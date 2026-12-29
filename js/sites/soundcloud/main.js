(() => {
	const media = globalThis.appYaSoundcloudMedia ||
		(typeof module !== "undefined" && module.exports ? require("./media.js") : null);
	if (!media) throw new Error("SoundCloud media module must be loaded first");

	let cachedClientId = null;
	const trackCache = new Map();
	const playlistCache = new Map();

	// Both IDs and public permalinks point to one object. Keep these indexes bounded on long feeds.
	function remember(cache, item, key) {
		if (!item?.id) return item;
		const limit = cache === trackCache ? 1024 : 128;
		for (const alias of new Set([String(item.id), normalizeUrlOrId(item.permalink_url), key])) {
			if (!alias) continue;
			cache.delete(alias);
			cache.set(alias, item);
			if (cache.size > limit) cache.delete(cache.keys().next().value);
		}
		return item;
	}

	function completeTrack(track) {
		return Boolean(track?.title && Array.isArray(track.media?.transcodings));
	}

	function rememberTrack(track, key) {
		if (!track?.id) return track;
		const old = trackCache.get(String(track.id));
		// Playlists often include only an ID. Do not lose the title, publisher or media already received.
		const item = old && !completeTrack(track) && completeTrack(old) ? { ...track, ...old } : track;
		return remember(trackCache, item, key);
	}

	function rememberPlaylist(playlist, key) {
		if (Array.isArray(playlist?.tracks)) {
			playlist.tracks = playlist.tracks.map(track => rememberTrack(track));
		}
		return remember(playlistCache, playlist, key);
	}

	if (typeof globalThis.addEventListener === "function") {
		globalThis.addEventListener("message", (event) => {
			if (
				event.source === globalThis &&
				event.data?.source === "yyidl-sc-capture"
			) {
				if (event.data.type === "client-id" && event.data.clientId) {
					cachedClientId = event.data.clientId;
					try {
						globalThis.chrome?.storage?.local?.set?.({
							appya_soundcloud_client_id: cachedClientId,
						});
					} catch (_) {}
				} else if (event.data.type === "track" && event.data.data) {
					rememberTrack(event.data.data);
				} else if (event.data.type === "playlist" && event.data.data) {
					rememberPlaylist(event.data.data);
				}
			}
		});
	}

	async function getClientId({ forceRefresh = false } = {}) {
		if (cachedClientId && !forceRefresh) return cachedClientId;

		// 1. In-page global
		if (globalThis.__yyidl_sc_client_id && !forceRefresh) {
			cachedClientId = globalThis.__yyidl_sc_client_id;
			return cachedClientId;
		}

		// 2. Storage cache
		if (!forceRefresh && globalThis.chrome?.storage?.local?.get) {
			try {
				const data = await chrome.storage.local.get([
					"appya_soundcloud_client_id",
				]);
				if (data?.appya_soundcloud_client_id) {
					cachedClientId = data.appya_soundcloud_client_id;
					return cachedClientId;
				}
			} catch (_) {}
		}

		// 3. Query capture script via postMessage
		if (typeof globalThis.postMessage === "function") {
			try {
				globalThis.postMessage(
					{ source: "yyidl-sc-content", type: "get-client-id" },
					"*",
				);
			} catch (_) {}
		}

		// 4. Scrape client-side asset scripts
		if (typeof document !== "undefined") {
			const scriptEls = Array.from(
				document.querySelectorAll('script[src*="sndcdn.com/assets/"]'),
			);
			for (const s of scriptEls) {
				const src = s.src || s.getAttribute("src") || "";
				if (!src) continue;
				try {
					const resp = await fetch(src);
					if (resp.ok) {
						const text = await resp.text();
						const match = text.match(
							/client_?[iI]d[:=]["']([a-zA-Z0-9]{32})["']/,
						);
						if (match && match[1]) {
							cachedClientId = match[1];
							globalThis.__yyidl_sc_client_id = cachedClientId;
							try {
								chrome?.storage?.local?.set?.({
									appya_soundcloud_client_id: cachedClientId,
								});
							} catch (_) {}
							return cachedClientId;
						}
					}
				} catch (_) {}
			}
		}

		// 5. Fallback known client_id if unable to inspect page scripts
		// This ensures requests work even when offscreen or in tests
		const fallbackId = "ZeISTkUY1Q4so1FsHJKZaJo898iWk0d3";
		cachedClientId = fallbackId;
		return cachedClientId;
	}

	function normalizeUrlOrId(urlOrId) {
		let s = String(urlOrId || "").trim();
		if (!s) return "";
		try {
			if (s.startsWith("http://") || s.startsWith("https://")) {
				const u = new URL(s);
				return `${u.origin}${u.pathname}`;
			}
			if (s.startsWith("/")) {
				const u = new URL(s, "https://soundcloud.com");
				return `${u.origin}${u.pathname}`;
			}
		} catch (_) {}
		return s;
	}

	function cleanTrackId(idOrUrn) {
		const s = normalizeUrlOrId(idOrUrn);
		const match = s.match(/^(?:soundcloud:(?:tracks|playlists):)?(\d+)$/);
		return match ? match[1] : s;
	}

	const resolveTrack = (value, clientId) => resolveResource("track", value, clientId);
	const resolvePlaylist = (value, clientId) => resolveResource("playlist", value, clientId);

	async function resolveResource(kind, value, clientId) {
		const playlist = kind === "playlist";
		const cache = playlist ? playlistCache : trackCache;
		let key = cleanTrackId(value);
		if (!key) throw new Error(`Missing ${kind} URL or ID`);
		const numeric = /^\d+$/.test(key);
		if (!numeric) {
			const parsed = new URL(key, "https://soundcloud.com/");
			const parts = parsed.pathname.split("/").filter(Boolean);
			if (parts.length < 2 || /^(?:discover|stream|search|charts|settings|you|upload|messages|imprint|terms|pages)$/i.test(parts[0]))
				throw new Error(`Указанный адрес не является страницей ${playlist ? "плейлиста" : "трека"} SoundCloud`);
			key = parsed.origin + parsed.pathname;
		}
		const hit = cache.get(key);
		if (playlist && Array.isArray(hit?.tracks)) return hydratePlaylist(hit, clientId);
		if (!playlist && completeTrack(hit)) return hit;
		const endpoint = numeric ? `${kind}s/${key}?` : `resolve?url=${encodeURIComponent(key)}&`;
		const request = cid => fetch(`https://api-v2.soundcloud.com/${endpoint}client_id=${encodeURIComponent(cid)}`);
		let cid = clientId || await getClientId();
		let response = await request(cid);
		if ([401, 403].includes(response.status)) {
			cid = await getClientId({ forceRefresh: true });
			response = await request(cid);
		}
		if (!response.ok) throw new Error(`SoundCloud ${kind} resolution failed with HTTP ${response.status}`);
		const item = await response.json();
		return playlist ? hydratePlaylist(rememberPlaylist(item, key), cid) : rememberTrack(item, key);
	}

	async function hydratePlaylist(playlist, clientId) {
		if (!Array.isArray(playlist?.tracks)) return playlist;
		const missing = new Set();
		playlist.tracks = playlist.tracks.map(track => {
			if (!track?.id || completeTrack(track)) return track;
			const id = String(track.id);
			const cached = trackCache.get(id);
			if (completeTrack(cached)) return cached;
			if (/^\d+$/.test(id)) missing.add(id);
			return track;
		});
		if (!missing.size) return playlist;

		const cid = clientId || await getClientId();
		const ids = Array.from(missing);
		const resolved = new Map();
		for (let i = 0; i < ids.length; i += 50) {
			const params = new URLSearchParams({ ids: ids.slice(i, i + 50).join(","), client_id: cid });
			try {
				const response = await fetch("https://api-v2.soundcloud.com/tracks?" + params);
				if (!response.ok) continue;
				const tracks = await response.json();
				if (!Array.isArray(tracks)) continue;
				for (const track of tracks) {
					if (track?.id) resolved.set(String(track.id), rememberTrack(track));
				}
			} catch (_) { /* A missing entry can still be resolved separately by the queue. */ }
		}
		playlist.tracks = playlist.tracks.map(track => resolved.get(String(track?.id)) || track);
		return playlist;
	}

	function thumbnail(url) {
		return url ? { url, width: 500, height: 500, verified: true } : null;
	}

	async function resolveMediaStream(track, clientId = null) {
		if (!track || !track.media?.transcodings) {
			throw new Error("Track does not contain transcodings");
		}

		const candidates = media.rankTranscodings(track.media.transcodings);

		if (!candidates.length) {
			throw new Error("No compatible audio transcoding found for track");
		}

		const cid = clientId || (await getClientId());

		for (const transcoding of candidates) {
			if (!transcoding?.url || !media.policy.validateMediaUrl(transcoding.url)) continue;
			try {
				const streamAuthUrl = new URL(transcoding.url);
				streamAuthUrl.searchParams.set("client_id", cid);
				if (track.track_authorization)
					streamAuthUrl.searchParams.set("track_authorization", track.track_authorization);
				let response = await fetch(streamAuthUrl);
				if (response.status === 401 || response.status === 403) {
					const freshCid = await getClientId({ forceRefresh: true });
					streamAuthUrl.searchParams.set("client_id", freshCid);
					response = await fetch(streamAuthUrl);
				}

				if (!response.ok) continue;

				const streamData = await response.json();
				if (!streamData?.url) continue;

				if (!["progressive", "hls"].includes(transcoding.format?.protocol)) continue;
				if (!media.policy.validateMediaUrl(streamData.url)) continue;
				// Keep the network URL in the queue. HLS assembly and AAC conversion
				// run in the processing document, never in a service worker Blob.
				return {
					streamUrl: streamData.url,
					mime: "audio/mpeg",
					container: "mp3",
					ext: "mp3",
					duration: track.duration,
					transcoding,
				};
			} catch (_) {
				// Try next candidate
			}
		}

		throw new Error("Не удалось получить аудиопоток трека SoundCloud");
	}

	function buildTrackMediaEntity(track, streamUrl, options = {}) {
		if (!track) return null;
		const id = String(track.id);
		const publisher = track.publisher_metadata || {};
		const artist =
			publisher.artist ||
			track.user?.username ||
			"SoundCloud Artist";
		const title = track.title || "Track";
		const pageUrl =
			track.permalink_url ||
			options.pageUrl ||
			`https://soundcloud.com/${id}`;
		const rawCover = track.artwork_url || options.albumCover || track.user?.avatar_url || null;
		const coverUrl = media.normalizeArtworkUrl(rawCover, "t500x500");

		const container = options.container || "mp3";
		const ext = options.ext || "mp3";
		const mime =
			options.mime || (ext === "m4a" ? "audio/mp4" : "audio/mpeg");

		const representations = streamUrl
			? [
					{
						role: "audio",
						kind: "audio",
						id: ext,
						url: streamUrl,
						mime,
						container,
						ext,
						delivery: "direct",
						hasAudio: true,
						hasVideo: false,
					},
			  ]
			: [];

		const releaseDate = track.release_date || (/^\d{4}$/.test(track.release_year) && String(track.release_year)) || track.display_date || track.created_at || "";
		const year = String(releaseDate).match(/^\d{4}/)?.[0];

		const metadata = {
			title,
			artist,
			album: options.albumTitle || publisher.album_title || publisher.release_title || title,
			albumArtist: options.albumArtist || publisher.album_artist,
			publisher: track.label_name || publisher.publisher,
			composer: publisher.writer_composer,
			isrc: publisher.isrc,
			copyright: publisher.p_line || publisher.c_line,
			bpm: track.bpm,
			durationMs: track.duration,
			comment: track.description,
			year,
			genre: track.genre || undefined,
			trackNumber: options.trackNumber != null ? Number(options.trackNumber) : undefined,
			trackTotal: options.trackTotal != null ? Number(options.trackTotal) : undefined,
		};

		const item = {
			id,
			index: options.index != null ? Number(options.index) : 0,
			kind: "audio",
			representations,
			coverUrl,
			coverAlternatives: [rawCover, options.albumCover].filter(Boolean),
			requireCover: Boolean(coverUrl),
			metadata,
			resolverData: {
				trackId: id,
				url: pageUrl,
				albumTitle: options.albumTitle,
				trackNumber: options.trackNumber,
				trackTotal: options.trackTotal,
			},
		};

		return {
			source: "soundcloud",
			type: "audio",
			surface: "track",
			id,
			pageUrl,
			title,
			author: artist,
			publishDate: releaseDate,
			description: track.description || "",
			thumbnail: coverUrl,
			bestThumbnail: thumbnail(coverUrl),
			items: [item],
		};
	}

	function buildPlaylistMediaEntity(playlist, options = {}) {
		if (!playlist) return null;
		const id = String(playlist.id);
		const artist = playlist.user?.username || "SoundCloud Artist";
		const title = playlist.title || (playlist.is_album || playlist.set_type === "album" ? "Album" : "Playlist");
		const pageUrl =
			playlist.permalink_url ||
			options.pageUrl ||
			`https://soundcloud.com/sets/${id}`;
		const rawCover =
			playlist.artwork_url || playlist.user?.avatar_url || null;
		const coverUrl = media.normalizeArtworkUrl(rawCover, "t500x500");

		const isAlbum = playlist.is_album === true || playlist.set_type === "album";
		const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
		const totalTracks = tracks.length;

		const items = tracks.flatMap((track, index) => {
			if (!track?.id) return [];
			const entity = buildTrackMediaEntity({
				...track,
				id: track.id,
				title: track?.title || `Track ${index + 1}`,
				user: track.user?.username ? track.user : playlist.user,
				artwork_url: track?.artwork_url || playlist.artwork_url || track?.user?.avatar_url || rawCover,
				release_date: track.release_date || (isAlbum && !track.release_year && playlist.release_date),
				created_at: track.created_at || playlist.created_at,
				genre: track?.genre || playlist.genre,
			}, null, { albumTitle: title, albumArtist: isAlbum ? artist : null, albumCover: playlist.artwork_url,
				index, trackNumber: index + 1, trackTotal: totalTracks, pageUrl });
			return entity.items[0];
		});

		return {
			source: "soundcloud",
			type: "playlist",
			surface: isAlbum ? "album" : "playlist",
			id,
			pageUrl,
			title,
			author: artist,
			publishDate: playlist.release_date || playlist.created_at || "",
			description: playlist.description || "",
			thumbnail: coverUrl,
			bestThumbnail: thumbnail(coverUrl),
			items,
			outputFolder: `${artist} - ${title}`,
			numberingTracks: true,
		};
	}

	const soundcloudMain = {
		getClientId,
		cleanTrackId,
		resolveTrack,
		resolvePlaylist,
		resolveMediaStream,
		buildTrackMediaEntity,
		buildPlaylistMediaEntity,
		normalizeArtworkUrl: media.normalizeArtworkUrl,
		selectBestTranscoding: media.selectBestTranscoding,
		trackCache,
		playlistCache,
	};

	globalThis.appYaSoundcloudMain = soundcloudMain;

	if (typeof module !== "undefined" && module.exports) {
		module.exports = soundcloudMain;
	}
})();

