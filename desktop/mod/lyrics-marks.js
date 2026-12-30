"use strict";

(() => {
    const storageKey = "appya.lyricTimes.v1";
    // Keep offsets and manual edits. Re-check ambiguous automatic repeats
    // from older versions, which could be attached to the wrong occurrence.
    const timingVersion = 3;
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

    // A mashup can share the artist, name and duration of an unrelated
    // catalog entry. Never use title fragments as proof of the actual words.
    function needsConfirmation(title) {
        return /(?:\s[x×]\s|\b(?:slowed|sped[\s-]*up|speed[\s-]*up|nightcore|mashup|remix|reverb|bootleg|mix|edit|vs)\b|замедлен|ускоренн|ремикс|мэшап|мешап)/iu.test(title);
    }

    function readMarks(storage) {
        try {
            const data = JSON.parse(storage?.getItem(storageKey) || "[]");
            return Array.isArray(data) ? data.filter(Array.isArray).slice(-100) : [];
        } catch { return []; }
    }
    function saveMarks(storage, id, marks, offset) {
        if (!storage) return;
        try {
            const data = readMarks(storage).filter(item => item[0] !== id);
            if (marks.length || offset) data.push([id, marks, offset, timingVersion]);
            storage.setItem(storageKey, JSON.stringify(data.slice(-100)));
        } catch { /* The active track still works when storage is disabled. */ }
    }
    const api = { timingVersion, fingerprint, interpolate, beforeFirst, retime, needsConfirmation, readMarks, saveMarks };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricMarks = api;
})();
