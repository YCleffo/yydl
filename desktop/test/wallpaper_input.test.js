"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { bindLyricInput } = require("../mod/wallpaper-input");

test("only a visible player's lyric rectangle accepts gestures on its own monitor and current layout", () => {
    const webContents = new EventEmitter();
    const messages = [], jumps = [], processes = [];
    webContents.send = (key, data) => messages.push([key, data]);
    const view = {
        win: { webContents }, display: { scaleFactor: 1.5, bounds: { width: 1280, height: 720 } },
        options: { lyrics: true }, presented: false,
    };
    const track = { id: "71", lines: [{}, {}, {}] };
    const input = bindLyricInput({
        exe: "AppYa.exe", view, getTrack: () => track, origin: { x: -1920, y: -20 },
        spawn(exe, [arg], options) {
            assert.equal(exe, "AppYa.exe");
            assert.equal(arg, "/wallpaper-lyrics");
            assert.equal(options.windowsHide, true);
            const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
            processes.push(child);
            return child;
        },
        handle: () => Buffer.alloc(12),
        seek: (id, index) => jumps.push([id, index]),
    });
    const emit = (type, data) => webContents.emit("ipc-message", {}, "appya:wallpaper:" + type, data);
    const box = { x: 900, y: 500, width: 800, height: 250, id: track.id };
    emit("bounds", box);
    assert.equal(processes.length, 0);
    view.presented = true;
    input.refresh();
    const [first] = processes;
    first.stdin.read(12);
    const layout = first.stdin.read(20);
    assert.deepEqual([0,4,8,12,16].map(i => layout.readInt32LE(i)), [-1020,480,-220,730,1]);
    const event = Buffer.alloc(12);
    event.writeInt32LE(1);
    event.writeInt32LE(-120, 4);
    event.writeInt32LE(50, 8);
    first.stdout.write(event.subarray(0, 6));
    assert.equal(messages.length, 0);
    first.stdout.write(event.subarray(6));
    assert.deepEqual(messages, [["appya:wallpaper:gesture", { id: track.id, delta: -120, ratio: .202 }]]);
    emit("bounds", { ...box, height: 200 });
    first.stdout.write(event);
    assert.equal(messages.length, 1, "a late pointer event belongs to the old layout");
    event.writeInt32LE(2);
    first.stdout.write(Buffer.concat([event, event]));
    assert.equal(messages.length, 3);
    for (const index of [-1, 0.5, 3, "1", null, 2]) emit("seek", { id: track.id, index });
    track.id = "72";
    emit("seek", { id: "71", index: 0 });
    input.refresh();
    assert.equal(first.stdin.writableEnded, true);
    for (const bad of [null, { ...box, id: track.id, x: -1 }, { ...box, id: track.id, height: 550 },
        { ...box, id: track.id, x: 1130 }, { ...box, id: track.id, y: 990 }]) emit("bounds", bad);
    assert.equal(processes.length, 1);
    emit("bounds", { ...box, id: track.id });
    assert.equal(processes.length, 2);
    view.paused = true;
    input.refresh();
    assert.equal(processes[1].stdin.writableEnded, true);
    emit("seek", { id: track.id, index: 1 });
    view.paused = false;
    view.options.interactiveLyrics = false;
    input.refresh();
    assert.equal(processes.length, 2);
    assert.deepEqual(jumps, [["71", 2]]);
    input.close();
    assert.equal(webContents.listenerCount("ipc-message"), 0);
});
