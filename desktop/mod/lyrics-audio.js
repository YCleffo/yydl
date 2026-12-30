"use strict";

// This module runs in Electron's isolated preload. Only recognized words,
// timecodes and coverage cross the context bridge, never the file or its path.
const sampleRate = 16000;
const { maxBytes } = require("./lyrics-limits.js");
const maxDuration = 600;
const { validLanguage } = require("./lyrics-models");
const { groupPhrases } = require("./lyrics-repeats");

// Look for isolated passages, not beats. This only supplies shorter *input*
// windows for a retry. Silence boundaries alone are never lyric timings.
function findPhrases(audio) {
    const left = audio.getChannelData(0);
    const right = audio.numberOfChannels === 2 ? audio.getChannelData(1) : null;
    const step = sampleRate / 50;
    const power = new Float32Array(Math.floor(left.length / step));
    let previous = 0, y = 0;
    for (let i = 0; i < power.length; i++) {
        let sum = 0;
        for (let j = i * step; j < (i + 1) * step; j++) {
            const sample = right ? .5 * (left[j] + right[j]) : left[j];
            y = .92 * (y + sample - previous);
            previous = sample;
            sum += y * y;
        }
        power[i] = sum / step;
    }
    const levels = power.slice().sort();
    const floor = levels[Math.floor(levels.length * .15)];
    const speech = levels[Math.floor(levels.length * .92)];
    if (!(speech > Math.max(.00001, floor * 12))) return [];
    const threshold = Math.max(.000003, floor * 4, speech * .008);
    const regions = [];
    let start, end;
    for (let i = 0; i <= power.length; i++) {
        if (power[i] >= threshold) {
            start ??= i;
            end = i + 1;
        } else if (start != null && (i === power.length || i - end >= 18)) {
            if (end - start >= 27 && end - start <= 350) regions.push([start / 50, end / 50]);
            start = undefined;
        }
    }
    return groupPhrases(regions, left, right);
}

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

async function analyzeBuffer(audio, language, recognize, report, start = 0, span = Infinity, verify = false, refine = false, detect = false, accurate = false) {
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
        const side = right && accurate && verify ? new Float32Array(pcm.length) : null;
        let peak = 0;
        for (let i = 0; i < pcm.length; i++) {
            if (side) side[i] = (pcm[i] - right[offset + i]) * .5;
            if (right) pcm[i] = (pcm[i] + right[offset + i]) * .5;
            peak = Math.max(peak, Math.abs(pcm[i]));
        }
        const result = peak < .003 ? [] : await recognize({ pcm: pcm.buffer, language, verify,
            ...(accurate && verify && { accurate: true }), ...(side && { side: side.buffer }),
            ...(refine && { refine }), ...(detect && { detect: true }) });
        const words = Array.isArray(result) ? result : result?.words;
        if (!Array.isArray(words) || (verify && words.length && !Array.isArray(result.check))) return false;
        if (!report(words, offset / sampleRate, (end - offset) / sampleRate,
            Math.floor(end * 100 / left.length), language, result.check, undefined, result.detected)) return false;
        if (end === limit) break;
    }
    return true;
}

// Only a short isolated gap may need this pass. Resample the private mono
// analysis copy and convert word times back to the original media clock.
async function slowReading(recognize, frame) {
    const rate = .92;
    function stretch(buffer) {
        const source = new Float32Array(buffer);
        const copy = new Float32Array(Math.round(source.length / rate));
        for (let i = 0; i < copy.length; i++) {
            const t = i * rate, j = Math.floor(t), f = t - j;
            copy[i] = source[j] * (1 - f) + (source[j + 1] || 0) * f;
        }
        return copy.buffer;
    }
    const result = await recognize({ ...frame, pcm: stretch(frame.pcm), ...(frame.side && { side: stretch(frame.side) }) });
    const scale = words => words?.map(w => ({ ...w, start: w.start * rate, end: w.end * rate }));
    if (!result || Array.isArray(result)) return scale(result);
    return { ...result, words: scale(result.words), check: scale(result.check) };
}

function createAudioAnalyzer(read, recognize, readLocal) {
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
    const selected = new WeakSet();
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
            if (!matches(audio, duration) || job.cancelled) return false;
            // A late text can replace the timing job while the file decodes.
            // The audio still belongs to the same ID and duration.
            remember(id, audio);
            if (!report([], start, 0, 0)) return false;
            if (request.phrases && !report([], start, 0, 0, language, null, findPhrases(audio))) return false;
            // Two overlapping windows. Include a very short remainder instead
            // of scheduling a separate pass for it at the end of a recording.
            const span = Number.isFinite(request.span) && request.span >= .5 && request.span <= 8
                ? request.span : audio.duration - start <= 16 ? 16 : 14;
            const decodeFrame = request.slow === true && span <= 7.3
                ? frame => slowReading(recognize, frame) : recognize;
            return await analyzeBuffer(audio, language, decodeFrame,
                (...args) => !job.cancelled && report(...args), start, span, request.verify === true, request.refine === true,
                request.detect === true, request.accurate === true);
        } finally { active = null; }
    }
    analyze.clear = clear;
    // A manual pass borrows the decoded file without taking the queue's
    // active window, clearing its cache or changing the playback clock.
    analyze.deep = async ({ id, duration, title, artist, blob }, pick, cancelled) => {
        if (!/^\d{1,20}$/.test(id) || !Number.isFinite(duration) || duration <= 0 || duration > maxDuration)
            return { error: "Для анализа нужна запись до 10 минут" };
        let audio = cache.get(id);
        if (readLocal && matches(audio, duration) && !selected.has(audio)) {
            const local = await readLocal(id, { artist, title });
            if (cancelled()) return null;
            if (local?.byteLength && local.byteLength <= maxBytes) {
                const fresh = await Promise.resolve(decode(local)).catch(() => null);
                if (matches(fresh, duration)) audio = fresh;
            }
        }
        if (!matches(audio, duration)) {
            let bytes = await read(id, { artist, title });
            if (!bytes && !cancelled()) bytes = await readObjectUrl(blob).catch(() => null);
            if (!bytes && !cancelled()) bytes = await pick();
            if (bytes == null || cancelled()) return null;
            if (!bytes.byteLength || bytes.byteLength > maxBytes) return { error: "Не удалось прочитать запись" };
            audio = await decode(bytes);
        }
        if (cancelled()) return null;
        if (!matches(audio, duration) || audio.sampleRate !== sampleRate)
            return { error: "Проверьте длительность и формат записи" };
        const left = audio.getChannelData(0);
        const right = audio.numberOfChannels === 2 ? audio.getChannelData(1) : null;
        const pcm = left.slice(), side = right && new Float32Array(left.length);
        if (right) for (let i = 0; i < left.length; i++) {
            pcm[i] = (left[i] + right[i]) * .5;
            side[i] = (left[i] - right[i]) * .5;
        }
        return { pcm: pcm.buffer, side: side?.buffer };
    };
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
        selected.add(audio);
        remember(id, audio);
        return "ready";
    };
    return analyze;
}

module.exports = { createAudioAnalyzer, analyzeBuffer, findPhrases, maxBytes };
