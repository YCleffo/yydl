"use strict";

(() => {
    const local = typeof module !== "undefined" && module.exports
        ? require("./lyrics-local.js") : globalThis.appYaLocalLyrics;
    const storageKey = "appya.lyricTimes.v1";
    // Earlier saves did not distinguish confirmed onsets from inferred repeats.
    // Keep using the same store to retain offsets, manual and later marks.
    const timingVersion = 2;
    const tokens = local.wordsOf;

    // Keep only time anchors. A different edition or a change to the lyrics must
    // not inherit the previous timings. No words or audio in persistent storage.
    function fingerprint(track, lyrics) {
        const input = JSON.stringify([track.id, track.artist, track.title, Math.round(track.duration),
            lyrics.provider, lyrics.lines.map(line => line.text)]);
        let hash = 2166136261;
        for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
        return (hash >>> 0).toString(36);
    }

    function interpolate(lines, duration, i, [a, t, , until], [b, u]) {
        const base = lines[a].fromSec;
        const span = (lines[b]?.fromSec ?? duration) - base;
        const fraction = span > 0 ? (lines[i].fromSec - base) / span : (i - a) / (b - a);
        const fromSec = t + fraction * (u - t);
        // An estimated line cannot start while the previous phrase is still being sung.
        return i > a && until > t && until < u
            ? Math.max(fromSec, until + (u - until) * (i - a - 1) / (b - a - 1)) : fromSec;
    }

    function beforeFirst(lines, [first, start]) {
        return [0, Math.max(0, start - lines[first].fromSec)];
    }

    function retime(lines, marks, duration) {
        if (!marks.length) return lines;
        // Translate before the first anchor, stretch only if this would go negative.
        const points = marks[0][0] ? [beforeFirst(lines, marks[0]), ...marks] : [...marks];
        points.push([lines.length, duration]);
        let segment = 0;
        return lines.map((row, i) => {
            if (i === points[segment + 1][0]) segment++;
            const fromSec = interpolate(lines, duration, i, points[segment], points[segment + 1]);
            return { text: row.text, fromSec };
        });
    }

    // Anchor the onset to a real word. In a longer phrase tolerate one
    // extra, missed or misheard word, but require three independent matches.
    function matchStart(line, heard, j, ownLength = line.length) {
        if (line.length < 2 || line[0] !== heard[j].text) return;
        let i = 0, k = j, hits = 0, letters = 0, skipped = false;
        let end, distinct = false;
        while (i < line.length && k < heard.length) {
            if (line[i] === heard[k].text) {
                hits++;
                distinct ||= line[i] !== line[0];
                if (i < ownLength) end = heard[k].end;
                letters += line[i++].length;
                k++;
            } else if (skipped || line.length < 4) break;
            else {
                skipped = true;
                if (line[i] === heard[k + 1]?.text) k++;
                else if (line[i + 1] === heard[k].text) i++;
                else { i++; k++; }
            }
        }
        if (hits < Math.min(3, line.length) || letters < 8) return;
        return { score: hits * 2 - Number(skipped), end, distinct };
    }

    // A mashup can share the artist, name and duration of an unrelated
    // catalog entry. Never use title fragments as proof of the actual words.
    function needsConfirmation(title) {
        return /(?:\s[x×]\s|\b(?:slowed|sped[\s-]*up|speed[\s-]*up|nightcore|mashup|remix|reverb|bootleg|mix|edit|vs)\b|замедлен|ускоренн|ремикс|мэшап|мешап)/iu.test(title);
    }

    // Repeated windows must not count the same evidence twice. Matching a
    // distinctive sequence verifies content even far from an estimated time.
    function createEvidence(phrases) {
        const words = phrases.flat();
        const all = new Set(words);
        const triples = new Set();
        const observed = new Set();
        let hits = 0, matched = false;
        for (let i = 0; i + 2 < words.length; i++) {
            const triple = words.slice(i, i + 3);
            if (triple.join("").length >= 11 && new Set(triple).size >= 2) triples.add(triple.join(" "));
        }
        return {
            hear(heard) {
                if (matched) return;
                for (let i = 0; i < heard.length; i++) {
                    const word = heard[i].text;
                    if (i > 1 && triples.has(heard[i - 2].text + " " + heard[i - 1].text + " " + word)) {
                        matched = true;
                        return;
                    }
                    if (word.length < 4 || observed.has(word) || observed.size >= 80) continue;
                    observed.add(word);
                    if (all.has(word)) hits++;
                }
            },
            get matched() { return matched; },
            get mismatch() { return !matched && observed.size >= 9 && hits * 8 < observed.size; },
        };
    }

    function createTiming(track, lyrics, storage) {
        const { duration } = track;
        if (lyrics.estimated && !lyrics.untimed) lyrics = { ...lyrics, untimed: true };
        const id = fingerprint(track, lyrics);
        const phrases = lyrics.lines.map(row => tokens(row.text));
        const evidence = createEvidence(phrases);
        const strict = needsConfirmation(track.title);
        // A one- or two-word first line needs context. Borrow words from
        // the next line for identification only, never for its timestamps.
        const withContext = i => phrases[i].length < 3 ? phrases.slice(i, i + 3).flat().slice(0, 3) : phrases[i];
        const openingWords = lyrics.estimated && phrases[0]?.length ? withContext(0) : null;
        const prefix = openingWords?.slice(0, 3);
        const byStart = new Map();
        let repeatedOpening = false;
        phrases.forEach((line, i) => {
            if (i && !repeatedOpening && prefix && line[0] === prefix[0]) {
                const next = withContext(i);
                repeatedOpening = prefix.every((word, k) => word === next[k]);
            }
            if (line.length < 2 && !(i === 0 && openingWords)) return;
            if (!byStart.has(line[0])) byStart.set(line[0], []);
            byStart.get(line[0]).push(i);
        });
        function read() {
            try {
                const data = JSON.parse(storage?.getItem(storageKey) || "[]");
                return Array.isArray(data) ? data.filter(Array.isArray).slice(-100) : [];
            } catch { return []; }
        }
        let marks = [], value = lyrics, offset = 0;
        function insertionPoint(i) {
            let lo = 0, hi = marks.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (marks[mid][0] < i) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }
        const timing = {
            lineCount: phrases.length,
            get value() {
                if (!value) {
                    const manual = marks.some(m => m[2] === "manual");
                    // Catalog timestamps stay authoritative until explicitly edited.
                    const base = lyrics.estimated || manual ? retime(lyrics.lines, marks, duration) : lyrics.lines;
                    const lines = offset ? base.map(row => ({ ...row,
                        fromSec: Math.max(0, Math.min(duration, row.fromSec + offset)),
                    })) : base;
                    // Finding the right text is independent of knowing its
                    // onset. Neither a later anchor nor a relative shift can
                    // start the clock, even after we pass that later anchor.
                    value = lines === lyrics.lines ? lyrics : { ...lyrics,
                        ...(lyrics.estimated && { untimed: marks[0]?.[0] !== 0 }),
                        adjusted: manual || offset ? "manual" : "voice", lines };
                }
                return value;
            },
            language: local.languageOf(lyrics.lines.map(row => row.text).join(" ")),
            get marks() { return marks; },
            get offset() { return offset; },
            setOffset(seconds) {
                if (!Number.isFinite(seconds)) return;
                offset = Math.max(-30, Math.min(30, Math.round(seconds * 10) / 10));
                apply();
            },
            get verified() {
                return evidence.matched || marks.some(([i, , source]) =>
                    source === "manual" || !strict || (new Set(phrases[i]).size >= 3 && phrases[i].join("").length >= 11));
            },
            get mismatch() { return !timing.verified && evidence.mismatch; },
            get complete() {
                return (!lyrics.estimated || marks.length === phrases.length) && timing.verified;
            },
            reset() {
                timing.offline = timing.coverage = null;
                timing.scanned = false;
                marks = [];
                offset = 0;
                apply();
            },
            mark(index, time) { return Number.isFinite(time) && insert(index, time - offset, "manual"); },
            match(words, origin, length, input) {
                if (!Array.isArray(words)) return;
                // An aligned transcript passes its checked duration. Direct
                // decoder callbacks pass their language and own the coverage.
                const heardThrough = Number.isFinite(input) ? input : local.heardThrough(timing);
                const heard = words.flatMap(word => typeof word?.text === "string"
                    ? tokens(word.text).map(text => ({ text, start: word.start, end: word.end })) : []);
                evidence.hear(heard);
                let changed = false;
                for (let j = 0; j < heard.length - 1; j++) {
                    const { start } = heard[j];
                    if (!Number.isFinite(start) || start < 0 || start >= length) continue;
                    const time = origin + start;
                    const indices = byStart.get(heard[j].text);
                    if (!indices) continue;
                    const candidates = [];
                    for (const i of indices) {
                        const first = i === 0 && openingWords;
                        const match = matchStart(first || phrases[i], heard, j, phrases[i].length);
                        if (!match || (first && (match.score < 6 || !match.distinct))) continue;
                        // Overlapping windows often contain the very same chorus.
                        const pos = insertionPoint(i), left = marks[pos - 1], right = marks[pos];
                        if (right?.[0] === i || left?.[1] >= time - .45) continue;
                        // After a long instrumental opening an exact first
                        // phrase may be closer to a later repeat in the evenly
                        // spaced draft. Only prefer the opening if the audio
                        // was actually checked from the start (no seek).
                        const opening = first && heardThrough > time && time < Math.min(75, duration / 2);
                        // Repair a previously cached auto-mark on the wrong
                        // occurrence, without moving any hand-placed marks.
                        const repair = opening && right?.[2] === "voice" && Math.abs(right[1] - time) < .6 &&
                            (!marks[1] || marks[1][1] > time) &&
                            phrases[right[0]].join(" ") === phrases[0].join(" ");
                        if (opening && (!right || repair || time < right[1] - .6)) {
                            candidates.push({ i, distance: 0, ...match, score: match.score + 1, repair });
                            continue;
                        }
                        if (right?.[1] <= time + .45) continue;
                        const expected = marks.length ? interpolate(lyrics.lines, duration, i,
                            left || beforeFirst(lyrics.lines, right), right || [phrases.length, duration])
                            : lyrics.lines[i].fromSec;
                        const distance = Math.abs(expected - time);
                        if (distance >= Math.min(35, duration / 3)) continue;
                        // Keep an ambiguous first line in the comparison so
                        // its runner-up doesn't inherit the match by default.
                        candidates.push({ i, distance, ...match, ambiguous: first && repeatedOpening && !opening });
                    }
                    candidates.sort((a, b) => b.score - a.score || a.distance - b.distance);
                    const [best, second] = candidates;
                    if (!best || best.ambiguous || (second?.score === best.score && second.distance - best.distance < 4)) continue;
                    if (best.repair) marks.shift();
                    if (insert(best.i, time, "voice", true, origin + Math.min(length, best.end))) changed = true;
                }
                if (changed) apply();
            },
        };

        function insert(index, time, source, restoring = false, end) {
            if (!Number.isInteger(index) || index < 0 || index >= phrases.length ||
                !Number.isFinite(time) || time < 0 || (index && !time) || time >= duration ||
                !["manual", "voice"].includes(source)) return false;
            if (source === "manual") {
                const conflicts = ([i, t]) => i === index || (i < index ? t >= time : t <= time);
                if (marks.some(m => conflicts(m) && m[2] === "manual" && m[0] !== index)) return false;
                marks = marks.filter(m => !conflicts(m));
            }
            const pos = insertionPoint(index);
            if (marks[pos]?.[0] === index || marks[pos - 1]?.[1] >= time || marks[pos]?.[1] <= time) return false;
            const entry = [index, time, source];
            if (Number.isFinite(end) && end > time && end <= duration) entry.push(end);
            marks.splice(pos, 0, entry);
            if (!restoring) apply();
            return true;
        }

        function apply(save = true) {
            value = marks.length || offset ? null : lyrics;
            if (!save || !storage) return;
            try {
                const data = read().filter(item => item[0] !== id);
                if (marks.length || offset) data.push([id, marks, offset, timingVersion]);
                storage?.setItem(storageKey, JSON.stringify(data.slice(-100)));
            } catch { /* The active track still works when storage is disabled. */ }
        }
        const [, stored, shift, version] = read().find(entry => entry[0] === id) || [];
        if (Array.isArray(stored)) {
            if (Number.isFinite(shift) && Math.abs(shift) <= 30) offset = shift;
            for (const m of stored.slice(0, phrases.length)) {
                if (!Array.isArray(m)) continue;
                if (version !== timingVersion && lyrics.estimated && m[0] === 0 && m[2] === "voice") continue;
                insert(m[0], m[1], m[2], true, m[3]);
            }
            apply(false);
        }
        return timing;
    }

    // Poll a passive tap on the existing output. No extra player, network request
    // or microphone. Discard partial windows on a seek, pause or source change.
    function createSampler(bridge, changed) {
        let source, tap, buffer, samples, timing, lastClock, lastPosition, factor, sampleRate, timeScale;
        let size = 0, pending = false, generation = 0, retryAt = 0, windows, duration, trackId;
        function stop() {
            if (!tap) return;
            try { source.disconnect(tap); } catch { }
            source = tap = timing = buffer = samples = null;
            size = 0;
            generation++;
        }
        function sample(track, audio, target, speed = track?.speed || 1, input) {
            if (!target?.language || !track?.playing || !(speed >= .5 && speed <= 3) || !bridge.recognizeLyrics) return stop();
            const next = input || audio?.__appYaSourceNode || globalThis.appYaEqualizer?.getPlaybackOutput?.(audio);
            const ctx = next?.context;
            if (!ctx || ctx.state !== "running" || Date.now() < retryAt) return stop();
            const rate = ctx.sampleRate, clock = ctx.currentTime;
            duration = track.duration;
            const scale = audio?.preservesPitch ? speed : 1;
            const normalPitch = speed === 1 || scale !== 1;
            // A manual language change on this exact source can reuse the
            // last overlap immediately. A switch or a seek still clears it.
            if (next === source && timing !== target && target.draft && timing?.draft &&
                track.id === trackId && target.selection !== timing.selection &&
                speed === factor && scale === timeScale) {
                timing = target;
                windows = 0;
                generation++;
            }
            if (next !== source || timing !== target || speed !== factor || scale !== timeScale) {
                stop();
                timing = target;
                trackId = track.id;
                bridge.warmLyrics?.(target.language)?.catch(() => {});
                source = next;
                tap = ctx.createAnalyser();
                tap.fftSize = 32768;
                buffer = new Float32Array(tap.fftSize);
                // With pitch correction on, keep the output sample rate and
                // map the decoded times back to the player's media clock.
                factor = speed;
                timeScale = scale;
                sampleRate = rate * scale / speed;
                samples = new Float32Array(Math.round(sampleRate * (normalPitch ? 5 : 8)));
                windows = 0;
                source.connect(tap);
                lastClock = clock;
                lastPosition = track.position;
                return;
            }
            const elapsed = clock - lastClock;
            const jump = track.seek || audio?.seeking || Math.abs(track.position - lastPosition - elapsed * factor) > .6 ||
                track.position < lastPosition;
            const count = Math.round(elapsed * rate);
            lastClock = clock;
            lastPosition = track.position;
            if (jump || count > buffer.length || count < 0) {
                size = 0;
                windows = 0;
                generation++;
                return;
            }
            if (!count) return;
            tap.getFloatTimeDomainData(buffer);
            if (size + count > samples.length) {
                samples.copyWithin(0, size + count - samples.length, size);
                size = samples.length - count;
            }
            samples.set(buffer.subarray(buffer.length - count), size);
            size += count;
            // A passive pass cannot pause the player to drain the last window.
            // Submit its tail while this track is still the active source.
            const remaining = ((track.duration ?? Infinity) - track.position) / speed;
            const tail = remaining <= .65;
            // Retry at 3.25 s instead of waiting for a whole 5 s window.
            // Keep the opening until the language detector has enough context.
            const checking = target.detect && !target.detected;
            const first = normalPitch && remaining >= 1 ? (checking ? 2 : 2.25) : 5;
            const rolling = normalPitch && (windows === 1 || !checking) ? sampleRate * 3.25 : samples.length;
            const needed = tail ? sampleRate : windows === 0 ? first * sampleRate : rolling;
            if (pending || size < needed) return;
            // While waiting for the voice, check the last five seconds twice
            // as often. Silent windows skip the decoder altogether.
            const overlap = !checking ? 2.25 : target.speech === false ? 4.25 : 3.5;
            const step = windows === 0 ? 0 : Math.max(0, size / sampleRate - overlap);
            submit(normalPitch ? step : windows === 0 ? 3 : 6, !tail);
            windows++;
            if (tail) size = 0;
        }

        function submit(step = 3, partial = false) {
            const target = timing, rate = sampleRate, scale = timeScale;
            const length = size / rate;
            const pcm = new Float32Array(Math.min(8 * 16000, Math.floor(length * 16000)));
            let peak = 0;
            for (let i = 0, cursor = 0; i < pcm.length; i++) {
                const end = Math.floor((i + 1) * rate / 16000);
                let sum = 0;
                const start = cursor;
                while (cursor < end) sum += samples[cursor++];
                pcm[i] = end > start ? sum / (end - start) : samples[start];
                peak = Math.max(peak, Math.abs(pcm[i]));
            }
            const retain = Math.max(0, Math.round(size - rate * step));
            samples.copyWithin(0, size - retain, size);
            size = retain;
            const stamp = generation, origin = Math.max(0, lastPosition - length * scale);
            if (peak < .003) {
                local.recordAudio(target, origin, length * scale, duration);
                if (target.detect) target.speech = false;
                return;
            }
            const request = { language: target.language, pcm: pcm.buffer, detect: !!target.detect };
            pending = bridge.recognizeLyrics(request).then(result => {
                if (stamp === generation && target === timing) {
                    const words = Array.isArray(result) ? result : result?.words;
                    if (!Array.isArray(words)) retryAt = Date.now() + 2000;
                    else {
                        local.recordAudio(target, origin, length * scale, duration);
                        if (target.detect && result?.speech != null) target.speech = result.speech;
                        if (!words.length) return;
                        const scaled = scale === 1 ? words : words.map(word => ({
                            text: word.text, start: word.start * scale, end: word.end * scale,
                        }));
                        target.match(scaled, origin, length * scale, result?.language, partial);
                        changed?.(target);
                    }
                }
            }).catch(() => {
                if (stamp === generation && target === timing) retryAt = Date.now() + 2000;
            }).finally(() => { pending = false; });
        }
        function capture(...args) {
            try { sample(...args); }
            catch { stop(); retryAt = Date.now() + 15000; }
        }
        capture.active = () => Boolean(tap);
        capture.finish = async () => {
            const stamp = generation;
            await pending;
            if (stamp !== generation || !tap || size < sampleRate) return;
            submit();
            await pending;
        };
        return capture;
    }

    const api = { createTiming, retime, createSampler, needsConfirmation };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricTiming = api;
})();
