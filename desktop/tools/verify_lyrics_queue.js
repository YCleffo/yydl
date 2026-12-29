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
const { buildDesktopModules } = require("../../scripts/build-desktop-mod");
const { speech, phrases } = require("../../scripts/benchmark-lyrics");
const root = path.resolve(__dirname, "../..");
const out = path.join(root, ".cache/verification/lyrics");
fs.mkdirSync(out, { recursive: true });
app.setPath("userData", path.join(out, "profile"));
protocol.registerSchemesAsPrivileged([{ scheme: "music-application", privileges: { standard: true, secure: true } }]);
const recognizer = createRecognizer();

async function until(test) {
    const deadline = Date.now() + 20000;
    while (!test()) {
        assert.ok(Date.now() < deadline, "Timed out waiting for " + test);
        await delay(50);
    }
}

// Exercise the real Web Audio tap without sending anything to the speakers.
async function playback(input, lines, frequency, fast) {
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
        const { createTiming, createSampler, createAnalysis } = globalThis.appYaLyricTiming;
        const track = { id: "4", duration: audio.duration };
        const target = createTiming(track, { lines: lines.map((text, i) => ({ text, fromSec: i * track.duration / lines.length })) });
        let windows = 0, rewinds = 0, firstWindow, speed = 1;
        const bridge = {
            recognizeLyrics(frame) {
                if (frame) { windows++; firstWindow ??= frame.pcm.byteLength / 64000; }
                return globalThis.appYaDesktop.recognizeLyrics(frame);
            },
        };
        const sample = createSampler(bridge);
        const analysis = createAnalysis(bridge, sample, {
            current: () => true,
            playing: () => !audio.paused,
            seekStart() { rewinds++; audio.currentTime = 0; },
            toggle: () => audio.paused ? audio.play() : audio.pause(),
        });
        const start = performance.now();
        if (fast) await analysis.start(track, target, true);
        else await audio.play();
        while (fast ? analysis.running : !audio.ended) {
            if (performance.now() - start > 45000) throw new Error("Playback did not finish");
            analysis.poll({ ...track, speed: audio.playbackRate, playing: !audio.paused, position: audio.currentTime }, audio, target, true);
            speed = Math.max(speed, audio.playbackRate);
            await new Promise(resolve => setTimeout(resolve, 125));
        }
        if (!fast) await sample.finish();
        return { frequency, speed, windows, rewinds, firstWindow, elapsed: Math.round(performance.now() - start),
            matched: target.marks.length, restored: audio.playbackRate === 1 && audio.preservesPitch && output.gain.value === .75 };
    } finally {
        audio.pause();
        await ctx.close();
        URL.revokeObjectURL(url);
        delete globalThis.appYaEqualizer;
    }
}

app.whenReady().then(async () => {
    const samples = speech();
    const duration = samples.length / 16000;
    const mp3 = execFileSync("ffmpeg", ["-v", "error", "-f", "f32le", "-ar", "16000", "-ac", "1",
        "-i", "-", "-ar", "44100", "-ac", "2", "-f", "mp3", "-"], { input: samples, windowsHide: true });
    const preload = path.join(out, "preload.js");
    fs.writeFileSync(preload, buildDesktopModules()["preload.js"]);
    protocol.handle("music-application", () => new Response('<div class="PlayerBarDesktop_root__fixture"></div>', {
        headers: { "content-type": "text/html;charset=utf-8", "content-security-policy": "default-src 'none'; media-src blob:" },
    }));
    const events = [], reads = [], searches = [], errors = [];
    let frames = 0;
    ipcMain.handle("appya:settings:get", () => ({ wallpaper: true, externalLyrics: true, lyricsAnalysis: true }));
    ipcMain.handle("appya:wallpaper:screens", () => [{ view: "player", lyrics: true }]);
    ipcMain.on("appya:wallpaper:state", (_, data) => events.push(data));
    ipcMain.handle("appya:lyrics:lookup", (_, query) => { searches.push(query.title); return null; });
    ipcMain.handle("appya:lyrics:audio", (_, id) => {
        reads.push(id);
        return id === "2" ? Uint8Array.from(mp3).buffer : null;
    });
    ipcMain.handle("appya:lyrics:recognize", async (_, frame) => {
        const words = await recognizer.run(path.join(root, "models/tinyasr"), frame);
        if (frame && Array.isArray(words)) frames++;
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
    const start = performance.now();
    for (const script of ["js/sites/yandex/download-common", "js/sites/yandex/player-dom", "desktop/mod/lyrics-local", "desktop/mod/lyrics-timing",
        "desktop/mod/lyrics-panel", "desktop/mod/wallpaper-player"])
        await wc.executeJavaScript(fs.readFileSync(path.join(root, script + ".js"), "utf8")).catch(error => { throw Error(script + " " + error); });
    await until(() => frames === 5 || errors.length);
    assert.deepEqual(errors, []);
    const elapsed = Math.round(performance.now() - start);
    assert.ok(!events.some(value => value?.lyrics?.draft));
    await wc.executeJavaScript("queue.index.value = 1; model.sonataState.entityMeta = data[1]; void 0");
    const draft = () => events.find(value => value?.id === "2" && value.lyrics?.draft)?.lyrics;
    await until(draft);
    assert.equal(draft().lines.length, phrases.length);
    assert.match(draft().lines[0].text, /первое/i);
    assert.match(draft().lines.at(-1).text, /последняя/i);
    assert.deepEqual(searches, ["Тест 2"]);
    assert.deepEqual(reads, ["2"]);
    assert.equal(frames, 5);
    assert.equal(await wc.executeJavaScript("document.querySelectorAll('audio,video').length"), 0);
    console.log("Queue passed", { seconds: duration, elapsed, frames, lines: draft().lines.length });
    if (process.argv.includes("--playback")) {
        for (const [frequency, speed] of [[48000, 3], [44100, 2.5], [48000, 1]]) {
            const args = [mp3.toString("base64"), phrases, frequency, speed !== 1];
            const result = await wc.executeJavaScript("(" + playback + ")(..." + JSON.stringify(args) + ")", true);
            console.log("Playback", result);
            assert.equal(result.speed, speed);
            assert.equal(result.matched, phrases.length);
            assert.equal(result.rewinds, speed === 1 ? 0 : 2);
            assert.ok(result.restored);
            if (speed === 1) assert.ok(result.firstWindow < 2.6);
        }
    }
    recognizer.close();
    app.exit(0);
}).catch(error => { console.error(error); recognizer.close(); app.exit(1); });
