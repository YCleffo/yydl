"use strict";

const os = require("node:os");
const https = require("node:https");
const { Readable } = require("node:stream");

// This transport is private to the catalog lookup. It accepts no page URLs,
// audio requests, cookies, authentication headers or redirect destinations.
const catalogs = new Set(["lrclib.net", "mysongs.pro", "www.pesni.net", "lyricsnet.ru", "txtsong.ru",
    "www.lyricsify.com", "www.perevod-pesen.ru", "genius.com", "itunes.apple.com",
    "www.shazam.com", "api.lyrics.ovh"]);

function validRoute(value) {
    return typeof value === "string" && /^(?:|http|socks5|interface:[^\x00-\x1f\x7f]{1,120})$/.test(value);
}

function interfaceAddress(items) {
    return items?.find(item => item.family === "IPv4" && !item.internal &&
        !item.address.startsWith("169.254."))?.address;
}

function localInterfaces(adapters = os.networkInterfaces()) {
    return Object.keys(adapters).filter(name => validRoute("interface:" + name) &&
        !/vpn|vethernet|vmware|virtualbox|loopback|^tun\d/i.test(name) && interfaceAddress(adapters[name]));
}

function boundFetch(url, options, localAddress) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers: options.headers, signal: options.signal, family: 4,
            agent: false, localAddress }, res => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
                res.destroy();
                return resolve({ ok: false, status: res.statusCode });
            }
            resolve({ ok: true, body: Readable.toWeb(res) });
        });
        req.on("error", reject);
    });
}

function createLyricsRoute(session, { lyricsRoute: route, lyricsProxyPort: port },
    { interfaces = os.networkInterfaces, connect = boundFetch } = {}) {
    if (!route || !validRoute(route)) return null;
    const adapter = route.startsWith("interface:") ? route.slice(10) : "";
    if (!adapter && (!Number.isInteger(port) || port < 1 || port > 65535)) return null;
    let prepared;
    return async (target, { signal, headers }) => {
        signal.throwIfAborted();
        const url = new URL(target);
        if (url.protocol !== "https:" || url.port || url.username || url.password || !catalogs.has(url.hostname))
            throw Error("Unsupported lyrics host");
        const options = { signal, credentials: "omit", redirect: "error", cache: "no-store",
            headers: { Accept: headers.Accept, "User-Agent": headers["User-Agent"] } };
        if (headers["Accept-Language"]) options.headers["Accept-Language"] = headers["Accept-Language"];
        if (adapter) {
            // Re-resolve the selected address after DHCP renewals. Never
            // silently pick another adapter if this one was disconnected.
            const adapters = interfaces();
            if (!localInterfaces(adapters).includes(adapter)) throw Error("Interface unavailable");
            return connect(url, options, interfaceAddress(adapters[adapter]));
        }
        if (!prepared) {
            const isolated = session.fromPartition("appya-lyrics-" + route + "-" + port, { cache: false });
            prepared = isolated.setProxy({ mode: "fixed_servers", proxyRules: route + "://127.0.0.1:" + port })
                .then(() => isolated).catch(error => { prepared = null; throw error; });
        }
        const client = await prepared;
        signal.throwIfAborted();
        return client.fetch(url.href, options);
    };
}

const denied = /(?:sorry, your request has been denied|<title[^>]*>\s*(?:access denied|just a moment\.{0,3}|доступ (?:ограничен|запрещ[её]н)|403 forbidden)\s*<\/title>)/i;
async function readCatalog(response) {
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        const status = [401, 403, 451].includes(response.status) ? "Доступ запрещён" :
            response.status === 404 ? "Нет совпадений" : response.status === 429 ? "Ограничение запросов" :
            response.status === 408 ? "Истекло время" : "Ошибка HTTP " + (response.status || "");
        return { status, retry: [403, 408, 500, 502, 503, 504].includes(response.status) };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > 512 * 1024) return { status: "Слишком большой ответ" };
            chunks.push(value);
        }
        const text = Buffer.concat(chunks).toString("utf8");
        return denied.test(text.slice(0, 16384)) ? { retry: true, status: "Доступ запрещён" } : { text };
    } finally {
        await reader.cancel().catch(() => {});
    }
}

// Both attempts share the existing search deadline. A 404, quota response,
// normal empty result or cancellation never causes a second request.
async function loadCatalogPage(primary, fallback, url, options, report = () => {}) {
    const { signal } = options;
    const first = fallback ? { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(1400)]) } : options;
    try {
        const result = await readCatalog(await primary(url, first));
        report(result.status, false);
        if (!result.retry || !fallback) return result.text ?? null;
    } catch (error) {
        report(first.signal.reason?.name === "TimeoutError" ? "Истекло время" : "Ошибка сети", false);
        if (!fallback || signal.aborted) throw error;
    }
    signal.throwIfAborted();
    try {
        const result = await readCatalog(await fallback(url, options));
        report(result.status, true);
        return result.text ?? null;
    } catch (error) {
        report(signal.reason?.name === "TimeoutError" ? "Истекло время" : "Ошибка сети", true);
        throw error;
    }
}

module.exports = { createLyricsRoute, localInterfaces, validRoute, loadCatalogPage };
