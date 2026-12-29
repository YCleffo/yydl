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
    let ready = 0;
    wc.on("ipc-message", (_e, channel) => {
        if (channel === "appya:wallpaper:ready") ready++;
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
        frames: () => frames,
        ready: () => ready,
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
    const run = script => wc.executeJavaScript(script);
    const page = '<meta charset="utf-8"><style>body{background:#242426;font:16px Segoe UI}</style>' +
        '<header class="HeaderDesktop_userControls__test" style="height:48px"></header>';
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
    await wc.insertCSS(fs.readFileSync(path.join(bundle, "styles.css"), "utf8"));
    await run(`
        window.screens = ${JSON.stringify(screens)};
        window.saved = { wallpaper:true, wallpaperScreens:screens, audioQuality:"lossless", coverQuality:"400" };
        window.trackModel = { isRootModel: true, sonataState: { isPlaying: false, position: 11,
            duration: 100, entityMeta: { id: 8, title: "Тест", artists: [{ name: "Студия" }] } } };
        const bar = document.createElement("section");
        bar.setAttribute("aria-label", "Плеер");
        const meta = bar.appendChild(document.createElement("div"));
        meta.className = "PlayerBarDesktopWithBackgroundProgressBar_meta__test";
        bar.__reactFiber$test = { memoizedProps: { value: trackModel } };
        document.body.appendChild(bar);
        window.lookups = 0;
        window.appYaDesktop = {
            lookupLyrics: async () => {
                lookups++;
                return { provider: "LRCLIB", estimated: false, lines: Array.from({ length: 10 },
                    (_, i) => ({ text: "Тестовая строка " + i, fromSec: i * 10 })) };
            },
            sendWallpaper: data => { if (data?.title) window.lastTrack = data; },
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
    for (const enabled of [false, true]) {
        await run('clickTest("#appya-asr-model")');
        assert.equal(await run('saved.lyricsAnalysis'), enabled);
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
    await delay(1100);
    assert.equal(await run("lookups"), 1);
    const external = require("../mod/wallpaper.js").normalizeUpdate(await run("lastTrack"));
    assert.equal(external.lyricsProvider, "LRCLIB");
    assert.equal(await run('one(".appYa-lyrics").hidden'), false);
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
        const text = await run('one(".appYa-lyrics p[aria-current]").textContent');
        assert.equal(text, "Тестовая строка " + Math.floor(pos / 10));
        if (player) {
            player.settings(false);
            player.draw(pos, false, { ...external, position: pos });
            assert.equal(await player.read('document.querySelector("#lyrics .active").textContent'), text);
            assert.equal(await player.read('document.querySelector("#lyrics-credit").textContent'), "LRCLIB");
        }
    }
    await delay(2000);
    assert.equal(await run('one(".appYa-lyrics").hidden'), false);
    await run('one(".appYa-lyrics-trigger").remove()');
    await delay(350);
    assert.equal(await run('document.querySelectorAll(".appYa-lyrics-trigger").length'), 1);
    await run('trackModel.fullscreenPlayer = { syncLyrics: { currentTrackId: "8", isResolved: true, lines: [{text:"Тест",fromSec:0}] } };true');
    await delay(350);
    assert.equal(await run('one(".appYa-lyrics") === null && one(".appYa-lyrics-trigger") === null'), true);
    assert.equal(await run("lookups"), 1);
    const scrollTest = await run(`(() => {
        const show = appYaCreateLyricsPanel(document);
        const t = { id:"test-lyrics", duration:90, playing:true, speed:1 };
        const lyrics = { provider:"LRCLIB", estimated:true, lines:Array.from({length:45}, (_,i) =>
            ({text:"Строка "+i,fromSec:i*2})) };
        const timing = appYaLyricTiming.createTiming(t,lyrics);
        const draw = (position,seek=false) => show({...t,position,seek}, lyrics, timing, ()=>{});
        draw(3.9);
        clickTest(".appYa-lyrics-trigger");
        draw(4.01);
        const slide = !!one(".appYa-lyrics-leaving");
        draw(1.95,true);
        const reset = !one(".appYa-lyrics-leaving") && one(".appYa-lyrics p[aria-current]").textContent==="Строка 0";
        clickTest(".appYa-lyrics-edit");
        const list = one(".appYa-lyrics-editor > div");
        list.scrollTop = 100;
        const result = { slide, reset, scroll:list.scrollTop, style:scrollStyle(list),
            reduced:matchMedia("(prefers-reduced-motion: reduce)").matches };
        show(null,null);
        return result;
    })()`);
    assert.equal(scrollTest.slide, !scrollTest.reduced);
    assert.equal(scrollTest.reset, true);
    assert.equal(scrollTest.scroll, 100);
    assert.deepEqual(scrollTest.style, scrollbar);
    console.log("OK: scoped scrollbars, lyric slide and immediate seek");
    const draftTest = await run('(' + (() => {
        const { document } = globalThis;
        const show = globalThis.appYaCreateLyricsPanel(document);
        const draftTrack = { id: "draft", position: 1, duration: 20, playing: false, speed: 1 };
        const draft = { draft: true, provider: "TinyASR · черновик", lines: [{ text: "Проверка", fromSec: 0 }] };
        let attempts = 0;
        const search = { run() { attempts++; search.pending = true; } };
        const draw = () => show(draftTrack, draft, null, null, null, search);
        draw();
        document.querySelector(".appYa-lyrics-trigger").click();
        const panel = document.querySelector(".appYa-lyrics");
        const retry = panel.querySelector(".appYa-lyrics-retry");
        const observer = new globalThis.MutationObserver(() => {});
        observer.observe(panel, { childList: true, subtree: true, attributes: true });
        for (let i = 0; i < 10; i++) draw();
        const mutations = observer.takeRecords().length;
        observer.disconnect();
        retry.click();
        draw();
        retry.click();
        const result = { attempts, pending: retry.disabled, mutations, mode: panel.dataset.mode,
            caption: panel.querySelector("[role=status]").textContent, line: panel.querySelector("p[aria-current]").textContent };
        show(draftTrack, { ...draft, draft: false, provider: "LRCLIB" });
        result.hidden = retry.hidden;
        show(null, null);
        return result;
    }).toString() + ')()');
    assert.deepEqual(draftTest, { attempts: 1, pending: true, mutations: 0, mode: "full",
        caption: "TinyASR · черновик", line: "Проверка", hidden: true });
    console.log("OK: local draft, single retry, late text and no repeated mutations");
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
        appYaDesktop.openGenius = async q => { window.geniusQuery = q; return true; };
        appYaDesktop.lookupLyrics = async q => {
            queries.push(q);
            if (!q.retry) return null;
            return new Promise(resolve => { window.reply = resolve; });
        };
        trackModel.sonataState.entityMeta = { id: 9, title: "Тест поиска", artists: [{name:"А"}, {name:"Б"}] };
        true;
    `);
    await delay(1050);
    assert.equal(await buttonCount(), 1);
    assert.equal(await run('one(".appYa-lyrics-trigger").title'), "Поиск текста");
    assert.equal(await run('one(".appYa-lyrics").hidden'), true);
    assert.equal(await run("queries.length"), 1);
    await run('clickTest(".appYa-lyrics-trigger")');
    assert.equal(await run("queries[1].retry"), true);
    assert.equal(await run('one(".appYa-lyrics [role=status]").textContent'), "Ищу текст…");
    await run("reply(null)");
    await delay(100);
    assert.equal(await run('one(".appYa-lyrics [role=status]").textContent'), "Текст не найден");
    assert.equal(await run("geniusQuery"), null);
    await run('clickTest(".appYa-lyrics button[title*=Genius]")');
    assert.deepEqual(await run("geniusQuery"), { artist: "А, Б", title: "Тест поиска" });
    await run('clickTest(".appYa-lyrics-trigger")');
    await run('reply({ provider:"Lyricsnet", estimated:true, lines:[{text:"Начало",fromSec:0},{text:"Дальше",fromSec:30}] })');
    await delay(300);
    assert.equal(await run("queries.length"), 3);
    assert.equal(await buttonCount(), 1);
    assert.equal(await run('one(".appYa-lyrics-trigger").title'), "Текст песни");
    assert.equal(await run('one(".appYa-lyrics").dataset.mode'), "full");
    assert.equal(await run('one(".appYa-lyrics p[aria-current]").textContent'), "Начало");
    assert.equal(await run('one(".appYa-analysis span").textContent'), "");
    assert.equal(await run("lastTrack.lyrics.provider"), "Lyricsnet");
    console.log("OK: mini player search, empty result, manual Genius handoff, retry and shared lyrics");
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
    const backend = app.getGPUFeatureStatus();
    const gpu = (await app.getGPUInfo("complete")).gpuDevice.find(d => d.active);
    console.log(JSON.stringify({ electron: process.versions.electron, hardware: gpu?.deviceString || gpu?.deviceId,
        compositing: backend.gpu_compositing, webgl: backend.webgl,
        displays: displays.map(d => [d.size.width, d.size.height]), covered: probeCoverage(displays) }));
    assert.deepEqual(errors, []);
    const current = () => player.read('document.querySelector("#lyrics .active")?.textContent');
    assert.equal(await current(), "0:04");
    const intro = { id: "countdown-test", lines: [{ text: "Первая строка", fromSec: 16 }] };
    player.draw(6.7, true, intro);
    const geometry = () => player.read(`[...document.querySelectorAll("#lyrics p,#lyrics .countdown,#lyrics .digit")].map(e=>{
        const {x,y,width,height}=e.getBoundingClientRect();
        return [x,y,width,height];
    })`);
    const before = await geometry();
    assert.equal(before.length, 9);
    await player.read(`(() => {
        window.maxOutgoing = 0;
        window.rollObserver = new MutationObserver(() => {
            window.maxOutgoing = Math.max(window.maxOutgoing,document.querySelectorAll("#lyrics .outgoing").length);
        });
        rollObserver.observe(document.querySelector("#lyrics"), { subtree: true, childList: true });
    })()`);
    await delay(470);
    assert.deepEqual(await geometry(), before);
    await delay(520);
    const outgoing = await player.read("rollObserver.disconnect(); maxOutgoing");
    if (!await player.read('matchMedia("(prefers-reduced-motion: reduce)").matches')) assert.equal(outgoing, 2);
    assert.deepEqual(await geometry(), before);
    assert.equal(await current(), "0:09");
    player.draw(15.8, true, intro);
    await delay(700);
    assert.equal(await current(), "Первая строка");
    assert.equal(await player.read('document.querySelectorAll("#lyrics p").length'), 5);
    console.log("OK: 0:10 to 0:09, stationary countdown, first line");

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
    if (process.argv[2]) await verifySettings(dir, player, clock);
    assert.deepEqual(errors, []);
    console.log("OK: native IPC, artwork, intro, seeking, frozen frames and fresh resume");
}

app.whenReady().then(main).then(() => app.exit(0), error => {
    console.error(error, errors);
    app.exit(1);
});
