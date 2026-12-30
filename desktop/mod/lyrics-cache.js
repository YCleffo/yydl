"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { assets, modelBase, languageDetector } = require("./lyrics-models");

async function downloadAsset(destination, url, [size, expected], signal, onProgress, fetchFile = globalThis.fetch) {
    const temp = destination + "." + randomUUID() + ".part";
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    const response = await fetchFile(url, { signal, credentials: "omit" });
    if (!response.ok || !response.body) {
        await response.body?.cancel?.();
        throw Error("Model unavailable");
    }
    signal.throwIfAborted();
    const file = await fs.promises.open(temp, "wx");
    try {
        const digest = createHash("sha256");
        let received = 0, last = 0;
        try {
            for await (const bytes of response.body) {
                signal.throwIfAborted();
                received += bytes.byteLength;
                if (received > size) throw Error("Unexpected model size");
                digest.update(bytes);
                await file.writeFile(bytes);
                const percent = Math.min(99, Math.floor(100 * received / size));
                if (percent >= last + 4 && !signal.aborted) {
                    last = percent;
                    onProgress(percent);
                }
            }
        } finally {
            // Even a rejected first chunk must wait for the Windows
            // handle to close before cleanup or atomic replacement.
            await file.close();
        }
        if (received !== size || digest.digest("hex") !== expected) throw Error("Invalid model");
        signal.throwIfAborted();
        await fs.promises.rename(temp, destination);
    } finally {
        await fs.promises.unlink(temp).catch(() => {});
    }
}

async function verifiedAsset(file, [size, expected], signal) {
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat?.isFile() || stat.size !== size) return false;
    const digest = createHash("sha256");
    for await (const bytes of fs.createReadStream(file, { signal })) digest.update(bytes);
    return digest.digest("hex") === expected;
}

const detector = "silero_vad.onnx.gz";

// The optional model data is separate from the installed program. A regular
// update keeps both this directory and the previous full offline archive.
function createModelCache(modDir, { fetchFile = globalThis.fetch, manifest = assets, onProgress = () => {} } = {}) {
    const folder = path.join(modDir, "models");
    const archive = path.join(modDir, "tinyasr.asar");
    const pending = new Map(), retryAt = new Map(), ready = new Map();
    let controller = new AbortController();

    async function hasFile(dir, name) {
        try {
            const stat = await fs.promises.stat(path.join(dir, name));
            return stat.isFile() && stat.size === manifest[name][0];
        } catch { return false; }
    }

    function ensure(name, allowNetwork, owner) {
        if (pending.has(name)) {
            const entry = pending.get(name);
            entry.requested ||= allowNetwork;
            return entry.promise;
        }
        const entry = { requested: allowNetwork };
        pending.set(name, entry);
        entry.promise = (async () => {
            if (await verifiedAsset(path.join(folder, name), manifest[name], owner.signal)) {
                if (retryAt.delete(name) && !owner.signal.aborted) onProgress(name, null);
                return true;
            }
            // A speculative warmup (for example a queue without local audio)
            // must never cause a download. Only a real frame can opt in.
            if (!entry.requested || owner.signal.aborted || Date.now() < retryAt.get(name)) return false;
            const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(180000)]);
            onProgress(name, 0);
            await downloadAsset(path.join(folder, name), modelBase + name, manifest[name], signal,
                percent => onProgress(name, percent), fetchFile);
            if (owner.signal.aborted) return false;
            retryAt.delete(name);
            onProgress(name, null);
            return true;
        })().catch(() => {
            if (!owner.signal.aborted) {
                retryAt.set(name, Date.now() + 30000);
                onProgress(name, -1);
            }
            return false;
        }).finally(() => {
            if (pending.get(name) === entry) pending.delete(name);
        });
        return entry.promise;
    }

    async function prepare(name, allowNetwork) {
        if (!Object.hasOwn(manifest, name) || !(name.endsWith(".tzf.gz") || name === languageDetector)) return null;
        if (ready.has(name)) return ready.get(name);
        const owner = controller;
        // Electron provides read-only access to the files inside .asar.
        // Only stat the requested pack. The worker checks its digest on load.
        let source = archive;
        if (!await hasFile(archive, name) || !await hasFile(archive, detector)) {
            if (owner.signal.aborted || pending.size >= 3 && !pending.has(name)) return null;
            const results = await Promise.all([ensure(detector, allowNetwork, owner), ensure(name, allowNetwork, owner)]);
            if (!results.every(Boolean)) return null;
            source = folder;
        }
        if (owner.signal.aborted) return null;
        ready.set(name, source);
        return source;
    }

    function close() {
        controller.abort();
        controller = new AbortController();
        pending.clear();
        ready.clear();
        retryAt.clear();
    }
    return { prepare, close };
}

module.exports = { createModelCache, downloadAsset, verifiedAsset };
