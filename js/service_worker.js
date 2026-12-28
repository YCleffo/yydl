console.log("[appYa/core] service_worker.js loaded");

// BEGIN GENERATED BACKGROUND IMPORTS
if (typeof importScripts === "function") importScripts(
	"core/sources.js",
	"generated/source-catalog.js",
	"core/url-policy.js",
	"core/media.js",
	"core/job-state.js",
	"core/format-planner.js",
	"core/filename-builder.js",
	"core/download-planner.js",
	"core/audio-tagger.js",
	"core/mp4-muxer.js",
	"core/muxer-registry.js",
	"sites/yandex/download-common.js",
	"sites/yandex/media.js",
	"sites/youtube/media.js",
	"sites/youtube/main.js",
	"sites/instagram/media.js",
	"sites/soundcloud/media.js",
	"sites/soundcloud/main.js",
	"core/download-queue.js",
	"background/response-timeout.js",
	"background/dispatcher.js",
	"background/media-jobs.js",
	"background/download-manager.js",
	"sites/yandex/background.js",
	"sites/youtube/background.js",
	"sites/instagram/background.js",
	"sites/soundcloud/background.js",
	"background/site-offscreen.js",
);
// END GENERATED BACKGROUND IMPORTS
if (
	typeof chrome !== "undefined" &&
	chrome.runtime &&
	chrome.runtime.onMessage &&
	typeof chrome.runtime.onMessage.addListener === "function"
) {
	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		return (
			globalThis.messageRouter?.handle(message, sender, sendResponse) ||
			false
		);
	});
}

// Discard credentials left by prior releases without reading or copying them.
globalThis.chrome?.storage?.local?.remove?.([
	"aYa_token",
	"appya.auth",
	"appya.auth.flow",
	"aYa_db",
	"aYa_tabID",
	"oauth_error",
]);
globalThis.chrome?.storage?.session?.remove?.([
	"appya.auth.flow",
	"oauth_error",
]);
// Previous releases kept a separate download history. Remove it on every start.
globalThis.chrome?.storage?.local?.remove?.("appYa_download_history");
// Prior job/history schemas kept page URLs and media links. Clear them once on update.
globalThis.chrome?.runtime?.onInstalled?.addListener?.((details) => {
	if (details.reason !== "update") return;
	globalThis.chrome?.storage?.local?.remove?.([
		"appYa_download_history",
		"appYa_media_jobs",
	]);
	globalThis.chrome?.storage?.session?.remove?.("appYa_media_jobs");
});
