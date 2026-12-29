"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { models, assets, validLanguage } = require("./lyrics-models");

// One local decoder. A live window can overlap the model warmup or one
// background window. Keep a single waiter instead of losing 15 s of playback.
function createRecognizer() {
    let worker, directory, idle, pending, ready, queued;
    function close() {
        clearTimeout(idle);
        queued?.resolve(null);
        queued = null;
        pending?.(null);
        worker?.terminate();
        worker = directory = ready = null;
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
    async function run(folder, frame) {
        if (!folder) return null;
        if (frame && (!validLanguage(frame.language, frame.detect) ||
            !(frame.pcm instanceof ArrayBuffer) || frame.pcm.byteLength < 16000 ||
            frame.pcm.byteLength > 16000 * 4 * 8 || frame.pcm.byteLength % 4)) return null;
        if (pending) {
            if (directory !== folder) return null;
            if (!frame) return ready;
            if (queued) return null;
            return new Promise(resolve => { queued = { frame, resolve }; });
        }
        try {
            return await processFrame(folder, frame);
        } finally {
            if (queued && !pending && directory === folder) {
                const next = queued;
                queued = null;
                run(folder, next.frame).then(next.resolve, () => next.resolve(null));
            }
        }
    }
    async function processFrame(folder, frame) {
        if (directory !== folder) {
            close();
            directory = folder;
            const active = new Worker(path.join(__dirname, "lyrics-worker.js"), {
                workerData: { folder, models, assets },
            });
            worker = active;
            const failed = () => { if (worker === active) close(); };
            active.once("error", failed);
            active.once("exit", failed);
            ready = wait(active).then(ok => ok && worker === active);
            if (!await ready || worker !== active) return null;
        }
        clearTimeout(idle);
        idle = setTimeout(close, 60000);
        if (!frame) return true;
        const samples = new Float32Array(frame.pcm);
        if (!samples.every(Number.isFinite)) return null;
        worker.postMessage({ samples, language: frame.language, detect: frame.detect === true }, [samples.buffer]);
        return wait(worker);
    }
    return { run, close };
}

module.exports = { createRecognizer };
