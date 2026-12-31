"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createLyricsLookup, parseLrc, estimatedLines, matches, lyricsSearchUrl } = require("../mod/lyrics");
const { parseLyricsFile, importLyricsText } = require("../mod/lyrics-format");
const { observePlayer } = require("../mod/wallpaper-player");
const { normalizeUpdate } = require("../mod/wallpaper");
const { lyricIndex } = require("../mod/wallpaper-view");

const track = { title: "Тест № 1", artist: "Студия", duration: 209 };
const record = {
    id: 21, artistName: track.artist, trackName: track.title, duration: 210, hasSyncedLyrics: true,
};

test("LRC handles fractional and repeated timestamps, offsets, empty markers and boundaries", () => {
    assert.deepEqual(parseLrc("[offset:+100]\n[00:02.30][00:13.003]A\n[00:01.1]<00:01.1>B\n[00:01.10]C\n[00:09.2] \n[01:70.00]D\n[00:20.00]E", 18)
        .map(row => [row.fromSec.toFixed(3), row.text]), [["1.000", "B / C"], ["2.200", "A"], ["12.903", "A"]]);
    assert.deepEqual(parseLrc("[ar:test]\n[00:00.00] \ninvalid", 50), []);
    assert.equal(parseLrc("[00:00.00]A\n".repeat(3000), 30).length, 1);
});

test("matching keeps the recording, artist and version together", () => {
    assert.equal(matches(record, track), true);
    assert.equal(matches({ ...record, artistName: "XYZ feat. Студия" }, { ...track, artist: "Студия, X.Y.Z" }), true);
    for (const patch of [{ trackName: "Тест № 1 (Live)" }, { artistName: "Другой" }, { duration: 221 }])
        assert.equal(matches({ ...record, ...patch }, track), false);
});

test("a duet can reuse the lead's timed single only with matching title, album and duration", async () => {
    const query = { title: "Проверка дуэта", artist: "Студия, Гость", duration: 242 };
    const item = { id: 72, trackName: query.title, artistName: "Студия", albumName: query.title,
        duration: 242, hasSyncedLyrics: true };
    for (const change of [{}, { duration: 244 }, { albumName: "Сборник" }, { artistName: "Гость" },
        { trackName: "Проверка дуэта (Live)" }, { hasSyncedLyrics: false }]) {
        const candidate = { ...item, ...change };
        const lookup = createLyricsLookup(async url => {
            if (new URL(url).hostname !== "lrclib.net") return new Response("", { status: 404 });
            return Response.json(String(url).includes("/search") ? [candidate] : {
                ...candidate, syncedLyrics: "[00:16.81]Пример одной строки\n[00:21.50]И ещё одна",
            });
        });
        const result = await lookup(query);
        if (Object.keys(change).length) assert.equal(result, null);
        else assert.deepEqual(result.lines.map(row => row.fromSec), [16.81, 21.5]);
    }
});

test("a different length piano arrangement reuses the exact words and discards old timestamps", async () => {
    const query = { title: "Demo (Piano version)", artist: "Studio", duration: 147 };
    const candidate = { id: 12, artistName: "Studio", trackName: "Demo", duration: 195, hasSyncedLyrics: true };
    const lookup = createLyricsLookup(async url => {
        const u = new URL(url);
        if (u.hostname !== "lrclib.net") return new Response("", { status: 404 });
        if (u.pathname.endsWith("/search")) {
            assert.equal(u.searchParams.get("track_name"), "Demo");
            return Response.json([candidate]);
        }
        return Response.json({ ...candidate, syncedLyrics: "[00:22.50]Opening line\n[02:56.50]Closing line" });
    });
    const result = await lookup(query);
    assert.ok(result.estimated && result.untimed);
    assert.deepEqual(result.lines.map(row => row.text), ["Opening line", "Closing line"]);
    assert.equal(await lookup({ ...query, title: "Demo" }), null);
});

test("countdown starts at the first sung line, preserving later rests and an actual zero onset", () => {
    const intro = "[00:00.00]♫\n[00:02.00]…\n[00:04.00][Intro]\n";
    const timed = "[00:18.52]Проверка вступления\n[00:20.00]♪\n[00:28.02]Второй пример";
    assert.deepEqual(parseLrc(intro + timed, 260), [
        { fromSec: 18.52, text: "Проверка вступления" }, { fromSec: 20, text: "♪" },
        { fromSec: 28.02, text: "Второй пример" },
    ]);
    assert.deepEqual(parseLrc(intro, 260), []);
    assert.deepEqual(parseLrc("[00:00.00]Արև", 260), [{ fromSec: 0, text: "Արև" }]);
});

