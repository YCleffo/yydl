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
        lookupLyrics: async () => null,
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
