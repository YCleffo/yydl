(() => {
	const media = globalThis.appYaSoundcloudMedia ||
		(typeof module !== "undefined" && module.exports ? require("./media.js") : null);
	if (!media) throw new Error("SoundCloud media module must be loaded first");

	let cachedClientId = null;
	const trackCache = new Map();
	const playlistCache = new Map();

	// Listen for messages from capture script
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
					const t = event.data.data;
					if (t.id) trackCache.set(String(t.id), t);
					if (t.permalink_url) trackCache.set(t.permalink_url, t);
				} else if (event.data.type === "playlist" && event.data.data) {
					const p = event.data.data;
					if (p.id) playlistCache.set(String(p.id), p);
					if (p.permalink_url)
						playlistCache.set(p.permalink_url, p);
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

	async function resolveTrack(trackUrlOrId, clientId = null) {
		let idOrUrl = normalizeUrlOrId(trackUrlOrId);
		if (!idOrUrl) throw new Error("Missing track URL or ID");

		const cleaned = cleanTrackId(idOrUrl);
		const isNumeric = /^\d+$/.test(cleaned);

		if (!isNumeric) {
			if (idOrUrl.startsWith("/")) {
				idOrUrl = `https://soundcloud.com${idOrUrl}`;
			} else if (
				!idOrUrl.startsWith("http://") &&
				!idOrUrl.startsWith("https://")
			) {
				idOrUrl = `https://soundcloud.com/${idOrUrl}`;
			}

			try {
				const parsed = new URL(idOrUrl);
				const parts = parsed.pathname.split("/").filter(Boolean);
				if (
					parts.length < 2 ||
					/^(?:discover|stream|search|charts|settings|you|upload|messages|imprint|terms|pages)$/i.test(
						parts[0],
					)
				) {
					throw new Error(
						"Указанный адрес не является страницей трека SoundCloud",
					);
				}
			} catch (e) {
				if (e.message.includes("не является страницей трека")) throw e;
			}
		}

		if (trackCache.has(idOrUrl)) {
			const cached = trackCache.get(idOrUrl);
			return cached;
		}
		if (trackCache.has(cleaned)) {
			const cached = trackCache.get(cleaned);
			return cached;
		}

		const cid = clientId || (await getClientId());
		const apiUrl = isNumeric
			? `https://api-v2.soundcloud.com/tracks/${encodeURIComponent(
					cleaned,
			  )}?client_id=${cid}`
			: `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(
					idOrUrl,
			  )}&client_id=${cid}`;

		let response = await fetch(apiUrl);
		if (response.status === 401 || response.status === 403) {
			const freshCid = await getClientId({ forceRefresh: true });
			const retryUrl = isNumeric
				? `https://api-v2.soundcloud.com/tracks/${encodeURIComponent(
						cleaned,
				  )}?client_id=${freshCid}`
				: `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(
						idOrUrl,
				  )}&client_id=${freshCid}`;
			response = await fetch(retryUrl);
		}

		if (!response.ok) {
			throw new Error(
				`SoundCloud track resolution failed with HTTP ${response.status}`,
			);
		}

		const track = await response.json();
		if (track && track.id) {
			trackCache.set(String(track.id), track);
			if (track.permalink_url) trackCache.set(track.permalink_url, track);
		}
		return track;
	}

	async function resolvePlaylist(playlistUrlOrId, clientId = null) {
		let idOrUrl = String(playlistUrlOrId || "").trim();
		if (!idOrUrl) throw new Error("Missing playlist URL or ID");

		const cleaned = cleanTrackId(idOrUrl);
		const isNumeric = /^\d+$/.test(cleaned);

		if (!isNumeric) {
			if (idOrUrl.startsWith("/")) {
				idOrUrl = `https://soundcloud.com${idOrUrl}`;
			} else if (
				!idOrUrl.startsWith("http://") &&
				!idOrUrl.startsWith("https://")
			) {
				idOrUrl = `https://soundcloud.com/${idOrUrl}`;
			}

			try {
				const parsed = new URL(idOrUrl);
				const parts = parsed.pathname.split("/").filter(Boolean);
				if (
					parts.length < 2 ||
					/^(?:discover|stream|search|charts|settings|you|upload|messages|imprint|terms|pages)$/i.test(
						parts[0],
					)
				) {
					throw new Error(
						"Указанный адрес не является страницей трека SoundCloud",
					);
				}
			} catch (e) {
				if (e.message.includes("не является страницей трека")) throw e;
			}
		}

		if (playlistCache.has(idOrUrl)) return playlistCache.get(idOrUrl);
		if (playlistCache.has(cleaned)) return playlistCache.get(cleaned);

		const cid = clientId || (await getClientId());
		const apiUrl = isNumeric
			? `https://api-v2.soundcloud.com/playlists/${encodeURIComponent(
					cleaned,
			  )}?client_id=${cid}`
			: `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(
					idOrUrl,
			  )}&client_id=${cid}`;

		let response = await fetch(apiUrl);
		if (response.status === 401 || response.status === 403) {
			const freshCid = await getClientId({ forceRefresh: true });
			const retryUrl = isNumeric
				? `https://api-v2.soundcloud.com/playlists/${encodeURIComponent(
						cleaned,
				  )}?client_id=${freshCid}`
				: `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(
						idOrUrl,
				  )}&client_id=${freshCid}`;
			response = await fetch(retryUrl);
		}

		if (!response.ok) {
			throw new Error(
				`SoundCloud playlist resolution failed with HTTP ${response.status}`,
			);
		}

		const playlist = await response.json();

		// Check for stub tracks (tracks that only contain { id: 12345 } without title/media)
		if (Array.isArray(playlist.tracks)) {
			const missingIds = [];
			for (const t of playlist.tracks) {
				if (t && t.id && (!t.title || !t.media)) {
					missingIds.push(t.id);
				}
			}

			if (missingIds.length > 0) {
				// Batch fetch full track data in chunks of 50
				const fullTracksMap = new Map();
				for (let i = 0; i < missingIds.length; i += 50) {
					const chunk = missingIds.slice(i, i + 50);
					const tracksApiUrl = `https://api-v2.soundcloud.com/tracks?ids=${chunk.join(
						"%2C",
					)}&client_id=${cid}`;
					try {
						const chunkRes = await fetch(tracksApiUrl);
						if (chunkRes.ok) {
							const tracksList = await chunkRes.json();
							if (Array.isArray(tracksList)) {
								for (const t of tracksList) {
									if (t && t.id) {
										fullTracksMap.set(t.id, t);
										trackCache.set(String(t.id), t);
										if (t.permalink_url)
											trackCache.set(t.permalink_url, t);
									}
								}
							}
						}
					} catch (_) {}
				}

				playlist.tracks = playlist.tracks.map((t) => {
					if (t && t.id && fullTracksMap.has(t.id)) {
						return fullTracksMap.get(t.id);
					}
					return t;
				});
			}
		}

		if (playlist && playlist.id) {
			playlistCache.set(String(playlist.id), playlist);
			if (playlist.permalink_url)
				playlistCache.set(playlist.permalink_url, playlist);
		}
		return playlist;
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
		const artist =
			track.publisher_metadata?.artist ||
			track.user?.username ||
			"SoundCloud Artist";
		const title = track.title || "Track";
		const pageUrl =
			track.permalink_url ||
			options.pageUrl ||
			`https://soundcloud.com/${id}`;
		const rawCover = track.artwork_url || track.user?.avatar_url || null;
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

		const releaseDate = track.release_date || track.created_at || "";
		let year;
		if (releaseDate) {
			try {
				year = new Date(releaseDate).getFullYear();
			} catch (_) {}
		}

		const metadata = {
			title,
			artist,
			album: options.albumTitle || title,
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
			bestThumbnail: coverUrl
				? {
						url: coverUrl,
						width: 500,
						height: 500,
						verified: true,
				  }
				: null,
			items: [item],
		};
	}

	function buildPlaylistMediaEntity(playlist, options = {}) {
		if (!playlist) return null;
		const id = String(playlist.id);
		const artist = playlist.user?.username || "SoundCloud Artist";
		const title = playlist.title || "Playlist";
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

		const items = tracks.map((track, idx) => {
			const trackId = String(track.id || `${id}:${idx}`);
			const trackArtist =
				track.publisher_metadata?.artist ||
				track.user?.username ||
				artist;
			const trackTitle = track.title || `Track ${idx + 1}`;
			const trackCover = media.normalizeArtworkUrl(
				track.artwork_url || track.user?.avatar_url || rawCover,
				"t500x500",
			);

			let year;
			const releaseDate =
				track.release_date ||
				track.created_at ||
				playlist.release_date ||
				playlist.created_at ||
				"";
			if (releaseDate) {
				try {
					year = new Date(releaseDate).getFullYear();
				} catch (_) {}
			}

			return {
				id: trackId,
				index: idx,
				kind: "audio",
				representations: [], // Populated on resolve
				coverUrl: trackCover || coverUrl,
				metadata: {
					title: trackTitle,
					artist: trackArtist,
					album: title,
					year,
					genre: track.genre || playlist.genre || undefined,
					trackNumber: idx + 1,
					trackTotal: totalTracks,
				},
			};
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
			bestThumbnail: coverUrl
				? {
						url: coverUrl,
						width: 500,
						height: 500,
						verified: true,
				  }
				: null,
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

