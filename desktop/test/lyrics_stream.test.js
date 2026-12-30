"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createLyricsLookup } = require("../mod/lyrics");
const { createAudioAnalyzer } = require("../mod/lyrics-audio");
const { createLocalAnalyzer, createTranscript, needsLive, recordAudio } = require("../mod/lyrics-local");
const { createSampler, createTiming } = require("../mod/lyrics-timing");
const { observePlayer } = require("../mod/wallpaper-player");

const track = { id: "27", title: "Test x Other - slowed to perfection", artist: "Example", duration: 100 };
const wrong = "Some entirely unrelated catalog entry";
const correct = "Проверка первой строки";
const words = phrase => phrase.split(" ").map((text, i) => ({ text, start: 1 + .35 * i, end: 1.3 + .35 * i }));
const result = (text, reference, estimated = false) => ({
    provider: "LRCLIB", estimated, reference, lines: [{ text, fromSec: 0 }],
});

// Observe exactly what is passed to the timing matcher. Reading a partial
// display value must be impossible, even with a manually selected language.
function evidence(draft) {
    let captured;
    const old = draft.alignment;
    draft.align({ match: tokens => { captured = tokens.slice(); } });
    draft.align(old);
    assert.equal(draft.value, null);
    return captured;
}

test("audio progress counts unique checked intervals including silence without inflating on replays or seeks", () => {
    const target = createTranscript(track);
    for (const [from, length] of [[0, 8], [6, 8], [68, 8], [0, 8], [73, 9], [99, 2]]) {
        recordAudio(target, from, length, track.duration);
    }
    assert.equal(target.checked, 29);
    assert.equal(target.value, null);
    recordAudio(target, 10, 90, track.duration);
    assert.equal(target.checked, track.duration);
    assert.equal(createTranscript(track).checked, undefined);
});

test("a checked intro anchors the opening at its first occurrence, not a later identical line", () => {
    const song = { ...track, title: "Пример", duration: 260 };
    const plain = { provider: "Яндекс Музыка", estimated: true, untimed: true,
        lines: [correct, "Следующий тестовый пример", correct, "Продолжение для проверки"]
            .map((text, i) => ({ text, fromSec: i * 9 })) };
    const saved = { getItem() { return this.data; }, setItem(_, value) { this.data = value; } };
    for (const route of ["native", "catalog", "late"]) {
        saved.data = "";
        const alignment = createTiming(song, plain, saved);
        assert.equal(alignment.value.untimed, true);
        const target = route === "native" ? alignment : createTranscript(song, "ru");
        if (route === "catalog") target.align(alignment);
        recordAudio(target, 0, 14, 260);
        recordAudio(target, 12, 10, 260);
        target.match(words(correct), 17, 4, "ru");
        if (route === "late") target.align(alignment);
        assert.deepEqual(alignment.marks[0].slice(0, 2), [0, 18]);
        assert.equal(alignment.value.untimed, false);
        assert.equal(alignment.value.lines[0].fromSec, 18);
        assert.equal(createTiming(song, plain, saved).value.lines[0].fromSec, 18);
        alignment.reset();
        assert.equal(alignment.value.untimed, true);
    }
    const later = createTiming(song, plain, saved);
    recordAudio(later, 2, 4, 260);
    later.match(words(correct), 2, 4);
    assert.equal(later.value.untimed, true, "proximity to zero does not identify a repeat after a seek");
    assert.deepEqual(later.marks, []);
    recordAudio(later, 17, 4, 260);
    later.match(words(correct), 17, 4);
    assert.deepEqual(later.marks[0].slice(0, 2), [2, 18], "a seek cannot identify an opening");
    assert.equal(later.value.untimed, true);
    const replay = createTiming(song, plain, saved);
    assert.equal(replay.value.untimed, true);
    const close = createTiming(song, plain, saved);
    close.mark(3, 18.25);
    recordAudio(close, 0, 22, 260);
    close.match(words(correct), 17.4, 4);
    assert.deepEqual(close.marks.map(m => m.slice(0, 3)), [[2, 18, "voice"], [3, 18.25, "manual"]]);
    recordAudio(replay, 0, 22, 260);
    replay.match(words(correct), 17, 4);
    assert.deepEqual(replay.marks.map(m => m.slice(0, 2)), [[0, 18]]);
    assert.equal(replay.value.untimed, false);
    replay.reset();
    replay.mark(2, 18);
    replay.match(words(correct), 17, 4);
    assert.deepEqual(replay.marks, [[2, 18, "manual"]]);
});

test("a short opening needs context, but keeps the onset and end of its own words", () => {
    const song = { ...track, title: "Проверка" };
    for (const first of ["Начинаем", "Доброе утро"]) {
        const lines = [first, "Продолжаем простой пример", "Завершаем этот тест"]
            .map((text, i) => ({ text, fromSec: i * 5 }));
        const t = createTiming(song, { lines, estimated: true });
        recordAudio(t, 0, 20, 100);
        t.match(words(first), 10, 4);
        assert.equal(t.value.untimed, true);
        t.match(words(first + " " + lines[1].text), 10, 4);
        assert.equal(t.value.untimed, false);
        assert.deepEqual(t.marks[0], [0, 11, "voice", 10 + words(first).at(-1).end]);
    }
    const t = createTiming(song, result("Пример пример пример", "dup", true));
    recordAudio(t, 0, 10, 100);
    t.match(words("Пример пример пример"), 1, 4);
    assert.equal(t.value.untimed, true, "a single repeated word is insufficient");
});

