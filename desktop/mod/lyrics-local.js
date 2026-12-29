"use strict";

(() => {
    const scripts = { hy: /[Ա-Ֆա-և]/u, ru: /[а-яё]/iu, uk: /[а-яіїєґ]/iu, en: /[a-z]/i };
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
    // Text alignment can use the alphabet of the lyrics. Artist names and
    // Latin titles are not evidence of English vocals.
    function languageOf(text, title = false) {
        if (scripts.hy.test(text)) return "hy";
        if (/[іїєґ]/iu.test(text)) return "uk";
        if (scripts.ru.test(text)) return "ru";
        if (title) return "auto";
        return scripts.en.test(text) ? "en" : null;
    }

    // A draft is transient, never a set of confirmed lyrics. Keep word times so
    // overlapping windows and seeks don't duplicate the same phrase.
    function createTranscript(track, selection = "auto") {
        const automatic = selection === "auto";
        const hint = automatic ? languageOf(track.title, true) : selection;
        const tokens = [];
        let value, detected, firstOrigin, confirmed = false;
        return {
            selection,
            get language() { return detected || hint; },
            get detect() { return automatic && !confirmed; },
            get detected() { return detected; },
            draft: true,
            get value() {
                if (!tokens.length || (automatic && (tokens.length < 3 || (detected === "en" && !confirmed)))) return null;
                if (value) return value;
                if (automatic && !tokens.some(word => word.text.toLowerCase() !== tokens[0].text.toLowerCase())) return null;
                // A queued preview may never be shown. Format on demand.
                const lines = [];
                let last;
                for (const word of tokens) {
                    if (startsLine(last, word) ||
                        lines.at(-1).text.length + 1 + word.text.length > 54) {
                        if (lines.length >= 1000) break;
                        lines.push({ text: word.text, fromSec: word.start });
                    } else lines.at(-1).text += " " + word.text;
                    last = word;
                }
                value = { lines, provider: "TinyASR · черновик", draft: true };
                return value;
            },
            align(target) {
                // One rolling transcript drives both views. A late catalog hit
                // consumes words already heard without restarting capture.
                if (this.alignment === target) return;
                this.alignment = target;
                if (target && tokens.length && (!automatic || detected !== "en" || confirmed))
                    target.match(tokens, 0, track.duration, heardThrough(this));
            },
            get complete() {
                return this.alignment?.complete;
            },
            match(words, origin, length, language = this.language, partial = false) {
                if (!Object.hasOwn(scripts, language) || (language !== this.language && !this.detect)) return;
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
                if (!added.some(word => scripts[language].test(word.text))) return;
                const previouslyConfirmed = confirmed;
                if (detected !== language) {
                    tokens.length = 0;
                    detected = language;
                    firstOrigin = origin;
                    value = null;
                } else if (Math.abs(origin - firstOrigin) >= 1) {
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
                    this.alignment?.match(added, 0, track.duration, heardThrough(this));
                }
                const room = 6000 - (tokens.length - (hi - lo));
                if (!room) return;
                if (hi - lo === added.length && added.every((word, i) => {
                    const old = tokens[lo + i];
                    return word.text === old.text && Math.abs(old.start - word.start) < .1 && Math.abs(old.end - word.end) < .1;
                })) return;
                tokens.splice(lo, hi - lo, ...added.slice(0, room));
                value = null;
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

    function recordAudio(target, from, length, duration) {
        let end = Math.min(duration, from + length);
        if (!(from >= 0 && end > from)) return;
        const ranges = coverage.get(target) || [];
        let start = 0;
        while (start < ranges.length && ranges[start][1] < from - .001) start++;
        let after = start;
        while (after < ranges.length && ranges[after][0] <= end + .001) {
            from = Math.min(from, ranges[after][0]);
            end = Math.max(end, ranges[after++][1]);
        }
        ranges.splice(start, after - start, [from, end]);
        coverage.set(target, ranges);
        target.checked = ranges.reduce((sum, range) => sum + range[1] - range[0], 0);
    }

    const finished = target => target.scanned || (target.draft ? target.complete : target.marks.length === target.lineCount);

    function needsLive(target, position) {
        if (!target || finished(target)) return false;
        const range = target.coverage;
        if (range && position >= range.from && (range.end || position < range.until - 2)) return false;
        // Don't wait indefinitely for a missing file, a codec or a busy worker.
        return !target.offline?.started || Date.now() - target.offline.started > 2000;
    }

    function createLocalAnalyzer(bridge, changed) {
        // Only one decode at a time. Follow the listener, not a cursor running
        // through a whole song. A paused or queued track gets just the preview.
        let tail = Promise.resolve();
        return function prepare(track, target, valid) {
            if (!bridge.analyzeLyricsAudio || !target.language || target.unavailable || finished(target)) return;
            const position = Math.max(0, track.position || 0);
            const range = target.coverage;
            const inside = range && position >= range.from && (range.end || position < range.until);
            // An instrumental intro can outlast the normal 14 s preview.
            // Allow one extra pair of windows on a saved copy, even for the
            // queued track. Never scan past it until playback catches up.
            const probeIntro = inside && !range.end && range.from === 0 && range.until === 14 && track.duration > 30 &&
                (target.draft ? (target.alignment?.value?.untimed || !target.detected) : target.value?.untimed);
            if (inside && !probeIntro && (range.end || range.until - position > 5 || !track.playing)) return;
            if (target.offline && (inside || (position >= target.offline.start && position < target.offline.start + 16))) return;
            // Seek directly to a new location. Two seconds of preceding audio
            // help the decoder recognise the word at the current position.
            const start = Math.max(0, (inside ? range.until : position) - 2);
            const job = target.offline = { start };
            const active = () => target.offline === job && valid(target);
            const request = { id: track.id, duration: track.duration, start, language: target.language, detect: !!target.detect };
            tail = tail.then(async () => {
                if (!active()) return;
                const complete = await bridge.analyzeLyricsAudio(request, (words, origin, length, progress, language, speech) => {
                    if (!active() || finished(target)) return false;
                    if (!words) return true;
                    job.started ??= Date.now();
                    if (!length) return true;
                    const until = origin + length;
                    const old = target.coverage;
                    const linked = old && origin <= old.until && until >= old.from;
                    target.coverage = {
                        from: linked ? Math.min(old.from, origin) : origin,
                        until: linked ? Math.max(old.until, until) : until,
                        end: progress === 100 || !!(linked && old.end),
                    };
                    recordAudio(target, origin, length, track.duration);
                    if (target.detect && speech != null) target.speech = speech;
                    if (words.length) target.match(words, origin, length, language, progress < 100);
                    changed?.(target);
                    return !finished(target);
                });
                if (!active()) return;
                if (complete && target.coverage?.from === 0 && target.coverage.end) target.scanned = true;
                if (!complete && !finished(target)) target.unavailable = true;
            }).catch(() => {
                // A missing file or codec leaves the live sampler available.
                if (active()) target.unavailable = true;
            }).finally(() => {
                if (target.offline === job) target.offline = null;
            });
            return tail;
        };
    }

    const api = { languageOf, wordsOf, createTranscript, createLocalAnalyzer, needsLive, recordAudio, heardThrough,
        supports: language => Object.hasOwn(scripts, language) };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLocalLyrics = api;
})();
