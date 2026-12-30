"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { focusVocals, compareReadings, hasBacking } = require("../mod/lyrics-vocals");
const { analyzeBuffer } = require("../mod/lyrics-audio");
const { createTranscript } = require("../mod/lyrics-local");
const { StorageManager } = require("../mod/storage");

test("accurate transcription is the default and both modes survive settings reload", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-voice-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = new StorageManager(dir);
    assert.equal(store.getSettings().lyricsMode, "accurate");
    store.updateSettings({ lyricsMode: "fast" });
    assert.equal(new StorageManager(dir).getSettings().lyricsMode, "fast");
    assert.equal(store.updateSettings({ lyricsMode: "other" }).lyricsMode, "fast");
    store.updateSettings({ lyricsMode: "accurate" });
    assert.equal(store.getSettings().lyricsMode, "accurate");
});

test("only the accurate file pass sends mid and side, in time and without writing to the recording", async () => {
    const channels = [.5, .25].map(n => new Float32Array(16000).fill(n));
    const audio = { sampleRate: 16000, numberOfChannels: 2, getChannelData: i => channels[i] };
    for (const [verify, accurate] of [[true, false], [false, true], [true, true]]) {
        const received = [];
        assert.ok(await analyzeBuffer(audio, "ru", async frame => {
            received.push(frame);
            return { words: [], check: [] };
        }, () => true, 0, 1, verify, false, false, accurate));
        assert.equal(received.length, 1);
        const [frame] = received;
        assert.equal(new Float32Array(frame.pcm)[0], .375);
        if (verify && accurate) {
            assert.ok(frame.accurate && frame.side.byteLength === frame.pcm.byteLength);
            assert.equal(new Float32Array(frame.side)[0], .125);
        } else assert.ok(!frame.side && !frame.accurate);
    }
    assert.ok(channels[0].every(v => v === .5) && channels[1].every(v => v === .25));
});

test("voice mask suppresses steady noise and side energy without shifting the central signal", () => {
    const sample = new Float32Array(32029);
    sample[16400] = .6;
    const signal = sample.map((v, i) => v + .1 * Math.sin(i * .31));
    const original = signal.slice();
    const focused = focusVocals(signal);
    assert.ok(hasBacking(signal) && !hasBacking(sample));
    assert.equal(focused.length, original.length);
    assert.deepEqual(signal, original);
    assert.ok(focused.every(Number.isFinite));
    assert.equal(focused.indexOf(Math.max(...focused)), 16400);
    const power = a => a.reduce((sum, v) => sum + v * v, 0);
    assert.ok(power(focused) < power(signal) * .15);
    assert.ok(power(focusVocals(sample, sample)) < power(focusVocals(sample)) * .4);
    assert.equal(power(focusVocals(new Float32Array(8000))), 0);
});

const phrase = line => line.split(" ").map((text, i) => ({ text, start: .5 + .44 * i, end: .84 + .44 * i }));
const clear = phrase("Проверяем вторую часть нашего примера.");
const disputed = phrase("Проверяем вторую масть нашего примера.");

test("a third reading can resolve a dispute and a single pass cannot verify itself", () => {
    const picked = compareReadings([disputed, clear, clear.map(w => ({ ...w, start: w.start + .08 }))]);
    assert.deepEqual(picked.words, clear);
    assert.equal(picked.check.length, clear.length);
    assert.deepEqual(compareReadings([[], [], clear, clear]).words, clear);
    assert.equal(compareReadings([clear, []]).check.length, 0);
    assert.equal(compareReadings([clear, clear.map(w => ({ ...w, start: w.start + 1 }))]).check.length, 0);
    assert.equal(compareReadings([phrase("Раз раз"), phrase("Раз")]).check.length, 1);
});

test("a repeated passage can confirm a local alternative without borrowing timestamps or changing other verses", () => {
    for (const mode of ["accurate", "fast", "unheard", "offbeat", "ambiguous", "other"]) {
        const draft = createTranscript({ duration: 20 }, "ru");
        draft.autoListen = true;
        draft.accurate = mode !== "fast";
        const prior = clear.map(w => ({ ...w }));
        if (mode === "offbeat") prior[1].start += .25;
        if (mode === "other") prior[1].text = "первую";
        const pair = compareReadings([disputed, mode === "unheard" ? clear.filter((_, i) => i !== 2) : clear]);
        draft.match(pair.words, 0, 5, "ru", false, pair.check);
        assert.ok(!draft.preview.lines.some(l => l.text.includes("часть")));
        if (mode === "ambiguous") draft.match(disputed, 7, 5, "ru", false, disputed);
        draft.match(prior, 14, 5, "ru", false, prior);
        const rows = draft.preview.lines;
        assert.equal(rows[0].fromSec, .5);
        assert.equal(rows[0].text === "Проверяем вторую часть нашего примера.", mode === "accurate", mode);
        assert.equal(rows.at(-1).fromSec, 14.5);
        if (mode === "accurate") {
            assert.equal(draft.checkedLive(0, 20), false, "too little vocabulary for a complete transcript");
            draft.clearEvidence();
            assert.equal(draft.preview, null);
        }
    }
});