test("untimed sources strip the intro before spacing the words for alignment", () => {
    const preface = "♫\n...\r\n[Intro]\n (Вступление) \r";
    const phrases = "Первая фраза\n…\nДругая строка";
    assert.deepEqual(estimatedLines(preface + phrases, 260), estimatedLines(phrases, 260));
    assert.equal(estimatedLines(preface + phrases, 260)[1].text, "…");
    assert.deepEqual(estimatedLines(preface, 260), []);
});

test("source links accept only a public track query, never a destination from the renderer", () => {
    const query = { artist: "A & B", title: "Тест?#", url: "file:///test" };
    for (const [name, path, param, suffix = ""] of [["Genius", "https://genius.com/search", "q"],
        ["YouTube", "https://www.youtube.com/results", "search_query", " Lyrics"],
        ["TxTsong", "https://txtsong.ru/", "s"], ["Lyricsify", "https://www.lyricsify.com/search", "q"]]) {
        const url = new URL(lyricsSearchUrl(query, name));
        assert.equal(url.origin + url.pathname, path);
        assert.deepEqual([...url.searchParams], [[param, "A & B Тест?#" + suffix]]);
        assert.equal(lyricsSearchUrl({ artist: "A", title: " " }, name), null);
        assert.equal(lyricsSearchUrl({ artist: "A".repeat(241), title: "B" }, name), null);
    }
    for (const name of ["file:///test", "https://example.org", "__proto__", null])
        assert.equal(lyricsSearchUrl(query, name), null);
});

const original = { title: "Тайнами", artist: "The Adresov", duration: 168.494 };
const timed = "[ar:The Adresov]\n[ti:Тайнами]\n[length:02:48]\n[00:00.00]The Adresov - Тайнами\n" +
    "[00:14.12]Учебная фраза\n[00:17.95]Следующая проверка";

test("Lyricsify accepts a complete LRC for the right release, rejecting a shorter version and snippets", async () => {
    const results = '<a href="https://example.test/lyric/xyz/14">The Adresov - Тайнами</a>' +
        '<a href="/lyric/the-adresov/2">The Adresov - Тайнами (Dark Version)</a>' +
        '<a href="/lyric/the-adresov/55"><span>The Adresov</span> – Тайнами LRC [02:48]</a>';
    const page = '<title>The Adresov - Тайнами LRC [02:48] - Lyrics Download</title><div id="lrc">' +
        timed.replaceAll("\n", "<br>") + '</div><div>Подсказка</div>';
    const requests = [];
    const lookup = input => createLyricsLookup(async (url, options) => {
        const u = new URL(url);
        if (u.hostname !== "www.lyricsify.com") return new Response(null, { status: 404 });
        requests.push([u.pathname, u.searchParams.get("q"), options.credentials, options.redirect]);
        return new Response(u.pathname === "/search" ? results : input);
    });
    const find = lookup(page);
    const match = await find(original);
    assert.equal(match.provider, "Lyricsify");
    assert.equal(match.estimated, false);
    assert.deepEqual(match.lines.map(line => line.fromSec), [14.12, 17.95]);
    assert.equal(normalizeUpdate({ ...original, id: "6", lyrics: match }).lyricsProvider, match.provider);
    assert.deepEqual(requests, [["/search", "The Adresov Тайнами", "omit", "error"], ["/lyric/the-adresov/55", null, "omit", "error"]]);
    assert.equal(await find({ ...original, reject: match.reference }), null);
    for (const html of [results, page.replace("02:48", "02:26"), page.replace("Тайнами", "Тайнами (Dark Version)"),
        page.replace("The Adresov", "Другой"), page.replace("[ar:The Adresov]", "[ar:Другой]"),
        page.replace("Учебная", "<script>0</script>")]) assert.equal(await lookup(html)(original), null);
});

test("TxTsong accepts only the matched heading and the text block with original words", async () => {
    const url = "https://txtsong.ru/the-adresov/the-adresov-taynami/";
    const page = '<div class="text">Обновления<br>Поиск песен</div>' +
        '<h1>Текст песни The Adresov &ndash; Тайнами</h1><div class="entry-content">' +
        '<p>Учебная фраза<br />Следующая проверка</p></div><div>Комментарии</div>';
    const lookup = html => createLyricsLookup(async target =>
        target === url ? new Response(html) : new Response(null, { status: 404 }));
    const value = await lookup(page)(original);
    assert.equal(value.provider, "TxTsong.ru");
    assert.ok(value.estimated && value.untimed && value.exactCredits);
    assert.deepEqual(value.lines.map(line => line.text), ["Учебная фраза", "Следующая проверка"]);
    assert.equal(normalizeUpdate({ ...original, id: "6", lyrics: value }).lyricsProvider, value.provider);
    for (const html of [page.replace("Тайнами", "Тайнами (Dark Version)"), page.replace("The Adresov", "Другой"),
        page.replace("entry-content", "teaser"), page.replace("<br />", "<script>bad()</script>"), "<h1>Just a moment...</h1>"])
        assert.equal(await lookup(html)(original), null);
});

