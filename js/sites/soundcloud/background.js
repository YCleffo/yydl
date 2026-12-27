(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const source = core.sources?.get?.("soundcloud");
	const main = globalThis.appYaSoundcloudMain;

	if (source && main) {
		source.resolveRequest = async function (request, tabId, settings) {
			const resolverData = request.resolverData || {};
			const clientId = await main.getClientId();
			let track = null;
			if (resolverData.trackId) {
				track = await main.resolveTrack(resolverData.trackId, clientId);
			} else if (resolverData.url) {
				track = await main.resolveTrack(resolverData.url, clientId);
			} else if (request.pageUrl) {
				try {
					const parsed = new URL(
						request.pageUrl,
						"https://soundcloud.com",
					);
					const parts = parsed.pathname.split("/").filter(Boolean);
					if (
						parts.length >= 2 &&
						!/^(?:discover|stream|search|charts|settings|you|upload|messages|imprint|terms|pages)$/i.test(
							parts[0],
						)
					) {
						track = await main.resolveTrack(
							request.pageUrl,
							clientId,
						);
					}
				} catch (_) {}
			}
			if (!track) throw new Error("Could not resolve SoundCloud track");

			const stream = await main.resolveMediaStream(track, clientId);
			if (!stream?.streamUrl)
				throw new Error("Could not resolve SoundCloud media stream");

			const artworkUrl = main.normalizeArtworkUrl(
				track.artwork_url || track.user?.avatar_url,
				"t500x500",
			);
			const artist =
				track.publisher_metadata?.artist ||
				track.user?.username ||
				"SoundCloud Artist";
			const title = track.title || "Track";

			let year;
			const releaseDate = track.release_date || track.created_at || "";
			if (releaseDate) {
				try {
					year = new Date(releaseDate).getFullYear();
				} catch (_) {}
			}

			const ext = stream.ext || "mp3";
			const mime = stream.mime || "audio/mpeg";
			const container = stream.container || "mp3";

			return {
				...request,
				deferred: false,
				url: stream.streamUrl,
				formatId: ext,
				mime,
				container,
				filename: resolverData.albumTitle && request.filename ? request.filename : core.buildMediaFilename({
					source: "soundcloud",
					author: artist,
					title,
					kind: "audio",
					ext,
				}),
				title,
				author: artist,
				coverUrl: artworkUrl,
				requireCover: Boolean(artworkUrl),
				metadata: {
					title,
					artist,
					album: resolverData.albumTitle || title,
					year,
					genre: track.genre || undefined,
					trackNumber: resolverData.trackNumber
						? Number(resolverData.trackNumber)
						: undefined,
					trackTotal: resolverData.trackTotal
						? Number(resolverData.trackTotal)
						: undefined,
				},
				processors: [{ type: "audio-tag" }],
			};
		};
	}
})();

