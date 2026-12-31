"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createLocalAnalyzer, createTranscript, needsLive, recordAudio, resetFile } = require("../mod/lyrics-local");
const { observePlayer } = require("../mod/wallpaper-player");
const { importLyricsText } = require("../mod/lyrics-format");
const { lyricIndex } = require("../mod/wallpaper-view");

const track = { id: "7", title: "Запись", artist: "Студия", duration: 20 };
const phrase = text => text.split(" ").map((word, i) => ({ text: word, start: .5 + i * .47, end: .9 + i * .47 }));
const rows = ["Первое учебное предложение.", "Следующее упражнение для проверки.", "Запись успешно завершена."].map(phrase);
const shifted = list => list.map(w => ({ ...w, start: w.start + .07, text: w.text.toLowerCase() }));
const publish = (report, i, words = rows[i], check = shifted(words)) =>
    report(words, 6 * i, 8, [40, 70, 100][i], "ru", check);

test("failed language probes cannot leave the opening only at the bottom as a later repeat", async () => {
    const song = { ...track, duration: 32 };
    const draft = createTranscript(song);
    draft.autoListen = true;
    const phrases = [...rows, phrase("Отдельная четвёртая фраза."), rows[0]];
    const retried = [];
    const prepare = createLocalAnalyzer({
        async analyzeLyricsAudio(request, report) {
            const { start, span, detect, language } = request;
            assert.equal(language, "ru");
            assert.ok(request.verify);
            if (span) retried.push([start, span]);
            for (let at = start; at < start + (span || 14); at += 6) {
                const length = Math.min(8, song.duration - at);
                const words = detect ? [] : phrases[at / 6];
                report(words, at, length, Math.floor(100 * (at + length) / song.duration),
                    language, shifted(words), [], detect ? null : undefined);
                if (span || at + length >= song.duration || at + length >= start + 14) break;
            }
            return true;
        },
    });
    await prepare(song, draft, () => true);
    assert.equal(draft.checked, song.duration);
    assert.ok(draft.scanned);
    assert.deepEqual((draft.value || draft.preview).lines, phrases.map((words, i) => ({
        text: words.map(word => word.text).join(" "), fromSec: i * 6 + .5,
    })));
    assert.deepEqual(retried, [[0, 8], [6, 8]]);
});

test("generated rows follow the measured word after a clause or a breath, in preview and after verification", () => {
    const parts = ["Сначала проверим время,", "затем откроем окно.", "Поставим метку", "проверим вторую строку."];
    const draft = createTranscript(track, "ru");
    draft.autoListen = true;
    const add = (index, origin, gap) => {
        const words = phrase(parts[index] + " " + parts[index + 1]);
        const boundary = parts[index].split(" ").length;
        for (const word of words.slice(boundary)) {
            word.start += gap;
            word.end += gap;
        }
        draft.match(words, origin, 8, "ru", false, shifted(words));
        return [origin + words[0].start, origin + words[boundary].start];
    };
    const times = add(0, 0, .1);
    const first = draft.preview.lines;
    assert.deepEqual(first.map(line => line.text), parts.slice(0, 2));
    assert.equal(draft.value, null);
    assert.ok(needsLive(draft, 8));
    times.push(...add(2, 10, .5));
    const preview = draft.preview.lines;
    assert.deepEqual(preview.slice(0, 2), first);
    assert.deepEqual(preview, parts.map((text, i) => ({ text, fromSec: times[i] })));
    assert.equal(draft.checkedLive(0, track.duration), true);
    assert.deepEqual(draft.value.lines, preview);
    for (const i of [0, 1, 3, 2, 0]) {
        assert.equal(lyricIndex(preview, times[i] - .01), i - 1);
        assert.equal(lyricIndex(preview, times[i]), i);
    }
});

