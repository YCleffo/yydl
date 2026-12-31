"use strict";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
const { compileEmbedded } = require("../../test/helpers/embedded");
const { DEFAULT_SETTINGS, screenOptions } = require("../mod/storage");

let embedded;
before(async () => { embedded = await compileEmbedded("desktop"); });

test("settings and stations share the content slot without navigating away from the player across native remounts", async () => {
    const { context, document, one, ui } = embedded.mount({}, `
        <aside><div role="link">Коллекция</div></aside>
        <div class="CommonLayout_content__fixture"><main>Collection</main></div>
        <section class="CommonLayout_playerBar__fixture"><button>Play</button></section>`);
    const player = one("section button");
    let plays = 0;
    player.onclick = () => plays++;
    context.history.replaceState(null, "", "/collection");
    const pending = Promise.withResolvers();
    context.Element.prototype.animate = () => ({
        currentTime: 180, finished: pending.promise, reverse() {}, cancel() {},
    });
    const settings = () => ui.openSettings({
        bridge: { getSettings: async () => DEFAULT_SETTINGS, getAuthStatus: async () => ({}),
            getWallpaperScreens: async () => [] },
        jobs: new Map(), observeJobs: () => () => {}, restoreDownloads() {}, notify() {}, sync() {},
    });
    const stations = () => ui.openStations(() => ({ stations: [{ key: "one", title: "One", index: 0 }] }),
        () => {});
    const check = name => {
        assert.equal(document.querySelectorAll(".appya-page-frame").length, 1);
        assert.ok(one(".CommonLayout_content__fixture > .appya-page-frame > .appya-" + name + "-page"));
        assert.equal(one(".appya-page-head button"), null);
        assert.equal(document.documentElement.dataset.appyaPage, name);
    };
    settings();
    check("settings");
    stations();
    check("stations");
    settings();
    assert.equal(context.location.pathname, "/collection");
    const original = one(".CommonLayout_content__fixture");
    const replacement = original.cloneNode(false);
    original.replaceWith(replacement);
    ui.syncPage();
    check("settings");
    assert.equal(original.hasAttribute("data-appya-host"), false);
    player.click();
    assert.equal(plays, 1);
    const close = stations();
    close();
    settings();
    pending.resolve();
    await flush();
    check("settings");
    one("aside [role=link]").click();
    assert.equal(one(".appya-page-frame, [data-appya-host]"), null);
    assert.equal(document.documentElement.hasAttribute("data-appya-page"), false);
    assert.equal(player.isConnected, true);
});

test("AppYa routes share native history, preserve the original Wave entry and never visit Trends", async () => {
    const { context, one, ui } = embedded.mount({}, `
        <aside><a data-test-id="NAVBAR_NAVIGATION_ITEM_FOR_YOU_AND_TRENDS" href="/landing/main_nologin">Trends</a>
        <a href="/collection">Collection</a></aside>
        <div class="DefaultLayout_rootNewVibe__fixture"><div class="CommonLayout_content__fixture">
            <main><section class="VibePlayerBar_root__fixture"></section></main>
        </div></div>`);
    const { history, location } = context;
    history.replaceState({ original: true }, "", "/?from=wave");
    const calls = [];
    context.next = { router: { replace: url => calls.push(url), push: url => calls.push(url) } };
    const move = async direction => {
        const done = new Promise(resolve => context.addEventListener("popstate", resolve, { once: true }));
        history.go(direction);
        await done;
    };
    const stations = () => ui.openStations(() => ({ stations: [{ key: "one", title: "One", index: 0 }] }));
    const settings = () => ui.openSettings({
        bridge: { getSettings: async () => DEFAULT_SETTINGS, getAuthStatus: async () => ({}),
            getWallpaperScreens: async () => [] },
        jobs: new Map(), observeJobs: () => () => {}, restoreDownloads() {}, notify() {}, sync() {},
    });
    const leave = stations();
    assert.equal(location.hash, "#appya/stations");
    assert.ok(one("[data-appya-standard-player]"));
    const layout = one(".DefaultLayout_rootNewVibe__fixture");
    layout.className = "DefaultLayout_root__fixture";
    layout.innerHTML = '<div class="CommonLayout_content__fixture"><main></main></div>' +
        '<section class="CommonLayout_playerBar__fixture"><button>Play</button></section>';
    ui.syncPage();
    const play = one(".CommonLayout_playerBar__fixture button");
    settings();
    leave();
    assert.equal(location.hash, "#appya/settings");
    assert.ok(one(".appya-settings-page"));
    await move(-1);
    assert.equal(location.hash, "#appya/stations");
    assert.ok(one(".appya-stations-page"));
    assert.equal(play, one(".CommonLayout_playerBar__fixture button"));
    await move(-1);
    assert.equal(location.pathname + location.search + location.hash, "/?from=wave");
    assert.equal(history.state.original, true);
    assert.equal(one("[data-appya-host]"), null);
    await move(1);
    await move(1);
    assert.ok(one(".appya-settings-page"));
    one("aside a[href='/collection']").addEventListener("click", e => e.preventDefault());
    one("aside a[href='/collection']").click();
    assert.ok(one(".appya-settings-page"), "keep the source until the destination commits");
    history.pushState(null, "", "/collection");
    ui.syncPage();
    assert.equal(one(".appya-page-frame"), null);
    assert.deepEqual(calls, []);
});

