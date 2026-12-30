"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setImmediate: flush } = require("node:timers/promises");
const { createLyricsLookup } = require("../mod/lyrics");
const { createTranscript, createLocalAnalyzer } = require("../mod/lyrics-local");
const { createAudioAnalyzer } = require("../mod/lyrics-audio");
const { observePlayer } = require("../mod/wallpaper-player");
const { normalizeUpdate } = require("../mod/wallpaper");
const { DownloadManager } = require("../mod/downloader");
const { StorageManager } = require("../mod/storage");

const row = "Первое учебное предложение";
const words = row.split(" ").map((text, i) => ({ text, start: 1 + .4 * i, end: 1.3 + .4 * i }));
const plain = { provider: "Песни.net", estimated: true, lines: [{ text: row, fromSec: 0 }] };
const track = { id: "2", title: "Тест", artist: "Студия", duration: 16 };
const audio = { sampleRate: 16000, numberOfChannels: 2, duration: track.duration,
    getChannelData: ch => new Float32Array(16000 * track.duration).fill(ch ? .25 : .5) };

test("offline pass mixes stereo, keeps a short tail and invalidates a late reply", async t => {
    mockAudio(t);
    const target = createTranscript(track);
    const lengths = [];
    let active = true;
    const analyzeLyricsAudio = createAudioAnalyzer(async () => new ArrayBuffer(16), async frame => {
        assert.equal(frame.language, "ru");
        assert.equal(new Float32Array(frame.pcm)[0], .375);
        lengths.push(frame.pcm.byteLength / 64000);
        if (lengths.length === 3) active = false;
        assert.equal(frame.verify, true);
        return { words, check: words };
    });
    await createLocalAnalyzer({ analyzeLyricsAudio })(track, target, () => active);
    assert.deepEqual(lengths, [8, 8, 4]);
    assert.equal(target.checked, 14);
    assert.equal(target.value, null);
    assert.equal(target.scanned, undefined);
    target.match(words, 0, 3);
    assert.equal(target.value, null);
    assert.equal(normalizeUpdate({ ...track, lyrics: { ...plain, draft: true } }).lines, undefined);
});

function mockAudio(t) {
    const old = globalThis.OfflineAudioContext;
    t.after(() => { if (old) globalThis.OfflineAudioContext = old; else delete globalThis.OfflineAudioContext; });
    globalThis.OfflineAudioContext = class {
        async decodeAudioData() { return audio; }
    };
}

function queueFixture() {
    const data = [1, 2, 3].map(id => ({
        id, title: "Тест " + id, artists: [{ name: track.artist }], durationMs: 16000, isLyricsAvailable: id !== 2,
        isSyncLyricsAvailable: id !== 2,
    }));
    const queueState = { index: { value: 0 }, order: { value: [0, 1, 2] },
        entityList: { value: data.map(meta => ({ entity: { data: { meta } } })) } };
    const root = { isRootModel: true, sonataState: { isPlaying: true, duration: 16, entityMeta: data[0] } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root },
        return: { memoizedProps: { value: { state: { queueState } } } } } };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    return { data, queueState, root, doc };
}

// Isolate the second track's audio job while the surrounding tracks
// advertise built-in words.
const secondOnly = lookup => q => q.title === "Тест 2" ? lookup(q) : Promise.resolve({ instrumental: true });