test("a later match, a shift and a replay never start an estimated timeline before the first word", () => {
    const song = { ...track, title: "Вступление", duration: 260 };
    const lines = [correct, "Вторая учебная фраза", "Третья тестовая фраза", "Четвёртая строка примера"]
        .map((text, i) => ({ text, fromSec: i * 4 }));
    for (const provider of ["Яндекс Музыка", "LRCLIB"]) {
        const plain = { provider, lines, estimated: true, untimed: true };
        const saved = { getItem() { return this.data; }, setItem(_, data) { this.data = data; } };
        const t = createTiming(song, plain, saved);
        assert.equal(t.value.lines[0].text, correct, "text is visible immediately");
        t.setOffset(.5);
        assert.equal(t.value.untimed, true, "a relative shift has no origin yet");
        t.match(words(lines[2].text), 16, 4);
        t.match(words(lines[1].text), 13, 4);
        assert.equal(t.verified, true, "identifying the words is independent of timing the opening");
        assert.equal(t.value.untimed, true);
        assert.equal(t.mark(3, 25), true);
        assert.equal(t.value.untimed, true);
        const replay = createTiming(song, plain, saved);
        assert.equal(replay.marks.length, 3);
        assert.equal(replay.value.untimed, true);
        recordAudio(replay, 0, 20, 260);
        replay.match(words(correct), 9, 4);
        assert.equal(replay.value.untimed, false);
        assert.equal(replay.value.lines[0].fromSec, 10.5);
        assert.equal(replay.value.lines[3].fromSec, 25);
        const confirmed = createTiming(song, plain, saved);
        assert.equal(confirmed.value.untimed, false);
        assert.equal(confirmed.value.lines[0].fromSec, 10.5);
        confirmed.reset();
        assert.equal(confirmed.value.untimed, true);
        assert.equal(confirmed.mark(0, 0), true);
        assert.equal(confirmed.value.untimed, false, "a manual first mark at zero is valid");
    }
});

test("one late match releases playback only after the matched line, also on repeat and rewind", () => {
    const song = { ...track, duration: 311, title: "Проверка" };
    const lines = Array.from({ length: 50 }, (_, i) => ({
        text: i === 8 ? "Здесь проверяется связка слов" : "Тестовая строка " + i, fromSec: i * 6,
    }));
    const source = { provider: "MySongs", estimated: true, lines };
    let saved;
    const store = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
    const t = createTiming(song, source, store);
    assert.ok(t.at(59).untimed);
    t.match(words(lines[8].text), 53, 6);
    assert.equal(t.marks.length, 1);
    for (const timing of [t, createTiming(song, source, store)]) {
        assert.ok(timing.at(53.99).untimed);
        const playing = timing.at(54);
        assert.equal(playing.untimed, false);
        assert.equal(playing.lines[8].fromSec, 54);
        assert.equal(playing.lines[8].anchored, true);
        assert.equal(playing, timing.at(59));
        assert.ok(timing.at(0).untimed);
        assert.deepEqual(playing.lines.map(l => l.text), lines.map(l => l.text));
    }
    t.reset();
    assert.ok(t.at(59).untimed);
    t.preview(8);
    assert.equal(t.at(48.01).untimed, false);
    assert.ok(t.at(1).untimed);
    assert.ok(t.at(59).untimed);
    t.preview(0);
    assert.equal(t.at(.01).untimed, false);
    assert.equal(t.at(58).untimed, false);
    assert.equal(t.at(0).untimed, true, "an explicit jump to line zero must not start the next replay");
    assert.deepEqual(t.marks, []);
    assert.ok(createTiming(song, source, store).at(59).untimed);
});

test("an internal phrase anchors a clipped line without inventing its onset or mistiming a repeated refrain", () => {
    const text = "Начальная фраза открывает следующую часть проверки";
    const source = result(text, "first", true);
    const t = createTiming(track, source);
    t.match(words("открывает следующую"), 12, 5);
    assert.equal(t.marks.length, 0);
    t.match(words("открывает следующую часть"), 12, 5);
    assert.deepEqual(t.marks[0].slice(0, 3), [0, 13, "fragment"]);
    assert.ok(t.at(12.99).untimed);
    assert.equal(t.at(13).untimed, false);
    t.match(words(text), 11, 5);
    assert.deepEqual(t.marks[0].slice(0, 3), [0, 12, "voice"]);
    assert.equal(t.at(0).untimed, false);
    const duplicate = createTiming(track, { ...source, lines: [...source.lines, { text, fromSec: 45 }] });
    duplicate.match(words("открывает следующую часть"), 12, 5);
    assert.deepEqual(duplicate.marks, []);
    t.mark(0, 15);
    t.match(words("открывает следующую часть"), 12, 5);
    assert.deepEqual(t.marks, [[0, 15, "manual"]]);
});

test("a single misheard word inside a clipped phrase needs distinct wording and exact credits", () => {
    const text = "Запись проверяем ранним солнечным утром";
    const song = { ...track, title: "Обычная версия" };
    const source = { ...result(text, "clipped", true), exactCredits: true };
    const input = words("проверяем другим солнечным утром");
    const t = createTiming(song, source);
    t.match(input, 8, 4);
    assert.deepEqual(t.marks[0].slice(0, 3), [0, 9, "fragment"]);
    assert.equal(t.at(9).lines[0].text, text);
    assert.ok(t.at(8).untimed);
    for (const guarded of [createTiming(track, source), createTiming(song, { ...source, exactCredits: false }),
        createTiming(song, { ...source, lines: [...source.lines, { fromSec: 40, text }] })]) {
        guarded.match(input, 8, 4);
        assert.deepEqual(guarded.marks, []);
    }
});

