"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createLocalAnalyzer, createTranscript, needsLive, resetFile } = require("../mod/lyrics-local");
const { observePlayer } = require("../mod/wallpaper-player");
const { importLyricsText } = require("../mod/lyrics-format");

const track = { id: "7", title: "Запись", artist: "Студия", duration: 20 };
const phrase = text => text.split(" ").map((word, i) => ({ text: word, start: .5 + i * .47, end: .9 + i * .47 }));
const rows = ["Первое учебное предложение.", "Следующее упражнение для проверки.", "Запись успешно завершена."].map(phrase);
const shifted = list => list.map(w => ({ ...w, start: w.start + .07, text: w.text.toLowerCase() }));
const publish = (report, i, words = rows[i], check = shifted(words)) =>
    report(words, 6 * i, 8, [40, 70, 100][i], "ru", check);

test("no file transcription until every interval and the final acknowledgment, even on a tail-first seek", async () => {
    const target = createTranscript(track);
    const state = [];
    const prepare = createLocalAnalyzer({
        async analyzeLyricsAudio(request, report) {
            assert.equal(request.verify, true);
            if (request.start) {
                assert.equal(request.start, 12);
                publish(report, 2);
            } else {
                publish(report, 0);
                assert.equal(target.checked, 16);
                publish(report, 1);
            }
            assert.equal(target.value, null);
            return true;
        },
    }, owner => state.push(owner.value));
    await prepare({ ...track, position: 14 }, target, () => true);
    assert.equal(target.scanned, true);
    assert.deepEqual(state.slice(0, -1), [null, null, null]);
    const value = state.at(-1);
    assert.equal(value.generated, true);
    assert.deepEqual(value.lines.map(l => l.fromSec), [.5, 6.5, 12.5]);
    assert.deepEqual(value.lines.map(l => l.text), rows.map(row => row.map(w => w.text).join(" ")));
    target.match(phrase("Другая поздняя фраза"), 0, 6);
    assert.equal(target.value, value);
    assert.equal(needsLive(target, 7), false);
    resetFile(target);
    assert.equal(target.value, null);
    assert.equal(target.heard, false);
    assert.equal(target.checked, 0);
});

test("silence, loops, a single fragment, conflicting words and shifted copies do not become lyrics", async () => {
    for (const sample of [
        () => [[], []],
        i => [i === 0 ? rows[0] : []],
        i => [i === 1 ? phrase("Тест повтор повтор повтор ошибка.") : rows[i]],
        i => [rows[i], i === 2 ? phrase("Случайный результат проверки.") : shifted(rows[i])],
        i => [rows[i], rows[i].map(w => ({ ...w, start: w.start + 2 }))],
        i => [rows[i], null],
    ]) {
        const target = createTranscript(track, "ru");
        await createLocalAnalyzer({ analyzeLyricsAudio: async (_, report) => {
            for (let i = 0; i < rows.length; i++) publish(report, i, ...sample(i));
            return true;
        } })(track, target, () => true);
        assert.equal(target.scanned, true);
        assert.equal(target.value, null);
        assert.equal(needsLive(target, 0), false);
    }
});

test("a cancelled decoder or a premature 100% cannot commit even repeatable words", async () => {
    for (const failure of ["cancel", "reject", "early", "gap", "language"]) {
        let active = true, count = 0;
        const target = createTranscript(track);
        await createLocalAnalyzer({ analyzeLyricsAudio: async (_, report) => {
            if (++count > 1) return false;
            publish(report, 0);
            if (failure === "early") return report(rows[1], 6, 8, 100, "ru", rows[1]);
            if (failure === "language") return report(rows[1], 6, 8, 70, "en", rows[1]);
            if (failure !== "gap") publish(report, 1);
            publish(report, 2);
            if (failure === "cancel") active = false;
            return failure !== "reject";
        } })(track, target, () => active);
        assert.equal(target.value, null, failure);
        assert.ok(!target.scanned, failure);
    }
});

