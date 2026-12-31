"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { playerSelector } = require("../../js/sites/yandex/player-dom.js");
const { observeTaskbar } = require("../mod/taskbar-player.js");

test("taskbar ignores playlist recycling but follows the live player and its replacement", async t => {
    const { window } = new JSDOM("<main></main><footer></footer>");
    const { document } = window;
    const oldObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = window.MutationObserver;
    t.after(() => {
        window.close();
        if (oldObserver) globalThis.MutationObserver = oldObserver;
        else delete globalThis.MutationObserver;
    });

    const playlist = document.querySelector("main");
    const host = document.querySelector("footer");
    host.innerHTML = '<section class="VibePlayerBar_root__fixture"><button data-test-id="PLAY_BUTTON"></button></section>';
    let scans = 0;
    const query = document.querySelectorAll.bind(document);
    document.querySelectorAll = selector => {
        if (selector === playerSelector) scans++;
        return query(selector);
    };
    const states = [];
    observeTaskbar({ sendTaskbar: state => states.push(state), onTaskbarCommand() {} }, document);
    assert.equal(scans, 1);
    assert.equal(states.at(-1).playing, false);

    for (let i = 0; i < 40; i++) {
        playlist.innerHTML = '<div data-index="' + i + '"><article class="CommonTrack_root__fixture">' +
            '<button data-test-id="PLAY_BUTTON"></button></article></div>';
        playlist.querySelector("button").disabled = true;
        await Promise.resolve();
    }
    assert.equal(scans, 1);
    assert.equal(states.length, 1);

    host.querySelector("button").dataset.testId = "PAUSE_BUTTON";
    await Promise.resolve();
    assert.equal(states.at(-1).playing, true);
    host.querySelector("section").insertAdjacentHTML("beforeend", '<button data-test-id="NEXT_TRACK_BUTTON"></button>');
    await Promise.resolve();
    assert.equal(states.at(-1).next, true);
    host.querySelector("button:last-child").disabled = true;
    await Promise.resolve();
    assert.equal(states.at(-1).next, false);

    host.replaceChildren();
    await Promise.resolve();
    assert.equal(states.at(-1), null);
    host.innerHTML = '<div><section aria-label="Плеер"><button data-test-id="PLAY_BUTTON"></button></section></div>';
    await Promise.resolve();
    assert.equal(states.at(-1).playing, false);
    assert.equal(states.length, 6);
});
