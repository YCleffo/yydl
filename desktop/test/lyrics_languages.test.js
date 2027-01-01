"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createTranscript, languageOf, languagesOf, wordsOf, supports } = require("../mod/lyrics-local");
const { options, scripts } = require("../mod/lyrics-languages");
const { analyzeBuffer, createAudioAnalyzer } = require("../mod/lyrics-audio");
const { createTiming } = require("../mod/lyrics-timing");
const { readingOf, addReadings } = require("../mod/lyrics-text");
const { assets, models, validLanguage } = require("../mod/lyrics-models");
const { normalizeUpdate } = require("../mod/wallpaper");
const { observePlayer } = require("../mod/wallpaper-player");

const track = { id: "4", title: "Qartez", artist: "Kami Friends, Iveta Mukuchyan", duration: 279 };
const words = text => text.split(" ").map((word, i) => ({ text: word, start: 1 + .3 * i, end: 1.27 + .3 * i }));
const sentence = "Այսօր լավ եղանակ է։";

test("a short language switch and return cannot erase an already confirmed introduction", () => {
    const draft = createTranscript(track);
    for (const [origin, language, text] of [[0,"hy",sentence], [6,"hy",sentence],
        [12,"en","Another test phrase"], [18,"hy",sentence]]) {
        const sample = words(text);
        draft.observeVoice(language, sample, sample, origin);
        draft.match(sample, origin, 8, language, false, sample);
    }
    draft.autoListen = true;
    assert.equal(draft.confirmed, true);
    assert.equal(draft.preview.lines[0].fromSec, 1);
    assert.ok(draft.preview.lines.some(line => line.text.includes("Another")));
    assert.ok(draft.preview.lines.at(-1).fromSec >= 18);
});

test("auto can replace a misleading first guess and a manual choice can return to auto", () => {
    const draft = createTranscript({ ...track, title: "Bonbon", artist: "Kristina Korvin" });
    const sample = words("sot do te flasim bashke");
    assert.equal(draft.selection, "auto");
    assert.equal(draft.detect, true);
    draft.observeVoice("ru", words("тестовая фраза"), null, 0);
    draft.match(words("тестовая фраза"), 0, 8);
    draft.observeVoice("sq", sample, sample, 6);
    assert.equal(draft.heard, false);
    assert.equal(draft.language, "sq");
    assert.equal(draft.detected, null);
    draft.observeVoice("sq", sample, sample, 6);
    assert.equal(draft.detected, null, "a retry is not a new sample");
    draft.observeVoice("sq", sample, sample, 12);
    assert.equal(draft.detected, "sq");
    assert.equal(draft.detect, false);
    for (const n of [18, 24]) draft.observeVoice(null, [], [], n);
    assert.equal(draft.detect, true);
    const manual = createTranscript(track, "ru");
    manual.observeVoice("sq", sample, sample, 0);
    assert.equal(manual.language, "ru");
    assert.equal(manual.detect, false);
    const timing = createTiming(track, { estimated: true, lines: [{ text: sentence, fromSec: 2 }] });
    const language = timing.language;
    timing.chooseLanguage("ru");
    assert.equal(timing.selection, "ru");
    timing.chooseLanguage("auto");
    assert.equal(timing.selection, "auto");
    assert.equal(timing.language, language);
});

test("offline auto falls back to the metadata language when the voice detector fails", () => {
    const draft = createTranscript({ title: "Тайнами", artist: "The Adresov", duration: 168 });
    assert.equal(draft.language, "ru");
    assert.equal(draft.detect, true);
    draft.detectFailed();
    assert.equal(draft.detect, true);
    draft.detectFailed();
    assert.equal(draft.detect, false);
    assert.equal(draft.language, "ru");
});

test("all 73 TinyASR languages and their writing systems use real, unambiguous decoder tags", () => {
    const codes = options.map(item => item.value);
    assert.equal(new Set(codes.map(code => code.split(/[-_]/)[0])).size, 73);
    assert.equal(codes.length, 94);
    assert.equal(new Set(options.map(item => item.label)).size, 94);
    assert.deepEqual(codes.slice().sort(), Object.keys(models).sort());
    assert.deepEqual(Object.keys(scripts).sort(), Object.keys(models).sort());
    for (const code of codes) {
        assert.ok(supports(code) && validLanguage(code) && assets[models[code]], code);
        assert.equal(createTranscript(track, code).language, code);
        assert.ok(Buffer.byteLength(code) < 32);
    }
    for (const code of [null, ["en"], "fr\0", "__proto__", "../fr", "no"]) assert.equal(supports(code), false);
});

