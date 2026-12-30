"use strict";

const { loadCatalogPage } = require("./lyrics-route");
const { clean, key, reference, acceptable, parseLrc, credits, sameArtist, matches, slug, transliteration,
    decodeText, russianTitle, estimatedLines, readLyricsText, lyricsSearchUrl, validQuery, creditsMatch } = require("./lyrics-format");

// Public catalogs expect a normal desktop browser identity. Cookies for the
// requested origin may be supplied by the host, never for another domain.
const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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

// The left column contains the original, the adjacent column is a translation.
// Accept a page only when its own heading confirms both release and artist.
async function originalLines(fetcher, track) {
    const artist = slug(track.artist), title = slug(track.title);
    if (!artist || !title) return [];
    const html = await requestText(fetcher, "https://www.perevod-pesen.ru/" + artist + "-" + title + "/", "text/html");
    const main = html?.match(/<article\b[^<>]*>([\s\S]*?)<\/article>/i)?.[1];
    const heading = main?.match(/<h1\b[^<>]*>\s*Перевод песни\s+([^<>]+)<\/h1>/i)?.[1];
    if (!heading || !creditsMatch(decodeText(heading), track)) return [];
    const rows = [];
    for (const [, text] of main.matchAll(/<div\s+class=["']stroka["']>\s*<div\s+class=["']text["']>([^<>]{1,1000})<\/div>/gi)) {
        const line = clean(decodeText(text));
        if (line && !line.includes("<")) rows.push(line);
    }
    return rows.length >= 2 ? estimatedLines(rows.join("\n"), track.duration) : [];
}

async function requestText(fetcher, url, accept, browser = false) {
    const headers = { Accept: accept, "User-Agent": userAgent };
    if (browser) headers["Accept-Language"] = "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7";
    return fetcher(url, {
        headers, credentials: "omit", redirect: browser ? "follow" : "error",
        signal: AbortSignal.timeout(browser ? 5000 : 3000),
    });
}

async function json(fetcher, url) {
    const text = await requestText(fetcher, url, "application/json");
    return text ? JSON.parse(text) : null;
}

// Some catalog entries consist solely of the uploader's social handles.
// Strip standalone credits before parsing so other timestamps stay intact.
function catalogText(value) {
    if (typeof value !== "string") return "";
    return value.slice(0, 96000).split(/\r\n?|\n/).filter(row => {
        const text = row.replace(/^(?:\s*\[\d+:\d+(?:[.:]\d+)?\])+/, "")
            .normalize("NFKD").replace(/\p{M}/gu, "").trim();
        return !/^(?:instagram|insta|ig|tiktok|telegram|vk|twitter|youtube)\s*:\s*@?[\w.-]+$/i.test(text) &&
            !/^(?:https?:\/\/)?(?:www\.)?(?:instagram\.com|tiktok\.com|t\.me|vk\.com|twitter\.com|youtube\.com)\/\S+$/i.test(text);
    }).join("\n");
}

async function findLrc(fetcher, track, preferSync) {
    const { artist, title, duration } = track;
    const base = title.replace(/\s*(?:[-–—]\s*|\(\s*|\[\s*|\s+)(?:piano|acoustic)(?:\s+version)?\s*[)\]]?\s*$/i, "").trim() || title;
    const arrangement = base !== title || track.arrangement;
    const lead = artist.split(", ")[0];
    const search = new URL("https://lrclib.net/api/v2/search");
    search.searchParams.set("track_name", base);
    search.searchParams.set("artist_name", lead);
    const records = await json(fetcher, search);
    if (!Array.isArray(records)) return null;
    function rank(record) {
        if (matches(record, track)) return 0;
        if (record?.instrumental || key(record?.trackName) !== key(base) || !Number.isFinite(record.duration)) return Infinity;
        const delta = Math.abs(record.duration - duration);
        // A duet can be filed under the lead alone. Require a matching
        // eponymous single, title, duration and timed lyrics for this exception.
        if (!arrangement && artist !== lead && sameArtist(record.artistName, lead) &&
            key(record.albumName) === key(base) && delta <= 1) return 1;
        if (arrangement && sameArtist(record.artistName, artist) && delta <= duration * .4)
            return delta <= 1 ? 2 : 3;
        return Infinity;
    }
    const candidates = records.filter(record => Number.isSafeInteger(record?.id) && Number.isFinite(rank(record)) &&
        (rank(record) !== 1 || record.hasSyncedLyrics))
        .sort((a, b) => Number(rank(a) === 3) - Number(rank(b) === 3) ||
            Number(!!b.hasSyncedLyrics) - Number(!!a.hasSyncedLyrics) || rank(a) - rank(b) ||
            Math.abs(a.duration - duration) - Math.abs(b.duration - duration) ||
            Number(key(b.albumName) === key(base)) - Number(key(a.albumName) === key(base)));
    if (candidates[0]?.instrumental) return { instrumental: true };
    let fallback;
    for (const candidate of candidates.slice(0, Math.min(5, 2 + track.rejected.size))) {
        if (!candidate.hasSyncedLyrics && !candidate.hasPlainLyrics) continue;
        if (candidate.hasSyncedLyrics) preferSync();
        const record = await json(fetcher, "https://lrclib.net/api/get/" + candidate.id).catch(() => null);
        if (!record || record.instrumental || rank(record) !== rank(candidate) ||
            (record.id != null && record.id !== candidate.id)) continue;
        const kind = rank(record);
        const lines = parseLrc(catalogText(record.syncedLyrics), record.duration);
        if (kind !== 3 && acceptable(track, lines)) return { lines, provider: "LRCLIB", estimated: false };
        if (kind === 1) continue;
        // An arrangement with a different running time can share words,
        // never its timestamps. The timing engine must hear this version.
        const words = catalogText(record.plainLyrics) || (kind === 3 ? lines.map(row => row.text).join("\n") : "");
        const plain = estimatedLines(words, duration);
        if (acceptable(track, plain)) fallback ||= { lines: plain, provider: "LRCLIB", estimated: true, exactCredits: true };
        if (fallback && !candidates[1]?.hasSyncedLyrics) break;
    }
    return fallback;
}

function geniusBlocks(html) {
    const blocks = [];
    const open = /<div\b[^>]*\bdata-lyrics-container\s*=\s*["']true["'][^>]*>/gi;
    let match;
    while ((match = open.exec(html))) {
        let depth = 1, index = match.index + match[0].length;
        const start = index;
        while (depth > 0 && index < html.length) {
            const nextOpen = html.indexOf("<div", index);
            const nextClose = html.indexOf("</div", index);
            if (nextClose < 0) break;
            if (nextOpen >= 0 && nextOpen < nextClose) {
                depth++;
                index = nextOpen + 4;
            } else {
                depth--;
                if (depth === 0) {
                    blocks.push(html.slice(start, nextClose));
                    break;
                }
                index = nextClose + 5;
            }
        }
    }
    return blocks;
}

function geniusPage(html, track) {
    if (!html) return [];
    const title = clean(decodeText(html.match(/<title\b[^>]*>([\s\S]{1,700}?)<\/title>/i)?.[1] || ""))
        .replace(/\s*\|\s*Genius Lyrics.*$/i, "").replace(/\s+Lyrics$/i, "");
    if (title && !creditsMatch(title, track) &&
        key(title) !== key(track.artist + " " + track.title) &&
        key(title) !== key(track.title)) return [];
    const lines = [];
    for (const block of geniusBlocks(html)) {
        const text = decodeText(block
            .replace(/<script\b[\s\S]*?<\/script>/gi, "")
            .replace(/<div\b[^>]*data-exclude-from-selection[^>]*>[\s\S]*?<\/div>/gi, "")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/?(?:p|i|em|b|strong|span|a)\b[^>]*>/gi, "")
            .replace(/<[^>]+>/g, ""));
        for (const row of text.split(/\r?\n/)) {
            const line = clean(row);
            if (!line || /^(?:you might also like|embed|share|copy|lyrics)$/i.test(line)) continue;
            lines.push(line);
        }
    }
    const result = estimatedLines(lines.join("\n"), track.duration);
    return result.length >= 2 ? result : [];
}

async function findGenius(fetcher, track) {
    const { title, artist } = track;
    const search = "https://genius.com/api/search/multi?per_page=5&q=" +
        encodeURIComponent((artist + " " + title).trim());
    const data = await json(fetcher, search).catch(() => null);
    const candidates = [];
    if (!data) {
        // If the public search endpoint is unavailable, read the same results
        // from the regular browser-facing search page.
        const page = await requestText(fetcher, "https://genius.com/search?q=" +
            encodeURIComponent((artist + " " + title).trim()), "text/html", true).catch(() => null);
        for (const match of String(page || "").matchAll(
            /<a\b[^>]*\bhref=["'](https:\/\/genius\.com\/[^"'?#]+-lyrics)["'][^>]*>([\s\S]{1,800}?)<\/a>/gi)) {
            const label = clean(decodeText(match[2].replace(/<[^>]+>/g, " ")));
            if (!creditsMatch(label, track) && key(label) !== key(title) && !label.includes(title)) continue;
            try {
                const url = new URL(match[1]);
                if (url.protocol === "https:" && url.hostname === "genius.com" && url.pathname.startsWith("/"))
                    candidates.push({ url: url.href, exact: sameArtist(label, artist) });
            } catch { /* ignore malformed links */ }
        }
    }
    for (const section of data?.response?.sections || []) {
        for (const hit of section?.hits || []) {
            const item = hit?.result;
            if (!item || typeof item.url !== "string") continue;
            const name = clean(item.title || "");
            const full = clean(item.full_title || "");
            if (key(name) !== key(title) && key(full) !== key(artist + " " + title) &&
                !creditsMatch(full, track)) continue;
            if (!sameArtist(item.artist_names || item.primary_artist?.name || "", artist, true) &&
                !creditsMatch(full, track)) continue;
            try {
                const url = new URL(item.url);
                if (url.protocol !== "https:" || url.hostname !== "genius.com" || !url.pathname.startsWith("/")) continue;
                candidates.push({ url: url.href, exact: sameArtist(item.artist_names || item.primary_artist?.name || "", artist) });
            } catch { /* ignore malformed result links */ }
        }
    }
    candidates.sort((a, b) => Number(b.exact) - Number(a.exact));
    for (const candidate of candidates.slice(0, 3)) {
        const page = await requestText(fetcher, candidate.url, "text/html", true).catch(() => null);
        const lines = geniusPage(page, track);
        if (acceptable(track, lines)) return { lines, provider: "Genius", estimated: true, exactCredits: true };
    }
    return null;
}

function embeddedLyrics(html) {
    let best = "";
    for (const match of String(html || "").matchAll(
        /"(?:lyrics|text|textRepresentation|snippet)"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
        try {
            const value = JSON.parse('"' + match[1] + '"');
            if (value.length > best.length && value.includes("\n")) best = value;
        } catch { /* ignore non-string data */ }
    }
    return best;
}

function shazamPage(html, track) {
    if (!html) return [];
    const raw = embeddedLyrics(html);
    if (raw) {
        const lines = estimatedLines(clean(raw), track.duration);
        if (lines.length >= 2 && acceptable(track, lines)) return lines;
    }
    const text = decodeText(String(html)
        .replace(/<script\b[\s\S]*?<\/script>/gi, "")
        .replace(/<style\b[\s\S]*?<\/style>/gi, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n")
        .replace(/<[^>]+>/g, ""));
    const index = text.search(/\b(?:Lyrics|Текст песни|Слова)\b/);
    if (index < 0) return [];
    const lines = estimatedLines(clean(text.slice(index).replace(/^[^\n]*\n?/, "")), track.duration);
    return lines.length >= 2 && acceptable(track, lines) ? lines : [];
}

async function findShazam(fetcher, track) {
    const { title, artist, duration } = track;
    const results = await json(fetcher, "https://itunes.apple.com/search?term=" +
        encodeURIComponent(artist + " " + title) + "&entity=song&limit=10&country=RU").catch(() => null);
    const songs = Array.isArray(results?.results) ? results.results : [];
    const found = songs.filter(item => {
        const name = clean(item?.trackName || "");
        const credit = clean(item?.artistName || "");
        const length = Number(item?.trackTimeMillis) / 1000;
        return key(name) === key(title) && sameArtist(credit, artist, true) &&
            Number.isFinite(length) && Math.abs(length - duration) <= 1.5;
    }).sort((a, b) => sameArtist(a.artistName, artist) ? -1 : sameArtist(b.artistName, artist) ? 1 : 0);
    for (const item of found.slice(0, 3)) {
        const id = Number(item.trackId);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        for (const url of [
            `https://www.shazam.com/ru-ru/song/${id}`,
            `https://www.shazam.com/song/${id}`,
        ]) {
            const page = await requestText(fetcher, url, "text/html", true).catch(() => null);
            const lines = shazamPage(page, track);
            if (acceptable(track, lines)) return { lines, provider: "Shazam", estimated: true, exactCredits: true };
        }
    }
    return null;
}

// LRCLIB gets a head start, then Lyricsify and the plain catalogs race.
// A slow index may hold a plain result for 180 ms at most. Only a matching
// timed candidate can extend that wait to the overall deadline.
function findLyrics(fetcher, track, instrumental, job) {
    const { artist, title, duration } = track;
    const noVocals = /(?:\binstrumental\b|инструментал|минусовка)/i.test(title);
    const providers = [];
    if (!noVocals) {
        const russian = /[а-яё]/i.test(artist + title);
        if (russian) {
            if (credits(artist).length > 1) providers.push(["MySongs", mySongsLines]);
            providers.push(["Песни.net", pesniLines]);
        }
        if (russian || /[a-z]/i.test(title)) providers.push(["Perevod-pesen.ru", originalLines]);
        if (russian) providers.push(["TxTsong.ru", txtSongLines], ["Lyricsnet", lyricsnetLines]);
        providers.push(["lyrics.ovh", async request => {
            const url = "https://api.lyrics.ovh/v1/" + encodeURIComponent(artist) + "/" + encodeURIComponent(title);
            const data = await json(request, url);
            return estimatedLines(data?.lyrics, duration);
        }]);
    }
    const stop = new AbortController();
    const request = provider => (url, options) => {
        const signal = AbortSignal.any([options.signal, stop.signal]);
        signal.throwIfAborted();
        job.report.set(provider, "Ищу текст");
        return loadCatalogPage(fetcher, job.fallback, url, { ...options, signal }, (status, retry) => {
            if (stop.signal.aborted) return;
            job.report.set(provider, (status || "Нет совпадений") + (retry ? " · резерв" : ""));
            if (retry) job.report.set("Резервное подключение", job.route);
        });
    };
    return new Promise(resolve => {
        let next = 0, active = 0, timer, grace, backup, extendedTimer;
        let secondary = false, expired = false, extended = false, limit;
        const sync = new Map();
        const deadline = setTimeout(() => finish(backup), 4500);
        job.cancel = () => finish(null);
        function finish(value) {
            if (stop.signal.aborted) return;
            clearTimeout(timer);
            clearTimeout(grace);
            clearTimeout(deadline);
            clearTimeout(extendedTimer);
            clearTimeout(limit);
            for (const [provider, status] of job.report) {
                if (status === "Ищу текст") job.report.set(provider, value ? "Поиск завершён" : "Истекло время");
            }
            if (value?.provider) job.report.set(value.provider, value.estimated ? "Текст без меток" : "Текст с метками");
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
        function startExtended() {
            if (extended || stop.signal.aborted || backup) return;
            extended = true;
            clearTimeout(timer);
            clearTimeout(grace);
            clearTimeout(deadline);
            clearTimeout(extendedTimer);
            limit = setTimeout(() => finish(backup || null), 7000);
            active++;
            Promise.allSettled([
                findGenius(request("Genius"), track).catch(() => null),
                findShazam(request("Shazam"), track).catch(() => null),
            ]).then(results => {
                active--;
                if (stop.signal.aborted) return;
                const found = results.map(item => item.status === "fulfilled" ? item.value : null)
                    .filter(value => value?.lines && acceptable(track, value.lines))
                    .sort((a, b) => b.lines.length - a.lines.length)[0];
                // Fast misses from the extended catalogs must not cancel a
                // pending retry on the selected adapter.
                if (found || backup || !job.fallback || !active) finish(found || backup || null);
            });
        }
        extendedTimer = setTimeout(startExtended, 1600);
        function startPlain() {
            clearTimeout(timer);
            if (stop.signal.aborted || backup) return;
            if (next === providers.length) {
                if (!active) startExtended();
                return;
            }
            if (next + 1 < providers.length) timer = setTimeout(startPlain, job.automatic ? 120 : 300);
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
            search(request(provider), track, () => sync.set(provider, true)).catch(() => null).then(result => {
                active--;
                if (stop.signal.aborted) return;
                sync.delete(provider);
                if (Array.isArray(result)) {
                    result = acceptable(track, result) ? { lines: result, provider, estimated: true,
                        exactCredits: ["MySongs", "Песни.net", "TxTsong.ru", "Perevod-pesen.ru"].includes(provider) } : null;
                }
                if (result && !result.estimated) return finish(result);
                if (result && (!backup || (!backup.exactCredits && result.exactCredits))) backup = result;
                if (!secondary) startSecondary();
                else if (!backup && (!timed || active === sync.size)) startPlain();
                if (backup) useBackup();
                else if (extended && !active) finish(null);
            });
        }
        timer = setTimeout(startSecondary, job.automatic ? 100 : 500);
        run("LRCLIB", findLrc, true);
    });
}

function createLyricsLookup(fetcher = globalThis.fetch, { reportInstrumental = false, cookies = null, fallback = null, route = "" } = {}) {
    const cache = new Map();
    const pending = new Map();
    const cacheKey = ({ artist, title, duration, arrangement }) =>
        JSON.stringify([key(artist), key(title), Math.round(duration), !!arrangement]);
    const originFetch = cookies ? async (url, options = {}) => {
        let cookie = "";
        try { cookie = await cookies(new URL(url).origin); } catch { }
        if (!cookie) return fetcher(url, options);
        return fetcher(url, { ...options, headers: { ...(options.headers || {}), Cookie: cookie } });
    } : fetcher;
    async function lookup(input, playing) {
        const artist = clean(input?.artist), title = clean(input?.title), duration = input?.duration;
        if (!validQuery({ artist, title, duration })) return null;
        const arrangement = input.arrangement === true;
        const id = cacheKey({ artist, title, duration, arrangement });
        if (pending.has(id)) return pending.get(id).task;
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
        const job = { fallback, report: new Map(), route: route.replace(/^interface:/, "") || "Включено", automatic: !!playing && validQuery(playing) };
        if (pending.size >= 3) {
            // Several quick skips must not strand the current song or its
            // successor behind requests for tracks that have already left.
            if (!job.automatic) return null;
            const keep = cacheKey(playing);
            const oldest = [...pending.keys()].find(k => k !== keep);
            const stale = pending.get(oldest);
            pending.delete(oldest);
            stale.cancel();
        }
        const result = findLyrics(originFetch, { artist, title, duration, rejected, arrangement },
            reportInstrumental ? { instrumental: true } : null, job);
        job.task = result.catch(() => null).then(value => {
            if (pending.get(id) !== job) return null;
            pending.delete(id);
            if (value?.estimated) value.untimed = true;
            if (value?.lines) value.reference = reference(value.lines);
            cache.delete(id);
            if (cache.size >= 64) cache.delete(cache.keys().next().value);
            cache.set(id, { value, rejected, report: job.report, expires: Date.now() + (value ? 3600000 : 120000) });
            return value;
        });
        pending.set(id, job);
        return job.task;
    }
    lookup.details = input => {
        const artist = clean(input?.artist), title = clean(input?.title), duration = input?.duration;
        if (!validQuery({ artist, title, duration })) return [];
        const id = cacheKey({ artist, title, duration, arrangement: input.arrangement === true });
        const entry = pending.get(id) || cache.get(id);
        return [...(entry?.report || [])].map(([source, status]) => ({ source, status }));
    };
    lookup.clear = () => {
        for (const job of pending.values()) job.cancel();
        pending.clear();
        cache.clear();
    };
    return lookup;
}

module.exports = { createLyricsLookup, parseLrc, estimatedLines, matches, lyricsSearchUrl };