test("Lyricsify can beat a plain catalog even after its text arrives, without blocking on a slow index", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const late of [false, true]) {
        const index = Promise.withResolvers(), detail = Promise.withResolvers();
        let settled = false, cancelled;
        const search = createLyricsLookup(async (url, { signal }) => {
            const { hostname, pathname } = new URL(url);
            if (hostname === "lrclib.net") return Response.json([]);
            if (hostname === "www.lyricsify.com") {
                cancelled = signal;
                return pathname === "/search" ? index.promise : detail.promise;
            }
            if (hostname !== "www.pesni.net") return new Response(null, { status: 404 });
            return new Response('<div class="song-page" data-quote-artist-value="The Adresov" data-quote-title-value="Тайнами">' +
                '<div class="song-block-text">A<br>B</div></div>');
        });
        const result = search(original).finally(() => { settled = true; });
        await flush();
        t.mock.timers.tick(150);
        assert.equal(settled, false);
        if (!late) index.resolve(new Response('<a href="/lyric/the-adresov/taynami.123">The Adresov - Тайнами</a>'));
        await flush();
        t.mock.timers.tick(30);
        await flush();
        assert.equal(settled, late);
        detail.resolve(new Response('<title>The Adresov - Тайнами LRC [02:48] - Lyrics Download</title>' +
            '<div id="lyrics_123_details">' + timed + '</div>'));
        const value = await result;
        assert.equal(cancelled.aborted, true);
        assert.equal(value.provider, late ? "Песни.net" : "Lyricsify");
        assert.equal(value.estimated, late);
    }
});

test("pasted text shares the file parser, including LRC credits and bounds", () => {
    for (const input of ["Первая проба\nПроверка разметки", timed])
        assert.deepEqual(importLyricsText(input, original), parseLyricsFile(Buffer.from(input), ".txt", original));
    const long = ("Пример ".repeat(48) + "\n").repeat(110) + "Последняя фраза";
    assert.equal(importLyricsText(long, original).lines.at(-1).text, "Последняя фраза");
    for (const input of [null, {}, "", " ", "о".repeat(96001), timed.replace("02:48", "02:26"), "<script>bad()</script>",
        timed + "\n[00:07x]Ошибка", "строка\n".repeat(1001), timed + "х".repeat(501), "х".repeat(501)])
        assert.equal(importLyricsText(input, original), null);
    assert.equal(importLyricsText(timed, null), null);
});

test("manual LRC and TXT imports respect tags, encoding, duration and keep the original text", () => {
    for (const data of [Buffer.from(timed), Buffer.from("\ufeff" + timed, "utf16le")]) {
        const result = parseLyricsFile(data, ".lrc", original);
        assert.equal(result.provider, "Мой LRC");
        assert.equal(result.estimated, false);
        assert.deepEqual(result.lines.map(row => row.fromSec), [14.12, 17.95]);
    }
    const text = parseLyricsFile(Buffer.from("Первая\nВторая"), ".txt", original);
    assert.ok(text.imported && text.untimed && text.estimated);
    assert.equal(text.provider, "Мой текст");
    assert.deepEqual(text.lines.map(row => row.text), ["Первая", "Вторая"]);
    for (const input of ["Нет меток", timed.replace("02:48", "02:26"), timed.replace("Тайнами", "Тайнами (Dark Version)"),
        timed.replace("00:17", "03:17"), timed.replace("The Adresov", "Другой"), timed + "\u0000"])
        assert.equal(parseLyricsFile(Buffer.from(input), ".lrc", original), null);
    assert.equal(parseLyricsFile(Buffer.from(timed), ".exe", original), null);
    assert.equal(parseLyricsFile(Buffer.alloc(256 * 1024 + 1), ".txt", original), null);
});

test("manual retry bypasses only negative cache entries and shares in-flight requests", async () => {
    let attempts = 0;
    const lookup = createLyricsLookup(async url => {
        if (new URL(url).hostname !== "lrclib.net") return new Response(null, { status: 404 });
        attempts++;
        if (attempts === 1) return Response.json([]);
        if (attempts === 2) return Response.json([record]);
        return Response.json({ ...record, syncedLyrics: "[00:05.00]A" });
    });
    assert.equal(await lookup(track), null);
    assert.equal(await lookup(track), null);
    assert.equal(attempts, 1);
    const retry = { ...track, retry: true };
    const results = await Promise.all([lookup(retry), lookup(retry), lookup(track)]);
    assert.ok(results.every(value => value?.provider === "LRCLIB"));
    assert.equal((await lookup(retry)).lines[0].fromSec, 5);
    assert.equal(attempts, 3);
});

