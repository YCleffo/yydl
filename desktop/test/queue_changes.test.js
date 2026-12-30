"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { observePlayer, readQueue } = require("../mod/wallpaper-player");
const { queueLayout } = require("../mod/wallpaper-view");

const flush = () => new Promise(resolve => setImmediate(resolve));
function field(value) {
    const listeners = new Set();
    return {
        value, listeners,
        set(next) { this.value = next; for (const fn of listeners) fn(); },
        onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
}
function fixture() {
    const items = ["Предыдущая", "Удалённая", "Сейчас", "Первая", "Вторая", "Третья"].map((title, i) => ({
        entity: { data: { meta: { title, id: i + 1, durationMs: 30000, artists: [{ name: "Тест" }], isLyricsAvailable: i === 2 } } },
    }));
    const queue = { order: field([0, 1, 2, 3, 4, 5]), index: field(2), entityList: field(items), shuffle: field(false) };
    const root = { isRootModel: true, sonataState: { isPlaying: false, entityMeta: items[2].entity.data.meta, duration: 30 } };
    const state = { queueState: queue };
    const bar = { __reactFiber$test: { memoizedProps: { value: root }, dependencies: { firstContext: { memoizedValue: { state } } } } };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    return { doc, queue, items, root, state };
}

test("deleted queue entries are skipped on either side of the cursor even when order and index survive", () => {
    const { items, queue } = fixture();
    items[1].entity.hidden = true;
    items[3].entity.hidden = true;
    const ids = wave => readQueue(queue, "3", null, wave).map(entry => [entry.offset, entry.id]);
    assert.deepEqual(ids(true), [[-1, "1"], [1, "5"]]);
    assert.deepEqual(ids(false), [[-1, "1"], [1, "5"], [2, "6"]]);
    queue.order.value = [3, 5, 2, 1, 0, 4];
    assert.deepEqual(ids(false), [[-1, "6"], [1, "1"], [2, "5"]]);
    queue.order.value = [];
    assert.deepEqual(ids(false), []);
});

test("pause, play next, shuffle and removal publish one atomic queue patch and redirect local preparation", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { doc, items, queue, state } = fixture();
    const events = [], analyses = [];
    let settings, firstReport, finish;
    const pending = new Promise(resolve => { finish = resolve; });
    observePlayer({
        getSettings: async () => ({ wallpaper: true, wallpaperScreens: [{ view: "clock" }] }),
        onSettingsChanged(fn) { settings = fn; },
        sendWallpaper(data) { events.push(data); },
        lookupLyrics: async q => q.title === "Сейчас" ? { instrumental: true } : null,
        recognizeLyrics: async () => true,
        analyzeLyricsAudio: async (request, report) => {
            analyses.push(request.id);
            firstReport ||= report;
            if (analyses.length === 1) await pending;
            return false;
        },
    }, doc);
    await flush();
    assert.equal(events[0].playing, false);
    assert.deepEqual(analyses, ["4"]);
    assert.equal(firstReport(), true);
    items[1].entity.hidden = true;
    queue.entityList.set(items);
    queue.order.set([0, 1, 2, 5, 3, 4]);
    queue.shuffle.set(true);
    await flush();
    assert.equal(firstReport(), false, "old decode stops accepting windows");
    finish();
    await flush();
    assert.deepEqual(analyses, ["4", "6"]);
    assert.equal(events.length, 2);
    assert.equal(events[1].title, undefined);
    assert.deepEqual(events[1].queue.map(row => row.title), ["Предыдущая", "Третья", "Первая"]);
    items[5].entity.hidden = true;
    queue.entityList.set(items);
    await flush();
    assert.deepEqual(analyses, ["4", "6", "4"]);
    assert.deepEqual(events.at(-1).queue.map(row => row.title), ["Предыдущая", "Первая", "Вторая"]);
    queue.order.set([0, 1, 2, 3, 4]);
    await flush();
    t.mock.timers.tick(500);
    assert.equal(events.length, 3, "the same visible queue is not redrawn");
    state.queueState = fixture().queue;
    t.mock.timers.tick(250);
    assert.equal(queue.index.listeners.size, 0);
    assert.equal(state.queueState.order.listeners.size, 1);
    settings({ wallpaper: false, lyricsAnalysis: false, externalLyrics: false });
    assert.equal(state.queueState.order.listeners.size, 0);
});

