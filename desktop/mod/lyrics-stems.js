"use strict";

const fs = require("node:fs");
const path = require("node:path");

const rate = 16000;
const stemRate = 44100;
const clamp = sample => Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));

// The player already decodes to mid/side at 16 kHz. Reconstruct both
// channels for Spleeter without requesting or decoding the track again.
function stereoWav(mid, side) {
    const data = Buffer.alloc(44 + 4 * mid.length);
    data.write("RIFF");
    data.writeUInt32LE(data.length - 8, 4);
    data.write("WAVEfmt ", 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(2, 22);
    data.writeUInt32LE(rate, 24);
    data.writeUInt32LE(4 * rate, 28);
    data.writeUInt16LE(4, 32);
    data.writeUInt16LE(16, 34);
    data.write("data", 36);
    data.writeUInt32LE(data.length - 44, 40);
    for (let i = 0; i < mid.length; i++) {
        const diff = side ? side[i] : 0;
        data.writeInt16LE(clamp(mid[i] + diff), 44 + i * 4);
        data.writeInt16LE(clamp(mid[i] - diff), 46 + i * 4);
    }
    return data;
}

// 44.1 -> 16 kHz has exactly 160 fractional phases. Downmix and low-pass
// before decimating, otherwise high frequencies fold into the vocal band.
const radius = 16;
function filter(phase) {
    const taps = new Float32Array(radius * 2);
    let sum = 0;
    for (let i = 0; i < taps.length; i++) {
        const x = i - radius + 1 - phase / 160;
        const angle = Math.PI * x * 14500 / stemRate;
        const window = .5 + .5 * Math.cos(Math.PI * x / radius);
        taps[i] = window * (angle ? Math.sin(angle) / angle : 1);
        sum += taps[i];
    }
    return taps.map(tap => tap / (sum * 65536));
}

function readVocals(data, length) {
    // This particular CLI always emits a canonical PCM16 stereo WAV.
    // Its final, partial STFT hop (up to 1023 frames) may be missing.
    const frames = (data.length - 44) / 4;
    if (!Number.isInteger(frames) || frames <= 0 || Math.abs(frames - length * stemRate / rate) > 1025 ||
        data.toString("ascii", 0, 4) !== "RIFF" || data.readUInt32LE(4) !== data.length - 8 ||
        data.toString("ascii", 8, 16) !== "WAVEfmt " || data.readUInt32LE(16) !== 16 ||
        data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 2 || data.readUInt32LE(24) !== stemRate ||
        data.readUInt16LE(32) !== 4 || data.readUInt16LE(34) !== 16 || data.toString("ascii", 36, 40) !== "data" ||
        data.readUInt32LE(40) !== frames * 4) throw Error("Invalid vocal stem");
    const input = new Int16Array(data.buffer, data.byteOffset + 44, frames * 2);
    const phases = Array.from({ length: 160 }, (_, i) => filter(i));
    const result = new Float32Array(length);
    const end = Math.min(length, Math.round(frames * rate / stemRate));
    for (let i = 0; i < end; i++) {
        const taps = phases[i * 441 % 160];
        const start = Math.floor(i * 441 / 160) - radius + 1;
        let sum = 0;
        for (let k = Math.max(0, -start); k < Math.min(taps.length, frames - start); k++) {
            const j = 2 * (start + k);
            sum += taps[k] * (input[j] + input[j + 1]);
        }
        result[i] = sum;
    }
    return result;
}

// Limit ONNX activation memory independently of track duration. Provide
// context on both sides and crossfade only the central 100 ms of the overlap.
const block = 45 * rate, fade = rate / 20;
function windows(length) {
    const parts = [];
    for (let i = 0; i < length; i += block) {
        const start = Math.max(0, i - rate);
        const end = Math.min(length, i + block + rate);
        parts.push({ start, end, from: i ? i - fade : 0, to: Math.min(length, i + block + fade) });
        if (end === length) break;
    }
    parts.at(-1).to = length;
    return parts;
}

function writeInputs(dir, mid, side) {
    const parts = windows(mid.length);
    for (const [i, { start, end }] of parts.entries()) {
        const bytes = stereoWav(mid.subarray(start, end), side?.subarray(start, end));
        fs.writeFileSync(path.join(dir, "input" + i + ".wav"), bytes, { flag: "wx" });
    }
    return parts.length;
}

function readParts(dir, length) {
    const samples = new Float32Array(length);
    for (const [i, { start, end, from, to }] of windows(length).entries()) {
        const file = path.join(dir, "vocals" + i + ".wav");
        if (fs.statSync(file).size > 44 + 4 * (Math.ceil((end - start) * stemRate / rate) + 1025))
            throw Error("Unexpected stem size");
        const part = readVocals(fs.readFileSync(file), end - start);
        for (let j = from; j < to; j++) {
            const weight = i && j < from + fade * 2 ? (j - from) / (2 * fade) : 1;
            samples[j] += weight * (part[j - start] - samples[j]);
        }
    }
    return samples;
}

function vocalOffset(samples, offset, vocals) {
    // Measure the first sustained vocal energy, ignoring transient leaks.
    const power = [];
    const frame = 1600;
    for (let i = 0; i + frame <= samples.length; i += frame) {
        let sum = 0;
        for (let j = i; j < i + frame; j++) sum += samples[j] * samples[j];
        power.push(sum / frame);
    }
    const ranked = power.slice().sort((a, b) => b - a);
    const limit = Math.max(1e-5, ranked[Math.floor(ranked.length * .05)] * .15);
    if (vocals) {
        // Use the isolated signal before adding the backing track back.
        // A single drum transient is not enough to schedule a new decode.
        for (let i = 0; i < power.length; i += 20) {
            if (power.slice(i, i + 20).filter(p => p >= limit).length >= 8) vocals.push(i / 10);
        }
    }
    const onset = power.findIndex((p, i) => p >= limit && power.slice(i, i + 10).filter(v => v >= limit).length >= 6);
    return onset < 0 ? offset : Math.min(samples.length / (3 * rate), Math.max(0, onset / 10 - .6));
}

function processStem({ dir, pcm, side, mix, offset }) {
    if (pcm) return writeInputs(dir, new Float32Array(pcm), side && new Float32Array(side));
    const mid = new Float32Array(mix);
    const samples = readParts(dir, mid.length);
    const vocals = [];
    const start = vocalOffset(samples, offset, vocals);
    // The mask can lose consonants. Retain some of the original signal.
    for (let i = 0; i < samples.length; i++) samples[i] = samples[i] * .45 + mid[i] * .55;
    return { samples: samples.buffer, start, vocals };
}

module.exports = { stereoWav, readVocals, windows, vocalOffset, processStem };
