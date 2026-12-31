"use strict";

// Optional Windows integration test. Run with Electron. The test owns its
// protocol and profile and uses only locally synthesized speech.
const { app, BrowserWindow, ipcMain, protocol } = require("electron");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createInstalledRecognizer, createRecognizer } = require("../mod/lyrics-recognizer");
const { createModelCache } = require("../mod/lyrics-cache");
const { bundleDesktopEntry, bundleLyricsLanguages } = require("../../scripts/build-desktop-mod");
const { speech, phrases } = require("../../scripts/benchmark-lyrics");
const root = path.resolve(__dirname, "../..");
const out = path.join(root, ".cache/verification/lyrics");
fs.mkdirSync(out, { recursive: true });
app.setPath("userData", path.join(out, "profile"));
protocol.registerSchemesAsPrivileged([{ scheme: "music-application", privileges: { standard: true, secure: true } }]);
const bundle = process.argv.find(v => v.startsWith("--bundle="))?.slice(9);
const modDir = bundle && path.resolve(bundle);
const models = path.join(root, "models/tinyasr");
// No network. Exercise the installed cache logic with the same pinned bytes
// supplied by the developer's test directory, or reuse an offline archive.
const recognizer = modDir ? createInstalledRecognizer({ modDir, cache: createModelCache(modDir, {
    fetchFile: async url => ({ ok: true, body: fs.createReadStream(path.join(models, path.basename(url))) }),
}) }) : createRecognizer();
const recognize = (frame, warm) => modDir ? recognizer.run(frame, warm) : recognizer.run(models, frame, warm);

async function until(test) {
    const deadline = Date.now() + 45000;
    while (!await test()) {
        assert.ok(Date.now() < deadline, "Timed out waiting for " + test);
        await delay(50);
    }
}

// A real media element with a silent output, a misleading title and no
// reference text. Capture the player's state at resume, before the fade.
async function checkStart(wc, input, events) {
    const setup = async bytes => {
        const audio = new globalThis.Audio();
        const context = new globalThis.AudioContext();
        const silence = context.createGain();
        silence.gain.value = 0;
        context.createMediaElementSource(audio).connect(silence).connect(context.destination);
        await context.resume();
        const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(bytes)], { type: "audio/mpeg" }));
        audio.volume = .58;
        const starts = [], stops = [];
        await new Promise((resolve, reject) => {
            audio.onloadedmetadata = resolve;
            audio.onerror = () => reject(new Error("Failed to decode synthetic speech"));
            audio.src = url;
        });
        globalThis.document.body.append(audio);
        audio.onplay = () => starts.push({ muted: audio.muted, volume: audio.volume, position: audio.currentTime,
            ready: !!globalThis.startDraft?.scanned, lines: globalThis.startDraft?.value?.lines.length });
        audio.onpause = () => stops.push(audio.currentTime);
        const state = globalThis.document.querySelector("div").__reactFiber$test.return.memoizedProps.value.state;
        state.currentMediaPlayer = { value: { currentAudioElement: { value: audio } } };
        state.queueState.index.value = -1;
        const model = globalThis.document.querySelector("div").__reactFiber$test.memoizedProps.value;
        model.sonataState.entityMeta = { id: 99, title: "Sample", artists: [{ name: "Overseas" }],
            durationMs: audio.duration * 1000 };
        model.sonataState.duration = audio.duration;
        model.sonataState.position = 0;
        globalThis.startProbe = { audio, starts, stops, context, url };
        await audio.play();
    };
    await wc.executeJavaScript("(" + setup + ")(" + JSON.stringify(input.toString("base64")) + ")", true);
    await until(() => wc.executeJavaScript("startProbe.stops.length > 0 || !!window.startDraft?.scanned"));
    await until(() => wc.executeJavaScript("!!window.startDraft?.scanned && !startProbe.audio.paused"));
    await delay(1050);
    const result = await wc.executeJavaScript(`(async () => {
        const { audio, stops, starts, context, url } = startProbe;
        const state = { stops: [...stops], starts, volume: audio.volume, rate: audio.playbackRate,
            selection: startDraft.selection, language: startDraft.detected, position: audio.currentTime };
        audio.pause();
        audio.remove();
        URL.revokeObjectURL(url);
        await context.close();
        return state;
    })()`);
    console.log("Prepare before starting", JSON.stringify(result));
    assert.equal(result.stops.length, 1);
    assert.equal(result.starts.length, 2);
    assert.ok(result.starts[0].muted && !result.starts[1].muted);
    assert.ok(result.starts[1].position < .15 && result.starts[1].volume < .03);
    assert.ok(result.starts[1].ready && result.starts[1].lines === phrases.length);
    assert.equal(result.selection, "auto");
    assert.equal(result.language, "ru");
    assert.ok(Math.abs(result.volume - .58) < .001 && result.rate === 1 && result.position > .8);
    const displayed = events.filter(value => value?.id === "99" && value.lyrics?.generated);
    assert.ok(displayed.length && displayed.every(value => value.lyrics.lines.length === phrases.length));
}

