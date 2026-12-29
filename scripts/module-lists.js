"use strict";

const registry = [
    "js/core/sources.js",
    "js/generated/source-catalog.js",
    "js/core/url-policy.js",
    "js/core/media.js",
];
const planning = [
    "js/core/job-state.js",
    "js/core/format-planner.js",
    "js/core/filename-builder.js",
    "js/core/download-planner.js",
];
const controls = ["ui/injected/icons.js", "js/core/runtime.js", "ui/injected/actions.js", "js/core/job-state.js"];
const processing = ["js/core/audio-format.js", "js/core/download-runner.js", "js/extension/download-output.js"];

const optionalCore = {
    "audio-tagging": ["js/vendor/browser-id3-writer.6.0.0.js", "js/core/audio-tagger.js"],
    muxing: ["js/core/mp4-muxer.js", "js/core/muxer-registry.js"],
    "page-bridge": ["js/core/page-bridge.js"],
    "mp3-encoding": ["js/vendor/lamejs.1.2.7.js", "js/core/audio-encoder.js"],
};

const coreContent = [
    ...registry, ...planning, ...controls, ...processing,
    "js/core/media-session.js",
    "js/extension/content-client.js",
];
const coreBackground = [...registry, ...planning, "js/core/audio-tagger.js", ...optionalCore.muxing];
const corePopup = [...registry, "js/core/job-state.js", "js/core/format-planner.js", "js/core/runtime.js"];

function playerScripts(source) {
    return [...controls, ...source.modelScripts, ...source.playerScripts];
}

function siteModels(source) {
    return [...(source.modelScripts || []), ...(source.mediaScript ? [source.mediaScript] : [])];
}

function offscreenScripts(sources) {
    const features = new Set(sources.flatMap((source) => source.coreModules));
    features.delete("page-bridge");
    return [
        ...registry, ...planning,
        ...[...features].flatMap((feature) => optionalCore[feature]),
        ...sources.flatMap(siteModels),
        ...sources.flatMap((source) => source.processingScripts || []),
        ...processing, "js/background/site-offscreen-document.js",
    ];
}

function expandSource(source) {
    const models = siteModels(source);
    return {
        ...source,
        contentScripts: [...models, ...(source.processingScripts || []), ...source.contentScripts],
        backgroundScripts: [...models, ...source.backgroundScripts],
        popupScripts: [...models, ...(source.popupScripts || [])],
        pageScripts: source.playerScripts
            ? [...registry, ...playerScripts(source), source.mediaScript, ...source.pageScripts]
            : source.pageScripts,
    };
}

module.exports = { coreContent, coreBackground, corePopup, optionalCore, expandSource, offscreenScripts, playerScripts };
