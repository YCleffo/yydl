"use strict";

// This module runs in Electron's isolated preload. Only recognized words,
// timecodes and coverage cross the context bridge, never the file or its path.
const sampleRate = 16000;
const maxBytes = 48 * 1024 * 1024;
const maxDuration = 600;
const { validLanguage } = require("./lyrics-models");

async function analyzeBuffer(audio, language, recognize, report, detect = false, start = 0, span = Infinity) {
    if (audio.sampleRate !== sampleRate || ![1, 2].includes(audio.numberOfChannels)) return false;
    const left = audio.getChannelData(0);
    const right = audio.numberOfChannels === 2 ? audio.getChannelData(1) : null;
    const windowSize = 8 * sampleRate, step = 6 * sampleRate;
    const first = Math.round(start * sampleRate);
    const limit = Math.min(left.length, first + span * sampleRate);
    let candidate;
    for (let offset = first; offset < limit; offset += step) {
        const end = Math.min(limit, offset + windowSize);
        if (end - offset < sampleRate / 2) break;
        const pcm = left.slice(offset, end);
        let peak = 0;
        for (let i = 0; i < pcm.length; i++) {
            if (right) pcm[i] = (pcm[i] + right[offset + i]) * .5;
            peak = Math.max(peak, Math.abs(pcm[i]));
        }
        const result = peak < .003 ? [] : await recognize({ pcm: pcm.buffer, language, detect });
        const words = Array.isArray(result) ? result : result?.words;
        if (!Array.isArray(words) || !report(words, offset / sampleRate, (end - offset) / sampleRate,
            Math.floor(end * 100 / left.length), result?.language, peak < .003 ? false : result?.speech)) return false;
        if (detect && result?.language && words.length) {
            if (candidate === result.language) {
                language = candidate;
                detect = false;
            }
            candidate = result.language;
        }
        if (end === limit) break;
    }
    return true;
}

function createAudioAnalyzer(read, recognize) {
    // Keep at most the current and next decoded recordings in this isolated
    // world. Subsequent requests advance the listening window without a new
    // file read or a full decode on every update of the playback clock.
    const cache = new Map();
    let active, expiry;
    function clear(id) {
        if (active && (!id || id === active.id)) active.cancelled = true;
        if (id) cache.delete(id);
        else {
            clearTimeout(expiry);
            cache.clear();
        }
    }
    async function analyze(request, report) {
        const { id, duration, language, detect, start = 0 } = request || {};
        if (active || typeof report !== "function" || !globalThis.OfflineAudioContext ||
            typeof id !== "string" || !/^\d{1,20}$/.test(id) || !validLanguage(language, detect) ||
            !Number.isFinite(start) || start < 0 || start >= duration ||
            !Number.isFinite(duration) || duration <= 0 || duration > maxDuration) return false;
        const job = active = { id };
        try {
            let audio = cache.get(id);
            if (!audio) {
                const bytes = await read(id);
                if (!bytes?.byteLength || bytes.byteLength > maxBytes || job.cancelled || !report()) return false;
                const context = new globalThis.OfflineAudioContext(1, 1, sampleRate);
                audio = await context.decodeAudioData(bytes);
            }
            if (!Number.isFinite(audio.duration) || audio.duration > maxDuration + 1.5 ||
                Math.abs(duration - audio.duration) > 1.5 || job.cancelled || !report([], start, 0, 0)) return false;
            cache.delete(id);
            if (cache.size >= 2) cache.delete(cache.keys().next().value);
            cache.set(id, audio);
            clearTimeout(expiry);
            expiry = setTimeout(() => cache.clear(), 60000);
            expiry.unref?.();
            // Two overlapping windows. Include a very short remainder instead
            // of scheduling a separate pass for it at the end of a recording.
            const span = audio.duration - start <= 16 ? 16 : 14;
            return await analyzeBuffer(audio, language, recognize,
                (...args) => !job.cancelled && report(...args), detect === true, start, span);
        } finally { active = null; }
    }
    analyze.clear = clear;
    return analyze;
}

module.exports = { createAudioAnalyzer, analyzeBuffer, maxBytes };
