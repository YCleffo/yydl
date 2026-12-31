"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createTiming, createSampler } = require("../mod/lyrics-timing");
const { estimatedLines } = require("../mod/lyrics-text");
const { recordAudio, createTranscript } = require("../mod/lyrics-local");
const { normalizeUpdate } = require("../mod/wallpaper");
const { lyricIndex, nextLyricTime } = require("../mod/wallpaper-view");
const { createRecognizer } = require("../mod/lyrics-recognizer");
const repeats = require("../mod/lyrics-repeats");
const { findPhrases } = require("../mod/lyrics-audio");
const { observePlayer } = require("../mod/wallpaper-player");

const track = { id: "8", artist: "Студия", title: "Тест", duration: 100 };
const lyrics = {
    provider: "Песни.net", estimated: true, untimed: true,
    lines: ["Первое тестовое предложение", "Вторая тестовая фраза", "Новый учебный пример", "Четвёртая учебная строка"]
        .map((text, i) => ({ text, fromSec: i * 25 })),
};
const heard = text => text.split(" ").map((word, i) => ({ text: word, start: 1 + .4 * i }));

test("a synchronized catalog can be checked offline, correcting only consistent independent drift", () => {
    const timed = { provider: "LRCLIB", lines: lyrics.lines.map((l, i) => ({ text: l.text, fromSec: i * 12 + 5 })) };
    const audit = createTiming(track, timed, null, true);
    assert.ok(audit.checkCues);
    for (let i = 0; i < 3; i++) {
        audit.match(heard(timed.lines[i].text), 3 + 12 * i, 5);
        if (i < 2) assert.equal(audit.value, timed);
    }
    assert.deepEqual(audit.value.lines.map(l => l.fromSec), [4, 16, 28, 40]);
    assert.equal(audit.complete, false);
    assert.equal(audit.value.adjusted, "voice");
    const outlier = createTiming(track, timed, null, true);
    for (let i = 0; i < 3; i++) outlier.match(heard(timed.lines[i].text), [3, 16, 30][i], 5);
    assert.equal(outlier.value, timed);
    const manual = createTiming(track, { ...timed, imported: true }, null, true);
    assert.equal(manual.checkCues, false);
});

test("the live clock never steps through guesses between cues or in the outro", () => {
    const t = createTiming(track, lyrics);
    t.match(heard(lyrics.lines[1].text), 20, 4);
    t.match(heard(lyrics.lines[3].text), 72, 4);
    assert.ok(t.at(20.99).untimed);
    for (const position of [21, 50, 72.99, 73, 99, 24]) {
        const playing = t.at(position);
        assert.ok(!playing.untimed && !playing.approximate);
        const rows = normalizeUpdate({ ...track, position, lyrics: playing }).lines;
        for (const lines of [playing.lines, rows]) {
            assert.equal(lyricIndex(lines, position), position >= 73 ? 3 : 1);
            assert.equal(nextLyricTime(lines, 1), 73);
        }
    }
    t.preview(2);
    assert.equal(lyricIndex(t.at(48).lines, 48), 2, "explicit preview still works");
    assert.equal(lyricIndex(t.at(73).lines, 73), 3);
    assert.equal(lyricIndex(t.at(48).lines, 48), 1, "the preview is never saved as a cue");
    t.reset();
    t.mark(0, 4);
    assert.equal(lyricIndex(t.at(99).lines, 99), 0);
    assert.equal(nextLyricTime(t.value.lines, 0), Infinity);
    assert.deepEqual(t.marks, [[0, 4, "manual"]]);
});

