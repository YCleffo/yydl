"use strict";

// TinyASR C ABI, single-threaded WASM. Run outside the main and audio threads.
// Electron exposes the packaged model as a read-only ASAR directory.
const { parentPort, workerData } = require("node:worker_threads");
const { readFileSync, statSync } = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { gunzipSync } = require("node:zlib");

function checked(name, size, hash) {
    const file = path.join(workerData, name);
    if (statSync(file).size !== size) throw Error("Unexpected TinyASR file size");
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Unexpected TinyASR file");
    return name.endsWith(".gz") ? gunzipSync(bytes, { maxOutputLength: 48 * 1024 * 1024 }) : bytes;
}

const wasm = checked("tinyasr.wasm", 885977, "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7");
const api = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
    env: { now: () => performance.now() / 1000 },
}).exports;

function copy(bytes) {
    const ptr = api.tinyasr_alloc(bytes.byteLength);
    new Uint8Array(api.memory.buffer, ptr, bytes.byteLength).set(bytes);
    return ptr;
}

function load() {
    const data = checked("en-ru-uk.tzf.gz", 33400935, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53");
    const vad = checked("silero_vad.onnx.gz", 1936861, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13");
    const d = copy(data), v = copy(vad), error = api.tinyasr_alloc(512);
    const model = api.tinyasr_load(d, data.length, v, vad.length, error, 512);
    api.tinyasr_dealloc(d, data.length);
    api.tinyasr_dealloc(v, vad.length);
    api.tinyasr_dealloc(error, 512);
    if (!model) throw Error("TinyASR initialization failed");
    return model;
}

const model = load();
function recognize(samples, language) {
    const code = copy(Buffer.from(language + "\0"));
    const error = api.tinyasr_alloc(512);
    const file = api.tinyasr_file_new(model, code, 1, error, 512);
    api.tinyasr_dealloc(code, 3);
    api.tinyasr_dealloc(error, 512);
    if (!file) return [];
    const ptr = copy(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
    try {
        api.tinyasr_file_push(file, ptr, samples.length);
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
        api.tinyasr_dealloc(ptr, samples.byteLength);
    }
}

parentPort.postMessage(true);
parentPort.on("message", ({ samples, language }) => {
    parentPort.postMessage(recognize(samples, language));
});
