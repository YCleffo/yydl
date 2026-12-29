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

test("Latin song credits do not select English ASR, unknown or mismatched speech stays unpublished", () => {
    const draft = createTranscript(track);
    assert.equal(draft.language, "auto");
    assert.equal(draft.detect, true);
    for (const language of [undefined, null, "hy", "constructor", "fr", "auto"]) {
        draft.match(words("unverified test phrase"), 0, 5, language);
        assert.equal(draft.value, null);
    }
    draft.match(words("unverified test phrase"), 0, 5, "en");
    draft.match(words("unverified test phrase"), 0, 8, "en");
    assert.equal(draft.value, null, "a longer pass over the same start cannot confirm a guess");
    draft.match(words(sentence), 6, 8, "hy");
    assert.equal(draft.language, "hy");
    assert.deepEqual(draft.value.lines, [{ text: sentence, fromSec: 7 }]);
    draft.match(words("Երևան և ջուր"), 12, 8, "hy");
    assert.equal(draft.detect, false);
    draft.match(words("late wrong response"), 18, 8, "en");
    assert.equal(draft.value.lines.length, 2);
    const english = createTranscript(track);
    english.match(words("computer sound check"), 0, 5, "en");
    english.match(words("verification number two"), 3, 5, "en");
    assert.equal(english.value.lines.length, 2);
    assert.equal(english.detect, false);
    const noise = createTranscript(track);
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
    assert.equal(languageOf("Сьогодні"), "uk");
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
    assert.equal(draft.detect, false);
    draft.match(words("Արեւ եւ ջուր"), 1, 8);
    draft.align(timing);
    assert.equal(timing.value.adjusted, "voice");
    assert.equal(timing.value.lines[0].fromSec, 2);
    assert.equal(timing.value.lines[0].text, "Արև և ջուր");
});

test("saved-file detection stops after agreement, silence is skipped and invalid requests never read a file", async () => {
    const frames = [];
    const source = new Float32Array(24 * 16000);
    source.fill(.2, 8 * 16000);
    const buffer = { sampleRate: 16000, numberOfChannels: 1, getChannelData: () => source };
    const draft = createTranscript(track);
    const completed = await analyzeBuffer(buffer, "auto", async ({ language, detect }) => {
        frames.push([language, detect]);
        return detect ? { language: "hy", words: words(sentence) } : words(sentence);
    }, (list, origin, length, _progress, code) => {
        draft.match(list, origin, length, code);
        return true;
    }, true);
    assert.equal(completed, true);
    assert.deepEqual(frames, [["auto", true], ["auto", true], ["hy", false]]);
    assert.equal(draft.value.lines.length, 3);
    assert.equal(validLanguage("auto", false), false);
    assert.equal(validLanguage(["hy"], false), false);
    assert.equal(validLanguage("__proto__", true), false);
    assert.equal(validLanguage("hy", false), true);
    const analyzer = createAudioAnalyzer(() => assert.fail("unexpected read"));
    assert.equal(await analyzer({ ...track, language: "../hy" }, () => true), false);
});

test("a manual language switch replaces old work, updates both views and yields to native Armenian text", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const meta = { id: 4, title: track.title, artists: [{ name: track.artist }] };
    const root = { isRootModel: true, sonataState: { isPlaying: false, duration: 279, position: 0, entityMeta: meta } };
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
    assert.equal(jobs[0].request.language, "auto");
    assert.equal(jobs[0].request.detect, true);
    lookup.chooseLanguage("hy");
    assert.equal(jobs[0].report(words("a delayed result"), 0, 8, 30, "en"), false);
    jobs[0].resolve(true);
    await flush();
    assert.equal(jobs[1].request.language, "hy");
    assert.equal(jobs[1].request.detect, false);
    assert.equal(jobs[1].report(words(sentence), 0, 8, 100), true);
    jobs[1].resolve(true);
    await flush();
    t.mock.timers.tick(250);
    assert.equal(display.lines[0].text, sentence);
    assert.equal(display.lines[0].reading, "Айсор лав еганак э.");
    assert.equal(wallpaper.findLast(data => data.lyrics).lyrics, display);
    root.fullscreenPlayer = { syncLyrics: { currentTrackId: 4, isResolved: true, lines: [{ text: "Երևան", fromSec: 9 }] } };
    t.mock.timers.tick(250);
    assert.equal(display.draft, undefined);
    assert.deepEqual(display.lines[0], { text: "Երևան", fromSec: 9, reading: "Ереван" });
    assert.equal(lookup, null);
    settings({ wallpaper: false, externalLyrics: false });
});