test("alignment can span short windows but never stitches words over a seek or silence", () => {
    const text = "Проверка соседних коротких фрагментов";
    for (const gap of [0, 5]) {
        const t = createTiming(track, result(text, "split", true));
        const draft = createTranscript(track, "ru");
        draft.align(t);
        draft.match(words("Проверка соседних"), 0, 2);
        assert.equal(t.marks.length, 0);
        draft.match(words("коротких фрагментов"), .7 + gap, 2);
        assert.equal(t.marks.length, gap ? 0 : 1);
        if (!gap) assert.deepEqual(t.marks[0].slice(0, 3), [0, 1, "voice"]);
    }
});

test("a previous version's guess cannot unlock scrolling, and manual timing survives the upgrade", () => {
    const song = { ...track, title: "Вступление", duration: 260 };
    const plain = { provider: "Яндекс Музыка", estimated: true, untimed: true,
        lines: [{ text: correct, fromSec: 0 }, { text: "Дальше идёт вторая фраза", fromSec: 5 }] };
    const saved = { getItem() { return this.data; }, setItem(_, data) { this.data = data; } };
    createTiming(song, plain, saved).setOffset(.5);
    const [[id]] = JSON.parse(saved.data);
    saved.data = JSON.stringify([[id, [[0, 1, "voice"], [1, 30, "manual"]], .5]]);
    const legacy = createTiming(song, plain, saved);
    assert.equal(legacy.value.untimed, true);
    assert.deepEqual(legacy.marks, [[1, 30, "manual"]]);
    assert.equal(legacy.offset, .5);
    saved.data = JSON.stringify([[id, [[0, 18, "manual"], [1, 30, "voice"]], .5]]);
    const manual = createTiming(song, plain, saved);
    assert.equal(manual.value.untimed, false);
    assert.equal(manual.value.lines[0].fromSec, 18.5);
    assert.equal(manual.value.lines[1].fromSec, 30.5);
});

test("a queued recording keeps scanning past silence and stops when every line is matched", async () => {
    const song = { ...track, id: "33", title: "Предпросмотр", duration: 260 };
    const timing = createTiming(song, { ...result(correct, "cue", true), untimed: true });
    const draft = createTranscript(song, "ru");
    draft.align(timing);
    const starts = [];
    const prepare = createLocalAnalyzer({ analyzeLyricsAudio: async (request, report) => {
        starts.push(request.start);
        report([], request.start, 8, 3, "ru");
        report(request.start ? words(correct) : [], request.start + 6, 8, 8, "ru");
        return true;
    } });
    await prepare(song, draft, () => true);
    assert.equal(draft.complete, true);
    for (let i = 0; i < 15; i++) await prepare(song, draft, () => true);
    assert.deepEqual(starts, [0, 12]);
    assert.equal(draft.checked, 26);
    assert.equal(timing.value.lines[0].fromSec, 19);
    assert.equal(timing.value.untimed, false);
});

test("a partial file gets a shifted language pass, a bounded targeted retry, then a live chance in the remaining gap", async () => {
    const song = { ...track, title: "Study", duration: 20, playing: false, position: 0 };
    const text = ["Hoje eu quero uma casa perto da rua e não tenho muito tempo",
        "She needs this book for her new project", "Outra vez na estrada"];
    const source = { estimated: true, exactCredits: true, lines: text.map((s, i) => ({ text: s, fromSec: 7 * i })) };
    for (const manual of [false, true]) {
        const t = createTiming(song, source);
        const draft = createTranscript(song, manual ? "pt" : undefined);
        draft.align(t);
        const jobs = [];
        const prepare = createLocalAnalyzer({
            async analyzeLyricsAudio(request, report) {
                jobs.push([request.start, request.language, request.refine, request.span]);
                if (request.phrases) report([], 0, 0, 0, request.language, null, [[1, 4], [8, 10], [15, 17]]);
                if (request.refine !== undefined) {
                    if (request.language === "en" && !request.span) report(words(text[1]), 7, 5, 60, "en");
                    return true;
                }
                if (!request.start) {
                    report(words(text[0]), 0, 8, 40, "pt");
                    report([], 6, 8, 70, "pt");
                } else report([], 12, 8, 100, "pt");
                return true;
            },
        });
        await prepare(song, draft, () => true);
        assert.equal(draft.scanned, true);
        assert.equal(draft.checked, song.duration, "retries cannot inflate the duration");
        assert.deepEqual(jobs.slice(0, 2).map(row => row.slice(0, 2)), [[0, "pt"], [12, "pt"]]);
        assert.deepEqual(jobs.slice(2, 4).map(row => row.slice(0, 3)),
            [0, 9].map(start => [start, manual ? "pt" : "en", manual]));
        assert.ok(jobs.slice(4).every(([start, , , span]) => start > 4 && span > .5 && span < 8));
        assert.equal(jobs.length, 6);
        assert.deepEqual(t.marks.map(m => m[0]), manual ? [0] : [0, 1]);
        assert.equal(needsLive(draft, 2), manual);
        assert.equal(needsLive(draft, 16), true);
        await prepare(song, draft, () => true);
        assert.equal(jobs.length, 6);
        t.mark(2, 15);
        assert.equal(needsLive(draft, 16), false);
    }
});

