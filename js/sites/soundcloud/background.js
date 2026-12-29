(() => {
	const core = globalThis.appYaCore;
	const source = core.sources.get("soundcloud");
	const main = globalThis.appYaSoundcloudMain;

	source.resolveRequest = async function (request) {
		const data = request.resolverData || {};
		const clientId = await main.getClientId();
		const track = await main.resolveTrack(data.trackId || data.url || request.pageUrl, clientId);
		if (!track) throw new Error("Не удалось получить данные трека SoundCloud");

		const stream = await main.resolveMediaStream(track, clientId);
		if (!stream?.streamUrl) throw new Error("Не удалось получить аудиопоток трека");
		const entity = main.buildTrackMediaEntity(track, stream.streamUrl, {
			pageUrl: request.pageUrl,
			albumTitle: data.albumTitle,
			albumCover: request.coverUrl,
			albumArtist: request.metadata?.albumArtist,
			trackNumber: data.trackNumber,
			trackTotal: data.trackTotal,
			ext: stream.ext,
			mime: stream.mime,
			container: stream.container,
		});
		if (data.albumTitle) {
			const item = entity.items[0];
			const meta = request.metadata || {};
			if (!track.publisher_metadata?.artist && !track.user?.username && meta.artist) {
				item.metadata.artist = entity.author = meta.artist;
			}
			if (!track.title && meta.title) item.metadata.title = entity.title = meta.title;
			for (const [field, value] of Object.entries(meta)) item.metadata[field] ||= value;
			item.coverAlternatives.push(...(request.coverAlternatives || []));
		}
		const plan = core.downloadPlanner.plan({ entity, item: entity.items[0] });
		if (!plan) throw new Error("Не удалось составить план загрузки трека");
		// The collection already chose the folder and track number before resolving the URL.
		if (data.albumTitle && request.filename) plan.filename = request.filename;
		return plan;
	};
})();