function encode(samples) {
    return execFileSync("ffmpeg", ["-v", "error", "-f", "f32le", "-ar", "16000", "-ac", "1",
        "-i", "-", "-ar", "44100", "-ac", "2", "-f", "mp3", "-"], { input: samples, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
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
async function playback(input, lines, frequency, speed, trace, intro = 0, live = false, accurate = false) {
    const ctx = new globalThis.AudioContext({ sampleRate: frequency });
    const audio = new globalThis.Audio();
    const source = audio.__appYaSourceNode = ctx.createMediaElementSource(audio);
    const output = ctx.createGain(), silence = ctx.createGain();
    output.gain.value = .75;
    silence.gain.value = 0;
    source.connect(output).connect(silence).connect(ctx.destination);
    const studio = globalThis.appYaEqualizer;
    if (!studio) globalThis.appYaEqualizer = { getPlaybackOutput: () => output };
    else {
        await studio.whenAudioReady();
        if (studio.getMeters().mode !== "worklet" || studio.getPlaybackOutput(audio)?.context !== ctx ||
            audio.__appYaSourceNode !== source) throw new Error("Studio did not preserve the passive lyrics tap");
    }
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
        if (live) {
            draft.autoListen = true;
            draft.accurate = accurate;
            await globalThis.appYaDesktop.warmLyrics(draft.language);
        }
        const frames = [], markTimes = new Map();
        if (trace) {
            const match = draft.match.bind(draft);
            draft.match = (words, start, len, language, partial, check) => {
                match(words, start, len, language, partial, check);
                frames.push({ words, start, len, language, partial });
            };
        }
        let windows = 0, rewinds = 0, firstWindow, firstLineMs, firstMarkMs, publishedAt, previewAt, previewSeconds, waitingForVoice = false;
        const bridge = {
            warmLyrics: language => globalThis.appYaDesktop.warmLyrics(language),
            recognizeLyrics(frame) {
                if (frame) { windows++; firstWindow ??= frame.pcm.byteLength / 64000; }
                return globalThis.appYaDesktop.recognizeLyrics(frame);
            },
        };
        const sample = createSampler(bridge, () => {
            if (draft.heard) firstLineMs ??= Math.round(performance.now() - start);
            if (draft.value && !live) throw Error("Live transcription was exposed");
            if (draft.preview && !previewAt) {
                previewAt = audio.currentTime;
                previewSeconds = draft.checked;
            }
            if (draft.value) publishedAt ??= audio.currentTime;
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
            if (!target && !live && (firstLineMs || audio.currentTime >= intro + 10)) break;
        }
        // A verified window can take longer than 150 ms on the WASM backend.
        // Drain the sampler before detaching the test source.
        if (target || live) await sample.finish();
        sample();
        const text = value => value.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\d ]/gu, "");
        const evidence = [];
        const published = draft.value;
        draft.align({ match: words => { evidence.push(...words); } });
        const heard = evidence.map(word => text(word.text)).join(" ");
        const delays = [...markTimes.values()].sort((a,b) => a - b);
        return { frequency, speed, windows, rewinds, firstWindow, firstLineMs,
            checked: Math.round(draft.checked * 10) / 10,
            trace: trace ? { track, frames, evidence } : undefined,
            elapsed: Math.round(performance.now() - start), published: !!published,
            ...(live && { previewAt, previewSeconds, publishedAt, lines: published?.lines.length }),
            ...(target ? { firstMarkMs, medianMsAfterPhrase: delays[Math.floor(delays.length / 2)], matched: target.marks.length,
                exact: lines.filter(line => heard.includes(text(line))).length }
                : { intro, waitingForVoice, first: heard.split(" ").slice(0, 3).join(" "), onset: evidence[0]?.start, language: draft.language }),
            untouched: audio.playbackRate === speed && audio.preservesPitch === (speed === 1) && output.gain.value === .75 };
    } finally {
        audio.pause();
        await ctx.close();
        URL.revokeObjectURL(url);
        if (!studio) delete globalThis.appYaEqualizer;
    }
}

app.whenReady().then(async () => {
    // Optional local speech benchmark. The expected onsets never enter the
    // renderer. It only receives encoded audio and plain reference lines.
    const fixture = process.argv.find(v => v.startsWith("--fixture="))?.slice(10);
    const referenceData = fixture && JSON.parse(fs.readFileSync(fixture, "utf8"));
    const intro = process.argv.includes("--intro") ? 18 : 0;
    const voice = fixture ? new Float32Array(fs.readFileSync(fixture + ".f32").buffer) : speech();
    const long = process.argv.includes("--long");
    const samples = new Float32Array(long ? 312 * 16000 : voice.length + intro * 16000);
    for (let i = intro * 16000; i < samples.length; i += voice.length)
        samples.set(voice.subarray(0, samples.length - i), i);
    const duration = samples.length / 16000;
    const blind = !!fixture && process.argv.includes("--blind");
    const timed = !!fixture && process.argv.includes("--timed");
    const reference = !blind && (!!fixture || process.argv.includes("--reference"));
    const referenceLines = referenceData?.lines || (reference ? Array.from({
        length: Math.round(phrases.length * samples.length / voice.length),
    }, (_, i) => phrases[i % phrases.length]) : null);
    const mp3 = encode(samples);
    const preload = path.join(out, "preload.js");
    fs.writeFileSync(preload, modDir ? fs.readFileSync(path.join(modDir, "preload.js")) : bundleDesktopEntry("preload.js"));
    // The isolated studio fixture also loads the local AudioWorklet module.
    // Keep the standard lyrics-only fixture locked to media and decoding.
    const studio = process.argv.includes("--studio");
    const policy = "default-src 'none'; media-src blob:; connect-src blob:" + (studio ? "; script-src blob:" : "");
    protocol.handle("music-application", () => new Response('<div class="PlayerBarDesktop_root__fixture"></div>', {
        headers: { "content-type": "text/html;charset=utf-8", "content-security-policy": policy },
    }));
    const events = [], reads = [], searches = [], errors = [];
    let frames = 0, firstLineMs, firstMarkMs, verifiedWindows = 0;
    const accurate = process.argv.includes("--accurate");
    ipcMain.handle("appya:settings:get", () => ({ wallpaper: true, externalLyrics: true, lyricsAnalysis: true,
        lyricsMode: accurate ? "accurate" : "fast" }));
    ipcMain.handle("appya:wallpaper:screens", () => [{ view: "player", lyrics: true }]);
    ipcMain.on("appya:wallpaper:state", (_, data) => events.push(data));
    ipcMain.handle("appya:lyrics:lookup", (_, query) => {
        searches.push(query.title);
        if (query.title === "Sample") return null;
        if (query.title !== "Тест 2") return { instrumental: true };
        if (timed) return {
            provider: "LRCLIB", estimated: false,
            lines: referenceLines.map((text, i) => ({ text, fromSec: referenceData.starts[i] + .8 })),
        };
        if (reference) return {
            provider: "TxTsong.ru", exactCredits: true, estimated: true, untimed: true,
            lines: require("../mod/lyrics-text").estimatedLines(referenceLines.join("\n"), duration),
        };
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
    ipcMain.handle("appya:lyrics:library", () => null);
    ipcMain.handle("appya:lyrics:prefetch", () => false);
    ipcMain.handle("appya:lyrics:choose", () => Uint8Array.from(mp3).buffer);
    ipcMain.handle("appya:lyrics:recognize", async (_, frame, warm) => {
        const words = await recognize(frame, warm);
        if (frame && (Array.isArray(words) || Array.isArray(words?.words))) {
            frames++;
            if (frame.verify) verifiedWindows++;
            if ((words.words || words).length >= 3) firstLineMs ??= Math.round(performance.now() - start);
        }
        return words;
    });
    // No pixel capture here. A hidden window keeps the real player clock
    // running without creating a separate offscreen image for every frame.
    const win = new BrowserWindow({ show: false, skipTaskbar: true,
        webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true,
            backgroundThrottling: false } });
    function complete() {
        recognizer.close();
        app.quit();
    }
    const wc = win.webContents;
    wc.on("preload-error", (_event, _file, error) => errors.push(error.message));
    wc.on("console-message", event => {
        if (event.level === "error") errors.push(event.message);
        if (event.level !== "info") console.error(event.level, event.message);
    });
    await win.loadURL("music-application://desktop/");
    // The fixture reuses its isolated profile. Measure a fresh alignment,
    // without the previous run's persisted numeric anchors.
    await wc.executeJavaScript("localStorage.removeItem('appya.lyricTimes.v1')");
    assert.deepEqual(errors, []);
    assert.equal(await wc.executeJavaScript('typeof globalThis.appYaDesktop?.analyzeLyricsAudio'), "function");
    assert.equal(await wc.executeJavaScript('typeof appYaDesktop.readLyricsAudio'), "undefined");
    const data = [1, 2, 3].map(id => ({
        id, title: "Тест " + id, artists: [{ name: "Студия" }], durationMs: duration * 1000, isLyricsAvailable: id !== 2,
        isSyncLyricsAvailable: id !== 2,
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
    await wc.executeJavaScript(await bundleLyricsLanguages() + "\n;void 0");
    await wc.executeJavaScript(ui.factory + "\n;void 0");
    if (studio) {
        const eq = modDir ? path.join(modDir, "equalizer.js") : path.join(root, "js/sites/yandex/equalizer.js");
        await wc.executeJavaScript("localStorage.removeItem('aYa_equalizer_studio_settings')");
        await wc.executeJavaScript(fs.readFileSync(eq, "utf8") + "\n;void 0");
        // A silent output with center cancellation would produce no transcript
        // at all if the recognizer accidentally tapped the post-effect bus.
        await wc.executeJavaScript(`
            appYaEqualizer.setBand(10, 6);
            appYaEqualizer.setSound("suppressVoice", true);
            appYaEqualizer.setSound("master", 0);
        `);
        console.log("Testing passive tap with studio output at zero");
    }
    await wc.executeJavaScript(require("../../scripts/reading-data").bundleReadings() + "\n;void 0");
    const start = performance.now();
    for (const script of ["js/sites/yandex/download-common", "js/sites/yandex/player-dom",
        "desktop/mod/lyrics-reading", "desktop/mod/lyrics-text",
        "desktop/mod/lyrics-local", "desktop/mod/lyrics-repeats", "desktop/mod/lyrics-marks", "desktop/mod/lyrics-timing",
        "desktop/mod/lyrics-panel", "desktop/mod/lyrics-start", "desktop/mod/wallpaper-player"]) {
        if (script.endsWith("wallpaper-player")) await wc.executeJavaScript(`
            const original = appYaLocalLyrics.createLocalAnalyzer;
            appYaLocalLyrics.createLocalAnalyzer = (...args) => {
                if (${!!fixture && process.argv.includes("--trace")}) {
                    const bridge = args[0];
                    window.reports = [];
                    args[0] = { ...bridge, analyzeLyricsAudio(request, report) {
                        return bridge.analyzeLyricsAudio(request, (...data) => {
                            if (request.id === "2" && data[0]) reports.push([request, ...data]);
                            return report(...data);
                        });
                    }};
                }
                const run = original(...args);
                return (track, target, valid, blob) => {
                    if (track.id === "2") window.nextDraft = target;
                    if (track.id === "99") window.startDraft = target;
                    return run(track, target, valid, blob);
                };
            }; void 0;
        `);
        await wc.executeJavaScript(fs.readFileSync(path.join(root, script + ".js"), "utf8") + "\n;void 0")
            .catch(error => { throw Error(script + " " + error); });
    }
    await until(async () => {
        const [finished, marks] = await wc.executeJavaScript(
            "[!!(window.nextDraft?.scanned || (!window.nextDraft?.scanToEnd && window.nextDraft?.complete)), window.nextDraft?.alignment?.marks.length]");
        if (marks) firstMarkMs ??= Math.round(performance.now() - start);
        return errors.length || finished;
    });
    assert.equal(await wc.executeJavaScript("model.sonataState.entityMeta.id"), 1);
    const checked = await wc.executeJavaScript("nextDraft.checked");
    assert.ok(Math.abs(checked - duration) < .5, "the whole queue entry must be analyzed before switching");

    assert.deepEqual(errors, []);
    const elapsed = Math.round(performance.now() - start);
    console.log("Recognizer", recognizer.backend);
    if (modDir) assert.equal(recognizer.backend, "native");
    assert.ok(!events.some(value => value?.lyrics?.draft || value?.lyrics?.generated));
    await wc.executeJavaScript("queue.index.value = 1; model.sonataState.entityMeta = data[1]; void 0");
    if (reference) {
        await until(() => events.some(value => value?.id === "2" && value.lyrics?.lines));
        const song = events.find(value => value?.id === "2" && value.lyrics?.lines).lyrics;
        const marks = await wc.executeJavaScript("nextDraft.alignment.marks");
        console.log("Reference before playback", { seconds: duration, checked, firstMarkMs, elapsed, frames,
            verifiedWindows, marked: marks.length, total: referenceLines.length });
        assert.deepEqual(song.lines.map(row => row.text), referenceLines);
        assert.ok(!song.generated && !song.draft && !song.untimed);
        assert.equal(verifiedWindows, 0);
        assert.deepEqual(reads, ["2"]);
        assert.deepEqual(searches, ["Тест 2"]);
        if (referenceData) {
            const starts = referenceData.starts;
            if (timed) {
                const drift = song.lines.map((line, i) => Math.abs(line.fromSec - starts[i]));
                console.log("Timed catalog verification", { before: .8, worst: Math.max(...drift), speed: duration * 1000 / elapsed });
                assert.ok(Math.max(...drift) < .25 && song.adjusted === "voice");
                return complete();
            }
            if (process.argv.includes("--trace")) fs.writeFileSync(path.join(out, "queue-reports.json"),
                JSON.stringify({ marks, reports: await wc.executeJavaScript("window.reports") }));
            assert.equal(starts.length, referenceLines.length);
            const deltas = marks.map(([i, time]) => Math.abs(time - starts[i])).sort((a, b) => a - b);
            console.log("Onset errors (seconds)", {
                median: deltas[Math.floor(deltas.length / 2)], max: deltas.at(-1),
                missing: starts.map((_, i) => i).filter(i => !song.lines[i].anchored),
                outliers: marks.filter(([i, time]) => Math.abs(time - starts[i]) > .5),
            });
            assert.equal(marks.length, referenceLines.length);
            assert.ok(song.lines.every(row => row.anchored) && deltas.at(-1) <= .5);
            return complete();
        }
        assert.ok(song.lines[0].fromSec < 1);
        assert.ok(firstMarkMs < 10000 && marks.length >= referenceLines.length * .95);
        // Repeated phrases must stay in their own 26.75 s cycle.
        for (const [index, time] of marks)
            assert.ok(Math.abs(time - index * voice.length / (phrases.length * 16000)) < 2.5, [index, time].toString());
        return complete();
    }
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
        return complete();
    }
    const draft = () => events.find(value => value?.id === "2" && value.lyrics?.generated)?.lyrics;
    if (blind) {
        await until(draft);
        const { lines, partial } = draft();
        const normalize = s => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N} ]+/gu, "").trim();
        const misses = referenceData.starts.map((onset, i) => {
            const same = lines.filter(row => normalize(row.text) === normalize(referenceData.lines[i]));
            return Math.min(...same.map(row => Math.abs(row.fromSec - onset)));
        });
        const deltas = misses.filter(d => d < .5).sort((a, b) => a - b);
        if (process.argv.includes("--trace")) fs.writeFileSync(path.join(out, "blind-reports.json"),
            JSON.stringify({ lines, errors: misses, reports: await wc.executeJavaScript("window.reports") }));
        console.log("No reference before playback", { duration, checked, elapsed, speed: duration * 1000 / elapsed,
            frames, verifiedWindows, partial: !!partial, lines: lines.length, expected: referenceData.starts.length,
            textAndOnset: deltas.length, median: deltas[Math.floor(deltas.length / 2)], max: deltas.at(-1) });
        assert.equal(frames, verifiedWindows);
        assert.ok(lines.every((row, i) => Number.isFinite(row.fromSec) && (!i || row.fromSec > lines[i - 1].fromSec)));
        if (process.argv.includes("--exact")) assert.equal(deltas.length, misses.length);
        else assert.ok(deltas.length >= misses.length * .9, "more than 10% of synthetic phrases changed or late");
        return complete();
    }
    assert.ok(await wc.executeJavaScript("!!nextDraft.value?.generated"), "clean synthetic recording did not pass the consistency check");
    await until(draft);
    assert.ok(firstLineMs < 10000);
    assert.match(draft().lines[0].text, /первое/i);
    assert.deepEqual(searches, ["Тест 2"]);
    assert.deepEqual(reads, ["2"]);
    assert.equal(await wc.executeJavaScript("document.querySelectorAll('audio,video').length"), 0);
    assert.ok(draft().lines.at(-1).fromSec >= duration - 5);
    if (!long) {
        assert.match(draft().lines.at(-1).text, /последняя/i);
        assert.equal(draft().lines.length, phrases.length);
    }
    console.log("Whole queue entry before playback", { seconds: duration, checked, firstEvidenceMs: firstLineMs,
        publishedAfterMs: elapsed, frames, lines: draft().lines.length });
    if (process.argv.includes("--start")) {
        await checkStart(wc, mp3, events);
        assert.deepEqual(errors, []);
        return complete();
    }
    if (process.argv.includes("--library")) {
        const exercise = async (input, seconds) => {
            const bridge = globalThis.appYaDesktop;
            const recording = Uint8Array.from(atob(input), ch => ch.charCodeAt(0));
            const blob = URL.createObjectURL(new Blob([recording], { type: "audio/mpeg" }));
            try {
                const words = [];
                const report = list => { if (list?.length) words.push(...list); return true; };
                const request = { id: "12", duration: seconds, language: "ru" };
                const local = await bridge.analyzeLyricsAudio({ ...request, blob }, report);
                const count = words.length;
                const mismatch = await bridge.chooseLyricsAudio("13", seconds + 5);
                const chosen = await bridge.chooseLyricsAudio("13", seconds);
                const ok = await bridge.analyzeLyricsAudio({ ...request, id: "13" }, report);
                return { local, speech: count > 0, mismatch, chosen, ok, same: count * 2 === words.length };
            } finally { URL.revokeObjectURL(blob); }
        };
        const result = await wc.executeJavaScript("(" + exercise + ")(..." +
            JSON.stringify([mp3.toString("base64"), duration]) + ")");
        assert.deepEqual(result, { local: true, speech: true, mismatch: "duration", chosen: "ready", ok: true, same: true });
        assert.deepEqual(reads, ["2", "12"], "a picked file is decoded once and stays in the isolated cache");
        console.log("Local player object and manual file passed");
    }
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
        assert.equal(result.published, false);
        assert.equal(result.first, phrases[0].toLowerCase());
        assert.ok(result.firstLineMs >= lead * 1000 && result.firstLineMs < lead * 1000 + 6000);
        assert.ok(result.untouched && !result.rewinds);
        if (lead) {
            assert.ok(result.waitingForVoice && result.onset > lead - .25 && result.onset < lead + 1);
            continue;
        }
        for (const seconds of [2, 3.25, 5, 8]) {
            const input = { language: "ru", pcm: noise.slice(0, seconds * 16000).buffer };
            const response = await recognize(input);
            assert.deepEqual(response, []);
        }
        console.log("Noise without voice passed");
    }
    if (process.argv.includes("--live")) {
        const args = [mp3.toString("base64"), [], 48000, 1, true, 0, true, accurate];
        const result = await wc.executeJavaScript("(" + playback + ")(..." + JSON.stringify(args) + ")", true);
        fs.writeFileSync(path.join(out, "stream-complete.json"), JSON.stringify(result.trace));
        delete result.trace;
        console.log("Live verification without a reference or a file", result);
        assert.ok(result.checked > duration - .5 && result.checked <= duration + .1);
        assert.equal(result.rewinds, 0);
        assert.ok(result.untouched);
        assert.ok(result.published && result.publishedAt >= duration - .25);
        if (duration > 26) {
            assert.ok(result.previewSeconds > 0 && result.previewSeconds < 20,
                "confirmed phrases should appear before the old 20-second threshold");
            assert.ok(result.previewAt < result.publishedAt);
        }
        assert.equal(result.lines, phrases.length);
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
            assert.equal(result.published, false);
            assert.ok(result.firstLineMs < 10000 && result.firstMarkMs < 10000, "the first reference mark arrives during playback");
            if (speed === 1) assert.ok(result.firstWindow < 2.6);
        }
    }
    complete();
}).catch(error => { console.error(error); recognizer.close(); app.exit(1); });