test("switching the text during review invalidates its in-flight language and window plan", async () => {
    const song = { ...track, title: "Пример", duration: 8 };
    const draft = createTranscript(song, "ru");
    const original = createTiming(song, result(correct, "original", true));
    draft.align(original);
    const pending = Promise.withResolvers();
    let review, attempts = 0;
    const prepare = createLocalAnalyzer({ async analyzeLyricsAudio(req, report) {
        attempts++;
        if (req.refine) {
            review = report;
            return pending.promise;
        }
        report(attempts === 1 ? [] : words("Совсем другой пример"), 0, 8, 100, "ru");
        return true;
    } });
    const old = prepare(song, draft, () => true);
    await flush();
    const next = createTiming(song, result("Совсем другой пример", "next", true));
    draft.align(next);
    const latest = prepare(song, draft, () => true);
    assert.equal(review(words(correct), 0, 8, 100, "ru"), false);
    pending.resolve(true);
    await Promise.all([old, latest]);
    assert.equal(attempts, 3);
    assert.ok(next.complete && !original.marks.length);
});

test("rejection skips the same words with different timing, punctuation, and IDs and never sends the reference", async () => {
    const record = { trackName: track.title, artistName: track.artist, duration: track.duration, hasSyncedLyrics: true };
    const seen = [];
    const lookup = createLyricsLookup(async url => {
        const { pathname, search } = new URL(url);
        seen.push(pathname + search);
        if (pathname.endsWith("search")) return Response.json([1, 2, 3].map(id => ({ ...record, id })));
        const id = Number(pathname.split("/").pop());
        const text = [null, wrong, wrong.toUpperCase().replaceAll(" ", " – ") + "!", correct][id];
        return Response.json({ ...record, id, syncedLyrics: "[00:0" + id + ".0]" + text });
    });
    const first = await lookup(track);
    assert.ok(first.reference);
    assert.equal(first.lines[0].text, wrong);
    assert.equal(await lookup({ ...track, reject: "unknown" }), first);
    const second = await lookup({ ...track, reject: first.reference });
    assert.equal(second.lines[0].text, correct);
    assert.equal(second, await lookup(track));
    assert.ok(seen.every(url => !url.includes(first.reference) && !url.includes("reject")));
    assert.equal(seen.length, 6);
});

test("disliking a result while the request queue is full still evicts it", async () => {
    const requests = [];
    const lookup = createLyricsLookup(async url => {
        const { pathname, searchParams } = new URL(url);
        const title = searchParams.get("track_name");
        if (title && title !== track.title) await new Promise(resolve => requests.push(resolve));
        const meta = { id: 1, trackName: title || track.title, artistName: track.artist, duration: track.duration };
        if (pathname.endsWith("search")) return Response.json([{ ...meta, hasSyncedLyrics: true }]);
        if (pathname.endsWith("get/1")) return Response.json({ ...meta, syncedLyrics: "[00:02.0]" + wrong });
        return new Response(null, { status: 404 });
    });
    const first = await lookup(track);
    const active = [1, 2, 3].map(i => lookup({ ...track, title: "Other " + i }));
    assert.equal(requests.length, 3);
    assert.equal(await lookup({ ...track, reject: first.reference }), null);
    requests.forEach(resolve => resolve());
    await Promise.all(active);
    assert.equal(await lookup(track), null);
});

test("a paused player scans the entire local recording once without waiting for playback or seeks", async t => {
    const audio = { sampleRate: 16000, numberOfChannels: 1, duration: 100 };
    const data = new Float32Array(16000 * audio.duration).fill(.25);
    audio.getChannelData = () => data;
    let reads = 0, decodes = 0, windows = 0;
    const old = globalThis.OfflineAudioContext;
    t.after(() => {
        if (old) globalThis.OfflineAudioContext = old;
        else delete globalThis.OfflineAudioContext;
    });
    globalThis.OfflineAudioContext = class { async decodeAudioData() { decodes++; return audio; } };
    const analyze = createAudioAnalyzer(async () => { reads++; return new ArrayBuffer(16); }, async frame => {
        windows++;
        assert.ok(frame.pcm.byteLength <= 8 * 64000);
        assert.equal(frame.verify, true);
        return { words: words(correct), check: words(correct) };
    });
    const prepare = createLocalAnalyzer({ analyzeLyricsAudio: analyze });
    const draft = createTranscript(track, "ru");
    const at = (position, playing = true) => prepare({ ...track, position, playing }, draft, () => true);
    await at(0, false);
    assert.equal(windows, 17);
    assert.deepEqual(draft.coverage.ranges, [[0, 100]]);
    assert.equal(draft.scanned, true);
    assert.equal(draft.checked, 100);
    assert.equal(needsLive(draft, 5), false);
    assert.equal(needsLive(draft, 78), false);
    await at(70);
    await at(10, false);
    assert.equal(windows, 17);
    assert.equal(reads, 1);
    assert.equal(decodes, 1);
    analyze.clear(track.id);
    const afterSeek = createTranscript(track, "ru");
    await prepare({ ...track, position: 96 }, afterSeek, () => true);
    assert.equal(afterSeek.checked, 100);
    assert.equal(afterSeek.scanned, true);
    assert.deepEqual(afterSeek.coverage.ranges, [[0, 100]]);
    assert.equal(reads, 2);
    assert.equal(decodes, 2);
    for (const start of [-1, 100, NaN, "2", Infinity])
        assert.equal(await analyze({ ...track, language: "ru", start }, () => true), false);
    analyze.clear();
});

