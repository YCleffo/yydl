"use strict";

// Optional Windows integration test. Run with Electron. The test owns its
// protocol and profile and uses only locally synthesized speech.
const { app, BrowserWindow, ipcMain, protocol } = require("electron");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createRecognizer } = require("../mod/lyrics-recognizer");
const { bundleDesktopEntry } = require("../../scripts/build-desktop-mod");
const { speech, phrases } = require("../../scripts/benchmark-lyrics");
const root = path.resolve(__dirname, "../..");
const out = path.join(root, ".cache/verification/lyrics");
fs.mkdirSync(out, { recursive: true });
app.setPath("userData", path.join(out, "profile"));
protocol.registerSchemesAsPrivileged([{ scheme: "music-application", privileges: { standard: true, secure: true } }]);
const bundle = process.argv.find(v => v.startsWith("--bundle="))?.slice(9);
const modDir = bundle && path.resolve(bundle);
const models = modDir ? path.join(modDir, "tinyasr.asar") : path.join(root, "models/tinyasr");
const recognizer = createRecognizer({ modDir });

async function until(test) {
    const deadline = Date.now() + 20000;
    while (!test()) {
        assert.ok(Date.now() < deadline, "Timed out waiting for " + test);
        await delay(50);
    }
}

function encode(samples) {
    return execFileSync("ffmpeg", ["-v", "error", "-f", "f32le", "-ar", "16000", "-ac", "1",
        "-i", "-", "-ar", "44100", "-ac", "2", "-f", "mp3", "-"], { input: samples, windowsHide: true });
}

// Repeatable bass-heavy interference, at the same RMS as the voice (0 dB SNR).
function interference(voice) {
    let seed = 13345, low = 0, mid = 0;
    function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2147483648 - 1;
    }
    const noise = voice.map(() => {
        low = .964 * low + .036 * random();
        mid = .85 * mid + .15 * random();
        return low * 1.4 + mid * .5 + random() * .03;
    });
    const energy = signal => signal.reduce((sum, value) => sum + value * value, 0);
    const gain = Math.sqrt(energy(voice) / energy(noise));
    return noise.map(value => value * gain);
}

