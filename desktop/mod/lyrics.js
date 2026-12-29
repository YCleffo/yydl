"use strict";

const { clean, key, reference, acceptable, parseLrc, credits, sameArtist, matches, slug, transliteration,
    decodeText, russianTitle, estimatedLines, readLyricsText, lyricsSearchUrl, validQuery, creditsMatch } = require("./lyrics-format");

// Text-only services. No cookies, audio, player IDs or account credentials cross this boundary.
const userAgent = "AppYa/yydl (https://github.com/YCleffo/yydl)";

const mySongsAlphabet = { ...transliteration, й: "j", ц: "c" };

function mySongsPage(html, { artist, title, duration }) {
    const heading = html?.match(/<h1\b[^<>]*>\s*Текст песни(?:\s*\(слова\))?\s+([^<>]+)<\/h1>/i);
    if (!heading) return [];
    const [names, ...parts] = decodeText(heading[1]).split(/\s+[-–—]\s+/);
    if (!sameArtist(names, artist) || russianTitle(parts.join(" ")) !== russianTitle(title)) return [];
    const start = html.indexOf('<div itemprop="text">', heading.index);
    if (start < 0) return [];
    // Navigation precedes the first plain paragraph. Credits, translations
    // and comments follow it. Never interpret markup from the remote page.
    const section = html.slice(start, start + 48000).replace(/<div\b[^<>]*\sclass="central-a-box"[^<>]*>\s*<\/div>/gi, "");
    const paragraph = section.split("</div>", 1)[0].match(/<p>([\s\S]*?)<\/p>/i)?.[1];
    if (!paragraph) return [];
    const lines = paragraph.split(/<br\s*\/?>/gi).map(row => clean(decodeText(row)))
        .filter(row => row && !/^(?:\[[^\]]+\]|припев|куплет(?:\s+\d+)?)\s*:?$/i.test(row));
    if (lines.length < 2 || lines.some(row => row.includes("<"))) return [];
    return estimatedLines(lines.join("\n"), duration);
}

