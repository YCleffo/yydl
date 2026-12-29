"use strict";

// Decompression, verification and recognition stay off the player and audio threads.
// Electron exposes the packaged model as a read-only ASAR directory.
const { parentPort, workerData } = require("node:worker_threads");
const { existsSync, readFileSync, statSync } = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { gunzipSync } = require("node:zlib");

const { createNative } = require("./lyrics-native");
const { createWasm } = require("./lyrics-wasm");
const { folder, models, assets, executable, warm } = workerData;
function checked(name) {
    const [size, hash] = assets[name];
    const file = path.join(folder, name);
    if (statSync(file).size !== size) throw Error("Unexpected TinyASR file size");
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Unexpected TinyASR file");
    return name.endsWith(".gz") ? gunzipSync(bytes, { maxOutputLength: 48 * 1024 * 1024 }) : bytes;
}

let engine;

function supported(candidate, hint) {
    if (!candidate || !Object.hasOwn(models, candidate.language)) return false;
    // Latin credits alone cannot establish that the vocals are in English.
    return candidate.language === hint && hint !== "en"
        ? candidate.score >= .55 : candidate.score >= .70 && candidate.count >= 32000;
}

// A second, bass-reduced view can expose the voice in a dense mix. Only
// filter the private 16 kHz analysis buffer. Leave the playback graph alone.
function highPass(input) {
    const output = new Float32Array(input.length);
    let previous = 0, y = 0;
    for (let i = 0; i < input.length; i++) {
        y = .7 * (y + input[i] - previous);
        previous = input[i];
        output[i] = y;
    }
    return output;
}

async function processFrame({ samples, language, detect }) {
    let filtered;
    if (detect) {
        const primary = await engine.detect(samples);
        let candidate = primary;
        if (!supported(primary, language) && !(primary?.score >= .70)) {
            filtered = highPass(samples);
            candidate = await engine.detect(filtered);
        }
        if (!supported(candidate, language)) return { words: [], language: null, speech: !!(primary || candidate) };
        language = candidate.language;
    }
    await engine.load(models[language]);
    let words = await engine.recognize(samples, language);
    if (!words.length && filtered) words = await engine.recognize(filtered, language);
    return detect ? { language, words, speech: true } : words;
}

function fallback() {
    engine?.close?.();
    engine = createWasm(checked);
}

async function start() {
    if (executable && existsSync(executable)) {
        try { engine = await createNative(executable, checked); }
        catch { /* Some Windows policies block child processes. */ }
    }
    if (!engine) fallback();
    if (warm && models[warm]) {
        try { await engine.load(models[warm]); }
        catch {
            if (engine.backend !== "native") throw Error("Cannot load decoder");
            fallback();
            await engine.load(models[warm]);
        }
    }
    parentPort.on("message", async frame => {
        let result;
        try { result = await processFrame(frame); }
        catch {
            if (engine.backend !== "native") return parentPort.postMessage(null);
            // Retry this same frame once, without asking for a replay.
            fallback();
            result = await processFrame(frame);
        }
        parentPort.postMessage({ backend: engine.backend, result });
    });
    parentPort.postMessage(engine.backend);
}

start();
