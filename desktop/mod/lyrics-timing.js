"use strict";

(() => {
    const local = typeof module !== "undefined" && module.exports
        ? require("./lyrics-local.js") : globalThis.appYaLocalLyrics;
    const audioRepeats = typeof module !== "undefined" && module.exports
        ? require("./lyrics-repeats.js") : globalThis.appYaLyricRepeats;
    const storageKey = "appya.lyricTimes.v1";
    // Keep offsets and manual edits. Re-check ambiguous automatic repeats
    // from older versions, which could be attached to the wrong occurrence.
    const timingVersion = 3;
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

    function retime(lines, marks, duration, estimated = false) {
        if (!marks.length) return lines;
        // Translate before the first anchor, stretch only if this would go negative.
        const points = marks[0][0] ? [beforeFirst(lines, marks[0]), ...marks] : [...marks];
        points.push([lines.length, duration]);
        let segment = 0;
        return lines.map((row, i) => {
            if (i === points[segment + 1][0]) segment++;
            const fromSec = interpolate(lines, duration, i, points[segment], points[segment + 1]);
            const source = i === points[segment][0] && points[segment][2];
            // Keep a seek destination for every row, but only advance the
            // playback clock on evidence from the recording or a manual tap.
            return { text: row.text, fromSec, ...(estimated && !source && { seekOnly: true }),
                ...(source && source !== "fragment" && { anchored: true }) };
        });
    }

    function disconnected(previous, current) {
        return current.start < previous.start || current.start - (previous.end ?? previous.start) > 1.5;
    }

    // Skip unrecognized words on either side and rejoin at the nearest
    // common word. Keep the search local: a pause or the next verse cannot
    // supply the missing part of an unrelated line.
    function matchStart(line, heard, j, ownLength = line.length, offset = 0, isolated = false) {
        if (line.length - offset < 2 || line[offset] !== heard[j].text) return;
        let i = offset, k = j, hits = 0, letters = 0, skipped = 0;
        let end, distinct = false;
        const limit = Math.min(heard.length, j + 24);
        while (i < line.length && k < limit) {
            if (k > j && disconnected(heard[k - 1], heard[k])) break;
            if (line[i] !== heard[k].text) {
                let cost = Infinity, nextI, nextK;
                for (let b = k; b < Math.min(k + 4, limit); b++) {
                    if (b > k && disconnected(heard[b - 1], heard[b])) break;
                    for (let a = i; a < Math.min(i + 4, line.length); a++) {
                        const gap = Math.max(a - i, b - k);
                        if (gap >= cost || line[a] !== heard[b].text) continue;
                        cost = gap;
                        nextI = a;
                        nextK = b;
                    }
                }
                if (skipped + cost > 4) break;
                skipped += cost;
                i = nextI;
                k = nextK;
            }
            hits++;
            distinct ||= line[i] !== line[offset];
            if (i < ownLength) end = heard[k].end;
            letters += line[i++].length;
            k++;
        }
        const dense = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(line[offset]);
        const strong = hits >= Math.min(dense ? 5 : 3, line.length - offset) &&
            letters >= (dense ? 5 : skipped > 1 ? 13 : 8) && distinct && skipped <= hits;
        const chant = !distinct && hits >= 3 && letters >= 8;
        const pair = isolated && hits >= 2 && distinct && letters >= 6 && skipped <= 1;
        if (!strong && !pair && (skipped || (!chant && (hits < 2 || !distinct || letters < (line.length === 2 ? 6 : 9))))) return;
        return { score: hits * 2 - skipped, end, lastStart: heard[k - 1].start, distinct, weak: !strong, hits, letters };
    }

    // A mashup can share the artist, name and duration of an unrelated
    // catalog entry. Never use title fragments as proof of the actual words.
    function needsConfirmation(title) {
        return /(?:\s[x×]\s|\b(?:slowed|sped[\s-]*up|speed[\s-]*up|nightcore|mashup|remix|reverb|bootleg|mix|edit|vs)\b|замедлен|ускоренн|ремикс|мэшап|мешап)/iu.test(title);
    }

    // Repeated windows must not count the same evidence twice. Matching a
    // distinctive sequence verifies content even far from an estimated time.
    function createEvidence(phrases, allowGap) {
        const words = phrases.flat();
        const all = new Set(words);
        // A rolling window may begin halfway through a long catalog line.
        // Index distinctive triples once. A repeated phrase verifies the
        // text but cannot identify a particular occurrence by itself.
        const triples = new Map();
        const gaps = new Map();
        function remember(index, key, row) {
            index.set(key, index.has(key) ? null : row);
        }
        function gapKey(a, b, c) {
            return a.length >= 3 && b.length >= 3 && c.length >= 3 &&
                a.length + b.length + c.length >= 15 && a !== b && b !== c && a !== c
                ? a + " " + b + " " + c : null;
        }
        const observed = new Set();
        let hits = 0, matched = false;
        let start = 0;
        phrases.forEach((line, index) => {
            for (let offset = 0; offset < line.length; offset++) {
                const triple = words.slice(start + offset, start + offset + 3);
                if (allowGap && offset + 4 <= line.length) {
                    // For a known recording tolerate a single substitution
                    // between three long, distinct words of the same line.
                    for (const middle of [1, 2]) {
                        const key = gapKey(triple[0], triple[middle], line[offset + 3]);
                        if (key) remember(gaps, key, offset ? index : null);
                    }
                }
                if (triple.length < 3 || triple.join("").length < 11 || new Set(triple).size < 2) continue;
                const key = triple.join(" ");
                const internal = offset > 0 && offset + 3 <= line.length;
                remember(triples, key, internal ? index : null);
            }
            start += line.length;
        });
        return {
            fragment(heard, i) {
                if (i + 2 >= heard.length || disconnected(heard[i], heard[i + 1]) ||
                    disconnected(heard[i + 1], heard[i + 2])) return;
                const key = heard[i].text + " " + heard[i + 1].text + " " + heard[i + 2].text;
                const row = triples.get(key);
                if (row != null) return { index: row, last: heard[i + 2] };
                if (!gaps.size || triples.has(key) || i + 3 >= heard.length || disconnected(heard[i + 2], heard[i + 3])) return;
                const last = heard[i + 3];
                let index;
                for (const middle of [1, 2]) {
                    const candidate = gaps.get(gapKey(heard[i].text, heard[i + middle].text, last.text));
                    if (candidate === null || (candidate != null && index != null && candidate !== index)) return;
                    index ??= candidate;
                }
                if (index != null) return { index, last };
            },
            hear(heard) {
                if (matched) return;
                for (let i = 0; i < heard.length; i++) {
                    const word = heard[i].text;
                    if (i > 1 && !disconnected(heard[i - 2], heard[i - 1]) && !disconnected(heard[i - 1], heard[i]) &&
                        triples.has(heard[i - 2].text + " " + heard[i - 1].text + " " + word)) {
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

    // The catalog supplies a cue for every line. Do not replace those cues
    // on a single decoder hit. Correct only an independently repeated drift.
    function checkedCues(lines, marks, keys, duration) {
        // A repeated chorus can supply evidence, but each distinct line
        // gets just one vote no matter how many times it occurs.
        const byLine = new Map();
        for (const [i, time, kind] of marks) {
            const shift = time - lines[i].fromSec;
            if (kind !== "voice" || Math.abs(shift) > 4) continue;
            if (!byLine.has(keys[i])) byLine.set(keys[i], []);
            byLine.get(keys[i]).push(shift);
        }
        const offsets = [...byLine.values()].map(list => list.sort((a, b) => a - b)[list.length >> 1]).sort((a, b) => a - b);
        if (offsets.length < 3) return lines;
        const delta = offsets[offsets.length >> 1];
        if (Math.abs(delta) < .18 || offsets.filter(d => Math.abs(d - delta) <= .28).length <
            Math.max(3, offsets.length * .7)) return lines;
        if (lines[0].fromSec + delta < -.2 || lines.at(-1).fromSec + delta >= duration) return lines;
        return lines.map(line => ({ ...line, fromSec: Math.max(0, line.fromSec + delta) }));
    }

    function createTiming(track, lyrics, storage, audit = false) {
        const { duration } = track;
        if (lyrics.estimated && !lyrics.untimed) lyrics = { ...lyrics, untimed: true };
        const id = fingerprint(track, lyrics);
        const phrases = lyrics.lines.map(row => tokens(row.text));
        const [language, alternate] = local.languagesOf(lyrics.lines.map(row => row.text).join("\n"));
        const strict = needsConfirmation(track.title) || track.remix === true;
        const checkCues = audit && !strict && !lyrics.estimated && !lyrics.imported;
        const align = lyrics.estimated || checkCues;
        const evidence = createEvidence(phrases, !strict && lyrics.estimated &&
            (lyrics.exactCredits || lyrics.provider === "Яндекс Музыка"));
        // A one- or two-word first line needs context. Borrow words from
        // the next line for identification only, never for its timestamps.
        const withContext = i => phrases[i].length < 3 ? phrases.slice(i, i + 3).flat().slice(0, 3) : phrases[i];
        const openingWords = align && phrases[0]?.length ? withContext(0) : null;
        const prefix = openingWords?.slice(0, 3);
        const byStart = new Map();
        const byInner = new Map();
        const keys = phrases.map(line => line.join(" "));
        const repeats = new Set(), seen = new Set();
        let repeatedOpening = false;
        phrases.forEach((line, i) => {
            if (seen.has(keys[i])) repeats.add(keys[i]);
            seen.add(keys[i]);
            if (i && !repeatedOpening && prefix && line[0] === prefix[0]) {
                const next = withContext(i);
                repeatedOpening = prefix.every((word, k) => word === next[k]);
            }
            if (!line.length) return;
            if (!byStart.has(line[0])) byStart.set(line[0], []);
            byStart.get(line[0]).push(i);
            if (align && !strict) {
                for (let offset = 1; offset <= line.length - 3; offset++) {
                    const word = line[offset];
                    if (word.length < 3) continue;
                    if (!byInner.has(word)) byInner.set(word, []);
                    const entries = byInner.get(word);
                    if (entries.length <= 32) entries.push({ i, offset });
                }
            }
        });
        function read() {
            try {
                const data = JSON.parse(storage?.getItem(storageKey) || "[]");
                return Array.isArray(data) ? data.filter(Array.isArray).slice(-100) : [];
            } catch { return []; }
        }
        let marks = [], value = lyrics, offset = 0;
        const pending = [];
        const patterns = new Map();
        let partial, selection, preview, lastPreview;
        function insertionPoint(i) {
            let lo = 0, hi = marks.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (marks[mid][0] < i) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }
        function distanceFromGuide(i, time, left, right) {
            const expected = left || right ? interpolate(lyrics.lines, duration, i,
                left || beforeFirst(lyrics.lines, right), right || [phrases.length, duration])
                : lyrics.lines[i].fromSec;
            return Math.abs(time - expected);
        }

        // When the beginning itself was missed, a distinctive internal
        // sequence can resume the display, but is not an onset for seeking.
        function findFragment(heard, j) {
            const exact = evidence.fragment(heard, j);
            if (exact) return exact;
            const entries = byInner.get(heard[j].text);
            if (!entries || entries.length > 32 || !timing.verified) return;
            let found;
            for (const { i, offset: wordIndex } of entries) {
                const line = phrases[i];
                const hit = matchStart(line, heard, j, line.length, wordIndex);
                if (!hit || hit.weak || hit.hits < 3 || hit.letters < 15) continue;
                if (found && found.index !== i) return;
                found = { index: i, last: { start: hit.lastStart, end: hit.end } };
            }
            return found;
        }

        // Decide *which* occurrence was heard. A local interval is only a
        // tie-breaker between real word onsets. Never emit the prediction.
        function neighborDistance(i, time, pos, left, right) {
            const nearLeft = left && i - left[0] <= 3 && left[2] !== "fragment";
            const nearRight = right && right[0] - i <= 3 && right[2] !== "fragment";
            if (!nearLeft && !nearRight) return Infinity;
            const anchor = nearLeft && (!nearRight || i - left[0] <= right[0] - i) ? left : right;
            const steps = i - anchor[0];
            const intervals = [];
            if (nearLeft && nearRight) intervals.push((right[1] - left[1]) / (right[0] - left[0]));
            for (let n = 1; n <= 4; n++) {
                const k = steps > 0 ? pos - n : pos + n;
                const a = marks[k - 1], b = marks[k];
                if (!a || !b || b[0] !== a[0] + 1 || a[2] === "fragment" || b[2] === "fragment") break;
                intervals.push(b[1] - a[1]);
            }
            if (!intervals.length && Math.abs(steps) > 1) return Infinity;
            const pace = intervals.length ? intervals.sort((a, b) => a - b)[intervals.length >> 1]
                : Math.min(duration / phrases.length, Math.abs(lyrics.lines[i].fromSec - lyrics.lines[anchor[0]].fromSec));
            if (pace < .65 || pace > 9) return Infinity;
            return Math.abs(time - anchor[1] - steps * pace) / pace;
        }

        function place(hits, time, heardThrough) {
            const candidates = [];
            for (const hit of hits) {
                const { i, weak } = hit;
                const pos = insertionPoint(i), left = marks[pos - 1], existing = marks[pos];
                const replace = existing?.[0] === i && existing[2] === "fragment" &&
                    time <= existing[1] && existing[1] - time < 12;
                const right = replace ? marks[pos + 1] : existing;
                if (right?.[0] === i || left?.[1] >= time - .45 || left?.[3] > time + .1) continue;
                // An uninterrupted intro can identify the opening even when
                // a later repeat is closer to the catalog's draft position.
                const first = i === 0 && openingWords;
                const opening = first && heardThrough > time && time < Math.min(75, duration / 2);
                const repair = opening && right?.[2] === "voice" && Math.abs(right[1] - time) < .6 &&
                    (!marks[1] || marks[1][1] > time) && keys[right[0]] === keys[0];
                if (opening && (!right || repair || time < right[1] - .6)) {
                    candidates.push({ ...hit, distance: 0, score: hit.score + 1, repair });
                    continue;
                }
                if (right?.[1] <= time + .45) continue;
                const distance = replace ? existing[1] - time : distanceFromGuide(i, time, left, right);
                // A unique long phrase can recover after whole missing lines,
                // even when the old duration-based guide is far behind.
                const recover = !strict && lyrics.estimated && hits.length === 1 && left && !weak &&
                    hit.letters >= 15 && hit.hits >= 3 && !repeats.has(keys[i]);
                if (!recover && distance >= Math.min(35, duration / 3)) continue;
                const near = align ? neighborDistance(i, time, pos, left, right) : Infinity;
                // Short lines and early two-word prefixes can follow a
                // verified phrase. They cannot verify a candidate or an intro.
                if (weak && (!timing.verified || near > .35 || strict)) continue;
                candidates.push({ ...hit, distance, near, ambiguous: first && repeatedOpening && !opening });
            }
            candidates.sort((a, b) => b.score - a.score || a.distance - b.distance);
            let [best, second] = candidates;
            if (!best) return false;
            if (second?.score === best.score && second.distance - best.distance < 4) {
                // Four seconds used to discard even perfectly recognized
                // consecutive repeats. Require a clear local winner instead.
                const close = candidates.filter(c => c.score === best.score && c.near <= .42);
                if (close.length !== 1) return null;
                best = close[0];
            }
            if (best.ambiguous) return false;
            if (best.repair) marks.shift();
            return insert(best.i, time, "voice", true, best.end);
        }

        function retryPending() {
            // A following phrase may resolve the end of a refrain, including
            // across decoder windows. Work backwards from that new anchor.
            for (let k = pending.length - 1; k >= 0; k--) {
                const { hits, time } = pending[k];
                if (place(hits, time, 0) !== null) pending.splice(k, 1);
            }
        }

        function matchRepeat(window, origin, end) {
            // Only a recognized line can teach the matcher. A match on the
            // backing alone must never identify a song or start the intro.
            let pos = marks.length;
            while (pos && marks[pos - 1][1] >= end) pos--;
            for (let k = pos - 1; k >= 0 && marks[k][1] >= origin; k--) {
                const [i, start, source, until] = marks[k];
                const key = keys[i];
                if (source !== "voice" || !(until - start >= .75) || !repeats.has(key) || patterns.has(key)) continue;
                const pattern = audioRepeats.template(window, start - origin);
                if (!pattern) continue;
                if (patterns.size >= 24) patterns.delete(patterns.keys().next().value);
                patterns.set(key, pattern);
            }
            const left = marks[pos - 1], right = marks[pos];
            if (!left || left[2] === "fragment" || end - left[1] > 10) return false;
            const i = left[0] + 1, pattern = patterns.get(keys[i]);
            if (!pattern || right?.[0] === i) return false;
            const after = Math.max(left[1] + .65, left[3] || 0) - origin;
            const start = audioRepeats.locate(window, pattern, after);
            if (start == null) return false;
            const time = origin + start;
            if (neighborDistance(i, time, pos, left, right) > .35) return false;
            return insert(i, time, "repeat");
        }

        function matchFileRepeats(regions, spoken) {
            if (!timing.verified) return;
            const groups = new Map();
            let pos = 0;
            for (const [n, [time, end, group]] of regions.entries()) {
                if (group == null) continue;
                while (pos < marks.length && marks[pos][1] < time - .4) pos++;
                const left = marks[pos - 1], right = marks[pos];
                const item = groups.get(group) || { keys: new Set(), occurrences: [], bounded: 0 };
                groups.set(group, item);
                if (right && right[1] <= time + .4) {
                    if (right[2] === "voice" || right[2] === "manual") {
                        item.keys.add(keys[right[0]]);
                        item.identified = true;
                    }
                    continue;
                }
                if (left?.[3] > time || right?.[1] < end) continue;
                // A wholly misheard phrase needs independent evidence:
                // the same audio in two separate one-line gaps, both
                // bounded by recognized words, with actual speech in them.
                if (left?.[2] === "voice" && right?.[2] === "voice" && right[0] === left[0] + 2 &&
                    Math.abs(regions[n - 1]?.[0] - left[1]) <= .4 && Math.abs(regions[n + 1]?.[0] - right[1]) <= .4) {
                    item.keys.add(keys[left[0] + 1]);
                    if (spoken.has(time)) item.bounded++;
                }
                item.occurrences.push([time, end]);
            }
            let changed = false;
            for (const item of groups.values()) {
                if (item.keys.size !== 1 || (!item.identified && item.bounded < 2)) continue;
                const [key] = item.keys;
                if (!key || !repeats.has(key)) continue;
                for (const [time, end] of item.occurrences) {
                    const nextMark = marks.findIndex(m => m[1] > time);
                    const k = nextMark < 0 ? marks.length : nextMark;
                    const left = marks[k - 1], right = marks[k];
                    if (!left || left[2] === "fragment" || left[3] > time || right?.[1] < end) continue;
                    const i = left[0] + 1;
                    if (keys[i] !== key || neighborDistance(i, time, k, left, right) > .35) continue;
                    if (insert(i, time, "repeat", true, end)) changed = true;
                }
            }
            if (changed) apply();
        }
        // An ASR word can stretch across an entire following phrase, most
        // often at a language change. Only shorten such an end when a
        // measured silence separates the two passages. Never move an onset.
        function boundEnds(regions) {
            if (!timing.verified) return;
            let pos = 0, changed = false;
            for (let n = 0; n + 1 < regions.length; n++) {
                const [start, end] = regions[n], next = regions[n + 1][0];
                while (pos < marks.length && marks[pos][1] < start - .4) pos++;
                const mark = marks[pos];
                if (mark?.[2] !== "voice" || mark[1] > start + .4 || mark[1] >= end ||
                    next - end < .35 || !(mark[3] >= next)) continue;
                mark[3] = end;
                changed = true;
            }
            if (changed) apply();
        }
        const timing = {
            lineCount: phrases.length,
            get value() {
                if (!value) {
                    const manual = marks.some(m => m[2] === "manual");
                    const base = lyrics.estimated || manual ? retime(lyrics.lines, marks, duration, lyrics.estimated)
                        : checkCues && !offset ? checkedCues(lyrics.lines, marks, keys, duration) : lyrics.lines;
                    const lines = offset ? base.map(row => ({ ...row,
                        fromSec: Math.max(0, Math.min(duration, row.fromSec + offset)),
                    })) : base;
                    // Even an identified fragment of the first line is not
                    // evidence for the time of its first word.
                    value = lines === lyrics.lines ? lyrics : { ...lyrics,
                        ...(lyrics.estimated && { untimed: marks[0]?.[0] !== 0 || marks[0][2] === "fragment" }),
                        adjusted: manual || offset ? "manual" : "voice", lines };
                }
                return value;
            },
            // A missing opening must not pin the entire song to line zero.
            // Keep the intro still on initial play and on every backward seek.
            // A later recognized phrase can start following on its own.
            at(position) {
                const base = this.value;
                if (!Number.isFinite(position)) return base;
                if (selection != null) {
                    const row = base.lines[selection];
                    if (position < row.fromSec || (lastPreview != null && position + .3 < lastPreview) ||
                        marks.some(([i]) => i >= selection && position >= base.lines[i].fromSec)) selection = undefined;
                    lastPreview = position;
                    if (selection != null) return preview ??= { ...base, untimed: false, approximate: true,
                        lines: base.lines.map((line, i) => i === selection ? { ...line, seekOnly: false }
                            : marks.length ? line : { ...line, seekOnly: true }) };
                }
                if (!base.untimed || !marks.length || position < base.lines[marks[0][0]].fromSec) return base;
                return partial ??= { ...base, untimed: false };
            },
            // An explicit jump can preview a still unmarked line. It never
            // creates an audio match or writes an inferred time to storage.
            preview(index) {
                preview = lastPreview = undefined;
                const line = Number.isInteger(index) && this.value.lines[index];
                selection = lyrics.estimated && line && !line.anchored ? index : undefined;
            },
            language,
            checkCues,
            selection: "auto",
            alternate: !strict ? alternate : null,
            // A language hint cannot verify a catalog match. For ambiguous
            // remixes keep the decoder independent of the suggested text.
            get guide() { return !strict && (checkCues || lyrics.exactCredits || lyrics.estimated) ? this.language : null; },
            trustedText: !!((lyrics.exactCredits || lyrics.provider === "Яндекс Музыка") && !strict),
            chooseLanguage(code) {
                if ((code !== "auto" && !local.supports(code)) || code === this.selection) return;
                local.resetFile(this);
                pending.length = 0;
                this.selection = code;
                this.language = code === "auto" ? language : code;
                this.alternate = code === "auto" && !strict ? alternate : null;
            },
            matchRepeat: lyrics.estimated && !strict && repeats.size ? matchRepeat : null,
            matchFileRepeats: align && !strict && repeats.size ? matchFileRepeats : null,
            boundEnds: align ? boundEnds : null,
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
                return ((!lyrics.estimated && !checkCues) || (marks.length === phrases.length &&
                    marks.every(m => m[2] !== "fragment"))) && timing.verified;
            },
            // Unknown lines occupy the gap between real cues, regardless
            // of the estimates used by the seek buttons.
            needsReview(from, until) {
                if (!align) return false;
                let next = 0;
                for (const [i, time, source] of marks) {
                    if (source === "fragment") continue;
                    if (i > next && time > from) return true;
                    if (time >= until) return false;
                    next = i + 1;
                }
                return next < phrases.length && from < duration;
            },
            reset() {
                local.resetFile(timing);
                pending.length = 0;
                patterns.clear();
                marks = [];
                selection = undefined;
                offset = 0;
                apply();
            },
            mark(index, time) { return Number.isFinite(time) && insert(index, time - offset, "manual"); },
            match(words, origin, length, input, onset) {
                if (!Array.isArray(words)) return;
                // An aligned transcript passes its checked duration. Direct
                // decoder callbacks pass their language and own the coverage.
                const heardThrough = Number.isFinite(input) ? input : local.heardThrough(timing);
                const heard = words.flatMap(word => typeof word?.text === "string" &&
                    Number.isFinite(word.start) && word.start >= 0 && word.start < length
                    ? tokens(word.text).map(text => ({ text, start: word.start, end: word.end })) : []);
                evidence.hear(heard);
                let changed = false;
                for (let j = 0; j < heard.length; j++) {
                    const { start } = heard[j];
                    if (!Number.isFinite(start) || start < 0 || start >= length) continue;
                    const time = origin + start;
                    const isolated = j === 0 && Number.isFinite(onset) && Math.abs(onset - time) <= .22 &&
                        timing.verified && align && !strict;
                    const hits = [];
                    for (const i of byStart.get(heard[j].text) || []) {
                        const first = i === 0 && openingWords;
                        const line = phrases[i];
                        const match = matchStart(first || line, heard, j, line.length, 0, isolated) ||
                            (!first && (line.length === 1 || isolated) && line[0].length >= 6 &&
                                { weak: true, score: 2, end: heard[j].end });
                        if (!match || (first && (match.weak || match.hits < 3 || !match.distinct))) continue;
                        hits.push({ ...match, i, end: origin + Math.min(length, match.end) });
                    }
                    // An isolated passage supplies a measured onset. If the
                    // decoder substituted the first word, require a long
                    // matching suffix immediately after that substitution.
                    if (isolated && heard[1] && heard[1].start - start <= .85) {
                        for (const { i, offset: wordIndex } of byInner.get(heard[1].text) || []) {
                            const line = phrases[i];
                            if (wordIndex !== 1 || line[0] === heard[0].text) continue;
                            const match = matchStart(line, heard, 1, line.length, 1);
                            if (!match || match.weak || match.hits < 3 || match.letters < 12) continue;
                            hits.push({ ...match, i, score: match.score - 1, end: origin + Math.min(length, match.end) });
                        }
                    }
                    if (hits.length) {
                        const placed = place(hits, time, heardThrough);
                        if (placed) { changed = true; continue; }
                        if (placed === null && align && hits.length <= 64 &&
                            !pending.some(item => Math.abs(item.time - time) < .45)) {
                            pending.push({ hits, time });
                            if (pending.length > 24) pending.shift();
                        }
                    }
                    const fragment = lyrics.estimated && findFragment(heard, j);
                    if (!fragment) continue;
                    const { index, last } = fragment;
                    if (!Number.isFinite(last.start) || last.start >= length || last.start < start || last.start - start > 4) continue;
                    const pos = insertionPoint(index), left = marks[pos - 1], right = marks[pos];
                    if (right?.[0] === index || left?.[1] >= time - .45 || right?.[1] <= time + .45) continue;
                    if (distanceFromGuide(index, time, left, right) >= Math.min(35, duration / 3)) continue;
                    if (insert(index, time, "fragment", true, origin + Math.min(length, last.end))) changed = true;
                }
                if (changed) retryPending();
                if (changed) apply();
            },
        };

        function insert(index, time, source, restoring = false, end) {
            if (!Number.isInteger(index) || index < 0 || index >= phrases.length ||
                !Number.isFinite(time) || time < 0 || (index && !time) || time >= duration ||
                !["manual", "voice", "fragment", "repeat"].includes(source)) return false;
            if (source === "manual") {
                const conflicts = ([i, t]) => i === index || (i < index ? t >= time : t <= time);
                if (marks.some(m => conflicts(m) && m[2] === "manual" && m[0] !== index)) return false;
                marks = marks.filter(m => !conflicts(m));
            }
            const pos = insertionPoint(index);
            if (source === "voice" && marks[pos]?.[0] === index && marks[pos][2] === "fragment" &&
                time <= marks[pos][1] && !(marks[pos - 1]?.[1] >= time)) marks.splice(pos, 1);
            if (marks[pos]?.[0] === index || marks[pos - 1]?.[1] >= time || marks[pos]?.[1] <= time) return false;
            const entry = [index, time, source];
            if (Number.isFinite(end) && end > time && end <= duration) entry.push(end);
            marks.splice(pos, 0, entry);
            if (!restoring) apply();
            return true;
        }

        function apply(save = true) {
            partial = preview = undefined;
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
                if (version !== timingVersion && lyrics.estimated && m[2] !== "manual" &&
                    (((version || 0) < 2 && m[0] === 0) || repeats.has(keys[m[0]]))) continue;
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
        let size = 0, pending = false, generation = 0, retryAt = 0, windows, duration, trackId, early;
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
                early = false;
                generation++;
            }
            if (next !== source || timing !== target || speed !== factor || scale !== timeScale) {
                stop();
                timing = target;
                trackId = track.id;
                if (!target.autoListen) bridge.warmLyrics?.(target.language)?.catch(() => {});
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
                early = false;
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
                early = false;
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
            const tail = remaining <= (target.autoListen && !target.alignment ? .25 : .65);
            // Buffer the opening while the catalogs answer. If a lookup
            // outlasts the rolling buffer, keep private evidence as before.
            if (target.awaitingLyrics && !tail && size < samples.length - rate * .5) return;
            // Retry at 3.25 s instead of waiting for a whole 5 s window.
            // Keep enough context to hear the first complete phrase.
            const checking = target.draft && !target.heard && !target.alignment?.verified;
            const first = normalPitch && remaining >= 1 ? ((checking || early) && scale === 1 ? 2 : 2.25) : 5;
            // Short openings can be complete after 1.5 s. Keep every sample
            // for the normal retry when the first phrase is still incomplete.
            if (!early && !pending && !windows && speed === 1 && target.draft && target.alignment &&
                !tail && size >= sampleRate * 1.5 && size < sampleRate * first) {
                early = true;
                submit(0, true);
                return;
            }
            const rolling = normalPitch && (windows === 1 || !checking) ? sampleRate * 3.25 : samples.length;
            const needed = tail ? sampleRate : windows === 0 ? first * sampleRate : rolling;
            if (pending || size < needed) return;
            // While waiting for the voice, check the last five seconds twice
            // as often. Silent windows skip the decoder altogether.
            const alignment = target.draft ? target.alignment : target;
            const overlap = checking ? (target.speech === false ? 4.25 : 3.5) : alignment ? 2.75 : 2.25;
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
            const verify = target.autoListen && !target.alignment;
            if (peak < .003) {
                local.recordAudio(target, origin, length * scale, duration);
                target.speech = false;
                if (verify && target.checkedLive(origin, length * scale)) changed?.(target);
                return;
            }
            const alignment = target.draft ? target.alignment : target;
            const window = alignment?.matchRepeat && scale === 1 ? audioRepeats.describe(pcm) : null;
            // A streaming track may never expose a complete file. Interleave
            // a second language on overlapping windows of unresolved lyrics,
            // without queuing more jobs or changing a manual language choice.
            const primary = target.language;
            const alternate = target.draft ? target.reviewLanguage : alignment.alternate;
            const secondary = alternate && alternate !== primary && windows % 3 === 2 &&
                alignment?.needsReview(origin, origin + length * scale);
            const request = { language: secondary ? alternate : primary, pcm: pcm.buffer,
                ...(verify && target.accurate && { accurate: true }),
                ...(verify && { verify: true }), ...(!secondary && target.detect && { detect: true }),
                ...(alternate && { partner: secondary ? primary : alternate }) };
            pending = bridge.recognizeLyrics(request).then(result => {
                if (stamp === generation && target === timing && primary === target.language &&
                    (!target.draft || target.alignment === alignment)) {
                    const words = Array.isArray(result) ? result : result?.words;
                    if (!Array.isArray(words)) retryAt = Date.now() + 2000;
                    else if (verify && request.detect && result.detected === null && !words.length) {
                        // The next overlapping sample still contains the intro.
                        // A language probe alone did not transcribe it.
                        target.detectFailed?.();
                        target.speech = false;
                    } else {
                        local.recordAudio(target, origin, length * scale, duration);
                        target.speech = words.length > 0;
                        if (verify || request.detect) target.observeVoice?.(result.detected ?? result.language, words, result.check, origin);
                        const scaled = scale === 1 ? words : words.map(word => ({
                            text: word.text, start: word.start * scale, end: word.end * scale,
                        }));
                        if (secondary && words.length) alignment.match(scaled, origin, length * scale, local.heardThrough(target));
                        else if (words.length) {
                            const check = verify && Array.isArray(result.check) ? result.check.map(word => ({
                                text: word.text, start: word.start * scale, end: word.end * scale,
                            })) : undefined;
                            target.match(scaled, origin, length * scale, target.language, partial, check);
                        }
                        const complete = verify && (!words.length || Array.isArray(result.check)) &&
                            target.checkedLive(origin, length * scale);
                        const repeated = window && alignment.matchRepeat(window, origin, origin + length);
                        if (words.length || repeated || complete) changed?.(target);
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