for (const missing of [true, false]) {
    test("queued audio is analyzed before playback and handed off once " + (missing ? "without any text" : "with plain lyrics"), async t => {
        t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
        mockAudio(t);
        const { data, queueState, root, doc } = queueFixture();
        const queries = [], reads = [], updates = [];
        let change, finish, frames = 0;
        const recognizeLyrics = async frame => {
            if (!frame) return true;
            frames++;
            assert.equal(frame.verify, missing);
            const heard = frames === 1 ? await new Promise(resolve => { finish = resolve; })
                : ["Вторая учебная строка", "Последняя проверочная фраза"][frames - 2].split(" ")
                    .map((text, i) => ({ ...words[i], text }));
            return missing ? { words: heard, check: heard } : heard;
        };
        observePlayer({
            getSettings: async () => ({ wallpaper: true }),
            onSettingsChanged(fn) { change = fn; },
            lookupLyrics: secondOnly(async q => { queries.push(q); return missing ? null : plain; }),
            analyzeLyricsAudio: createAudioAnalyzer(async id => { reads.push(id); return new ArrayBuffer(16); }, recognizeLyrics),
            recognizeLyrics,
            sendWallpaper: x => updates.push(x),
        }, doc);
        await flush();
        assert.equal(frames, 1);
        assert.deepEqual(reads, ["2"]);
        assert.ok(!updates.some(update => update.lyrics));
        root.sonataState.entityMeta = data[1];
        queueState.index.value = 1;
        t.mock.timers.tick(250);
        finish(words);
        await flush();
        t.mock.timers.tick(500);
        const result = updates.findLast(update => update.lyrics).lyrics;
        assert.equal(result.lines[0].fromSec, 1);
        assert.equal(result.lines[0].text, row);
        assert.equal(result.provider, missing ? "Авторасшифровка" : plain.provider);
        if (missing) {
            assert.equal(result.generated, true);
            assert.equal(normalizeUpdate({ ...track, lyrics: result }).lyricsProvider, result.provider);
            assert.deepEqual(result.lines.map(line => line.fromSec), [1, 7, 13]);
            assert.ok(updates.every(item => !item.lyrics || item.lyrics === result || item.lyrics.partial));
        }
        assert.equal(frames, 3, "the queued pass verifies the tail even after all known lines matched");
        assert.deepEqual(reads, ["2"]);
        assert.deepEqual(queries, [{ title: "Тест 2", artist: track.artist, duration: 16 }]);
        if (missing) {
            root.sonataState.entityMeta = data[0];
            queueState.index.value = 0;
            t.mock.timers.tick(250);
            await flush();
            root.sonataState.entityMeta = data[1];
            queueState.index.value = 1;
            t.mock.timers.tick(250);
            assert.equal(updates.findLast(item => item.lyrics).lyrics, result);
            assert.equal(frames, 3, "a completed transcription is reused on repeat");
            assert.deepEqual(reads, ["2"]);
        }
        root.fullscreenPlayer = { syncLyrics: { currentTrackId: 2, isResolved: true, lines: [{ text: "Родной", fromSec: 3 }] } };
        t.mock.timers.tick(250);
        assert.equal(updates.findLast(item => item.lyrics).lyrics.lines[0].text, "Родной");
        change({ wallpaper: false, externalLyrics: false });
    });
}

test("native plain lyrics reuse queued word timings with no external lookup or change to the displayed wording", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { data, queueState, root, doc } = queueFixture();
    data[1].isLyricsAvailable = true;
    const calls = [], updates = [];
    let settings;
    root.fullscreenPlayer = { syncLyrics: { currentTrackId: 1, isResolved: true,
        lines: [{ text: "Готовые метки", fromSec: 1 }] } };
    root.trackLyrics = { async getLyrics(id) {
        calls.push(["native", id]);
        Object.assign(this, { currentTrackId: id, isResolved: true, lyrics: row + "!" });
    } };
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { settings = fn; },
        lookupLyrics: async () => { calls.push("external"); },
        recognizeLyrics: async () => [],
        async analyzeLyricsAudio(request, report) {
            calls.push(["file", request.id, request.verify]);
            report(words, 0, 8, 50, "ru");
            report([], 6, 8, 88, "ru");
            report([], 12, 4, 100, "ru");
            return true;
        },
        sendWallpaper: update => updates.push(normalizeUpdate(update)),
    }, doc);
    await flush();
    assert.deepEqual(calls, [["file", "2", false]]);
    root.sonataState.entityMeta = data[1];
    root.sonataState.position = 2;
    queueState.index.value = 1;
    t.mock.timers.tick(250);
    await flush();
    assert.deepEqual(calls, [["file", "2", false], ["native", 2]]);
    assert.equal(updates.at(-1).lyricsProvider, "Яндекс Музыка");
    assert.equal(updates.at(-1).lines[0].text, row + "!");
    assert.equal(updates.at(-1).lines[0].fromSec, 1);
    settings({ externalLyrics: false });
});

