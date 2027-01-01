"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createAudioAnalyzer } = require("../mod/lyrics-audio");
const { createDeepRecognizer, wav, languageFor, originalClock, decoderLimit, decoderQueue } = require("../mod/lyrics-deep");
const { mergePasses } = require("../mod/lyrics-deep-lines");

const row = (from, to, text) => ({ text, offsets: { from, to } });
const spoken = (from, to, text, p = .9) => ({ ...row(from, to, text),
    tokens: text.split(" ").map((part, i, all) => ({
        text: " " + part, p, offsets: { from: from + (to - from) * i / all.length, to: from + (to - from) * (i + 1) / all.length },
    })) });

test("a language switch keeps the original script and the corroborated second verse in order", () => {
    const opts = { title: "Studio", offset: 3, duration: 50, language: "hy", sections: [] };
    const start = spoken(0, 4000, "Այսօր լավ եղանակ է");
    const end = spoken(18000, 21000, "Վաղը տուն եմ գնում");
    const english = [spoken(4000, 8000, "Please open the door"), spoken(8000, 14000, "Now check the microphone")];
    const mix = [start, ...english, spoken(18000, 21000, "Vaghe tun em gnum")];
    const large = [start, spoken(4000, 8000, "Մոտավորապես այսպես", .52),
        spoken(8000, 18000, "աս աս աս աս աս աս աս աս աս աս", .99), end];
    const result = mergePasses(mix, mix, opts, [], large);
    assert.deepEqual(result.lines.map(l => l.text), [start, ...english, end].map(r => r.text));
    assert.deepEqual(result.lines.map(l => l.fromSec), [3, 7, 11, 21]);
    assert.ok(opts.sections.some(r => r.start <= 11 && r.end >= 20));
    assert.equal(result.lines[2].words[0].fromSec, 11);
});

test("a local language probe can fill a vocal gap on the original clock without replacing a verified boundary", () => {
    const opts = { title: "", offset: 2, duration: 60, language: "en", sections: [], vocals: [6,8,10,12,14] };
    const common = [spoken(0, 4000, "Record number one"), spoken(15000, 19000, "Record number two")];
    mergePasses(common, common, opts);
    assert.deepEqual(opts.sections.map(r => [r.start, r.end]), [[5,17]]);
    const rows = originalClock([spoken(1000, 4000, "Este es el primer ejemplo"),
        spoken(4000, 8000, "Ahora comienza otra prueba")], 1.1, 5);
    const result = mergePasses(common, common, { ...opts, sections: undefined,
        local: [{ ...opts.sections[0], language: "es", rows }] });
    assert.deepEqual(result.lines.map(l => l.fromSec), [2,6.1,9.4,17]);
    assert.equal(result.lines[2].words.at(-1).toSec, 13.8);
    assert.equal(result.lines.at(-1).text, common[1].text);
});

test("a single weak language guess cannot fill silence and ordinary repetitions remain", () => {
    const common = [spoken(0, 3000, "Ещё ещё ещё"), spoken(18000, 22000, "Следующий фрагмент")];
    const opts = { title: "", offset: 0, duration: 30, language: "ru", sections: [],
        local: [{ start: 3, end: 16, language: "en", rows: [spoken(4000, 12000, "A very uncertain guess", .2)] }] };
    const result = mergePasses(common, common, opts);
    assert.deepEqual(result.lines.map(l => l.text), common.map(r => r.text));
    assert.deepEqual(opts.sections, []);
});

test("the slower review copy and its cues share the same time base, including the intro", () => {
    const source = new Float32Array(148800);
    source[74400] = 1;
    const data = wav(source, .93);
    assert.equal(data.readUInt32LE(40), 320000);
    assert.equal(data.readInt16LE(44 + 2 * 80000), 32767);
    assert.equal(source[74400], 1);
    const slow = originalClock([row(0, 2000, "Вступление"), row(5000, 10000, "Вторая фраза")], .93);
    const result = mergePasses([], [], { title: "", offset: 3, duration: 12.3 }, slow);
    assert.deepEqual(result.lines.map(line => line.fromSec), [3, 7.65]);
    assert.equal(slow[1].offsets.to, 9300);
});

