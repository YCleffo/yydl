"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createTiming, createSampler } = require("../mod/lyrics-timing");
const { createRecognizer } = require("../mod/lyrics-recognizer");
const { observePlayer } = require("../mod/wallpaper-player");

const track = { id: "8", artist: "Студия", title: "Тест", duration: 100 };
const lyrics = {
    provider: "Песни.net", estimated: true,
    lines: ["Первое тестовое предложение", "Вторая тестовая фраза", "Новый учебный пример", "Четвёртая учебная строка"]
        .map((text, i) => ({ text, fromSec: i * 25 })),
};
const heard = text => text.split(" ").map((word, i) => ({ text: word, start: 1 + .4 * i }));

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

test("warm only the confirmed next track, reuse on transition, honor native flags and settings", async t => {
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
    let change;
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
    assert.equal(wallpaper.at(-1).lyrics, lyrics);
    t.mock.timers.tick(1000);
    assert.deepEqual(lookups, ["Тест 2"]);
    change({ wallpaper: true, externalLyrics: false });
    data[2].isLyricsAvailable = false;
    t.mock.timers.tick(2000);
    assert.deepEqual(lookups, ["Тест 2"]);
});

for (const source of ["external", "native"]) {
    test("automatic alignment of " + source + " text keeps playing while minimized and never seeks", async t => {
        t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
        const ctx = { sampleRate: 48000, state: "running", currentTime: 0,
            createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
        const audio = { playbackRate: 1, preservesPitch: true, readyState: 4, currentTime: 0,
            __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
        const root = { isRootModel: true, sonataState: { isPlaying: true, duration: 100, entityMeta: {
            id: 8, title: track.title, artists: [{ name: track.artist }], isLyricsAvailable: source === "native",
        } }, trackLyrics: { currentTrackId: "8", isResolved: true, lyrics: lyrics.lines.map(l => l.text).join("\n") } };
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
        assert.equal(requests, source === "native" ? 0 : 1);
        assert.equal(updates.length, 0);
        assert.equal(seeks, 0);
        assert.equal(audio.playbackRate, 1);
        assert.equal(audio.preservesPitch, true);
        change({ wallpaper: true, wallpaperScreens: [{ view: "player" }] });
        assert.equal(updates.at(-1).lyrics.adjusted, "voice");
        assert.ok(updates.at(-1).lyrics.lines[0].fromSec >= 1);
        const count = frames;
        root.fullscreenPlayer = { syncLyrics: { currentTrackId: 8, isResolved: true, lines: [{ text: "A", fromSec: 4 }] } };
        await advance(6);
        assert.equal(frames, count);
        assert.equal(updates.findLast(item => item.lyrics).lyrics.lines[0].fromSec, 4);
        change({ wallpaper: false, externalLyrics: false });
    });
}

test("analysis restarts the same track once, only after outstanding recognition finishes", async () => {
    const { createAnalysis } = require("../mod/lyrics-timing");
    const target = createTiming(track, lyrics);
    const events = [];
    let release, playing = false;
    const sample = (now, _audio, pass) => {
        if (now?.position === 1) pass.match(heard("Первое тестовое предложение"), 1, 5);
    };
    sample.active = () => true;
    sample.finish = () => new Promise(resolve => { release = resolve; });
    const pass = createAnalysis({ recognizeLyrics: async () => true }, sample, {
        current: id => id === track.id, playing: () => playing,
        seekStart: async () => { events.push("seek"); },
        toggle: async () => { playing = !playing; events.push(playing ? "play" : "pause"); },
    });
    await pass.start(track, target, true);
    for (let position = 0; position < 100; position++)
        pass.poll({ ...track, playing, speed: 1, position }, null, target, true);
    await Promise.resolve();
    assert.deepEqual(events, ["seek", "play", "pause"]);
    assert.equal(target.marks.length, 0);
    assert.ok(pass.running);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ["seek", "play", "pause", "seek", "play"]);
    assert.equal(target.value.lines[0].fromSec, 2);
    assert.ok(!pass.running);
});

test("cancel, track change and a missing model cannot restart another song", async () => {
    const { createAnalysis } = require("../mod/lyrics-timing");
    const target = createTiming(track, lyrics);
    let resolve, actions = 0, same = true;
    const pass = createAnalysis({
        recognizeLyrics: () => new Promise(done => { resolve = done; }),
    }, () => {}, {
        current: () => same, playing: () => true,
        seekStart: async () => { actions++; },
        toggle: async () => { actions++; },
    });
    const cancelled = pass.start(track, target, true);
    pass.cancel();
    resolve(true);
    await cancelled;
    await pass.start(track, target, false);
    assert.match(target.status, /Включите TinyASR/);
    const missing = pass.start(track, target, true);
    resolve(null);
    await missing;
    assert.match(target.status, /встроенную модель/);
    const stale = pass.start(track, target, true);
    same = false;
    resolve(true);
    await stale;
    assert.equal(actions, 0);
    assert.equal(pass.running, false);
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

test("repeat analysis retains unmatched anchors and respects manual corrections", () => {
    const target = createTiming(track, lyrics);
    target.match(heard("Первое тестовое предложение"), 2, 5);
    target.mark(1, 25);
    const pass = target.fork();
    pass.match(heard("Вторая тестовая фраза"), 21, 5);
    pass.match(heard("Новый учебный пример"), 46, 5);
    target.accept(pass);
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

test("explicit fast pass restores speed, pitch and AppYa output on interruption", async t => {
    const {createAnalysis} = require("../mod/lyrics-timing");
    const context = { sampleRate: 44100 };
    const output = { context, gain: { value: .65 } };
    const original = globalThis.appYaEqualizer;
    t.after(() => { globalThis.appYaEqualizer = original; });
    globalThis.appYaEqualizer = { getPlaybackOutput: () => output };
    const audio = { __appYaSourceNode: { context }, playbackRate: 1.25, preservesPitch: true };
    const target = createTiming(track,lyrics);
    const sample = () => {};
    sample.active = () => true;
    const pass = createAnalysis({recognizeLyrics: async () => true}, sample, {
        current: id => id === track.id, playing: () => true, seekStart: async () => {},
    });
    const current = { ...track, position: 0, playing: true, speed: 1.25 };
    for (const action of ["cancel", "seek", "change", "pause"]) {
        await pass.start(track, target, true);
        pass.poll({...current},audio,target,true);
        assert.equal(audio.playbackRate,2.5);
        assert.equal(audio.preservesPitch,false);
        assert.equal(output.gain.value,0);
        if (action === "cancel") pass.cancel();
        if (action === "seek") pass.poll({...current, seek:true, position:72},audio,target,true);
        if (action === "change") pass.poll({...current,id:"9"},audio,null,true);
        if (action === "pause") pass.poll({...current,playing:false},audio,target,true);
        assert.equal(audio.playbackRate,1.25);
        assert.equal(audio.preservesPitch,true);
        assert.equal(output.gain.value,.65);
        assert.equal(pass.running,action === "pause");
        pass.cancel();
    }
});
