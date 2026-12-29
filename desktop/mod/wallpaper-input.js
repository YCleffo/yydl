"use strict";

// One child of the desktop icon host, limited to the visible lyrics on this
// display. The pipe carries geometry and gestures only, never track metadata.
function bindLyricInput({ view, exe, spawn, handle, origin, getTrack, seek }) {
    const contents = view.win.webContents;
    let layout, channel, serial = 0, retryAt = 0;
    function available() {
        const track = getTrack();
        return view.presented && !view.paused && !view.resumeRequest &&
            view.options.lyrics !== false && view.options.interactiveLyrics !== false &&
            layout && layout.id === track?.id && track.lines?.length;
    }
    function detach() {
        const previous = channel;
        channel = null;
        if (previous && !previous.child.stdin.destroyed) previous.child.stdin.end();
    }
    function open() {
        const child = spawn(exe, ["/wallpaper-lyrics"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
        const job = { child };
        channel = job;
        const stop = () => {
            if (job !== channel) return;
            // A shell with no usable icon view must not spawn a fresh
            // helper every time the recognizer adds a timing mark.
            retryAt = Date.now() + 30000;
            detach();
        };
        child.on("error", stop);
        child.once("close", stop);
        child.stdin.on("error", stop);
        let tail = Buffer.alloc(0);
        child.stdout.on("data", data => {
            if (job !== channel) return;
            const bytes = tail.length ? Buffer.concat([tail, data]) : data;
            let start = 0;
            for (; start + 12 <= bytes.length; start += 12) {
                const version = bytes.readUInt32LE(start);
                const delta = bytes.readInt32LE(start + 4);
                const y = bytes.readInt32LE(start + 8);
                if (version !== serial || !available() || y < 0 || y >= layout.height) continue;
                contents.send("appya:wallpaper:gesture", {
                    id: layout.id, delta, ratio: (y + .5) / layout.height,
                });
            }
            tail = Buffer.from(bytes.subarray(start));
        });
        child.stdin.write(handle(view.win));
    }
    function refresh() {
        if (!available()) return detach();
        if (channel?.current === layout || Date.now() < retryAt) return;
        if (!channel) open();
        const message = Buffer.alloc(20);
        const { x, y, width, height } = layout;
        message.writeInt32LE(origin.x + x);
        message.writeInt32LE(origin.y + y, 4);
        message.writeInt32LE(origin.x + x + width, 8);
        message.writeInt32LE(origin.y + y + height, 12);
        serial = (serial + 1) >>> 0;
        message.writeUInt32LE(serial, 16);
        channel.current = layout;
        channel.child.stdin.write(message);
    }
    function receive(_event, type, data) {
        if (type === "appya:wallpaper:seek") {
            if (channel && available() && data?.id === layout.id && Number.isInteger(data.index) &&
                data.index >= 0 && data.index < getTrack().lines.length) seek(data.id, data.index);
        } else if (type === "appya:wallpaper:bounds") {
            const scale = view.display.scaleFactor || 1;
            const { x, y, width, height, id } = data || {};
            const w = Math.round(view.display.bounds.width * scale);
            const h = Math.round(view.display.bounds.height * scale);
            if (typeof id !== "string" || ![x, y, width, height].every(Number.isInteger) ||
                x < 0 || y < 0 || width < 1 || height < 1 || height > h / 2 || x + width > w || y + height > h) {
                layout = null;
            } else layout = { x, y, width, height, id };
            refresh();
        }
    }
    contents.on("ipc-message", receive);
    return {
        refresh,
        close() {
            contents.off("ipc-message", receive);
            detach();
        },
    };
}

module.exports = { bindLyricInput };