// Exercise the real Web Audio tap without sending anything to the speakers.
async function playback(input, lines, frequency, speed, trace, intro = 0) {
    const ctx = new globalThis.AudioContext({ sampleRate: frequency });
    const audio = new globalThis.Audio();
    const source = audio.__appYaSourceNode = ctx.createMediaElementSource(audio);
    const output = ctx.createGain(), silence = ctx.createGain();
    output.gain.value = .75;
    silence.gain.value = 0;
    source.connect(output).connect(silence).connect(ctx.destination);
    globalThis.appYaEqualizer = { getPlaybackOutput: () => output };
    const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(input)], { type: "audio/mpeg" }));
    try {
        await ctx.resume();
        await new Promise((resolve, reject) => {
            audio.onloadedmetadata = resolve;
            audio.onerror = () => reject(new Error("Cannot decode the local speech fixture"));
            audio.src = url;
        });
        const { createTiming, createSampler } = globalThis.appYaLyricTiming;
        const track = { id: "4", title: "Тест", artist: "Студия", duration: audio.duration };
        const target = lines.length ? createTiming(track, { estimated: true,
            lines: lines.map((text, i) => ({ text, fromSec: i * track.duration / lines.length })) }) : null;
        const draft = globalThis.appYaLocalLyrics.createTranscript(track);
        if (target) draft.align(target);
        const frames = [], markTimes = new Map();
        if (trace) {
            const match = draft.match.bind(draft);
            draft.match = (words, start, len, language, partial) => {
                match(words, start, len, language, partial);
                frames.push({ words, start, len, language, partial, last: draft.value?.lines.at(-1) });
            };
        }
        let windows = 0, rewinds = 0, firstWindow, firstLineMs, firstMarkMs, waitingForVoice = false;
        const bridge = {
            warmLyrics: language => globalThis.appYaDesktop.warmLyrics(language),
            recognizeLyrics(frame) {
                if (frame) { windows++; firstWindow ??= frame.pcm.byteLength / 64000; }
                return globalThis.appYaDesktop.recognizeLyrics(frame);
            },
        };
        const sample = createSampler(bridge, () => {
            if (draft.value?.lines.length) firstLineMs ??= Math.round(performance.now() - start);
            if (!target) return;
            if (target.marks.length) firstMarkMs ??= Math.round(performance.now() - start);
            for (const [index, time, , end] of target.marks) {
                if (!markTimes.has(index) && end > time) markTimes.set(index, Math.round(1000 * (audio.currentTime - end)));
            }
        });
        // The listener must preserve an existing user-selected rate without
        // ever starting a separate player or changing the output gain.
        audio.playbackRate = speed;
        audio.preservesPitch = speed === 1;
        audio.onseeking = () => { rewinds++; };
        const start = performance.now();
        await audio.play();
        while (!audio.ended) {
            if (performance.now() - start > 45000 + intro * 1000) throw new Error("Playback did not finish");
            sample({ ...track, speed: audio.playbackRate, playing: !audio.paused, position: audio.currentTime }, audio, draft);
            await new Promise(resolve => setTimeout(resolve, 125));
            if (audio.currentTime < intro && draft.speech === false) waitingForVoice = true;
            if (!target && (firstLineMs || audio.currentTime >= intro + 10)) break;
        }
        if (target) await sample.finish();
        sample();
        const text = value => value.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\d ]/gu, "");
        const drafts = draft.value?.lines || [];
        const delays = [...markTimes.values()].sort((a,b) => a - b);
        return { frequency, speed, windows, rewinds, firstWindow, firstLineMs,
            checked: Math.round(draft.checked * 10) / 10,
            trace: trace ? { track, frames, drafts } : undefined,
            elapsed: Math.round(performance.now() - start), lines: draft.value?.lines.length,
            ...(target ? { firstMarkMs, medianMsAfterPhrase: delays[Math.floor(delays.length / 2)], matched: target.marks.length,
                exact: lines.filter(line => drafts.some(row => text(row.text) === text(line))).length }
                : { intro, waitingForVoice, first: text(drafts[0]?.text || ""), onset: drafts[0]?.fromSec, language: draft.detected }),
            untouched: audio.playbackRate === speed && audio.preservesPitch === (speed === 1) && output.gain.value === .75 };
    } finally {
        audio.pause();
        await ctx.close();
        URL.revokeObjectURL(url);
        delete globalThis.appYaEqualizer;
    }
}

