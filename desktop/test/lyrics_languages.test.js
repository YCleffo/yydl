"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createTranscript, languageOf } = require("../mod/lyrics-local");
const { analyzeBuffer, createAudioAnalyzer } = require("../mod/lyrics-audio");
const { createTiming } = require("../mod/lyrics-timing");
const { readingOf, addReadings } = require("../mod/lyrics-text");
const { validLanguage } = require("../mod/lyrics-models");
const { normalizeUpdate } = require("../mod/wallpaper");
const { observePlayer } = require("../mod/wallpaper-player");

const track = { id: "4", title: "Qartez", artist: "Kami Friends, Iveta Mukuchyan", duration: 279 };
const words = text => text.split(" ").map((word, i) => ({ text: word, start: 1 + .3 * i, end: 1.27 + .3 * i }));
const sentence = "Այսօր լավ եղանակ է։";

test("language is selected up front from local metadata, with Russian as the default", () => {
    const drafts = [
        [{ title: "vesna", artist: "интакто" }, "ru"],
        [{ title: "123", artist: "Example" }, "ru"],
        [{ title: "Test", artist: "Example" }, "ru"],
        [{ title: "Into You", artist: "Example" }, "en"],
        [track, "hy"],
        [{ title: "Լույս", artist: "Example" }, "hy"],
        [{ title: "Example", artist: "Հայ" }, "hy"],
    ];
    for (const [metadata, expected] of drafts) {
        const draft = createTranscript({ ...metadata, duration: 120 });
        assert.equal(draft.language, expected);
        assert.equal(draft.selection, expected);
        assert.equal("detect" in draft, false);
    }
    assert.equal(createTranscript({ title: "Demo" }, undefined, { description: { text: "Армянская певица" } }).language, "hy");
    assert.equal(createTranscript(track, "ru").language, "ru");
    for (const code of ["auto", "uk", "fr", "constructor", "__proto__", null]) assert.equal(validLanguage(code, true), false);
});

test("a guess in the wrong script never appears, and Latin credits do not force English", () => {
    const draft = createTranscript(track);
    for (const language of [undefined, null, "hy", "constructor", "fr", "auto", "en"]) {
        draft.match(words("unverified test phrase"), 0, 5, language);
        assert.equal(draft.value, null);
    }
    draft.match(words(sentence), 6, 8, "hy");
    assert.equal(draft.heard, true);
    assert.equal(draft.value, null);
    draft.match(words("Երևան և ջուր"), 12, 8, "hy");
    draft.match(words("late wrong response"), 18, 8, "en");
    draft.align({ match: tokens => assert.equal(tokens.map(w => w.text).join(" "), sentence + " Երևան և ջուր") });
    assert.equal(draft.value, null);
    const english = createTranscript({ ...track, title: "Into the night", artist: "Example" });
    english.match(words("computer sound check"), 0, 5, "en");
    english.match(words("computer sound check"), 0, 8, "en");
    assert.equal(english.confirmed, false, "a longer pass over the same start cannot confirm a guess");
    english.match(words("verification number two"), 3, 5, "en");
    assert.equal(english.confirmed, true);
    assert.equal(english.value, null);
    const noise = createTranscript({ title: "Пример", duration: 30 });
    noise.match(words("ха ха ха ха ха"), 0, 8, "ru");
    assert.equal(noise.value, null);
});

test("Armenian readings handle digraphs, initials, ligatures, punctuation and mixed languages", () => {
    assert.equal(readingOf("Երևան"), "Ереван");
    assert.equal(readingOf("Բարև։ Ո՞վ է սա։"), "Барев. Ов э са?");
    assert.equal(readingOf("Ոսկի, ջուր, Ուսում, ՈՒՂԻ"), "Воски, джур, Усум, УГИ");
    assert.equal(readingOf("եւ, և, եվ"), "ев, ев, ев");
    assert.equal(readingOf("Երևան · live 2026"), "Ереван · live 2026");
    assert.equal(readingOf("Just a test"), "");
    const lyrics = { provider: "LRCLIB", lines: [{ text: sentence, fromSec: 3 }, { text: "123", fromSec: 7 }] };
    const displayed = addReadings(lyrics);
    assert.equal(displayed.hasReadings, true);
    assert.equal(displayed.lines[0].reading, "Айсор лав еганак э.");
    assert.equal(displayed.lines[0].fromSec, 3);
    assert.equal(displayed.lines[1], lyrics.lines[1]);
    assert.equal(lyrics.lines[0].reading, undefined, "do not mutate a catalog response");
    assert.deepEqual(normalizeUpdate({ ...track, lyrics: displayed }).lines, displayed.lines);
    const plain = { lines: [{ text: "abc", fromSec: 0 }] };
    assert.equal(addReadings(plain), plain);
});