test("a late local recording is prepared for its own queue entry without starting another player", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { items, queue, doc, root, state } = fixture();
    const reports = [], events = [];
    const blob = "blob:music-application://desktop/11223344-2233-4455-99aa-0123456789ab";
    const detached = { currentSrc: blob, readyState: 4, duration: 30, play: () => assert.fail("second player") };
    state.currentMediaPlayer = { value: { nextAudioElement: { value: detached } } };
    let settings;
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { settings = fn; },
        sendWallpaper(data) { events.push(data); },
        lookupLyrics: async q => q.title === "Сейчас" ? { instrumental: true } : null,
        recognizeLyrics: async () => [],
        async analyzeLyricsAudio(request) { if (request.id === "4") reports.push(request.blob || null); return false; },
    }, doc);
    await flush();
    for (const patch of [{ trackId: 5 }, { trackId: 4, mediaKeys: {} }, { trackId: 4, duration: 32 },
        { trackId: 4, currentSrc: "https://example.org/file" }]) {
        items[3].entity.data.audioElement = { ...detached, ...patch };
        queue.entityList.set(items);
        await flush();
    }
    assert.deepEqual(reports, [null]);
    items[3].entity.data.audioElement = { value: detached };
    queue.entityList.set(items);
    await flush();
    assert.deepEqual(reports, [null, blob]);
    assert.equal(root.sonataState.entityMeta.id, 3);
    assert.ok(!JSON.stringify(events).includes(blob));
    settings({ externalLyrics: false, wallpaper: false });
});

test("hidden playback without lyrics starts instantly and preserves the queue handoff", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { doc, queue, root, items } = fixture();
    const handlers = new Map(), reads = [], searches = [], warms = [];
    doc.hidden = true;
    doc.addEventListener = (event, handler) => handlers.set(event, handler);
    doc.removeEventListener = event => handlers.delete(event);
    let settings, native = 0, release, probe;
    const wait = new Promise(resolve => { release = resolve; });
    for (const row of items) row.entity.data.meta.isLyricsAvailable = false;
    root.fullscreenPlayer = { syncLyrics: { getData() { native++; }, isLoading: true } };
    root.trackLyrics = { getLyrics() { native++; }, isLoading: true };
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        getWallpaperScreens: () => new Promise(() => {}),
        onSettingsChanged(fn) { settings = fn; },
        lookupLyrics: async (query, active) => { searches.push([query.title, active.title]); return null; },
        warmLyrics: async language => { warms.push(language); },
        recognizeLyrics: async () => [],
        async analyzeLyricsAudio(request, report) {
            reads.push(request.id);
            if (request.id === "4") { probe = report; await wait; }
            return false;
        },
    }, doc);
    await flush();
    assert.deepEqual(searches, [["Сейчас", "Сейчас"], ["Первая", "Сейчас"]]);
    assert.deepEqual(reads, ["3", "4"]);
    assert.deepEqual(warms, [], "no idle speech processes during a paused startup");
    queue.index.set(3);
    await flush();
    assert.equal(probe(), true);
    root.sonataState.entityMeta = items[3].entity.data.meta;
    root.sonataState.isPlaying = true;
    handlers.get("play")({ target: { paused: true } });
    handlers.get("playing")({ target: { paused: true } });
    assert.deepEqual(searches.slice(2), [["Вторая", "Первая"]], "no timer tick or duplicate lookup on play");
    assert.equal(probe(), true, "the active analysis belongs to the same job after promotion");
    release();
    await flush();
    assert.deepEqual(reads, ["3", "4", "5"]);
    assert.deepEqual(warms, ["ru"], "only the active track needs to warm the live recognizer");
    assert.equal(native, 0);
    settings({ externalLyrics: false });
    assert.ok(!handlers.has("playing"));
});

test("a fixed queue prepares farther tracks in order, while the radio does not speculate past its first recommendation", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    for (const radio of [false, true]) {
        const { doc, items, root, queue } = fixture();
        items[2].entity.data.meta.isLyricsAvailable = false;
        root.sonataState.duration = 8;
        for (const row of items) row.entity.data.meta.durationMs = 8000;
        root.sonataState.isVibeContext = radio;
        const searches = [], reads = [], published = [];
        let settings, release;
        const wait = new Promise(resolve => { release = resolve; });
        observePlayer({
            getSettings: async () => ({ wallpaper: true }),
            onSettingsChanged(fn) { settings = fn; },
            sendWallpaper(event) { published.push(event); },
            async lookupLyrics(query) {
                searches.push(query.title);
                return { provider: "local", exactCredits: true, estimated: true,
                    lines: [{ text: "Проверка работы очереди", fromSec: 0 }] };
            },
            recognizeLyrics: async () => [],
            async analyzeLyricsAudio(request, report) {
                reads.push(request.id);
                if (request.id === "4") await wait;
                report(["Проверка", "работы", "очереди"].map((text, i) =>
                    ({ text, start: 2 + .4 * i, end: 2.3 + .4 * i })), 0, 8, 100, "ru");
                return true;
            },
        }, doc);
        await flush();
        t.mock.timers.tick(2500);
        await flush();
        assert.deepEqual(searches, ["Сейчас", "Первая"], "the next scan has priority");
        release();
        await flush();
        for (let i = 0; i < 4; i++) { t.mock.timers.tick(1000); await flush(); }
        assert.deepEqual(reads, radio ? ["3", "4"] : ["3", "4", "5", "6"]);
        if (!radio) {
            root.sonataState.entityMeta = items[5].entity.data.meta;
            queue.index.set(5);
            await flush();
            assert.equal(published.at(-1).lyrics.lines[0].fromSec, 2);
            assert.deepEqual(searches, ["Сейчас", "Первая", "Вторая", "Третья"]);
            assert.equal(reads.length, 4, "no new decode when jumping to the fourth prepared song");
        }
        settings({ externalLyrics: false });
    }
});