function fixture(t, catalog, metadata = track) {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const meta = { id: track.id, title: metadata.title, artists: [{ name: metadata.artist }] };
    const root = { isRootModel: true, sonataState: { isPlaying: true, duration: 100, position: 0, entityMeta: meta } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    const old = globalThis.appYaCreateLyricsPanel;
    const views = [], wallpapers = [], searches = [];
    let lookup, settings;
    globalThis.appYaCreateLyricsPanel = () => (_track, text, _timing, _update, _audio, search) => {
        lookup = search;
        views.push(text);
    };
    t.after(() => {
        settings({ wallpaper: false, externalLyrics: false });
        if (old) globalThis.appYaCreateLyricsPanel = old;
        else delete globalThis.appYaCreateLyricsPanel;
    });
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { settings = fn; },
        lookupLyrics: async q => { searches.push(q); return catalog[searches.length - 1]; },
        recognizeLyrics: async () => true,
        sendWallpaper: update => wallpapers.push(update),
    }, doc);
    return { views, wallpapers, searches, root, get lookup() { return lookup; } };
}

test("an exact credited text appears immediately in both views and the decoder may change only timing", async t => {
    const rows = [correct, "Вторая учебная фраза", "Третье предложение для проверки"];
    const known = { provider: "MySongs", estimated: true, untimed: true, exactCredits: true, reference: "catalog",
        lines: rows.map((text, i) => ({ text, fromSec: i * 10 })) };
    const player = fixture(t, [known], { title: "Туда, где солнца нет", artist: "Кот Балу, Словетский, Банума" });
    await flush();
    const { views, wallpapers, lookup } = player;
    assert.equal(views.at(-1).untimed, true);
    assert.deepEqual(views.at(-1).lines.map(line => line.text), rows);
    assert.equal(lookup.draft.language, "ru");
    lookup.draft.match(words("Совсем другой длинный набор непохожих слов совсем ничего общего именно здесь сейчас"), 0, 7);
    t.mock.timers.tick(250);
    assert.equal(views.at(-1).untimed, true);
    lookup.draft.match(words(correct), 13, 5);
    t.mock.timers.tick(250);
    assert.equal(views.at(-1).lines[0].fromSec, 14);
    assert.equal(views.at(-1).untimed, false);
    assert.equal(player.searches.length, 1);
    for (const item of [...views, ...wallpapers.map(frame => frame.lyrics)].filter(Boolean)) {
        assert.equal(item.provider, "MySongs");
        assert.deepEqual(item.lines.map(line => line.text), rows);
    }
});

test("a changing live hypothesis cannot produce display text, even if the clock covers the full track", () => {
    const draft = createTranscript({ ...track, title: "vesna", artist: "интакто" });
    draft.match(words("Первый контрольный пример."), 0, 3);
    assert.equal(draft.value, null);
    draft.match(words("Другой ошибочный вариант."), 0, 3);
    draft.match(words("Следующая тестовая фраза."), 8, 4);
    recordAudio(draft, 0, track.duration, track.duration);
    assert.equal(draft.value, null);
    assert.equal(needsLive(draft, 0), false);
    assert.equal(draft.checked, track.duration);
});

test("two queued decodes share one worker, fill gaps and stop on ownership changes", async () => {
    const a = createTranscript(track), b = createTranscript(track);
    let current = true, inFlight = 0;
    const order = [];
    const prepare = createLocalAnalyzer({
        async analyzeLyricsAudio({ id, start }, report) {
            assert.equal(++inFlight, 1);
            order.push([id, start]);
            await flush();
            if (id === "b" && start > 0) current = false;
            const length = Math.min(14, 40 - start);
            const ok = report([], start, length, start + length >= 40 ? 100 : 20);
            inFlight--;
            return ok;
        },
    });
    const paused = { ...track, duration: 40, position: 0, playing: false };
    await Promise.all([prepare({ ...paused, id: "a" }, a, () => true), prepare({ ...paused, id: "b" }, b, () => current)]);
    assert.deepEqual(order, [["a", 0], ["b", 0], ["a", 12], ["b", 12], ["a", 24], ["a", 36]]);
    assert.equal(a.checked, 40);
    assert.equal(b.checked, 14);
    assert.equal(a.scanned, true);
    assert.ok(!b.scanned && !b.unavailable && !b.offline);
});

test("a mislabeled synced mashup stays out of both views and live words verify the replacement without replay", async t => {
    const player = fixture(t, [result(wrong, "one"), result(correct, "two", true)]);
    await flush();
    const { lookup, searches, wallpapers, views } = player;
    assert.equal(lookup.unverified, true);
    assert.equal(views.at(-1), null);
    const draft = lookup.draft;
    draft.observeVoice("ru", words(correct), null, 0);
    draft.match(words(correct + " ускоренная проверка нового номера помогает избежать ошибки"), 0, 7, "ru");
    t.mock.timers.tick(250);
    assert.equal(views.at(-1), null);
    await flush();
    assert.equal(searches.length, 2);
    assert.equal(searches[1].reject, "one");
    assert.equal(lookup.draft, draft);
    assert.equal(views.at(-1).provider, "LRCLIB");
    assert.equal(views.at(-1).lines[0].fromSec, 1);
    assert.equal(wallpapers.at(-1).lyrics, views.at(-1));
    assert.ok([...views, ...wallpapers.map(data => data.lyrics)].every(value => value?.lines[0].text !== wrong));
    assert.equal(lookup.toggleLive, undefined);
    lookup.reject();
    await flush();
    assert.equal(searches.at(-1).reject, "two");
    assert.equal(views.at(-1), null);
    assert.equal(lookup.result, null);
});

