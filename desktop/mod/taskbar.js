"use strict";

const toolbars = new WeakMap();
const tooltips = {
    previous: "Предыдущий трек",
    play: "Воспроизвести",
    pause: "Пауза",
    next: "Следующий трек",
};

function createIcon(nativeImage, action, dark) {
    const pixels = Buffer.alloc(16 * 16 * 4);
    const color = dark ? 0xffffffff : 0xff202020;
    function fill(y, start, end) {
        for (let x = start; x < end; x++) {
            pixels.writeUInt32LE(color, (y * 16 + x) * 4);
        }
    }
    for (let y = 2; y < 14; y++) {
        const width = 11 - 2 * Math.abs(y - 7.5);
        if (action === "pause") {
            fill(y, 3, 7);
            fill(y, 9, 13);
        } else if (action === "play") {
            fill(y, 3, 3 + width);
        } else if (action === "previous") {
            fill(y, 2, 4);
            fill(y, 14 - width, 14);
        } else {
            fill(y, 2, 2 + width);
            fill(y, 12, 14);
        }
    }
    return nativeImage.createFromBitmap(pixels, { width: 16, height: 16 });
}

function updateTaskbar({ BrowserWindow, nativeImage, nativeTheme }, contents, state) {
    const win = BrowserWindow.fromWebContents(contents);
    if (!win || win.isDestroyed() || win.webContents !== contents) return;
    let toolbar = toolbars.get(win);
    if (!toolbar) {
        if (!state) return;
        toolbar = { state };
        toolbars.set(win, toolbar);
        const render = () => {
            if (win.isDestroyed() || contents.isDestroyed()) return;
            const current = toolbar.state;
            const button = (action, command = action) => ({
                icon: createIcon(nativeImage, action, nativeTheme.shouldUseDarkColors),
                tooltip: tooltips[action],
                // Electron uses an empty flag list for enabled buttons on Windows.
                flags: current[command] === true ? [] : ["disabled"],
                click: () => {
                    if (toolbar.state?.[command] === true && !contents.isDestroyed()) {
                        contents.send("appya:taskbar:command", command);
                    }
                },
            });
            win.setThumbarButtons(current ? [
                button("previous"),
                button(current.playing === true ? "pause" : "play", "toggle"),
                button("next"),
            ] : []);
        };
        toolbar.render = render;
        win.on("show", render);
        nativeTheme.on("updated", render);
        contents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
            if (mainFrame && !inPlace) {
                toolbar.state = null;
                render();
            }
        });
        win.once("closed", () => nativeTheme.removeListener("updated", render));
    }
    toolbar.state = state;
    toolbar.render();
}

module.exports = { updateTaskbar };