test("continuous speech gets distinct onsets without splitting or losing repeated words", () => {
    const draft = createTranscript(track, "ru");
    draft.autoListen = true;
    const words = phrase("Раз два три четыре пять шесть раз два три четыре пять шесть проверка");
    draft.match(words, 0, 8, "ru", false, shifted(words));
    const lines = draft.preview.lines;
    assert.ok(lines.length >= 2);
    assert.deepEqual(lines.flatMap(line => line.text.split(" ")), words.map(word => word.text));
    let cursor = 0;
    for (const row of lines) {
        assert.equal(row.fromSec, words[cursor].start);
        const count = row.text.split(" ").length;
        assert.ok(count > 1 && words[cursor + count - 1].start - row.fromSec < 4);
        cursor += count;
    }
});

test("20 distinct seconds show verified phrases, skip unknown words, and leave later windows live", () => {
    const draft = createTranscript({ ...track, duration: 196 });
    draft.autoListen = true;
    const record = (i, words, check) => {
        draft.match(words, i * 6, 8, "ru", false, check);
        recordAudio(draft, i * 6, 8, 196);
        draft.checkedLive(i * 6, 8);
    };
    record(0, rows[0], shifted(rows[0]));
    record(0, rows[0], shifted(rows[0]));
    assert.equal(draft.preview, null, "the opening window needs an independent confirmation");
    record(1, rows[1], shifted(rows[1]).filter((_, i) => i !== 1));
    assert.ok(draft.preview?.partial, "verified phrases appear without waiting for 20 seconds");
    assert.equal(draft.checked, 14);
    record(2, rows[2], []);
    assert.equal(draft.checked, 20);
    const preview = draft.preview;
    assert.ok(preview.generated && preview.partial);
    assert.equal(draft.preview, preview);
    assert.deepEqual(preview.lines.map(line => line.text), ["Первое учебное предложение.", "Следующее", "для проверки."]);
    assert.ok(needsLive(draft, 20));
    record(3, rows[2], shifted(rows[2]));
    assert.equal(draft.preview.lines.at(-1).fromSec, 18.5);
    assert.equal(draft.value, null);
    draft.align({ match() {} });
    assert.equal(draft.preview, null, "a later catalog result wins");
    resetFile(draft);
    draft.align(null);
    assert.equal(draft.preview, null);
});

test("a complete corroborated stream can publish only after its last internal gap is checked", () => {
    for (const verified of [true, false]) {
        const target = createTranscript(track);
        target.autoListen = true;
        rows.forEach((row, i) => target.match(row, i * 6, 8, "ru", false, verified ? shifted(row) : []));
        assert.equal(target.checkedLive(0, 8), false);
        assert.equal(target.checkedLive(12, 8), false);
        assert.equal(target.checkedLive(0, 8), false);
        assert.equal(target.value, null, "replaying the opening does not fill the gap");
        assert.equal(target.checkedLive(6, 8), verified);
        if (verified) assert.deepEqual(target.value.lines.map(l => l.fromSec), [.5, 6.5, 12.5]);
        else assert.equal(target.value, null);
        resetFile(target);
        assert.equal(target.value, null);
    }
});

test("a clipped retry keeps independent checks only for the same words at the same time", () => {
    for (const mode of ["clipped", "corrected", "different", "shifted"]) {
        const target = createTranscript(track);
        target.autoListen = true;
        rows.forEach((row, i) => target.match(row, i * 6, 8, "ru", false,
            i === 1 && mode === "corrected" ? [] : shifted(row)));
        const retry = rows[1].map((word, i) => ({
            ...word, text: mode === "different" && i === 1 ? "задание" : word.text,
            start: word.start + (mode === "shifted" ? .31 : .06),
            end: word.end + (mode === "shifted" ? .31 : .06),
        }));
        target.match(retry, 6, 4, "ru", false, mode === "corrected" ? shifted(retry) : []);
        assert.equal(target.checkedLive(0, track.duration), ["clipped", "corrected"].includes(mode), mode);
    }
});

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
    const element = Object.assign(new EventTarget(), { currentTime: 0, readyState: 4, playbackRate: 1,
        __appYaSourceNode: { context, connect() {}, disconnect() {} } });
    const model = { state: { queueState: {}, currentMediaPlayer: { value: { currentAudioElement: { value: element } } } } };
    const bar = { __reactFiber$fixture: { memoizedProps: { value: root }, return: { memoizedProps: { value: model } } } };
    const doc = Object.assign(new EventTarget(), { querySelector: () => bar, hidden: false });
    const screen = [], wallpaper = [], frames = [];
    let lookup, settings, timing;
    const previous = globalThis.appYaCreateLyricsPanel;
    globalThis.appYaCreateLyricsPanel = () => (_, value, _timing, _refresh, _audio, search) => {
        lookup = search;
        timing = _timing;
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
    }, doc);
    return { state, screen, wallpaper, frames, element, get timing() { return timing; }, get lookup() { return lookup; },
        hide(hidden) {
            doc.hidden = hidden;
            doc.dispatchEvent(new Event("visibilitychange"));
        },
        async play(seconds) {
            for (let i = 0; i < seconds * 4; i++) {
                context.currentTime = element.currentTime = state.position += .25;
                if (doc.hidden) element.dispatchEvent(new Event("timeupdate"));
                else t.mock.timers.tick(250);
                await flush();
            }
        } };
}