test("Песни.net verifies the actual catalog entry after a slug miss", async () => {
    const lookup = createLyricsLookup(async url => {
        const { pathname } = new URL(url);
        if (pathname === "/search") return new Response(
            '<a href="https://invalid.example/path">Студия - Тест № 1</a>' +
            '<a href="/text/a/b">Студия - Тест № 1 (Live)</a>' +
            '<a href="/text/other/slug">СТУДИЯ - Тест № 1</a>');
        if (pathname === "/text/other/slug") return new Response(
            '<div class="song-page" data-quote-artist-value="Студия" data-quote-title-value="Тест № 1">' +
            '<div class="song-block-text">A<br>B</div></div>');
        return new Response(null, { status: 404 });
    });
    assert.equal((await lookup(track)).provider, "Песни.net");
});

test("MySongs matches all collaboration credits and mixed Cyrillic titles, without navigation or footers", async () => {
    const song = { title: "Туда, где солнца нет", artist: "Кот Балу, Словетский, Банума", duration: 311.9 };
    const url = "https://mysongs.pro/s/slovetskij/slovetskij-tuda-gde-solnca-net.html";
    const page = '<h1>Текст песни(слова) Словетский, Кот Балу, Банума &ndash; Туда, где Cолнца нет</h1>' +
        '<div itemprop="text"><p align="left"><a>Навигация</a></p><p>[Голос]:<br>Номер один<br>' +
        '<div class="central-a-box"></div>Припев:<br />Номер &amp; два</p><p><em>Кредиты</em></p></div>';
    const lookup = html => createLyricsLookup(async (target, options) => {
        if (target !== url) return new Response(null, { status: 404 });
        assert.equal(options.credentials, "omit");
        return new Response(html);
    });
    const find = lookup(page);
    const match = await find(song);
    assert.equal(match.provider, "MySongs");
    assert.ok(match.untimed && match.estimated && match.exactCredits);
    assert.deepEqual(match.lines.map(line => line.text), ["Номер один", "Номер & два"]);
    const wallpaper = normalizeUpdate({ ...song, id: "31", lyrics: match });
    assert.equal(wallpaper.lyricsProvider, match.provider);
    assert.ok(wallpaper.lines.every(line => !("fromSec" in line)));
    assert.equal(await find({ ...song, reject: match.reference }), null);
    for (const html of [page.replace(", Банума", ""), page.replace("Банума", "Другой"),
        page.replace("Cолнца нет", "Cолнца нет (Remix)"), page.replace("Номер один", "<script>bad()</script>"),
        page.replace('itemprop="text"', 'itemprop="translation"')]) {
        assert.equal(await lookup(html)(song), null);
    }
});

test("Lyricsnet checks both catalog and page, handles duets and excludes ads and translations", async () => {
    const song = { ...track, title: "Дуэт", artist: "Студия, X.Y.Z" };
    const result = '<div class="list-line margint10"><a href="https://lyricsnet.ru/lyrics/duet/">Дуэт</a>' +
        '<a href="https://lyricsnet.ru/artist/xyz/">XYZ</a></div>';
    const page = '<h1>Дуэт</h1></div><h2><a href="https://lyricsnet.ru/artist/xyz/">X.Y.Z.</a></h2>' +
        '<div class="lyric-text margint20"><p>A<br />B</p><p><script>bad()</script></p>' +
        '<p>C &amp; D</p><!-- translated --><p>E</p></div>';
    const lookup = (list, detail) => createLyricsLookup(async url => {
        const { hostname, pathname } = new URL(url);
        if (hostname !== "lyricsnet.ru") return new Response(null, { status: 404 });
        return new Response(pathname === "/" ? list : detail);
    })(song);
    const data = await lookup(result, page);
    assert.equal(data.provider, "Lyricsnet");
    assert.equal(data.estimated, true);
    assert.deepEqual(data.lines.map(row => row.text), ["A", "B", "C & D"]);
    assert.equal(normalizeUpdate({ ...song, id: "1", lyrics: data }).lyricsProvider, "Lyricsnet");
    for (const [list, detail] of [[result + result, page], [result.replace("XYZ", "Другая"), page],
        [result, page.replace("Дуэт", "Дуэт (Live)")], [result, page.replace("X.Y.Z.", "Студия")],
        [result.replace("https://lyricsnet.ru", "https://unrelated.example"), page]]) {
        assert.equal(await lookup(list, detail), null);
    }
});

