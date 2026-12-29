"use strict";

// Generate the fixture with Windows' Russian desktop voice, no external audio.
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmdirSync, unlinkSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createTiming } = require("../desktop/mod/lyrics-timing");
const { createRecognizer } = require("../desktop/mod/lyrics-recognizer");
const { createTranscript } = require("../desktop/mod/lyrics-local");
const { analyzeBuffer } = require("../desktop/mod/lyrics-audio");
const phrases = [
    "Первое тестовое предложение", "Вторая тестовая фраза", "Новый учебный пример",
    "Четвёртая учебная строка", "Утром открыли большое окно", "Завтра будет хорошая погода",
    "Сейчас проверяем скорость работы", "После обеда начались занятия", "Последняя фраза для проверки",
];

function speech() {
    const dir = mkdtempSync(path.join(tmpdir(), "appya-speech-"));
    const file = path.join(dir, "test.wav");
    try {
        const code = [
            '$ErrorActionPreference = "Stop"',
            '$ProgressPreference = "SilentlyContinue"',
            "Add-Type -AssemblyName System.Speech",
            "$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer",
            '$voice.SelectVoice("Microsoft Irina Desktop")',
            "$voice.SetOutputToWaveFile($env:APPLYRICS_FIXTURE)",
            ...phrases.map(text => '$voice.Speak("' + text + '.")'),
            "$voice.Dispose()",
        ].join("\n");
        execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(code, "utf16le").toString("base64")],
            { windowsHide: true, env: { ...process.env, APPLYRICS_FIXTURE: file } });
        const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
            { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
        return new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
    } finally {
        if (existsSync(file)) unlinkSync(file);
        rmdirSync(dir);
    }
}

function matchBenchmark(count, create, renderEach) {
    const lines = Array.from({ length: count }, (_, i) => ({ text: "Фраза" + i + " для проверки", fromSec: 3 * i }));
    const windows = lines.map(({ text }) => text.split(" ").map((word, i) => ({ text: word, start: .1 + .4 * i })));
    const t = create({ duration: count * 3 }, { lines });
    const start = performance.now();
    windows.forEach((words, i) => {
        t.match(words, 3 * i, 5);
        if (renderEach) assert.equal(t.value.lines.length, count);
    });
    assert.equal(t.marks.length, count);
    assert.equal(t.value.lines.length, count);
    return performance.now() - start;
}

function median(values) {
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

async function main() {
    const option = name => process.argv.find(arg => arg.startsWith("--" + name + "="))?.slice(name.length + 3);
    const reference = option("baseline");
    const previous = reference && require(path.resolve(reference)).createTiming;
    const runs = Number(option("runs") || 1);
    assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 25);
    for (const [label, create] of [["current", createTiming], ["previous", previous]]) {
        if (!create) continue;
        matchBenchmark(100, create, true);
        for (const renderEach of [false, true]) {
            const results = Array.from({ length: 7 }, () => matchBenchmark(1000, create, renderEach));
            console.log(label, "1000 lines", renderEach ? "read every window" : "read at end", "median ms", median(results).toFixed(2));
        }
    }
    if (process.argv.includes("--match-only")) return;
    const samples = speech();
    const track = { id: "1", title: "Тест", artist: "Студия", duration: samples.length / 16000 };
    const lyrics = { lines: phrases.map((text, i) => ({ text, fromSec: i * track.duration / phrases.length })) };
    const model = path.resolve(__dirname, "../models/tinyasr");
    const bundle = option("bundle");
    const recognizer = createRecognizer({
        modDir: bundle && path.resolve(bundle),
        executable: process.argv.includes("--wasm") ? null : undefined,
    });
    const frame = data => recognizer.run(model, data);
    const audio = { numberOfChannels: 1, sampleRate: 16000, getChannelData: () => samples };
    try {
        const start = performance.now();
        assert.ok(await recognizer.run(model, null, "ru"));
        const ready = performance.now();
        const currentTimes = [], previousTimes = [];
        async function currentPass() {
            const timing = createTiming(track, lyrics);
            const draft = createTranscript(track);
            draft.align(timing);
            const begin = performance.now();
            await analyzeBuffer(audio, timing.language, frame, (words, origin, length) => {
                draft.match(words, origin, length);
                return true;
            });
            currentTimes.push(Math.round(performance.now() - begin));
            assert.equal(timing.marks.length, phrases.length);
            assert.equal(draft.value, null, "only timing is produced for an existing text");
        }
        async function previousPass() {
            const baseline = (previous || createTiming)(track, lyrics);
            const begin = performance.now();
            for (let i = 0; i < samples.length; i += 32000) {
                const pcm = samples.slice(i, i + 80000);
                const duration = pcm.length / 16000; // The worker takes ownership of the buffer.
                baseline.match(await frame({ language: "ru", pcm: pcm.buffer }), i / 16000, duration);
                if (i + 80000 >= samples.length) break;
            }
            previousTimes.push(Math.round(performance.now() - begin));
            assert.equal(baseline.marks.length, phrases.length);
        }
        for (let i = 0; i < runs; i++) {
            for (const pass of i % 2 ? [previousPass, currentPass] : [currentPass, previousPass]) await pass();
        }
        if (bundle && !process.argv.includes("--wasm")) assert.equal(recognizer.backend, "native");
        console.log({ backend: recognizer.backend, seconds: track.duration, loadMs: Math.round(ready - start), currentTimes, previousTimes,
            decodeMs: median(currentTimes), previousWindowsMs: median(previousTimes),
            speedup: (median(previousTimes) / median(currentTimes)).toFixed(2), matchedPerRun: phrases.length });
    } finally { recognizer.close(); }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { speech, phrases };