test("a 72-line stream assigns each repeated onset once including the final run and short lines", () => {
    const song = { ...track, duration: 242 };
    const lines = Array.from({ length: 72 }, (_, i) => {
        const k = i % 12;
        return k < 3 ? "Учебная фраза номер " + i : k === 3 ? "Проверяем" :
            k === 4 ? "Мы дома" : k === 7 || k === 8 ? "Это другая строка" : "Я за книгой иду";
    });
    const source = { ...lyrics, provider: "lyrics.ovh", lines: estimatedLines(lines.join("\n"), song.duration) };
    const storage = { getItem() { return this.data; }, setItem(_, data) { this.data = data; } };
    const t = createTiming(song, source, storage);
    const draft = createTranscript(song, "ru");
    draft.align(t);
    recordAudio(draft, 0, 10, song.duration);
    for (const [i, text] of lines.entries()) {
        const start = 10 + i * 3;
        recordAudio(draft, start - 1, 4, song.duration);
        const words = heard(text).map(w => ({ ...w, end: w.start + .3 }));
        draft.match(words, start - 1, 4, "ru");
        draft.match(words, start - .9, 4, "ru");
        assert.equal(t.marks.length, i + 1, "an overlap cannot steal the next occurrence at line " + i);
        assert.equal(t.marks[i][1], start);
    }
    assert.equal(t.complete, true);
    assert.deepEqual(t.value.lines.map(l => l.text), lines);
    assert.ok(!storage.data.includes("книгой"));
    assert.deepEqual(createTiming(song, source, storage).marks, t.marks);
});

test("a missing repeat stays unmarked, and a delayed neighbor resolves an ambiguous earlier window", () => {
    const phrase = "Эту фразу повторяем";
    const source = { ...lyrics, lines: [lyrics.lines[0].text, phrase, phrase, phrase, lyrics.lines[3].text]
        .map((text, i) => ({ text, fromSec: i * 3 })) };
    const t = createTiming({ ...track, duration: 18 }, source);
    t.match(heard(phrase), 9, 3);
    assert.deepEqual(t.marks, [], "a lone repeat following a seek is ambiguous");
    t.match(heard(source.lines[4].text), 12, 3);
    assert.deepEqual(t.marks.map(m => m.slice(0, 2)), [[3, 10], [4, 13]]);
    t.mark(0, 1);
    t.match(heard(phrase), 3, 3);
    assert.deepEqual(t.marks.map(m => m.slice(0, 2)), [[0, 1], [1, 4], [3, 10], [4, 13]]);
    assert.equal(lyricIndex(t.value.lines, 8.5), 1);
    assert.equal(t.value.lines[2].seekOnly, true);
});

test("unknown words on both sides and a whole missed verse cannot block later onsets", () => {
    const text = [
        "Проверяем непонятное слово вместе сегодня утром",
        "Первые слова здесь проверить отдельно сегодня вечером",
        "Неизвестная строка целиком пропущена",
        "Встречаем последний поезд домой",
    ];
    const source = { ...lyrics, lines: text.map((line, i) => ({ text: line, fromSec: i * 25 })) };
    const t = createTiming(track, source);
    t.match(heard("Проверяем шум чужой слог вместе сегодня утром"), 2, 5);
    t.match(heard("абракадабра проверить что куда отдельно сегодня вечером"), 10, 5);
    t.match(heard("невнятно ещё Встречаем последний поезд домой"), 21, 5);
    assert.deepEqual(t.marks.map(m => m.slice(0, 3)), [[0, 3, "voice"], [1, 11.4, "fragment"], [3, 22.8, "voice"]]);
    assert.ok(!t.complete && !t.value.lines[1].anchored && t.value.lines[2].seekOnly);
    assert.equal(lyricIndex(t.at(23).lines, 23), 3);
    t.match(heard(text[1]), 8, 5);
    assert.deepEqual(t.marks[1].slice(0, 3), [1, 9, "voice"]);
    assert.deepEqual(t.value.lines.map(row => row.text), text);
    const isolated = createTiming(track, source);
    const disconnected = heard("проверить отдельно сегодня");
    disconnected[2].start = 4;
    isolated.match(disconnected, 20, 5);
    assert.equal(isolated.verified, false, "a long silence splits evidence");
    isolated.match(heard("Проверяем да нет кто что где зачем вместе сегодня утром"), 2, 6);
    assert.ok(!isolated.value.lines[0].anchored, "a distant match cannot timestamp an unrelated onset");
});

