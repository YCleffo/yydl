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
const exe = path.join(dir, "wallpaper-host.exe");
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

function savePreview(name, image) {
    const folder = path.resolve(profile, "../vue");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "desktop-" + name + ".png"), image.toPNG());
}

function probeCoverage(displays) {
    if (process.platform !== "win32" || !fs.existsSync(exe)) return;
    const input = Buffer.alloc(displays.length * 8);
    for (const [i, display] of displays.entries()) {
        const { x, y } = display.nativeOrigin || screen.dipToScreenPoint(display.bounds);
        input.writeInt32LE(x, i * 8);
        input.writeInt32LE(y, i * 8 + 4);
    }
    const result = execFileSync(exe, ["/wallpaper-visibility"], { input, windowsHide: true, timeout: 5000 })
        .filter(byte => byte !== 2 && byte !== 3);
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
    let ready = 0, acknowledgements = 0;
    const seeks = [];
    let area;
    wc.on("ipc-message", (_e, channel, data) => {
        if (channel === "appya:wallpaper:ready") ready++;
        if (channel === "appya:wallpaper:alive") acknowledgements++;
        if (channel === "appya:wallpaper:bounds") area = data;
        if (channel === "appya:wallpaper:seek") seeks.push(data);
    });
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
        backdrop: image => wc.send("appya:wallpaper:backdrop", image),
        settings(paused, patch) {
            wc.send("appya:wallpaper:options", {
                view, paused, fps: 60, background: "bokeh", animation: view === "player" ? "wave" : "drift",
                lyrics: true, countdown: true, queue: true, seconds: true, ...patch,
            });
        },
        draw(position, playing, patch) {
            wc.send("appya:wallpaper:draw", { ...track, position, playing, ...patch });
        },
        queue: items => wc.send("appya:wallpaper:draw", { id: track.id, queue: items }),
        levels: values => wc.send("appya:wallpaper:draw", { id: track.id, levels: values }),
        frames: () => frames,
        async checkFrame() {
            const before = acknowledgements;
            wc.send("appya:wallpaper:ping");
            const deadline = Date.now() + 4000;
            while (Date.now() < deadline) {
                if (before !== acknowledgements) break;
                await delay(25);
            }
            assert.equal(acknowledgements, before + 1, view + " did not produce a frame");
        },
        ready: () => ready,
        seeks, area: () => area,
        gesture: (id, delta, ratio) => wc.send("appya:wallpaper:gesture", { id, delta, ratio }),
        read: js => wc.executeJavaScript(js),
        capture: rect => wc.capturePage(rect),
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
    const neighbors = [-1, 1, 2].map(offset => ({ id: String(offset), title: "Трек " + (offset + 2),
        artist: track.artist, cover: track.cover, offset }));
    const show = async options => {
        clock.settings(false, { animation: "static", ...options });
        clock.draw(11, false, { queue: neighbors });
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

// Read the actual painted columns as well as CSS geometry. A fractional box
// or a composited transform can change pixel coverage without changing width.
function paintedColumns(image, rect, viewport) {
    const scaleFactor = image.getScaleFactors()[0];
    const { width, height } = image.getSize(scaleFactor);
    const rgba = image.toBitmap({ scaleFactor });
    const columns = [];
    // Fractionally scaled capturePage(rect) can resample the small region.
    // Inspect the matching pixels of the full surface at its native resolution.
    const scale = width / viewport;
    for (let x = Math.floor(rect.x * scale); x < (rect.x + rect.width) * scale; ++x) {
        let lit = false;
        for (let y = Math.floor(rect.y * scale); y < Math.min(height, (rect.y + rect.height) * scale) && !lit; ++y) {
            const i = 4 * (y * width + x);
            lit = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) >= 155;
        }
        if (!lit) continue;
        const last = columns.at(-1);
        if (last && last.x + last.width === x) last.width++;
        else columns.push({ x, width: 1 });
    }
    return columns;
}

async function verifyMeter(clock) {
    const bounds = selector => clock.read(`(() => {
        const r = document.querySelector("${selector}").getBoundingClientRect();
        const x = Math.floor(r.left)-2, y = Math.floor(r.top)-2;
        return { x, y, width: Math.ceil(r.right)-x+2, height: Math.ceil(r.bottom)-y+2 };
    })()`);
    const measure = () => clock.read(`[...document.querySelectorAll("#meter i")].map(bar => {
        const {x,width,height,bottom} = bar.getBoundingClientRect();
        return { x, width, height, bottom, transform: getComputedStyle(bar).transform };
    })`);
    const motion = !await clock.read('matchMedia("(prefers-reduced-motion: reduce)").matches');
    for (const [width, height] of [[1920,1080],[1366,768],[390,844]]) {
        clock.resize(width, height);
        clock.settings(false, { animation: "drift", queue: true });
        clock.draw(11, true, { liked: true });
        await delay(420);
        const base = await measure();
        const rect = await bounds("#meter");
        let pixels;
        assert.equal(base.length, 3);
        assert.ok(base.every(bar => bar.width === base[0].width && bar.width >= 2), JSON.stringify(base));
        const [viewport, ratio] = await clock.read("[innerWidth, devicePixelRatio]");
        for (const values of [[.06,1,.5],[1,.5,.1],[.5,.15,1]]) {
            clock.levels(values);
            // Sample in motion, then wait for Chromium's actual transition
            // instead of assuming its first frame ran as soon as IPC arrived.
            for (const settled of [false, true]) {
                if (!settled) await delay(36);
                else await clock.read(`(async () => {
                    const meter = document.querySelector("#meter");
                    const effects = meter.getAnimations({ subtree: true });
                    await Promise.all(effects.map(effect => effect.finished));
                    await new Promise(requestAnimationFrame);
                })()`);
                const next = await measure();
                for (const [i, bar] of next.entries()) {
                    assert.equal(bar.width,base[i].width);
                    assert.equal(bar.x,base[i].x);
                    // DOMRect adds two fractional floats for bottom at 125–175% DPI.
                    assert.ok(Math.abs(bar.bottom - base[i].bottom) < .001);
                    assert.equal(bar.transform,"none");
                }
                if (!settled) continue;
                if (motion) {
                    const heights = next.map(bar => bar.height);
                    assert.equal(Math.max(...heights), next[values.indexOf(1)].height);
                    assert.ok(Math.max(...heights) > 2 * Math.min(...heights), JSON.stringify({ values, heights, ratio }));
                    const full = await clock.read('document.querySelector("#meter").getBoundingClientRect().height');
                    assert.ok(Math.abs(Math.max(...heights) - full) < .01, "peak reaches the full meter height");
                }
                const columns = paintedColumns(await clock.capture(), rect, viewport);
                assert.equal(columns.length, 3, JSON.stringify(columns));
                assert.ok(columns.every(col => col.width === Math.round(base[0].width * ratio)), JSON.stringify(columns));
                assert.equal(columns[1].x - columns[0].x, columns[2].x - columns[1].x, "spacing in device pixels");
                if (!pixels) pixels = columns;
                else assert.deepEqual(columns, pixels);
                if (height === 1080) {
                    const row = await clock.capture(await bounds("#queue [aria-current]"));
                    savePreview("meter-" + values.indexOf(1), row);
                }
            }
        }
        if (process.argv.includes("--meter")) console.log(width, height, ratio, pixels);
    }
    console.log("OK: three bars with stable pixel columns and changing heights at 1080p, 768p and 844p");
}

async function verifyQueueMotion(clock) {
    const list = (a, b, c) => [a, b, c].map((id, i) => ({
        id, offset: [-1, 1, 2][i], title: id, artist: track.artist, cover: track.cover,
    })).filter(item => item.id);
    clock.settings(false, { animation: "static" });
    clock.draw(11, false, { queue: list("before", "first", "second") });
    await clock.read(`window.slot = n => document.querySelectorAll("#queue li")[n].querySelector(".track:not([aria-hidden])");
        window.moved = slot(3); window.still = slot(1); true`);
    clock.settings(false, { animation: "drift" });
    clock.queue(list("before", "second", "third"));
    assert.equal(await clock.read("moved === slot(2) && still === slot(1)"), true);
    if (!await clock.read('matchMedia("(prefers-reduced-motion: reduce)").matches')) {
        assert.ok(await clock.read('moved.getAnimations().length > 0 && !still.getAnimations().length'));
    }
    clock.queue(list("older", "new", "second"));
    clock.queue(list("older", "second", "new"));
    clock.queue(list("older", "second"));
    await delay(550);
    assert.equal(await clock.read("moved === slot(2) && still === slot(1) && !slot(3)"), true);
    assert.equal(await clock.read('document.querySelectorAll("#queue .track").length'), 3);
    clock.settings(false, { animation: "static" });
    clock.queue([]);
    assert.equal(await clock.read('document.querySelectorAll("#queue .track").length'), 1);
    console.log("OK: live queue edits reuse moving tracks, pin current and clear all outgoing rows");
}

// A deliberately small facsimile of the client's modal. Only the host creates
// the cover, metadata, transport and queue. AppYa owns the additional column.
async function verifyFullscreen(win, run, capture) {
    win.setContentSize(1600, 900);
    await run(`
        window.full = trackModel.fullscreenPlayer;
        const theme = document.createElement('style');
        theme.textContent = [
            '.fixture-full {position:fixed;inset:0;display:flex;z-index:1900;color:white;background:#4a221a;',
            '--fullscreen-player-height-px:510px;--fullscreen-player-content-size-px:482px;--fullscreen-player-poster-size-px:400px}',
            '.fixture-poster {position:absolute;width:var(--fullscreen-player-content-size-px);display:grid;justify-items:center;',
            'transform:translate(calc(50vw - 241px),calc(50vh - 255px));transition:transform .26s}',
            '.fixture-art {position:relative;width:var(--fullscreen-player-poster-size-px);aspect-ratio:1;border-radius:10px;',
            'overflow:hidden;box-shadow:0 12px 24px #17080460;background:radial-gradient(circle at 54% 46%,#ffc586 0 17%,transparent 17.4%),',
            'linear-gradient(180deg,#643131,#cc5c3c 47%,#301916 73%)}',
            '.fixture-art:before,.fixture-art:after {content:"";position:absolute;inset:15% -40% -50%;background:#49211c;',
            'transform:rotate(20deg);border-radius:52% 42% 0 0;top:56%}',
            '.fixture-art:after {transform:rotate(-18deg);background:#241618;top:63%}',
            '.fixture-meta {display:grid;gap:4px;padding-top:24px;text-align:center}',
            '.fixture-meta span {opacity:.55}',
            '.fixture-meta i {height:4px;width:100%;margin-top:16px;border-radius:5px;background:linear-gradient(to right,#fff 40%,#ffffff21 40%)}',
            '.fixture-controls {position:absolute;inset:0;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);opacity:0;z-index:2}',
            '.fixture-collapse {position:absolute;top:32px;right:36px;border:0;border-radius:50%;background:#ffffff16;color:white;width:48px;height:48px;font-size:26px}'
        ].join('');
        document.head.append(theme);
        window.nativePlayer = document.createElement('section');
        nativePlayer.className = 'FullscreenPlayerDesktopContent_root__test fixture-full';
        nativePlayer.innerHTML = '<div class="FullscreenPlayerDesktopContent_fullscreenContent__test fixture-poster">' +
            '<div class="fixture-art"><div class="FullscreenPlayerDesktopControls_root__test fixture-controls">' +
            '<button class="FullscreenPlayerDesktopControls_playQueueButton__test">Очередь</button></div></div>' +
            '<div class="FullscreenPlayerDesktopContent_meta__test fixture-meta"><strong>Тест</strong><span>Студия</span><i></i></div>' +
            '</div><button class="fixture-collapse" aria-label="Свернуть">⌄</button>';
        full.showFullscreenPlayerModal = () => { full.isOpened = true; document.body.append(nativePlayer); };
        full.hidePlayQueue = () => { full.isPlayQueueMode = false; };
        full.showSyncLyrics = () => { full.isSyncLyricsMode = true; };
        nativePlayer.querySelector('[class*=playQueueButton]').onclick = () => { full.isPlayQueueMode = true; };
        nativePlayer.querySelector('.fixture-collapse').onclick = () => { full.isOpened = false; nativePlayer.remove(); };
        window.originalPoster = nativePlayer.firstElementChild;
        true;
    `);
    await delay(350);
    await run('clickTest(".appYa-lyrics-expand")');
    await delay(480);
    const inspect = () => run(`(async () => {
        const entrance = one(".appYa-full-lyrics")?.getAnimations() || [];
        await Promise.all(entrance.filter(a => a.animationName === "appYaLyricsEnter").map(a => a.finished));
        const line = one(".appYa-lyric-line[aria-current=true]");
        const area = one(".appYa-song-scroll")?.getBoundingClientRect();
        const rect = line?.getBoundingClientRect();
        const cover = one(".fixture-art")?.getBoundingClientRect();
        return {
            host: originalPoster === nativePlayer.firstElementChild && full.isOpened,
            split: nativePlayer.hasAttribute("data-appya-split"),
            buttons: document.querySelectorAll(".appYa-fullscreen-lyrics-button").length,
            text: line?.textContent,
            centered: Math.abs(rect?.top + rect?.height/2 - area?.top - area?.height/2) <= 1.5 &&
                Math.abs(area?.left + area?.width/2 - .75 * innerWidth) <= 1,
            layout: cover?.left > 0 && cover?.right < area?.left && area?.right <= innerWidth,
            miniHidden: one(".appYa-lyrics")?.hidden,
        };
    })()`);
    const expected = { host: true, split: true, buttons: 1, text: "Тестовая строка 0", centered: true, layout: true, miniHidden: true };
    assert.deepEqual(await inspect(), expected);
    await run('document.querySelectorAll(".appYa-lyric-line")[4].click()');
    await delay(440);
    assert.equal(await run("trackModel.sonataState.position"), 40.01);
    expected.text = "Тестовая строка 4";
    assert.deepEqual(await inspect(), expected);
    await run('window.savedMeta = trackModel.sonataState.entityMeta; trackModel.sonataState.entityMeta = null; true');
    await delay(800);
    assert.deepEqual(await inspect(), expected, "hold the screen while the client temporarily loses metadata");
    await run('trackModel.sonataState.entityMeta = savedMeta; true');
    await delay(380);
    assert.deepEqual(await inspect(), expected, "restoring the same song must not reopen or refetch it");
    await run('one(".appYa-full-lyrics").remove(); one(".appYa-fullscreen-lyrics-button").remove(); true');
    await delay(550);
    assert.deepEqual(await inspect(), expected, "reattach after host reconciliation in an unchanged player root");
    await capture("lyrics");
    await run('one(".appYa-song-scroll").dispatchEvent(new WheelEvent("wheel"));true');
    assert.equal(await run('one(".appYa-full-lyrics footer button").textContent'), "К текущей строке");
    await run('clickTest(".appYa-full-lyrics footer button")');
    assert.equal(await run('!one(".appYa-full-lyrics footer button[title*=Скрыть]") && one(".appYa-fullscreen-lyrics-button").ariaPressed'), "true");
    win.setContentSize(780, 740);
    await delay(400);
    assert.deepEqual(await inspect(), expected);
    await capture("lyrics-small");
    await run('clickTest("[class*=playQueueButton]")');
    assert.equal(await run('one(".appYa-full-lyrics") === null && !nativePlayer.hasAttribute("data-appya-split") && full.isPlayQueueMode'), true);
    await run('clickTest(".appYa-fullscreen-lyrics-button")');
    assert.equal(await run('!full.isPlayQueueMode && !!one(".appYa-full-lyrics")'), true);
    await run('clickTest(".fixture-collapse")');
    await delay(350);
    assert.equal(await run('!nativePlayer.hasAttribute("data-appya-split") && !nativePlayer.querySelector(".appYa-full-lyrics")'), true);
    await run('full.showFullscreenPlayerModal()');
    await delay(350);
    assert.equal(await run('!!one(".appYa-full-lyrics") && !!one(".appYa-fullscreen-lyrics-button")'), true,
        "opening the native player directly must also reveal the text");
    await run('clickTest(".appYa-fullscreen-lyrics-button")');
    await delay(500);
    assert.equal(await run('!one(".appYa-full-lyrics")'), true);
    await run('clickTest(".appYa-fullscreen-lyrics-button")');
    await run('window.savedHandoff = full.showSyncLyrics; full.showSyncLyrics = () => {};true');
    await run('full.syncLyrics = {currentTrackId:"8",isResolved:true,lines:[{text:"Тест",fromSec:0}]};true');
    await delay(350);
    assert.equal(await run('one(".appYa-lyric-line[aria-current=true]")?.textContent'), "Тест",
        "do not remove a working screen if the native player refuses to enter sync mode");
    await run('full.showSyncLyrics = savedHandoff; true');
    await delay(350);
    assert.equal(await run('full.isSyncLyricsMode && !one(".appYa-full-lyrics") && !one(".appYa-fullscreen-lyrics-button") && !nativePlayer.hasAttribute("data-appya-split")'), true);
    await run('clickTest(".fixture-collapse"); full.isSyncLyricsMode = false; true');
    console.log("OK: native fullscreen, center, seek, manual scroll, queue, resize, close, reopen and native handoff");
}

async function verifyArmenian(win, run, capture, player) {
    // Original nonsong sentences. No catalog, streaming service or account required.
    const rows = [
        "Բարև ձեզ։", "Այսօր լավ եղանակ է։", "Արև և ջուր", "Հայերեն բառեր", "Երևան", "Ո՞վ է սա։",
        "Կապույտ երկինք", "Մեր քաղաքը", "Գիրք և մատիտ", "Սպիտակ թուղթ",
    ];
    const value = require("../mod/lyrics-text").addReadings({ generated: true, provider: "Авторасшифровка",
        lines: rows.map((text, i) => ({ text, fromSec: i * 10 })) });
    win.setContentSize(1000, 800);
    await run(`
        window.hyShow = appYaCreateLyricsPanel(document, {fullscreen: () => full, seek: async () => true});
        window.hyTrack = {id:"8", position:42, duration:100, speed:1, playing:false};
        window.hyDraft = ${JSON.stringify(value)};
        window.hySearch = { draft: {selection:"auto"}, run(){}, chooseLanguage(code){ this.draft.selection = code; } };
        hyShow(hyTrack, null, null, null, null, hySearch);
        true;
    `);
    await run('clickTest(".appYa-lyrics-trigger")');
    await run('clickTest(".appYa-vocal .appYa-choice")');
    assert.equal(await run('document.querySelectorAll(".appYa-choice-popup [role=option]").length'), 95);
    assert.equal(await run('one(".appYa-choice-popup [role=option]").dataset.value'), "auto");
    assert.equal(await run('one(".appYa-choice-popup [role=option][aria-selected=true]").textContent.trim()'), "Авто");
    await run('const filter = one(".appYa-choice-search input"); filter.value="порту"; filter.dispatchEvent(new Event("input",{bubbles:true}))');
    assert.equal(await run('one(".appYa-choice-popup [role=option]").dataset.value'), "pt");
    await delay(100);
    await capture("language-search");
    await run('filter.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
    assert.equal(await run('!one(".appYa-choice-popup") && document.activeElement.name'), "vocalLanguage");
    await run('editTest("vocalLanguage", "no-Bokmål")');
    assert.equal(await run("hySearch.draft.selection"), "no-Bokmål");
    await run('editTest("vocalLanguage", "auto")');
    assert.equal(await run("hySearch.draft.selection"), "auto");
    await run('editTest("vocalLanguage", "hy")');
    assert.equal(await run("hySearch.draft.selection"), "hy");
    await run("hyShow(hyTrack, hyDraft, null, null, null, hySearch)");
    await delay(240);
    const active = ".appYa-mini-line[aria-current]";
    assert.equal(await run('one("' + active + ' [lang=hy]").textContent'), "Երևան");
    assert.equal(await run('one("' + active + ' [lang=ru]").textContent'), "Ереван");
    assert.equal(await run('one(".appYa-lyrics .appYa-vocal button").value'), "hy");
    await capture("hy-mini");
    player.draw(42, false, { lines: value.lines, id: "hy-test", lyricsProvider: value.provider });
    await delay(230);
    assert.deepEqual(await player.read(`[...document.querySelectorAll("#lyrics p.active span")].map(node=>node.textContent)`),
        ["Երևան", "Ереван"]);
    assert.equal(await player.read('document.getElementById("lyrics").scrollHeight <= document.getElementById("lyrics").clientHeight + 1'), true);
    const english = await run(`appYaLyricText.addReadings({ language:"en", lines: [
        {text:"Night",fromSec:12}, {text:"Hello, world!",fromSec:40}, {text:"Тест",fromSec:55},
    ] })`);
    await run('hyShow(hyTrack,' + JSON.stringify(english) + ',null,null,null,hySearch);true');
    await delay(240);
    assert.equal(await run('one("' + active + ' .appYa-reading").textContent'), "Хэллоу, уорлд!");
    player.draw(42, false, { lines: english.lines, id: "en-test" });
    await delay(230);
    assert.deepEqual(await player.read(`[...document.querySelectorAll("#lyrics p.active span")].map(node=>node.textContent)`),
        ["Hello, world!", "Хэллоу, уорлд!"]);
    const hintRatio = await player.read(`(() => {
        const box = document.querySelector("#lyrics").getBoundingClientRect();
        const hint = document.querySelector("#lyrics p.active .reading").getBoundingClientRect();
        return (hint.top + hint.height / 2 - box.top) / box.height;
    })()`);
    player.gesture("en-test", 0, hintRatio);
    await delay(120);
    assert.deepEqual(player.seeks.shift(), { id: "en-test", index: 1 }, "the reading seeks to the original line");
    await run("hyShow(hyTrack, hyDraft, null, null, null, hySearch);true");
    await run('clickTest(".appYa-lyrics-expand")');
    for (const [width, height] of [[1600, 900], [780, 740]]) {
        win.setContentSize(width, height);
        await delay(460);
        const info = await run(`(() => {
            const row = one(".appYa-lyric-line[aria-current=true]");
            const footer = one(".appYa-full-lyrics footer");
            const box = row.getBoundingClientRect();
            const view = one(".appYa-song-scroll").getBoundingClientRect();
            return [row.querySelector(".appYa-reading").textContent,
                Math.abs(box.top + box.height / 2 - view.top - view.height / 2) < 1.5,
                footer.scrollWidth <= footer.clientWidth + 1, footer.getBoundingClientRect().bottom <= innerHeight,
                [...footer.children].every(node => node.getBoundingClientRect().bottom < innerHeight)];
        })()`);
        assert.deepEqual(info, ["Ереван", true, true, true, true]);
        await capture("hy-" + width);
    }
    await run('clickTest(".appYa-full-lyrics .appYa-toggle-reading")');
    assert.equal(await run('!!one(".appYa-full-lyrics .appYa-reading")'), false);
    await run('clickTest(".appYa-full-lyrics .appYa-toggle-reading")');
    await run(`
        window.hyScroller = document.createElement('div');
        hyScroller.className = 'SyncLyricsScroller_root__test';
        window.hySpan = hyScroller.appendChild(document.createElement('span'));
        hySpan.className = 'SyncLyricsLine_root__test';
        hySpan.textContent = "Երևան";
        nativePlayer.appendChild(hyScroller);
        hyShow(hyTrack, {lines:hyDraft.lines, hasReadings:true});
        true;
    `);
    assert.equal(await run('full.isSyncLyricsMode && !one(".appYa-full-lyrics") && hySpan.dataset.appyaReading'), "Ереван");
    assert.equal(await run('getComputedStyle(hySpan,"::after").content'), '"Ереван"');
    await run('hySpan.textContent = "Другой текст"');
    assert.equal(await run('hySpan.hasAttribute("data-appya-reading")'), false);
    await run('hySpan.textContent = "Ո՞վ է սա։"');
    assert.equal(await run('hySpan.dataset.appyaReading'), "Ов э са?");
    await run('hyShow(null, null); true');
    assert.equal(await run('hySpan.hasAttribute("data-appya-reading")'), false);
    await run('hyScroller.remove(); clickTest(".fixture-collapse"); full.isSyncLyricsMode = false; true');
    console.log("OK: Armenian and English, paired originals and readings, compact, fullscreen, wallpaper, native line reuse and cleanup");
}

async function verifyFollowing(win, run, capture) {
    win.setContentSize(1787, 1027);
    await run(`
        full.showFullscreenPlayerModal();
        window.followShow = appYaCreateLyricsPanel(document, {fullscreen: () => full, seek: async () => true});
        window.followRows = Array.from({length:12}, (_, i) => ({
            text: i === 5 ? "Проверяем перенос длинного предложения в узкой колонке плеера." : "Пример строки " + i,
            fromSec: i * 3
        }));
        window.followAudio = {readyState:4, currentTime:15};
        window.followDraw = position => {
            followAudio.currentTime = position;
            followShow({id:"follow", position, speed:1, playing:true, duration:40},
                {provider:"Авторасшифровка", generated:true, partial:true, lines:[...followRows]},
                null, null, followAudio);
        };
        followDraw(15);
    `);
    const inspect = () => run(`(() => {
        const list = one(".appYa-song-scroll");
        const active = list.querySelector("[aria-current]");
        const box = active.getBoundingClientRect(), view = list.getBoundingClientRect();
        const rows = [...list.querySelectorAll("[data-row]")].map(row => row.getBoundingClientRect());
        return [active.textContent, Math.abs(box.top + box.height/2 - view.top - view.height/2) < 1.5,
            rows.every((row,i) => !i || row.top >= rows[i-1].bottom - .1), !!list.dataset.manual];
    })()`);
    await delay(500);
    const wrapped = await run("followRows[5].text");
    assert.deepEqual(await inspect(), [wrapped, true, true, false]);
    await run(`window.followCurrent = one(".appYa-lyric-line[aria-current]");
        one(".appYa-song-scroll").dispatchEvent(new PointerEvent("pointerdown"));
        followRows.splice(3, 0, {text:"Поздняя метка", fromSec:7}); followDraw(15.1)`);
    assert.deepEqual(await inspect(), [wrapped, true, true, false], "a late cue above must not displace the active phrase");
    assert.equal(await run('followCurrent === one(".appYa-lyric-line[aria-current]")'), true);
    await delay(150);
    await capture("lyrics-follow");
    win.setContentSize(1255, 780);
    await delay(500);
    assert.deepEqual(await inspect(), [wrapped, true, true, false]);
    assert.equal(await run(`(() => {
        const line = one(".appYa-lyric-line[aria-current]");
        const ratio = node => {
            const words = node.querySelector(".appYa-line-words");
            return words.getBoundingClientRect().width / words.offsetWidth;
        };
        const box = line.getBoundingClientRect();
        return ratio(line) > .99 && ratio(line.nextElementSibling) < .9 &&
            Math.abs(box.top + box.height / 2 - innerHeight * .45) < 6;
    })()`), true, "the current phrase is larger and stays at the native reading height");
    await capture("lyrics-follow-1255");
    await run(`const scrolling = one(".appYa-song-scroll");
        scrolling.dispatchEvent(new WheelEvent("wheel", {deltaY:-400}));
        scrolling.scrollTop = 0; followDraw(18)`);
    assert.deepEqual(await inspect(), ["Пример строки 6", false, true, true]);
    await run('clickTest(".appYa-full-lyrics footer button")');
    await delay(500);
    assert.deepEqual(await inspect(), ["Пример строки 6", true, true, false]);
    await run('followShow(null, null); clickTest(".fixture-collapse")');
    console.log("OK: wrapped rows, late inserts and return to the current cue after scrolling");
}

async function verifyHeldOpening(win, run, capture) {
    win.setContentSize(1300, 810);
    await run(`
        appYaDesktop.recognizeLyrics = async () => [];
        appYaDesktop.analyzeLyricsAudio = (_query, report) => new Promise(resolve => {
            window.reportIntro = report;
            window.finishIntro = resolve;
        });
        window.linesTest = ["Первая учебная фраза", "Вторая строчка примера", "Третья строка проверки",
            ...Array.from({length:17}, (_, i) => "Продолжение примера " + i)];
        window.wordsTest = (index, start) => linesTest[index].split(" ").map((text, n) =>
            ({text, start: start + n * .4, end: start + n * .4 + .3}));
        trackModel.trackLyrics = {currentTrackId:73, isResolved:true, lyrics:linesTest.join("\\n")};
        trackModel.sonataState.position = 0;
        trackModel.sonataState.entityMeta = {id:73, title:"Вступление", isLyricsAvailable:true};
        true;
    `);
    await delay(400);
    const mini = () => run(`[...document.querySelectorAll(".appYa-mini-line")]
        .map(p => [p.textContent, p.getBoundingClientRect().y])`);
    const first = await mini();
    assert.deepEqual(first.map(row => row[0]), await run("linesTest"));
    assert.equal(await run('one(".appYa-mini-line[aria-current]")'), null);
    await run('reportIntro([], 0, 8, 8, "ru"); reportIntro(wordsTest(2, 4), 6, 8, 14, "ru")');
    await delay(100);
    assert.equal(await run("lastTrack.lyrics.lines[2].fromSec"), 10);
    assert.equal(await run("lastTrack.lyrics.untimed"), true);
    assert.deepEqual(await mini(), first, "progress and a later mark must not move the preview");
    await run('trackModel.sonataState.position = 9.9');
    await delay(350);
    assert.deepEqual(await mini(), first);
    assert.equal(await run('one(".appYa-mini-line[aria-current]")'), null);
    await capture("intro-mini");
    // Newly aligned lyrics are intentionally frozen on pause. Advance the playing clock.
    await run('trackModel.sonataState.isPlaying = true; trackModel.sonataState.position = 12');
    await delay(350);
    assert.equal(await run('one(".appYa-mini-line[aria-current]")?.textContent'), first[2][0]);
    assert.equal(await run("lastTrack.lyrics.untimed"), false);
    assert.equal(await run('one(".appYa-mini-line[aria-current]").title'), "Перейти к 0:10");
    const headerGeometry = () => run(`[...document.querySelectorAll(
        ".appYa-lyrics > div:first-child, .appYa-lyrics > div:first-child > button:last-child, .appYa-lyrics-lines"
    )].map(e => Math.round(e.getBoundingClientRect().top))`);
    const following = await headerGeometry();
    await run(`one(".appYa-mini-line[aria-current]").dispatchEvent(new KeyboardEvent("keydown",
        {key:"End",bubbles:true,cancelable:true}));true`);
    await delay(100);
    assert.equal(await run('document.activeElement === one(".appYa-mini-line:last-child")'), true);
    await run('clickTest(".appYa-mini-follow button")');
    await delay(430);
    await run(`window.rowBefore = one(".appYa-mini-line");
        window.miniList = one(".appYa-lyrics-lines");
        miniList.dispatchEvent(new WheelEvent("wheel",{deltaY:450}));
        miniList.scrollTop = 400; true`);
    const held = await run("miniList.scrollTop");
    assert.ok(held > 0);
    await run("trackModel.sonataState.position = 22");
    await delay(450);
    assert.equal(await run('one(".appYa-mini-line[aria-current]").textContent'), first[2][0]);
    assert.equal(await run('lastTrack.lyrics.lines[3].seekOnly && !lastTrack.lyrics.approximate'), true);
    assert.equal(await run("miniList.scrollTop"), held, "new time updates cannot interrupt browsing");
    assert.equal(await run('one(".appYa-mini-follow button").textContent'), "К текущей строке");
    assert.deepEqual(await headerGeometry(), following, "browsing must not move the close button or the text");
    assert.equal(await run('one(".appYa-mini-follow button").scrollWidth <= one(".appYa-mini-follow button").clientWidth'), true);
    await capture("scroll-mini");
    await run('one(".appYa-mini-line:last-child").click()');
    await delay(400);
    assert.equal(await run("trackModel.sonataState.position > 90"), true);
    assert.equal(await run('one(".appYa-mini-line[aria-current]").textContent'), first.at(-1)[0]);
    assert.equal(await run('rowBefore === one(".appYa-mini-line") && !one(".appYa-mini-follow")'), true);
    await run('document.querySelectorAll(".appYa-mini-line")[1].click()');
    await delay(350);
    assert.equal(await run('one(".appYa-mini-line[aria-current]").textContent'), first[1][0]);
    assert.equal(await run('trackModel.sonataState.position < 10 && lastTrack.lyrics.approximate'), true);
    await run("trackModel.sonataState.position = 0");
    await delay(350);
    assert.equal(await run("lastTrack.lyrics.untimed"), true);
    await run('clickTest(".appYa-lyrics-expand")');
    await delay(500);
    const geometry = () => run(`[one(".appYa-song-scroll").scrollTop,
        ...[...document.querySelectorAll(".appYa-lyric-line")].slice(0,3).map(p => p.getBoundingClientRect().y)]`);
    const before = await geometry();
    assert.equal(await run('one(".appYa-lyric-line[aria-current=true]")'), null);
    await run("trackModel.sonataState.position = 2");
    await delay(350);
    assert.deepEqual(await geometry(), before);
    await capture("intro-full");
    await run('reportIntro(wordsTest(0, 5), 0, 8, 14, "ru")');
    await delay(300);
    assert.equal(await run("lastTrack.lyrics.untimed"), false);
    assert.equal(await run('!!one(".appYa-lyric-dots[aria-current=true]")'), true);
    assert.deepEqual(await geometry(), before);
    await run("trackModel.sonataState.position = 5");
    await delay(350);
    assert.equal(await run('one(".appYa-lyric-line[aria-current=true]").textContent'), first[0][0]);
    await run('one(".appYa-lyric-line:last-child").click()');
    await delay(380);
    assert.equal(await run('one(".appYa-lyric-line[aria-current]").textContent'), first.at(-1)[0]);
    await run('one(".appYa-lyric-line").click()');
    await delay(380);
    assert.equal(await run("trackModel.sonataState.position"), 5.01);
    await run('trackModel.sonataState.isPlaying = false; appYaDesktop.analyzeLyricsAudio = async () => false; finishIntro(true); clickTest(".fixture-collapse")');
    await delay(350);
    console.log("OK: fixed preview and first-word activation in mini and fullscreen players");
}

async function verifyLyricsPriority(win, run, capture) {
    win.setContentSize(1000, 800);
    await run(`
        window.streamQueries = [];
        appYaDesktop.recognizeLyrics = async () => [];
        appYaDesktop.analyzeLyricsAudio = (request, report) => new Promise(resolve => {
            window.lastPass = request;
            window.reportWindow = report;
            window.finishWindow = resolve;
        });
        appYaDesktop.lookupLyrics = async q => {
            streamQueries.push(q);
            return q.reject ? null : { provider: "LRCLIB", estimated: true, untimed: true, reference: "candidate",
                lines: [{text:"Тестовый ответ каталога",fromSec:0},{text:"Другая запись",fromSec:30}] };
        };
        trackModel.sonataState.position = 7;
        trackModel.sonataState.entityMeta = { id: 10, title: "Test x Other (slowed)", artists: [{ name:"Test" }] };
        true;
    `);
    await delay(400);
    if (await run('one(".appYa-lyrics").hidden')) await run('clickTest(".appYa-lyrics-trigger")');
    assert.equal(await run('!!one(".appYa-show-text") && !one(".appYa-lyrics-lines") && !one(".appYa-live")'), true);
    assert.equal(await run("lastPass.verify"), false);
    await run('clickTest(".appYa-show-text")');
    assert.equal(await run('one(".appYa-lyrics-preview").textContent'), "Тестовый ответ каталога");
    assert.equal(await run('one(".appYa-mini-line[aria-current]") === null && lastTrack.lyrics.untimed'), true);
    await run('clickTest(".appYa-lyrics-edit"); true');
    await run('clickTest(".appYa-lyrics-shift button")');
    assert.equal(await run('lastTrack.lyrics.lines[1].fromSec'), 29.5);
    assert.equal(await run('lastTrack.lyrics.untimed'), true);
    await run('clickTest(".appYa-lyrics-shift button:nth-child(2)");clickTest(".appYa-lyrics-edit")');
    assert.equal(await run('lastTrack.lyrics.lines[1].fromSec'), 30);
    await run(`
        window.phrase = i => ["Проверка", "учебной", "записи", "номер", String(i), "выполнена."].map((text,j) => ({
            text, start: 1 + .35 * j, end: 1 + .35 * j + .29
        }));
        reportWindow(phrase(0), 0, 8, 8, lastPass.language);
    `);
    await delay(150);
    const expected = ["Тестовый ответ каталога", "Другая запись"];
    assert.deepEqual(await run('[...document.querySelectorAll(".appYa-mini-line")].map(p => p.textContent)'), expected);
    assert.equal(await run('one(".appYa-lyrics .au-progress").value'), 8);
    await capture("reference-mini");
    await run('clickTest(".appYa-lyrics-expand")');
    await delay(450);
    assert.equal(await run('one(".appYa-full-lyrics .au-progress").value'), 8);
    assert.equal(await run('one(".appYa-lyric-line").textContent'), expected[0]);
    assert.equal(await run('!one(".appYa-lyric-line[aria-current=true]") && !one(".appYa-lyric-line").disabled && one(".appYa-lyric-line").title.includes("примерно")'), true);
    await run('editTest("lyricsSource","reject")');
    await delay(150);
    await run('finishWindow(true)');
    await delay(250);
    assert.equal(await run('streamQueries.length === 2 && streamQueries[1].reject'), "candidate");
    assert.equal(await run("lastPass.verify"), true);
    await run('reportWindow(phrase(0), 0, 8, 8, lastPass.language, phrase(0), undefined, "ru")');
    await delay(100);
    assert.equal(await run('one(".appYa-song-status").textContent'), "Анализирую запись…");
    assert.equal(await run('!lastTrack.lyrics && !one(".appYa-mini-line") && !one(".appYa-lyric-line")'), true);
    await capture("checking-file");
    await run(`
        for (let at = 6; at <= 12; at += 6) reportWindow(phrase(at), at, 8, at+8, lastPass.language, phrase(at), undefined, "ru");
        true
    `);
    await delay(150);
    assert.equal(await run('lastTrack.lyrics.partial && document.querySelectorAll(".appYa-lyric-line").length'), 3);
    await capture("first-20s");
    await run(`
        for (let at = 18; at < 100; at += 6) {
            const len = Math.min(100-at, 8);
            reportWindow(phrase(at), at, len, at+len, lastPass.language, phrase(at), undefined, "ru");
        }
        true
    `);
    await delay(300);
    assert.deepEqual(await run('[trackModel.sonataState.isPlaying, lastTrack.lyrics.lines.length, document.querySelectorAll(".appYa-lyric-line").length]'),
        [false, 3, 3], "a paused transcript must not move while recognition continues");
    await run("trackModel.sonataState.isPlaying = true");
    await delay(400);
    assert.equal(await run('lastTrack.lyrics.partial && document.querySelectorAll(".appYa-lyric-line").length'), 17);
    await run('finishWindow(true)');
    await delay(200);
    assert.equal(await run('lastTrack.lyrics.generated && lastTrack.lyrics.lines.length'), 17);
    assert.equal(await run('document.querySelectorAll(".appYa-lyric-line").length'), 17);
    assert.equal(await run('one(".appYa-live")'), null);
    await run(`
        trackModel.sonataState.isPlaying = false;
        appYaDesktop.importLyrics = async () => ({provider: "Мой LRC", imported: true, lines: [
            {text:"Локальный пример", fromSec:1}, {text:"Вторая метка", fromSec:42},
        ]});
        editTest("lyricsSource","file");
    `);
    await delay(200);
    assert.equal(await run("lastTrack.lyrics.provider"), "Мой LRC");
    assert.equal(await run('one(".appYa-lyric-line[aria-current=true]").textContent'), "Локальный пример");
    assert.equal(await run('one(".appYa-full-lyrics .au-progress")'), null);
    assert.equal(await run('one(".appYa-full-edit").offsetTop === one(".appYa-full-lyrics .appYa-sources").offsetTop'), true);
    await capture("import-lrc");
    await run('editTest("lyricsSource","paste")');
    await delay(80);
    assert.equal(await run('one(".appYa-paste-lyrics").matches(":modal") && document.activeElement.tagName'), "TEXTAREA");
    await run('window.fillLyrics = text => { const area = one(".appYa-paste-lyrics textarea"); area.value = text; ' +
        'area.dispatchEvent(new Event("input", {bubbles:true})); }; appYaDesktop.importLyrics = async () => false; ' +
        'fillLyrics("Некорректный пример");');
    await run('clickTest(".appYa-paste-lyrics [type=submit]")');
    await delay(50);
    assert.equal(await run('!!one(".appYa-paste-lyrics [role=alert]") && lastTrack.lyrics.provider'), "Мой LRC");
    await run('appYaDesktop.importLyrics = async (q, text) => ({provider:"Мой LRC",imported:true, ' +
        'lines:[{text:text.slice(7),fromSec:1}]}); fillLyrics("[00:01]Строка для проверки");');
    await run('clickTest(".appYa-paste-lyrics [type=submit]")');
    await delay(150);
    assert.equal(await run('!one(".appYa-paste-lyrics") && one(".appYa-lyric-line").textContent'), "Строка для проверки");
    await run('clickTest(".fixture-collapse")');
    console.log("OK: guarded preview, immutable catalog, partial words at 20 s, final verification and local LRC");
}

async function verifyWaveDialog(win, run, capture) {
    win.setContentSize(1391, 512);
    await run(`
        // Start a separate catalog match so the dialog exercises reference
        // words with timing in progress, independent of the earlier import.
        trackModel.sonataState.entityMeta = { id: 13, title: "Учебная запись", artists: [{name:"Студия"}] };
        trackModel.sonataState.position = 7;
        trackModel.sonataState.isPlaying = true;
        appYaDesktop.lookupLyrics = async () => ({provider:"TxTsong.ru", estimated:true, exactCredits:true, untimed:true,
            lines: Array.from({length:8}, (_,i) => ({text:"Проверка номер " + i + ".", fromSec: i < 7 ? i : 30}))});
        appYaDesktop.analyzeLyricsAudio = (request, report) => new Promise(resolve => {
            // Only hold the Wave fixture. The subsequent catalog audit shares
            // this queue and must release it for the native text test.
            if (request.id !== "13") return resolve(false);
            if (request.verify) throw Error("unexpected verification");
            report(Array.from({ length:7 }, (_,i) => ["Проверка", "номер", i+"."].map((text,j) =>
                ({text,start:i + .2*j, end:i + .2*j + .17}))).flat(),0,8,8,"ru");
            window.finishWave = resolve;
        });
        bar.className = "VibePlayerBar_root__test";
        meta.className = "VibePlayerBar_progress__test";
        const waveStyle = document.createElement('style');
        waveStyle.textContent = [
            'body { overflow-wrap: anywhere; }',
            '.VibePlayerBar_root__test{position:fixed;inset:0;display:grid;align-content:center;justify-items:center;gap:15px;',
            'color:white;background:radial-gradient(ellipse at 29% 30%,#5746ff,transparent 58%),linear-gradient(45deg,#060718,#0f00b5)}',
            '.AlbumCover_coverContainer__test,.AlbumCover_coverContainer__test img{width:200px;height:200px;border-radius:20px}',
            '.VibePlayerBar_progress__test{display:grid;place-items:center;min-width:380px;color:white;font-size:20px;',
            'padding:14px;background:#ffffff1a;border-radius:48px;font-weight:650}',
            '.VibePlayerBar_root__test>nav button{width:46px;height:46px;border-radius:50%;border:0;background:#ffffff21;color:white;font-size:20px;margin:6px}',
        ].join('');
        document.head.append(waveStyle);
        const picture = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">' +
            '<defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#16174f"/><stop offset=".58" stop-color="#8d75ff"/>' +
            '<stop offset=".95" stop-color="#93d5ff"/></linearGradient></defs><rect width="300" height="300" fill="url(#sky)"/>' +
            '<circle fill="#fff2cb" cx="184" cy="122" r="52"/><path fill="#423797" d="M0 164 62 110 164 173 256 124 300 140V300H0Z"/>' +
            '<path fill="#23225a" d="M0 185 72 146 169 214 300 154V300H0Z"/><path fill="#111332" d="M0 214 153 261 300 197V300H0Z"/></svg>';
        window.waveArt = document.createElement("div");
        waveArt.className = "AlbumCover_coverContainer__test appya-vibe-cover-container";
        waveArt.innerHTML = '<a class="AlbumCover_link__test"><img alt=""></a>' +
            '<button type="button" class="appya-vibe-cover-fullscreen" data-appya-vibe-action="fullscreen">⤢</button>';
        waveArt.querySelector("img").src = "data:image/svg+xml," + encodeURIComponent(picture);
        bar.prepend(waveArt);
        meta.textContent = trackModel.sonataState.entityMeta.title;
        const nativeNav = document.createElement("nav");
        nativeNav.innerHTML = '<button data-test-id="PREVIOUS_TRACK_BUTTON">⏮</button><button data-test-id="PLAY_BUTTON">▶</button>' +
            '<button data-test-id="NEXT_TRACK_BUTTON">⏭</button>';
        bar.append(nativeNav);
        const extra = document.createElement("div");
        extra.hidden = true;
        extra.innerHTML = '<button data-appya-download="vibe-player"></button><button data-test-id="LIKE_BUTTON"></button>' +
            '<button data-test-id="SHUFFLE_BUTTON" aria-pressed="false"></button><button data-test-id="REPEAT_BUTTON_REPEAT_ONE"></button>' +
            '<button data-test-id="VIBE_CONTEXT_MENU_BUTTON"></button>';
        window.coverActions = [];
        // The Wave toolbar reparents the download button beside the menu.
        for (const button of extra.children) button.onclick = () => {
            coverActions.push(button.dataset.testId || "download");
            if (button.dataset.appyaDownload) button.setAttribute("aria-busy","true");
        };
        full.showPlayQueue = () => coverActions.push(one("dialog[open]") ? "obscured" : "queue");
        bar.prepend(extra);
        nativeNav.children[1].onclick = e => {
            const st = trackModel.sonataState;
            st.isPlaying = !st.isPlaying;
            e.target.dataset.testId = st.isPlaying ? "PAUSE_BUTTON" : "PLAY_BUTTON";
        };
        nativeNav.lastChild.onclick = () => {
            full.syncLyrics = {currentTrackId:"11",isResolved:true,lines:[
                {text:"Բարև ձեզ։",fromSec:0},{text:"Երևան",fromSec:5},{text:"Արև և ջուր",fromSec:9}
            ]};
            appYaDesktop.lookupLyrics = async () => { throw Error("native lyrics need no external search"); };
            trackModel.sonataState.entityMeta = {id:11,title:"Երևան",isSyncLyricsAvailable:true,artists:[{name:"Студия"}]};
        };
        nativeNav.firstChild.onclick = () => {
            trackModel.sonataState.entityMeta = {id:12,title:"Линии",artists:[{name:"Студия"}]};
            appYaDesktop.lookupLyrics = async () => ({provider:"LRCLIB",estimated:false,lines:[
                {text:"Первая строка",fromSec:0},{text:"Вторая строка",fromSec:6}
            ]});
        };
        true;
    `);
    await delay(470);
    // Publish the alignment while playing, then open on the paused snapshot.
    await run("trackModel.sonataState.isPlaying = false");
    const anchor = () => run(`(() => {
        const button = one(".appya-vibe-cover-lyrics")?.getBoundingClientRect();
        const art = waveArt.getBoundingClientRect();
        return [document.querySelectorAll(".appya-vibe-cover-lyrics").length,
            button?.left-art.left,button?.top-art.top,button?.width,!!one(".appya-vibe-cover-fullscreen"),
            one(".appYa-lyrics").hidden, !one(".appYa-lyrics-trigger")];
    })()`);
    const expected = [1,12,12,36,true,true,true];
    assert.deepEqual(await anchor(), expected);
    const coverState = async (over) => {
        const x = over ? await run("Math.round(waveArt.getBoundingClientRect().x + 100)") : 4;
        const y = over ? await run("Math.round(waveArt.getBoundingClientRect().y + 100)") : 4;
        win.webContents.sendInputEvent({ type: "mouseMove", x, y });
        await delay(240);
        const state = await run(`(() => {
            const style = getComputedStyle(one(".appya-vibe-cover-lyrics"));
            const box = one(".appya-vibe-cover-lyrics").getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + 18, box.y + 18);
            return [!!hit?.closest(".appya-vibe-cover-lyrics"), Number(style.opacity), style.pointerEvents];
        })()`);
        assert.deepEqual(state, [over, over ? 1 : 0, over ? "auto" : "none"]);
    };
    await coverState(false);
    await capture("vibe-cover-rest");
    await coverState(true);
    await capture("vibe-cover");
    await coverState(false);
    const checkTools = async action => {
        const overflow = await run(`(async () => {
            ${action}
            await new Promise(requestAnimationFrame);
            const tools = one(".appYa-song-tools");
            if (!tools && matchMedia("(prefers-reduced-motion: reduce)").matches) return [];
            const motion = tools.getAnimations()[0];
            if (!motion) return [tools.scrollHeight - tools.clientHeight];
            const time = motion.currentTime;
            const result = [0, .5, .9].map(fraction => {
                motion.currentTime = motion.effect.getTiming().duration * fraction;
                return tools.scrollHeight - tools.clientHeight;
            });
            motion.currentTime = time;
            return result;
        })()`);
        assert.ok(overflow.every(px => px === 0), "toolbar overflow during motion (px): " + overflow);
    };
    await checkTools('clickTest(".appya-vibe-cover-lyrics")');
    assert.deepEqual(await run(`(() => {
        for (const name of ["download", "download", "like", "shuffle", "repeat"])
            clickTest("dialog [data-control=" + name + "]");
        return [...coverActions, one("dialog [data-control=repeat]").getAttribute("aria-pressed"),
            one("dialog [data-control=repeat] small").textContent, !!one("dialog[open]")];
    })()`), ["download", "LIKE_BUTTON", "SHUFFLE_BUTTON", "REPEAT_BUTTON_REPEAT_ONE", "true", "1", true]);
    await run('one("[data-appya-download=vibe-player]").setAttribute("aria-busy","false")');
    assert.deepEqual(await run(`(() => {
        const modal = one("dialog.appYa-lyrics-dialog[open]");
        const fold = modal.querySelector("header button");
        const toggle = modal.querySelector("[data-control=toggle]");
        const before = trackModel.sonataState.isPlaying;
        const key = (el, type, repeat = false) => !el.dispatchEvent(new KeyboardEvent(type, {
            code: "Space", key: " ", repeat, bubbles: true, cancelable: true,
        }));
        const neutral = document.activeElement !== fold;
        fold.focus();
        const down = key(fold, "keydown");
        const repeated = key(fold, "keydown", true);
        const up = key(fold, "keyup");
        const played = trackModel.sonataState.isPlaying !== before && !modal.hasAttribute("data-closing");
        const pointer = !toggle.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
        const idle = document.activeElement !== toggle && document.activeElement !== fold;
        key(toggle, "keydown");
        key(toggle, "keyup");
        const editor = document.createElement("textarea");
        modal.append(editor);
        const typing = !key(editor, "keydown") && !key(editor, "keyup");
        editor.remove();
        return [neutral, down, repeated, up, played, pointer, idle, typing, before === trackModel.sonataState.isPlaying];
    })()`), Array(9).fill(true), "Space only toggles playback, input and pointer focus are independent");
    const check = () => run(`(() => {
        const modal = one("dialog.appYa-lyrics-dialog[open]");
        const line = modal?.querySelector(".appYa-lyric-line[aria-current=true]");
        const area = modal?.querySelector(".appYa-song-scroll")?.getBoundingClientRect();
        const rect = line?.getBoundingClientRect();
        const fits = [...(modal?.querySelectorAll(".appYa-song-tools, .appYa-song-layout, .appYa-song-player") || [])]
            .every(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1);
        const bounds = modal?.getBoundingClientRect();
        return {
            fills: bounds?.x === 0 && bounds?.y === 0 && bounds?.width === innerWidth && bounds?.height === innerHeight,
            open: modal?.matches(":modal"), fits,
            centered: Math.abs(rect?.top + rect?.height/2 - area?.top - area?.height/2) <= 1.5 &&
                Math.abs(area?.left + area?.width/2 - (innerWidth > 700 && innerHeight > 410 ? .75 : .5)*innerWidth) <= 1,
            text: line?.textContent,
            progress: modal?.querySelector("progress")?.value,
            language: modal?.querySelector(".appYa-vocal button")?.value,
        };
    })()`);
    for (const [width, height] of [[1920,1000],[1391,512],[780,740],[460,705]]) {
        win.setContentSize(width,height);
        await delay(460);
        await capture("vibe-lyrics-" + width);
        if (width === 780) {
            const point = await run(`(() => {
                const rect = one("dialog [data-control=download]").getBoundingClientRect();
                return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
            })()`);
            win.webContents.sendInputEvent({ type: "mouseMove", ...point });
            await delay(250);
            assert.equal(await run('getComputedStyle(one(".appYa-song-shortcuts")).opacity'), "1");
            assert.equal(await run(`document.elementFromPoint(${point.x},${point.y}).closest("button")?.dataset.control`), "download");
            await capture("vibe-lyrics-actions");
            win.webContents.sendInputEvent({ type: "mouseMove", x: 4, y: 4 });
        }
        assert.deepEqual(await check(), {
            fills:true, open:true, fits:true, centered:true, text:"Проверка номер 6.", progress:8, language:"auto",
        });
        if (width === 460 || width === 1391) {
            assert.equal(await run(`(() => {
                const tools = one(".appYa-song-tools");
                const first = tools.querySelector(".appYa-vocal").getBoundingClientRect();
                const last = tools.querySelector(".appYa-lyrics-edit").getBoundingClientRect();
                return Math.abs(first.left + last.right - innerWidth) < 3 &&
                    Math.abs(first.top - last.top) < 2 &&
                    [...tools.querySelectorAll(".appYa-choice span")].every(node => node.scrollWidth <= node.clientWidth + 1);
            })()`), true, "centered controls and visible labels");
            await run('clickTest(".appYa-song-tools .appYa-vocal button")');
            await delay(60);
            assert.equal(await run(`(() => {
                const menu = one(".appYa-choice-popup");
                const rect = menu.getBoundingClientRect();
                return menu.matches(":popover-open") && rect.top > 0 && rect.right < innerWidth && rect.bottom < innerHeight;
            })()`), true);
            await capture("languages-" + width);
            await run('one(".appYa-choice-search input").dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true}))');
            await run('editTest("lyricsSource","paste")');
            await delay(100);
            assert.equal(await run('one(".appYa-paste-lyrics").matches(":modal") && ' +
                'one(".appYa-paste-lyrics").scrollHeight <= one(".appYa-paste-lyrics").clientHeight'), true);
            await capture("paste-" + width);
            await run('one(".appYa-paste-lyrics").requestClose()');
            await delay(80);
            assert.equal((await check()).open, true);
            assert.equal(await run('!!one(".appYa-paste-lyrics")'), false);
        }
    }
    await run(`
        window.currentDialog = one("dialog.appYa-lyrics-dialog");
        Object.defineProperty(document,"hidden",{value:true,configurable:true});
        document.dispatchEvent(new Event("visibilitychange"));
        trackModel.sonataState.position = 2.4;
        true;
    `);
    await delay(350);
    await run('delete document.hidden;document.dispatchEvent(new Event("visibilitychange"));true');
    await delay(400);
    assert.equal(await run('currentDialog === one("dialog.appYa-lyrics-dialog[open]")'), true);
    assert.equal((await check()).text, "Проверка номер 2.");
    await run('trackModel.sonataState.position = 7');
    await run('clickTest("dialog [data-control=toggle]")');
    await delay(350);
    assert.equal(await run('trackModel.sonataState.isPlaying && one("dialog [data-control=toggle]").title'), "Пауза");
    await run('clickTest("dialog [data-control=toggle]"); clickTest("dialog [data-control=next]")');
    await delay(400);
    await run("finishWave(true)");
    assert.equal((await check()).text,"ԵրևանЕреван");
    assert.equal(await run('one("dialog .appYa-song-title strong").textContent'),"Երևան");
    await run('clickTest("dialog .appYa-toggle-reading")');
    assert.equal((await check()).text,"Երևան");
    win.setContentSize(1391,760);
    await run('clickTest("dialog [data-control=previous]")');
    await delay(410);
    assert.equal((await check()).text,"Вторая строка");
    await run('const seek = one("dialog input[type=range]"); seek.value="1"; seek.dispatchEvent(new Event("change")); true');
    await delay(320);
    assert.equal((await check()).text,"Первая строка");
    const reduced = await run('matchMedia("(prefers-reduced-motion: reduce)").matches');
    await checkTools('one("dialog.appYa-lyrics-dialog").requestClose()');
    if (!reduced) {
        await delay(75);
        assert.equal(await run('currentDialog.open && currentDialog.hasAttribute("data-closing")'), true);
        await capture("vibe-closing");
    }
    await delay(360);
    assert.equal(await run('!one("dialog[open]") && document.activeElement !== one(".appya-vibe-cover-lyrics")'), true,
        "closing a pointer-opened dialog does not focus a button");
    for (const [key, expectedAction] of [["playlist", "queue"], ["more", "VIBE_CONTEXT_MENU_BUTTON"]]) {
        await run('clickTest(".appya-vibe-cover-lyrics")');
        await delay(420);
        await run('clickTest("dialog [data-control=' + key + ']")');
        await delay(420);
        assert.deepEqual(await run('[!!one("dialog[open]"),coverActions.at(-1)]'), [false,expectedAction]);
    }
    await run('delete full.showPlayQueue; true');
    if (!reduced) {
        await run('clickTest(".appya-vibe-cover-lyrics")');
        await delay(90);
        await run('clickTest(".appYa-lyrics-dialog > header button")');
        await delay(390);
        assert.equal(await run('!one("dialog[open]")'), true, "an early close reverses the opening motion");
    }
    await run(`const copy = waveArt.cloneNode(true); copy.querySelector(".appya-vibe-cover-lyrics")?.remove();
        waveArt.replaceWith(copy); window.waveArt = copy; true;`);
    await delay(400);
    assert.deepEqual(await anchor(), expected, "reattach the trigger to the new Wave cover");
    await run('waveArt.remove(); bar.className=""; meta.className="PlayerBarDesktopWithBackgroundProgressBar_meta__test"; full.showFullscreenPlayerModal=()=>{}; true');
    await delay(420);
    await run('clickTest(".appYa-lyrics-trigger");clickTest(".appYa-lyrics-expand")');
    await delay(1250);
    assert.equal((await check()).text,"Первая строка", "fallback if native modal never mounts");
    await run('clickTest(".appYa-lyrics-dialog > header button")');
    await delay(400);
    assert.equal(await run('!one("dialog[open]")'), true);
    console.log("OK: Wave cover, responsive lyrics modal, Space, click focus, typing, controls, native Armenian, remount and fallback");
}

async function verifyWallpaperInput(player, run, song) {
    await delay(120);
    const { id } = song;
    const area = player.area();
    assert.ok(area?.id === id && area.height > 0);
    const browse = () => player.read('document.querySelector("#lyrics").hasAttribute("data-browsing")');
    const height = () => player.read('document.querySelector("#lyrics-history").scrollTop');
    const now = await player.read(`(() => {
        const box = document.querySelector("#lyrics").getBoundingClientRect();
        const current = document.querySelector("#lyric-strip [data-line='1']").getBoundingClientRect();
        return (current.top + current.height / 2 - box.top) / box.height;
    })()`);
    player.gesture(id, 0, now);
    await delay(100);
    assert.deepEqual(player.seeks.shift(), { id, index: 1 }, "direct click while following");
    const tap = async index => {
        const ratio = await player.read(`(() => {
            const box = document.querySelector("#lyrics").getBoundingClientRect();
            const row = document.querySelector("#lyrics-history [data-line='${index}']").getBoundingClientRect();
            const bottom = document.querySelector("#lyrics-back").getBoundingClientRect().bottom;
            return (row.top + row.height / 2 - box.top) / (bottom - box.top);
        })()`);
        assert.ok(ratio > 0 && ratio < 1);
        player.gesture(id, 0, ratio);
        await delay(100);
        const jump = player.seeks.shift();
        assert.deepEqual(jump, { id, index });
        await run("seekFromDesktop(" + JSON.stringify(jump) + ")");
        await delay(140);
        assert.equal(await run("trackModel.sonataState.position"), song.lines[index].fromSec + .01);
        assert.equal(await run('one(".appYa-mini-line[aria-current]").textContent'), song.lines[index].text);
        assert.equal(await browse(), false);
    };
    player.gesture("old-song", -120, .4);
    assert.equal(await browse(), false);
    player.gesture(id, -720, .4);
    await delay(200);
    assert.equal(await browse(), true);
    assert.ok(await height() > 0);
    assert.equal(await player.read('document.getElementById("lyrics-history").childElementCount'), song.lines.length);
    const offset = await height();
    player.draw(19, false, { ...song, position: 19 });
    await delay(120);
    assert.equal(await height(), offset);
    await tap(song.lines.length - 1);
    player.draw(90, false, { ...song, position: 90 });
    player.gesture(id, 720, .5);
    await delay(200);
    assert.equal(await height(), 0);
    await tap(0);
    player.gesture(id, -120, .4);
    await delay(180);
    player.gesture(id, 0, .98);
    await delay(100);
    assert.equal(await browse(), false);
    assert.equal(player.seeks.length, 0);
    await run('seekFromDesktop({id:"stale-song",index:6}); seekFromDesktop({id:"8",index:999}); true');
    assert.equal(await run("trackModel.sonataState.position"), .01);
    player.settings(false, { interactiveLyrics: false });
    player.draw(2, false, { ...song, position: 2 });
    await delay(100);
    assert.equal(player.area(), null);
    player.gesture(id, -120, .4);
    assert.equal(await browse(), false);
    player.settings(false, { interactiveLyrics: true });
    await run("trackModel.sonataState.position = 2");
    await delay(350);
    console.log("OK: desktop lyric browsing, two-way seek, stale events, follow button and per-display opt-out");
}

async function verifyNativeWallpaper(run, player) {
    await run(`
        window.nativeCalls = [];
        appYaDesktop.lookupLyrics = async () => { nativeCalls.push("external"); };
        appYaDesktop.recognizeLyrics = async () => { nativeCalls.push("recognition"); };
        appYaDesktop.analyzeLyricsAudio = async () => { nativeCalls.push("file"); };
        trackModel.trackLyrics = { getLyrics() { nativeCalls.push("plain"); } };
        trackModel.fullscreenPlayer.syncLyrics = {
            async getData(id) {
                nativeCalls.push(id);
                this.isLoading = true;
                await new Promise(resolve => setTimeout(resolve, 35));
                this.currentTrackId = String(id);
                this.isLoading = false;
                this.isResolved = true;
                this.lines = [
                    {text:"Вступительная фраза",fromSec:2},
                    {text:"Фраза на экране",fromSec:86.7},
                    {text:"Следующая фраза",fromSec:89},
                ];
            }
        };
        Object.assign(trackModel.sonataState, { isPlaying:false, duration:189, position:87,
            entityMeta: { id:91, title:"Проверка обоев", artists:[{name:"Студия"}],
                isLyricsAvailable:true, isSyncLyricsAvailable:true } });
        document.dispatchEvent(new Event("visibilitychange"));
        true;
    `);
    await delay(460);
    assert.deepEqual(await run("nativeCalls"), [91]);
    assert.equal(await run('one(".appYa-lyrics-trigger") === null'), true);
    const snapshot = require("../mod/wallpaper.js").normalizeUpdate(await run("lastTrack"));
    assert.equal(snapshot.id, "91");
    assert.equal(snapshot.position, 87);
    assert.equal(snapshot.lines[1].text, "Фраза на экране");
    player.settings(false);
    player.draw(snapshot.position, false, snapshot);
    const visibleText = selector => player.read(`(() => {
        const line = document.querySelector(${JSON.stringify(selector)});
        if (!line?.checkVisibility({ opacityProperty:true, visibilityProperty:true })) return null;
        const r = line.getBoundingClientRect();
        const box = document.querySelector("#lyrics").getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > Math.max(0, box.top) &&
            r.top < Math.min(innerHeight, box.bottom) && r.left < innerWidth && r.right > 0 ? line.textContent : null;
    })()`);
    const active = () => visibleText("#lyrics .active");
    await delay(350);
    assert.equal(await active(), "Фраза на экране");
    savePreview("native-wallpaper", await player.capture());
    player.draw(89.1, false, { ...snapshot, position:89.1 });
    await delay(350);
    assert.equal(await active(), "Следующая фраза");
    console.log("OK: native lyrics at 1:27 and 1:29 on the wallpaper without opening search or analyzing audio");
    await run(`
        nativeCalls.length = 0;
        trackModel.trackLyrics = {
            async getLyrics(id) {
                nativeCalls.push(id);
                this.currentTrackId = id;
                this.isLoading = true;
                await new Promise(resolve => setTimeout(resolve, 35));
                this.lyrics = linesTest.join("\\n");
                this.isResolved = true;
                this.isLoading = false;
            }
        };
        appYaDesktop.analyzeLyricsAudio = (_request, report) => new Promise(resolve => {
            nativeCalls.push("timing");
            window.reportPlain = report;
            window.finishPlain = resolve;
        });
        Object.assign(trackModel.sonataState, { position:12, duration:100,
            entityMeta: { id:92, title:"Проверка обычного текста", artists:[{name:"Студия"}],
                isLyricsAvailable:true } });
        true;
    `);
    await delay(470);
    const plain = require("../mod/wallpaper.js").normalizeUpdate(await run("lastTrack"));
    assert.deepEqual(await run("nativeCalls"), [92, "timing"]);
    assert.equal(plain.lyricsProvider, "Яндекс Музыка");
    assert.equal(plain.untimed, true);
    assert.deepEqual(plain.lines.map(row => row.text), await run("linesTest"));
    player.draw(12, false, plain);
    await delay(350);
    assert.equal(await visibleText('#lyrics [data-line="0"]'), plain.lines[0].text);
    await run('reportPlain(wordsTest(2, 4), 6, 8, 14, "ru"); finishPlain(false)');
    await delay(300);
    assert.equal(await run("lastTrack.lyrics.untimed"), true, "paused wallpaper keeps the preview");
    await run("trackModel.sonataState.isPlaying = true");
    await delay(400);
    const aligned = require("../mod/wallpaper.js").normalizeUpdate(await run("lastTrack"));
    player.draw(12, false, aligned);
    await delay(350);
    assert.equal(await active(), plain.lines[2].text);
    assert.deepEqual(await run("nativeCalls"), [92, "timing"]);
    console.log("OK: plain native text immediately visible, then highlighted on the wallpaper without an external lookup");
}

async function verifySettings(bundle, player, clock) {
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
    wc.on("console-message", event => {
        if (event.level === "error") errors.push(event.message + " (line " + event.lineNumber + ")");
    });
    const run = script => wc.executeJavaScript(script).catch(error => {
        console.error("Settings scenario failed at", script.slice(0, 130));
        throw error;
    });
    const capture = async name => savePreview(name, await wc.capturePage());
    const page = '<meta charset="utf-8"><style>body{background:#242426;font:16px Segoe UI}</style>' +
        '<header class="HeaderDesktop_userControls__test" style="height:48px"></header>';
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
    await wc.insertCSS(fs.readFileSync(path.join(bundle, "styles.css"), "utf8"));
    await run(`
        window.screens = ${JSON.stringify(screens)};
        window.saved = { wallpaper:true, wallpaperScreens:screens, audioQuality:"lossless", coverQuality:"400" };
        window.trackModel = { isRootModel: true, fullscreenPlayer: { isOpened: false }, sonataState: { isPlaying: false, position: 11,
            duration: 100, entityMeta: { id: 8, title: "Тест", artists: [{ name: "Студия" }] } } };
        const bar = document.createElement("section");
        bar.setAttribute("aria-label", "Плеер");
        const meta = bar.appendChild(document.createElement("div"));
        meta.className = "PlayerBarDesktopWithBackgroundProgressBar_meta__test";
        const controller = { state: { queueState: {} }, async setProgress(value) { trackModel.sonataState.position = value; } };
        bar.__reactFiber$test = { memoizedProps: { value: trackModel }, return: { memoizedProps: {value:controller} } };
        document.body.appendChild(bar);
        window.lookups = 0;
        window.appYaDesktop = {
            lookupLyrics: async () => {
                lookups++;
                return { provider: "LRCLIB", estimated: false, lines: Array.from({ length: 10 },
                    (_, i) => ({ text: "Тестовая строка " + i, fromSec: i * 10 })) };
            },
            sendWallpaper: data => { if (data?.title) window.lastTrack = data; },
            onWallpaperSeek(callback) { window.seekFromDesktop = callback; },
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
                if (one(".appya-settings-page").dispatchEvent(ev)) throw Error("Unhandled side button");
            }
        };
        window.editTest = async (key, value) => {
            const node = [...document.querySelectorAll('[name="' + key + '"]')].find(el => el.getClientRects().length);
            if (node?.classList.contains("appYa-choice")) {
                node.click();
                await Promise.resolve();
                const option = [...document.querySelectorAll(".appYa-choice-popup [role=option]")].find(el => el.dataset.value === value);
                if (!option) throw Error("Missing choice " + value);
                option.click();
                return;
            }
            if(node.type === "checkbox") node.checked=value; else node.value=value;
            node.dispatchEvent(new Event("change",{bubbles:true}));
        };
        true;
    `);
    await run(fs.readFileSync(path.join(bundle, "renderer.js"), "utf8") + "\n;true");
    // Measure the three-second preview from mount. Navigating the settings
    // and capturing multiple windows can itself take longer on a busy PC.
    await delay(1100);
    assert.equal(await run('one(".appYa-lyrics").hidden'), false);
    await run('clickTest(".appYa-settings-trigger")');
    await delay(260);
    await capture("general");
    assert.equal(await run('!!one(".appya-page-head h1") && !one(".appya-page-head button")'), true);
    assert.equal(await run('one("#appya-lyrics-mode").value'), "accurate");
    for (const mode of ["fast", "accurate"]) {
        await run(`(() => { const select = one("#appya-lyrics-mode");
            select.value = "${mode}"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        assert.equal(await run("saved.lyricsMode"), mode);
    }
    for (const enabled of [false, true]) {
        await run('clickTest("#appya-asr-model")');
        assert.equal(await run('saved.lyricsAnalysis'), enabled);
        assert.equal(await run('one("#appya-lyrics-mode").disabled'), !enabled);
    }
    await run(`
        window.scrollStyle = el => {
            const thumb = getComputedStyle(el, "::-webkit-scrollbar-thumb");
            return [getComputedStyle(el, "::-webkit-scrollbar").width, thumb.backgroundColor,
                thumb.borderLeftWidth, getComputedStyle(el, "::-webkit-scrollbar-button").display];
        };
        true;
    `);
    const scrollbar = ["12px", "rgb(255, 204, 0)", "4px", "none"];
    assert.deepEqual(await run('scrollStyle(one(".appYa-settings-content"))'), scrollbar);
    assert.notDeepEqual(await run('scrollStyle(document.body)'), scrollbar);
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
        await capture("wallpaper-" + width);
        const overflow = await run('[".appYa-settings-content",".appYa-wallpaper-panel",".appYa-tabs"].map(sel => one(sel).scrollWidth - one(sel).clientWidth)');
        assert.deepEqual(overflow, [0,0,0]);
    }
    await run('mouseTest(3);step(-1)');
    assert.equal(await run('one("[name=view]").value'), "player");
    for (const value of [false, true]) {
        await run('editTest("interactiveLyrics",' + value + ')');
        assert.equal(await run('saved.wallpaperScreens.find(s => s.view === "player").interactiveLyrics'), value);
    }
    await run('mouseTest(3)');
    assert.equal(await run('one("#appya-downloads").hidden'), false);
    await run('mouseTest(4);mouseTest(4)');
    assert.equal(await run('one("[name=clockPosition]").value'), "below");
    assert.equal(await run('one("[name=clockWeight]").value'), "300");
    await run('one(".appya-settings-page").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
    await delay(350);
    assert.equal(await run('step === null && one(".appya-settings-page") === null'), true);
    assert.equal(await run("lookups"), 1);
    const external = require("../mod/wallpaper.js").normalizeUpdate(await run("lastTrack"));
    assert.equal(external.lyricsProvider, "LRCLIB");
    await delay(2400);
    assert.equal(await run('one(".appYa-lyrics").hidden'), true);
    const buttonCount = () => run('document.querySelectorAll(".appYa-lyrics-trigger").length');
    assert.equal(await run('one(".appYa-lyrics-trigger").parentElement === meta'), true);
    // The Wave shares the player's accessible name. Simulate a React remount
    // and reuse of the previous control container, without changing tracks.
    await run('bar.className = "VibePlayerBar_root__test"; meta.className = "VibePlayerBar_progress__test"');
    await delay(400);
    assert.equal(await buttonCount(), 0, "no floating lyrics icon on the Wave");
    await run('bar.remove()');
    await delay(400);
    assert.equal(await buttonCount(), 0, "no fallback on the document body");
    await run('bar.className = "FullscreenPlayer_root__test"; meta.className = "FullscreenPlayerDesktopControls_root__test"; document.body.append(bar)');
    await delay(400);
    assert.equal(await buttonCount(), 0, "no extra icon in the fullscreen player");
    await run('bar.className = "VideoPlayerBarDesktop_root__test"; meta.className = "VideoPlayerBarDesktop_meta__test"');
    await delay(400);
    assert.equal(await buttonCount(), 0, "no icon on the video bar");
    await run('bar.className = "PlayerBarDesktop_root__test"; meta.className = "other PlayerBarDesktop_meta__test"');
    await delay(400);
    assert.equal(await buttonCount(), 1);
    assert.equal(await run('one(".appYa-lyrics-trigger").parentElement === meta'), true);
    await run(`(() => {
        const button = meta.querySelector('[data-appya-download="player"]');
        button.style.color = "black";
        window.arrow = button.querySelector(".yyidl-download-icon");
    })()`);
    assert.equal(await run('arrow.closest("button").nextElementSibling === one(".appYa-lyrics-trigger")'), true);
    assert.equal(await buttonCount(), 1);
    console.log("OK: lyrics icon only in the mini player, next to download after remount");
    assert.equal(await run('getComputedStyle(arrow).color === getComputedStyle(one(".appYa-lyrics-trigger")).color'), true);
    for (const state of ["success","error"]) {
        await run('arrow.closest("button").dataset.state = "' + state + '"');
        assert.equal(await run('getComputedStyle(arrow).color === getComputedStyle(one(".appYa-lyrics-trigger")).color'), false);
    }
    await run('clickTest(".appYa-lyrics-trigger")');
    assert.equal(await run('one(".appYa-lyrics").dataset.mode'), "full");
    for (const pos of [11, 57, 2]) {
        await run("trackModel.sonataState.position = " + pos);
        await delay(340);
        const text = await run('one(".appYa-mini-line[aria-current]").textContent');
        assert.equal(text, "Тестовая строка " + Math.floor(pos / 10));
        if (player) {
            player.settings(false);
            player.draw(pos, false, { ...external, position: pos });
            assert.equal(await player.read('document.querySelector("#lyrics .active").textContent'), text);
            assert.equal(await player.read('document.querySelector("#lyrics-credit").textContent'), "LRCLIB");
        }
    }
    await verifyWallpaperInput(player, run, external);
    await delay(2000);
    assert.equal(await run('one(".appYa-lyrics").hidden'), false);
    await run('one(".appYa-lyrics-trigger").remove()');
    await delay(350);
    assert.equal(await run('document.querySelectorAll(".appYa-lyrics-trigger").length'), 1);
    await verifyFullscreen(win, run, capture);
    await verifyArmenian(win, run, capture, player);
    await verifyFollowing(win, run, capture);
    assert.equal(await run('one(".appYa-lyrics") === null && one(".appYa-lyrics-trigger") === null'), true);
    assert.equal(await run("lookups"), 1);
    const scrollTest = await run(`(async () => {
        const show = appYaCreateLyricsPanel(document);
        const t = { id:"test-lyrics", duration:90, playing:true, speed:1 };
        const lyrics = { provider:"LRCLIB", estimated:true, lines:Array.from({length:45}, (_,i) =>
            ({text:"Строка "+i,fromSec:i*2})) };
        const timing = appYaLyricTiming.createTiming(t,lyrics);
        timing.mark(1, 2);
        const live = { listening:true, checked:19 };
        const draw = (position,seek=false) => show({...t,position,seek}, lyrics, timing, ()=>{}, null, null, null, live);
        draw(3.9);
        clickTest(".appYa-lyrics-trigger");
        await Promise.resolve();
        const firstNode = one(".appYa-mini-line");
        draw(4.01);
        await Promise.resolve();
        const stable = firstNode === one(".appYa-mini-line") && document.querySelectorAll(".appYa-mini-line").length === 45;
        draw(1.95,true);
        await Promise.resolve();
        const reset = firstNode === one(".appYa-mini-line[aria-current]") && firstNode.textContent==="Строка 0";
        const status = one(".appYa-recognition-progress").textContent;
        const liveStatus = !one(".appYa-recognition-progress .au-progress") && !status.includes("%") &&
            status.includes("Сверяю с вокалом") && status.includes("1 из 45");
        for (let i=0; i<45; i++) timing.mark(i, i*2);
        live.unavailable = true;
        draw(1.95,true);
        await Promise.resolve();
        const ready = one(".appYa-recognition-progress").textContent.includes("Метки готовы") &&
            !one(".appYa-audio-file") && !one(".appYa-recognition-progress .au-progress");
        clickTest(".appYa-lyrics-edit");
        await Promise.resolve();
        const list = one(".appYa-lyrics-editor > div");
        list.scrollTop = 100;
        const result = { stable, reset, liveStatus, ready, scroll:list.scrollTop, style:scrollStyle(list) };
        show(null,null);
        return result;
    })()`);
    assert.equal(scrollTest.stable, true);
    assert.equal(scrollTest.liveStatus, true);
    assert.equal(scrollTest.ready, true);
    assert.equal(scrollTest.reset, true);
    assert.equal(scrollTest.scroll, 100);
    assert.deepEqual(scrollTest.style, scrollbar);
    console.log("OK: scoped scrollbars, stable lyric rows and immediate seek");
    const draftTest = await run('(' + (async () => {
        const { document } = globalThis;
        const show = globalThis.appYaCreateLyricsPanel(document);
        const draftTrack = { id: "draft", position: 1, duration: 20, playing: false, speed: 1 };
        const draft = { generated: true, provider: "Авторасшифровка", lines: [{ text: "Проверка", fromSec: 0 }] };
        let attempts = 0;
        const search = {
            canDeep: true,
            deep() {
                search.deepRunning = !search.deepRunning;
                search.deepStatus = search.deepRunning ? { caption: "Сверяю вокал", percent: 47 } : null;
            },
            run() { attempts++; search.pending = true; },
        };
        const draw = () => show(draftTrack, draft, null, null, null, search);
        draw();
        document.querySelector(".appYa-lyrics-trigger").click();
        await Promise.resolve();
        const panel = document.querySelector(".appYa-lyrics");
        const source = panel.querySelector(".appYa-sources button");
        let mutations = 0;
        const observer = new globalThis.MutationObserver(records => { mutations += records.length; });
        observer.observe(panel, { childList: true, subtree: true, attributes: true });
        for (let i = 0; i < 10; i++) draw();
        await Promise.resolve();
        mutations += observer.takeRecords().length;
        observer.disconnect();
        await globalThis.editTest("lyricsSource", "deep");
        draw();
        await Promise.resolve();
        const progress = panel.querySelector(".appYa-recognition-progress").textContent;
        if (!/Сверяю вокал\s*47%/.test(progress)) throw Error("Missing manual analysis progress");
        await globalThis.editTest("lyricsSource", "deep");
        if (search.deepRunning) throw Error("Analysis was not cancelled");
        search.canDeep = false;
        draw();
        await Promise.resolve();
        await globalThis.editTest("lyricsSource", "retry");
        draw();
        await Promise.resolve();
        const result = { attempts, pending: !source.isConnected, mutations, mode: panel.dataset.mode,
            caption: panel.querySelector("[role=status]").textContent, line: panel.querySelector(".appYa-mini-line[aria-current]").textContent };
        show(draftTrack, { ...draft, generated: false, provider: "LRCLIB" });
        await Promise.resolve();
        result.hidden = !source.isConnected;
        show(null, null);
        return result;
    }).toString() + ')()');
    assert.deepEqual(draftTest, { attempts: 1, pending: true, mutations: 0, mode: "full",
        caption: "Авторасшифровка", line: "Проверка", hidden: true });
    console.log("OK: completed transcription, single retry, late text and no repeated mutations");
    // Only the station changes. The same paused track must publish its new source.
    clock.settings(false, { source: true });
    await run('trackModel.sonataState.contextType = "vibe"; trackModel.vibe = {meta: {title:"Obrigado",stationType:"track"}}; true');
    for (const label of ["Obrigado", "Моя волна"]) {
        await delay(400);
        const snapshot = require("../mod/wallpaper.js").normalizeUpdate(await run("lastTrack"));
        assert.equal(snapshot.source, label);
        clock.draw(2, false, snapshot);
        assert.equal(await clock.read('document.getElementById("clock-source").textContent'), label);
        await run('trackModel.vibe.meta.stationType = null');
    }
    // Missing lyrics must leave a usable action even after the initial miss.
    // Stub the browser handoff so the fixture never opens a real page.
    await run(`
        window.queries = [];
        window.geniusQuery = null;
        appYaDesktop.openLyricsSource = async (q, site) => { window.geniusQuery = { ...q, site }; return true; };
        appYaDesktop.importLyrics = async () => null;
        appYaDesktop.lookupLyrics = async q => {
            queries.push(q);
            if (!q.retry) return null;
            return new Promise(resolve => { window.reply = resolve; });
        };
        trackModel.sonataState.position = 0;
        trackModel.sonataState.entityMeta = { id: 9, title: "Тест поиска", artists: [{name:"А"}, {name:"Б"}] };
        true;
    `);
    await delay(1050);
    assert.equal(await buttonCount(), 1);
    assert.equal(await run('one(".appYa-lyrics-trigger").getAttribute("aria-label")'), "Текст песни");
    assert.equal(await run("queries.length"), 1);
    if (await run('one(".appYa-lyrics").hidden')) await run('clickTest(".appYa-lyrics-trigger")');
    assert.equal(await run("queries.length"), 1, "opening never starts a duplicate lookup");
    await run('editTest("lyricsSource","retry")');
    assert.equal(await run("queries[1].retry"), true);
    await delay(300);
    assert.equal(await run('one(".appYa-lyrics [role=status]").textContent'), "Ищу текст в интернете…");
    await run("reply(null)");
    await delay(100);
    assert.equal(await run('one(".appYa-lyrics [role=status]").textContent'), "Текст не найден");
    assert.equal(await run("geniusQuery"), null);
    assert.equal(await run('getComputedStyle(one(".appYa-sources .au-field")).opacity'), "1");
    for (const site of ["Genius", "TxTsong", "Lyricsify", "YouTube"]) {
        await run('editTest("lyricsSource", "' + site + '")');
        assert.deepEqual(await run("geniusQuery"), { artist: "А, Б", title: "Тест поиска", site });
        assert.equal(await run('one(".appYa-sources button").value'), "");
    }
    await run('clickTest(".appYa-lyrics-trigger")');
    assert.equal(await run('one(".appYa-lyrics").hidden'), true);
    await run('clickTest(".appYa-lyrics-trigger")');
    assert.equal(await run('one(".appYa-lyrics-trigger").ariaPressed'), "true");
    assert.equal(await run("queries.length"), 2);
    await run('editTest("lyricsSource","retry")');
    await run('reply({ provider:"Lyricsnet", estimated:true, lines:[{text:"Начало",fromSec:0},{text:"Дальше",fromSec:30}] })');
    await delay(300);
    assert.equal(await run("queries.length"), 3);
    assert.equal(await buttonCount(), 1);
    assert.equal(await run('one(".appYa-lyrics-trigger").title'), "Скрыть текст");
    assert.equal(await run('one(".appYa-lyrics").dataset.mode'), "full");
    assert.equal(await run('one(".appYa-lyrics-preview").textContent'), "Начало");
    assert.equal(await run('one(".appYa-mini-line[aria-current]")'), null);
    assert.equal(await run('one(".appYa-recognition-progress span").textContent'), "Без меток времени");
    assert.equal(await run("lastTrack.lyrics.provider"), "Lyricsnet");
    console.log("OK: mini player search, empty result, four external text links, retry and shared lyrics");
    await verifyHeldOpening(win, run, capture);
    await verifyLyricsPriority(win, run, capture);
    await verifyWaveDialog(win, run, capture);
    await verifyNativeWallpaper(run, player);
    win.destroy();
    console.log("OK: named station and reset without changing track");
    console.log("OK: external lyrics, seeks and late native lyrics");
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
    if (process.argv.includes("--meter")) {
        await verifyMeter(clock);
        assert.deepEqual(errors, []);
        return;
    }
    if (process.argv.includes("--settings")) {
        await verifySettings(dir, player, clock);
        assert.deepEqual(errors, []);
        return;
    }
    const views = [player, clock];
    player.settings(true);
    await delay(120);
    assert.equal(player.ready(), 0);
    assert.equal(await player.read('document.querySelector("#elapsed").getBoundingClientRect().width'), 0);
    player.settings(false);
    assert.equal(player.ready(), 0);
    for (const view of views) { view.settings(false); view.draw(1, false); }
    await delay(1500);
    for (const view of views) assert.equal(view.ready(), 1);
    await Promise.all(views.map(view => view.checkFrame()));
    if (process.argv.includes("--wake")) {
        for (let cycle = 0; cycle < 3; cycle++) {
            for (const view of views) view.settings(true);
            await delay(120);
            for (const view of views) {
                view.settings(false);
                view.draw(87 + cycle, false, { id: "restored-" + cycle, title: "After wake " + cycle });
            }
            await Promise.all(views.map(view => view.checkFrame()));
            assert.equal(await player.read('document.querySelector("#time").textContent.trim()'), "1:" + (27 + cycle));
        }
        assert.deepEqual(errors, []);
        console.log("OK: player and clock resumed three times with fresh frames and the new track position");
        return;
    }
    const backend = app.getGPUFeatureStatus();
    const gpu = (await app.getGPUInfo("complete")).gpuDevice.find(d => d.active);
    console.log(JSON.stringify({ electron: process.versions.electron, hardware: gpu?.deviceString || gpu?.deviceId,
        compositing: backend.gpu_compositing, webgl: backend.webgl,
        displays: displays.map(d => [d.size.width, d.size.height]), covered: probeCoverage(displays) }));
    assert.deepEqual(errors, []);
    const current = () => player.read('document.querySelector("#lyrics .active")?.textContent');
    assert.equal(await current(), "0:04");
    // An unsynced preview can arrive several seconds before real timecodes.
    // It must neither walk through the opening lines nor fake a countdown.
    const plain = { id: "preview", duration: 260, estimated: true, untimed: true, lyricsProvider: "Яндекс Музыка",
        lines: Array.from({ length: 60 }, (_, i) => ({ text: "Пример " + i, fromSec: 4 * i })) };
    const preview = () => player.read(`[...document.querySelectorAll("#lyrics p[data-line]")].filter(
        el => Number(el.dataset.line) >= 0).map(el => [el.textContent, el.getBoundingClientRect().y])`);
    let fixedPreview;
    for (const position of [0, 4.3, 8.5, 13.8, 16.9]) {
        player.draw(position, true, plain);
        assert.equal(await current(), undefined);
        fixedPreview ??= await preview();
        assert.deepEqual(fixedPreview.map(row => row[0]), ["Пример 0", "Пример 1", "Пример 2"]);
        assert.deepEqual(await preview(), fixedPreview);
    }
    const exact = { id: plain.id, duration: 260, lines: plain.lines.map(({ text }, i) => ({ text, fromSec: 19.5 + 4 * i })) };
    player.draw(16.9, false, exact);
    assert.equal(await current(), "0:03");
    assert.deepEqual(await preview(), fixedPreview, "the countdown fills its slot without moving the first line");
    await delay(500);
    savePreview("intro", await player.capture());
    player.draw(19.48, false, exact);
    assert.equal(await current(), "0:01");
    player.draw(19.5, false, exact);
    assert.equal(await current(), "Пример 0");
    player.draw(27.5, false, exact);
    assert.equal(await current(), "Пример 2");
    player.draw(0, false, exact);
    assert.equal(await current(), "0:20");
    const { createTiming } = require("../mod/lyrics-timing");
    const { normalizeUpdate } = require("../mod/wallpaper");
    const song = { ...track, id: "partial", duration: 260 };
    const timing = createTiming(song, { ...plain, provider: plain.lyricsProvider });
    const send = position => player.draw(position, true, normalizeUpdate({
        ...song, position, playing: true, lyrics: timing.value,
    }));
    send(0);
    timing.setOffset(.5);
    timing.mark(3, 12);
    for (const position of [4.2, 11.5, 12, 22, 50, 0]) {
        send(position);
        assert.equal(await current(), undefined);
        assert.deepEqual(await preview(), fixedPreview);
    }
    timing.mark(0, 8);
    send(5.3);
    assert.equal(await current(), "0:03");
    assert.deepEqual(await preview(), fixedPreview);
    send(8);
    assert.equal(await current(), "Пример 0");
    console.log("OK: opening stays fixed through seeks, later marks, shifts and countdown until the first cue");
    const intro = { id: "countdown-test", lines: [{ text: "Первая строка", fromSec: 16 }] };
    // Measure the initial layout while the media clock is stopped. A slow
    // first layout must not consume the 300 ms before the next clock tick.
    player.draw(6.7, false, intro);
    const geometry = () => player.read(`[...document.querySelectorAll("#lyrics p,#lyrics .countdown,#lyrics .digit")].map(e=>{
        const {x,y,width,height}=e.getBoundingClientRect();
        return [x,y,width,height];
    })`);
    const before = await geometry();
    assert.equal(before.length, 9);
    assert.equal(await current(), "0:10");
    await player.read(`(() => {
        const label = document.querySelector("#lyrics .countdown");
        window.rolled = new Promise((resolve, reject) => {
            let peak = 0, rolls = [];
            const timeout = setTimeout(() => {
                observer.disconnect();
                reject(Error("Unexpected countdown " + label.textContent));
            }, 3500);
            const observer = new MutationObserver(() => {
                const ghosts = label.querySelectorAll(".outgoing");
                if (ghosts.length > peak) rolls = label.getAnimations({subtree: true}).map(({effect}) => ({
                    delay: effect.getTiming().delay, duration: effect.getTiming().duration,
                    vertical: effect.getKeyframes().every(k => k.transform?.startsWith("translateY(") && !("opacity" in k)),
                    distance: effect.getKeyframes().some(k => k.transform?.includes("100%")),
                }));
                peak = Math.max(peak, ghosts.length);
                if (!ghosts.length && label.textContent === "0:09") {
                    clearTimeout(timeout);
                    observer.disconnect();
                    resolve({peak, rolls});
                }
            });
            observer.observe(label, { subtree: true, childList: true });
        });
    })()`);
    player.draw(6.7, true, intro);
    await delay(470);
    assert.deepEqual(await geometry(), before);
    const { peak, rolls } = await player.read("rolled");
    if (!await player.read('matchMedia("(prefers-reduced-motion: reduce)").matches')) {
        assert.equal(peak, 2);
        assert.deepEqual(rolls, Array(4).fill({ delay: 0, duration: 180, vertical: true, distance: true }));
    }
    assert.deepEqual(await geometry(), before);
    assert.equal(await current(), "0:09");
    player.draw(15.8, true, intro);
    await delay(700);
    assert.equal(await current(), "Первая строка");
    assert.equal(await player.read('document.querySelectorAll("#lyrics p").length'), 5);
    console.log("OK: 0:10 to 0:09, synchronized vertical digits, fixed slots, first line");
    if (process.argv.includes("--intro")) {
        assert.deepEqual(errors, []);
        return;
    }

    const streamed = { id: "stream", lyricsProvider: "Яндекс Музыка",
        lines: [{ text: "Слово", fromSec: 0 }, { text: "Начало", fromSec: 1 }] };
    player.draw(1, false, streamed);
    await player.read("window.keep = document.querySelector('#lyrics p[data-line=\"0\"]'); true");
    streamed.lines[1].text = "Начало фразы";
    streamed.lines.push({ text: "Продолжение", fromSec: 2 });
    player.draw(1, false, streamed);
    assert.equal(await current(), "Начало фразы");
    assert.equal(await player.read("keep.isConnected && keep.textContent"), "Слово");
    await player.read("window.keep = document.querySelector('#lyrics .active'); true");
    player.draw(2.1, false, streamed);
    assert.equal(await current(), "Продолжение");
    assert.equal(await player.read("keep.isConnected && !keep.classList.contains('active')"), true);
    console.log("OK: catalog updates preserve unchanged rows and fill upcoming slots");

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
    for (const view of views) assert.equal(view.ready(), 1);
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
    await verifyMeter(clock);
    await verifyQueueMotion(clock);
    if (process.argv[2]) await verifySettings(dir, player, clock);
    assert.deepEqual(errors, []);
    console.log("OK: native IPC, artwork, intro, seeking, frozen frames and fresh resume");
}

async function finish(code) {
    // Dispose of the offscreen surfaces while V8 can still receive their
    // callbacks. A paint racing app.exit() can otherwise crash on Windows.
    app.once("window-all-closed", () => {});
    for (const win of windows) {
        if (win.isDestroyed()) continue;
        const contents = win.webContents;
        contents.removeAllListeners("paint");
        contents.stopPainting();
        win.destroy();
    }
    await delay(100);
    app.exit(code);
}

app.whenReady().then(main).then(() => finish(0), error => {
    console.error(error, errors);
    return finish(1);
});
