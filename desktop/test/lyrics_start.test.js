"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createStartGate } = require("../mod/lyrics-start");

function setup(t) {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1000 });
    const media = {
        currentTime: .09, currentSrc: "blob:null/recording", readyState: 4, duration: 168,
        volume: .54, muted: false, paused: false, ended: false, playbackRate: 1,
        starts: [], stops: 0,
        pause() { this.paused = true; this.stops++; },
        play() { this.paused = false; this.starts.push([this.currentTime, this.volume]); return Promise.resolve(); }
    };
    const owner = { track: { playing: true, position: .09, duration: 168 } };
    const target = { offline: { started: 1000, activity: 1000 } };
    const gate = createStartGate((candidate, player) => candidate === owner && player === media);
    const update = (enabled = true, seek = false) => gate.update(owner, media, target, enabled, seek);
    return { owner, media, target, update, gate };
}

test("decoded local audio waits in silence, then starts at zero once and fades to the original level", t => {
    const { update, media, target } = setup(t);
    update();
    update();
    assert.equal(media.stops, 1);
    assert.equal(media.paused, true);
    assert.equal(target.preparing, true);
    t.mock.timers.tick(8800);
    assert.equal(media.starts.length, 0);
    target.scanned = true;
    update();
    assert.equal(target.preparing, false);
    assert.deepEqual(media.starts, [[0, 0]]);
    t.mock.timers.tick(425);
    assert.ok(Math.abs(media.volume - .27) < .01);
    t.mock.timers.tick(425);
    assert.equal(media.volume, .54);
    assert.equal(media.playbackRate, 1);
    update();
    assert.equal(media.stops, 1);
    assert.equal(media.starts.length, 1);
});

test("no start delay for a settled stream, paused player, finished queue job or different recording", t => {
    const { update, target, media, owner } = setup(t);
    target.offline = {};
    update();
    target.offline = { started: 1000, activity: 1000 };
    for (const prop of ["scanned", "complete", "unavailable"]) {
        target[prop] = true;
        update();
        delete target[prop];
    }
    media.paused = true;
    update();
    media.paused = false;
    update(false);
    media.duration = 175;
    update();
    media.duration = 168;
    owner.track.position = 22;
    update();
    owner.track.position = 0;
    update();
    assert.equal(media.stops, 0);
    assert.equal(media.starts.length, 0);
});

test("silence covers the catalog search even without a complete recording, then playback fades in once", t => {
    const { update, media, owner, target } = setup(t);
    target.offline = null;
    target.unavailable = true;
    owner.lookup = { pending: true };
    update();
    assert.equal(media.muted, true);
    t.mock.timers.tick(1);
    assert.ok(media.paused && owner.waitingText);
    assert.equal(media.muted, false);
    owner.track.playing = false;
    update();
    assert.equal(media.starts.length, 0);
    owner.lookup = { pending: false, settled: true };
    update();
    assert.deepEqual(media.starts, [[0, 0]]);
    assert.equal(owner.waitingText, false);
    t.mock.timers.tick(850);
    assert.equal(media.volume, .54);
    owner.track.playing = true;
    update();
    assert.equal(media.stops, 1);
});

test("a failed native lookup with no draft cannot strand a stream or request a seek outside the buffer", t => {
    const { gate, media, owner } = setup(t);
    owner.track.hasLyrics = true;
    owner.requested = { deadline: 3500 };
    media.buffered = { length: 1, start: () => .04 };
    gate.update(owner, media, null, true);
    t.mock.timers.tick(2);
    assert.equal(media.paused, true);
    t.mock.timers.tick(8100);
    assert.deepEqual(media.starts, [[.09, 0]]);
    assert.equal(media.muted, false);
});

