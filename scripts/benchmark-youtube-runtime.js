// Synthetic scheduling benchmark. This does not measure Chrome, YouTube, or playback.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");

const count = 10000;
const frames = [];
let observer;
let syncCount = 0;
const context = vm.createContext({
    location: { href: "https://www.youtube.com/watch?v=abcdefghijk" },
    MutationObserver: class {
        constructor(callback) {
            this.callback = callback;
            observer = this;
        }
        observe() { }
        disconnect() { }
    },
    requestAnimationFrame(callback) {
        frames.push(callback);
        return frames.length;
    },
    cancelAnimationFrame() { },
    addEventListener() { },
    removeEventListener() { },
});
const file = path.join(__dirname, "..", "js/core/runtime.js");
vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
const runtime = context.appYaCore.startSiteRuntime({
    adapter: {
        syncUi() {
            syncCount++;
        },
    },
    root: {},
});
const mutation = {
    target: { nodeType: 1, dataset: {}, className: "yt-player" },
    addedNodes: [],
    removedNodes: [],
};
const start = performance.now();
for (let i = 0; i < count; i++) observer.callback([mutation]);
const dispatchMs = performance.now() - start;
for (const frame of frames.splice(0)) frame();
runtime.cleanup();
console.log(
    JSON.stringify({
        kind: "synthetic-runtime-only",
        mutationCallbacks: count,
        uiSyncs: syncCount,
        dispatchMs: Number(dispatchMs.toFixed(2)),
        chromeE2E: "NOT_MEASURED",
        playback: "NOT_MEASURED",
    }),
);
