"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createLyricsLibrary, formatLrc } = require("../mod/lyrics-library");
const { createGeneratedTiming } = require("../mod/lyrics-timing");
const { mergePasses } = require("../mod/lyrics-deep-lines");
const { originalClock } = require("../mod/lyrics-deep");
const { createLyricsLookup } = require("../mod/lyrics");
const { createAudioAnalyzer } = require("../mod/lyrics-audio");

const track = { id: "123", artist: "Studio", title: "Test", duration: 84 };
const sample = { generated: true, lines: [
    { text: "test line", fromSec: 1.02, words: [
        { text: "test", fromSec: 1.02, toSec: 1.35 }, { text: "line", fromSec: 1.39, toSec: 2.1 },
    ] },
    { text: "closing", fromSec: 65.555 },
] };

test("saved cues survive restart, match the recording and cannot overwrite edits", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyrics-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = createLyricsLibrary(dir);
    assert.ok(store.save(track, sample));
    assert.deepEqual(createLyricsLibrary(dir).read(track).lines, sample.lines);
    assert.equal(store.read({ ...track, title: "other" }), null);
    assert.equal(store.read({ ...track, duration: 90 }), null);
    assert.equal(store.save({ ...track, id: "../4" }, sample), false);
    assert.equal(store.save(track, { lines: sample.lines.slice().reverse() }), false);
    const timing = createGeneratedTiming(sample, track.duration, value => assert.ok(store.save(track, value, true)), formatLrc.bind(null, track));
    assert.ok(timing.edit(0, "new line"));
    assert.equal(timing.mark(1, .2), false);
    assert.ok(timing.mark(0, 3));
    timing.setOffset(.5);
    assert.equal(store.save(track, sample), false);
    const result = createLyricsLibrary(dir).read(track);
    assert.equal(result.edited, true);
    assert.equal(result.lines[0].text, "new line");
    assert.equal(result.lines[0].words[0].fromSec, 3.5);
    assert.match(timing.exportLrc(), /\[00:03\.500\]new line\r\n\[01:06\.055\]closing/);
    timing.reset();
    assert.equal(timing.value.lines[0].fromSec, 1.02);
    assert.equal(timing.value.lines[0].text, "new line");
    timing.edit(0, "single");
    assert.equal(timing.value.lines[0].words, undefined);
});

test("consensus votes per pass, rechecks disputed cues and keeps actual subword times", () => {
    const pass = (word, p = .8) => [
        { text: "Test " + word, offsets: { from: 100, to: 1300 }, tokens: [
            { text: " Te", offsets: { from: 100, to: 350 }, p },
            { text: "st", offsets: { from: 350, to: 600 }, p },
            { text: " " + word, offsets: { from: 650, to: 1300 }, p },
        ] },
        { text: "End", offsets: { from: 2000, to: 3000 } },
    ];
    const options = { offset: 2, duration: 10, title: "", disputes: [] };
    const merged = mergePasses(pass("wrong", .94), pass("right"), options, pass("right"), pass("right"), pass("right"));
    assert.equal(merged.lines[0].text, "Test right");
    assert.equal(merged.lines[0].words[1].fromSec, 2.65);
    assert.equal(options.disputes.length, 0);
    const run = opts => mergePasses(pass("wrong", .94), pass("right"), opts, pass("right"), pass("wrong"));
    assert.equal(run(options).lines[0].text, "Test wrong");
    assert.equal(options.disputes.length, 1);
    assert.equal(run({ ...options, reviewRows: originalClock(pass("right"), 1, 2) }).lines[0].text, "Test right");
    assert.equal(originalClock(pass("test"), .9, 2)[0].tokens[2].offsets.from, 2585);
});

test("search diagnostics distinguish a denied catalog, failed fallback and ordinary misses without extra requests", async () => {
    let calls = 0;
    const lookup = createLyricsLookup(async url => {
        calls++;
        return new Response("", { status: String(url).includes("txtsong.ru") ? 403 : 404 });
    }, { fallback: async () => new Response("", { status: 403 }), route: "interface:Ethernet" });
    const q = { ...track, title: "Проверка" };
    assert.equal(await lookup(q), null);
    const n = calls;
    const details = Object.fromEntries(lookup.details(q).map(row => [row.source, row.status]));
    assert.match(details["TxTsong.ru"], /Доступ запрещён/);
    assert.equal(details.LRCLIB, "Нет совпадений");
    assert.equal(details["Резервное подключение"], "Ethernet");
    assert.equal(calls, n);
    lookup.clear();
    assert.deepEqual(lookup.details(q), []);
});

test("deep analysis rechecks for local audio after a lightweight decode without invalidating its active job", async t => {
    const original = globalThis.OfflineAudioContext;
    t.after(() => { globalThis.OfflineAudioContext = original; });
    globalThis.OfflineAudioContext = class {
        decodeAudioData(buffer) {
            return { duration: 2, numberOfChannels: 1, sampleRate: 16000,
                getChannelData: () => new Float32Array(32000).fill(buffer.byteLength) };
        }
    };
    const q = { ...track, duration: 2, language: "en" };
    const analyze = createAudioAnalyzer(async () => new ArrayBuffer(1), async () => [], async () => new ArrayBuffer(2));
    t.after(analyze.clear);
    await analyze(q, () => true);
    const run = async () => new Float32Array((await analyze.deep(q, assert.fail, () => false)).pcm)[0];
    assert.equal(await run(), 2);
    await analyze.choose(q.id, q.duration, async () => new ArrayBuffer(3));
    assert.equal(await run(), 3);
});
