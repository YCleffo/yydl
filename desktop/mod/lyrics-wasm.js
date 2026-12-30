"use strict";

// The portable fallback implements the same two calls as the native engine.
// Only initialize WASM if the native process is unavailable.
function createWasm(checked) {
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

    function recognize(input, length, language) {
        const tag = Buffer.from(language + "\0");
        const code = copy(tag);
        const error = api.tinyasr_alloc(512);
        const file = api.tinyasr_file_new(model, code, 1, error, 512);
        api.tinyasr_dealloc(code, tag.length);
        api.tinyasr_dealloc(error, 512);
        if (!file) throw Error("TinyASR could not start the selected decoder");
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

    return {
        backend: "wasm",
        load(name) { decoder(name); },
        recognize(samples, language) {
            return run(samples, (p, n) => recognize(p, n, language));
        },
    };

    function run(samples, fn) {
        const ptr = copy(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
        try { return fn(ptr, samples.length); }
        finally { api.tinyasr_dealloc(ptr, samples.byteLength); }
    }
}

module.exports = { createWasm };