test("manual deep pass never restarts playback, cancels independently and follows the recording", async t => {
    const pending = [];
    let stopped = 0;
    const player = playerFixture(t, {
        deepLyrics(query, report) {
            report({ caption: "Сверяю вокал", percent: 37 });
            return new Promise(resolve => pending.push({ query, resolve }));
        },
        cancelDeepLyrics() { stopped++; },
    });
    const result = { generated: true, provider: "Глубокий анализ",
        lines: [{ text: "Первая проверка", fromSec: .75 }, { text: "Вторая проверка", fromSec: 5 }] };
    await flush();
    await player.play(1);
    const lookup = player.lookup, draft = lookup.draft;
    assert.equal(pending.length, 0);
    const cancelled = lookup.deep();
    await player.play(1);
    assert.equal(lookup.deepStatus.percent, 37);
    assert.equal(lookup.draft, draft);
    await lookup.deep();
    assert.equal(stopped, 1);
    pending[0].resolve(result);
    await cancelled;
    assert.notEqual(player.screen.at(-1)?.provider, result.provider);
    const request = lookup.deep();
    assert.equal(pending[1].query.id, track.id);
    player.state.entityMeta.id = "8";
    await player.play(1);
    pending[1].resolve(result);
    await request;
    assert.notEqual(player.screen.at(-1)?.provider, result.provider);
    player.state.entityMeta.id = track.id;
    await player.play(1);
    assert.deepEqual(player.screen.at(-1)?.lines, result.lines);
    assert.equal(player.state.position, 4);
    assert.equal(player.state.isPlaying, true);
    assert.equal(lookup.manual, false);
});

test("a hidden player keeps transcribing on media events with no wallpaper and restores the same draft", async t => {
    let calls = 0;
    const player = playerFixture(t, {
        getSettings: async () => ({ wallpaper: false }),
        recognizeLyrics: async frame => {
            assert.ok(frame.verify);
            calls++;
            if (frame.detect) return { words: [], check: [], detected: null };
            const span = frame.pcm.byteLength / 64000;
            const origin = player.state.position - span;
            const words = rows.flatMap((row, i) => row.map(({ text, start, end }) => ({
                text, start: start + i * 3 - origin, end: end + i * 3 - origin,
            }))).filter(word => word.start >= 0 && word.end <= span);
            return { words, check: shifted(words) };
        },
    });
    await flush();
    await player.play(1);
    const draft = player.lookup.draft;
    const renders = player.screen.length;
    player.hide(true);
    await player.play(9);
    assert.ok(calls >= 3 && draft.checked >= 8);
    assert.ok(draft.preview?.partial && draft.listening);
    assert.deepEqual(draft.preview.lines[0], { text: "Первое учебное предложение.", fromSec: .5 });
    assert.equal(player.screen.length, renders);
    assert.equal(player.wallpaper.length, 0);
    player.hide(false);
    assert.equal(player.lookup.draft, draft);
    assert.equal(player.screen.at(-1), draft.preview);
    assert.equal(player.state.position, 10);
});