test("preparation can hand off from catalog search to a local scan without two starts", t => {
    const { gate, media, owner, target } = setup(t);
    owner.lookup = { pending: true };
    gate.update(owner, media, null, true);
    t.mock.timers.tick(5);
    owner.lookup.pending = false;
    gate.update(owner, media, target, true);
    assert.equal(target.preparing, true);
    t.mock.timers.tick(10000);
    assert.equal(media.starts.length, 0);
    target.scanned = true;
    gate.update(owner, media, target, true);
    assert.deepEqual(media.starts, [[0, 0]]);
    assert.equal(media.stops, 1);
});

test("preloaded text starts softly without pausing and respects an existing mute", t => {
    const { gate, media, owner } = setup(t);
    owner.lyrics = { lines: [] };
    gate.update(owner, media, null, true);
    assert.equal(media.stops, 0);
    assert.equal(media.volume, 0);
    t.mock.timers.tick(870);
    assert.equal(media.volume, .54);
    media.muted = true;
    owner.startHandled = false;
    gate.update(owner, media, null, true);
    assert.equal(media.muted, true);
    assert.equal(media.volume, .54);
});

for (const [name, cancel] of Object.entries({
    seek: ({ update }) => update(true, true),
    scrub: ({ media, gate }) => { media.currentTime = 11; gate.release(true); },
    replace: ({ gate, media, target }) => gate.update({}, media, target, true),
    unload: ({ gate }) => gate.release(false),
    reuse: ({ media, update }) => { media.currentSrc = "blob:null/other"; update(); },
    resume: ({ media, update }) => { media.paused = false; update(); }
})) {
    test("never resume an outdated preflight on " + name, t => {
        const state = setup(t);
        state.update();
        cancel(state);
        t.mock.timers.tick(121000);
        assert.equal(state.media.starts.length, 0);
        assert.equal(state.target.preparing, false);
        assert.equal(state.media.volume, .54);
    });
}

test("a local object is silent during decode and a bad file cannot leave the output muted", t => {
    const { owner, media, target, update } = setup(t);
    owner.blob = media.currentSrc;
    target.offline = {};
    update();
    assert.ok(media.muted);
    assert.equal(media.stops, 0);
    target.unavailable = true;
    update();
    assert.equal(media.muted, false);
    assert.equal(media.stops, 0);
});

test("a stalled analysis cannot leave the player paused or unmute the user's output", t => {
    const { update, target, media } = setup(t);
    media.muted = true;
    update();
    t.mock.timers.tick(30000);
    assert.deepEqual(media.starts, [[0, .54]]);
    assert.equal(media.muted, true);
    assert.equal(target.preparing, false);
});

test("turning off preparation and changing volume during the fade take effect immediately", t => {
    const { update, media } = setup(t);
    update();
    update(false);
    t.mock.timers.tick(125);
    media.volume = .1;
    t.mock.timers.tick(2000);
    assert.equal(media.volume, .1);
    assert.equal(media.starts.length, 1);
});

test("a manual restart fades the current recording in again from zero", t => {
    const { gate, media, owner } = setup(t);
    gate.start(owner, media);
    assert.equal(owner.startHandled, true);
    assert.equal(media.volume, 0);
    t.mock.timers.tick(850);
    assert.equal(media.volume, .54);
    gate.start({}, media);
    assert.equal(media.volume, .54);
});

test("use the equalizer output ramp without rewriting player volume", t => {
    const { update, media, target } = setup(t);
    const calls = [];
    const output = { context: { currentTime: 4, state: "running" }, gain: {
        value: .75,
        setValueAtTime: (...args) => calls.push(args),
        linearRampToValueAtTime: (...args) => calls.push(args)
    } };
    globalThis.appYaEqualizer = { getPlaybackOutput: element => element === media && output };
    t.after(() => { delete globalThis.appYaEqualizer; });
    update();
    target.complete = true;
    update();
    assert.deepEqual(calls, [[0, 4], [.75, 4.85]]);
    assert.deepEqual(media.starts, [[0, .54]]);
});