test("an acoustic repeat needs a recognized template and a distinct local peak", () => {
    const phrase = "Ещё одна проверка";
    const source = { ...lyrics, lines: [phrase, phrase, "Другой учебный пример"].map((text, i) => ({ text, fromSec: 3 * i })) };
    const t = createTiming({ ...track, duration: 10 }, source);
    const samples = new Float32Array(16000 * 3);
    let seed = 431;
    for (let i = 0; i < 16000; i++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        samples[16000 + i] = (seed / 2 ** 32 - .5) * (.1 + Math.sin(i / 650 + 3 * Math.sin(i / 1033)) ** 4);
    }
    const first = repeats.describe(samples);
    const copy = repeats.describe(samples.map(x => .6 * x));
    const silent = repeats.describe(new Float32Array(48000));
    assert.equal(repeats.template(silent, 1), undefined);
    const loop = new Float32Array(48000);
    loop.set(samples.subarray(16000, 32000));
    loop.set(samples.subarray(16000, 32000), 16000);
    assert.equal(repeats.locate(repeats.describe(loop), repeats.template(first, 1), 0), undefined);
    assert.equal(t.matchRepeat(first, 0, 3), false);
    t.match(heard(phrase).map(w => ({ ...w, end: w.start + .2 })), 0, 3, 3);
    assert.equal(t.matchRepeat(first, 0, 3), false);
    assert.equal(t.matchRepeat(silent, 3, 6), false);
    assert.equal(t.matchRepeat(copy, 3, 6), true);
    assert.deepEqual(t.marks[1], [1, 4, "repeat"]);
    assert.equal(t.matchRepeat(copy, 3, 6), false);
    t.reset();
    t.mark(0, 1);
    assert.equal(t.matchRepeat(copy, 3, 6), false, "reset drops all in-memory templates");
});

test("the file review groups isolated copies at different volume, rejecting a changed ending and steady noise", () => {
    const samples = new Float32Array(16000 * 10);
    let seed = 7;
    for (let i = 0; i < 16000; i++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        const value = (seed / 2 ** 32 - .5) * (.17 + Math.sin(i / 650 + 3 * Math.sin(i / 1033)) ** 4);
        samples[16000 + i] = value;
        samples[64000 + i] = .75 * value;
        samples[112000 + i] = i < 12500 ? value : Math.sin(i * .81) * .2;
    }
    const detect = input => findPhrases({ numberOfChannels: 1, getChannelData: () => input });
    const regions = detect(samples);
    assert.deepEqual(regions.map(row => row.slice(0, 2)), [[1, 2], [4, 5], [7, 8]]);
    assert.equal(regions[0].length, 3);
    assert.equal(regions[1][2], regions[0][2]);
    assert.equal(regions[2][2], undefined);
    assert.deepEqual(detect(samples.fill(.001)), []);
});

test("unrecognized repeated audio must have two independent vocal gaps with the same words on the page", () => {
    const refrain = "Повторяем это снова";
    const rows = [lyrics.lines[0].text, refrain, lyrics.lines[1].text, refrain, lyrics.lines[2].text];
    const t = createTiming({ ...track, duration: 16 }, {
        ...lyrics, lines: rows.map((text, i) => ({ text, fromSec: i * 3 })),
    });
    for (const i of [0, 2, 4]) t.match(heard(rows[i]), 3 * i, 3);
    const expected = [[0, 1], [2, 7], [4, 13]];
    assert.deepEqual(t.marks.map(m => m.slice(0, 2)), expected);
    const regions = [[1, 2], [4, 5, 0], [7, 8], [10, 11, 0], [13, 14]];
    t.matchFileRepeats(regions, new Set([4]));
    t.matchFileRepeats(regions.map((row, i) => i === 3 ? [10, 11, 1] : row), new Set([4, 10]));
    assert.deepEqual(t.marks.map(m => m.slice(0, 2)), expected);
    t.matchFileRepeats(regions, new Set([4, 10]));
    assert.ok(t.complete);
    assert.deepEqual(t.marks.filter(m => m[2] === "repeat"), [[1, 4, "repeat", 5], [3, 10, "repeat", 11]]);
    t.mark(1, 4.1);
    t.matchFileRepeats(regions, new Set([4, 10]));
    assert.deepEqual(t.marks[1], [1, 4.1, "manual"]);
});