test("an advertised but missing native text keeps the intro until the automatic search finishes", async t => {
    const searches = [], frames = [];
    const player = playerFixture(t, {
        getSettings: async () => ({ wallpaper: false, lyricsBeforePlay: false, lyricsMode: "accurate" }),
        lookupLyrics: async query => { searches.push(query.title); return null; },
        recognizeLyrics: async frame => { frames.push(frame); return { words: [], check: [] }; },
    });
    player.state.entityMeta.isSyncLyricsAvailable = true;
    await flush();
    await player.play(2);
    assert.deepEqual(searches, []);
    assert.deepEqual(frames, []);
    await player.play(1);
    assert.deepEqual(searches, [track.title]);
    assert.ok(frames[0].verify && frames[0].accurate);
    assert.ok(frames[0].pcm.byteLength / 64000 >= 2.5);
});

for (const found of [false, true]) {
    test("accurate mode follows ordinary playback while hidden, catalog " + (found ? "hit" : "miss"), async t => {
        const response = Promise.withResolvers();
        const searches = [], files = [], live = [];
        const player = playerFixture(t, {
            getSettings: async () => ({ wallpaper: false, lyricsBeforePlay: false, lyricsMode: "accurate" }),
            lookupLyrics: async query => { searches.push(query.title); return response.promise; },
            analyzeLyricsAudio: async request => { files.push(request); return false; },
            recognizeLyrics: async frame => {
                live.push(frame);
                const origin = player.state.position - frame.pcm.byteLength / 64000;
                const words = rows.flatMap((row, i) => row.map(({ text, start, end }) => ({
                    text, start: start + i * 3 - origin, end: end + i * 3 - origin,
                }))).filter(word => word.start >= 0 && word.end <= frame.pcm.byteLength / 64000);
                return { words, check: shifted(words), detected: "ru" };
            },
        });
        player.hide(true);
        await flush();
        const renders = player.screen.length;
        await player.play(3);
        assert.deepEqual(searches, [track.title]);
        assert.equal(files.length + live.length, 0);
        const ready = { provider: "LRCLIB", lines: [{ text: "Готовая строка", fromSec: 1 }] };
        response.resolve(found ? ready : null);
        await flush();
        await player.play(7);
        assert.equal(searches.length, 1);
        assert.equal(player.screen.length, renders);
        assert.equal(player.wallpaper.length, 0);
        player.hide(false);
        if (found) {
            assert.equal(files.length + live.length, 0);
            assert.equal(player.screen.at(-1), ready);
        } else {
            assert.equal(files.length, 1);
            assert.ok(live.length >= 2);
            assert.ok(files.concat(live).every(frame => frame.accurate && frame.verify));
            assert.deepEqual(player.screen.at(-1).lines[0], { text: "Первое учебное предложение.", fromSec: .5 });
        }
        assert.equal(player.state.position, 10);
    });
}