test("the compact browser classifier keeps all language options and waits for ambiguous text", async () => {
    const { bundleLyricsLanguages } = require("../../scripts/build-desktop-mod");
    const runtime = await bundleLyricsLanguages();
    assert.ok(Buffer.byteLength(runtime) < 180000, "avoid shipping unused dictionaries");
    const context = {};
    require("node:vm").runInNewContext(runtime, context);
    assert.equal(context.appYaLyricLanguages.options.length, options.length);
    for (const text of ["Весна", "Проверка работы очереди", "Արև և ջուր", "日本語のテストです",
        "Hoje eu quero uma casa perto da rua e não tenho muito tempo\nShe needs this book for her new project",
        "Esta es una comprobación de las herramientas para la traducción de las palabras.",
        "Нам нужна проверка небольшого примера при переключении между двумя разными языками."])
        assert.deepEqual([...context.appYaLyricLanguages.languagesOf(text)], languagesOf(text));
});

test("mixed verses choose a second decoder without overriding a manual selection", () => {
    const lines = ["Hoje eu quero uma casa perto da rua e não tenho muito tempo", "She needs this book for her new project"];
    assert.deepEqual(languagesOf([...Array(30).fill(lines[0]), lines[1]].join("\n")), ["pt", "en"]);
    assert.deepEqual(new Set(languagesOf("Яркий свет в большом дворе\nThe trains have already left the station")), new Set(["ru", "en"]));
    const timing = createTiming(track, { estimated: true, lines: lines.map((text, i) => ({ text, fromSec: i * 4 })) });
    const auto = createTranscript(track);
    auto.align(timing);
    assert.deepEqual([auto.language, auto.reviewLanguage], ["pt", "en"]);
    const manual = createTranscript(track, "fr");
    manual.align(timing);
    assert.deepEqual([manual.language, manual.reviewLanguage], ["fr", "fr"]);
    assert.deepEqual(wordsOf("Você não"), wordsOf("Voce nao"));
    assert.deepEqual(wordsOf("Был"), ["был"]);
    assert.deepEqual(wordsOf("語言的文字"), ["語", "言", "的", "文", "字"]);
    assert.ok(wordsOf("ภาษาไทยไม่มีเว้นวรรค").length >= 3);
    for (const [text, code] of [["学校已经开放", "zh-Hans"], ["學校已經開放", "zh-Hant"], ["佢哋", "yue"],
        ["Мен сені жақсы көремін", "kk"], ["Моя країна", "uk"], ["Ўзбек халқ", "uz-Cyrl"],
        ["Проверка работы очереди", "ru"], ["Һеҙгә рәхмәт", "ba"], ["Хәерле көн", "tt"],
        ["Следећи пример", "sr"], ["Повеќе време", "mk"],
        ["საქართველო", "ka"], ["안녕하세요", "ko"], ["שלום עולם", "he"], ["مرحبا بكم", "ar"]])
        assert.equal(languageOf(text), code);
});

test("Auto stays selected while metadata provides a provisional language hint", () => {
    const drafts = [
        [{ title: "vesna", artist: "интакто" }, "ru"],
        [{ title: "123", artist: "Example" }, "en"],
        [{ title: "Test", artist: "Example" }, "en"],
        [{ title: "Bonbon", artist: "Kristina Korvin" }, "en"],
        [{ title: "Into You", artist: "Example" }, "en"],
        [track, "hy"],
        [{ title: "Լույս", artist: "Example" }, "hy"],
        [{ title: "Example", artist: "Հայ" }, "hy"],
    ];
    for (const [metadata, expected] of drafts) {
        const draft = createTranscript({ ...metadata, duration: 120 });
        assert.equal(draft.language, expected);
        assert.equal(draft.selection, "auto");
        assert.equal(draft.detect, true);
    }
    assert.equal(createTranscript({ title: "Demo" }, undefined, { description: { text: "Армянская певица" } }).language, "hy");
    assert.equal(createTranscript(track, "ru").language, "ru");
    for (const code of ["auto", "xx", "../fr", "constructor", "__proto__", null]) assert.equal(validLanguage(code, true), false);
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
    assert.equal(readingOf("Երևան · live 2026"), "Ереван · лив 2026");
    assert.equal(readingOf("Just a test"), "Джаст э тэст");
    const lyrics = { provider: "LRCLIB", lines: [{ text: sentence, fromSec: 3 }, { text: "123", fromSec: 7 }] };
    const displayed = addReadings(lyrics);
    assert.equal(displayed.hasReadings, true);
    assert.equal(displayed.lines[0].reading, "Айсор лав еганак э.");
    assert.equal(displayed.lines[0].fromSec, 3);
    assert.equal(displayed.lines[1], lyrics.lines[1]);
    assert.equal(lyrics.lines[0].reading, undefined, "do not mutate a catalog response");
    assert.deepEqual(normalizeUpdate({ ...track, lyrics: displayed }).lines, displayed.lines);
    const plain = { lines: [{ text: "Проверка", fromSec: 0 }] };
    assert.equal(addReadings(plain), plain);
});