test("an isolated slow retry maps times to the original clock and keeps the decoded recording intact", async t => {
    mockAudio(t);
    const lengths = [], onsets = [];
    let reads = 0;
    const analyzer = createAudioAnalyzer(async () => { reads++; return new ArrayBuffer(32); }, async frame => {
        lengths.push(frame.pcm.byteLength / 64000);
        return [{ text: "Пример", start: .5, end: 1 }];
    });
    const request = { ...track, start: 4, language: "ru", span: 1.84 };
    for (const slow of [true, false]) await analyzer({ ...request, slow }, (list, origin) => {
        if (list?.length) onsets.push([origin + list[0].start, origin + list[0].end]);
        return true;
    });
    assert.deepEqual(lengths, [2, 1.84]);
    assert.deepEqual(onsets, [[4.46, 4.92], [4.5, 5]]);
    assert.equal(reads, 1);
    analyzer.clear();
});

test("a catalog result arriving while the queued file is read cannot force a second read or a stale decode", async t => {
    mockAudio(t);
    const pending = Promise.withResolvers();
    const draft = createTranscript(track);
    const modes = [];
    let reads = 0;
    const analyze = createAudioAnalyzer(() => { reads++; return pending.promise; }, async frame => {
        modes.push(frame.verify);
        return words;
    });
    const prepare = createLocalAnalyzer({ analyzeLyricsAudio: analyze });
    const first = prepare(track, draft, () => true);
    await flush();
    const { createTiming } = require("../mod/lyrics-timing");
    draft.align(createTiming(track, plain));
    const second = prepare(track, draft, () => true);
    pending.resolve(new ArrayBuffer(12));
    await Promise.all([first, second]);
    assert.equal(reads, 1);
    assert.deepEqual(modes, [false]);
    assert.equal(draft.alignment.marks[0][1], 1);
    analyze.clear();
});

test("queued decoding starts alongside search and a late reference reuses the first window through handoff", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { data, queueState, root, doc } = queueFixture();
    const reads = [], updates = [];
    let lookup, deliver, settings;
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { settings = fn; },
        lookupLyrics: secondOnly(() => new Promise(resolve => { lookup = resolve; })),
        recognizeLyrics: async () => true,
        analyzeLyricsAudio: async (request, report) => {
            reads.push([request.id, request.start, request.verify]);
            if (request.start === 0) {
                assert.ok(report(words, 0, 8, 50, "ru", words));
                await new Promise(resolve => { deliver = resolve; });
                assert.equal(report(words, 6, 8, 88), false);
            } else {
                assert.equal(request.start, 6);
                assert.equal(report(words, 6, 8, 88), true);
                assert.equal(report([], 12, 4, 100), true);
            }
            return true;
        },
        sendWallpaper: update => updates.push(update),
    }, doc);
    await flush();
    assert.deepEqual(reads, [["2", 0, true]]);
    lookup({ ...plain, lines: [...plain.lines, { text: row, fromSec: 7 }] });
    await flush();
    root.sonataState.entityMeta = data[1];
    queueState.index.value = 1;
    t.mock.timers.tick(250);
    deliver();
    await flush();
    t.mock.timers.tick(250);
    const result = updates.findLast(item => item.lyrics).lyrics;
    assert.equal(result.provider, plain.provider);
    assert.equal(result.adjusted, "voice");
    assert.deepEqual(result.lines.map(line => line.fromSec), [1, 7]);
    assert.deepEqual(reads, [["2", 0, true], ["2", 6, false]]);
    settings({ externalLyrics: false });
});

