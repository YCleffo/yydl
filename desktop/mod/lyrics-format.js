"use strict";

const { createHash } = require("node:crypto");
const { fromFirstPhrase, estimatedLines } = require("./lyrics-text.js");

const clean = value => typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
const key = value => clean(value).normalize("NFKC").toLowerCase().replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Reject the same words even if a different catalog supplies other punctuation
// or timestamps. This identifier stays in AppYa, never in a provider request.
const reference = lines => createHash("sha256").update(key(lines.map(line => line.text).join(" "))).digest("hex");
const acceptable = (track, lines) => lines.length && (!track.rejected.size || !track.rejected.has(reference(lines)));
const timedRow = /^\s*((?:\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]\s*)+)(.*)$/;
const visibleText = text => clean(text.replace(/<\d{1,3}:\d\d(?:\.\d+)?>/g, ""));

function parseLrc(value, duration, strict = false) {
    if (typeof value !== "string") return [];
    const offset = Number(value.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1]) || 0;
    const rows = [];
    for (const raw of value.slice(0, 96000).split(/\r\n?|\n/)) {
        const times = timedRow.exec(raw);
        if (strict && !times && /^\s*\[\d+:/.test(raw)) return [];
        if (!times) continue;
        const text = visibleText(times[2]);
        if (!text) continue;
        if (strict && text.length > 500) return [];
        for (const match of times[1].matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
            const start = +match[1] * 60 + +match[2] + Number("0." + (match[3] || 0)) - offset / 1000;
            if (start >= duration || start < -2) continue;
            if (rows.length === 1000) {
                if (strict) return [];
                break;
            }
            rows.push({ text: text.slice(0, 500), fromSec: Math.max(0, start) });
        }
        if (!strict && rows.length === 1000) break;
    }
    rows.sort((a, b) => a.fromSec - b.fromSec);
    const lines = [];
    for (const row of rows) {
        const last = lines.at(-1);
        if (last?.fromSec === row.fromSec) {
            if (last.text !== row.text) {
                const joined = last.text + " / " + row.text;
                if (strict && joined.length > 500) return [];
                last.text = joined.slice(0, 500);
            }
        } else lines.push(row);
    }
    return fromFirstPhrase(lines);
}

// A.V.G / AVG, featured artists and reversed duet credits are common across catalogs.
function credits(value) {
    return clean(value).split(/\s*(?:,|&|;|\b(?:feat(?:uring)?|ft)\.?\s+)\s*/i)
        .map(name => key(name.replace(/\./g, ""))).filter(Boolean).sort();
}

function sameArtist(value, artist, allowSolo = false) {
    const listed = credits(value), expected = credits(artist);
    if (!listed.length) return false;
    if (allowSolo && listed.length === 1 && expected.length === 2) return expected.includes(listed[0]);
    return listed.length === expected.length && listed.every((name, i) => name === expected[i]);
}

function matches(item, track) {
    if (key(item?.trackName) !== key(track.title) || !Number.isFinite(item.duration) ||
        Math.abs(item.duration - track.duration) > 2.5) return false;
    return sameArtist(item.artistName, track.artist);
}