test("a stream starts before search settles and never publishes uncorroborated words", async t => {
    const request = Promise.withResolvers();
    let calls = 0;
    const player = playerFixture(t, { lookupLyrics: () => request.promise,
        analyzeLyricsAudio: async () => { calls++; return false; } });
    await flush();
    await player.play(4);
    assert.equal(calls, 1);
    assert.ok(player.frames.length > 0 && player.frames.every(frame => frame.verify));
    const count = player.frames.length;
    request.resolve(null);
    await flush();
    await player.play(16);
    assert.equal(calls, 1);
    assert.ok(player.frames.length > count);
    assert.equal(player.lookup.draft.unavailable, true);
    assert.ok(player.lookup.draft.listening);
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
    assert.equal(calls, 1, "the initial local probe is not repeated after import");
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
    assert.ok(calls[0].verify, "local verification already started before the paste");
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

const generated = { generated: true, provider: "Глубокий анализ",
    lines: [{ text: "Тест", fromSec: 1 }, { text: "Проверка", fromSec: 12 }] };

test("confirmed vocal language wins over a Cyrillic title and generated lyrics expose timing corrections", async t => {
    let query, saved;
    const player = playerFixture(t, {
        deepLyrics: async request => { query = request; return generated; },
        saveLyrics: async (_, value) => { saved = value; return true; },
    });
    await flush();
    await player.play(1);
    for (const origin of [0, 6]) player.lookup.draft.observeVoice("en", phrase("speech sample"), undefined, origin);
    assert.equal(player.lookup.draft.detected, "en");
    await player.lookup.deep();
    await player.play(1);
    assert.equal(query.language, "en");
    assert.ok(player.timing.mark(0, 2));
    assert.equal(saved.lines[0].fromSec, 2);
});

test("manual catalog retry after the song started never seeks", async t => {
    let requests = 0;
    const player = playerFixture(t, { lookupLyrics: async () => ++requests === 1 ? null :
        { provider: "TxTsong.ru", lines: generated.lines } });
    await flush();
    await player.play(8);
    player.lookup.run();
    await flush();
    await flush();
    assert.equal(requests, 2);
    assert.equal(player.element.currentTime, 8);
    assert.equal(player.state.position, 8);
});

test("saved deep lyrics skip catalog, audio and background analysis on the next play", async t => {
    let calls = 0;
    const count = async () => { calls++; return null; };
    const player = playerFixture(t, {
        getSettings: async () => ({ wallpaper: true, lyricsDeepMode: "auto" }),
        savedLyrics: async () => generated, prefetchLyricsAudio: count, lookupLyrics: count, deepLyrics: count,
    });
    await flush();
    await player.play(12);
    assert.equal(calls, 0);
    assert.deepEqual(player.screen.at(-1).lines, generated.lines);
});

test("auto deep runs once on a miss without a picker and follows playback", async t => {
    const queries = [];
    const player = playerFixture(t, {
        getSettings: async () => ({ wallpaper: true, lyricsDeepMode: "auto" }),
        savedLyrics: async () => null,
        deepLyrics: async q => { queries.push(q); return generated; },
    });
    await flush();
    await player.play(14);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].background, true);
    assert.equal(player.screen.at(-1).provider, generated.provider);
    assert.equal(player.element.currentTime, 14);
});

test("pausing holds the visible transcript and editor until resume while a second deep pass finishes", async t => {
    let finish;
    const player = playerFixture(t, { deepLyrics: () => new Promise(resolve => { finish = resolve; }) });
    await flush();
    await player.play(3);
    const initial = player.lookup.deep();
    finish(generated);
    await initial;
    const visible = player.screen.at(-1), editor = player.timing;
    assert.ok(visible.generated && editor);
    const request = player.lookup.deep();
    player.state.isPlaying = false;
    t.mock.timers.tick(500);
    const revised = { ...generated, lines: [{ text: "Revised", fromSec: 2 }, ...generated.lines.slice(1)] };
    finish(revised);
    await request;
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(player.screen.at(-1), visible);
    assert.equal(player.timing, editor);
    assert.equal(player.state.position, 3);
    assert.ok(!player.wallpaper.includes(revised));
    player.state.isPlaying = true;
    await player.play(.5);
    assert.deepEqual(player.screen.at(-1).lines, [{ ...revised.lines[0], reading: "Ривайзд" }, ...revised.lines.slice(1)]);
    assert.notEqual(player.timing, editor);
});

test("paused manual edits appear immediately, and a new recording never inherits the frozen view", async t => {
    const player = playerFixture(t, { savedLyrics: async q => q.id === track.id ? generated : null,
        saveLyrics: async () => true });
    await flush();
    await player.play(2);
    player.state.isPlaying = false;
    t.mock.timers.tick(500);
    assert.ok(player.timing.edit(0, "Manual correction"));
    await flush();
    t.mock.timers.tick(500);
    assert.equal(player.screen.at(-1).lines[0].text, "Manual correction");
    player.state.entityMeta.id = "1234";
    t.mock.timers.tick(500);
    await flush();
    assert.equal(player.screen.at(-1), null);
});