test("an inflated last word cannot cover a separate isolated line after a measured gap", () => {
    const timing = createTiming(track, lyrics);
    const words = heard(lyrics.lines[0].text);
    words.at(-1).end = 6.9;
    timing.match(words, 0, 8, 8);
    assert.equal(timing.marks[0][3], 6.9);
    timing.boundEnds([[1, 2], [2.1, 4]]);
    assert.equal(timing.marks[0][3], 6.9, "a short pause is not a phrase boundary");
    timing.boundEnds([[1, 2], [5, 7]]);
    assert.deepEqual(timing.marks[0], [0, 1, "voice", 2]);
    assert.equal(timing.marks.length, 1, "a silence must never add a mark");
    timing.match(heard(lyrics.lines[1].text), 4, 4, 8);
    assert.equal(timing.marks[1][1], 5);
});

test("anchors shift the intro, interpolate unmarked lines, persist only times and reset", () => {
    let saved = "";
    const storage = { getItem: () => saved, setItem: (_, value) => saved = value };
    const t = createTiming(track, lyrics, storage);
    assert.ok(t.mark(0, 9));
    assert.ok(t.mark(2, 45));
    assert.deepEqual(t.value.lines.map(line => line.fromSec), [9, 27, 45, 72.5]);
    assert.equal(t.mark(1, 50), false);
    assert.equal(t.mark(3, 100), false);
    assert.equal(t.mark(1, NaN), false);
    assert.equal(t.value.adjusted, "manual");
    assert.ok(!saved.includes("тестовое"));
    assert.deepEqual(createTiming(track, lyrics, storage).value, t.value);
    assert.equal(createTiming({ ...track, id: "9" }, lyrics, storage).value, lyrics);
    t.reset();
    assert.equal(createTiming(track, lyrics, storage).value, lyrics);
});

test("early and late controls persist a bounded offset without modifying catalog times or manual marks", () => {
    let saved = "";
    const storage = { getItem: () => saved, setItem: (_, value) => saved = value };
    const catalog = { ...lyrics, estimated: false, untimed: false };
    const t = createTiming(track, catalog, storage);
    t.setOffset(-1.5);
    assert.deepEqual(t.value.lines.map(line => line.fromSec), [0, 23.5, 48.5, 73.5]);
    assert.equal(lyrics.lines[1].fromSec, 25);
    assert.equal(t.mark(1, 21), true);
    assert.equal(t.value.lines[1].fromSec, 21);
    const next = createTiming(track, catalog, storage);
    assert.equal(next.offset, -1.5);
    assert.equal(next.value.lines[1].fromSec, 21);
    next.setOffset(.5);
    assert.equal(next.value.lines[1].fromSec, 23);
    next.setOffset(-99);
    assert.equal(next.offset, -30);
    next.reset();
    assert.equal(createTiming(track, catalog, storage).value, catalog);
});

test("voice anchors require phrase starts and never override explicit timing", () => {
    const t = createTiming(track, lyrics);
    assert.equal(t.language, "ru");
    for (const phrase of ["Вторая", "Вторая тестовая другая", "тестовая фраза"]) t.match(heard(phrase), 22, 5);
    assert.equal(t.value, lyrics);
    t.match(heard("вТОрая, тестовая фраза!"), 22, 5);
    assert.equal(t.value.adjusted, "voice");
    assert.equal(t.value.lines[1].fromSec, 23);
    t.mark(1, 19);
    t.match(heard("Вторая тестовая фраза"), 21, 5);
    assert.equal(t.value.lines[1].fromSec, 19);
    t.match(heard("Новый учебный пример"), 10, 5);
    assert.equal(t.marks.length, 1);
    const duplicate = createTiming(track, { ...lyrics, lines: lyrics.lines.map(l => ({ ...l, text: "Повтор этой фразы" })) });
    duplicate.match(heard("Повтор этой фразы"), 11.5, 5);
    assert.equal(duplicate.marks.length, 0);
});