test("a slow first catalog request for a mashup cannot flash a single provisional phrase", async t => {
    const response = Promise.withResolvers();
    const player = fixture(t, [response.promise]);
    await flush();
    player.lookup.draft.observeVoice("ru", words(correct), null, 0);
    player.lookup.draft.match(words("Случайная короткая догадка"), 0, 4, "ru");
    t.mock.timers.tick(250);
    assert.equal(player.views.at(-1), null);
    response.resolve(result(correct, "opening", true));
    await flush();
    assert.ok(!player.wallpapers.some(row => row.lyrics));
    player.lookup.draft.match(words(correct), 16, 4, "ru");
    t.mock.timers.tick(250);
    assert.equal(player.views.at(-1).lines[0].text, correct);
});

test("a tentative intro guess cannot flash while the catalog is being checked", async t => {
    const player = fixture(t, [result(correct, "opening", true)]);
    await flush();
    const { lookup, views, wallpapers } = player;
    lookup.draft.observeVoice("ru", words(correct), null, 0);
    lookup.draft.match(words("Случайная короткая догадка"), 0, 4, "ru");
    t.mock.timers.tick(250);
    assert.equal(views.at(-1), null);
    assert.ok(!wallpapers.some(row => row.lyrics));
    assert.equal(lookup.toggleLive, undefined);
    lookup.draft.match(words(correct), 16, 4, "ru");
    t.mock.timers.tick(250);
    assert.equal(views.at(-1).provider, "LRCLIB");
    assert.equal(views.at(-1).lines[0].fromSec, 17);
});

test("a single weak chorus or uncertain English guess cannot unhide an unrelated remix", async () => {
    const timing = createTiming(track, result("Happy birthday", "test"));
    timing.match(words("Happy birthday"), 0, 3);
    assert.equal(timing.verified, false);
    const draft = createTranscript({ ...track, title: "The Test x Other" });
    const alignment = createTiming(track, result(wrong, "test"));
    draft.align(alignment);
    draft.match(words(wrong), 0, 5, "en");
    assert.equal(draft.value, null);
    assert.equal(alignment.verified, false);
    draft.match(words("Այսօր լավ եղանակ է"), 4, 5, "hy");
    assert.equal(alignment.verified, false);
    assert.equal(draft.value, null);
});

test("overlapping decoder windows suppress a guessed ending and keep genuine repeats", () => {
    const draft = createTranscript(track, "ru");
    const piece = (text, start, end = start + .04) => ({ text, start, end });
    draft.match([
        piece("Сейчас", 1), piece("проверяем", 1.5, 1.9), piece("строки.", 2.2, 2.6),
        piece("Ошибочный", 3.45), piece("хвост...", 3.51),
    ], 0, 3.75, "ru", true);
    assert.deepEqual(evidence(draft).map(word => word.text), ["Сейчас", "проверяем", "строки."]);
    draft.match([
        piece("Сейчас", .63), piece("проверяем", 1, 1.4), piece("строки.", 1.7, 2.1),
        piece("Да", 3), piece("да", 3.15), piece("точно.", 3.55, 3.9),
    ], .5, 4.5, "ru", true);
    draft.match([piece("Да", .5), piece("да", .65), piece("точно.", 1.05, 1.4)], 3, 5, "ru", true);
    const tokens = evidence(draft);
    assert.equal(tokens.map(word => word.text).join(" "), "Сейчас проверяем строки. Да да точно.");
    assert.deepEqual([tokens[0].start, tokens[3].start], [1, 3.5]);
});

test("the first word of the next window can begin just inside the previous long word", () => {
    const draft = createTranscript(track, "ru");
    draft.match([{ text: "Четвёртая", start: 0, end: 1 }, { text: "учебная", start: 1, end: 1.56 },
        { text: "строка.", start: 1.56, end: 2.12 }], 8.3, 3.75);
    draft.match([{ text: "Учебная", start: 0, end: .68 }, { text: "строка.", start: .68, end: 1.24 }], 9.14, 3.75);
    assert.equal(evidence(draft).map(word => word.text).join(" "), "Четвёртая учебная строка.");
    assert.equal(evidence(draft)[0].start, 8.3);
    draft.match([{ text: "Четвёртая", start: .08, end: .12 }, { text: "учебная", start: .56, end: 1.15 },
        { text: "строка.", start: 1.15, end: 1.7 }], 8.74, 3.75);
    assert.equal(evidence(draft).map(word => word.text).join(" "), "Четвёртая учебная строка.");
    assert.equal(evidence(draft)[0].start, 8.3);
});

test("a window cut inside a word cannot splice a guessed prefix into a complete phrase", () => {
    const draft = createTranscript(track, "ru");
    const heard = [];
    draft.align({ match: row => heard.push(row.map(word => word.text)) });
    draft.match([{ text: "Утром", start: .88, end: 1.16 }, { text: "открыли", start: 1.44, end: 1.8 },
        { text: "большое", start: 2.08, end: 2.28 }, { text: "окно.", start: 2.44, end: 2.92 }], 10.36, 3.25);
    draft.match([{ text: "Вчера", start: 0, end: .32 }, { text: "мы", start: .32, end: .48 },
        { text: "открыли", start: .48, end: .96 }, { text: "большое", start: .96, end: 1.16 },
        { text: "окно.", start: 1.4, end: 1.88 }, { text: "Завтра", start: 2.72, end: 3 }], 11.4, 3.25);
    assert.equal(evidence(draft).map(word => word.text).join(" "), "Утром открыли большое окно. Завтра");
    assert.deepEqual(heard[1], [...heard[0], "Завтра"]);
    for (const start of [0, .08, .16, .24, .32]) {
        draft.match([{ text: "Нам", start, end: .4 }, { text: "открыли", start: .4, end: .6 },
            { text: "большое", start: .88, end: 1.08 }, { text: "окно.", start: 1.24, end: 1.72 }], 11.51, 3.25);
        assert.equal(evidence(draft).slice(0,4).map(word => word.text).join(" "), "Утром открыли большое окно.");
    }
});