test("Genius is searched as a browser fallback with its page text verified", async () => {
    const sent = [];
    const page = '<title>The Adresov – Тайнами Lyrics | Genius Lyrics</title>' +
        '<div data-lyrics-container="true">Учебная фраза<br/>Следующая проверка' +
        '<div data-exclude-from-selection="true">Реклама</div></div>';
    const lookup = createLyricsLookup(async (url, options) => {
        const u = new URL(url);
        sent.push(u.href);
        assert.match(options.headers["User-Agent"], /Mozilla\/5\.0/);
        if (u.hostname === "lrclib.net") return Response.json([]);
        if (u.hostname === "genius.com" && u.pathname.startsWith("/api/search")) return Response.json({
            response: { sections: [{ hits: [{ result: {
                title: "Тайнами", full_title: "Тайнами by The Adresov", artist_names: "The Adresov",
                url: "https://genius.com/The-adresov-taynami-lyrics",
            } }] }] },
        });
        if (u.hostname === "genius.com" && u.pathname === "/The-adresov-taynami-lyrics") return new Response(page);
        return new Response(null, { status: 404 });
    });
    const result = await lookup(original);
    assert.equal(result.provider, "Genius");
    assert.ok(result.estimated && result.untimed);
    assert.deepEqual(result.lines.map(row => row.text), ["Учебная фраза", "Следующая проверка"]);
    assert.ok(sent.includes("https://genius.com/The-adresov-taynami-lyrics"));
    assert.equal(await createLyricsLookup(async url => new URL(url).hostname !== "lrclib.net" &&
        String(url).includes("genius") ? new Response(page.replace("Тайнами", "Другая")) : new Response(null, { status: 404 }))(original), null);
});

test("LRCLIB checks metadata before loading one record, deduplicates requests and never sends account data", async () => {
    const urls = [];
    const search = createLyricsLookup(async (url, options) => {
        urls.push(String(url));
        assert.equal(options.credentials, "omit");
        assert.equal(options.redirect, "error");
        assert.deepEqual(Object.keys(options.headers).sort(), ["Accept", "User-Agent"]);
        if (urls.length === 1) return Response.json([
            { ...record, id: 11, trackName: track.title + " [NR]" },
            { ...record, id: 12, hasSyncedLyrics: false, hasPlainLyrics: true, duration: track.duration },
            record,
        ]);
        return Response.json({ ...record, syncedLyrics: "[00:05.00]A\n[00:10.00]B" });
    });
    const [a, b] = await Promise.all([search({ ...track, token: "secret", id: 22 }), search(track)]);
    assert.deepEqual(a, b);
    assert.deepEqual(await search(track), a);
    assert.equal(a.provider, "LRCLIB");
    assert.equal(a.estimated, false);
    assert.equal(a.lines[1].fromSec, 10);
    assert.equal(urls.length, 2);
    assert.deepEqual(Object.fromEntries(new URL(urls[0]).searchParams), { artist_name: track.artist, track_name: track.title });
    assert.equal(urls[1], "https://lrclib.net/api/get/21");
});

test("LRCLIB skips a social-profile placeholder and preserves the next candidate's original times", async () => {
    const credits = "...\nİnstagram: studio_test\nInstagram: artist.test\nhttps://instagram.com/example";
    const seen = [];
    const lookup = createLyricsLookup(async url => {
        const path = new URL(url).pathname;
        seen.push(path);
        if (path.endsWith("/search")) return Response.json([record, { ...record, id: 22 }]);
        if (path.endsWith("/21")) return Response.json({ ...record, plainLyrics: credits,
            syncedLyrics: "[00:01]İnstagram: studio_test\n[00:03]Telegram: @studio_test" });
        if (path.endsWith("/22")) return Response.json({ ...record, id: 22,
            syncedLyrics: "[00:01]Instagram: studio_test\n[00:09]A song about Instagram\n[00:20]Second line" });
        throw Error("unexpected provider");
    });
    const result = await lookup(track);
    assert.deepEqual(seen, ["/api/v2/search", "/api/get/21", "/api/get/22"]);
    assert.deepEqual(result.lines, [{ text: "A song about Instagram", fromSec: 9 }, { text: "Second line", fromSec: 20 }]);
    assert.equal(importLyricsText("Instagram: studio_test\nSecond line", track).lines[0].text, "Instagram: studio_test");
});

