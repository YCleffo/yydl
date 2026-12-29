"use strict";

// Decompression, verification and recognition stay off the player and audio threads.
// Electron exposes the packaged model as a read-only ASAR directory.
const { parentPort, workerData } = require("node:worker_threads");
const { availableParallelism, freemem } = require("node:os");
const { existsSync, readFileSync, statSync } = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { gunzipSync } = require("node:zlib");

const { createNative } = require("./lyrics-native");
const { createWasm } = require("./lyrics-wasm");
const { folder, models, assets, executable, warm } = workerData;
let loading, detector;
function checked(name) {
    // Re-reading the small shared detector from the ASAR while the first
    // engine loads its model can stall the second decoder on Windows.
    if (name === "silero_vad.onnx.gz" && detector) return detector;
    if (loading?.has(name)) return loading.get(name);
    const [size, hash] = assets[name];
    const file = path.join(folder, name);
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

async function processFrame({ samples, language, verify }) {
    // Only a missing catalog entry needs a second decoding. Use different
    // bass attenuation on the same audio, retaining the original time base.
    // Never count two identical retries of a failed pass as corroboration.
    if (verify) {
        // Both decoders load the same read-only weights. Check and unpack
        // them once, freeing the temporary buffer before inference.
        const name = models[language];
        loading = new Map();
        const [primary, extra] = await Promise.allSettled([engine.load(name), prepareVerifier(name)]);
        loading = null;
        if (primary.status === "rejected") throw primary.reason;
        const filtered = highPass(samples, .94);
        const [first, second] = await Promise.allSettled([
            engine.recognize(samples, language), extra.value?.recognize(filtered, language),
        ]);
        if (second.status === "rejected") releaseVerifier();
        else if (extra.value) retire = setTimeout(releaseVerifier, 3000);
        if (first.status === "rejected") throw first.reason;
        const words = first.value;
        return { words, check: words.length ? second.value ?? await engine.recognize(filtered, language) : [] };
    }
    await engine.load(models[language]);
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

start();