test("passive sampler ignores paused audio, stale windows after a seek and releases its tap", async () => {
    const t = createTiming(track, lyrics);
    const frames = [];
    let release, disconnected = 0;
    const sample = createSampler({
        recognizeLyrics(frame) { frames.push(frame); return new Promise(resolve => { release = resolve; }); },
    });
    const ctx = { sampleRate: 48000, state: "running", currentTime: 0,
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const audio = { __appYaSourceNode: { context: ctx, connect() {}, disconnect() { disconnected++; } } };
    for (let i = 0; i <= 20; i++) {
        ctx.currentTime = i / 4;
        sample({ playing: true, speed: 1, position: ctx.currentTime }, audio, t);
    }
    assert.equal(frames.length, 1);
    assert.equal(frames[0].pcm.byteLength, 2.25 * 16000 * 4);
    ctx.currentTime += .25;
    sample({ playing: true, speed: 1, position: 21 }, audio, t);
    release(heard("Первое тестовое предложение"));
    await Promise.resolve();
    assert.equal(t.marks.length, 0);
    sample({ playing: false, speed: 1, position: 21 }, audio, t);
    assert.equal(disconnected, 1);
});

test("the last short passive window is processed once before a track ends", async () => {
    const frames = [];
    const sample = createSampler({ recognizeLyrics: async frame => { frames.push(frame); return []; } });
    const t = createTiming(track, lyrics);
    const context = { sampleRate: 48000, state: "running", currentTime: 0,
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const audio = { __appYaSourceNode: { context, connect() {}, disconnect() {} } };
    for (let i = 0; i <= 12; i++) {
        context.currentTime = i / 4;
        sample({ ...track, position: 97 + context.currentTime, playing: true, speed: 1 }, audio, t);
        await Promise.resolve();
    }
    assert.equal(frames.length, 1);
    assert.equal(frames[0].pcm.byteLength, 2.5 * 16000 * 4);
    sample();
});

test("recognizer skips malformed buffers and fails closed if model files are missing", async () => {
    const decoder = createRecognizer();
    try {
        assert.equal(await decoder.run(__dirname, { language: "ru", pcm: new ArrayBuffer(16) }), null);
        assert.equal(await decoder.run(__dirname, { language: "fr", pcm: new ArrayBuffer(16000) }), null);
        assert.equal(await decoder.run(__dirname, null), null);
    } finally { decoder.close(); }
});

test("automatic lookup skips advertised native texts and reuses the missing song's queue result", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const data = [1, 2, 3].map(id => ({
        id, title: "Тест " + id, artists: [{ name: "Студия" }], durationMs: 100000, isLyricsAvailable: id !== 2,
    }));
    const queueState = {
        index: { value: 0 }, order: { value: [0, 1, 2] },
        entityList: { value: data.map(meta => ({ entity: { data: { meta } } })) },
    };
    const root = { isRootModel: true, sonataState: { isVibeContext: true, isPlaying: true, position: 0,
        duration: 100, entityMeta: data[0] } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root },
        return: { dependencies: { firstContext: { memoizedValue: { state: { queueState } } } } } } };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    const lookups = [], wallpaper = [], warm = [];
    let change, candidate;
    const old = globalThis.appYaCreateLyricsPanel;
    globalThis.appYaCreateLyricsPanel = () => (...args) => { candidate = args[5]; };
    t.after(() => {
        if (old) globalThis.appYaCreateLyricsPanel = old;
        else delete globalThis.appYaCreateLyricsPanel;
    });
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { change = fn; },
        lookupLyrics: async q => { lookups.push(q.title); return lyrics; },
        recognizeLyrics: async frame => { warm.push(frame); return true; },
        sendWallpaper(update) { wallpaper.push(update); },
    }, doc);
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(1000);
    assert.deepEqual(lookups, ["Тест 2"]);
    assert.deepEqual(warm, [null]);
    assert.ok(!wallpaper.some(item => item.lyrics?.provider));
    queueState.index.value = 1;
    root.sonataState.entityMeta = data[1];
    t.mock.timers.tick(250);
    assert.equal(wallpaper.at(-1).lyrics, null, "an unverified plain result waits for voice or explicit preview");
    assert.equal(candidate.result, lyrics);
    assert.equal(candidate.unverified, true);
    candidate.showCandidate();
    assert.equal(wallpaper.at(-1).lyrics, lyrics);
    t.mock.timers.tick(1000);
    assert.deepEqual(lookups, ["Тест 2"]);
    change({ wallpaper: true, externalLyrics: false });
    data[2].isLyricsAvailable = false;
    t.mock.timers.tick(2000);
    assert.deepEqual(lookups, ["Тест 2"]);
});