test("a hung LRCLIB search releases the other catalogs after half a second", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const calls = [];
    const lookup = createLyricsLookup(async (url, { signal }) => {
        calls.push({ host: new URL(url).hostname, signal });
        if (calls.length === 1) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        return new Response('<div class="song-page" data-quote-artist-value="Студия" data-quote-title-value="Тест № 1">' +
            '<div class="song-block-text">A<br>B</div></div>');
    });
    const requested = lookup(track);
    t.mock.timers.tick(499);
    assert.deepEqual(calls.map(call => call.host), ["lrclib.net"]);
    t.mock.timers.tick(1);
    await flush();
    t.mock.timers.tick(180);
    assert.equal((await requested).provider, "Песни.net");
    assert.equal(calls[0].signal.aborted, true);
    t.mock.timers.tick(4500);
    assert.deepEqual(calls.map(call => call.host), ["lrclib.net", "www.lyricsify.com", "www.pesni.net"]);
});

test("automatic playback starts backups at 100 ms and fast skips never evict the current search or cache a cancellation", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const calls = [];
    const lookup = createLyricsLookup((url, { signal }) => new Promise((_, reject) => {
        calls.push({ host: new URL(url).hostname, signal });
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const request = i => lookup({ ...track, title: "Тест номер " + i }, track);
    const current = lookup(track, track);
    const old = request(2), next = request(3);
    t.mock.timers.tick(99);
    assert.deepEqual(calls.map(c => c.host), Array(3).fill("lrclib.net"));
    const latest = request(4);
    assert.deepEqual(calls.map(c => c.signal.aborted), [false, true, false, false]);
    assert.equal(await old, null);
    const again = request(2);
    assert.equal(calls.length, 5, "the skipped track can be requested again immediately");
    assert.equal(await next, null);
    t.mock.timers.tick(1);
    assert.deepEqual(calls.slice(5).map(c => c.host), ["www.lyricsify.com", "www.pesni.net"]);
    assert.ok(!calls[0].signal.aborted);
    t.mock.timers.tick(5000);
    assert.deepEqual(await Promise.all([current, latest, again]), [null, null, null]);
    assert.ok(calls.every(c => c.signal.aborted));
});

test("an exact synchronized recording wins over a quick plain result unless the deadline expires", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const late of [false, true]) {
        let respond, plain = 0, settled = false;
        const lookup = createLyricsLookup(async url => {
            const { hostname, pathname } = new URL(url);
            if (hostname === "www.lyricsify.com") return new Response(null, { status: 404 });
            if (hostname !== "lrclib.net") {
                plain++;
                return new Response('<div class="song-page" data-quote-artist-value="Студия" data-quote-title-value="Тест № 1">' +
                    '<div class="song-block-text">A<br>B</div></div>');
            }
            if (pathname.endsWith("/search")) return Response.json([record]);
            return new Promise(resolve => { respond = () => resolve(Response.json({ ...record, syncedLyrics: "[00:06.0]A" })); });
        });
        const requested = lookup(track).finally(() => { settled = true; });
        await flush();
        t.mock.timers.tick(500);
        await flush();
        assert.equal(plain, 1);
        assert.equal(settled, false);
        if (late) t.mock.timers.tick(4000);
        respond();
        const value = await requested;
        assert.equal(value.provider, late ? "Песни.net" : "LRCLIB");
        assert.equal(value.estimated, late);
        assert.equal(await lookup(track), value);
    }
});

test("missing Russian track uses verified text without leaking estimated times to the wallpaper", async () => {
    const song = { artist: "Armich", title: "Смесь", duration: 162 };
    const calls = [];
    const lookup = createLyricsLookup(async (url, options) => {
        calls.push(String(url));
        if (new URL(url).hostname === "lrclib.net") return Response.json([]);
        assert.equal(options.credentials, "omit");
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Accept, "text/html");
        return new Response('<div class="song-page" data-controller="quote" data-quote-title-value="&#1057;месь" data-quote-artist-value="ARMICH">' +
            '<div class="song-block-text">A &amp; B<br>C&#x2026;<br />[Section]<br/>D</div>' +
            '<div class="song-meaning">not lyrics</div></div>');
    });
    const result = await lookup(song);
    assert.equal(result.provider, "Песни.net");
    assert.equal(result.estimated, true);
    assert.equal(result.untimed, true);
    assert.deepEqual(result.lines.map(row => row.text), ["A & B", "C…", "D"]);
    assert.equal(calls[2], "https://www.pesni.net/text/armich/smes");
    assert.equal(calls.length, 3);
    const wallpaper = normalizeUpdate({ ...song, id: "song", lyrics: result });
    assert.equal(wallpaper.lyricsProvider, result.provider);
    assert.equal(wallpaper.estimated, true);
    assert.equal(wallpaper.untimed, true);
    assert.deepEqual(wallpaper.lines, result.lines.map(({ text }) => ({ text })));
    for (const pos of [20, 120, 6]) assert.equal(lyricIndex(wallpaper.lines, pos), -1);
});

