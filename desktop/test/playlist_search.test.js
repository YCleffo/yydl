"use strict";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { compileEmbedded } = require("../../test/helpers/embedded");
const reading = require("../mod/lyrics-reading");

let embedded, createIndex, language, query;
before(async () => {
    embedded = await compileEmbedded("desktop");
    ({ createIndex } = await import("../../ui/desktop/playlist/catalog.mjs"));
    language = await import("../../ui/desktop/playlist/language.mjs");
    query = await import("../../ui/desktop/playlist/query.mjs");
});

async function until(check) {
    for (let i = 0; i < 150; i++) {
        if (check()) return;
        await sleep(10);
    }
    assert.fail("Expected playlist state was never reached: " + check);
}

function track(id, title, extra = {}) {
    return { id: String(id), title, artists: [{ name: "Demo" }], albums: [{ title: "Été" }], durationMs: 123000, ...extra };
}

test("search ranks exact titles and handles layout, punctuation, transliteration, versions, word order and a single typo", () => {
    const { makeRecord, compileQuery, score } = query;
    const row = makeRecord(track(1, "Тайнами", { artists: [{ name: "The Adresov" }], version: "2019 Version" }));
    const match = text => score(row, compileQuery(text));
    for (const term of ["ТАЙНаМи", "Nfqyfvb", "tainami", "taynaMI", "Adresov, Тайнами",
        "тайнами the", "2019 Тайнами", "été", "ete", "та йна", "Тайнмаи", "Адресов", "тайнаами"]) {
        assert.ok(match(term) > 0, term);
    }
    for (const term of ["тайнами nonexistent", "demo", "2024", "рю"]) assert.equal(match(term), -1, term);
    assert.ok(match("Тайнами") > match("тайн"));
    assert.ok(match("Тайнами") > score(makeRecord(track(2, "Тайнами remix")), compileQuery("Тайнами")));
    assert.ok(score(makeRecord(track(3, "Полёт — Café")), compileQuery("полет cafe")) > 0);
    assert.equal(compileQuery(" ...  "), null);
});

test("language tags are deduplicated, explicit metadata beats title guesses, unknowns remain selectable", () => {
    assert.deepEqual(language.trackLanguages({ languages: ["ru-RU", "ukr", "rus", "zzz", "unknown", null] }), ["ru", "uk"]);
    assert.deepEqual(language.trackLanguages({ lyricsInfo: { language: "hye" } }), ["hy"]);
    assert.deepEqual(language.trackLanguages({ instrumental: true, language: "de" }), ["zxx"]);
    for (const [name, expected] of [["Բարեւ", "hy"], ["日本語の歌", "ja"], ["你好", "zh"], ["Київ", "uk"],
        ["Название", "ru"], ["2020", "und"], ["Song (Instrumental)", "zxx"]]) {
        assert.equal(language.titleLanguage({ title: name }), expected);
    }
    const rows = [track(10, "Раз", { language: "en" }), track(11, "Два"), track(12, "123"),
        track(13, "Три", { languages: ["en", "ru"] })].map(data => ({ id: data.id, data }));
    const index = createIndex({ alive: () => true, rows: () => rows, clear() {} }, () => {});
    index.sync();
    assert.equal(index.search("", ["en", "ru"]).count, 3);
    assert.equal(index.search("", ["ru"]).count, 2);
    assert.equal(index.search("", ["ru"], false).count, 1);
    assert.equal(index.search("", ["und"], false).count, 2);
    assert.equal(index.search("Раз", ["ru"]).count, 0);
    assert.equal(index.search("два").counts.get("ru"), 1);
    index.dispose();
});

test("catalog lazily pages a large playlist, keeps loaded items on error and retries only missing metadata", async t => {
    const rows = Array.from({ length: 3523 }, (_, i) => ({ id: String(i + 1), albumId: 77 }));
    rows[0].data = track(1, "First");
    const calls = [];
    const index = createIndex({
        alive: () => true, rows: () => rows, clear() {},
        async fetch(keys) {
            calls.push(keys);
            if (calls.length === 2) throw Error("temporary outage");
            return keys.map(key => ({ track: track(key.split(":")[0], key === "3523:77" ? "Finale" : "First") }));
        },
    }, () => {});
    t.after(() => index.dispose());
    assert.equal(calls.length, 0);
    index.setActive(true);
    assert.equal(index.search().count, 1);
    await until(() => index.search().incomplete);
    assert.equal(index.search().loaded, 151);
    assert.equal(calls[0][0], "2:77");
    index.retry();
    await until(() => calls.length === 25 && !index.search().busy);
    assert.deepEqual(calls[2], calls[1]);
    assert.equal(index.search("finale").tracks[0].id, "3523");
    const second = index.search("", [], true, 60);
    assert.equal(second.count, 3523);
    assert.equal(second.tracks.length, 60);
    assert.equal(second.tracks[0].id, "61");
    assert.ok(calls.every(batch => batch.length <= 150));
});

