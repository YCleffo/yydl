"use strict";

(() => {
    const { fingerprint, retime, readMarks, saveMarks, needsConfirmation } =
        typeof module !== "undefined" && module.exports ? require("./lyrics-marks") : globalThis.appYaLyricMarks;

    // Lite has no audio tap, language detector, model cache or voice alignment.
    // Keep the same track fingerprint so manual corrections travel both ways.
    function createTiming(track, lyrics, storage) {
        const { duration } = track;
        const id = fingerprint(track, lyrics);
        const [, existing = [], shift] = readMarks(storage).find(row => row[0] === id) || [];
        let marks = [], value, partial, selection, preview;
        let offset = Number.isFinite(shift) && Math.abs(shift) <= 30 ? shift : 0;
        const count = lyrics.lines.length;
        function insert(index, time) {
            if (!Number.isInteger(index) || index < 0 || index >= count || !Number.isFinite(time) ||
                time < 0 || (index && !time) || time >= duration ||
                marks.some(([i, t]) => i < index ? t >= time : i > index && t <= time)) return false;
            marks = marks.filter(([i]) => i !== index);
            marks.push([index, time, "manual"]);
            marks.sort((a, b) => a[0] - b[0]);
            return true;
        }
        if (Array.isArray(existing)) {
            for (const row of existing.slice(0, count))
                if (Array.isArray(row) && row[2] === "manual") insert(row[0], row[1]);
        }
        function apply() {
            value = partial = selection = preview = undefined;
            saveMarks(storage, id, marks, offset);
        }
        return {
            lineCount: count,
            get marks() { return marks; },
            get offset() { return offset; },
            get verified() { return marks.length > 0; },
            get value() {
                if (!value) {
                    if (!marks.length && !offset) return lyrics;
                    let lines = retime(lyrics.lines, marks, duration, lyrics.estimated);
                    if (offset) lines = lines.map(line => ({ ...line,
                        fromSec: Math.max(0, Math.min(duration, line.fromSec + offset)),
                    }));
                    value = { ...lyrics, lines, adjusted: "manual", untimed: !!lyrics.estimated && marks[0]?.[0] !== 0 };
                }
                return value;
            },
            at(position) {
                const base = this.value;
                if (selection != null && position >= base.lines[selection].fromSec &&
                    !marks.some(([i]) => i >= selection && position >= base.lines[i].fromSec))
                    return preview ??= { ...base, untimed: false, approximate: true, lines: base.lines.map((line, i) =>
                        i === selection ? { ...line, seekOnly: false } : marks.length ? line : { ...line, seekOnly: true }) };
                selection = undefined;
                if (!base.untimed || !marks.length || position < base.lines[marks[0][0]].fromSec) return base;
                return partial ??= { ...base, untimed: false };
            },
            preview(index) {
                preview = undefined;
                const line = this.value.lines[index];
                selection = lyrics.estimated && line && !line.anchored ? index : undefined;
            },
            mark(index, time) {
                if (!Number.isFinite(time) || !insert(index, time - offset)) return false;
                apply();
                return true;
            },
            setOffset(seconds) {
                if (!Number.isFinite(seconds)) return;
                offset = Math.max(-30, Math.min(30, Math.round(seconds * 10) / 10));
                apply();
            },
            reset() { marks = []; offset = 0; apply(); },
        };
    }
    const api = { createTiming, needsConfirmation };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricTiming = api;
})();
