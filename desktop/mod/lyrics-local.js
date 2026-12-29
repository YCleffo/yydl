"use strict";

(() => {
    const scripts = { hy: /[Ա-Ֆա-և]/u, ru: /[а-яё]/iu, en: /[a-z]/i };
    const punctuation = /[.!?…։]$/u;
    // Both Armenian spellings of "ev" occur in catalogs and in TinyASR.
    const wordsOf = text => text.toLowerCase().replace(/ё/g, "е").replace(/և|եւ/g, "եվ")
        .replace(/[՜՛՞]/g, "").match(/[\p{L}\d]+/gu) || [];
    const sameWord = (a, b) => wordsOf(a.text).join("") === wordsOf(b.text).join("");
    const agrees = (a, b) => a && b && Math.abs(a.start - b.start) < .25 && sameWord(a, b);
    const samePair = (a, i, b, j) => agrees(a[i], b[j]) && agrees(a[i + 1], b[j + 1]) && !sameWord(a[i], a[i + 1]);
    const startsLine = (previous, next) => !previous || next.start - previous.end > .8 || punctuation.test(previous.text);

    function trimPartial(words, edge) {
        // Finishing a cut-off decoder window can produce a guessed ending
        // compressed into its last few frames. The next window has more context.
        const last = words.at(-1);
        if (!last || edge - last.end > .5) return;
        let index = words.length - 1;
        while (index && !startsLine(words[index - 1], words[index])) index--;
        if (last.end - words[index].start < .6 && last.end - last.start < .09) words.length = index;
        else if (/(?:\.\.\.|…)$/u.test(last.text)) {
            if (last.end - words[index].start < 1.6) words.length = index;
            else while (words.length > index && words.at(-1).end > edge - .65) words.pop();
        } else {
            while (words.length > index && words.at(-1).end > edge - .65 &&
                words.at(-1).end - words.at(-1).start < .1) words.pop();
        }
    }

    function overlap(tokens, added, origin) {
        const edge = added[0], last = added.at(-1);
        let lo = 0, hi = tokens.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (tokens[mid].start < edge.start) lo = mid + 1;
            else hi = mid;
        }
        const before = tokens[lo - 1], after = tokens[lo];
        const clipped = edge.start - origin < .2;
        const rightMatch = agrees(after, edge);
        // If the window starts inside a known phrase, its first prediction
        // may just be the tail of the preceding word. Rejoin on two matching
        // words, regardless of the decoder's delay in emitting that tail.
        if (!rightMatch && before?.start < origin && after && !startsLine(before, after)) {
            for (let i = 1; i + 1 < added.length && added[i].start - origin < .8; i++) {
                if (!samePair(added, i, tokens, lo)) continue;
                if (!sameWord(added[i - 1], added[i])) added.splice(0, i, before);
                break;
            }
        }
        const first = added[0];
        // Join across window edges, never collapse repeats inside one window.
        const leftMatch = before && sameWord(before, first) &&
            (first.start - before.start < .25 || before.end >= first.start);
        if (leftMatch && (!rightMatch || first.start - before.start < after.start - first.start)) lo--;
        else if (!rightMatch && before && before.end > first.start + .06 &&
            (first.start - before.start < .3 || before.end > first.end)) lo--;
        const until = Math.max(last.start + .07, last.end - .04);
        while (hi < tokens.length && tokens[hi].start < until) hi++;
        if (tokens[hi] && tokens[hi].start - last.start < .22 && sameWord(tokens[hi], last) &&
            (hi === lo || !sameWord(tokens[hi - 1], last))) hi++;
        const old = tokens[lo];
        if (old && hi > lo && (Math.abs(first.start - old.start) < .25 || (old === before && leftMatch))) {
            // A word clipped at the left edge loses its beginning or gains
            // a capital letter. Prefer the earlier, complete observation.
            if (sameWord(first, old) || (clipped && old.start < origin && old.end > origin)) added[0] = old;
        }
        const tail = tokens[hi - 1];
        if (hi > lo && added.length > 1 && punctuation.test(tail.text) && !punctuation.test(last.text) &&
            Math.abs(last.start - tail.start) < .25 && sameWord(tail, last)) added[added.length - 1] = tail;
        return { lo, hi };
    }
    // A caption or artist name is available before the first audio frame.
    // A Latin spelling alone (e.g. a transliterated title) can be misleading.
    function languageOf(text) {
        if (scripts.hy.test(text)) return "hy";
        if (scripts.ru.test(text)) return "ru";
        return scripts.en.test(text) ? "en" : null;
    }

    function preferredLanguage(track, profile) {
        const { title = "", artist = "" } = track;
        if (Object.hasOwn(scripts, track.vocalLanguage)) return track.vocalLanguage;
        if (scripts.hy.test(title) || scripts.hy.test(artist)) return "hy";
        if (scripts.ru.test(title)) return "ru";
        const description = profile?.description;
        const bio = (typeof description === "string" ? description :
            typeof description?.text === "string" ? description.text : "").slice(0, 1000);
        if (/армянск|из Армении|\bArmenian\b|на армянском/iu.test(bio)) return "hy";
        if (/англоязычн|на английском|in English/iu.test(bio)) return "en";
        if (scripts.ru.test(artist) || /русскоязычн|на русском|российск/iu.test(bio)) return "ru";
        // A transliterated Armenian surname is a useful hint for an otherwise
        // ambiguous single-word title. Never start a language classifier.
        if (/\b[a-z]{4,}yan\b/i.test(artist) && !/\s/.test(title.trim())) return "hy";
        if (/\b(?:the|you|my|your|me|we|she|he|is|don't|with|love|into|this|that|for|and|of)\b/i.test(title)) return "en";
        return "ru";
    }

    // Match each word at most once in the second decoding. A repeated syllable
    // or a recognition at a different point in the song is not confirmation.
    function corroborate(words, check) {
        let next = 0;
        for (const word of words) {
            while (next < check.length && check[next].start < word.start - .35) next++;
            for (let i = next; i < check.length && check[i].start <= word.start + .35; i++) {
                if (!sameWord(word, check[i])) continue;
                word.supported = true;
                next = i + 1;
                break;
            }
        }
    }

    // This is a conservative consistency test, not a probability of correctness.
    // Reject the entire candidate on sparse speech, decoder loops, or a weak
    // phrase. Never trim a suspect passage and present the rest as a full text.
    function finalTranscript(tokens, duration) {
        if (tokens.length < Math.max(8, duration * .35) ||
            tokens.at(-1).end - tokens[0].start < duration * .4 ||
            tokens.filter(word => word.supported).length < tokens.length * .92) return null;
        const keys = tokens.map(word => wordsOf(word.text).join(""));
        if (new Set(keys).size < 6) return null;
        const lines = [];
        let last, count = 0, hits = 0;
        for (const [index, word] of tokens.entries()) {
            if (last && word.start <= last.start) return null;
            for (let n = 1; n <= 4 && index + 1 >= 3 * n; n++) {
                let k = 0;
                while (k < 2 * n && keys[index - k] === keys[index - k - n]) k++;
                if (k === 2 * n) return null;
            }
            if (startsLine(last, word) || lines.at(-1).text.length + 1 + word.text.length > 54) {
                if (hits < count * .8 || lines.length >= 1000) return null;
                count = hits = 0;
                lines.push({ text: word.text, fromSec: word.start });
            } else lines.at(-1).text += " " + word.text;
            count++;
            if (word.supported) hits++;
            last = word;
        }
        if (hits < count * .8 || lines.length < 2) return null;
        return { lines, provider: "Авторасшифровка", generated: true };
    }

    // Live words are private evidence for catalog timing. Only a complete,
    // independently checked file can produce a displayable transcription.
    function createTranscript(track, selection, profile) {
        const automatic = !Object.hasOwn(scripts, selection);
        let hint = automatic ? preferredLanguage(track, profile) : selection;
        const tokens = [];
        let value = null, firstOrigin, confirmed = false;
        return {
            get selection() { return this.language; },
            get language() { return (automatic && this.alignment?.guide) || hint; },
            get heard() { return tokens.length > 0; },
            get confirmed() { return confirmed; },
            updateProfile(next) {
                // The client sometimes resolves the artist after the track.
                // Never change the language under a manual choice or words.
                if (!automatic || this.heard || this.alignment?.guide || !next?.description || profile === next) return;
                profile = next;
                const language = preferredLanguage(track, profile);
                if (language === hint) return;
                hint = language;
                if (this.coverage || this.offline) resetFile(this);
            },
            draft: true,
            get value() { return value; },
            clearEvidence() {
                tokens.length = 0;
                value = firstOrigin = null;
                confirmed = false;
            },
            finalize() {
                if (this.scanned && !this.alignment && confirmed)
                    value = finalTranscript(tokens, track.duration);
            },
            align(target) {
                // A late catalog hit consumes words already heard without restarting capture.
                if (this.alignment === target) return;
                const previous = this.language;
                this.alignment = target;
                if (previous !== this.language) {
                    // Discard stale jobs when exact catalog words give a
                    // different script. The decoded local audio is reusable.
                    resetFile(this);
                }
                if (target && tokens.length && (!automatic || this.language !== "en" || confirmed))
                    target.match(tokens, 0, track.duration, heardThrough(this));
            },
            get complete() {
                return this.alignment?.complete;
            },
            match(words, origin, length, language = this.language, partial = false, check) {
                if (value || language !== this.language) return;
                const added = [];
                for (const word of words) {
                    if (typeof word?.text !== "string" || !Number.isFinite(word.start) ||
                        word.start < 0 || word.start >= length || origin + word.start >= track.duration) continue;
                    const text = word.text.trim().slice(0, 100);
                    if (!scripts[language].test(text) && !/^\d+[.,!?։]?$/u.test(text)) continue;
                    const start = origin + word.start;
                    const end = Number.isFinite(word.end) && word.end >= word.start
                        ? origin + Math.min(length, word.end) : start + .25;
                    added.push({ text, start, end });
                }
                added.sort((a, b) => a.start - b.start);
                if (partial) trimPartial(added, origin + length);
                if (Array.isArray(check)) corroborate(added, check
                    .filter(w => typeof w?.text === "string" && Number.isFinite(w.start) && w.start >= 0 && w.start < length)
                    .map(w => ({ text: w.text, start: origin + w.start })).sort((a, b) => a.start - b.start));
                if (!added.some(word => scripts[language].test(word.text))) return;
                const previouslyConfirmed = confirmed;
                if (firstOrigin == null) firstOrigin = origin;
                else if (Math.abs(origin - firstOrigin) >= 1) {
                    // The initial window and its longer overlapping retry start
                    // at the same time. They are not independent observations.
                    confirmed = true;
                }
                // A seek can land in the middle of an old window. Keep words
                // on either side of the new interval and replace just its overlap.
                const { lo, hi } = overlap(tokens, added, origin);
                if (!automatic || language !== "en" || confirmed) {
                    if (language === "en" && confirmed && !previouslyConfirmed)
                        this.alignment?.match(tokens, 0, track.duration, heardThrough(this));
                    if (this.alignment) {
                        // A phrase can straddle two short windows. Reuse a few
                        // contiguous words, keeping their original timestamps.
                        let first = lo;
                        let next = added[0];
                        while (first > 0 && lo - first < 4) {
                            const word = tokens[first - 1];
                            if (next.start < word.end - .1 || next.start - word.end > .8) break;
                            first--;
                            next = word;
                        }
                        const span = first === lo ? added : tokens.slice(first, lo).concat(added);
                        this.alignment.match(span, 0, track.duration, heardThrough(this));
                    }
                }
                const room = 6000 - (tokens.length - (hi - lo));
                if (!room) return;
                if (hi - lo === added.length && added.every((word, i) => {
                    const old = tokens[lo + i];
                    return word.supported === old.supported && word.text === old.text && Math.abs(old.start - word.start) < .1 && Math.abs(old.end - word.end) < .1;
                })) return;
                tokens.splice(lo, hi - lo, ...added.slice(0, room));
            },
        };
    }

    // Both decoders revisit overlapping audio. A seek must not count as
    // listening to everything from the beginning of the track.
    const coverage = new WeakMap();
    function heardThrough(target) {
        const first = coverage.get(target)?.[0];
        return first && first[0] < 1 ? first[1] : 0;
    }

    function addInterval(ranges, from, end) {
        let start = 0;
        while (start < ranges.length && ranges[start][1] < from - .001) start++;
        let after = start;
        while (after < ranges.length && ranges[after][0] <= end + .001) {
            from = Math.min(from, ranges[after][0]);
            end = Math.max(end, ranges[after++][1]);
        }
        ranges.splice(start, after - start, [from, end]);
    }

    function recordAudio(target, from, length, duration) {
        const end = Math.min(duration, from + length);
        if (!(from >= 0 && end > from)) return;
        const ranges = coverage.get(target) || [];
        addInterval(ranges, from, end);
        coverage.set(target, ranges);
        target.checked = ranges.reduce((sum, range) => sum + range[1] - range[0], 0);
    }

    const finished = target => target.scanned || (target.draft ? target.complete : target.marks.length === target.lineCount);
    const needsVerification = target => !!target.draft && !target.alignment;

    function resetFile(target) {
        coverage.delete(target);
        target.checked = 0;
        target.clearEvidence?.();
        target.offline = target.coverage = null;
        target.scanned = target.unavailable = false;
    }

    function needsLive(target, position) {
        if (!target || finished(target)) return false;
        if (needsVerification(target) && !target.buffering) return false;
        if (target.coverage?.ranges.some(([start, end]) => position >= start && position < end)) return false;
        // Keep the live sampler available on a miss or a stalled decoder.
        const activity = target.offline?.activity;
        return activity == null || Date.now() - activity > 2000;
    }

    function nextWindow(file, position) {
        // Prioritize a seek, then fill every gap from the beginning. The
        // decoder overlaps two seconds to join words at window boundaries.
        if (position > 8 && position < file.end && !file.ranges.some(([a, b]) => position >= a && position <= b))
            return position - 2;
        const first = file.ranges[0];
        return first?.[0] === 0 ? Math.max(0, first[1] - 2) : 0;
    }

    function createLocalAnalyzer(bridge, changed) {
        // Serialize small batches, not whole tracks. The current song and its
        // successor both advance even if the playback clock never ticks.
        let tail = Promise.resolve();
        return async function prepare(track, target, valid, blob) {
            if (target.buffering) return;
            const verify = needsVerification(target);
            // A previous timing-only job may have stopped at the last known
            // line. Its words and coverage cannot certify a transcription.
            if (verify && (target.coverage || target.heard) && !target.coverage?.verify) resetFile(target);
            if (blob && blob !== target.lastBlob) {
                target.lastBlob = blob;
                if (target.unavailable || (target.offline && !target.offline.started)) resetFile(target);
            }
            if (!bridge.analyzeLyricsAudio || !target.language || target.unavailable || finished(target)) return;
            const position = Math.max(0, track.position || 0);
            if (target.offline?.active()) {
                target.offline.position = position;
                return;
            }
            // A paste or late catalog match during transcription switches
            // the next window to timing only. Keep the confirmed coverage,
            // discard results still in flight under the previous mode.
            const job = target.offline = { position, active: () =>
                target.offline === job && verify === needsVerification(target) && valid(target) };
            const file = target.coverage ??= { ranges: [], end: track.duration, verify };
            if (!verify) file.verify = false;
            async function batch() {
                if (!job.active() || finished(target)) return;
                const start = nextWindow(file, job.position);
                const { id, duration, artist, title } = track;
                const request = { id, duration, artist, title, start, language: target.language, blob, verify };
                let advanced = false;
                const ok = await bridge.analyzeLyricsAudio(request, (words, origin, length, progress, language, check) => {
                    if (!job.active() || finished(target)) return false;
                    if (!words) return true;
                    if (!Array.isArray(words) || (language && language !== request.language) ||
                        !Number.isFinite(origin) || origin < 0 || !Number.isFinite(length) || length < 0 ||
                        origin + length > duration + 1.5) return false;
                    job.activity = Date.now();
                    job.started ??= job.activity;
                    if (!(length > 0)) return true;
                    const until = origin + length;
                    if (progress === 100) {
                        if (Math.abs(until - duration) > 1.5) return false;
                        file.end = until;
                        file.finished = true;
                    }
                    if (!file.ranges.some(([a, b]) => origin >= a && until <= b)) advanced = true;
                    addInterval(file.ranges, origin, until);
                    recordAudio(target, origin, length, track.duration);
                    target.speech = words.length > 0;
                    if (words.length) target.match(words, origin, length, language, progress < 100, check);
                    changed?.(target);
                    return !finished(target);
                });
                if (!job.active() || finished(target)) return;
                if (!ok || !advanced) target.unavailable = true;
                else if (file.finished && file.ranges[0][0] === 0 && file.ranges[0][1] >= file.end) {
                    // Commit once the decoder itself has also acknowledged the
                    // final batch. A last-page callback alone is not success.
                    target.scanned = true;
                    if (verify) target.finalize();
                }
            }
            try {
                while (job.active() && !finished(target) && !target.unavailable) {
                    // Enqueue only the next slice. A change of track or
                    // language cancels the rest, including stale callbacks.
                    const next = tail.then(batch);
                    tail = next.catch(() => {});
                    await next;
                }
            } catch {
                if (job.active()) target.unavailable = true;
            } finally {
                if (target.offline === job) {
                    target.offline = null;
                    changed?.(target);
                }
            }
        };
    }

    const api = { languageOf, preferredLanguage, wordsOf, createTranscript, createLocalAnalyzer, needsLive, resetFile, recordAudio, heardThrough,
        supports: language => Object.hasOwn(scripts, language) };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLocalLyrics = api;
})();