function playerFixture(t, overrides) {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const state = { position: 0, isPlaying: true, duration: track.duration,
        entityMeta: { id: track.id, title: track.title, artists: [{ name: track.artist }] } };
    const root = { isRootModel: true, sonataState: state };
    const context = { sampleRate: 48000, currentTime: 0, state: "running",
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const element = { currentTime: 0, readyState: 4, playbackRate: 1,
        __appYaSourceNode: { context, connect() {}, disconnect() {} } };
    const model = { state: { queueState: {}, currentMediaPlayer: { value: { currentAudioElement: { value: element } } } } };
    const bar = { __reactFiber$fixture: { memoizedProps: { value: root }, return: { memoizedProps: { value: model } } } };
    const screen = [], wallpaper = [], frames = [];
    let lookup, settings;
    const previous = globalThis.appYaCreateLyricsPanel;
    globalThis.appYaCreateLyricsPanel = () => (_, value, _timing, _refresh, _audio, search) => {
        lookup = search;
        screen.push(value);
    };
    t.after(() => {
        settings({ wallpaper: false, externalLyrics: false });
        if (previous) globalThis.appYaCreateLyricsPanel = previous;
        else delete globalThis.appYaCreateLyricsPanel;
    });
    observePlayer({
        getSettings: async () => ({ wallpaper: true }), onSettingsChanged(fn) { settings = fn; },
        onWallpaperSpectrum(fn) { fn(false); },
        sendWallpaper: event => wallpaper.push(event.lyrics),
        lookupLyrics: async () => null, analyzeLyricsAudio: async () => false,
        recognizeLyrics: async frame => { frames.push(frame); return rows[0]; },
        ...overrides,
    }, { querySelector: () => bar, addEventListener() {}, removeEventListener() {} });
    return { state, screen, wallpaper, frames, get lookup() { return lookup; },
        async play(seconds) {
            for (let i = 0; i < seconds * 4; i++) {
                context.currentTime = element.currentTime = state.position += .25;
                t.mock.timers.tick(250);
                await flush();
            }
        } };
}

test("an entire live playback with no reference or file never starts recognition or publishes words", async t => {
    const request = Promise.withResolvers();
    let calls = 0;
    const player = playerFixture(t, { lookupLyrics: () => request.promise,
        analyzeLyricsAudio: async () => { calls++; return false; } });
    await flush();
    await player.play(4);
    assert.equal(calls, 0);
    assert.deepEqual(player.frames, []);
    request.resolve(null);
    await flush();
    await player.play(16);
    assert.equal(calls, 1);
    assert.deepEqual(player.frames, []);
    assert.equal(player.lookup.draft.unavailable, true);
    assert.ok(!player.lookup.draft.listening);
    assert.ok(!player.screen.some(Boolean) && !player.wallpaper.some(Boolean));
});

test("a local LRC takes precedence over delayed search, bypasses recognition and survives replay", async t => {
    const answer = Promise.withResolvers();
    const lyrics = { imported: true, provider: "Мой LRC", lines: [{ text: "Проверка", fromSec: 2 }] };
    let calls = 0;
    const player = playerFixture(t, { lookupLyrics: () => answer.promise,
        analyzeLyricsAudio: async () => { calls++; return false; }, importLyrics: async () => lyrics });
    await flush();
    assert.equal(await player.lookup.importFile(), true);
    answer.resolve({ provider: "LRCLIB", estimated: true, lines: [{ text: "Другой текст", fromSec: 0 }] });
    await player.play(4);
    assert.equal(calls, 0);
    assert.deepEqual(player.frames, []);
    assert.equal(player.lookup.result, lyrics);
    assert.equal(player.screen.at(-1), lyrics);
    assert.ok([...player.screen, ...player.wallpaper].filter(Boolean).every(value => value === lyrics));
    player.state.entityMeta.id = "99";
    await player.play(.5);
    assert.notEqual(player.screen.at(-1), lyrics);
    player.state.entityMeta.id = track.id;
    await player.play(.5);
    assert.equal(player.screen.at(-1), lyrics);
});

test("pasting plain words starts only alignment, pasting LRC cancels it without replacing words", async t => {
    const calls = [];
    const answer = Promise.withResolvers();
    const player = playerFixture(t, { lookupLyrics: () => answer.promise,
        importLyrics: async (metadata, text) => importLyricsText(text, metadata) || false,
        analyzeLyricsAudio: async (request, report) => { calls.push(request); publish(report, 0); return false; } });
    await flush();
    const plain = "Первое учебное предложение.\nСлова записаны вручную.";
    assert.equal(await player.lookup.importText(plain), true);
    await player.play(1);
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].verify);
    assert.equal(player.screen.at(-1).lines.map(l => l.text).join("\n"), plain);
    assert.equal(await player.lookup.importText("[ti:Другой трек]\n[00:01]Пример"), false);
    assert.equal(player.lookup.result.provider, "Мой текст");
    assert.equal(await player.lookup.importText("[00:04]Первая метка\n[00:08]Вторая метка"), true);
    const count = player.frames.length;
    answer.resolve(null);
    await player.play(12);
    assert.equal(player.frames.length, count);
    assert.equal(calls.length, 1);
    assert.deepEqual(player.screen.at(-1).lines.map(l => l.fromSec), [4, 8]);
    // Position-only updates do not resend the lyric payload.
    assert.equal(player.wallpaper.findLast(Boolean).provider, "Мой LRC");
});

test("late plain text stops double decoding at the next window without losing previous coverage", async () => {
    const first = Promise.withResolvers(), requests = [];
    let oldReport;
    const target = createTranscript(track);
    const prepare = createLocalAnalyzer({
        async analyzeLyricsAudio(request, report) {
            requests.push([request.verify, request.start]);
            if (requests.length === 1) {
                oldReport = report;
                publish(report, 0);
                return first.promise;
            }
            for (const i of [1, 2]) report(rows[i], 6 * i, 8, i === 2 ? 100 : 70, "ru");
            return true;
        },
    });
    const original = prepare(track, target, () => true);
    await flush();
    const observed = [];
    target.align({ match: words => observed.push(...words) });
    const alignment = prepare(track, target, () => true);
    assert.equal(publish(oldReport, 1), false);
    first.resolve(false);
    await Promise.all([original, alignment]);
    assert.deepEqual(requests, [[true, 0], [false, 6]]);
    assert.equal(target.checked, 20);
    assert.equal(target.scanned, true);
    assert.equal(target.coverage.verify, false);
    assert.equal(target.value, null);
    assert.equal(observed.length, rows.flat().length);
});

test("a file picker closed after a track change cannot attach the old lyrics to the new song", async t => {
    const file = Promise.withResolvers();
    const player = playerFixture(t, { importLyrics: () => file.promise });
    await flush();
    const result = player.lookup.importFile();
    player.state.entityMeta.id = "89";
    await player.play(.25);
    file.resolve({ imported: true, provider: "Мой LRC", lines: [{ text: "Старый пример", fromSec: 1 }] });
    assert.equal(await result, null);
    assert.ok(!player.screen.some(Boolean) && !player.wallpaper.some(Boolean));
});
