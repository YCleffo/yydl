"use strict";

// Synthetic playback clock. Measures the observer only, without Electron or GPU.
const { observePlayer } = require("../desktop/mod/wallpaper-player");
const { performance } = require("node:perf_hooks");
const count = 40000;

async function measure(displays) {
    const meta = id => ({ id: String(id), title: "Title " + id, artists: [{ name: "Artist" }] });
    const root = { isRootModel: true, sonataState: { isPlaying: true, entityMeta: meta(2), duration: 3600 } };
    const state = {
        queueState: {
            entityList: { value: [1, 2, 3, 4].map(id => ({ entity: { data: { meta: meta(id) } } })) },
            index: { value: 1 },
        },
    };
    const bar = {
        __reactFiber$test: {
            memoizedProps: { value: root },
            dependencies: { firstContext: { memoizedValue: { state } } },
        },
    };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    const screens = [
        { id: 1, view: displays ? "player" : "off", lyrics: true },
        { id: 2, view: displays > 1 ? "clock" : "off", queue: true },
    ];
    let messages = 0, tick;
    const original = global.setInterval;
    try {
        global.setInterval = fn => { tick = fn; return 1; };
        observePlayer({
            getSettings: async () => ({ wallpaper: true, wallpaperScreens: screens }),
            getWallpaperScreens: async () => screens,
            onSettingsChanged() {},
            onWallpaperScreensChanged() {},
            sendWallpaper() { messages++; },
        }, doc);
        await new Promise(setImmediate);
        const start = process.cpuUsage(), time = performance.now();
        for (let i = 1; i <= count; i++) {
            root.sonataState.position = i / 4;
            tick?.();
        }
        const elapsed = performance.now() - time;
        const cpu = process.cpuUsage(start);
        return { displays, ticks: tick ? count : 0, messages,
            cpuMs: (cpu.user + cpu.system) / 1000, wallMs: Math.round(elapsed) };
    } finally {
        global.setInterval = original;
    }
}

(async () => {
    for (const displays of [0, 1, 2]) await measure(displays);
    for (const displays of [0, 1, 2]) console.log(await measure(displays));
})();
