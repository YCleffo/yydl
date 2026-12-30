"use strict";

// Decompression, verification and recognition stay off the player and audio threads.
// The worker reads the local cache or an existing offline ASAR.
const { parentPort, workerData } = require("node:worker_threads");
const { availableParallelism, freemem } = require("node:os");
const { existsSync, readFileSync, statSync } = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { gunzipSync } = require("node:zlib");

const { createNative } = require("./lyrics-native");
const { createWasm } = require("./lyrics-wasm");
const { createDetector } = require("./lyrics-detector");
const { focusVocals, compareReadings, hasBacking } = require("./lyrics-vocals");
const { folder, models, assets, executable, warm } = workerData;
let loading, detector;
function checked(name) {
    // Re-reading the small shared detector from the ASAR while the first
    // engine loads its model can stall the second decoder on Windows.
    if (name === "silero_vad.onnx.gz" && detector) return detector;
    if (loading?.has(name)) return loading.get(name);
    const [size, hash] = assets[name];
    const runtime = path.join(__dirname, "tinyasr.wasm");
    const file = name === "tinyasr.wasm" && existsSync(runtime) ? runtime : path.join(folder, name);
    if (statSync(file).size !== size) throw Error("Unexpected TinyASR file size");
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Unexpected TinyASR file");
    const data = name.endsWith(".gz") ? gunzipSync(bytes, { maxOutputLength: 48 * 1024 * 1024 }) : bytes;
    if (name === "silero_vad.onnx.gz") detector = data;
    else loading?.set(name, data);
    return data;
}

let engine, verifier, retire;
let parallel = availableParallelism() >= 12;

function releaseVerifier() {
    clearTimeout(retire);
    verifier?.close();
    verifier = undefined;
}

// A second native decoder is optional and short lived. On smaller machines,
// Windows launch restrictions or a low memory budget use the primary twice.
async function prepareVerifier(name) {
    if (!parallel || engine.backend !== "native" || freemem() < 1024 ** 3) return null;
    clearTimeout(retire);
    try {
        verifier ??= await createNative(executable, checked);
        await verifier.load(name);
        return verifier;
    } catch {
        parallel = false;
        releaseVerifier();
        return null;
    }
}

// The live window and the next track can need different models. Reuse
// the two existing decoders across interleaved requests. After a genuine
// switch the previous language expires unless it is used again soon.
async function activate(name) {
    if (engine.active && engine.active !== name) {
        const next = await prepareVerifier(name);
        if (next) {
            verifier = engine;
            engine = next;
            retire = setTimeout(releaseVerifier, 3000);
            return;
        }
    }
    await engine.load(name);
}

// A second, bass-reduced view can expose the voice in a dense mix. Only
// filter the private 16 kHz analysis buffer. Leave the playback graph alone.
function highPass(input, coefficient = .7) {
    const output = new Float32Array(input.length);
    let previous = 0, y = 0;
    for (let i = 0; i < input.length; i++) {
        y = coefficient * (y + input[i] - previous);
        previous = input[i];
        output[i] = y;
    }
    return output;
}

async function processFrame({ samples, language, partner, name, verify, refine, accurate, side }) {
    // A still-running client may start this worker during an update.
    name ??= language === "en" && models[partner] === models.pt ? models.pt : models[language];
    // Only a missing catalog entry needs a second decoding. Use different
    // bass attenuation on the same audio, retaining the original time base.
    // Never count two identical retries of a failed pass as corroboration.
    if (verify) {
        // Both decoders load the same read-only weights. Check and unpack
        // them once, freeing the temporary buffer before inference.
        if (engine.active && engine.active !== name) await activate(name);
        // While the second engine serves a different song, verify both
        // views in sequence instead of evicting its model on every window.
        const busy = verifier?.active && verifier.active !== name;
        loading = new Map();
        const [primary, extra] = await Promise.allSettled([engine.load(name), busy ? null : prepareVerifier(name)]);
        loading = null;
        if (primary.status === "rejected") throw primary.reason;
        const started = performance.now();
        const filtered = highPass(samples, .94);
        const [first, second] = await Promise.allSettled([
            engine.recognize(samples, language), extra.value?.recognize(filtered, language),
        ]);
        if (second.status === "rejected") releaseVerifier();
        else if (extra.value) retire = setTimeout(releaseVerifier, 3000);
        if (first.status === "rejected") throw first.reason;
        const words = first.value;
        const check = words.length || accurate ? second.value ?? await engine.recognize(filtered, language) : [];
        if (!accurate) return { words, check };
        const baseline = compareReadings([words, check]);
        // Keep both original readings even when the vocal mask suppresses
        // a quiet syllable. Skip extra work under load or on clear speech.
        const budget = Math.min(2200, samples.length / 64);
        if (performance.now() - started > budget ||
            (words.length && baseline.check.length === Math.max(words.length, check.length) &&
                !hasBacking(samples, side))) return baseline;
        const focused = focusVocals(samples, side);
        const blend = highPass(focused.map((v, i) => .7 * v + .3 * samples[i]), .9);
        const parallelReader = second.status === "fulfilled" ? extra.value : null;
        if (parallelReader) clearTimeout(retire);
        try {
            const [vocal, mixed] = await Promise.allSettled([
                engine.recognize(focused, language), parallelReader?.recognize(blend, language),
            ]);
            if (mixed.status === "rejected") releaseVerifier();
            if (vocal.status !== "fulfilled") return baseline;
            const readings = [words, check, vocal.value];
            if (mixed.value) readings.push(mixed.value);
            else if (vocal.value.length && performance.now() - started < budget)
                readings.push(await engine.recognize(blend, language));
            return compareReadings(readings);
        } finally {
            if (parallelReader && verifier) retire = setTimeout(releaseVerifier, 3000);
        }
    }
    await activate(name);
    if (refine) return engine.recognize(highPass(samples, .9), language);
    const words = await engine.recognize(samples, language);
    if (words.length) return words;
    return engine.recognize(highPass(samples), language);
}

function fallback() {
    releaseVerifier();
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

if (workerData.deep && workerData.dir) {
    const result = require("./lyrics-stems").processStem(workerData);
    parentPort.postMessage(result, result.samples ? [result.samples] : []);
} else if (workerData.deep) {
    // One dedicated, short-lived worker. It never loads a TinyASR model
    // or takes a job from either of the background recognizers.
    const { pcm, side } = workerData;
    const focused = focusVocals(new Float32Array(pcm), side && new Float32Array(side));
    parentPort.postMessage(focused.buffer, [focused.buffer]);
} else if (workerData.languageOnly) {
    const identify = createDetector(checked);
    parentPort.on("message", ({ samples }) => {
        const result = identify(samples);
        parentPort.postMessage({ backend: "tinylid", result });
    });
    parentPort.postMessage("tinylid");
} else start();