async function mySongsLines(fetcher, track) {
    // A collaboration can be filed under any of its performers. The URL
    // only identifies a candidate. All performers must match on the page.
    const name = slug(track.title, mySongsAlphabet);
    if (!name) return [];
    const artists = new Set(credits(track.artist).map(artist => slug(artist, mySongsAlphabet)).filter(Boolean));
    return Promise.any([...artists].slice(0, 3).map(async artist => {
        const path = "https://mysongs.pro/" + artist[0] + "/" + artist + "/" + artist + "-" + name + ".html";
        const lines = mySongsPage(await requestText(fetcher, path, "text/html"), track);
        if (!acceptable(track, lines)) throw new Error("No matching song");
        return lines;
    }));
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

// Accept line breaks and inline formatting only inside a named text block.
// No page title, related songs, video description, script or search snippet
// can become part of a lyric.
function textBlock(html, names) {
    for (const tag of html.matchAll(/<(div|article|section|pre|textarea|p)\b([^<>]{0,512})>/gi)) {
        const attributes = tag[2].matchAll(/\s(?:class|id|itemprop)\s*=\s*["']([^"']+)["']/gi);
        if (![...attributes].some(([, attr]) => attr.split(/\s+/).some(name => names.has(name.toLowerCase()) ||
            (names === lrcNames && /^lyrics_\d+_details$/i.test(name))))) continue;
        const start = tag.index + tag[0].length;
        const end = html.indexOf("</" + tag[1] + ">", start);
        if (end < 0 || end - start > 96000) continue;
        const block = html.slice(start, end)
            .replace(/<br\s*\/?>|<\/?p(?:\s[^<>]*)?>/gi, "\n")
            .replace(/<\/?(?:span|b|i|strong|em)(?:\s[^<>]*)?>/gi, "");
        if (/<(?!\d{1,3}:\d\d(?:\.\d+)?>)/.test(block)) continue;
        if (clean(block)) return decodeText(block);
    }
    return "";
}

const txtNames = new Set(["lyrics", "song-text", "song_text", "songtext", "text-song", "song-lyrics",
    "text", "articlebody", "entry-content", "post-content"]);
function txtSongPage(html, track) {
    const title = html?.match(/<h1\b[^<>]*>([\s\S]{1,650}?)<\/h1>/i);
    if (!title) return [];
    const heading = clean(decodeText(title[1].replace(/<\/?(?:a|span|strong)(?:\s[^<>]*)?>/gi, "")));
    if (!creditsMatch(heading.replace(/^Текст песни\s+/i, "").replace(/\s+текст(?: песни)?$/i, ""), track)) return [];
    const text = textBlock(html.slice(title.index + title[0].length), txtNames);
    const lines = estimatedLines(text, track.duration);
    return lines.length >= 2 ? lines : [];
}

async function txtSongLines(fetcher, track) {
    const artist = slug(track.artist), title = slug(track.title);
    if (!artist || !title) return [];
    const host = "https://txtsong.ru";
    const direct = "/" + artist + "/" + artist + "-" + title + "/";
    const page = await requestText(fetcher, host + direct, "text/html");
    const lines = txtSongPage(page, track);
    if (lines.length) return lines;
    const html = await requestText(fetcher, lyricsSearchUrl(track, "TxTsong"), "text/html");
    for (const [, path, label] of html?.matchAll(/<a\b[^<>]*\shref=["'](?:https:\/\/txtsong\.ru)?(\/[\w-]+\/[\w-]+\/)["'][^<>]*>([^<>]{1,640})<\/a>/gi) || []) {
        if (path === direct || !creditsMatch(decodeText(label).replace(/^Текст песни\s+/i, ""), track)) continue;
        return txtSongPage(await requestText(fetcher, host + path, "text/html"), track);
    }
    return [];
}

const lrcNames = new Set(["lrc", "lyric", "lyrics", "lrc-content", "lrc-text", "lyrics-content", "lyrics-text", "lyric-content", "lyric-text"]);
function lyricsifyPage(html, track) {
    const title = html?.match(/<title\b[^<>]*>([^<>]{1,700})<\/title>/i)?.[1];
    const heading = title && clean(decodeText(title)).match(/^(.+?)\s+LRC\s*\[(\d{1,3}):([0-5]\d)\](?:$|\s+[-–—|])/i);
    if (!heading || !creditsMatch(heading[1], track) ||
        Math.abs(+heading[2] * 60 + +heading[3] - track.duration) > 2.5) return null;
    const lrc = textBlock(html, lrcNames) ||
        decodeText(html.match(/<(pre|textarea)\b[^<>]*>([^<>]{1,96000})<\/\1>/i)?.[2] || "");
    const result = readLyricsText(lrc, track, true);
    return result?.lines.length >= 2 ? { ...result, provider: "Lyricsify" } : null;
}

async function findLyricsify(fetcher, track, preferSync) {
    const html = await requestText(fetcher, lyricsSearchUrl(track, "Lyricsify"), "text/html");
    if (!html) return null;
    const paths = new Set();
    const links = html.matchAll(/<a\b[^<>]*\shref=["'](?:https:\/\/www\.lyricsify\.com)?(\/(?:lyrics?|lrc)\/[\w%-]+\/[\p{L}\p{N}_%-]+(?:\.\d+)?\/?)["'][^<>]*>([\s\S]{1,1400}?)<\/a>/giu);
    for (const [, path, content] of links) {
        const label = clean(decodeText(content.replace(/<[^<>]+>/g, " ")));
        if (!creditsMatch(label.replace(/\s+(?:LRC\b|\[\d+:\d\d\]).*$/i, ""), track) &&
            key(label) !== key(track.title) && key(label) !== key(track.artist + " " + track.title)) continue;
        paths.add(path);
        if (paths.size === 2) break;
    }
    for (const path of paths) {
        preferSync();
        const page = await requestText(fetcher, "https://www.lyricsify.com" + path, "text/html");
        const result = lyricsifyPage(page, track);
        if (result && acceptable(track, result.lines)) return result;
    }
    return null;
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
        if (acceptable(track, plain)) fallback ||= { lines: plain, provider: "LRCLIB", estimated: true, exactCredits: true };
        if (fallback && !candidates[1]?.hasSyncedLyrics) break;
    }
    return fallback;
}

// LRCLIB gets a head start, then Lyricsify and the plain catalogs race.
// A slow index may hold a plain result for 180 ms at most. Only a matching
// timed candidate can extend that wait to the overall deadline.
function findLyrics(fetcher, track, instrumental) {
    const { artist, title, duration } = track;
    const noVocals = /(?:\binstrumental\b|инструментал|минусовка)/i.test(title);
    const providers = [];
    if (!noVocals) {
        const russian = /[а-яё]/i.test(artist + title);
        if (russian) {
            if (credits(artist).length > 1) providers.push(["MySongs", mySongsLines]);
            providers.push(["Песни.net", pesniLines]);
        }
        if (russian) providers.push(["TxTsong.ru", txtSongLines], ["Lyricsnet", lyricsnetLines]);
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
        let next = 0, active = 0, timer, grace, backup;
        let secondary = false, expired = false;
        const sync = new Map();
        const deadline = setTimeout(() => finish(backup), 4500);
        function finish(value) {
            if (stop.signal.aborted) return;
            clearTimeout(timer);
            clearTimeout(grace);
            clearTimeout(deadline);
            stop.abort();
            resolve(value?.instrumental || (!value && noVocals) ? instrumental : value || null);
        }
        function useBackup() {
            if (!sync.size || (expired && ![...sync.values()].includes(true))) return finish(backup);
            if (grace) return;
            grace = setTimeout(() => {
                expired = true;
                useBackup();
            }, 180);
        }
        function startPlain() {
            clearTimeout(timer);
            if (stop.signal.aborted || backup) return;
            if (next === providers.length) {
                if (!active) finish(null);
                return;
            }
            if (next + 1 < providers.length) timer = setTimeout(startPlain, 300);
            run(...providers[next++]);
        }
        function startSecondary() {
            if (secondary || stop.signal.aborted) return;
            secondary = true;
            clearTimeout(timer);
            if (!noVocals) run("Lyricsify", findLyricsify, true);
            startPlain();
        }
        function run(provider, search, timed = false) {
            active++;
            if (timed) sync.set(provider, false);
            search(request, track, () => sync.set(provider, true)).catch(() => null).then(result => {
                active--;
                if (stop.signal.aborted) return;
                sync.delete(provider);
                if (Array.isArray(result)) {
                    result = acceptable(track, result) ? { lines: result, provider, estimated: true,
                        exactCredits: ["MySongs", "Песни.net", "TxTsong.ru"].includes(provider) } : null;
                }
                if (result && !result.estimated) return finish(result);
                if (result && (!backup || (!backup.exactCredits && result.exactCredits))) backup = result;
                if (!secondary) startSecondary();
                else if (!backup && (!timed || active === sync.size)) startPlain();
                if (backup) useBackup();
            });
        }
        timer = setTimeout(startSecondary, 500);
        run("LRCLIB", findLrc, true);
    });
}

function createLyricsLookup(fetcher = globalThis.fetch, { reportInstrumental = false } = {}) {
    const cache = new Map();
    const pending = new Map();
    return async input => {
        const artist = clean(input?.artist), title = clean(input?.title), duration = input?.duration;
        if (!validQuery({ artist, title, duration })) return null;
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

module.exports = { createLyricsLookup, parseLrc, estimatedLines, matches, lyricsSearchUrl };