test("a slow lookup uses the already decoded intro without a click or a replay", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const ctx = { sampleRate: 48000, state: "running", currentTime: 0,
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const element = { currentTime: 0, readyState: 4, playbackRate: 1,
        __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
    const meta = { id: 2, title: track.title, artists: [{ name: track.artist }] };
    const root = { isRootModel: true, sonataState: { isPlaying: true, duration: 16, entityMeta: meta } };
    const controller = { state: { queueState: {}, currentMediaPlayer: { value: { currentAudioElement: { value: element } } } } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root }, return: { memoizedProps: { value: controller } } } };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    const updates = [], frames = [];
    let finish, settings;
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { settings = fn; },
        onWallpaperSpectrum(fn) { fn(false); },
        lookupLyrics: () => new Promise(resolve => { finish = resolve; }),
        recognizeLyrics: async frame => { frames.push(frame.pcm.byteLength / 64000); return words; },
        sendWallpaper: update => updates.push(update),
    }, doc);
    await flush();
    for (let i = 0; i < 10; i++) {
        ctx.currentTime += .25;
        element.currentTime = ctx.currentTime;
        t.mock.timers.tick(250);
        await flush();
    }
    assert.deepEqual(frames, [2]);
    assert.ok(!updates.some(item => item.lyrics), "do not flash a draft before the pending catalog response");
    finish(plain);
    await flush();
    ctx.currentTime = element.currentTime = 2.75;
    t.mock.timers.tick(250);
    await flush();
    assert.deepEqual(frames, [2]);
    const approved = updates.findLast(item => item.lyrics).lyrics;
    assert.equal(approved.provider, plain.provider);
    assert.equal(approved.adjusted, "voice");
    assert.equal(approved.lines[0].fromSec, 1);
    assert.equal(element.currentTime, 2.75);
    assert.equal(element.playbackRate, 1);
    settings({ wallpaper: false, lyricsAnalysis: false });
});

test("a completed download can supply the next track after an earlier miss and a changed queue invalidates it", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { queueState, doc } = queueFixture();
    let ready, report, settings;
    const reads = [];
    observePlayer({
        getSettings: async () => ({}), onSettingsChanged(fn) { settings = fn; },
        onLyricsAudioReady(fn) { ready = fn; },
        lookupLyrics: secondOnly(async () => null), recognizeLyrics: async () => true,
        analyzeLyricsAudio: async (request, callback) => {
            reads.push(request.id);
            report = callback;
            if (reads.length === 2) await flush();
            return false;
        },
    }, doc);
    await flush();
    ready("3");
    ready("2");
    await Promise.resolve();
    assert.deepEqual(reads, ["2", "2"]);
    assert.equal(report(), true);
    queueState.order.value = [0, 2];
    t.mock.timers.tick(250);
    assert.equal(report(words, 0, 8, 50), false);
    settings({ lyricsAnalysis: false, externalLyrics: false });
});

test("instrumental classification survives lookup and slow catalog requests are cancelled", async () => {
    const instrumental = createLyricsLookup(async () => Response.json([{
        id: 8, trackName: track.title, artistName: track.artist, duration: 16, instrumental: true,
    }]), { reportInstrumental: true });
    assert.deepEqual(await instrumental(track), { instrumental: true });
    let slow;
    const lookup = createLyricsLookup(async (url, { signal }) => {
        const host = new URL(url).hostname;
        if (host === "www.pesni.net") {
            slow = signal;
            return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        }
        if (host === "api.lyrics.ovh") return Response.json({ lyrics: row });
        return new Response(null, { status: 404 });
    });
    assert.equal((await lookup(track)).provider, "lyrics.ovh");
    assert.equal(slow.aborted, true);
});

test("only an unchanged file for an exact completed track ID is readable", async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-local-test-"));
    const file = path.join(dir, "test.mp3");
    t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
    fs.writeFileSync(file, "sample");
    const manager = new DownloadManager({}, { getSettings: () => ({}) });
    const { dev, ino, mtimeMs, size } = fs.statSync(file);
    manager.localAudio.set("2", { path: file, dev, ino, mtimeMs, size });
    assert.equal(await manager.readLyricsAudio(file), null);
    assert.equal(Buffer.from(await manager.readLyricsAudio("2")).toString(), "sample");
    fs.writeFileSync(file, "changed");
    assert.equal(await manager.readLyricsAudio("2"), null);
});

