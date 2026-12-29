"use strict";

// TinyASR C ABI, single-threaded WASM. Run outside the main and audio threads.
// Electron exposes the packaged model as a read-only ASAR directory.
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync, statSync } = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { gunzipSync } = require("node:zlib");

const { folder, models, assets } = workerData;
function checked(name) {
    const [size, hash] = assets[name];
    const file = path.join(folder, name);
    if (statSync(file).size !== size) throw Error("Unexpected TinyASR file size");
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Unexpected TinyASR file");
    return name.endsWith(".gz") ? gunzipSync(bytes, { maxOutputLength: 48 * 1024 * 1024 }) : bytes;
}

const api = new WebAssembly.Instance(new WebAssembly.Module(checked("tinyasr.wasm")), {
    env: { now: () => performance.now() / 1000 },
}).exports;

function copy(bytes) {
    const ptr = api.tinyasr_alloc(bytes.byteLength);
    new Uint8Array(api.memory.buffer, ptr, bytes.byteLength).set(bytes);
    return ptr;
}

const vad = checked("silero_vad.onnx.gz");
const vadPtr = copy(vad);
let active, model;

// Keep only one decoder resident. Never substitute a different language model.
function decoder(name) {
    if (model && name === active) return model;
    if (model) api.tinyasr_free(model);
    model = null;
    const data = checked(name);
    const ptr = copy(data), error = api.tinyasr_alloc(512);
    try {
        model = api.tinyasr_load(ptr, data.length, vadPtr, vad.length, error, 512);
        if (!model) throw Error("TinyASR initialization failed");
        active = name;
        return model;
    } finally {
        api.tinyasr_dealloc(ptr, data.length);
        api.tinyasr_dealloc(error, 512);
    }
}

function initDetector() {
    const bytes = checked("tinylid.bin.gz");
    const ptr = copy(bytes);
    const lid = api.tinylid_load(ptr, bytes.length);
    api.tinyasr_dealloc(ptr, bytes.length);
    if (!lid || api.tinylid_set_vad(lid, vadPtr, vad.length) !== 0) throw Error("TinyLID initialization failed");
    const codes = Array.from({ length: api.tinylid_num_languages(lid) }, (_, index) => {
        const name = api.tinylid_language(lid, index);
        return Buffer.from(api.memory.buffer, name, 32).toString().split("\0")[0];
    });
    const output = api.tinylid_alloc(codes.length * 4);
    return (input, length, hint) => {
        const speech = api.tinylid_alloc(length * 4);
        try {
            const count = Number(api.tinylid_speech(lid, input, length, speech));
            if (count < 16000 || api.tinylid_predict(lid, speech, count, 16000, 0, output) !== 0) return null;
            // Do not normalize over the installed languages. Another language,
            // silence or a weak prediction must be able to win without any text.
            const scores = new Float32Array(api.memory.buffer, output, codes.length);
            let best = 0;
            for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
            const language = codes[best];
            const agrees = hint === language && language !== "en";
            if (!Object.hasOwn(models, language) || scores[best] < (agrees ? .55 : .70) ||
                (!agrees && count < 32000)) return null;
            return language;
        } finally {
            api.tinylid_dealloc(speech, length * 4);
        }
    };
}

const detectLanguage = initDetector();
function recognize(input, length, language) {
    const engine = decoder(models[language]);
    const code = copy(Buffer.from(language + "\0"));
    const error = api.tinyasr_alloc(512);
    const file = api.tinyasr_file_new(engine, code, 1, error, 512);
    api.tinyasr_dealloc(code, 3);
    api.tinyasr_dealloc(error, 512);
    if (!file) return [];
    try {
        api.tinyasr_file_push(file, input, length);
        api.tinyasr_file_finish(file);
        const words = [];
        for (let p; (p = api.tinyasr_file_next(file));) {
            const bytes = Buffer.from(api.memory.buffer);
            const end = bytes.indexOf(0, p);
            if (end < p || end - p > 65536) break;
            for (const w of JSON.parse(bytes.toString("utf8", p, end))) {
                if (typeof w.text === "string" && Number.isFinite(w.start)) words.push({ text: w.text, start: w.start, end: w.end });
            }
        }
        return words;
    } finally {
        api.tinyasr_file_free(file);
    }
}

parentPort.postMessage(true);
parentPort.on("message", ({ samples, language, detect }) => {
    const ptr = copy(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
    try {
        const code = detect ? detectLanguage(ptr, samples.length, language) : language;
        const words = code ? recognize(ptr, samples.length, code) : [];
        parentPort.postMessage(detect ? { language: code, words } : words);
    } finally {
        api.tinyasr_dealloc(ptr, samples.byteLength);
    }
});
