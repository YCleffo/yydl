"use strict";

// This module runs in Electron's isolated preload. Only recognized words,
// timecodes and progress cross the context bridge, never the file or its path.
const sampleRate = 16000;
const maxBytes = 48 * 1024 * 1024;
const maxDuration = 600;

async function analyzeBuffer(audio, language, recognize, report) {
    if (audio.sampleRate !== sampleRate || ![1, 2].includes(audio.numberOfChannels)) return false;
    const left = audio.getChannelData(0);
    const right = audio.numberOfChannels === 2 ? audio.getChannelData(1) : null;
    const windowSize = 8 * sampleRate, step = 6 * sampleRate;
    for (let offset = 0; offset < left.length; offset += step) {
        const end = Math.min(left.length, offset + windowSize);
        if (end - offset < sampleRate / 2) break;
        const pcm = left.slice(offset, end);
        let peak = 0;
        for (let i = 0; i < pcm.length; i++) {
            if (right) pcm[i] = (pcm[i] + right[offset + i]) * .5;
            peak = Math.max(peak, Math.abs(pcm[i]));
        }
        const words = peak < .003 ? [] : await recognize({ pcm: pcm.buffer, language });
        if (!Array.isArray(words) || !report(words, offset / sampleRate, (end - offset) / sampleRate,
            Math.floor(end * 100 / left.length))) return false;
        if (end === left.length) break;
    }
    return true;
}

function createAudioAnalyzer(read, recognize) {
    let busy = false;
    return async function analyze(request, report) {
        const { id, duration, language } = request || {};
        if (busy || typeof report !== "function" || !globalThis.OfflineAudioContext ||
            typeof id !== "string" || !/^\d{1,20}$/.test(id) || !["ru", "uk", "en"].includes(language) ||
            !Number.isFinite(duration) || duration <= 0 || duration > maxDuration) return false;
        busy = true;
        try {
            const bytes = await read(id);
            if (!bytes?.byteLength || bytes.byteLength > maxBytes || !report()) return false;
            const context = new globalThis.OfflineAudioContext(1, 1, sampleRate);
            const audio = await context.decodeAudioData(bytes);
            if (!Number.isFinite(audio.duration) || Math.abs(duration - audio.duration) > 1.5 ||
                !report([], 0, 0, 0)) return false;
            return await analyzeBuffer(audio, language, recognize, report);
        } finally { busy = false; }
    };
}

module.exports = { createAudioAnalyzer, analyzeBuffer, maxBytes };