test("the exact saved file remains available after restart without exposing its path in settings", async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-audio-index-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const filename = path.join(dir, "demo.mp3");
    fs.writeFileSync(filename, "same local file");
    const make = () => new DownloadManager({}, new StorageManager(dir), { defaultMusicDir: dir });
    make().rememberLyricsAudio("22", filename, fs.statSync(filename));
    const restarted = make();
    assert.equal(Buffer.from(await restarted.readLyricsAudio("22")).toString(), "same local file");
    assert.ok(!JSON.stringify(restarted.storage.getSettings()).includes("demo.mp3"));
    assert.equal(await restarted.readLyricsAudio("23"), null);
    fs.writeFileSync(filename, "different local file");
    assert.equal(await make().readLyricsAudio("22"), null);
    fs.writeFileSync(restarted.storage.audioIndexPath, "broken");
    assert.equal(await make().readLyricsAudio("22"), null);
});

test("streamed audio is prefetched ahead and reused by lyrics analysis without saving it", async t => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    let calls = 0, ready;
    globalThis.fetch = async (url, options) => {
        calls++;
        assert.equal(url, "https://example.test/audio");
        assert.ok(options.signal);
        return new Response(new Uint8Array([1, 2, 3, 4]),
            { headers: { "content-type": "audio/mpeg", "content-length": "4" } });
    };
    const api = {
        async getFileInfo(id, quality) {
            assert.equal(id, "77");
            assert.equal(quality, "lq");
            return { url: "https://example.test/audio" };
        },
        async getTrackInfo() { return null; },
    };
    const manager = new DownloadManager(api, { getSettings: () => ({}) }, { onAudioReady: id => { ready = id; } });
    assert.equal(await manager.readLyricsAudio("77"), null);
    assert.equal(await manager.prefetchLyricsAudio("77"), true);
    assert.equal(ready, "77");
    assert.equal(calls, 1);
    assert.equal(Buffer.from(await manager.readLyricsAudio("77")).toString("hex"), "01020304");
    assert.equal(await manager.prefetchLyricsAudio("77"), true);
    assert.equal(calls, 1);
    assert.equal(manager.prefetchedAudio.has("77"), true);
});

test("older local recordings require a unique exact name in the configured folder", async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-local-audio-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const music = path.join(dir, "Music");
    fs.mkdirSync(music);
    const manager = new DownloadManager({}, { getSettings: () => ({ downloadFolder: music }) });
    const song = { title: "Тест", artist: "Пример" };
    fs.writeFileSync(path.join(dir, "Пример - Тест.mp3"), "outside");
    assert.equal(await manager.readLyricsAudio("1", { ...song, artist: "../Пример" }), null);
    assert.equal(await manager.readLyricsAudio("1", song), null);
    manager.rememberPrefetchedAudio("1", Uint8Array.of(1, 2));
    fs.writeFileSync(path.join(music, "Пример - Тест.mp3"), "test");
    assert.equal(Buffer.from(await manager.readLyricsAudio("1", song)).toString(), "test");
    manager.prefetchedAudio.clear();
    fs.writeFileSync(path.join(music, "Пример - Тест.flac"), "other");
    assert.equal(await manager.readLyricsAudio("1", song), null);
});

test("maximum background mode analyzes the next missing track only once while minimized", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const { doc } = queueFixture();
    const jobs = [];
    let change;
    observePlayer({
        getSettings: async () => ({ wallpaper: true, lyricsDeepMode: "max" }),
        onSettingsChanged(fn) { change = fn; },
        savedLyrics: async () => null,
        lookupLyrics: secondOnly(async () => null),
        analyzeLyricsAudio: async () => false,
        recognizeLyrics: async () => [],
        deepLyrics: async q => {
            jobs.push(q);
            return { generated: true, lines: [{ text: "test", fromSec: 1 }] };
        },
        sendWallpaper() {},
    }, doc);
    try {
        for (let i = 0; i < 18; i++) {
            await new Promise(resolve => setImmediate(resolve));
            t.mock.timers.tick(1000);
        }
        assert.deepEqual(jobs.map(q => [q.id, q.background]), [["2", true]]);
    } finally { change({ wallpaper: false, externalLyrics: false }); }
});
