"use strict";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { compilePage, change, flush } = require("./helpers/ui.js");

let mount;
before(async () => { mount = await compilePage("options"); });

async function setup(stored = {}, fail = {}) {
    const writes = [], listeners = new Set();
    function publish(changes, area = "local") {
        if (area === "local") Object.assign(stored, changes);
        for (const listener of listeners) listener(Object.fromEntries(
            Object.entries(changes).map(([key, newValue]) => [key, { newValue }]),
        ), area);
    }
    const storage = {
        local: {
            async get() {
                if (fail.read) throw Error("Read failed");
                return structuredClone(stored);
            },
            async set(patch) {
                if (fail.write) throw Error("Write failed");
                if (fail.wait) await fail.wait;
                writes.push(structuredClone(patch));
                publish(patch);
            },
        },
        onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) },
    };
    const { document, context } = mount({ chrome: { storage, runtime: { getManifest: () => ({ version: "4" }) } } });
    await flush();
    const one = selector => document.querySelector(selector);
    const input = (selector, value) => {
        const node = one(selector);
        node.value = value;
        node.dispatchEvent(new context.Event("input", { bubbles: true }));
        return flush();
    };
    const click = selector => { one(selector).click(); return flush(); };
    return { one, input, click, submit: () => click("[type=submit]"), publish, writes, listeners, context };
}

test("Vue options migrate aliases once, preserve unknown keys and preview the real filename", async () => {
    const { one, writes, click, submit, listeners, context } = await setup({
        app_setting: { unknown: 91, audioQuality: "high", downlodadCount: "6", coverQuality: "800" },
        appya_youtube_quality: "invalid",
    });
    assert.equal(one("#downloadCount").value, "6");
    assert.equal(one("#coverResolution").value, "800");
    assert.equal(one("#audioQuality").value, "nq");
    assert.equal(one("#appya_youtube_quality").value, "best");
    assert.equal(one("[type=submit]").disabled, true);
    assert.match(one("#trackExample").textContent, /\.mp3$/);
    await click("#numberingTracks");
    await change(one("#audioQuality"), "lossless");
    await change(one("#appya_instagram_quality"), "540");
    await change(one("#appya_youtube_quality"), "2160");
    assert.match(one("#trackExample").textContent, /^01\. .+\.flac$/);
    await submit();
    assert.equal(writes.length, 1);
    const [saved] = writes;
    assert.equal(saved.app_setting.downloadCount, 6);
    assert.equal(saved.app_setting.unknown, 91);
    assert.equal(saved.app_setting.coverQuality, 800);
    assert.equal(saved.app_setting.numberingTracks, true);
    assert.equal(saved.appya_instagram_quality, "540");
    assert.equal(saved.appya_youtube_quality, "2160");
    assert.ok(one(".saved-state"));
    assert.equal(one("[type=submit]").disabled, true);
    context.dispatchEvent(new context.Event("pagehide"));
    assert.equal(listeners.size, 0);
});

test("folder variables are reversible and save the same path as the preview", async () => {
    const { one, click, input, submit, writes } = await setup();
    const tokens = ["artist", "first_artist", "album", "year", "genre", "dir"];
    for (const token of tokens) await click('[data-var="%' + token + '%"]');
    assert.equal(one(".example-path p").textContent, "music/Север, Линия/Север/Горизонт/2026/Indie/album/Горизонт/");
    for (const token of tokens) await click('[data-var="%' + token + '%"]');
    assert.equal(one("#downloadFolder").value, "music/");
    for (const invalid of ["../out", "/absolute", "C:\\music", "x\\..\\y", "media/%missing%/", "   "]) {
        await input("#downloadFolder", invalid);
        assert.equal(one("#downloadFolder").getAttribute("aria-invalid"), "true", invalid);
        assert.equal(one("[type=submit]").disabled, true);
    }
    await input("#downloadFolder", "My\\%ARTIST%\\");
    assert.equal(one('[data-var="%artist%"]').getAttribute("aria-pressed"), "true");
    await submit();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].app_setting.downloadFolder, "My/%ARTIST%/");
});

test("stepper clamps input and cancel restores all normalized values", async () => {
    const { one, input, click, writes } = await setup({ app_setting: { audioQuality: "standard" } });
    assert.equal(one("#audioQuality").value, "lq");
    for (const [value, expected] of [["9", "8"], ["-1", "1"], ["2.7", "1"], ["", "1"]]) {
        await input("#downloadCount", value);
        await change(one("#downloadCount"), value);
        assert.equal(one("#downloadCount").value, expected);
    }
    assert.equal(one(".au-stepper button:first-child").disabled, true);
    await click(".au-stepper button:last-child");
    assert.equal(one("#downloadCount").value, "2");
    await click(".save-group .au-btn--plain");
    assert.equal(one("#downloadCount").value, "4");
    assert.equal(writes.length, 0);
});

test("another options page updates untouched fields and unknown settings without losing unsaved edits", async () => {
    const { one, publish, click, writes, submit } = await setup();
    await click("#aiSuspicion");
    publish({ app_setting: { downloadCount: 6, extra: "kept" }, appya_instagram_quality: "360" });
    publish({ app_setting: { aiSuspicion: false, downloadCount: 7 } }, "session");
    await flush();
    assert.equal(one("#aiSuspicion").checked, true);
    assert.equal(one("#downloadCount").value, "6");
    assert.equal(one("#appya_instagram_quality").value, "360");
    await submit();
    assert.equal(writes[0].app_setting.extra, "kept");
    assert.equal(writes[0].app_setting.downloadCount, 6);
    assert.equal(writes[0].app_setting.aiSuspicion, true);
    assert.equal(Object.keys(writes[0]).length, 1);
});

test("read and write failures can be retried, with no duplicate save while storage is busy", async () => {
    const fail = { read: true };
    const { one, click, submit, writes } = await setup({}, fail);
    assert.ok(one(".save-error"));
    fail.read = false;
    await click(".save-error button");
    await click("#numberingTracks");
    fail.write = true;
    await submit();
    assert.ok(one(".save-error"));
    assert.equal(one("#numberingTracks").checked, true);
    assert.equal(one("[type=submit]").disabled, false);
    fail.write = false;
    const { promise, resolve } = Promise.withResolvers();
    fail.wait = promise;
    await submit();
    assert.equal(one("fieldset").disabled, true);
    await submit();
    resolve();
    await flush();
    assert.equal(writes.length, 1);
    assert.equal(one(".save-error"), null);
});