test("late metadata cannot leak into another genre or a detached view", async () => {
    let rows = [{ id: 1 }], resolve, update, calls = 0;
    const index = createIndex({
        alive: () => true, rows: () => rows, clear() {},
        watch(listener) { update = listener; return () => { update = null; }; },
        fetch: () => new Promise(done => { resolve = done; }),
    }, () => calls++);
    index.setActive(true);
    await until(() => resolve);
    rows = [{ id: 2, data: track(2, "Second") }];
    update();
    resolve([{ track: track(1, "First") }]);
    await until(() => !index.search().busy);
    assert.deepEqual(index.search().tracks.map(x => x.id), ["2"]);
    resolve = null;
    rows = [{ id: 3 }];
    update();
    await until(() => resolve);
    index.dispose();
    const count = calls;
    assert.equal(update, null);
    resolve([{ track: track(3, "Third") }]);
    await sleep(35);
    assert.equal(count, calls);
});

test("desktop dropdown combines languages, saved lyrics and a query, then restores the native search and playlist", async t => {
    const fs = require("node:fs"), path = require("node:path");
    const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "appya-playlist-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const library = require("../mod/lyrics-library").createLyricsLibrary(dir);
    const recording = { id: "102", title: "123", artist: "Demo", duration: 123 };
    const lines = [{ fromSec: 1, text: "Проверяем локальное определение языка по уже сохранённому тексту" }];
    assert.ok(library.save(recording, { lines }));
    assert.deepEqual(await library.existing(["101", "../102", "102", {}, 102]), ["102"]);
    const read = [], requests = [];
    const bridge = {
        savedLyricsIds: library.existing,
        savedLyrics(meta) { read.push(meta.id); return library.read(meta); },
    };
    const { ui, one, context, document } = embedded.mount({ appYaDesktop: bridge, appYaReading: reading },
        '<div id="native"><input type="search"></div>');
    const songs = [track(101, "Тайнами", { language: "en" }), track(102, "123"),
        track(103, "Солнце"), track(104, "Hello World"), track(105, "Բարեւ")];
    const items = songs.map(song => ({ id: song.id }));
    items[0].data = track(101, "Тайнами");
    const initial = { text: "", tracks: null, playlistTrackIds: null, loadingState: "IDLE" };
    const page = { meta: { uid: 1 }, items, $treenode: { snapshot: { items } }, loadingState: "RESOLVE" };
    const node = {
        snapshot: initial,
        root: { environment: { tracksResource: {
            async getTracksMeta({ trackIds }) {
                requests.push(trackIds);
                return [null, ...songs.filter(song => trackIds.includes(song.id))];
            },
        } } },
        type: {
            create({ playlistTrackIds }, env) {
                return { $treenode: { snapshot: {} }, async getTracksMeta() {
                    const data = await env.tracksResource.getTracksMeta({ trackIds: playlistTrackIds });
                    this.$treenode.snapshot.tracks = data.map(song => ({ ...song, language: undefined }));
                } };
            },
        },
        applySnapshot(state) { this.snapshot = state; page.search.text = state.text; },
    };
    page.search = { $treenode: node, text: "", getTracksMeta() {} };
    const native = one("#native");
    assert.equal(ui.mountPlaylistSearch(native), undefined);
    one("#native input").__reactFiber$test = { return: { dependencies: { firstContext: {
        memoizedValue: { playlist: page },
    } } } };
    const view = ui.mountPlaylistSearch(native);
    assert.ok(native.hasAttribute("data-appya-search-hidden"));
    assert.equal(requests.length, 0);
    one(".pl-pick").click();
    const option = name => [...document.querySelectorAll(".pl-options button")].find(b => b.textContent.includes(name));
    await until(() => option("Английский") && !one(".pl-info") && read.length);
    assert.deepEqual(read, ["102"]);
    assert.equal(requests.length, 1);
    assert.equal(node.snapshot, initial);
    option("Русский").click();
    option("Армянский").click();
    const ids = () => Array.from(node.snapshot.playlistTrackIds || []);
    await until(() => ids().length === 3);
    assert.deepEqual(ids(), ["102", "103", "105"]);
    one(".pl-guess input").click();
    await until(() => ids().length === 1);
    assert.deepEqual(ids(), ["102"]);
    one(".pl-done").click();
    await until(() => !one(".pl-popup"));
    one(".pl-summary .pl-link").click();
    await until(() => node.snapshot === initial);
    const field = one(".pl-field input");
    field.value = "nfqyfvb";
    field.dispatchEvent(new context.Event("input", { bubbles: true }));
    await until(() => ids()[0] === "101");
    assert.equal(requests.length, 1);
    view.remove();
    assert.equal(one(".appya-pl-host"), null);
    assert.equal(native.hasAttribute("data-appya-search-hidden"), false);
    assert.equal(node.snapshot, initial);
    assert.equal(page.items, items);
    assert.equal(page.items.length, 5);
});
