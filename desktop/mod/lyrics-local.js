"use strict";

(() => {
    const languageOf = text => /[іїєґ]/i.test(text) ? "uk" : /[а-яё]/i.test(text) ? "ru" : "en";

    // A draft is transient, never a set of confirmed lyrics. Keep word times so
    // overlapping windows and seeks don't duplicate the same phrase.
    function createTranscript(track) {
        const tokens = [];
        let value;
        return {
            language: languageOf(track.artist + " " + track.title),
            draft: true,
            get value() {
                if (!tokens.length) return null;
                if (value) return value;
                // A background pass may add a hundred windows before the
                // first render. Format the visible text only when requested.
                const lines = [];
                let last;
                for (const word of tokens) {
                    if (!last || word.start - last.end > .65 || /[.!?…]$/u.test(last.text) ||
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
                if (tokens.length) target.match(tokens, 0, track.duration);
                // A plain text response can arrive while a local file is being
                // decoded. Hand over that pass without reading the file again.
                if (target.language !== this.language) return;
                target.scanned = this.scanned;
                target.progress = this.progress;
                if (this.offline) {
                    target.offline = this.offline;
                    target.offline.target = target;
                    this.offline = null;
                }
            },
            match(words, origin, length) {
                const added = [];
                for (const word of words) {
                    if (typeof word?.text !== "string" || !Number.isFinite(word.start) ||
                        word.start < 0 || word.start >= length || origin + word.start >= track.duration) continue;
                    const text = word.text.trim().slice(0, 100);
                    if (!/[\p{L}\d]/u.test(text)) continue;
                    const start = origin + word.start;
                    const end = Number.isFinite(word.end) && word.end >= word.start
                        ? origin + Math.min(length, word.end) : start + .25;
                    added.push({ text, start, end });
                }
                if (!added.length) return;
                // A seek can land in the middle of an old window. Keep words
                // on either side of the new interval and replace just its overlap.
                added.sort((a, b) => a.start - b.start);
                const from = added[0].start, to = added.at(-1).end;
                let lo = 0, hi = tokens.length;
                while (lo < hi) {
                    const mid = (lo + hi) >>> 1;
                    if (tokens[mid].start < from) lo = mid + 1;
                    else hi = mid;
                }
                if (lo && tokens[lo - 1].end > from + .06) lo--;
                while (hi < tokens.length && tokens[hi].start < Math.max(from + .01, to - .06)) hi++;
                const room = 6000 - (tokens.length - (hi - lo));
                if (!room) return;
                tokens.splice(lo, hi - lo, ...added.slice(0, room));
                value = null;
            },
        };
    }

    function createLocalAnalyzer(bridge) {
        // Keep one decode in flight. A job may move from next to current
        // while it waits. Check the owner before accepting every result.
        let tail = Promise.resolve();
        return (track, target, valid) => {
            if (!bridge.analyzeLyricsAudio || target.scanned || target.offline) return;
            const job = target.offline = { started: false, target };
            const active = () => job.target.offline === job && valid(job.target);
            const request = { id: track.id, duration: track.duration, language: target.language };
            tail = tail.then(async () => {
                if (!active()) return;
                const complete = await bridge.analyzeLyricsAudio(request, (words, origin, length, progress) => {
                    if (!active()) return false;
                    if (!words) return true;
                    job.started = true;
                    const owner = job.target;
                    owner.progress = progress;
                    if (words.length) owner.match(words, origin, length);
                    return owner.draft || owner.marks.length < owner.lineCount;
                });
                if (active() && complete) job.target.scanned = true;
            }).catch(() => {
                // A missing file or codec leaves the live sampler available.
            }).finally(() => {
                if (job.target.offline === job) job.target.offline = null;
            });
            return tail;
        };
    }

    const api = { languageOf, createTranscript, createLocalAnalyzer };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLocalLyrics = api;
})();
