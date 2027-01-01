"use strict";

(() => {
    const { scripts, languageOf, languagesOf } = typeof module !== "undefined" && module.exports
        ? require("./lyrics-languages.js") : globalThis.appYaLyricLanguages;
    const punctuation = /[.!?…։]$/u;
    let segmenter;
    function withBoundaries(text) {
        if (!/[\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u.test(text)) return text;
        segmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
        return Array.from(segmenter.segment(text), part => part.segment).join(" ");
    }
    // Both Armenian spellings of "ev" occur in catalogs and in TinyASR.
    // Some catalogs omit Portuguese accents. Fold Latin diacritics only
    // when comparing words, never in the displayed text or in Cyrillic.
    const wordsOf = text => withBoundaries(text.normalize("NFC")).toLowerCase().replace(/ё/g, "е").replace(/և|եւ/g, "եվ")
        .replace(/\p{Script=Latin}+/gu, word => word.normalize("NFD").replace(/\p{M}/gu, ""))
        .replace(/[՜՛՞\u064b-\u065f\u0670]/gu, "")
        .match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+/gu) || [];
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
            if (sameWord(first, old) || (clipped && old.start < origin && old.end > origin))
                added[0] = retainBoundary(old, first);
        }
        const tail = tokens[hi - 1];
        if (hi > lo && added.length > 1 && punctuation.test(tail.text) && !punctuation.test(last.text) &&
            Math.abs(last.start - tail.start) < .25 && sameWord(tail, last)) added[added.length - 1] = retainBoundary(tail, last);
        return { lo, hi };
    }

    function retainBoundary(old, word) {
        return !old.supported && word.supported && agrees(old, word) ? { ...old, supported: true } : old;
    }
    // Metadata is available before the first audio frame.

    function preferredLanguage(track, profile) {
        const { title = "", artist = "" } = track;
        if (supports(track.vocalLanguage)) return track.vocalLanguage;
        if (scripts.hy.test(title) || scripts.hy.test(artist)) return "hy";
        const titleLanguage = languageOf(title);
        if (titleLanguage && titleLanguage !== "en") return titleLanguage;
        const description = profile?.description;
        const bio = (typeof description === "string" ? description :
            typeof description?.text === "string" ? description.text : "").slice(0, 1000);
        if (/армянск|из Армении|\bArmenian\b|на армянском/iu.test(bio)) return "hy";
        if (/англоязычн|на английском|in English/iu.test(bio)) return "en";
        if (/русскоязычн|на русском|российск/iu.test(bio)) return "ru";
        const artistLanguage = languageOf(artist);
        if (artistLanguage && artistLanguage !== "en") return artistLanguage;
        // A transliterated Armenian surname is a useful hint for an otherwise
        // ambiguous single-word title.
        if (/\b[a-z]{4,}yan\b/i.test(artist) && !/\s/.test(title.trim())) return "hy";
        if (/\b(?:the|you|my|your|me|we|she|he|is|don't|with|love|into|this|that|for|and|of)\b/i.test(title)) return "en";
        // Only a warm-up hint. A Latin credit, an opaque title or the UI
        // language cannot identify the voice in the recording.
        return titleLanguage || artistLanguage || "en";
    }

    // Match each word at most once in the second decoding. A repeated syllable
    // or a recognition at a different point in the song is not confirmation.
    function corroborate(words, check, tolerance = .35) {
        let next = 0, hits = 0;
        for (const word of words) {
            while (next < check.length && check[next].start < word.start - tolerance) next++;
            for (let i = next; i < check.length && check[i].start <= word.start + tolerance; i++) {
                if (!sameWord(word, check[i])) continue;
                word.supported = true;
                hits++;
                next = i + 1;
                break;
            }
        }
        return hits;
    }

    // A repeat can resolve one disputed word between two matching pairs.
    // Both occurrences must have their own measured onsets. Do not fill a
    // silence, copy a chorus wholesale, or feed a correction back as evidence.
    function verifyRepeats(tokens) {
        if (tokens.length < 10 || tokens.every(w => w.supported)) return tokens;
        const known = new Map(), pending = [];
        const keys = tokens.map(word => wordsOf(word.text).join(""));
        for (let i = 2; i + 2 < tokens.length; i++) {
            const context = [i - 2, i - 1, i + 1, i + 2];
            if (!context.every(j => tokens[j].supported && keys[j]) ||
                tokens[i + 2].start - tokens[i - 2].start > 4) continue;
            const parts = context.map(j => keys[j]);
            if (new Set(parts).size < 3 || parts.join("").length < 10) continue;
            const key = parts.join(" ");
            if (!tokens[i].supported) pending.push({ key, i });
            else if (!known.has(key)) known.set(key, i);
            else if (keys[known.get(key)] !== keys[i]) known.set(key, -1);
        }
        let result = tokens;
        for (const { key, i } of pending) {
            const j = known.get(key);
            if (j == null || j < 0 || Math.abs(j - i) < 5) continue;
            const shift = tokens[j].start - tokens[i].start;
            if (Math.abs(shift) < 4 || ![-2, -1, 1, 2].every(d =>
                Math.abs(tokens[j + d].start - tokens[i + d].start - shift) <= .16)) continue;
            const word = tokens[i];
            const text = keys[j] === keys[i] ? word.text : word.alternative;
            if (!text || wordsOf(text).join("") !== keys[j]) continue;
            if (result === tokens) result = tokens.slice();
            result[i] = { ...word, text, supported: true };
        }
        return result;
    }

    // Format the same recognized words for the live preview and the finished
    // transcript. Only a measured word onset can start a new display row.
    function transcriptRows(tokens, partial) {
        const lines = [];
        let last, start = 0;
        function flush(end) {
            while (start < end && lines.length < 1000) {
                const next = rowEnd(tokens, start, end);
                const text = tokens.slice(start, next).map(word => word.text).join(" ");
                lines.push({ text, fromSec: tokens[start].start });
                start = next;
            }
        }
        for (const [i, word] of tokens.entries()) {
            if (partial && (!word.supported || (last && word.start <= last.start))) {
                flush(i);
                start = i + 1;
                continue;
            }
            if (startsLine(last, word)) flush(i);
            last = word;
        }
        flush(tokens.length);
        return !partial && start < tokens.length ? null : lines;
    }

    function rowEnd(words, start, end) {
        let width = words[start].text.length;
        let clause, wrap;
        for (let i = start + 1; i < end; i++) {
            const word = words[i], previous = words[i - 1];
            const elapsed = word.start - words[start].start;
            // Keep at least two words on each side of a soft break. Prefer
            // a breath or punctuation over wrapping mid-phrase.
            if (i >= start + 2 && i + 1 < end && word.supported && elapsed >= .75) {
                const pause = word.start - previous.end;
                if (pause >= .45) return i;
                if (width >= 12 && /[,;:،，；：—]$/u.test(previous.text)) clause = i;
                if (!wrap || (width <= 28 && elapsed <= 2.8 && previous.text.length > 2)) wrap = i;
            }
            width += 1 + word.text.length;
            if (clause && (width > 30 || elapsed >= 2.8)) return clause;
            if (wrap && (width > 44 || elapsed >= 3.8 || i - start >= 8)) return wrap;
        }
        return end;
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
        // Keep the original verification windows and publication limit
        // independent of the shorter rows used for playback.
        return { lines: transcriptRows(tokens, false) ?? lines, provider: "Авторасшифровка", generated: true };
    }

    // Publish only corroborated words at their actual onsets. An unknown
    // word or a seek breaks a phrase, without hiding the later phrases.
    function progressiveTranscript(tokens) {
        const lines = transcriptRows(tokens, true);
        // Isolated short scraps between unknown words are not useful lines.
        // Leave short complete sentences and the original catalog intact.
        const readable = lines.filter(row => !/^[\p{Script=Latin}\p{Script=Cyrillic}]{1,4}[,\-]?$/u.test(row.text));
        if (!readable.length) return null;
        return { lines: readable, provider: "Авторасшифровка", generated: true, partial: true };
    }

    // A partial transcript must not satisfy finished() or stop the next
    // decoding window. The stricter complete result remains separate.
    function createTranscript(track, selection, profile) {
        const automatic = !supports(selection);
        let hint = automatic ? preferredLanguage(track, profile) : selection;
        const tokens = [], verifiedLive = [];
        let value = null, preview, firstOrigin, confirmed = false;
        let detected, voiceHits = 0, misses = 0, lastVoice, detectMisses = 0;
        const display = target => target.accurate ? verifyRepeats(tokens) : tokens;
        return {
            get selection() { return automatic ? "auto" : selection; },
            get language() { return (automatic && this.alignment?.guide) || detected || hint; },
            get detect() {
                return automatic && !this.alignment?.guide && !this.alignment?.trustedText &&
                    !supports(track.vocalLanguage) && detectMisses < 2 && (voiceHits < 2 || misses >= 2);
            },
            get detected() { return voiceHits >= 2 && misses < 2 ? detected : null; },
            detectFailed() {
                if (!automatic || detected || this.alignment?.guide || this.alignment?.trustedText ||
                    supports(track.vocalLanguage)) return;
                detectMisses++;
            },
            observeVoice(code, words, check, origin) {
                if (!automatic || this.alignment?.guide || this.alignment?.trustedText || supports(track.vocalLanguage)) return;
                if (supports(code) && detected !== code) {
                    // Discard a false start before it makes it onto the screen.
                    // A later language change keeps already verified phrases.
                    if (this.language !== code && voiceHits < 2 && !confirmed) this.clearEvidence();
                    detected = code;
                    lastVoice = undefined;
                    voiceHits = 0;
                    detectMisses = 0;
                }
                if (!detected) return;
                const supported = Array.isArray(check) ? corroborate(words.map(w => ({ ...w })), check) : words.length;
                if (!supported || supported < words.length * .4) {
                    misses++;
                    return;
                }
                misses = 0;
                if (lastVoice == null || Math.abs(origin - lastVoice) >= 1) {
                    voiceHits++;
                    lastVoice = origin;
                }
            },
            get reviewLanguage() { return automatic && this.alignment?.alternate || this.language; },
            get heard() { return tokens.length > 0; },
            get confirmed() { return confirmed; },
            updateProfile(next) {
                // The client sometimes resolves the artist after the track.
                // Never change the language under a manual choice or words.
                if (!automatic || detected || this.heard || this.alignment?.guide || !next?.description || profile === next) return;
                profile = next;
                const language = preferredLanguage(track, profile);
                if (language === hint) return;
                hint = language;
                if (this.coverage || this.offline) resetFile(this);
            },
            draft: true,
            get value() { return value; },
            get preview() {
                if (!this.autoListen || this.alignment || this.referencePending || this.preparing || value ||
                    (automatic && !confirmed)) return null;
                if (preview === undefined) preview = progressiveTranscript(display(this));
                return preview;
            },
            clearEvidence() {
                tokens.length = 0;
                verifiedLive.length = 0;
                value = firstOrigin = null;
                preview = undefined;
                confirmed = false;
                detected = lastVoice = undefined;
                voiceHits = misses = detectMisses = 0;
            },
            checkedLive(start, length) {
                if (this.alignment || value || !this.autoListen) return false;
                addInterval(verifiedLive, start, start + length);
                // The last live sample precedes the end event. Reject any
                // internal gap, late start or uncorroborated transcription.
                if (!confirmed || verifiedLive.length !== 1 || verifiedLive[0][0] > .25 ||
                    verifiedLive[0][1] < track.duration - .25) return false;
                value = finalTranscript(display(this), track.duration);
                return !!value;
            },
            finalize() {
                if (this.scanned && !this.alignment && confirmed)
                    value = finalTranscript(display(this), track.duration);
            },
            align(target) {
                // A late catalog hit consumes words already heard without restarting capture.
                if (this.alignment === target) return;
                const previous = this.language;
                this.alignment = target;
                if (target) value = null;
                if (previous !== this.language) {
                    // Discard stale jobs when exact catalog words give a
                    // different script. The decoded local audio is reusable.
                    resetFile(this);
                }
                if (target && tokens.length && (!automatic || this.language !== "en" || confirmed || target.trustedText))
                    target.match(tokens, 0, track.duration, heardThrough(this));
                // The retry plan belongs to the previous text. Retain the
                // actual transcript, but re-evaluate holes for a replacement.
                if (target && (this.scanned || this.coverage?.review)) {
                    this.offline = this.coverage = null;
                    this.scanned = this.unavailable = false;
                }
            },
            get complete() {
                return this.alignment?.complete;
            },
            reviewTranscript(regions) {
                if (!regions?.length || !tokens.length || this.alignment) return;
                // Re-read only missing or disputed phrases. The energy boundaries
                // select audio to decode. They never supply a display timestamp.
                const jobs = [];
                let cursor = 0;
                for (const [from, until] of regions) {
                    if (jobs.length >= 48) break;
                    while (cursor < tokens.length && tokens[cursor].start < from - .22) cursor++;
                    const first = cursor;
                    while (cursor < tokens.length && tokens[cursor].start < until) cursor++;
                    if (first !== cursor && tokens.slice(first, cursor).every(word => word.supported)) continue;
                    const start = Math.max(0, from - .32);
                    jobs.push({ from, until, start, span: Math.min(8, until + .36 - start), language: this.language });
                }
                if (jobs.length) return { jobs, total: jobs.length, isolated: true, transcript: true };
            },
            retryTranscript(words, check, origin, length) {
                if (!words.length || !Array.isArray(check)) return false;
                const verified = words.map(word => ({ ...word }));
                if (corroborate(verified, check) !== words.length) return false;
                // A new reading must preserve every previously verified word.
                const old = tokens.filter(w => w.supported && w.start >= origin && w.start < origin + length);
                if (!old.every(w => verified.some(v => agrees(w, { ...v, start: origin + v.start })))) return false;
                this.match(words, origin, length, this.language, false, check);
                return true;
            },
            reviewPhrases(regions) {
                const alignment = this.alignment;
                if (!alignment?.verified || !regions.length) return;
                const spoken = new Set();
                let next = 0;
                for (const [start, end] of regions) {
                    while (next < tokens.length && tokens[next].start < start - .22) next++;
                    const first = next;
                    while (next < tokens.length && tokens[next].start < end) next++;
                    if (first === next) continue;
                    spoken.add(start);
                    if (missingPhrase(alignment, start, end))
                        alignment.match(tokens.slice(first, next), 0, track.duration, heardThrough(this), start);
                }
                alignment.matchFileRepeats?.(regions, spoken);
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
                    const token = { text, start, end };
                    if (this.accurate && typeof word.alternative === "string" && scripts[language].test(word.alternative))
                        token.alternative = word.alternative.trim().slice(0, 100);
                    added.push(token);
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
                // An overlapping window may start halfway through the phrase.
                // Keep prior independent confirmation for the same occurrence,
                // once per word, even if the clipped second pass missed it.
                if (Array.isArray(check) && hi > lo)
                    corroborate(added, tokens.slice(lo, hi).filter(word => word.supported), .25);
                if (!automatic || language !== "en" || confirmed || this.alignment?.trustedText) {
                    if (language === "en" && confirmed && !previouslyConfirmed && !this.alignment?.trustedText)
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
                    return word.supported === old.supported && word.text === old.text && word.alternative === old.alternative &&
                        Math.abs(old.start - word.start) < .1 && Math.abs(old.end - word.end) < .1;
                })) return;
                tokens.splice(lo, hi - lo, ...added.slice(0, room));
                preview = undefined;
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

    const finished = target => target.scanned || (target.draft && !!target.value) || (!target.scanToEnd &&
        (target.complete ?? (!target.draft && target.marks.length === target.lineCount)));
    const needsVerification = target => !!target.draft && !target.alignment && !target.referencePending;
    const alignmentOf = target => target.draft ? target.alignment ?? null : target;

    function resetFile(target) {
        coverage.delete(target);
        target.checked = 0;
        target.clearEvidence?.();
        target.offline = target.coverage = null;
        target.scanned = target.unavailable = false;
    }

    function needsLive(target, position) {
        if (!target || target.complete || alignmentOf(target)?.checkCues) return false;
        if (target.scanned) return !!alignmentOf(target)?.needsReview?.(position, position + 2);
        if (finished(target)) return false;
        if (needsVerification(target) && !target.autoListen) return false;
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

    function planReview(target, file) {
        const alignment = alignmentOf(target);
        if (!alignment?.needsReview) return;
        // Shift the window seams by three seconds, so clipped words in the
        // first pass are in the middle of a window on the second pass.
        const jobs = [];
        const language = target.reviewLanguage || alignment.alternate || target.language;
        for (let start = 0; start < file.end; start += start ? 12 : 9) {
            if (alignment.needsReview(start, start + 14)) jobs.push({ start, language, refine: language === target.language });
            if (start + 14 >= file.end) break;
        }
        if (jobs.length) return { jobs, total: jobs.length, language };
    }

    function missingPhrase(alignment, start, end) {
        return alignment.needsReview(start, end) && !alignment.marks.some(([, time, source]) =>
            source !== "fragment" && time >= start - .4 && time <= end + .15);
    }

    function planPhrases(target, alignment, review) {
        if (!alignment.verified || !review.regions?.length) return;
        alignment.boundEnds?.(review.regions);
        const jobs = [];
        for (const language of new Set([target.language, review.language])) {
            for (const [from, until] of review.regions) {
                if (jobs.length >= 96 || !missingPhrase(alignment, from, until)) continue;
                const start = Math.max(0, from - .32);
                jobs.push({ start, span: Math.min(8, until + .36 - start), from, until, language });
            }
        }
        if (jobs.length) return { jobs, total: jobs.length, isolated: true };
    }

    function createLocalAnalyzer(bridge, changed) {
        // Serialize small batches, not whole tracks. The current song and its
        // successor both advance even if the playback clock never ticks.
        let tail = Promise.resolve();
        return async function prepare(track, target, valid, blob) {
            if (!bridge.analyzeLyricsAudio || !target.language) return;
            const verify = needsVerification(target);
            // A previous timing-only job may have stopped at the last known
            // line. Its words and coverage cannot certify a transcription.
            if (verify && (target.coverage || target.heard) && !target.coverage?.verify) resetFile(target);
            if (blob && blob !== target.lastBlob) {
                target.lastBlob = blob;
                if (target.unavailable || (target.offline && !target.offline.started)) resetFile(target);
            }
            if (target.unavailable || finished(target)) return;
            const position = Math.max(0, track.position || 0);
            if (target.offline?.active()) {
                target.offline.position = position;
                return;
            }
            // A paste or late catalog match during transcription switches
            // the next window to timing only. Keep the confirmed coverage,
            // discard results still in flight under the previous mode.
            const alignment = alignmentOf(target);
            const job = target.offline = { position, active: () =>
                target.offline === job && alignment === alignmentOf(target) && valid(target) };
            const file = target.coverage ??= { ranges: [], end: track.duration, verify };
            const undecoded = [];
            if (!verify) file.verify = false;
            function finishReview() {
                if (file.review?.regions && !target.complete) target.reviewPhrases?.(file.review.regions);
                file.review = null;
                target.scanned = true;
                if (verify) target.finalize();
            }
            async function batch() {
                if (!job.active() || finished(target)) return;
                const review = file.review;
                if (review) {
                    // A seek during the review gets the same priority as a
                    // seek during the initial scan. Never decode a closed gap.
                    if (!review.transcript) review.jobs = review.jobs.filter(item => review.isolated
                        ? missingPhrase(alignment, item.from, item.until) : alignment.needsReview(item.start, item.start + 14));
                    if (!review.jobs.length) return finishReview();
                    const here = review.jobs.findIndex(item => item.start <= job.position &&
                        item.start + (item.span ?? 14) > job.position);
                    if (here > 0) review.jobs.unshift(...review.jobs.splice(here, 1));
                }
                const item = review?.jobs[0];
                const retry = undecoded.shift();
                const start = item?.start ?? retry?.start ?? nextWindow(file, job.position);
                const { id, duration, artist, title } = track;
                const languageCode = item?.language || target.language;
                const request = { id, duration, artist, title, start, language: languageCode, blob, verify,
                    ...(verify && target.accurate && { accurate: true }),
                    ...(verify && !item && !file.regions && { phrases: true }),
                    ...(!item && !retry && target.detect && { detect: true }),
                    ...(retry && { span: retry.span }),
                    ...(item?.slow && { slow: true }),
                    ...(item && { refine: !!item.refine, span: item.span, phrases: !review.isolated && !review.regions }) };
                let advanced = false, missed = false;
                const ok = await bridge.analyzeLyricsAudio(request, (words, origin, length, progress, language, check, regions, detected) => {
                    // A new timing job for this same recording can reuse a
                    // pending read. Word callbacks still require exact ownership.
                    if (!words) {
                        if (job.active() && !job.read) {
                            job.read = true;
                            changed?.(target);
                        }
                        return valid(target) && !finished(target);
                    }
                    if (!job.active() || finished(target)) return false;
                    if (!Array.isArray(words) || (language && language !== request.language) ||
                        !Number.isFinite(origin) || origin < 0 || !Number.isFinite(length) || length < 0 ||
                        origin + length > duration + 1.5) return false;
                    job.activity = Date.now();
                    if (job.started == null) {
                        job.started = job.activity;
                        if (!length) changed?.(target);
                    }
                    if (review && Array.isArray(regions)) review.regions = regions;
                    if (!review && verify && Array.isArray(regions)) file.regions = regions;
                    if (!(length > 0)) return true;
                    if (review?.transcript) {
                        missed = !target.retryTranscript(words, check, origin, length);
                        changed?.(target);
                        return true;
                    }
                    if (review) {
                        // Use the second reading only as timing evidence. Do
                        // not mix languages into the primary transcript or
                        // count the same seconds twice in coverage.
                        if (words.length) alignment.match(words, origin, length, file.end, item.from);
                        else missed = true;
                        changed?.(target);
                        return !finished(target);
                    }
                    // An inconclusive language probe returns detected:null
                    // without running ASR. Do not count it as silence or lose
                    // the opening. Decode that exact interval once in the
                    // selected language, on the same serialized file queue.
                    if (verify && request.detect && !words.length && !detected) {
                        target.detectFailed?.();
                        if (detected === null) {
                            undecoded.push({ start: origin, span: length });
                            advanced = true;
                            return true;
                        }
                    }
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
                    if (verify || request.detect) target.observeVoice?.(detected, words, check, origin);
                    if (words.length) target.match(words, origin, length, target.language, progress < 100, check);
                    changed?.(target);
                    return !finished(target);
                });
                if (!job.active()) return;
                if (review) {
                    review.jobs.shift();
                    // A very short phrase may not have activated the speech
                    // detector. Give it one differently framed, slower pass.
                    if (ok && missed && review.isolated && !item.slow && item.span <= 7.3 &&
                        item.language === target.language && review.total < 96) {
                        const begin = Math.max(0, item.from - .19);
                        review.jobs.unshift({ ...item, start: begin, span: item.until + .36 - begin, slow: true });
                        review.total++;
                    }
                    if (!ok || target.complete) finishReview();
                    else if (!review.jobs.length) {
                        const next = !review.isolated && planPhrases(target, alignment, review);
                        if (next) {
                            next.regions = review.regions;
                            file.review = next;
                            changed?.(target);
                        } else finishReview();
                    }
                } else if (finished(target)) return;
                else if (!ok || !advanced) target.unavailable = true;
                else if (!undecoded.length && file.finished && file.ranges[0][0] === 0 && file.ranges[0][1] >= file.end) {
                    // Commit once the decoder itself has also acknowledged the
                    // final batch. A last-page callback alone is not success.
                    file.review = verify ? target.reviewTranscript?.(file.regions) : planReview(target, file);
                    target.scanned = !file.review;
                    if (file.review) changed?.(target);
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
                if (job.active()) {
                    if (file.review) finishReview();
                    else target.unavailable = true;
                }
            } finally {
                if (target.offline === job) {
                    target.offline = null;
                    changed?.(target);
                }
            }
        };
    }

    function supports(language) {
        return typeof language === "string" && Object.hasOwn(scripts, language);
    }

    const api = { languageOf, languagesOf, preferredLanguage, wordsOf, createTranscript, createLocalAnalyzer, needsLive,
        resetFile, recordAudio, heardThrough, supports };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLocalLyrics = api;
})();