test("Perevod-pesen validates both credits and publishes only the original, also on the wallpaper", async () => {
    const song = { artist: "Даена", title: "DMG", duration: 196 };
    const page = '<article><h1>Перевод песни Даена – DMG</h1>' +
        ["One &amp; two", "Next line"].map(text =>
            '<div class="stroka"><div class="text">' + text + '</div><div class="translation">Перевод</div></div>').join("") +
        '</article><div class="stroka"><div class="text">Other song</div></div>';
    for (const html of [page, page.replace("Даена", "Другая"), page.replace("DMG", "DMG Live")]) {
        const lookup = createLyricsLookup(async url => url === "https://www.perevod-pesen.ru/daena-dmg/"
            ? new Response(html) : new Response(null, { status: 404 }));
        const value = await lookup(song, song);
        if (html !== page) { assert.equal(value, null); continue; }
        assert.equal(value?.provider, "Perevod-pesen.ru");
        assert.ok(value.exactCredits && value.untimed);
        const wallpaper = normalizeUpdate({ ...song, id: "5", lyrics: value });
        assert.equal(wallpaper.lyricsProvider, value.provider);
        assert.deepEqual(wallpaper.lines, [{ text: "One & two" }, { text: "Next line" }]);
    }
});

test("Russian fallback skips name collisions, wrong versions, markup and oversized pages", async () => {
    const page = '<div class="song-page" data-quote-artist-value="Студия" data-quote-title-value="Тест № 1">' +
        '<div class="song-block-text">A<br>B</div></div>';
    for (const html of [
        page.replace("Студия", "Другая"),
        page.replace("Тест № 1", "Тест № 1 Live"),
        page.replace("song-block-text", "song-meaning"),
        page.replace("A<br>B", "<script>bad()</script>"),
        page + " ".repeat(512 * 1024),
    ]) {
        const hosts = [];
        const lookup = createLyricsLookup(async url => {
            const host = new URL(url).hostname;
            hosts.push(host);
            if (host === "lrclib.net") return Response.json([]);
            if (host === "www.pesni.net") return new Response(html);
            return Response.json({ lyrics: "C\nD" });
        });
        assert.equal((await lookup(track)).provider, "lyrics.ovh");
        assert.deepEqual(hosts, ["lrclib.net", "www.lyricsify.com", "www.pesni.net", "www.pesni.net",
            "www.perevod-pesen.ru", "txtsong.ru", "txtsong.ru", "lyricsnet.ru", "api.lyrics.ovh"]);
    }
});

test("secondary service provides explicitly estimated timing, unavailable and instrumental results stay empty", async () => {
    const lookup = createLyricsLookup(async url => {
        if (String(url).startsWith("https://lrclib.net/")) throw new Error("offline");
        if (["www.pesni.net", "www.perevod-pesen.ru", "lyricsnet.ru", "txtsong.ru", "www.lyricsify.com"].includes(new URL(url).hostname))
            return new Response(null, { status: 404 });
        assert.equal(new URL(url).hostname, "api.lyrics.ovh");
        return Response.json({ lyrics: "A\n\nB\nC" });
    });
    const result = await lookup(track);
    assert.equal(result.estimated, true);
    assert.equal(result.provider, "lyrics.ovh");
    assert.equal(lyricIndex(result.lines, 145, track.duration), 2);
    let attempts = 0;
    const instrumental = createLyricsLookup(async () => {
        attempts++;
        return Response.json([{ ...record, instrumental: true, hasSyncedLyrics: false }]);
    });
    assert.equal(await instrumental(track), null);
    assert.equal(await instrumental(track), null);
    assert.equal(await instrumental({ ...track, artist: "" }), null);
    assert.equal(attempts, 1);
    const unavailable = createLyricsLookup(async () => new Response("broken"));
    assert.equal(await unavailable(track), null);
});