test("Armenian timestamps align across spellings without transferring wrong-language scans", () => {
    assert.equal(languageOf("Сегодня"), "ru");
    assert.equal(languageOf("Город"), "ru");
    assert.equal(languageOf("Test phrase"), "en");
    assert.equal(languageOf("こんにちは"), null);
    const lyrics = { estimated: true, lines: [{ text: "Արև և ջուր", fromSec: 0 }] };
    const timing = createTiming(track, lyrics);
    assert.equal(timing.language, "hy");
    const wrong = createTranscript(track, "en");
    wrong.scanned = true;
    wrong.align(timing);
    assert.ok(!timing.scanned);
    const draft = createTranscript(track, "hy");
    draft.match(words("Արեւ եւ ջուր"), 1, 8);
    draft.align(timing);
    assert.equal(timing.value.adjusted, "voice");
    assert.equal(timing.value.lines[0].fromSec, 2);
    assert.equal(timing.value.lines[0].text, "Արև և ջուր");
});

test("saved files go straight to the selected decoder, silence is skipped and invalid requests never read a file", async () => {
    const frames = [];
    const source = new Float32Array(24 * 16000);
    source.fill(.2, 8 * 16000);
    const buffer = { sampleRate: 16000, numberOfChannels: 1, getChannelData: () => source };
    const draft = createTranscript(track);
    const completed = await analyzeBuffer(buffer, draft.language, async frame => {
        frames.push(frame.language);
        assert.equal("detect" in frame, false);
        return words(sentence);
    }, (list, origin, length, _progress, code) => {
        draft.match(list, origin, length, code);
        return true;
    });
    assert.equal(completed, true);
    assert.deepEqual(frames, ["hy", "hy", "hy"]);
    assert.equal(draft.value, null);
    let matched;
    draft.align({ match: received => { matched = received; } });
    assert.equal(matched.length, words(sentence).length * 3);
    assert.equal(validLanguage("auto", false), false);
    assert.equal(validLanguage(["hy"], false), false);
    assert.equal(validLanguage("__proto__", true), false);
    assert.equal(validLanguage("hy", false), true);
    const analyzer = createAudioAnalyzer(() => assert.fail("unexpected read"));
    assert.equal(await analyzer({ ...track, language: "../hy" }, () => true), false);
});

test("a manual language switch replaces old work, updates both views and yields to native Armenian text", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const meta = { id: 4, title: "Тест", artists: [{ name: "Студия" }] };
    const root = { isRootModel: true, sonataState: { isPlaying: false, duration: 14, position: 0, entityMeta: meta } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    const old = globalThis.appYaCreateLyricsPanel;
    t.after(() => {
        if (old) globalThis.appYaCreateLyricsPanel = old;
        else delete globalThis.appYaCreateLyricsPanel;
    });
    let display, lookup, settings;
    const jobs = [], wallpaper = [];
    globalThis.appYaCreateLyricsPanel = () => (...args) => { display = args[1]; lookup = args[5]; };
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { settings = fn; },
        lookupLyrics: async () => null,
        recognizeLyrics: async () => true,
        analyzeLyricsAudio: (request, report) => new Promise(resolve => jobs.push({ request, report, resolve })),
        sendWallpaper: msg => wallpaper.push(msg),
    }, doc);
    await flush();
    assert.equal(jobs[0].request.language, "ru");
    assert.equal("detect" in jobs[0].request, false);
    lookup.chooseLanguage("hy");
    assert.equal(jobs[0].report(words("a delayed result"), 0, 8, 30, "en"), false);
    jobs[0].resolve(true);
    await flush();
    assert.equal(jobs[1].request.language, "hy");
    assert.equal("detect" in jobs[1].request, false);
    assert.equal(jobs[1].request.verify, true);
    assert.equal(jobs[1].report(words(sentence), 0, 8, 57, "hy", words(sentence)), true);
    await flush();
    assert.equal(display, null);
    const last = words("Սա մեր երկրորդ օրինակն է։");
    assert.equal(jobs[1].report(last, 6, 8, 100, "hy", last), true);
    await flush();
    assert.equal(display, null, "100% without decoder success is not a finished file");
    assert.ok(wallpaper.every(frame => !frame.lyrics));
    jobs[1].resolve(true);
    await flush();
    t.mock.timers.tick(250);
    assert.equal(display.generated, true);
    assert.equal(display.lines[0].text, sentence);
    assert.equal(display.lines[0].reading, "Айсор лав еганак э.");
    assert.equal(wallpaper.findLast(data => data.lyrics).lyrics, display);
    root.fullscreenPlayer = { syncLyrics: { currentTrackId: 4, isResolved: true, lines: [{ text: "Երևան", fromSec: 9 }] } };
    t.mock.timers.tick(250);
    assert.equal(display.generated, undefined);
    assert.deepEqual(display.lines[0], { text: "Երևան", fromSec: 9, reading: "Ереван" });
    assert.equal(lookup, null);
    settings({ wallpaper: false, externalLyrics: false });
});
