"use strict";

// Optional Windows integration check. Run with Electron, with no installed client
// or network access required. All test windows render offscreen.
const { app, BrowserWindow, nativeImage, screen, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFile, execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");

const dir = path.resolve(process.argv[2] || path.join(__dirname, "../mod"));
const exe = path.resolve(__dirname, "../../dist/desktop/AppYa.exe");
const profile = path.resolve(__dirname, "../../.cache/verification/appya-render");
fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const errors = [];
const windows = [];
const artwork = Buffer.alloc(96 * 96 * 4);
for (let i = 0; i < artwork.length; i += 4) {
    artwork.set([(i / 4) % 96 * 2, Math.floor(i / 384) * 2, 110, 255], i);
}
const track = {
    id: "fixture", title: "Тест", artist: "Исполнитель", source: "Тестовая очередь",
    duration: 300, speed: 1, queue: [], cover: "https://avatars.yandex.net/test",
    lines: Array.from({ length: 60 }, (_, i) => ({ text: "Строка " + i, fromSec: 5 + i * 2 })),
};

function probeCoverage(displays) {
    if (process.platform !== "win32" || !fs.existsSync(exe)) return;
    const input = Buffer.alloc(displays.length * 8);
    for (const [i, display] of displays.entries()) {
        const { x, y } = display.nativeOrigin || screen.dipToScreenPoint(display.bounds);
        input.writeInt32LE(x, i * 8);
        input.writeInt32LE(y, i * 8 + 4);
    }
    const result = execFileSync(exe, ["/wallpaper-visibility"], { input, windowsHide: true, timeout: 5000 });
    assert.equal(result.length, displays.length);
    assert.ok(result.every(v => v === 0 || v === 1));
    return [...result];
}

async function makeWindow(view, partition) {
    const win = new BrowserWindow({
        width: 1920, height: 1080, show: false, frame: false, thickFrame: false,
        focusable: false, skipTaskbar: true,
        webPreferences: {
            preload: path.join(dir, "wallpaper-view.js"), session: partition,
            sandbox: true, contextIsolation: true, nodeIntegration: false,
            backgroundThrottling: false, offscreen: true,
        },
    });
    windows.push(win);
    const wc = win.webContents;
    let frames = 0;
    wc.setFrameRate(60);
    wc.on("paint", () => frames++);
    wc.on("preload-error", (_e, _file, error) => errors.push(error.message));
    wc.on("render-process-gone", (_e, detail) => errors.push(detail.reason));
    wc.on("console-message", event => {
        if (event.level === "error") errors.push(event.message);
    });
    const url = pathToFileURL(path.join(dir, "wallpaper.html"));
    url.searchParams.set("view", view);
    await win.loadURL(url.href);
    return {
        resize: (width, height) => win.setContentSize(width, height),
        backdrop: url => wc.send("appya:wallpaper:backdrop", url),
        settings(paused, patch) {
            wc.send("appya:wallpaper:options", {
                view, paused, fps: 60, background: "bokeh", animation: view === "player" ? "wave" : "drift",
                lyrics: true, countdown: true, queue: true, seconds: true, ...patch,
            });
        },
        draw(position, playing, patch) {
            wc.send("appya:wallpaper:draw", { ...track, position, playing, ...patch });
        },
        frames: () => frames,
        read: js => wc.executeJavaScript(js),
        async pixels() {
            const image = await wc.capturePage();
            assert.ok(!image.isEmpty());
            return image.toBitmap();
        },
    };
}

async function sample(label, views) {
    const gpu = app.getAppMetrics().find(p => p.type === "GPU");
    const start = performance.now(), before = views.map(v => v.frames());
    let gpu3D;
    if (process.platform === "win32" && gpu && Number.isSafeInteger(gpu.pid)) {
        const ps = path.join(__dirname, "sample_render_gpu.ps1");
        const { stdout } = await promisify(execFile)("powershell.exe",
            ["-NoProfile", "-NonInteractive", "-File", ps, String(gpu.pid)],
            { windowsHide: true, timeout: 30000 });
        gpu3D = JSON.parse(stdout.trim());
    } else await delay(5000);
    const seconds = (performance.now() - start) / 1000;
    if (label === "paused") {
        for (const [i, view] of views.entries()) assert.equal(view.frames(), before[i], "Unexpected paint during pause");
    }
    console.log(JSON.stringify({ label, gpu3D, seconds: +seconds.toFixed(2),
        paintsPerSecond: views.map((v, i) => +((v.frames() - before[i]) / seconds).toFixed(2)) }));
}

async function verifyClock(clock) {
    const measure = () => clock.read(`(() => {
        const rect = id => {
            const node = document.getElementById(id);
            const { x, y, width, height, bottom, right } = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            return { x, y, width, height, bottom, right, visible: style.visibility === "visible",
                weight: style.fontWeight, size: style.fontSize };
        };
        return { w: innerWidth, h: innerHeight, queue: rect("queue"), face: rect("clock-face"),
            time: rect("clock-time"), date: rect("clock-date"), source: rect("clock-source"),
            portrait: rect("clock-heading"), digits: document.querySelectorAll("#clock-time .digit").length };
    })()`);
    const queue = [-1, 1, 2].map(offset => ({ id: String(offset), title: "Трек " + (offset + 2),
        artist: track.artist, cover: track.cover, offset }));
    const show = async options => {
        clock.settings(false, { animation: "static", ...options });
        clock.draw(11, false, { queue });
        return measure();
    };
    let count = 0;
    for (const [width, height] of [[1920, 1080], [1440, 960], [880, 1000], [390, 844]]) {
        clock.resize(width, height);
        await delay(120);
        const base = await show({ clockPosition: "center", seconds: false });
        assert.equal(base.w, width);
        assert.equal(base.h, height);
        for (const position of ["center", "below", "bottom-right", "bottom-left", "top-left", "top-right"]) {
            for (const seconds of [false, true]) {
                const bottomInset = seconds ? .09 : .04;
                const options = { clockPosition: position, bottomInset, seconds, clockWeight: seconds ? 700 : 200,
                    time: true, source: true, date: true };
                const result = await show(options);
                const { source, time, date, queue, face } = result;
                const label = JSON.stringify({ width, height, position, seconds, source, time, date, face });
                assert.equal(result.digits, seconds ? 6 : 4);
                assert.equal(time.weight, String(options.clockWeight));
                assert.deepEqual(queue, base.queue);
                assert.deepEqual(result.portrait, base.portrait);
                for (const box of [source, time, date]) {
                    assert.ok(box.visible && box.x >= 0 && box.right <= width && box.y >= 0 && box.bottom <= height * (1 - bottomInset), label);
                    assert.ok(box.bottom <= queue.y || box.y >= queue.bottom ||
                        box.right <= queue.x || box.x >= queue.right, label);
                }
                if (position === "below") {
                    assert.ok(face.y > queue.bottom && Math.abs(time.x + time.width / 2 - width / 2) < 1, label);
                    assert.equal(source.size, date.size);
                }
                for (const hidden of ["time", "source", "date"]) {
                    const off = await show({ ...options, [hidden]: false });
                    assert.deepEqual(off.queue, queue);
                    assert.deepEqual(off.face, face);
                    assert.deepEqual(off.portrait, base.portrait);
                    for (const name of ["time", "source", "date"]) {
                        assert.equal(off[name].visible, name !== hidden);
                        assert.equal(off[name].y, result[name].y);
                    }
                }
                count++;
            }
        }
    }
    console.log("OK:", count, "clock layouts and independent visibility toggles");
}

async function verifySettings(bundle) {
    const { screenOptions } = require("../mod/storage.js");
    const screens = ["player", "clock"].map((view, i) => ({
        ...screenOptions({ view, id: i+1, background: "bokeh" }), number: i+1, width: 1920, height: 1080,
    }));
    const win = new BrowserWindow({ width: 1080, height: 940, show: false, frame: false,
        focusable: false, skipTaskbar: true,
        webPreferences: { partition: "settings-test", sandbox: true, contextIsolation: true,
            nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    windows.push(win);
    const wc = win.webContents;
    wc.on("paint", () => {});
    const run = script => wc.executeJavaScript(script);
    const page = '<meta charset="utf-8"><style>body{background:#242426;font:16px Segoe UI}</style>' +
        '<header class="HeaderDesktop_userControls__test" style="height:48px"></header>';
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
    await wc.insertCSS(fs.readFileSync(path.join(bundle, "styles.css"), "utf8"));
    await run(`
        window.screens = ${JSON.stringify(screens)};
        window.saved = { wallpaper:true, wallpaperScreens:screens, audioQuality:"lossless", coverQuality:"400" };
        window.appYaDesktop = {
            getSettings: async () => saved,
            getAuthStatus: async () => ({ source:"session", authorized:true }),
            getWallpaperScreens: async () => screens,
            updateSettings: async patch => (window.saved = {...saved,...patch}),
            onSettingsChanged() {},
            onSettingsNavigation(callback) { window.step = callback; return () => { window.step = null; }; },
        };
        window.one = selector => document.querySelector(selector);
        window.clickTest = selector => { one(selector).click() };
        window.mouseTest = button => {
            for (const type of ["mousedown","mouseup","auxclick"]) {
                const ev = new MouseEvent(type, {button, bubbles:true, cancelable:true});
                if (one(".appYa-modal-overlay").dispatchEvent(ev)) throw Error("Unhandled side button");
            }
        };
        window.editTest = (key, value) => {
            const node=one('[name="' + key + '"]');
            if(node.type === "checkbox") node.checked=value; else node.value=value;
            node.dispatchEvent(new Event("change",{bubbles:true}));
        };
        true;
    `);
    await run(fs.readFileSync(path.join(bundle, "renderer.js"), "utf8") + "\n;true");
    await run('clickTest(".appYa-settings-trigger")');
    await delay(50);
    await run('clickTest("#appya-downloads-tab");clickTest("#appya-wallpaper-options");clickTest("#appya-wallpaper-screen button:nth-child(2)")');
    for (const [key, value] of Object.entries({ clockPosition: "below", seconds: true, clockWeight: 300, date: false, source: false, time: false })) {
        await run('editTest(' + JSON.stringify(key) + ',' + JSON.stringify(value) + ')');
        assert.equal(await run('saved.wallpaperScreens.find(s => s.id === 2).' + key), value);
    }
    assert.equal(await run('one("[name=seconds]").disabled'), true);
    for (const key of ["time", "date", "source"]) await run('editTest("' + key + '",true)');
    for (const width of [1080, 480]) {
        win.setContentSize(width, 940);
        await delay(220);
        const overflow = await run('[".appYa-settings-content",".appYa-wallpaper-panel",".appYa-tabs"].map(sel => one(sel).scrollWidth - one(sel).clientWidth)');
        assert.deepEqual(overflow, [0,0,0]);
    }
    await run('mouseTest(3);step(-1)');
    assert.equal(await run('one("[name=view]").value'), "player");
    await run('mouseTest(3)');
    assert.equal(await run('one("#appya-downloads").hidden'), false);
    await run('mouseTest(4);clickTest("#appya-step-forward")');
    assert.equal(await run('one("[name=clockPosition]").value'), "below");
    assert.equal(await run('one("[name=clockWeight]").value'), "300");
    await run('clickTest(".appYa-modal-close")');
    assert.equal(await run('step === null && one(".appYa-modal-overlay") === null'), true);
    win.destroy();
    console.log("OK: per-display settings, narrow layout, mouse and native navigation, cleanup");
}

async function main() {
    const displays = screen.getAllDisplays();
    const partition = session.fromPartition("appya-offscreen-test");
    const png = nativeImage.createFromBitmap(artwork, { width: 96, height: 96 }).toPNG();
    const alternate = nativeImage.createFromBitmap(Buffer.alloc(96 * 96 * 4, 255), { width: 96, height: 96 }).toPNG();
    await partition.protocol.handle("https", request => new Response(request.url.endsWith("/new") ? alternate : png,
        { headers: { "Content-Type": "image/png" } }));
    const player = await makeWindow("player", partition);
    const clock = await makeWindow("clock", partition);
    const views = [player, clock];
    for (const view of views) { view.settings(false); view.draw(1, false); }
    await delay(1500);
    const backend = app.getGPUFeatureStatus();
    const gpu = (await app.getGPUInfo("complete")).gpuDevice.find(d => d.active);
    console.log(JSON.stringify({ electron: process.versions.electron, hardware: gpu?.deviceString || gpu?.deviceId,
        compositing: backend.gpu_compositing, webgl: backend.webgl,
        displays: displays.map(d => [d.size.width, d.size.height]), covered: probeCoverage(displays) }));
    assert.deepEqual(errors, []);
    const current = () => player.read('document.querySelector("#lyrics .active")?.textContent');
    assert.equal(await current(), "0:04");
    for (const view of views) assert.equal(await view.read('document.querySelectorAll("#lights canvas").length'), 6);
    for (const position of [55, 11, 33, 5]) {
        player.draw(position, false);
        assert.equal(await current(), "Строка " + ((position - 5) / 2));
    }
    for (const view of views) view.draw(5, true);
    await delay(1500);
    await sample("playing", views);
    // Cover the wallpaper during an actual track transition, not just at rest.
    for (const view of views) view.draw(23, true, { id: "interrupted", title: "Смена", liked: true });
    await delay(100);
    for (const view of views) view.settings(true);
    await delay(500);
    const headingAnimations = () => player.read(
        'Array.from(document.querySelectorAll("h1, #artist")).flatMap(el => el.getAnimations()).map(a => a.playState)'
    );
    if (!await player.read('matchMedia("(prefers-reduced-motion: reduce)").matches')) {
        assert.deepEqual(await headingAnimations(), ["paused", "paused"]);
    }
    const frozen = await Promise.all(views.map(view => view.pixels()));
    for (const view of views) view.draw(81, true);
    await sample("paused", views);
    for (const [i, view] of views.entries()) {
        assert.ok(frozen[i].equals(await view.pixels()), "Frame changed during pause");
        view.settings(false);
    }
    const held = await current();
    await delay(100);
    assert.equal(await current(), held);
    for (const view of views) view.draw(89, true);
    assert.equal(await current(), "Строка 42");
    assert.equal(await player.read('document.querySelectorAll("#lyrics .leaving").length'), 0);
    assert.equal(await player.read('document.querySelector("h1").textContent'), track.title);
    assert.deepEqual(await headingAnimations(), [],
        "An interrupted heading animation leaked onto the new track");
    assert.equal(await clock.read('document.querySelector("#queue [aria-current] .track:not([hidden]) strong").textContent'), track.title);
    await delay(700);
    await sample("resumed", views);
    for (const view of views) view.settings(true);
    await delay(250);
    const line = await current();
    const bottomStrip = async view => (await view.pixels()).subarray(-1920 * 4 * 40);
    const previousStrips = await Promise.all(views.map(bottomStrip));
    const nextCover = "https://avatars.yandex.net/new";
    for (const view of views) view.backdrop(nextCover);
    await delay(600);
    for (const [index, view] of views.entries()) {
        assert.ok(!previousStrips[index].equals(await bottomStrip(view)), "Bottom strip did not update");
        assert.equal(await view.read('document.querySelector("#colors img.visible")?.src'), nextCover);
        assert.equal(await view.read('document.querySelectorAll("#lights canvas").length'), 6);
        assert.ok(await view.read('document.body.classList.contains("paused")'));
    }
    assert.equal(await current(), line);
    assert.equal(await player.read('document.querySelector("#cover img.visible")?.src'), track.cover);
    await verifyClock(clock);
    if (process.argv[2]) await verifySettings(dir);
    assert.deepEqual(errors, []);
    console.log("OK: native IPC, artwork, intro, seeking, frozen frames and fresh resume");
}

app.whenReady().then(main).then(() => app.exit(0), error => {
    console.error(error, errors);
    app.exit(1);
});
