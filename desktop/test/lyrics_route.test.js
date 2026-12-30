"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { StorageManager } = require("../mod/storage");
const { createLyricsLookup } = require("../mod/lyrics");
const { createLyricsRoute, loadCatalogPage, localInterfaces } = require("../mod/lyrics-route");

const track = { title: "Тест", artist: "Пример", duration: 130 };
const url = "https://txtsong.ru/test";
const options = () => ({ signal: new AbortController().signal,
    headers: { Accept: "text/html", "User-Agent": "AppYa", Cookie: "sample", Authorization: "sample" } });
const adapters = { Ethernet: [{ family: "IPv4", address: "192.0.2.1" }],
    vpn: [{ family: "IPv4", address: "192.0.2.2" }], local: [{ family: "IPv4", internal: true }] };

test("local retry is opt-in, persists only a route name or loopback port, and rejects invalid settings", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyrics-route-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const storage = new StorageManager(dir);
    assert.equal(storage.getSettings().lyricsRoute, "");
    assert.equal(createLyricsRoute(null, storage.getSettings()), null);
    storage.updateSettings({ lyricsRoute: "interface:Ethernet", lyricsProxyPort: 3041 });
    assert.equal(new StorageManager(dir).getSettings().lyricsRoute, "interface:Ethernet");
    assert.equal(storage.updateSettings({ lyricsRoute: "http://example.com" }).lyricsRoute, "interface:Ethernet");
    assert.equal(storage.updateSettings({ lyricsProxyPort: 65536 }).lyricsProxyPort, 3041);
    assert.equal(storage.updateSettings({ lyricsRoute: "" }).lyricsRoute, "");
});

test("an adapter retry reads the current IPv4, strips credentials and never selects another route", async () => {
    assert.deepEqual(localInterfaces(adapters), ["Ethernet"]);
    let interfaces = adapters;
    const attempts = [];
    const fallback = createLyricsRoute(null, { lyricsRoute: "interface:Ethernet" }, {
        interfaces: () => interfaces,
        connect: async (target, request, address) => {
            attempts.push({ target, request, address });
            return new Response("success");
        },
    });
    const read = primary => loadCatalogPage(primary, fallback, url, options());
    assert.equal(await read(async () => new Response("Sorry, your request has been denied.")), "success");
    assert.equal(attempts[0].address, "192.0.2.1");
    assert.deepEqual(attempts[0].request.headers, { Accept: "text/html", "User-Agent": "AppYa" });
    assert.equal(attempts[0].request.redirect, "error");
    interfaces = { Ethernet: [{ family: "IPv4", address: "192.0.2.5" }] };
    assert.equal(await read(async () => { throw Error("offline"); }), "success");
    assert.equal(attempts[1].address, "192.0.2.5");
    for (const target of ["http://txtsong.ru", "https://txtsong.ru:2222", "https://txtsong.ru.example",
        "https://music.yandex.ru", "https://github.com", "https://user@txtsong.ru"])
        await assert.rejects(fallback(target, options()), /Unsupported/);
    interfaces = {};
    await assert.rejects(fallback(url, options()), /unavailable/);
    assert.equal(attempts.length, 2);
});

test("a missing song, success, rate limit, excessive body and cancelled request never go to the fallback", async () => {
    let retries = 0;
    const fallback = async () => { retries++; return new Response("other"); };
    for (const response of [new Response(""), new Response("ordinary"), new Response("x".repeat(524289)),
        ...[401, 404, 429, 451].map(status => new Response(null, { status }))])
        await loadCatalogPage(async () => response, fallback, url, options());
    const controller = new AbortController();
    await assert.rejects(loadCatalogPage(async () => { controller.abort(); throw Error("stopped"); },
        fallback, url, { ...options(), signal: controller.signal }));
    assert.equal(retries, 0);
    for (const status of [403, 502, 503]) {
        const result = await loadCatalogPage(async () => new Response(null, { status }),
            async () => { retries++; return new Response("<title>Access Denied</title>"); }, url, options());
        assert.equal(result, null);
    }
    assert.equal(retries, 3);
});

test("the fallback uses an isolated, non-persistent HTTP or SOCKS5 session on loopback", async () => {
    for (const kind of ["http", "socks5"]) {
        let preparations = 0, fetches = 0;
        const isolated = {
            async setProxy(config) {
                assert.deepEqual(config, { mode: "fixed_servers", proxyRules: kind + "://127.0.0.1:8080" });
                preparations++;
            },
            async fetch(target, request) {
                assert.equal(target, url);
                assert.equal(request.credentials, "omit");
                assert.equal(request.headers.Cookie, undefined);
                fetches++;
                return new Response("ok");
            },
        };
        const session = { fromPartition(name, config) {
            assert.ok(name && !name.startsWith("persist:"));
            assert.equal(config.cache, false);
            return isolated;
        } };
        const fallback = createLyricsRoute(session, { lyricsRoute: kind, lyricsProxyPort: 8080 });
        await Promise.all([fallback(url, options()), fallback(url, options())]);
        assert.equal(preparations, 1);
        assert.equal(fetches, 2);
    }
});

test("a retry can recover a validated TxTsong page, keeps the normal cache and clears it on route change", async () => {
    let retries = 0;
    const primary = async target => new URL(target).hostname === "txtsong.ru"
        ? new Response("<title>Access denied</title>") : new Response(null, { status: 404 });
    const lookup = createLyricsLookup(primary, { fallback: async target => {
        retries++;
        assert.equal(new URL(target).hostname, "txtsong.ru");
        return new Response('<h1>Текст песни Пример - Тест</h1><div class="entry-content"><p>Раз<br>Два</p></div>');
    } });
    assert.equal((await lookup(track))?.provider, "TxTsong.ru");
    await lookup(track);
    assert.equal(retries, 1);
    lookup.clear();
    assert.equal((await lookup(track))?.provider, "TxTsong.ru");
    assert.equal(retries, 2);
});

test("stopping a pending lookup aborts both transport attempts and cannot refill an old cache", async () => {
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    const lookup = createLyricsLookup(async () => { throw Error("offline"); }, {
        fallback: async (_target, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            ready(signal);
        }),
    });
    const pending = lookup(track);
    const signal = await started;
    lookup.clear();
    assert.ok(signal.aborted);
    assert.equal(await pending, null);
});

test("a stalled normal connection leaves time for one local retry on the same search", async () => {
    const primary = (_target, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const request = options();
    const timer = setTimeout(() => {}, 2200);
    try {
        const result = await loadCatalogPage(primary, async (target, { signal }) => {
            assert.equal(target, url);
            assert.equal(signal, request.signal);
            assert.equal(signal.aborted, false);
            return new Response("recovered");
        }, url, request);
        assert.equal(result, "recovered");
    } finally {
        clearTimeout(timer);
    }
});
