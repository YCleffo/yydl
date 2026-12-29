"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { createLyricsLookup, parseLrc, estimatedLines, matches, geniusSearchUrl } = require("../mod/lyrics");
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

test("Genius accepts a track query only and never a destination from the renderer", () => {
    const url = new URL(geniusSearchUrl({ artist: "A & B", title: "Тест?#", url: "file:///test" }));
    assert.equal(url.origin + url.pathname, "https://genius.com/search");
    assert.deepEqual([...url.searchParams], [["q", "A & B Тест?#"]]);
    assert.equal(geniusSearchUrl({ artist: "A", title: " " }), null);
    assert.equal(geniusSearchUrl({ artist: "A".repeat(241), title: "B" }), null);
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
    assert.equal((await requested).provider, "Песни.net");
    assert.equal(calls[0].signal.aborted, true);
    t.mock.timers.tick(4500);
    assert.equal(calls.length, 2);
});

test("an exact synchronized recording wins over a quick plain result unless the deadline expires", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const late of [false, true]) {
        let respond, plain = 0, settled = false;
        const lookup = createLyricsLookup(async url => {
            const { hostname, pathname } = new URL(url);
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
    assert.equal(calls[1], "https://www.pesni.net/text/armich/smes");
    assert.equal(calls.length, 2);
    const wallpaper = normalizeUpdate({ ...song, id: "song", lyrics: result });
    assert.equal(wallpaper.lyricsProvider, result.provider);
    assert.equal(wallpaper.estimated, true);
    assert.equal(wallpaper.untimed, true);
    assert.deepEqual(wallpaper.lines, result.lines.map(({ text }) => ({ text })));
    for (const pos of [20, 120, 6]) assert.equal(lyricIndex(wallpaper.lines, pos), -1);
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
        assert.deepEqual(hosts, ["lrclib.net", "www.pesni.net", "www.pesni.net", "lyricsnet.ru", "api.lyrics.ovh"]);
    }
});

test("secondary service provides explicitly estimated timing, unavailable and instrumental results stay empty", async () => {
    const lookup = createLyricsLookup(async url => {
        if (String(url).startsWith("https://lrclib.net/")) throw new Error("offline");
        if (["www.pesni.net", "lyricsnet.ru"].includes(new URL(url).hostname)) return new Response(null, { status: 404 });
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
    const lines = [{ text: "A", fromSec: 0 }];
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
    const response = { provider: "LRCLIB", estimated: false, lines: [{ text: "A", fromSec: 4 }, { text: "B", fromSec: 20 }] };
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
    assert.deepEqual(client.at(-1), ["2", response]);
    const delivered = wallpapers.at(-1);
    assert.deepEqual(delivered.lines, response.lines);
    assert.equal(delivered.lyricsProvider, "LRCLIB");
    for (const [position, index] of [[35, 1], [1, -1], [6, 0]]) {
        root.sonataState.position = position;
        t.mock.timers.tick(250);
        assert.equal(lyricIndex(delivered.lines, wallpapers.at(-1).position, 100), index);
    }
    root.fullscreenPlayer = { syncLyrics: { isResolved: true, currentTrackId: "2", lines: [{ text: "Native", fromSec: 0 }] } };
    t.mock.timers.tick(250);
    assert.equal(wallpapers.at(-1).lines[0].text, "Native");
    assert.equal(client.at(-1)[1], null);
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
    assert.deepEqual(client.at(-1), ["3", response]);
    assert.equal(wallpapers.length, count);
    change({ wallpaper: false, externalLyrics: false });
    assert.equal(client.at(-1)[1], null);
});
