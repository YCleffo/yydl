"use strict";

// TinyLID and its speech filter run once per probe in an isolated worker. They
// share the already packaged WebAssembly runtime with the portable decoder.
const { languageDetector, validLanguage } = require("./lyrics-models");

const variants = {
    ckb: "ku-Sorani", kmr: "ku-Kurmanji", no: "no-Bokmål",
    uz: "uz-Latn", zh: "zh-Hans", hi: "hi-Deva", mr: "mr-Deva",
};

function createDetector(checked) {
    const api = new WebAssembly.Instance(new WebAssembly.Module(checked("tinyasr.wasm")), {
        env: { now: () => performance.now() / 1000 },
    }).exports;
    function load(name, accept) {
        const bytes = checked(name);
        const ptr = api.tinylid_alloc(bytes.length);
        if (!ptr) throw Error("No detector memory");
        try {
            new Uint8Array(api.memory.buffer, ptr, bytes.length).set(bytes);
            return accept(ptr, bytes.length);
        } finally { api.tinylid_dealloc(ptr, bytes.length); }
    }
    const model = load(languageDetector, api.tinylid_load);
    if (!model || load("silero_vad.onnx.gz", (ptr, n) => api.tinylid_set_vad(model, ptr, n)) !== 0)
        throw Error("Could not initialize voice language detector");
    const count = api.tinylid_num_languages(model);
    if (count < 2 || count > 256) throw Error("Bad language list");
    const names = Array.from({ length: count }, (_, i) => {
        const p = api.tinylid_language(model, i);
        const data = Buffer.from(api.memory.buffer);
        const end = data.indexOf(0, p);
        if (!p || end < p || end - p > 32) throw Error("Bad language code");
        const code = data.toString("utf8", p, end);
        const tag = variants[code] || code;
        return validLanguage(tag) ? tag : null;
    });
    // Fixed scratch space, reclaimed along with the idle worker and its model.
    const limit = 8 * 16000;
    const input = api.tinylid_alloc(limit * 4);
    const speech = api.tinylid_alloc(limit * 4);
    const results = api.tinylid_alloc(count * 4);
    if (!input || !speech || !results) throw Error("Missing language detector buffers");

    return function identify(samples) {
        if (!samples.length || samples.length > limit) return null;
        new Float32Array(api.memory.buffer, input, samples.length).set(samples);
        const n = Number(api.tinylid_speech(model, input, samples.length, speech));
        if (n < 0 || n > samples.length) throw Error("Bad speech range");
        const seconds = n / 16000;
        if (seconds < .5) return { language: null, score: 0, margin: 0, seconds };
        if (api.tinylid_predict(model, speech, n, 16000, 0, results) !== 0) throw Error("Detector failed");
        const probabilities = new Float32Array(api.memory.buffer, results, count);
        let top = -1, score = 0, second = 0;
        for (let i = 0; i < count; i++) {
            const p = probabilities[i];
            if (p > score) {
                top = i;
                second = score;
                score = p;
            } else if (p > second) second = p;
        }
        // Keep "other" and unsupported languages in the competition. Never
        // turn a rejected language into the nearest installed alphabet.
        return { language: names[top] || null, score, margin: score - second, seconds };
    };
}

module.exports = { createDetector };
