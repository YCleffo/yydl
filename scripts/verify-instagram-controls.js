"use strict";

// Run with Electron, or node scripts/verify-instagram-controls.js <playwright-core> [firefox.exe].
// The browser run also exercises native playback with a local, silent FFmpeg test pattern.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const out = path.resolve(__dirname, "../.cache/verification/instagram");
fs.mkdirSync(out, { recursive: true });
const load = file => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const html = '<!doctype html><style>body{background:#19191b;margin:20px}article{height:124px;margin-bottom:12px;' +
    'border-radius:12px;overflow:hidden;background:linear-gradient(115deg,#ab6455,#e6a184 36%,#95b3c3 55%,#354467)}' +
    'article:nth-child(even){background:linear-gradient(115deg,#2c3244,#4d6481,#cab4a9)}video{width:100%;height:100%}' +
    load("css/instagram.css") + "</style><body></body>";

/* global document, getComputedStyle, requestAnimationFrame */
async function exercise() {
    const adapter = { ...globalThis.appYaInstagramControls, getPageRef: () => ({}), mediaHost: v => v.parentElement };
    const result = [];
    for (const width of [780, 472, 390, 320, 240, 150, 120]) {
        const host = document.createElement("article");
        host.style.width = width + "px";
        const media = document.createElement("div");
        media.style.height = "100%";
        media.innerHTML = '<video></video><div aria-label="Video player"><button aria-label="Mute"></button></div>';
        host.appendChild(media);
        document.body.appendChild(host);
        const video = media.firstChild;
        Object.defineProperties(video, {
            currentTime: { value: 27, writable: true }, duration: { value: 78 },
            buffered: { value: { length: 1, start: () => 0, end: () => 54 } },
        });
        video.volume = .64;
        adapter.mountVideoControls(video, media);
        const bar = host.querySelector(".instagram-video-controls");
        const seek = bar.querySelector(".instagram-ctrl-slider");
        const play = bar.querySelector(".instagram-ctrl-play");
        const mute = bar.querySelector(".instagram-ctrl-volume");
        const native = host.querySelector("[aria-label=Mute]");
        const badge = document.createElement("div");
        badge.setAttribute("role", "button");
        badge.innerHTML = '<svg aria-label="Звук выключен"></svg>';
        host.appendChild(badge);
        const save = document.createElement("button");
        save.setAttribute("aria-label", "Сохранить");
        save.style.position = "absolute";
        save.style.opacity = "0";
        host.appendChild(save);
        await Promise.resolve();
        const appeared = getComputedStyle(badge).display === "none";
        badge.className = "redrawn";
        badge.innerHTML = "<svg><title>Включить звук</title></svg>";
        await Promise.resolve();
        const redrawn = getComputedStyle(badge).display === "none" && getComputedStyle(save).display !== "none";
        badge.removeAttribute("role");
        badge.setAttribute("aria-label", width > 390 ? "Включить или выключить звук" : "Audio is muted.");
        badge.innerHTML = "<svg></svg>";
        await Promise.resolve();
        const wrapperHidden = getComputedStyle(badge).display === "none" && getComputedStyle(media).display !== "none";
        badge.setAttribute("aria-label", "Mute notifications");
        await Promise.resolve();
        const reused = getComputedStyle(badge).display !== "none";
        badge.remove();
        video.muted = true;
        video.dispatchEvent(new Event("volumechange"));
        const muted = mute.dataset.icon === "mute" && mute.getAttribute("aria-pressed") === "true";
        video.muted = false;
        video.dispatchEvent(new Event("volumechange"));
        const audible = mute.dataset.icon === "sound" && mute.getAttribute("aria-pressed") === "false";
        const original = play.firstChild;
        for (let n = 0; n < 20; n++) video.dispatchEvent(new Event("timeupdate"));
        mute.click();
        mute.click();
        bar._hideControls();
        const hidden = getComputedStyle(seek).pointerEvents === "none";
        play.focus();
        const focused = !bar.classList.contains("instagram-controls-hidden");
        play.blur();
        const rect = bar.getBoundingClientRect();
        const boxes = Array.from(bar.querySelectorAll("button,input,span"), el => el.getBoundingClientRect()).filter(b => b.width);
        result.push({
            width, hidden, focused, appeared, redrawn, wrapperHidden, reused, muted, audible,
            volume: video.volume, iconStable: play.firstChild === original,
            fits: boxes.every(b => b.left >= rect.left && b.right <= rect.right && b.bottom <= rect.bottom &&
                b.top >= rect.top && !boxes.some(a => a !== b && a.right > b.left && a.left < b.right &&
                    a.top < b.bottom && a.bottom > b.top)),
            custom: getComputedStyle(native).display === "none" && getComputedStyle(seek).backgroundImage.includes("gradient"),
        });
    }
    adapter.syncVideoControls();
    globalThis.fixtureAdapter = adapter;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return result;
}

