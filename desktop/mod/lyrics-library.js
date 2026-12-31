"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const maxSize = 1536 * 1024;
const clean = (s, n) => typeof s === "string" && s.length <= n && !/[\x00-\x1f]/.test(s) ? s.trim() : "";

function identity(track) {
    if (!/^\d{1,20}$/.test(String(track?.id)) || !(Number.isFinite(track.duration) &&
        track.duration > 0 && track.duration <= 601.5)) return null;
    const title = clean(track.title, 360), artist = clean(track.artist, 640);
    return title ? { id: String(track.id), title, artist, duration: track.duration } : null;
}

function validated(value, duration) {
    if (!Array.isArray(value?.lines) || !value.lines.length || value.lines.length > 2000) return null;
    const lines = [];
    for (const row of value.lines) {
        const text = clean(row?.text, 720);
        const fromSec = row?.fromSec;
        if (!text || !Number.isFinite(fromSec) || fromSec <= (lines.at(-1)?.fromSec ?? -1) ||
            fromSec >= duration || fromSec < 0) return null;
        const line = { text, fromSec };
        if (Array.isArray(row.words) && row.words.length && row.words.length <= 160) {
            const words = [];
            for (const w of row.words) {
                const word = clean(w?.text, 160);
                if (!word || !Number.isFinite(w.fromSec) || !Number.isFinite(w.toSec) ||
                    w.fromSec < (words.at(-1)?.toSec ?? fromSec) || w.toSec <= w.fromSec || w.toSec > duration) break;
                words.push({ text: word, fromSec: w.fromSec, toSec: w.toSec });
            }
            if (words.length === row.words.length && words.map(w => w.text).join(" ") === text) line.words = words;
        }
        lines.push(line);
    }
    return { provider: value.edited === true ? "Мой текст" : "Глубокий анализ",
        generated: true, edited: value.edited === true, lines };
}

function formatLrc(metadata, value) {
    const track = identity(metadata);
    const lyrics = track && validated(value, track.duration);
    if (!lyrics) throw Error("Invalid lyrics");
    const tag = s => s.replace(/[[\]]/g, "");
    const pad = n => String(n).padStart(2, "0");
    return ["[ti:" + tag(track.title) + "]", "[ar:" + tag(track.artist) + "]", ...lyrics.lines.map(line => {
        const ms = Math.round(line.fromSec * 1000);
        return "[" + pad(Math.floor(ms / 60000)) + ":" + pad(Math.floor(ms / 1000) % 60) +
            "." + String(ms % 1000).padStart(3, "0") + "]" + line.text;
    })].join("\r\n") + "\r\n";
}

// One small, atomic entry per recording, outside the installed mod and model cache.
function createLyricsLibrary(dataDir) {
    const dir = path.join(dataDir, "lyrics-library");
    const file = id => path.join(dir, id + ".json");
    function read(metadata) {
        const track = identity(metadata);
        if (!track) return null;
        try {
            const name = file(track.id);
            if (fs.statSync(name).size > maxSize) return null;
            const entry = JSON.parse(fs.readFileSync(name, "utf8"));
            if (entry.version !== 1 || entry.track.id !== track.id || entry.track.title !== track.title ||
                entry.track.artist !== track.artist || Math.abs(track.duration - entry.track.duration) > 1.5) return null;
            return validated(entry.value, track.duration);
        } catch { return null; }
    }
    function save(metadata, result, edited = false) {
        const track = identity(metadata);
        const value = track && validated({ lines: result?.lines, edited }, track.duration);
        if (!value) return false;
        // Never let a late background result replace a user's correction.
        if (!edited && read(track)?.edited) return false;
        const bytes = JSON.stringify({ version: 1, track, value });
        if (Buffer.byteLength(bytes) > maxSize) return false;
        const temp = file(track.id) + "." + randomUUID() + ".tmp";
        try {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(temp, bytes, { flag: "wx" });
            fs.renameSync(temp, file(track.id));
            return true;
        } catch { return false; }
        finally { try { fs.unlinkSync(temp); } catch { /* already renamed */ } }
    }
    // One directory read for a playlist, no synchronous file probes on the
    // playback thread. Contents still require a full identity match in read().
    async function existing(ids) {
        if (!Array.isArray(ids) || ids.length > 10000) return [];
        try {
            const files = new Set(await fs.promises.readdir(dir));
            return ids.filter(id => typeof id === "string" && /^\d{1,20}$/.test(id) && files.has(id + ".json"));
        } catch { return []; }
    }
    return { read, save, existing };
}

module.exports = { createLyricsLibrary, formatLrc };