test("a separate queue controller prepares lyrics without sending queue diagnostics to the panel", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { doc, items, root, queue, state } = fixture();
    const fiber = doc.querySelector().__reactFiber$test;
    const progress = field({ position: 7, duration: 30 });
    fiber.dependencies.firstContext.memoizedValue = { state: { playerState: { progress } } };
    fiber.return = { memoizedProps: { value: { state } } };
    items[3].entity.data.meta.durationMs = 30600;
    root.fullscreenPlayer = { syncLyrics: { isResolved: true, currentTrackId: 3, lines: [{ text: "В плеере", fromSec: 1 }] } };
    root.sonataState.isVibeContext = true;
    let settings, last;
    const calls = [], wait = Promise.withResolvers();
    const original = globalThis.appYaCreateLyricsPanel;
    globalThis.appYaCreateLyricsPanel = () => (...args) => { last = args; };
    t.after(() => {
        if (original) globalThis.appYaCreateLyricsPanel = original;
        else delete globalThis.appYaCreateLyricsPanel;
    });
    observePlayer({
        getSettings: async () => ({ wallpaper: false }),
        onSettingsChanged(fn) { settings = fn; },
        recognizeLyrics: async () => [],
        lookupLyrics(query, active) { calls.push([query.title, active.title]); return wait.promise; },
    }, doc);
    await flush();
    assert.deepEqual(calls, [["Первая", "Сейчас"]]);
    assert.equal(last[0].position, 7);
    assert.equal(last.length, 8, "pending queue job stays private");
    wait.resolve({ provider: "LRCLIB", lines: [{ text: "Подготовлено", fromSec: 2 }] });
    await flush();
    t.mock.timers.tick(250);
    assert.equal(last.length, 8, "resolved queue job stays private");
    root.sonataState.entityMeta = items[3].entity.data.meta;
    queue.index.set(3);
    await flush();
    assert.equal(last[1].lines[0].text, "Подготовлено");
    assert.deepEqual(calls, [["Первая", "Сейчас"], ["Вторая", "Первая"]]);
    settings({ externalLyrics: false });
});

test("a stranded wave cursor cannot keep deleted neighbors visible indefinitely", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { doc, queue, root } = fixture();
    root.sonataState.isVibeContext = true;
    const events = [];
    let settings;
    observePlayer({
        getSettings: async () => ({ wallpaper: true, wallpaperScreens: [{ view: "clock" }] }),
        onSettingsChanged(fn) { settings = fn; },
        sendWallpaper: event => events.push(event),
    }, doc);
    await flush();
    assert.deepEqual(events.at(-1).queue.map(item => item.id), ["2", "4"]);
    queue.order.set([]);
    await flush();
    t.mock.timers.tick(500);
    assert.equal(events.length, 1, "allow the two player updates to settle");
    t.mock.timers.tick(250);
    assert.deepEqual(events.at(-1).queue, []);
    queue.index.set(1);
    queue.order.set([0, 2, 4]);
    await flush();
    assert.deepEqual(events.at(-1).queue.map(item => item.id), ["1", "5"]);
    settings({ wallpaper: false });
});

test("stable row matching follows inserts, removal, swaps, previous and repeated IDs", () => {
    function layout(before, after) {
        const items = list => list.map((id, i) => id ? { id, offset: i - 1 } : null);
        const next = items(after);
        return queueLayout(items(before), next[1], next.filter(Boolean)).from;
    }
    assert.deepEqual(layout([1, 2, 3, 4], [1, 2, 4, 5]), [0, 1, 3, -1]);
    assert.deepEqual(layout([1, 2, 3, 4], [1, 2, 5, 3]), [0, 1, -1, 2]);
    assert.deepEqual(layout([1, 2, 3, 4], [1, 2, 4, 3]), [0, 1, 3, 2]);
    assert.deepEqual(layout([1, 2, 3, 4], [null, 1, 2, 3]), [-1, 0, 1, 2]);
    assert.deepEqual(layout([1, 2, 1, 3], [1, 2, 3, 1]), [0, 1, 3, 2]);
});