test("review replaces only a more certain reading within matching phrase boundaries", () => {
    const phrase = (from, to, text, p) => ({ ...row(from, to, text), tokens: [
        { text, p }, { text: "[BEG]", p: 1 - p }, { text: "!", p: 1 - p },
    ] });
    const opts = { offset: 0, duration: 25, title: "" };
    const mix = [phrase(0, 2000, "Начало записи", .94), phrase(2000, 6000, "Боковая створка окна", .5),
        phrase(6000, 8000, "Финал записи", .8)];
    const other = [phrase(0, 2000, "Ошибка записи", .97), phrase(2000, 4000, "Боковая", .95),
        phrase(4000, 6000, "сторона окна", .91), phrase(6200, 9600, "Чужой фрагмент", .98)];
    const next = mergePasses(mix, [], opts, other, [row(2000, 6000, "Слова без оценки")]);
    assert.deepEqual(next.lines.map(line => line.text),
        ["Начало записи", "Боковая", "сторона окна", "Финал записи"]);
    assert.deepEqual(next.lines.map(line => line.fromSec), [0, 2, 4, 6]);
    assert.equal(mix[1].text, "Боковая створка окна");
});

test("one decoder loop cannot fill a break, a pair of real short repeats can", () => {
    const mix = [row(0, 2000, "Слева"), row(18000, 19000, "Справа")];
    const repeated = [2, 5, 8].map(t => row(t * 1000, t * 1000 + 2000, "Повторение"));
    const opts = { offset: 0, duration: 20, title: "" };
    assert.equal(mergePasses(mix, [], opts, repeated).lines.length, 2);
    assert.equal(mergePasses(mix, [], opts, repeated.slice(0, 2)).lines.length, 4);
});

test("deep mix uses the original 16 kHz clock, drops credits and fills only gaps", () => {
    const result = mergePasses([
        row(0, 2000, "Первая фраза"), row(2000, 4000, "Редактор субтитров"),
        row(4000, 6000, "Третья фраза"), row(8000, 9000, "За пределами записи"),
    ], [row(100, 2100, "Спор"), row(2000, 4000, "Вторая")], { title: "", offset: 2, duration: 10 });
    assert.deepEqual(result.lines, [
        { fromSec: 2, text: "Первая фраза" }, { fromSec: 4, text: "Вторая" }, { fromSec: 6, text: "Третья фраза" },
    ]);
    assert.equal(result.generated, true);
    const bytes = wav(Float32Array.of(-2, -.5, 0, .5, 2));
    assert.equal(bytes.readUInt32LE(24), 16000);
    assert.equal(bytes.readUInt32LE(40), 10);
    assert.deepEqual(Array.from({ length: 5 }, (_, i) => bytes.readInt16LE(44 + i * 2)),
        [-32768, -16384, 0, 16384, 32767]);
});

test("deep results preserve real repeats but reject a stuck decoder and empty output", () => {
    const line = (text, i) => row(i * 1000, (i + 1) * 1000, text);
    const opts = { title: "Пример", offset: 0, duration: 90 };
    const stuck = Array.from({ length: 80 }, (_, i) => line("Повтор", i));
    assert.ok(mergePasses(stuck, [], opts).error);
    assert.ok(mergePasses([], [], opts).error);
    const rows = ["Первая часть", "Вторая часть", "Первая часть", "Вторая часть"].map(line);
    assert.deepEqual(mergePasses(rows, rows, opts).lines.map(r => r.fromSec), [0, 1, 2, 3]);
    assert.equal(languageFor({ title: "Latin" }), "auto");
    assert.equal(languageFor({ title: "Пример" }), "ru");
    assert.equal(languageFor({ language: "en", title: "Пример" }), "en");
});