// Песни.net uses Latin slugs. The slug alone is ambiguous, so check the
// original artist and title on the page before reading the lyrics block.
const transliteration = {
    а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y",
    к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
    х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

function slug(value, alphabet = transliteration) {
    return value.toLowerCase().replace(/[а-яё]/g, c => alphabet[c])
        .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const entities = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", ndash: "–", mdash: "—", hellip: "…" };

function decodeText(value) {
    return value.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (entity, name) => {
        if (name[0] !== "#") return entities[name.toLowerCase()] ?? entity;
        const n = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : entity;
    });
}

// Some Russian catalog titles mix look-alike Latin letters into Cyrillic
// words. Leave complete Latin words (including release/version names) alone.
const lookalikes = { a: "а", c: "с", e: "е", o: "о", p: "р", x: "х", y: "у" };
const russianTitle = title => key(title).replace(/[a-zа-я]+/g, word =>
    /[а-я]/.test(word) ? word.replace(/[aceopxy]/g, ch => lookalikes[ch]) : word);

function creditsMatch(label, { title, artist }) {
    const parts = clean(label).split(/\s+[-–—]\s+/);
    return parts.slice(1).some((_, i) => sameArtist(parts.slice(0, i + 1).join(" "), artist) &&
        russianTitle(parts.slice(i + 1).join(" ")) === russianTitle(title));
}

function named(artist, title) {
    return !!key(artist) && !!key(title) && artist.length <= 240 && title.length <= 240;
}

function validQuery(track) {
    return named(track?.artist, track?.title) && Number.isFinite(track.duration) && track.duration >= 1 && track.duration <= 3600;
}

// A user-selected text and a remote LRC go through the same version checks.
// A malformed timestamp file must never turn into plain text by accident.
function readLyricsText(input, track, lrcOnly = false) {
    if (!validQuery(track) || typeof input !== "string" || input.length > 96000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(input)) return null;
    const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
    for (const [, raw, label] of text.matchAll(/^\s*\[(ar|ti|length):([^\]\n]{1,300})\]/gim)) {
        const field = raw.toLowerCase(), value = clean(label);
        if (!value) continue;
        if (field === "ar" && !sameArtist(value, track.artist)) return null;
        if (field === "ti" && russianTitle(value) !== russianTitle(track.title)) return null;
        if (field === "length") {
            const time = /^(\d{1,3}):([0-5]\d(?:\.\d+)?)$/.exec(value);
            if (!time || Math.abs(+time[1] * 60 + +time[2] - track.duration) > 2.5) return null;
        }
    }
    const timed = lrcOnly || /^\s*\[\d+:/m.test(text);
    if (timed) {
        for (const [, minutes, seconds] of text.matchAll(/\[(\d+):(\d+)/g))
            if (+seconds >= 60 || +minutes * 60 + +seconds > track.duration + 2.5) return null;
    } else {
        const rows = text.split("\n").map(clean).filter(Boolean);
        if (rows.length > 1000 || rows.some(row => row.length > 500)) return null;
    }
    const lines = timed ? parseLrc(text, track.duration, true) : estimatedLines(text, track.duration);
    if (timed && lines.length && lines[0].fromSec <= 1 && creditsMatch(lines[0].text, track)) lines.shift();
    if (!lines.length || lines.some(row => /<\s*\/?[a-z][^>]*>/i.test(row.text))) return null;
    return { lines, estimated: !timed, untimed: !timed, exactCredits: true };
}

function lyricsSearchUrl(metadata, source) {
    const artist = clean(metadata?.artist), title = clean(metadata?.title);
    if (!named(artist, title)) return null;
    const query = encodeURIComponent(artist + " " + title);
    switch (source) {
        case "Genius": return "https://genius.com/search?q=" + query;
        case "Lyricsify": return "https://www.lyricsify.com/search?q=" + query;
        case "TxTsong": return "https://txtsong.ru/?s=" + query;
        case "YouTube": return "https://www.youtube.com/results?search_query=" + query + "%20Lyrics";
        default: return null;
    }
}

function importLyricsText(text, metadata, lrcOnly = false) {
    if (!metadata || typeof text !== "string") return null;
    const result = readLyricsText(text, metadata, lrcOnly);
    return result && { ...result, imported: true, provider: result.estimated ? "Мой текст" : "Мой LRC" };
}

function parseLyricsFile(bytes, extension, metadata) {
    if (![".lrc", ".txt"].includes(extension) || !bytes?.length || bytes.length > 256 * 1024) return null;
    // UTF-8 and older Windows exports. An explicit byte order mark wins.
    const bom = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
        : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
    let text;
    try { text = new TextDecoder(bom, { fatal: true }).decode(bytes); }
    catch {
        if (bom !== "utf-8") return null;
        text = new TextDecoder("windows-1251").decode(bytes);
    }
    return importLyricsText(text, metadata, extension === ".lrc");
}

module.exports = { clean, key, reference, acceptable, parseLrc, credits, sameArtist, matches, slug, transliteration,
    decodeText, russianTitle, estimatedLines, readLyricsText, lyricsSearchUrl, validQuery, creditsMatch,
    importLyricsText, parseLyricsFile };