for (const source of ["missing", "available"]) {
    test("automatic alignment runs minimized with native text " + source + " and never seeks", async t => {
        t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
        const ctx = { sampleRate: 48000, state: "running", currentTime: 0,
            createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
        const audio = { playbackRate: 1, preservesPitch: true, readyState: 4, currentTime: 0,
            __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
        const root = { isRootModel: true, sonataState: { isPlaying: true, duration: 100, entityMeta: {
            id: 8, title: track.title, artists: [{ name: track.artist }], isLyricsAvailable: source === "available",
        } }, trackLyrics: { currentTrackId: source === "available" ? "8" : "7",
            isResolved: true, lyrics: lyrics.lines.map(l => l.text).join("\n") } };
        let seeks = 0, requests = 0, frames = 0, change;
        const controller = { setProgress() { seeks++; }, state: { queueState: {},
            currentMediaPlayer: { value: { currentAudioElement: { value: audio } } } } };
        const bar = { __reactFiber$test: { memoizedProps: { value: root },
            return: { memoizedProps: { value: controller } } } };
        const doc = { hidden: true, querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
        const updates = [];
        observePlayer({
            getSettings: async () => ({ wallpaper: false }),
            onSettingsChanged(fn) { change = fn; },
            onWallpaperSpectrum(fn) { fn(false); },
            lookupLyrics: async () => { requests++; return lyrics; },
            recognizeLyrics: async frame => {
                if (!frame) return true;
                frames++;
                return heard(lyrics.lines[0].text);
            },
            sendWallpaper(data) { updates.push(data); },
        }, doc);
        await Promise.resolve();
        const advance = async seconds => {
            for (let i = 0; i < seconds * 4; i++) {
                ctx.currentTime += .25;
                audio.currentTime = ctx.currentTime;
                t.mock.timers.tick(250);
                await Promise.resolve();
            }
        };
        await advance(7);
        assert.ok(frames > 0);
        assert.equal(requests, source === "available" ? 0 : 1);
        assert.equal(updates.length, 0);
        assert.equal(seeks, 0);
        assert.equal(audio.playbackRate, 1);
        assert.equal(audio.preservesPitch, true);
        change({ wallpaper: true, wallpaperScreens: [{ view: "player" }] });
        assert.equal(updates.at(-1).lyrics.adjusted, "voice");
        assert.ok(updates.at(-1).lyrics.lines[0].fromSec >= 1);
        const count = frames;
        root.fullscreenPlayer = { syncLyrics: { currentTrackId: 8, isResolved: true, lines: [{ text: "Hello", fromSec: 4 }] } };
        await advance(6);
        assert.equal(frames, count, "native timecodes stop the local decoder");
        assert.deepEqual(updates.findLast(item => item.lyrics).lyrics.lines, [{ text: "Hello", fromSec: 4, reading: "Хэллоу" }]);
        change({ wallpaper: false, externalLyrics: false });
    });
}

test("live words are delivered in overlapping windows without touching the player's clock or volume", async () => {
    const target = createTiming(track, lyrics);
    const frames = [], deliveries = [];
    const sample = createSampler({
        async recognizeLyrics(frame) {
            frames.push(frame.pcm.byteLength / 64000);
            return heard("Первое тестовое предложение");
        },
    }, owner => deliveries.push(owner.value.lines[0].fromSec));
    const ctx = { sampleRate: 44100, state: "running", currentTime: 0,
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const source = { context: ctx, connect() {}, disconnect() {} };
    const audio = Object.freeze({ currentTime: 19, playbackRate: 1, preservesPitch: true, volume: .65,
        __appYaSourceNode: source, play: () => assert.fail("unexpected play"), pause: () => assert.fail("unexpected pause") });
    for (let i = 0; i <= 32; i++) {
        ctx.currentTime = i * .25;
        sample({ ...track, speed: 1, position: ctx.currentTime, playing: true }, audio, target);
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(frames[0], 2.25);
    assert.ok(frames.length >= 5);
    assert.equal(deliveries.length, frames.length);
    assert.ok(deliveries.every(value => value === 1), "the first mark stays stable across windows");
    assert.equal(audio.currentTime, 19);
    assert.equal(audio.volume, .65);
    sample();
});

test("a late live frame cannot change the lyrics after a track switch or stop", async () => {
    const first = createTiming(track, lyrics), next = createTiming({ ...track, id: "9" }, lyrics);
    const ctx = { sampleRate: 48000, state: "running", currentTime: 0,
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const audio = { __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
    let release, redraws = 0;
    const sample = createSampler({ recognizeLyrics: () => new Promise(resolve => { release = resolve; }) }, () => redraws++);
    for (const owner of [first, next]) {
        for (let i = 0; i < 11; i++) {
            ctx.currentTime += .25;
            sample({ ...track, speed: 1, position: i * .25, playing: true }, audio, owner);
        }
        if (owner === first) sample({ ...track, speed: 1, position: 0, playing: true }, audio, next);
        else sample();
        release(heard("Первое тестовое предложение"));
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(redraws, 0);
    assert.equal(first.marks.length + next.marks.length, 0);
});

test("a missing or extra word still anchors a long line, preserving the previous word's end", () => {
    const data = { ...lyrics, lines: [
        { text: "Сегодня утром открылось большое окно", fromSec: 0 },
        { text: "Вышли из дома", fromSec: 1 },
        { text: "На улице шёл мелкий дождь", fromSec: 4 },
    ] };
    const t = createTiming({ ...track, duration: 10 }, data);
    const words = heard("Сегодня открылось большое окно").map(word => ({ ...word, end: word.start + .35 }));
    t.match(words, 0, 5);
    assert.equal(t.marks.length, 1);
    assert.equal(t.value.lines[0].fromSec, 1);
    assert.equal(t.value.lines[1].fromSec, words.at(-1).end);
    t.match(heard("На улице уже шёл мелкий дождь"), 4, 5);
    assert.equal(t.marks.length, 2);
    assert.equal(t.value.lines[2].fromSec, 5);
    assert.ok(t.value.lines[1].fromSec >= words.at(-1).end);
});

test("continuous listening retains unmatched anchors and respects manual corrections", () => {
    const target = createTiming(track, lyrics);
    target.match(heard("Первое тестовое предложение"), 2, 5);
    target.mark(1, 25);
    target.match(heard("Вторая тестовая фраза"), 21, 5);
    target.match(heard("Новый учебный пример"), 46, 5);
    assert.deepEqual(target.marks.map(([i, time, source]) => [i, time, source]), [
        [0, 3, "voice"], [1, 25, "manual"], [2, 47, "voice"],
    ]);
});

test("a 3x capture produces five seconds of original-speed PCM with original word offsets", async () => {
    const t = createTiming(track, lyrics);
    const frames = [];
    const sample = createSampler({ recognizeLyrics: async frame => {
        frames.push(frame);
        return heard("Вторая тестовая фраза");
    } });
    const ctx = { sampleRate: 48000, state: "running", currentTime: 0,
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.5) }) };
    const audio = { __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
    for (let i=0; i<=10; ++i) {
        ctx.currentTime = i / 6;
        sample({ playing:true, speed:3, position:22+i/2 }, audio, t, 3);
    }
    await Promise.resolve();
    assert.equal(frames[0].pcm.byteLength, 5*16000*4);
    assert.equal(t.value.lines[1].fromSec, 23);
    sample();
});

test("weak, repeated, and unrelated vocal fragments do not verify a mashup", () => {
    const { needsConfirmation } = require("../mod/lyrics-timing");
    for (const title of ["Test x Another", "Edition - slowed to perfection", "Song (Sped Up)", "Номер — ремикс"]) {
        assert.equal(needsConfirmation(title), true);
    }
    assert.equal(needsConfirmation("Example"), false);
    const t = createTiming(track, lyrics);
    for (let i = 0; i < 10; i++) t.match(heard("совсем чужая речь"), i, 5);
    assert.equal(t.verified, false);
    assert.equal(t.mismatch, false, "ten overlapping windows must not count as ten distinct phrases");
    t.match(heard("Быстро меняются цифры завтра появится больше примеров другой длины"), 1, 7);
    assert.equal(t.mismatch, true);
    const verified = createTiming(track, lyrics);
    verified.match(heard("Первое тестовое предложение"), 87, 5);
    assert.equal(verified.verified, true, "content can agree before a reliable line timestamp is available");
    assert.equal(verified.marks.length, 0);
});