test("a split pickup and refrain spelling require actual repeated evidence from the recording", () => {
    const opts = { offset: 4, duration: 65, title: "Проверка" };
    const original = row(0, 3000, "Проверки, проверки, проверки");
    const mix = [original, row(3000, 5000, "Совсем другая фраза"),
        row(8000, 11000, "Проверка, проверка, проверка"), row(20000, 23000, "Проверка, проверка, проверка")];
    const voice = [row(0, 800, "Начало"), row(800, 3100, original.text)];
    const result = mergePasses(mix, voice, opts);
    assert.deepEqual(result.lines.slice(0, 2), [
        { fromSec: 4, text: "Начало" }, { fromSec: 4.8, text: "Проверка, проверка, проверка" },
    ]);
    assert.equal(mergePasses(mix.slice(0, 2), voice, opts).lines[0].text, original.text);
});

test("manual analysis borrows decoded audio without disturbing an in-flight window", async t => {
    const original = globalThis.OfflineAudioContext;
    t.after(() => { globalThis.OfflineAudioContext = original; });
    const samples = new Float32Array(32000).fill(.5), silent = new Float32Array(32000);
    let reads = 0, complete;
    globalThis.OfflineAudioContext = class {
        decodeAudioData() {
            return { duration: 2, numberOfChannels: 2, sampleRate: 16000, getChannelData: ch => ch ? silent : samples };
        }
    };
    const request = { id: "10", title: "Test", artist: "Speaker", duration: 2, language: "ru" };
    const analyze = createAudioAnalyzer(async () => { reads++; return new ArrayBuffer(1); },
        () => new Promise(resolve => { complete = resolve; }));
    t.after(analyze.clear);
    const pending = analyze(request, () => true);
    await new Promise(resolve => setImmediate(resolve));
    const input = await analyze.deep(request, assert.fail, () => false);
    assert.equal(reads, 1);
    assert.equal(new Float32Array(input.pcm)[0], .25);
    assert.equal(new Float32Array(input.side)[0], .25);
    assert.equal(samples[0], .5);
    complete([]);
    assert.ok(await pending);
    assert.ok((await analyze.deep({ ...request, duration: 10 }, assert.fail, () => false)).error);
});

test("deep recognizer validates audio before requesting assets", async () => {
    const deep = createDeepRecognizer();
    const res = await deep.recognize({ title: "", artist: "", pcm: new ArrayBuffer(4) }, assert.fail);
    assert.ok(res.error);
    deep.close();
});

test("deep scheduling reserves memory and processor time for the player and background analysis", () => {
    assert.equal(decoderLimit(10240, 16384, 16), 5);
    assert.equal(decoderLimit(3500, 16384, 16), 1);
    assert.equal(decoderLimit(10240, 2500, 16), 1);
    assert.equal(decoderLimit(10240, 16384, 4), 2);
    assert.equal(decoderLimit(NaN, 16384, 16), 2);
});

test("parallel reviews keep their input order and a failed job releases the next slot", async () => {
    const schedule = decoderQueue(2, new AbortController().signal);
    const order = [];
    let finish;
    const pending = [
        schedule(async () => { order.push(1); return new Promise(resolve => { finish = resolve; }); }),
        schedule(async () => { order.push(2); throw Error("optional pass failed"); }).catch(() => null),
        schedule(async () => { order.push(3); finish("mix"); return "voice"; }),
    ];
    assert.deepEqual(order, [1, 2]);
    assert.deepEqual(await Promise.all(pending), ["mix", null, "voice"]);
    assert.deepEqual(order, [1, 2, 3]);
});

test("cancelling a deep run never starts queued native decoders", async () => {
    const stop = new AbortController();
    const schedule = decoderQueue(1, stop.signal);
    let release;
    const running = schedule(() => new Promise(resolve => { release = resolve; }));
    const waiting = [schedule(assert.fail), schedule(assert.fail)];
    stop.abort();
    release();
    await running;
    for (const task of waiting) await assert.rejects(task, { name: "AbortError" });
});