app.whenReady().then(async () => {
    const intro = process.argv.includes("--intro") ? 18 : 0;
    const voice = speech();
    const samples = new Float32Array(voice.length + intro * 16000);
    samples.set(voice, intro * 16000);
    const duration = samples.length / 16000;
    const mp3 = encode(samples);
    const preload = path.join(out, "preload.js");
    fs.writeFileSync(preload, modDir ? fs.readFileSync(path.join(modDir, "preload.js")) : bundleDesktopEntry("preload.js"));
    protocol.handle("music-application", () => new Response('<div class="PlayerBarDesktop_root__fixture"></div>', {
        headers: { "content-type": "text/html;charset=utf-8", "content-security-policy": "default-src 'none'; media-src blob:" },
    }));
    const events = [], reads = [], searches = [], errors = [];
    let frames = 0, firstLineMs;
    ipcMain.handle("appya:settings:get", () => ({ wallpaper: true, externalLyrics: true, lyricsAnalysis: true }));
    ipcMain.handle("appya:wallpaper:screens", () => [{ view: "player", lyrics: true }]);
    ipcMain.on("appya:wallpaper:state", (_, data) => events.push(data));
    ipcMain.handle("appya:lyrics:lookup", (_, query) => {
        searches.push(query.title);
        // A repeat near the estimated position must not steal the opening.
        if (!intro) return null;
        const lines = phrases.map((text, i) => ({ text: i === 2 ? phrases[0] : text,
            fromSec: i < 3 ? 9 * i : 18 + (i - 2) * 3 }));
        return { provider: "LRCLIB", estimated: true, untimed: true, lines };
    });
    ipcMain.handle("appya:lyrics:audio", (_, id) => {
        reads.push(id);
        return id === "2" ? Uint8Array.from(mp3).buffer : null;
    });
    ipcMain.handle("appya:lyrics:recognize", async (_, frame, warm) => {
        const words = await recognizer.run(models, frame, warm);
        if (frame && (Array.isArray(words) || Array.isArray(words?.words))) {
            frames++;
            if ((words.words || words).length >= 3) firstLineMs ??= Math.round(performance.now() - start);
        }
        return words;
    });
    const win = new BrowserWindow({ show: false, skipTaskbar: true,
        webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true,
            offscreen: true, backgroundThrottling: false } });
    const wc = win.webContents;
    wc.on("preload-error", (_event, _file, error) => errors.push(error.message));
    wc.on("console-message", event => {
        if (event.level === "error") errors.push(event.message);
        if (event.level !== "info") console.error(event.level, event.message);
    });
    await win.loadURL("music-application://desktop/");
    assert.deepEqual(errors, []);
    assert.equal(await wc.executeJavaScript('typeof globalThis.appYaDesktop?.analyzeLyricsAudio'), "function");
    assert.equal(await wc.executeJavaScript('typeof appYaDesktop.readLyricsAudio'), "undefined");
    const data = [1, 2, 3].map(id => ({
        id, title: "Тест " + id, artists: [{ name: "Студия" }], durationMs: duration * 1000, isLyricsAvailable: id !== 2,
    }));
    await wc.executeJavaScript([
        "const data = " + JSON.stringify(data),
        "const queue = { index: { value: 0 }, order: { value: [0,2,1] }, entityList: { value: [0,2,1].map(i => ({ entity: { data: { meta: data[i] } } })) } }",
        "const model = { isRootModel: true, sonataState: { isPlaying: true, duration: " + duration + ", entityMeta: data[0] } }",
        "model.fullscreenPlayer = { syncLyrics: { currentTrackId: 1, isResolved: true, lines: [{text:'Встроенный текст',fromSec:0}] } }",
        "document.querySelector('div').__reactFiber$test = {memoizedProps: {value: model}, return: {memoizedProps: {value: {state: {queueState: queue}}}}}",
        "void 0",
    ].join(";\n"));
    const { buildDesktopUI } = await import("../../scripts/build-ui.mjs");
    const ui = await buildDesktopUI();
    await wc.executeJavaScript(ui.factory + "\n;void 0");
    const start = performance.now();
    for (const script of ["js/sites/yandex/download-common", "js/sites/yandex/player-dom", "desktop/mod/lyrics-text",
        "desktop/mod/lyrics-local", "desktop/mod/lyrics-timing",
        "desktop/mod/lyrics-panel", "desktop/mod/wallpaper-player"])
        await wc.executeJavaScript(fs.readFileSync(path.join(root, script + ".js"), "utf8") + "\n;void 0")
            .catch(error => { throw Error(script + " " + error); });
    await until(() => frames === 2 || errors.length);
    assert.deepEqual(errors, []);
    const elapsed = Math.round(performance.now() - start);
    console.log("Recognizer", recognizer.backend);
    if (modDir) assert.equal(recognizer.backend, "native");
    assert.ok(!events.some(value => value?.lyrics?.draft));
    await wc.executeJavaScript("queue.index.value = 1; model.sonataState.entityMeta = data[1]; void 0");
    if (intro) {
        await until(() => events.some(value => value?.id === "2" && value.lyrics?.adjusted === "voice"));
        const song = events.find(value => value?.id === "2" && value.lyrics)?.lyrics;
        const { introTime, lyricIndex } = require("../mod/wallpaper-view");
        const first = song.lines[0].fromSec;
        assert.ok(first >= intro - .25 && first < intro + 1, JSON.stringify(song));
        assert.equal(song.untimed, false);
        assert.equal(introTime(song.lines, 15), "0:04");
        assert.equal(lyricIndex(song.lines, 15, duration), -1);
        assert.equal(lyricIndex(song.lines, first, duration), 0);
        assert.deepEqual(reads, ["2"]);
        assert.ok(elapsed < 10000);
        console.log("Intro passed", { seconds: duration, elapsed, first, countdown: introTime(song.lines, 15), frames });
        recognizer.close();
        app.exit(0);
        return;
    }
    const draft = () => events.find(value => value?.id === "2" && value.lyrics?.draft)?.lyrics;
    await until(draft);
    assert.ok(firstLineMs < 10000);
    assert.ok(draft().lines.length >= 4 && draft().lines.length < phrases.length);
    assert.match(draft().lines[0].text, /первое/i);
    assert.ok(draft().lines.at(-1).fromSec < 14);
    assert.deepEqual(searches, ["Тест 2"]);
    assert.deepEqual(reads, ["2"]);
    assert.equal(frames, 2);
    assert.equal(await wc.executeJavaScript("document.querySelectorAll('audio,video').length"), 0);
    console.log("Queue passed", { seconds: duration, firstLineMs, elapsed, frames, lines: draft().lines.length });
    await wc.executeJavaScript("model.sonataState.position = 10; void 0");
    await until(() => events.some(value => value?.id === "2" && value.lyrics?.lines?.at(-1)?.fromSec >= 23));
    const extended = events.findLast(value => value?.id === "2" && value.lyrics)?.lyrics;
    assert.match(extended.lines.at(-1).text, /последняя/i);
    assert.equal(extended.lines.length, phrases.length);
    assert.deepEqual(reads, ["2"], "a rolling preview must reuse the isolated decoder");
    console.log("Extended on playback", { frames, lines: extended.lines.length });
    for (const lead of [0, 20]) {
        if (!process.argv.includes(lead ? "--lead-in" : "--noise")) continue;
        recognizer.close();
        const noise = interference(voice);
        const signal = new Float32Array(voice.length + lead * 16000);
        signal.set(voice, lead * 16000);
        const mixed = encode(signal.map((x, i) => x + noise[i % noise.length]));
        // No lyrics, reference words or timing supplied to the renderer.
        const args = [mixed.toString("base64"), [], 48000, 1, true, lead];
        const result = await wc.executeJavaScript("(" + playback + ")(..." + JSON.stringify(args) + ")", true);
        fs.writeFileSync(path.join(out, lead ? "stream-lead.json" : "stream-noise.json"), JSON.stringify(result.trace));
        delete result.trace;
        console.log("Noisy speech", result);
        if (modDir) assert.equal(recognizer.backend, "native");
        assert.equal(result.language, "ru");
        assert.equal(result.first, phrases[0].toLowerCase());
        assert.ok(result.firstLineMs >= lead * 1000 && result.firstLineMs < lead * 1000 + 6000);
        assert.ok(result.untouched && !result.rewinds);
        if (lead) {
            assert.ok(result.waitingForVoice && result.onset > lead - .25 && result.onset < lead + 1);
            continue;
        }
        for (const seconds of [2, 3.25, 5, 8]) {
            const input = { language: "ru", detect: true, pcm: noise.slice(0, seconds * 16000).buffer };
            const response = await recognizer.run(models, input);
            assert.equal(response.language, null);
            assert.deepEqual(response.words, []);
        }
        console.log("Noise without voice passed");
    }
    if (process.argv.includes("--playback")) {
        recognizer.close(); // First playback includes initialization, second reuses the loaded model.
        for (const [frequency, speed] of [[48000, 1], [44100, 1]]) {
            const args = [mp3.toString("base64"), phrases, frequency, speed, process.argv.includes("--trace")];
            const result = await wc.executeJavaScript("(" + playback + ")(..." + JSON.stringify(args) + ")", true);
            if (result.trace) fs.writeFileSync(path.join(out, "stream-" + frequency + ".json"), JSON.stringify(result.trace));
            delete result.trace;
            console.log("Playback", result);
            if (modDir) assert.equal(recognizer.backend, "native");
            assert.equal(result.speed, speed);
            assert.equal(result.matched, phrases.length);
            assert.ok(result.checked > duration - 1 && result.checked <= duration + .1);
            assert.ok(result.exact >= phrases.length - 1, "overlap should not duplicate words or retain incomplete guesses");
            assert.equal(result.rewinds, 0);
            assert.ok(result.untouched);
            assert.ok(result.firstLineMs < 10000 && result.firstMarkMs < 10000, "the first line and timing are streamed during playback");
            if (speed === 1) assert.ok(result.firstWindow < 2.6);
        }
    }
    recognizer.close();
    app.exit(0);
}).catch(error => { console.error(error); recognizer.close(); app.exit(1); });