test("only selecting a station follows the Wave link, and a delayed route can't close newer settings", async () => {
    const { context, one, ui } = embedded.mount({}, `
        <aside><a href="/">Моя волна</a></aside>
        <div class="CommonLayout_content__fixture"><main>Collection</main></div>
        <section class="CommonLayout_playerBar__fixture"><button>Play</button></section>`);
    context.history.replaceState(null, "", "/collection");
    const player = one("section button");
    const pending = Promise.withResolvers();
    let visits = 0, alive;
    one("aside a").onclick = event => { event.preventDefault(); visits++; };
    ui.openStations(() => ({ stations: [{
        key: "one", title: "One", index: 0,
        activate(active, visitWave) {
            alive = active;
            assert.equal(visitWave(one("aside a")), true);
            return pending.promise;
        },
    }] }));
    assert.equal(visits, 0);
    assert.equal(context.location.pathname, "/collection");
    assert.equal(one(".CommonLayout_playerBar__fixture button"), player);
    one(".yandex-radio-item").click();
    one(".yandex-radio-item").click();
    assert.equal(visits, 1);
    assert.equal(alive(), true);
    ui.openSettings({
        bridge: { getSettings: async () => DEFAULT_SETTINGS, getAuthStatus: async () => ({}),
            getWallpaperScreens: async () => [] },
        jobs: new Map(), observeJobs: () => () => {}, restoreDownloads() {}, notify() {}, sync() {},
    });
    assert.equal(alive(), false);
    context.history.pushState(null, "", "/");
    ui.syncPage();
    pending.resolve(false);
    await flush();
    assert.ok(one(".appya-settings-page"));
    assert.equal(one(".appya-stations-page"), null);
    assert.equal(player.isConnected, true);
});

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
    assert.equal(document.activeElement, one('.appya-settings-page'));
    assert.ok(one(".appya-page-head h1"));
    assert.equal(one(".appya-page-head button"), null);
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
    assert.equal(one('.appya-settings-page'), null);
    assert.equal(document.activeElement, origin);
    assert.deepEqual(changes, [true, false]);
});

test("the Yandex session has no status row while AppYa sign-in and sign-out stay available", async () => {
    const initial = Promise.withResolvers();
    const { one, listeners, close } = open({ getAuthStatus: () => initial.promise });
    await flush();
    assert.ok(one(".appYa-general > .appYa-section:first-child"));
    const session = { source: "session", authorized: true };
    initial.resolve(session);
    await flush();
    assert.equal(one(".appYa-account"), null);
    assert.doesNotMatch(one(".appYa-general").textContent, /Вход через Яндекс Музыку/);
    listeners.get("auth")({ authorized: false });
    await flush();
    assert.ok(one("#appya-login-btn"));
    listeners.get("auth")({ source: "oauth", authorized: true });
    await flush();
    assert.ok(one("#appya-logout-btn"));
    listeners.get("auth")(session);
    await flush();
    assert.equal(one(".appYa-account"), null);
    close();
});

test("settings history keeps keyboard navigation without header buttons", async () => {
    const { one, document, context, close } = open();
    await flush();
    one("#appya-downloads-tab").click();
    await flush();
    assert.equal(one("#appya-downloads").hidden, false);
    for (const key of ["ArrowLeft", "ArrowRight"]) {
        const event = new context.KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true });
        document.activeElement.dispatchEvent(event);
        assert.equal(event.defaultPrevented, true);
        await flush();
        assert.equal(one("#appya-downloads").hidden, key === "ArrowLeft");
    }
    close();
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
    assert.equal(one(".appya-page-head [role=status]"), null);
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
    assert.equal(one(".appya-settings-page"), null);
});
