(() => {
	const core = globalThis.appYaCore;
	core.sources.register({
		id: "fixture-site",
		name: "Fixture Site",
		matches: ["https://fixture.example/*"],
		capabilities: {
			image: true,
			audio: true,
			video: true,
			collections: true,
		},
		urlPolicy: {
			validatePageUrl: (value) =>
				new URL(value).hostname === "fixture.example",
			validateMediaUrl: (value) =>
				new URL(value).hostname === "cdn.fixture.example",
			validateThumbnailUrl: (value) =>
				new URL(value).hostname === "cdn.fixture.example",
		},
		detectMedia() {
			const items = [
				{
					id: "photo",
					kind: "image",
					representations: [
						{
							id: "original",
							kind: "image",
							role: "image",
							url: "https://cdn.fixture.example/photo.jpg",
							width: 2000,
							height: 1000,
							container: "jpg",
							mime: "image/jpeg",
						},
					],
				},
				{
					id: "song",
					kind: "audio",
					representations: [
						{
							id: "mp3",
							kind: "audio",
							role: "audio",
							url: "https://cdn.fixture.example/song.mp3",
							bitrate: 320000,
							container: "mp3",
							mime: "audio/mpeg",
						},
					],
				},
				{
					id: "movie",
					kind: "video",
					representations: [
						{
							id: "1080",
							kind: "video",
							role: "muxed",
							url: "https://cdn.fixture.example/movie.mp4",
							height: 1080,
							width: 1920,
							hasAudio: true,
							container: "mp4",
							mime: "video/mp4",
						},
					],
				},
			];
			return core.normalizeMediaEntity({
				source: "fixture-site",
				id: "collection",
				type: "gallery",
				pageUrl: "https://fixture.example/collection",
				title: "Fixture Collection",
				items,
			});
		},
		getCurrentMedia() {
			return this.detectMedia();
		},
		getFormats(item) {
			return core.formatPlanner.list(item);
		},
		getMetadata() {
			return { title: "Fixture Collection" };
		},
	});
})();
