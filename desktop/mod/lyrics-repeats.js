"use strict";

(() => {
    // Live audio is already mono at 16 kHz. Summarize 10 ms at a time by
    // measuring energy in four bands with successive pairwise differences.
    // No waveform needs to survive the decoder request.
    const hop = 160, bands = 4, frames = 76;
    function describe(samples) {
        const count = Math.floor(samples.length / hop);
        const data = new Float32Array(count * bands);
        const sums = new Float32Array(hop);
        for (let n = 0; n < count; n++) {
            const start = n * hop;
            for (let i = 0; i < hop; i += 2) sums[i / 2] = (samples[start + i] + samples[start + i + 1]) * .5;
            for (let band = 0, width = hop / 2; band < bands; band++, width /= 2) {
                let energy = 0;
                for (let i = 0; i < width; i += 2) {
                    const a = sums[i], b = sums[i + 1];
                    energy += (a - b) ** 2;
                    sums[i / 2] = (a + b) * .5;
                }
                data[band * count + n] = Math.log(1e-6 + energy / width);
            }
        }
        // Smooth over alignment differences between successive decoder windows.
        for (let band = 0; band < bands; band++) {
            const start = band * count;
            for (let i = start; i < start + count - 2; i++)
                data[i] = (data[i] + 2 * data[i + 1] + data[i + 2]) * .25;
        }
        return { data, count };
    }

    function template({ data, count }, seconds) {
        const offset = Math.round(seconds * 100);
        if (offset < 0 || offset + frames + 2 > count) return;
        const pattern = new Float32Array(bands * frames);
        for (let band = 0; band < bands; band++) {
            const start = band * count + offset;
            let sum = 0, square = 0, active = 0;
            for (let j = 0; j < frames; j++) {
                const x = data[start + j];
                sum += x;
                square += x * x;
                if (x > -11) active++;
            }
            const norm = Math.sqrt(Math.max(0, square - sum ** 2 / frames));
            // Silence, steady tones, and a lone percussive hit are not cues.
            if (active < frames / 3 || norm < 4) return;
            for (let j = 0; j < frames; j++)
                pattern[band * frames + j] = (data[start + j] - sum / frames) / norm;
        }
        return pattern;
    }

    function locate({ data, count }, pattern, after) {
        // Look for a near-copy of a previously identified vocal, allowing
        // volume changes. The time comes from the peak, never the line grid.
        let best = .955, peak = -1;
        for (let offset = Math.max(0, Math.ceil(after * 100)); offset + frames + 2 <= count; offset++) {
            let score = 0;
            for (let band = 0; band < bands; band++) {
                const start = band * count + offset;
                let sum = 0, square = 0, dot = 0;
                for (let j = 0; j < frames; j++) {
                    const x = data[start + j];
                    sum += x;
                    square += x * x;
                    dot += x * pattern[band * frames + j];
                }
                const variance = square - sum ** 2 / frames;
                if (variance < 16 || dot < .9 * Math.sqrt(variance)) break;
                score += dot / Math.sqrt(variance);
            }
            if (score / bands <= .955) continue;
            if (peak >= 0 && offset - peak > 8) return;
            if (score / bands > best) {
                best = score / bands;
                peak = offset;
            }
        }
        if (peak >= 0) return peak / 100;
    }

    // During a file review both ends of an isolated phrase are available.
    // Require agreement across the bands at both ends and a similar length.
    // Return only a group number to the renderer, never the measurements.
    function groupPhrases(regions, left, right) {
        const known = [];
        function signature(start) {
            const offset = Math.round(16000 * start);
            const samples = left.slice(offset, offset + (frames + 2) * hop);
            if (right) for (let i = 0; i < samples.length; i++) samples[i] = (samples[i] + right[offset + i]) * .5;
            return template(describe(samples), 0);
        }
        function similar(a, b) {
            let total = 0;
            for (let i = 0; i < a.length; i++) total += a[i] * b[i];
            return total / bands >= .97;
        }
        for (const row of regions) {
            const [start, end] = row;
            const length = end - start;
            if (length < .9) continue;
            const head = signature(start), tail = signature(end - .78);
            if (!head || !tail) continue;
            const prior = known.find(p => Math.abs(p.length - length) < .08 &&
                similar(p.head, head) && similar(p.tail, tail));
            if (prior) {
                prior.row[2] = row[2] = prior.id;
            } else known.push({ head, tail, length, row, id: known.length });
        }
        return regions;
    }

    const api = { describe, template, locate, groupPhrases };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricRepeats = api;
})();