test("two matching words resolve an onset shifted by a clipped head without hiding new repeats", () => {
    const draft = createTranscript(track, "ru");
    draft.match([{ text: "Сейчас", start: 1.13, end: 1.17 }, { text: "проверяем", start: 1.73, end: 2.53 },
        { text: "скорость", start: 2.53, end: 3.05 }], 16, 3.25);
    draft.match([{ text: "Сейчас", start: 0, end: .04 }, { text: "проверяем", start: .48, end: 1.12 },
        { text: "скорость", start: 1.12, end: 1.48 }, { text: "работы.", start: 1.76, end: 2.28 }], 17.39, 3.25);
    assert.equal(evidence(draft).map(word => word.text).join(" "), "Сейчас проверяем скорость работы.");
    draft.match([{ text: "Да", start: 0, end: .06 }], 21, 2);
    draft.match([{ text: "да", start: 0, end: .12 }, { text: "точно.", start: .25, end: .7 }], 21.3, 2);
    assert.equal(evidence(draft).slice(-3).map(word => word.text).join(" "), "Да да точно.");
});

test("a short Armenian word on either side of a boundary is replaced once, preserving its original case", () => {
    const draft = createTranscript(track, "hy");
    draft.match([{ text: "Այսօր", start: 0, end: .3 }, { text: "լավ", start: .5, end: .54 },
        { text: "եղանակ", start: .8, end: 1.3 }, { text: "է։", start: 1.4, end: 1.44 }], 0, 2);
    draft.match([{ text: "Լավ", start: .03, end: .18 }, { text: "եղանակ", start: .31, end: .78 },
        { text: "է։", start: .91, end: .95 }], .5, 2);
    assert.equal(evidence(draft).map(word => word.text).join(" "), "Այսօր լավ եղանակ է։");
    assert.equal(evidence(draft)[0].start, 0);
});

test("speech recognition starts directly, then a manual language change reuses the live audio", async () => {
    const ctx = { sampleRate: 48000, currentTime: 0, state: "running",
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const audio = { __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
    const automatic = createTranscript({ ...track, title: "The Test", artist: "Studio" });
    const frames = [], warm = [];
    let release;
    const sample = createSampler({
        warmLyrics(language) { warm.push(language); },
        async recognizeLyrics(frame) {
            frames.push([frame.language, frame.pcm.byteLength / 64000]);
            if (frame.language === "ru") return words(correct);
            if (frames.length === 2) return new Promise(resolve => { release = resolve; });
            return { words: [], language: null, speech: false };
        },
    });
    const tick = async (target, i, seek = false) => {
        ctx.currentTime = i / 4;
        sample({ ...track, playing: true, position: ctx.currentTime, seek }, audio, target);
        await flush();
    };
    for (let i = 0; i <= 13; i++) await tick(automatic, i);
    assert.deepEqual(warm, ["en"]);
    assert.deepEqual(frames, [["en", 2], ["en", 3.25]]);
    assert.equal(automatic.speech, false);
    assert.equal(automatic.checked, 2);
    const manual = createTranscript(track, "ru");
    await tick(manual, 14);
    release({ language: "ru", words: words("Неактуальная поздняя фраза") });
    await flush();
    await tick(manual, 15);
    assert.equal(automatic.value, null);
    assert.deepEqual(frames[2], ["ru", 3.75]);
    assert.equal(evidence(manual).map(word => word.text).join(" "), correct);
    assert.equal(manual.checked, 3.75);
    const next = createTranscript(track, "hy");
    await tick(next, 16, true);
    await tick(next, 17);
    assert.equal(frames.length, 3, "a seek must invalidate the saved overlap");
    sample();
});

test("the first English phrase can timestamp a trusted reference without waiting for two decoder windows", () => {
    const song = { ...track, title: "The first exercise" };
    const text = "We see the train";
    const timing = createTiming(song, { ...result(text, "exact", true), exactCredits: true });
    const draft = createTranscript(song);
    draft.align(timing);
    assert.equal(draft.language, "en");
    draft.match(words(text), 0, 4, "en");
    assert.equal(timing.marks[0][1], 1);
    assert.equal(draft.confirmed, false);
    assert.equal(draft.value, null, "timing against known lyrics never publishes a generated text");
});

test("the live listener tries both verse languages in overlapping windows and respects a manual override", async () => {
    const song = { ...track, title: "Mixed exercise" };
    const texts = ["Hoje eu quero uma casa perto da rua e não tenho muito tempo", "She needs this book for her new project"];
    const reference = { provider: "LRCLIB", estimated: true, exactCredits: true,
        lines: texts.map((text, i) => ({ text, fromSec: i * 3 })) };
    for (const selection of [undefined, "pt"]) {
        const ctx = { sampleRate: 48000, currentTime: 0, state: "running",
            createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.05) }) };
        const audio = { __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
        const draft = createTranscript(song, selection);
        const timing = createTiming(song, reference);
        draft.align(timing);
        const frames = [];
        const sample = createSampler({ recognizeLyrics: async ({ language, partner }) => {
            frames.push([language, partner]);
            return language === "en" ? words(texts[1]) : [];
        } });
        for (let i = 0; i <= 20; i++) {
            ctx.currentTime = i * .25;
            sample({ ...song, playing: true, position: ctx.currentTime }, audio, draft);
            await flush();
        }
        assert.ok(frames.length >= 4);
        if (selection) {
            assert.ok(frames.every(([code]) => code === "pt"));
            assert.equal(timing.marks.length, 0);
        } else {
            assert.deepEqual(frames[0], ["pt", "en"]);
            assert.deepEqual(frames.at(-1), ["en", "pt"]);
            assert.equal(timing.marks[0][0], 1);
            assert.equal(draft.heard, false, "the alternate decoding is timing evidence only");
        }
        sample();
    }
});