function verify(samples) {
    for (const sample of samples) {
        assert.deepEqual(sample, { width: sample.width, hidden: true, focused: true, volume: .64,
            appeared: true, redrawn: true, wrapperHidden: true, reused: true,
            muted: true, audible: true, iconStable: true, fits: true, custom: true });
    }
}

async function checkElectron() {
    const { app, BrowserWindow } = require("electron");
    app.setPath("userData", path.join(out, "profile"));
    await app.whenReady();
    const win = new BrowserWindow({
        width: 820, height: 980, show: false, frame: false, skipTaskbar: true,
        webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    const wc = win.webContents;
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    await wc.executeJavaScript(load("ui/injected/instagram/player-controls.js"));
    wc.debugger.attach();
    await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    const samples = await wc.executeJavaScript("(" + exercise + ")()");
    await new Promise(resolve => setTimeout(resolve, 220));
    const screenshot = await wc.capturePage();
    fs.writeFileSync(path.join(out, "controls.png"), screenshot.toPNG());
    verify(samples);
    assert.equal(await wc.executeJavaScript('document.querySelectorAll(".instagram-video-controls").length'), samples.length);
    assert.equal(await wc.executeJavaScript('fixtureAdapter.clearVideoControls(); document.querySelectorAll(".instagram-native-sound-hidden, .instagram-video-controls").length'), 0);
    console.log("Instagram controls passed", samples.map(row => row.width));
    app.exit(0);
}

async function checkBrowsers() {
    const engines = require(process.argv[2] || "playwright");
    const video = path.join(out, "pattern.webm");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=480x270:rate=15:duration=12",
        "-an", "-c:v", "libvpx", "-g", "15", "-deadline", "realtime", "-b:v", "160k", "-y", video], { windowsHide: true });
    const src = "data:video/webm;base64," + fs.readFileSync(video).toString("base64");
    for (const name of ["chromium", "firefox"]) {
        const browser = await engines[name].launch({ headless: true, executablePath: name === "firefox" ? process.argv[3] : undefined });
        try {
            const page = await browser.newPage({ viewport: { width: 820, height: 980 } });
            page.setDefaultTimeout(5000);
            const errors = [];
            page.on("pageerror", e => errors.push(e.message));
            await page.goto("data:text/html;charset=utf-8," + encodeURIComponent(html));
            await page.addScriptTag({ content: load("ui/injected/instagram/player-controls.js") });
            verify(await page.evaluate(exercise));
            await page.screenshot({ path: path.join(out, name + ".png") });
            await page.evaluate(source => {
                globalThis.fixtureAdapter.clearVideoControls();
                if (document.querySelector(".instagram-native-sound-hidden, .instagram-video-controls") ||
                    getComputedStyle(document.querySelector("[aria-label=Mute]")).display === "none")
                    throw new Error("Native controls were not restored");
                document.body.innerHTML = '<article style="width:640px;height:360px"><video></video></article>';
                const player = document.querySelector("video");
                player.volume = .64;
                player.src = source;
                globalThis.fixtureAdapter.syncVideoControls();
            }, src);
            const player = page.locator("video");
            const seek = page.locator(".instagram-ctrl-slider");
            const mute = page.locator(".instagram-ctrl-volume");
            const play = page.locator(".instagram-ctrl-play");
            await page.waitForFunction(() => document.querySelector("video").readyState >= 2);
            await seek.focus();
            await seek.press("ArrowRight");
            assert.ok(await player.evaluate(v => v.currentTime > 0 && v.paused));
            await mute.click();
            assert.ok(await player.evaluate(v => v.muted && v.volume === 0));
            await mute.press("Space");
            assert.ok(await player.evaluate(v => !v.muted && v.volume === .64));
            await play.click();
            await page.waitForFunction(() => !document.querySelector("video").paused);
            const { x, y, width, height } = await seek.boundingBox();
            const move = fraction => page.mouse.move(x + fraction * width, y + height / 2);
            await move(.2);
            await page.mouse.down();
            await move(.65);
            assert.ok(await player.evaluate(v => v.paused));
            await page.mouse.up();
            await page.waitForFunction(() => !document.querySelector("video").paused);
            assert.ok(await player.evaluate(v => v.currentTime > 6 && v.volume === .64 && !v.muted));
            await play.click();
            await seek.click({ position: { x: width / 4, y: height / 2 } });
            assert.ok(await player.evaluate(v => v.paused && Math.abs(v.currentTime - 3) < .3));
            assert.deepEqual(errors, []);
            console.log(name, browser.version(), "controls, playback, keyboard, volume, paused and playing seeks passed");
        } finally { await browser.close(); }
    }
}

(process.versions.electron ? checkElectron() : checkBrowsers()).catch(error => {
    console.error(error);
    if (process.versions.electron) require("electron").app.exit(1);
    process.exitCode = 1;
});
