"use strict";

// Only used in the recognition worker. At 16 kHz a 32 ms window gives
// 31.25 Hz bins. Two squared sine windows sum to one at each output sample.
const size = 512, hop = size / 2, bins = hop + 1;
const window = Float32Array.from({ length: size }, (_, i) => Math.sin(Math.PI * (i + .5) / size));
const cos = Float32Array.from({ length: hop }, (_, i) => Math.cos(2 * Math.PI * i / size));
const sin = Float32Array.from({ length: hop }, (_, i) => Math.sin(2 * Math.PI * i / size));

function transform(real, imag, inverse) {
    for (let i = 1, j = 0; i < size; i++) {
        let bit = hop;
        while (j & bit) { j ^= bit; bit >>= 1; }
        j ^= bit;
        if (j <= i) continue;
        const a = real[i], b = imag[i];
        real[i] = real[j]; imag[i] = imag[j];
        real[j] = a; imag[j] = b;
    }
    for (let half = 1; half < size; half *= 2) {
        for (let start = 0; start < size; start += half * 2) {
            for (let i = start, k = 0; i < start + half; i++, k += hop / half) {
                const j = i + half, c = cos[k], s = inverse ? sin[k] : -sin[k];
                const a = c * real[j] - s * imag[j], b = c * imag[j] + s * real[j];
                real[j] = real[i] - a; imag[j] = imag[i] - b;
                real[i] += a; imag[i] += b;
            }
        }
    }
}

// Estimate a voice-forward mix without changing the tap or its time base.
// A shared central voice is strong in mid, weak in side. For mono streams
// estimate the persistent background separately in each frequency band.
function focusVocals(mid, side) {
    const frames = Math.ceil(mid.length / hop) + 1;
    const real = new Float32Array(size), imag = new Float32Array(size);
    const power = new Float32Array(frames * bins), mask = new Float32Array(power.length);
    const x = new Float32Array(power.length), y = new Float32Array(power.length);
    for (let f = 0; f < frames; f++) {
        const start = (f - 1) * hop;
        for (let j = 0; j < size; j++) {
            const i = start + j;
            real[j] = (mid[i] || 0) * window[j];
            imag[j] = (side?.[i] || 0) * window[j];
        }
        // Pack both real channels into a single complex transform.
        transform(real, imag, false);
        for (let k = 0; k < bins; k++) {
            const index = f * bins + k, other = (size - k) % size;
            const a = x[index] = (real[k] + real[other]) * .5;
            const b = y[index] = (imag[k] - imag[other]) * .5;
            const energy = power[k * frames + f] = a * a + b * b;
            const width = side ? (real[k] - a) ** 2 + (imag[k] - b) ** 2 : 0;
            mask[index] = energy / (energy + 1.8 * width + 1e-12);
        }
    }
    const levels = new Float32Array(frames);
    for (let k = 0; k < bins; k++) {
        levels.set(power.subarray(k * frames, (k + 1) * frames));
        const floor = levels.sort()[Math.floor(frames * .2)];
        const band = k <= 2 ? .14 : k <= 4 ? .55 : k > 208 ? .65 : 1;
        for (let f = 0; f < frames; f++) {
            const i = f * bins + k, energy = power[k * frames + f];
            // A soft floor leaves some backing and off-centre voices intact.
            const foreground = Math.max(0, 1 - 2.4 * floor / (energy + 1e-12));
            mask[i] = band * (.16 + .84 * mask[i] * foreground);
        }
    }
    const output = new Float32Array(mid.length);
    for (let f = 0; f < frames; f++) {
        for (let k = 0; k < bins; k++) {
            const i = f * bins + k;
            const gain = (.6 * mask[i] + .2 * (mask[i - bins] ?? mask[i]) + .2 * (mask[i + bins] ?? mask[i])) / size;
            real[k] = x[i] * gain;
            imag[k] = y[i] * gain;
            if (k && k < hop) {
                real[size - k] = real[k];
                imag[size - k] = -imag[k];
            }
        }
        transform(real, imag, true);
        const start = (f - 1) * hop;
        for (let j = Math.max(0, -start); j < size && start + j < mid.length; j++)
            output[start + j] += real[j] * window[j];
    }
    return output;
}

function hasBacking(mid, side) {
    let quiet = Infinity, peak = 0, total = 0, stereo = 0;
    for (let i = 0; i + 640 <= mid.length; i += 640) {
        let power = 0;
        for (let j = i; j < i + 640; j++) {
            power += mid[j] ** 2;
            if (side) stereo += side[j] ** 2;
        }
        total += power;
        peak = Math.max(peak, power);
        quiet = Math.min(quiet, power);
    }
    return total > 0 && (stereo > total * .05 || quiet > peak * .003);
}

const key = text => text.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]/gu, "");

// Compare whole readings. Never splice unrelated fragments of competing
// sentences together, or count the same occurrence twice in a repeated word.
function compareReadings(readings) {
    const keys = readings.map(row => row.map(word => key(word.text)));
    let best;
    for (const [i, words] of readings.entries()) {
        const cursors = readings.map(() => 0);
        const check = [], alternatives = new Map();
        let votes = 0;
        for (const [w, word] of words.entries()) {
            let match, distance = Infinity;
            for (let j = 0; j < readings.length; j++) {
                if (i === j || !keys[i][w]) continue;
                const other = readings[j];
                while (cursors[j] < other.length && other[cursors[j]].start < word.start - .35) cursors[j]++;
                for (let p = cursors[j]; p < other.length && other[p].start <= word.start + .35; p++) {
                    if (keys[j][p] !== keys[i][w]) {
                        if (Math.abs(other[p].start - word.start) < .12 && keys[j][p] &&
                            keys[j][p] !== keys[i][w - 1] && keys[j][p] !== keys[i][w + 1])
                            alternatives.set(w, other[p].text);
                        continue;
                    }
                    cursors[j] = p + 1;
                    votes++;
                    const delta = Math.abs(other[p].start - word.start);
                    if (delta < distance) { match = other[p]; distance = delta; }
                    break;
                }
            }
            if (match) {
                check.push(match);
                alternatives.delete(w);
            }
        }
        if (!best || check.length > best.check.length || (check.length === best.check.length && votes > best.votes)) best = {
            words: alternatives.size ? words.map((word, w) => alternatives.has(w)
                ? { ...word, alternative: alternatives.get(w) } : word) : words,
            check, votes,
        };
    }
    return { words: best.words, check: best.check };
}

module.exports = { focusVocals, compareReadings, hasBacking };