test("a long intro checks for new voice every 750 ms without double counting it", async () => {
    const ctx = { sampleRate: 48000, currentTime: 0, state: "running",
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.03) }) };
    const audio = { __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } };
    const draft = createTranscript(track);
    const checks = [];
    const sample = createSampler({ recognizeLyrics: async frame => {
        checks.push(ctx.currentTime);
        if (checks.length < 5) return { words: [], language: null, speech: false };
        assert.equal(frame.pcm.byteLength, 5 * 64000);
        return { words: words(correct), language: "ru", speech: true };
    } });
    for (let i = 0; i <= 26; i++) {
        ctx.currentTime = i * .25;
        sample({ ...track, playing: true, position: ctx.currentTime }, audio, draft);
        await flush();
        if (i < 26) assert.equal(draft.value, null);
    }
    assert.deepEqual(checks, [2, 3.25, 5, 5.75, 6.5]);
    assert.equal(draft.checked, 6.5);
    assert.equal(evidence(draft).map(word => word.text).join(" "), correct);
    sample();
});

test("a user-selected pitch-preserving 2x rate keeps PCM in real time and marks in track time", async () => {
    const ctx = { sampleRate: 44100, currentTime: 0, state: "running",
        createAnalyser: () => ({ getFloatTimeDomainData: data => data.fill(.1) }) };
    const audio = Object.freeze({ playbackRate: 2, preservesPitch: true,
        __appYaSourceNode: { context: ctx, connect() {}, disconnect() {} } });
    const draft = createTranscript(track, "ru");
    const frames = [];
    const sample = createSampler({ recognizeLyrics: async frame => { frames.push(frame); return words(correct); } });
    for (let i = 0; i <= 9; i++) {
        ctx.currentTime = i * .25;
        sample({ ...track, speed: 2, playing: true, position: 13 + i * .5 }, audio, draft);
    }
    await flush();
    assert.equal(frames[0].pcm.byteLength, 2.25 * 64000);
    assert.equal(evidence(draft)[0].start, 15);
    sample();
});

test("an ordinary media element shares one passive stream between recognition and the wallpaper and releases it on pause", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const old = globalThis.AudioContext;
    t.after(() => {
        if (old) globalThis.AudioContext = old;
        else delete globalThis.AudioContext;
    });
    let captures = 0, closed = 0, stopped = 0, context, settings;
    const frames = [];
    globalThis.AudioContext = class {
        constructor() { context = this; }
        state = "running";
        sampleRate = 48000;
        currentTime = 0;
        createMediaStreamSource() { return { context: this, connect() {}, disconnect() {} }; }
        createAnalyser() {
            return { frequencyBinCount: 1024, getByteFrequencyData: bins => bins.fill(100),
                getFloatTimeDomainData: pcm => pcm.fill(.12) };
        }
        async close() { this.state = "closed"; closed++; }
    };
    const audio = { currentTime: 0, readyState: 4, playbackRate: 1, captureStream() {
        captures++;
        const tracks = [{ stop() { stopped++; } }];
        return { active: true, getTracks: () => tracks, getAudioTracks: () => tracks };
    } };
    const root = { isRootModel: true, sonataState: { isPlaying: true, duration: 100,
        entityMeta: { id: 8, title: "Тест", artists: [{ name: "Студия" }] } } };
    const player = { state: { queueState: {}, currentMediaPlayer: { value: { currentAudioElement: { value: audio } } } } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root }, return: { memoizedProps: { value: player } } } };
    const updates = [];
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { settings = fn; },
        lookupLyrics: async () => ({ ...result(correct, "hit", true), exactCredits: true }),
        recognizeLyrics: async frame => { frames.push(frame.pcm.byteLength / 64000); return words(correct); },
        sendWallpaper: msg => updates.push(msg),
    }, { querySelector: () => bar, addEventListener() {}, removeEventListener() {} });
    await flush();
    for (let i = 0; i < 10; i++) {
        context.currentTime = audio.currentTime += .25;
        t.mock.timers.tick(250);
        await flush();
    }
    assert.equal(captures, 1);
    assert.deepEqual(frames, [1.5, 2], "the early probe preserves the full first window on the same tap");
    assert.ok(updates.some(msg => msg.levels?.length === 3));
    assert.equal(updates.find(msg => msg.lyrics)?.lyrics.lines[0].text, correct);
    root.sonataState.isPlaying = false;
    t.mock.timers.tick(500);
    assert.deepEqual([closed, stopped], [1, 1]);
    settings({ wallpaper: false, externalLyrics: false });
});