test("minimized player prefetches just the next shuffled track and hands off its unfinished lookup", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const data = [1, 2, 3].map(id => ({
        id, title: "Тест " + id, artists: [{ name: "Студия" }], durationMs: 100000, isLyricsAvailable: id === 1,
    }));
    const queueState = {
        index: { value: 0 }, order: { value: [0, 2, 1] },
        entityList: { value: data.map(meta => ({ entity: { data: { meta } } })) },
    };
    const root = { isRootModel: true, sonataState: { isPlaying: true, duration: 100, entityMeta: data[0] } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
    const doc = { hidden: true, querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    const lookups = [], wallpaper = [];
    let change, finish;
    observePlayer({
        getSettings: async () => ({ wallpaper: false }),
        onSettingsChanged(fn) { change = fn; },
        lookupLyrics: q => new Promise(resolve => { lookups.push(q.title); finish = resolve; }),
        sendWallpaper(update) { wallpaper.push(update); },
    }, doc);
    await Promise.resolve();
    bar.__reactFiber$test.return = { memoizedProps: { value: { state: { queueState } } } };
    t.mock.timers.tick(4000);
    assert.deepEqual(lookups, ["Тест 3"]);
    assert.equal(wallpaper.length, 0);
    queueState.index.value = 1;
    root.sonataState.entityMeta = data[2];
    data[1].isLyricsAvailable = true;
    change({ wallpaper: true, wallpaperScreens: [{ view: "player" }] });
    t.mock.timers.tick(2000);
    const lines = [{ text: "Тест", fromSec: 0 }];
    finish({ lines, provider: "LRCLIB" });
    await Promise.resolve();
    assert.deepEqual(wallpaper.at(-1).lyrics.lines, lines);
    assert.deepEqual(lookups, ["Тест 3"]);
    change({ wallpaper: false, externalLyrics: false });
    data[1].isLyricsAvailable = false;
    t.mock.timers.tick(3000);
    assert.equal(lookups.length, 1);
});

test("client and wallpaper share one fallback, ignore stale replies and yield to late native lyrics", async t => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000 });
    const meta = id => ({ id, title: "Тест " + id, artists: [{ name: "Студия" }] });
    const root = { isRootModel: true, sonataState: { isPlaying: false, position: 0, duration: 100, entityMeta: meta("1") } };
    const bar = { __reactFiber$test: { memoizedProps: { value: root } } };
    const doc = { querySelector: () => bar, addEventListener() {}, removeEventListener() {} };
    const requests = [], wallpapers = [], client = [];
    const response = { provider: "LRCLIB", estimated: false, lines: [{ text: "Hello", fromSec: 4 }, { text: "Night", fromSec: 20 }] };
    const displayed = { ...response, hasReadings: true, lines: [
        { ...response.lines[0], reading: "Хэллоу" }, { ...response.lines[1], reading: "Найт" },
    ] };
    const old = globalThis.appYaCreateLyricsPanel;
    t.after(() => {
        if (old) globalThis.appYaCreateLyricsPanel = old;
        else delete globalThis.appYaCreateLyricsPanel;
    });
    globalThis.appYaCreateLyricsPanel = () => (song, value) => client.push([song?.id, value]);
    let change;
    observePlayer({
        getSettings: async () => ({ wallpaper: true }),
        onSettingsChanged(fn) { change = fn; },
        lookupLyrics: metadata => new Promise(resolve => requests.push({ metadata, resolve })),
        sendWallpaper(data) { wallpapers.push(normalizeUpdate(data)); },
    }, doc);
    await Promise.resolve();
    t.mock.timers.tick(500);
    root.sonataState.entityMeta = meta("2");
    t.mock.timers.tick(250);
    t.mock.timers.tick(500);
    assert.equal(requests.length, 2);
    requests[0].resolve(response);
    await Promise.resolve();
    t.mock.timers.tick(250);
    assert.equal(client.at(-1)[1], null);
    assert.equal(wallpapers.at(-1).lines, undefined);
    requests[1].resolve(response);
    await Promise.resolve();
    t.mock.timers.tick(250);
    assert.deepEqual(client.at(-1), ["2", displayed]);
    assert.ok(!response.lines[0].reading);
    const delivered = wallpapers.at(-1);
    assert.deepEqual(delivered.lines, displayed.lines);
    assert.equal(delivered.lyricsProvider, "LRCLIB");
    for (const [position, index] of [[35, 1], [1, -1], [6, 0]]) {
        root.sonataState.position = position;
        t.mock.timers.tick(250);
        assert.equal(lyricIndex(delivered.lines, wallpapers.at(-1).position, 100), index);
    }
    root.fullscreenPlayer = { syncLyrics: { isResolved: true, currentTrackId: "2", lines: [{ text: "Native", fromSec: 0 }] } };
    t.mock.timers.tick(250);
    assert.deepEqual(wallpapers.at(-1).lines[0], { text: "Native", fromSec: 0, reading: "Нэйтив" });
    assert.deepEqual(client.at(-1)[1], { lines: wallpapers.at(-1).lines, hasReadings: true });
    change({ wallpaper: false, externalLyrics: false });
    root.sonataState.entityMeta = meta("3");
    t.mock.timers.tick(10000);
    assert.equal(requests.length, 2);
    change({ wallpaper: false, externalLyrics: true });
    const count = wallpapers.length;
    t.mock.timers.tick(500);
    assert.equal(requests.length, 3);
    requests[2].resolve(response);
    await Promise.resolve();
    t.mock.timers.tick(250);
    assert.deepEqual(client.at(-1), ["3", displayed]);
    assert.equal(wallpapers.length, count);
    change({ wallpaper: false, externalLyrics: false });
    assert.equal(client.at(-1)[1], null);
});
