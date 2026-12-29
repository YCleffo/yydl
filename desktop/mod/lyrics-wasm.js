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
        return (input, length) => {
            const speech = api.tinylid_alloc(length * 4);
            try {
                const count = Number(api.tinylid_speech(lid, input, length, speech));
                if (count < 16000 || api.tinylid_predict(lid, speech, count, 16000, 0, output) !== 0) return null;
                // Do not normalize over the installed languages. Another language,
                // silence or a weak prediction must be able to win without any text.
                const scores = new Float32Array(api.memory.buffer, output, codes.length);
                let best = 0;
                for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
                return { language: codes[best], score: scores[best], count };
            } finally {
                api.tinylid_dealloc(speech, length * 4);
            }
        };
    }

    let detectLanguage;
    function recognize(input, length, language) {
        const code = copy(Buffer.from(language + "\0"));
        const error = api.tinyasr_alloc(512);
        const file = api.tinyasr_file_new(model, code, 1, error, 512);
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

    return {
        backend: "wasm",
        load(name) { decoder(name); },
        detect(samples) {
            detectLanguage ??= initDetector();
            return run(samples, detectLanguage);
        },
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
