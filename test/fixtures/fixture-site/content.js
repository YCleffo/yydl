(() => {
	const core = globalThis.appYaCore;
	const source = core.sources.get("fixture-site");
	const session = core.createMediaSession({ source: "fixture-site" });
	chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
		if (message?.action === "appya.get-page-context") {
			sendResponse({
				supported: true,
				source: "fixture-site",
				entity: source.getCurrentMedia(),
				capabilities: {
					downloadVideo: true,
					downloadAudio: true,
					downloadThumbnail: true,
					downloadCollection: true,
				},
				job: session.getJob(),
			});
			return true;
		}
		if (message?.action === "appya.download-current-media") {
			const entity = source.getCurrentMedia();
			const kind = message.kind === "thumbnail" ? "image" : message.kind;
			const item = entity.items.find(
				(candidate) => candidate.kind === kind,
			);
			(message.kind === "collection"
				? session.downloadMany(entity)
				: session.download(entity, item)
			).then(sendResponse, (error) =>
				sendResponse({ success: false, error: error.message }),
			);
			return true;
		}
		return false;
	});
})();
