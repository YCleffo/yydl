"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { models, assets, validLanguage, modelName, languageDetector } = require("./lyrics-models");
const { createModelCache } = require("./lyrics-cache");

function validFrame(frame) {
    return validLanguage(frame.language) && frame.pcm instanceof ArrayBuffer &&
        frame.pcm.byteLength >= 16000 && frame.pcm.byteLength <= 16000 * 4 * 8 && !(frame.pcm.byteLength % 4);
}

// One local worker. A live window can overlap the model warmup or one
// background window. Keep a single waiter instead of losing 15 s of playback.
function createRecognizer({ modDir = __dirname, languageOnly = false,
    executable = process.platform === "win32" ? path.join(modDir, "lyrics-engine.exe") : null } = {}) {
    let worker, directory, idle, pending, ready, queued, backend;
    function close() {
        clearTimeout(idle);
        queued?.resolve(null);
        queued = null;
        pending?.(null);
        worker?.terminate();
        worker = directory = ready = backend = null;
    }
    function wait(active) {
        return new Promise(resolve => {
            const finish = value => {
                clearTimeout(timeout);
                active.off("message", finish);
                pending = null;
                resolve(value);
            };
            const timeout = setTimeout(close, 15000);
            pending = finish;
            active.once("message", finish);
        });
    }
    async function run(folder, frame, warm) {
        if (!folder) return null;
        if (frame && !validFrame(frame)) return null;
        if (pending) {
            if (directory !== folder) return null;
            if (!frame) return ready;
            if (queued) return null;
            return new Promise(resolve => { queued = { frame, resolve }; });
        }
        try {
            return await processFrame(folder, frame, warm);
        } finally {
            if (queued && !pending && directory === folder) {
                const next = queued;
                queued = null;
                run(folder, next.frame).then(next.resolve, () => next.resolve(null));
            }
        }
    }
    async function processFrame(folder, frame, warm) {
        if (directory !== folder) {
            close();
            directory = folder;
            const active = new Worker(path.join(modDir, "lyrics-worker.js"), {
                workerData: { folder, models, assets, executable, languageOnly, warm: validLanguage(warm) ? warm : null },
            });
            worker = active;
            const failed = () => { if (worker === active) close(); };
            active.once("error", failed);
            active.once("exit", failed);
            ready = wait(active).then(mode => {
                if (worker !== active || !mode) return false;
                backend = mode;
                return true;
            });
            if (!await ready || worker !== active) return null;
        }
        clearTimeout(idle);
        idle = setTimeout(close, 60000);
        if (!frame) return true;
        const samples = new Float32Array(frame.pcm);
        if (!samples.every(Number.isFinite)) return null;
        const accurate = frame.verify === true && frame.accurate === true;
        let side;
        if (accurate && frame.side != null) {
            if (!(frame.side instanceof ArrayBuffer) || frame.side.byteLength !== samples.byteLength ||
                frame.side === frame.pcm) return null;
            side = new Float32Array(frame.side);
            if (!side.every(Number.isFinite)) return null;
        }
        const active = worker;
        active.postMessage({ samples, language: frame.language, name: modelName(frame.language, frame.partner),
            verify: frame.verify === true, accurate, side,
            refine: frame.refine === true }, side ? [samples.buffer, side.buffer] : [samples.buffer]);
        const message = await wait(active);
        if (!message || worker !== active) return null;
        backend = message.backend;
        return message.result;
    }
    return { run, close, get backend() { return backend; } };
}

// Provision data before starting a decoder or its watchdog. A missing
// language pack never occupies the worker that is serving a cached one.
function createInstalledRecognizer({ modDir = __dirname, onProgress, cache = createModelCache(modDir, { onProgress }),
    decoder = createRecognizer({ modDir }), identifier = createRecognizer({ modDir, languageOnly: true }) } = {}) {
    let generation = 0;
    return {
        get backend() { return decoder.backend; },
        async run(frame, warm) {
            if (frame ? !validFrame(frame) : !validLanguage(warm)) return null;
            const stamp = generation;
            // The voice detector is independent of the decoder. In particular a
            // legacy offline ASAR may have the decoder but no language detector.
            let detected;
            if (frame?.detect === true) {
                const source = await cache.prepare(languageDetector, true);
                if (stamp !== generation) return null;
                const guess = source && await identifier.run(source, { language: frame.language, pcm: frame.pcm.slice(0) });
                if (stamp !== generation) return null;
                // Do not let a missing detector, music or a tie fall through
                // into a guessed language based on the artist's name.
                if (!guess) return null;
                if (!validLanguage(guess.language) || !(guess.seconds >= .65 && guess.score >= .5 && guess.margin >= .2))
                    return { words: [], check: [], detected: null };
                detected = guess.language;
                frame = { ...frame, language: detected };
            }
            const name = frame ? modelName(frame.language, frame.partner) : models[warm];
            const folder = await cache.prepare(name, !!frame);
            if (stamp !== generation || !folder) return null;
            const result = await decoder.run(folder, frame, frame ? null : warm);
            if (stamp !== generation) return null;
            return detected && result ? (Array.isArray(result) ? { words: result, detected } : { ...result, detected }) : result;
        },
        close() {
            generation++;
            cache.close();
            identifier.close();
            decoder.close();
        },
    };
}

module.exports = { createRecognizer, createInstalledRecognizer };
