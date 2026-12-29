"use strict";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { compileEmbedded } = require("../../test/helpers/embedded");
const { DEFAULT_SETTINGS, screenOptions } = require("../mod/storage");

let embedded;
before(async () => { embedded = await compileEmbedded("desktop"); });

function open(overrides = {}) {
    const listeners = new Map(), changes = [], messages = [];
    const subscribe = key => fn => {
        listeners.set(key, fn);
        return () => listeners.delete(key);
    };
    const screen = { ...screenOptions({ id: 1, view: "clock", time: true, seconds: false, queue: true }),
        width: 1920, height: 1080, number: 1 };
    const settings = { ...DEFAULT_SETTINGS, wallpaperScreens: [screen] };
    const bridge = {
        getSettings: async () => settings,
        getAuthStatus: async () => ({ source: "session", authorized: true }),
        getWallpaperScreens: async () => [screen],
        onSettingsChanged: subscribe("settings"),
        onAuthChanged: subscribe("auth"),
        onWallpaperScreensChanged: subscribe("screens"),
        onSettingsNavigation: subscribe("step"),
        updateSettings: async patch => ({ ...settings, ...patch }),
        ...overrides,
    };
    const { document, one, ui, context } = embedded.mount({}, '<button id="origin">Open</button>');
    const origin = one("#origin");
    origin.focus();
    const close = ui.openSettings({
        bridge, jobs: new Map(), observeJobs: subscribe("jobs"), restoreDownloads() {},
        notify: (...args) => messages.push(args), sync: visible => changes.push(visible),
        equalizer: () => () => changes.push("equalizer"),
    });
    function edit(selector, value) {
        const node = one(selector);
        if (typeof value === "boolean") node.checked = value;
        else node.value = value;
        node.dispatchEvent(new context.Event("change", { bubbles: true }));
    }
    return { document, one, listeners, changes, messages, settings, screen, close, edit, origin, context };
}

test("slow reads never overwrite an incoming IPC snapshot and Escape removes subscriptions and restores focus", async () => {
    const initial = Promise.withResolvers();
    const { one, document, listeners, settings, changes, origin, context, close } = open({ getSettings: () => initial.promise });
    assert.equal(document.activeElement, one('[role="dialog"]'));
    assert.equal(listeners.size, 5);
    listeners.get("settings")({ ...settings, coverQuality: "1000", externalLyrics: false });
    listeners.get("auth")({ authorized: false });
    initial.resolve(settings);
    await flush();
    assert.equal(one("#appya-cover-select").value, "1000");
    assert.equal(one("#appya-lyrics-check").checked, false);
    assert.equal(one("#appya-asr-model").disabled, true);
    assert.ok(one("#appya-login-btn"));
    document.activeElement.dispatchEvent(new context.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    close();
    assert.equal(listeners.size, 0);
    assert.equal(one('[role="dialog"]'), null);
    assert.equal(document.activeElement, origin);
    assert.deepEqual(changes, [true, false]);
});

test("screen edits rebase after an earlier IPC write fails without persisting the failed value", async () => {
    const writes = [];
    const { one, edit, settings, messages, close } = open({
        updateSettings(patch) {
            const task = Promise.withResolvers();
            writes.push({ patch, ...task });
            return task.promise;
        },
    });
    await flush();
    one("#appya-wallpaper-options").click();
    await flush();
    edit('[name="seconds"]', true);
    edit('[name="queue"]', false);
    await flush();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].patch.wallpaperScreens[0].seconds, true);
    assert.equal(one('[name="seconds"]').checked, true);
    assert.equal(one('[name="queue"]').checked, false);
    assert.equal(one('[name="likes"]').disabled, true);
    writes[0].reject(Error("disk full"));
    await flush();
    assert.equal(writes.length, 2);
    assert.equal(writes[1].patch.wallpaperScreens[0].seconds, false);
    assert.equal(writes[1].patch.wallpaperScreens[0].queue, false);
    assert.equal(one('[name="seconds"]').checked, false);
    writes[1].resolve({ ...settings, ...writes[1].patch });
    await flush();
    assert.equal(one('[name="queue"]').checked, false);
    assert.equal(one(".appYa-modal-header [role=status]"), null);
    assert.deepEqual(messages, [["Не удалось сохранить настройку", true]]);
    close();
});

test("retry recovers the settings page, folder selection is single-flight, and the equalizer replaces the dialog", async () => {
    let reads = 0, calls = 0;
    const pending = Promise.withResolvers();
    const { one, changes, listeners } = open({
        async getSettings() {
            if (++reads === 1) throw Error("offline");
            return DEFAULT_SETTINGS;
        },
        chooseDownloadFolder() { calls++; return pending.promise; },
    });
    await flush();
    assert.match(one(".appYa-settings-content > .appYa-empty").textContent, /Не удалось/);
    one(".appYa-settings-content > .appYa-empty button").click();
    await flush();
    one("#appya-choose-folder-btn").click();
    one("#appya-choose-folder-btn").click();
    assert.equal(calls, 1);
    pending.resolve({ success: true, folder: "C:\\Аудио" });
    await flush();
    assert.equal(one("#appya-folder-display").textContent, "C:\\Аудио");
    one("#appya-equalizer-btn").click();
    assert.deepEqual(changes, [true, false, "equalizer"]);
    assert.equal(listeners.size, 0);
    assert.equal(one(".appYa-modal-overlay"), null);
});
