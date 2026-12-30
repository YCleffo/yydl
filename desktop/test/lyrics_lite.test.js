"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const lite = require("../mod/lyrics-manual");
const full = require("../mod/lyrics-timing");

test("Lite manual cues are chronological, saved and compatible with full alignment", () => {
    const track = { id: "18", title: "Demo", artist: "Studio", duration: 20 };
    const lyrics = { estimated: true, untimed: true, provider: "Test",
        lines: ["First sample", "Another phrase", "Third sample"].map((text, i) => ({ text, fromSec: i * 6 })) };
    const entries = new Map();
    const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
    const editor = lite.createTiming(track, lyrics, storage);
    assert.equal(editor.at(5).untimed, true);
    assert.ok(editor.mark(0, 3));
    assert.ok(editor.mark(1, 7));
    assert.equal(editor.mark(2, 6), false);
    assert.equal(editor.at(8).lines[2].seekOnly, true);
    editor.setOffset(.5);
    const restored = full.createTiming(track, lyrics, storage);
    assert.deepEqual(restored.marks, editor.marks);
    assert.equal(restored.at(8).lines[1].fromSec, 7.5);
    assert.ok(restored.mark(2, 15));
    const back = lite.createTiming(track, lyrics, storage);
    assert.equal(back.at(17).lines[2].fromSec, 15);
    back.reset();
    assert.strictEqual(back.at(2), lyrics);
    const synced = { ...lyrics, estimated: false, untimed: false };
    const corrected = lite.createTiming(track, synced, storage);
    assert.equal(corrected.at(8).lines[1].fromSec, 6);
    corrected.setOffset(-.5);
    assert.equal(corrected.at(8).lines[1].fromSec, 5.5);
});
