"use strict";

// This module runs in Electron's isolated preload. Only recognized words,
// timecodes and coverage cross the context bridge, never the file or its path.
const sampleRate = 16000;
const maxBytes = 48 * 1024 * 1024;
const maxDuration = 600;
const { validLanguage } = require("./lyrics-models");

// A complete, local object URL can already be available in the player.
// Only read its in-memory bytes. Never follow an HTTP source or redirect.
async function readObjectUrl(url) {
    if (typeof url !== "string" || !/^blob:(?:music-application:\/\/desktop|null)\/[\da-f-]{36}$/i.test(url)) return null;
    const response = await fetch(url, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(2000) });
    const length = Number(response.headers.get("content-length"));
    const type = response.headers.get("content-type") || "";
    if (!response.ok || !(length > 0 && length <= maxBytes) || (type && !/^(audio\/|application\/octet-stream)/i.test(type))) {
        await response.body?.cancel();
        return null;
    }
    const bytes = await response.arrayBuffer();
    return bytes.byteLength === length ? bytes : null;
}

async function analyzeBuffer(audio, language, recognize, report, start = 0, span = Infinity, verify = false) {
    if (audio.sampleRate !== sampleRate || ![1, 2].includes(audio.numberOfChannels)) return false;
    const left = audio.getChannelData(0);
    const right = audio.numberOfChannels === 2 ? audio.getChannelData(1) : null;
    const windowSize = 8 * sampleRate, step = 6 * sampleRate;
    const first = Math.round(start * sampleRate);
    const limit = Math.min(left.length, first + span * sampleRate);
    for (let offset = first; offset < limit; offset += step) {
        const end = Math.min(limit, offset + windowSize);
        if (end - offset < sampleRate / 2) break;
        const pcm = left.slice(offset, end);
        let peak = 0;
        for (let i = 0; i < pcm.length; i++) {
            if (right) pcm[i] = (pcm[i] + right[offset + i]) * .5;
            peak = Math.max(peak, Math.abs(pcm[i]));
        }
        const result = peak < .003 ? [] : await recognize({ pcm: pcm.buffer, language, verify });
        const words = Array.isArray(result) ? result : result?.words;
        if (!Array.isArray(words) || (verify && words.length && !Array.isArray(result.check))) return false;
        if (!report(words, offset / sampleRate, (end - offset) / sampleRate,
            Math.floor(end * 100 / left.length), language, result.check)) return false;
        if (end === limit) break;
    }
    return true;
}

function createAudioAnalyzer(read, recognize) {
    // Keep at most the current and next decoded recordings in this isolated
    // world. Subsequent requests advance the listening window without a new
    // file read or a full decode on every update of the playback clock.
    const cache = new Map();
    let active, expiry, revision = 0;
    function clear(id) {
        revision++;
        if (active && (!id || id === active.id)) active.cancelled = true;
        if (id) cache.delete(id);
        else {
            clearTimeout(expiry);
            cache.clear();
        }
    }
    function remember(id, audio) {
        cache.delete(id);
        if (cache.size >= 2) cache.delete(cache.keys().next().value);
        cache.set(id, audio);
        clearTimeout(expiry);
        expiry = setTimeout(() => cache.clear(), 60000);
        expiry.unref?.();
    }
    async function decode(bytes) {
        const context = new globalThis.OfflineAudioContext(1, 1, sampleRate);
        return context.decodeAudioData(bytes);
    }
    const matches = (audio, duration) => Number.isFinite(audio?.duration) && audio.duration <= maxDuration + 1.5 &&
        Math.abs(duration - audio.duration) <= 1.5 && [1, 2].includes(audio.numberOfChannels);
    async function analyze(request, report) {
        const { id, duration, language, start = 0 } = request || {};
        if (active || typeof report !== "function" || !globalThis.OfflineAudioContext ||
            typeof id !== "string" || !/^\d{1,20}$/.test(id) || !validLanguage(language) ||
            !Number.isFinite(start) || start < 0 || start >= duration ||
            !Number.isFinite(duration) || duration <= 0 || duration > maxDuration) return false;
        const job = active = { id };
        try {
            let audio = cache.get(id);
            if (!audio) {
                const { artist, title, blob } = request;
                const bytes = await read(id, { artist, title }) ||
                    (!job.cancelled && await readObjectUrl(blob).catch(() => null));
                if (!bytes?.byteLength || bytes.byteLength > maxBytes || job.cancelled || !report()) return false;
                audio = await decode(bytes);
            }
            if (!matches(audio, duration) || job.cancelled || !report([], start, 0, 0)) return false;
            remember(id, audio);
            // Two overlapping windows. Include a very short remainder instead
            // of scheduling a separate pass for it at the end of a recording.
            const span = audio.duration - start <= 16 ? 16 : 14;
            return await analyzeBuffer(audio, language, recognize,
                (...args) => !job.cancelled && report(...args), start, span, request.verify === true);
        } finally { active = null; }
    }
    analyze.clear = clear;
    // Manual input is session-only. No path or audio reaches the page.
    analyze.choose = async (id, duration, pick) => {
        if (typeof id !== "string" || !/^\d{1,20}$/.test(id) || !Number.isFinite(duration) ||
            duration <= 0 || duration > maxDuration) return "unsupported";
        const version = revision;
        const bytes = await pick();
        if (bytes == null || version !== revision) return "cancelled";
        if (!bytes?.byteLength || bytes.byteLength > maxBytes) return "invalid";
        const audio = await decode(bytes);
        if (version !== revision) return "cancelled";
        if (!matches(audio, duration)) return "duration";
        clear(id);
        remember(id, audio);
        return "ready";
    };
    return analyze;
}

module.exports = { createAudioAnalyzer, analyzeBuffer, maxBytes };