test("offline pronunciation follows scripts, keeps exact cues and never overwrites supplied readings", () => {
    for (const [original, reading] of [
        ["Hello, world!", "Хэллоу, уорлд!"], ["Night", "Найт"], ["Hello, мир!", "Хэллоу, мир!"],
        ["Hola mundo", "Ола мундо"], ["Bonjour le monde", "Бонжур лё монд"], ["Ciao mondo", "Чао мондо"],
        ["안녕하세요", "аннёнхасеё"], ["你好", "ни хао"], ["こんにちは", "коннитива"],
        ["नमस्ते", "намасте"], ["مرحبا", "мархаба"], ["שלום", "шалом"], ["ქართული", "картули"],
        ["山と海", "яматоуми"], ["Xin chào", "Син чао"], ["Γεια σου", "Я су"], ["Привіт", "Привит"],
        ["123… 🎧", ""], ["Обычный текст", ""],
    ]) assert.equal(readingOf(original), reading, original);
    assert.equal(readingOf("勉強", "ja-Kana"), "бэнкё");
    assert.equal(readingOf("Dobro veče", "sr_latn"), "Добро вече");
    const untimed = addReadings({ text: "Hello\nПривет" });
    assert.equal(untimed.untimed, true);
    assert.equal(untimed.text, "Hello\nПривет");
    assert.deepEqual(untimed.lines, [{ text: "Hello", reading: "Хэллоу" }, { text: "Привет" }]);
    const source = { lines: [
        { text: "Hello", fromSec: 3, words: [{ text: "Hello", fromSec: 3, toSec: 4 }] },
        { text: "Тест", fromSec: 6 }, { text: "Hello", fromSec: 10 },
        { text: "Read", fromSec: 14, reading: "Рид" },
    ] };
    const display = addReadings(source);
    assert.equal(display.lines[0].words, source.lines[0].words);
    assert.equal(display.lines[1], source.lines[1]);
    assert.equal(display.lines[3], source.lines[3]);
    assert.equal(source.lines[0].reading, undefined);
    const rows = normalizeUpdate({ ...track, lyrics: display }).lines;
    assert.deepEqual(rows.map(row => row.reading), ["Хэллоу", undefined, "Хэллоу", "Рид"]);
    assert.deepEqual(rows.map(row => row.fromSec), [3, 6, 10, 14]);
});

test("Armenian timestamps align across spellings without transferring wrong-language scans", () => {
    assert.equal(languageOf("Сегодня"), "ru");
    assert.equal(languageOf("Город"), "ru");
    assert.equal(languageOf("Test phrase"), "en");
    assert.equal(languageOf("こんにちは"), "ja");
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

test("late native lyrics supersede an automatic transcription and keep the original readings", async t => {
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
    assert.equal(jobs[0].request.detect, true);
    lookup.chooseLanguage("hy");
    assert.equal(jobs[0].report(words("a delayed result"), 0, 8, 30, "en"), false);
    jobs[0].resolve(true);
    await flush();
    assert.equal(jobs[1].request.language, "hy");
    assert.equal("detect" in jobs[1].request, false);
    assert.equal(jobs[1].request.verify, true);
    assert.equal(jobs[1].report(words(sentence), 0, 8, 57, "hy", words(sentence)), true);
    await flush();
    assert.ok(display?.partial, "verified words appear immediately");
    const last = words("Սա մեր երկրորդ օրինակն է։");
    assert.equal(jobs[1].report(last, 6, 8, 100, "hy", last), true);
    await flush();
    assert.ok(display?.partial, "100% without decoder success stays a partial preview");
    assert.ok(wallpaper.every(frame => !frame.lyrics || frame.lyrics.partial));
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
    assert.equal(wallpaper.findLast(data => data.lyrics).lyrics, display);
    assert.deepEqual(display.lines[0], { text: "Երևան", fromSec: 9, reading: "Ереван" });
    assert.equal(lookup, null);
    settings({ wallpaper: false, externalLyrics: false });
});
