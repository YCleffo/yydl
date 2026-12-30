"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stereoWav, readVocals, windows, vocalOffset, processStem } = require("../mod/lyrics-stems");
const { mergePasses } = require("../mod/lyrics-deep-lines");

function stemWav(frames, sample) {
    const bytes = stereoWav(new Float32Array(frames).fill(sample));
    bytes.writeUInt32LE(44100, 24);
    bytes.writeUInt32LE(44100 * 4, 28);
    return bytes;
}

test("a stereo input reconstructs left and right, clamps peaks and duplicates mono", () => {
    const mid = Float32Array.of(.25, .75, -.75);
    const side = Float32Array.of(.25, .5, .5);
    const bytes = stereoWav(mid, side);
    assert.equal(bytes.readUInt16LE(22), 2);
    assert.equal(bytes.readUInt32LE(24), 16000);
    assert.equal(bytes.readUInt32LE(40), 12);
    assert.deepEqual(Array.from(new Int16Array(bytes.buffer, bytes.byteOffset + 44, 6)),
        [16384, 0, 32767, 8192, -8192, -32768]);
    const mono = stereoWav(mid);
    assert.equal(mono.readInt16LE(44), mono.readInt16LE(46));
    assert.equal(mid[0], .25);
    assert.equal(side[0], .25);
});

test("the isolated clock is sample-aligned, including a short final Spleeter hop", () => {
    const data = stemWav(44100 - 960, 0);
    data.writeInt16LE(32000, 44 + 4 * 22050);
    data.writeInt16LE(32000, 46 + 4 * 22050);
    const samples = readVocals(data, 16000);
    assert.equal(samples.length, 16000);
    assert.equal(samples.indexOf(Math.max(...samples)), 8000);
    assert.equal(samples.at(-1), 0);
    assert.throws(() => readVocals(data, 20000), /Invalid/);
    assert.throws(() => readVocals(data.subarray(0, 30), 16000), /Invalid/);
    data.writeUInt32LE(48000, 24);
    assert.throws(() => readVocals(data, 16000), /Invalid/);
});

test("overlapping windows stay bounded and crossfade without repeating any playback time", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-stems-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const length = 47 * 16000;
    const mix = new Float32Array(length).buffer;
    const count = processStem({ dir, pcm: mix });
    assert.equal(count, 2);
    const parts = windows(length);
    for (const [i, { start, end }] of parts.entries()) {
        const file = path.join(dir, "input" + i + ".wav");
        assert.equal(fs.statSync(file).size, 44 + 4 * (end - start));
        fs.writeFileSync(path.join(dir, "vocals" + i + ".wav"), stemWav((end - start) * 441 / 160, i ? .5 : .25));
    }
    const output = new Float32Array(processStem({ dir, mix, offset: 0 }).samples);
    assert.equal(output.length, length);
    const join = 45 * 16000;
    for (const [pos, expected] of [[join - 800, .25], [join, .375], [join + 800, .5]])
        assert.ok(Math.abs(output[pos] - expected * .45) < .0001);
    for (const size of [8000, 45 * 16000 + 1, 46 * 16000, 601 * 16000]) {
        const blocks = windows(size);
        assert.equal(blocks[0].from, 0);
        assert.equal(blocks.at(-1).to, size);
        assert.ok(blocks.every(({ start, end, from, to }, i) =>
            start <= from && from < to && to <= end && end - start <= 47 * 16000 &&
            (!i || blocks[i - 1].to - from === 1600)));
    }
});

test("a transient cannot move the vocal onset and silent tracks retain the previous offset", () => {
    const samples = new Float32Array(180 * 16000);
    samples.fill(1, 32000, 34000);
    assert.equal(vocalOffset(samples, 17), 17);
    samples.fill(.3, 40 * 16000, 55 * 16000);
    assert.equal(vocalOffset(samples, 17), 39.4);
});

test("the stem can recover a missed intro but cannot overwrite an unrelated phrase or reorder cues", () => {
    const row = (from, text, p) => ({ offsets: { from, to: from + 2000 }, text, tokens: [{ text, p }] });
    const mix = [row(0, "Тихий шаг", .51), row(2000, "Вид из окна", .6)];
    const isolated = [row(0, "Проверка записи", .85), row(3000, "Шум", .2),
        row(5000, "Чужая речь", .99), row(7000, "Свет из окна", .98)];
    const options = { duration: 50, title: "", offset: 10, vocalStart: 5 };
    const result = mergePasses(mix, [], options, [], [], isolated);
    assert.deepEqual(result.lines, [
        { fromSec: 5, text: "Проверка записи" }, { fromSec: 10, text: "Тихий шаг" },
        { fromSec: 12, text: "Свет из окна" },
    ]);
    assert.deepEqual(mergePasses(mix, [], options), mergePasses(mix, [], options, [], [], []));
});
