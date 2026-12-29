"use strict";

const { createHash } = require("node:crypto");
const { fromFirstPhrase, estimatedLines } = require("./lyrics-text.js");

// Text-only services. No cookies, audio, player IDs or account credentials cross this boundary.
const userAgent = "AppYa/yydl (https://github.com/YCleffo/yydl)";
const clean = value => typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
const key = value => clean(value).normalize("NFKC").toLowerCase().replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Reject the same words even if a different catalog supplies other punctuation
// or timestamps. This identifier stays in AppYa, never in a provider request.
const reference = lines => createHash("sha256").update(key(lines.map(line => line.text).join(" "))).digest("hex");
const acceptable = (track, lines) => lines.length && (!track.rejected.size || !track.rejected.has(reference(lines)));

function parseLrc(value, duration) {
    if (typeof value !== "string") return [];
    const offset = Number(value.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1]) || 0;
    const rows = [];
    for (const raw of value.slice(0, 96000).split(/\r\n?|\n/)) {
        const times = /^\s*((?:\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]\s*)+)(.*)$/.exec(raw);
        if (!times) continue;
        const text = clean(times[2].replace(/<\d{1,3}:\d\d(?:\.\d+)?>/g, "")).slice(0, 500);
        if (!text) continue;
        for (const match of times[1].matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
            const start = +match[1] * 60 + +match[2] + Number("0." + (match[3] || 0)) - offset / 1000;
            if (start >= duration || start < -2) continue;
            rows.push({ text, fromSec: Math.max(0, start) });
            if (rows.length >= 1000) break;
        }
        if (rows.length >= 1000) break;
    }
    rows.sort((a, b) => a.fromSec - b.fromSec);
    const lines = [];
    for (const row of rows) {
        const last = lines.at(-1);
        if (last?.fromSec === row.fromSec) {
            if (last.text !== row.text) last.text = (last.text + " / " + row.text).slice(0, 500);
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

function slug(value) {
    return value.toLowerCase().replace(/[а-яё]/g, c => transliteration[c])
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

function pesniPage(html, { artist, title, duration }) {
    const page = html?.match(/<div\b[^<>]*\bclass="song-page"[^<>]*>/i)?.[0];
    if (!page || !sameArtist(decodeText(page.match(/\sdata-quote-artist-value="([^"]*)"/i)?.[1] || ""), artist) ||
        key(decodeText(page.match(/\sdata-quote-title-value="([^"]*)"/i)?.[1] || "")) !== key(title)) return [];
    // Only accept plain text and line breaks. Never render remote markup.
    const start = html.indexOf('<div class="song-block-text">', html.indexOf(page) + page.length);
    if (start === -1) return [];
    const end = html.indexOf("</div>", start);
    if (end === -1) return [];
    const text = html.slice(html.indexOf(">", start) + 1, end).replace(/<br\s*\/?>/gi, "\n");
    if (text.includes("<")) return [];
    return estimatedLines(decodeText(text), duration);
}

async function pesniLines(fetcher, track) {
    const { artist, title } = track;
    const host = "https://www.pesni.net";
    const direct = "/text/" + slug(artist) + "/" + slug(title);
    if (slug(artist) && slug(title)) {
        const page = await requestText(fetcher, host + direct, "text/html").catch(() => null);
        const lines = pesniPage(page, track);
        if (lines.length) return lines;
    }
    // Slugs are not deterministic. Only follow a catalog hit on this same host.
    const html = await requestText(fetcher, host + "/search?q=" + encodeURIComponent(title), "text/html");
    const links = html?.matchAll(/<a\b[^<>]*\bhref="(\/text\/[\w%-]+\/[\w%-]+)"[^<>]*>([^<>]+)<\/a>/gi);
    for (const [, path, label] of links || []) {
        if (path === direct) continue;
        const [name, ...parts] = decodeText(label).split(/\s+[-–—]\s+/);
        if (!sameArtist(name, artist) || key(parts.join(" ")) !== key(title)) continue;
        return pesniPage(await requestText(fetcher, host + path, "text/html"), track);
    }
    return [];
}

async function lyricsnetLines(fetcher, { title, artist, duration }) {
    const host = "https://lyricsnet.ru";
    const html = await requestText(fetcher, host + "/?s=" + encodeURIComponent(title) + "&post_type=lyrics", "text/html");
    const candidates = [];
    for (const row of html?.split('<div class="list-line ').slice(1) || []) {
        const song = row.match(/href="https:\/\/lyricsnet\.ru\/lyrics\/([\w%-]+)\/">([^<>]+)<\/a>/i);
        const name = row.match(/href="https:\/\/lyricsnet\.ru\/artist\/[\w%-]+\/">([^<>]+)<\/a>/i);
        if (!song || !name || key(decodeText(song[2])) !== key(title)) continue;
        const credit = decodeText(name[1]);
        if (sameArtist(credit, artist, true)) candidates.push({ slug: song[1], credit, exact: sameArtist(credit, artist) });
    }
    // Some releases are indexed under just one half of a duet. Reject ambiguous hits.
    const exact = candidates.filter(item => item.exact);
    const choices = exact.length ? exact : candidates;
    if (choices.length !== 1) return [];
    const candidate = choices[0];
    const page = await requestText(fetcher, host + "/lyrics/" + candidate.slug + "/", "text/html");
    const heading = page?.match(/<h1>([^<>]+)<\/h1>[\s\S]{0,300}?<h2><a\s+href="https:\/\/lyricsnet\.ru\/artist\/[\w%-]+\/">([^<>]+)<\/a>/i);
    if (!heading || key(decodeText(heading[1])) !== key(title) ||
        !sameArtist(decodeText(heading[2]), candidate.credit)) return [];
    const start = page.indexOf('<div class="lyric-text ');
    const end = page.indexOf("<!-- translated -->", start);
    if (start < 0 || end < 0) return [];
    const rows = [];
    for (const [, paragraph] of page.slice(start, end).matchAll(/<p>([\s\S]*?)<\/p>/gi)) {
        const text = paragraph.replace(/<br\s*\/?>/gi, "\n");
        if (!text.includes("<")) rows.push(decodeText(text));
    }
    return estimatedLines(rows.join("\n"), duration);
}

async function requestText(fetcher, url, accept) {
    const response = await fetcher(url, {
        headers: { Accept: accept, "User-Agent": userAgent },
        credentials: "omit", redirect: "error", signal: AbortSignal.timeout(3000),
    });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        return null;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > 512 * 1024) return null;
            chunks.push(value);
        }
        return Buffer.concat(chunks).toString("utf8");
    } finally {
        await reader.cancel().catch(() => {});
    }
}

async function json(fetcher, url) {
    const text = await requestText(fetcher, url, "application/json");
    return text ? JSON.parse(text) : null;
}

async function findLrc(fetcher, track, preferSync) {
    const { artist, title, duration } = track;
    const search = new URL("https://lrclib.net/api/v2/search");
    search.searchParams.set("track_name", title);
    search.searchParams.set("artist_name", artist.split(", ")[0]);
    const records = await json(fetcher, search);
    if (!Array.isArray(records)) return null;
    const candidates = records.filter(record => Number.isSafeInteger(record?.id) && matches(record, track))
        .sort((a, b) => Number(!!b.hasSyncedLyrics) - Number(!!a.hasSyncedLyrics) ||
            Math.abs(a.duration - duration) - Math.abs(b.duration - duration));
    if (candidates[0]?.instrumental) return { instrumental: true };
    let fallback;
    for (const candidate of candidates.slice(0, Math.min(5, 2 + track.rejected.size))) {
        if (!candidate.hasSyncedLyrics && !candidate.hasPlainLyrics) continue;
        if (candidate.hasSyncedLyrics) preferSync();
        const record = await json(fetcher, "https://lrclib.net/api/get/" + candidate.id).catch(() => null);
        if (!matches(record, track) || record.instrumental) continue;
        const lines = parseLrc(record.syncedLyrics, duration);
        if (acceptable(track, lines)) return { lines, provider: "LRCLIB", estimated: false };
        const plain = estimatedLines(record.plainLyrics, duration);
        if (acceptable(track, plain)) fallback ||= { lines: plain, provider: "LRCLIB", estimated: true };
        if (fallback && !candidates[1]?.hasSyncedLyrics) break;
    }
    return fallback;
}

// Give LRCLIB a head start. A slow search no longer blocks all other
// catalogs, but a validated record with real timestamps still has priority.
function findLyrics(fetcher, track, instrumental) {
    const { artist, title, duration } = track;
    const noVocals = /(?:\binstrumental\b|инструментал|минусовка)/i.test(title);
    const providers = [["LRCLIB", findLrc]];
    if (!noVocals) {
        if (/[а-яё]/i.test(artist + title)) providers.push(["Песни.net", pesniLines], ["Lyricsnet", lyricsnetLines]);
        providers.push(["lyrics.ovh", async request => {
            const url = "https://api.lyrics.ovh/v1/" + encodeURIComponent(artist) + "/" + encodeURIComponent(title);
            const data = await json(request, url);
            return estimatedLines(data?.lyrics, duration);
        }]);
    }
    const stop = new AbortController();
    const request = (url, options) => {
        const signal = AbortSignal.any([options.signal, stop.signal]);
        signal.throwIfAborted();
        return fetcher(url, { ...options, signal });
    };
    return new Promise(resolve => {
        let next = 0, active = 0, timer, waitingForSync = false, backup;
        const deadline = setTimeout(() => finish(backup), 4500);
        function finish(value) {
            if (stop.signal.aborted) return;
            clearTimeout(timer);
            clearTimeout(deadline);
            stop.abort();
            resolve(value?.instrumental || (!value && noVocals) ? instrumental : value || null);
        }
        function start() {
            clearTimeout(timer);
            if (stop.signal.aborted || backup) return;
            if (next === providers.length) {
                if (!active) finish(null);
                return;
            }
            const primary = next === 0;
            const [provider, search] = providers[next++];
            active++;
            if (next < providers.length) timer = setTimeout(start, primary ? 500 : 300);
            search(request, track, () => { waitingForSync = true; }).catch(() => null).then(result => {
                active--;
                if (stop.signal.aborted) return;
                if (primary) {
                    waitingForSync = false;
                    if (result || backup) return finish(result || backup);
                } else if (result && acceptable(track, result)) {
                    const value = { lines: result, provider, estimated: true };
                    if (!waitingForSync) return finish(value);
                    backup ||= value;
                    return;
                }
                start();
            });
        }
        start();
    });
}

function createLyricsLookup(fetcher = globalThis.fetch, { reportInstrumental = false } = {}) {
    const cache = new Map();
    const pending = new Map();
    return async input => {
        const artist = clean(input?.artist), title = clean(input?.title), duration = input?.duration;
        if (!key(artist) || !key(title) || artist.length > 240 || title.length > 240 ||
            !Number.isFinite(duration) || duration < 1 || duration > 3600) return null;
        const id = JSON.stringify([key(artist), key(title), Math.round(duration)]);
        if (pending.has(id)) return pending.get(id);
        const entry = cache.get(id);
        const rejected = entry?.rejected || new Set();
        const skip = input.reject && input.reject === entry?.value?.reference;
        if (!skip && entry?.expires > Date.now() && (entry.value || input.retry !== true)) return entry.value;
        if (skip) {
            if (rejected.size >= 12) rejected.delete(rejected.values().next().value);
            rejected.add(input.reject);
            entry.value = null;
            entry.expires = 0;
        }
        if (pending.size >= 3) return null;
        const result = findLyrics(fetcher, { artist, title, duration, rejected }, reportInstrumental ? { instrumental: true } : null);
        const task = result.catch(() => null).then(value => {
            pending.delete(id);
            if (value?.estimated) value.untimed = true;
            if (value?.lines) value.reference = reference(value.lines);
            cache.delete(id);
            if (cache.size >= 64) cache.delete(cache.keys().next().value);
            cache.set(id, { value, rejected, expires: Date.now() + (value ? 3600000 : 120000) });
            return value;
        });
        pending.set(id, task);
        return task;
    };
}

function geniusSearchUrl(metadata) {
    const artist = clean(metadata?.artist), title = clean(metadata?.title);
    if (!key(artist) || !key(title) || artist.length > 240 || title.length > 240) return null;
    const url = new URL("https://genius.com/search");
    url.searchParams.set("q", artist + " " + title);
    return url.href;
}

module.exports = { createLyricsLookup, parseLrc, estimatedLines, matches, geniusSearchUrl };
