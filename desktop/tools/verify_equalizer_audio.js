"use strict";

// Optional real-browser DSP verification. Uses an existing Playwright installation:
// node desktop/tools/verify_equalizer_audio.js [path-to-playwright-or-playwright-core]
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

// Inspect the actual output during a drag. Only the silent output of the
// monitor reaches the device. Use a non-periodic (relative to the callback
// length) test tone so that a replayed audio block cannot match by chance.
async function verifyLiveEdits(browser, url, blocked) {
    const page = await browser.newPage({ viewport: { width: 1080, height: 860 } });
    try {
        await page.addInitScript(() => { window.connectMonitor = AudioNode.prototype.connect; });
        await page.goto(url);
        await page.evaluate(async forceCompatibility => {
            const ctx = new AudioContext({ sampleRate: 48000 });
            const module = new Blob([`registerProcessor("probe", class extends AudioWorkletProcessor {
                constructor() {
                    super();
                    this.prev = 0;
                    this.maxJump = this.peak = this.missing = this.repeat = this.silent = this.n = 0;
                    this.ring = new Float32Array(4096);
                    this.same = 0;
                    this.port.onmessage = () => this.port.postMessage({
                        frames: this.n, gap: this.missing, repeat: this.repeat,
                        jump: this.maxJump, peak: this.peak, at: this.at
                    });
                }
                process(inputs) {
                    const ch = inputs[0][0];
                    if (!ch) return true;
                    for (let i = 0; i < ch.length; i++) {
                        const x = ch[i];
                        if (!this.n && !x) continue;
                        const j = this.n++ % this.ring.length;
                        this.same = x === this.ring[j] ? this.same + 1 : 0;
                        this.repeat = Math.max(this.repeat, this.same);
                        this.ring[j] = x;
                        this.silent = Math.abs(x) < 1e-6 ? this.silent + 1 : 0;
                        this.missing = Math.max(this.missing, this.silent);
                        if (Math.abs(this.prev - x) > this.maxJump) this.at = this.n;
                        this.maxJump = Math.max(this.maxJump, Math.abs(this.prev - x));
                        this.peak = Math.max(this.peak, Math.abs(x));
                        this.prev = x;
                    }
                    return true;
                }
            })`], { type: "text/javascript" });
            const source = URL.createObjectURL(module);
            await ctx.audioWorklet.addModule(source);
            URL.revokeObjectURL(source);
            const probe = new AudioWorkletNode(ctx, "probe");
            window.connectMonitor.call(probe, ctx.destination);
            Object.defineProperty(ctx, "destination", { value: probe });
            if (forceCompatibility) Object.defineProperty(ctx, "audioWorklet", { value: null });
            const eq = window.appYaEqualizer;
            eq.setEnabled(true);
            const tone = ctx.createOscillator(), level = ctx.createGain();
            tone.frequency.value = 343.37;
            level.gain.value = .06;
            tone.connect(level).connect(ctx.destination);
            await eq.whenAudioReady();
            await ctx.resume();
            tone.start();
            window.finishTest = async () => {
                const data = await new Promise(resolve => {
                    probe.port.onmessage = event => resolve(event.data);
                    probe.port.postMessage(true);
                });
                data.mode = eq.getMeters().mode;
                await ctx.close();
                return data;
            };
        }, blocked);
        await page.waitForTimeout(250);
        await page.evaluate(() => window.appYaEqualizer.toggleDesktopModal());
        for (const [target, horizontal] of [[page.locator(".yandex-studio-slider").nth(7), false],
            [page.locator(".ya-eq-chart svg"), true]]) {
            const { x, y, width, height } = await target.boundingBox();
            const at = (f, steps) => page.mouse.move(x + width * (horizontal ? f : .5), y + height * f, { steps });
            await at(.15, 1);
            await page.mouse.down();
            await at(.85, 27);
            await at(.15, 27);
            await page.mouse.up();
        }
        const stats = await page.evaluate(() => window.finishTest());
        console.log("Live edits", stats);
        assert.equal(stats.mode, blocked ? "compatibility" : "worklet");
        assert.ok(stats.frames > 20000 && stats.peak > .09 && stats.peak < .9, JSON.stringify(stats));
        assert.ok(stats.gap < 16 && stats.repeat < 16 && stats.jump < .03, JSON.stringify(stats));
    } finally { await page.close(); }
}

// The client originally positions a single tooltip over the current time.
// Its two values should remain in the same row even while scrubbing.
const timecode = className => `<span class="TimecodeTooltip_timecode__test ${className}" id="times"
    style="--timecode-position:234px"><span aria-hidden="true"><span id="elapsed">01:41</span> /
    <span id="duration">04:34</span></span></span>`;

async function verifyClocks(page, rail, ratio) {
    const seek = page.locator("#seek");
    await page.mouse.move(1, 1);
    await seek.evaluate(el => el.blur());
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#times")).opacity === "0");
    await seek.hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#times")).opacity === "1");
    const box = id => page.locator("#" + id).boundingBox();
    const [a, b, tip] = await Promise.all([box("elapsed"), box("duration"), box("times")]);
    assert.ok(a.width > 20 && b.width > 20 && a.x + a.width < b.x);
    assert.ok(Math.abs(a.y - b.y) < 1 && tip.y + tip.height <= rail.y + rail.height);
    const center = tip.x + tip.width / 2;
    assert.ok(Math.abs(center - (rail.x + rail.width * ratio)) < 1 || rail.width < 155);
    assert.ok(tip.x >= 0 && tip.x + tip.width <= page.viewportSize().width);
}

// Use the two native rows and their original inputs. Verify hit targets,
// not just their paint boxes, because the transport overlaps the action row.
async function verifyWave(browser, styles) {
    const page = await browser.newPage();
    try {
        await page.setContent(`<!doctype html><style>
            body { margin:0; display:flex; justify-content:center; padding-top:50px }
            section { display:flex; flex-direction:column }
            .VibePlayerBar_progress__test { position:relative; display:flex; width:100% }
            .ChangeVolume_root__test, .ChangeVolume_sliderContainer__test, .ChangeVolume_wrapperSlider__test,
            .VibePlayerControls_root__test { display:flex; align-items:center; position:relative }
            /* The native volume button bridges the gap to its popup. */
            .ChangeVolume_root__test::before { content:""; position:absolute; bottom:100%; width:100%; height:var(--slider-hover-gap) }
            .ChangeVolume_slider__test { transform:rotate(-90deg); min-width:12rem }
            ._contentContainer_test { display:flex; align-items:center; }
            #timecode { position:relative; height:100%; overflow:hidden; --track-progress:32%; }
            #seek { position:absolute; inset:0; width:100%; height:100%; opacity:0; margin:0 }
            #times { transform:translate(var(--timecode-position), -120%); opacity:0 }
            </style>
            <section class="VibePlayerBar_root__test">
                <div class="VibePlayerBar_progress__test VibePlayerBar_progress_visible__test">
                    <div class="VibePlayerBar_changeVolume__test ChangeVolume_root__test">
                        <div class="ChangeVolume_sliderContainer__test"><div class="ChangeVolume_wrapperSlider__test">
                            <input type="range" id="volume" class="ChangeVolume_slider__test">
                        </div></div>
                        <button class="VibePlayerBar_button__test" id="mute"></button>
                    </div>
                    <button class="VibePlayerBar_button__test yandex-vibe-playlist-button" id="playlist"></button>
                    <button class="VibePlayerBar_button__test yandex-vibe-equalizer-button" id="eq"></button>
                    <div class="VibePlayerbarTimecodeContent_root__test" style="--track-progress:32%">
                        <div class="VibePlayerbarTimecodeContent_center__test" id="timecode">
                            <input type="range" id="seek">
                        </div>
                        ${timecode("VibePlayerbarTimecodeWithTooltip_timecode__test")}
                    </div>
                    <button class="VibePlayerBar_button__test" id="like"></button>
                    <button class="VibePlayerBar_button__test yyidl-download-button" id="download"></button>
                    <button class="VibePlayerBar_button__test" id="menu"></button>
                </div>
                <div class="VibePlayerControls_root__test">
                    <button class="VibePlayerControls_skipButton__test" id="prev"></button>
                    <button class="VibePlayerControls_playButton__test" id="play"></button>
                    <button class="VibePlayerControls_skipButton__test" id="next"></button>
                </div>
            </section>`);
        // Native buttons have a flex wrapper around their icon. The injected
        // playlist, EQ and download buttons have a direct SVG child.
        await page.evaluate(() => {
            for (const button of document.querySelectorAll("button")) {
                const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                icon.setAttribute("width", "24");
                icon.setAttribute("height", "24");
                if (["playlist", "eq", "download"].includes(button.id)) button.append(icon);
                else {
                    const span = document.createElement("span");
                    span.className = "_contentContainer_test";
                    span.append(icon);
                    button.append(span);
                }
            }
        });
        await page.addStyleTag({ content: styles });
        const geometry = () => page.evaluate(() => {
            const center = document.querySelector("#timecode");
            return {
                rails: ["::before", "::after"].map(layer => getComputedStyle(center, layer).height),
                icons: [...document.querySelectorAll("button")].map(button => {
                    const b = button.getBoundingClientRect();
                    const svg = button.querySelector("svg").getBoundingClientRect();
                    return [button.id, svg.x + svg.width / 2 - b.x - b.width / 2,
                        svg.y + svg.height / 2 - b.y - b.height / 2, b.width, b.height];
                }),
            };
        });
        for (const width of [910, 734, 732, 680, 550, 460, 380, 336]) {
            await page.setViewportSize({ width, height: width < 680 ? 580 : 800 });
            const missed = await page.evaluate(() => {
                const buttons = [...document.querySelectorAll("button, #seek")];
                return buttons.filter(el => {
                    const r = el.getBoundingClientRect();
                    return r.width < 24 || r.height < 24 || r.x < 0 || r.right > innerWidth ||
                        !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                }).map(el => el.id);
            });
            assert.deepEqual(missed, [], "Wave controls at " + width);
            // Check immediately after resizing. A fading volume popup must
            // never steal the first click at the left edge of the timeline.
            assert.ok(await page.locator("#seek").evaluate(input => {
                const r = input.getBoundingClientRect();
                return document.elementFromPoint(r.left + 2, r.bottom - 2) === input;
            }), "Wave seek intercepted at " + width);
            const state = await geometry();
            const row = await page.locator("#timecode").boundingBox();
            await verifyClocks(page, row, .32);
            assert.deepEqual(state.rails, ["4px", "4px"]);
            for (const [id, x, y] of state.icons)
                assert.ok(Math.abs(x) < .5 && Math.abs(y) < .5, id + " icon offset " + [x, y] + " at " + width);
            for (const id of ["next", "menu", "seek"]) {
                await page.locator("#" + id).hover();
                assert.deepEqual(await geometry(), state, id + " hover changed Wave geometry at " + width);
            }
            await page.locator("#seek").focus();
            assert.deepEqual(await geometry(), state, "focus changed the seek bar at " + width);
            await page.locator("#times").evaluate(el => el.style.setProperty("--timecode-position", "1px"));
            await verifyClocks(page, row, .32);
            await page.locator("#mute").hover();
            const volume = page.locator("#volume");
            const box = await volume.boundingBox();
            assert.ok(box.width >= 80 && box.height >= 20);
            // Travel diagonally to the far end across the gap above the mute button.
            await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2, { steps: 8 });
            await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
            assert.ok(Number(await volume.inputValue()) > 80, "high volume at " + width);
            await page.mouse.click(box.x + 8, box.y + box.height / 2);
            assert.ok(Number(await volume.inputValue()) < 20, "low volume at " + width);
            await page.mouse.move(1, 1);
            const interactive = () => volume.evaluate(input => getComputedStyle(input).pointerEvents);
            const waitForPopupClose = () => width > 732 ? undefined : page.waitForFunction(() =>
                getComputedStyle(document.querySelector("#volume")).pointerEvents === "none", null, { timeout: 1500 });
            await waitForPopupClose();
            assert.equal(await interactive(), width > 732 ? "auto" : "none", "volume after mouse leaves at " + width);
            await page.keyboard.press("Tab");
            await page.keyboard.press("Shift+Tab");
            assert.ok(await volume.evaluate(el => el.matches(":focus-visible")));
            assert.equal(await interactive(), "auto", "keyboard volume at " + width);
            await page.mouse.click(1, 1);
            // Finish the intentional hover grace period after keyboard use
            // before simulating an unrelated resize from an idle player.
            await waitForPopupClose();
        }
        await page.locator("#timecode").evaluate(el => el.parentElement.remove());
        assert.equal(await page.locator("section").evaluate(el => getComputedStyle(el).containerName), "none");
        console.log("Wave hit targets, icon centers, fixed seek rail, mouse and keyboard volume and native fallback passed");
    } finally { await page.close(); }
}

async function verifyBottomPlayer(browser, styles) {
    const page = await browser.newPage();
    const prefix = "PlayerBarDesktopWithBackgroundProgressBar_";
    const buttons = (...names) => names.map(name => `<button id="${name}"><svg></svg></button>`).join("");
    try {
        await page.setContent(`<!doctype html><style>
            body { margin:0; padding-top:50px }
            section { position:relative; height:80px }
            @media (max-width:767px) { section { height:66px } }
            .${prefix}sonata__test, .BaseSonataControlsDesktop_root__test,
            .BaseSonataControlsDesktop_sonataButtons__test, .${prefix}meta__test { display:flex; align-items:center }
            input { appearance:none }
            input::-webkit-slider-thumb { appearance:none; width:12px; height:12px }
            #times { transform:translate(var(--timecode-position), -120%); opacity:0 }
            </style>
            <section class="${prefix}root__test"><div class="${prefix}playerBar__test">
                <div class="ChangeTimecodeBackground_root__test" style="--track-progress:36%">
                    ${timecode("ProgressTimecode_timecodeTooltip__test")}
                    <div id="rail" class="ChangeTimecodeBackground_progressbar__test"></div>
                    <input id="seek" class="ChangeTimecodeBackground_slider__test" type="range" max="274">
                </div>
                <div class="${prefix}player__test">
                    <div class="${prefix}info__test"></div>
                    <div class="${prefix}sonata__test">
                        ${buttons("dislike")}
                        <div class="BaseSonataControlsDesktop_root__test">
                            ${buttons("shuffle")}
                            <div class="BaseSonataControlsDesktop_sonataButtons__test">
                                ${buttons("prev", "play", "next")}
                            </div>
                            ${buttons("repeat")}
                        </div>
                        ${buttons("like")}
                    </div>
                    <div class="${prefix}meta__test">
                        ${buttons("download", "lyrics", "queue", "eq", "mute")}
                    </div>
                </div>
            </div></section>`);
        await page.addStyleTag({ content: styles });
        const seek = page.locator("#seek");
        const rail = page.locator("#rail");
        for (const width of [1440, 1200, 1199, 850, 700, 631, 550, 430, 330]) {
            await page.setViewportSize({ width, height: 600 });
            const r = await rail.boundingBox();
            assert.equal(r.height, 4);
            const missed = await page.evaluate(() => [...document.querySelectorAll("button")].filter(button => {
                const rect = button.getBoundingClientRect();
                return rect.x < 0 || rect.right > innerWidth || rect.width < 24 ||
                    !button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
            }).map(button => button.id));
            assert.deepEqual(missed, [], "Bottom controls at " + width);
            const button = await page.locator("#play").boundingBox();
            if (width > 630) assert.ok(Math.abs(button.x + button.width / 2 - width / 2) < 1);
            const labels = await page.locator("#times").boundingBox();
            await verifyClocks(page, r, .36);
            for (const ratio of [0, .2, .85, 1]) {
                await page.mouse.click(r.x + ratio * r.width, r.y + 2);
                assert.ok(Math.abs(Number(await seek.inputValue()) / 274 - ratio) < .025, "seek at " + width);
            }
            assert.deepEqual(await rail.boundingBox(), r);
            assert.deepEqual(await page.locator("#times").boundingBox(), labels);
        }
        await seek.evaluate(el => { el.disabled = true; });
        assert.equal(await page.locator("section").evaluate(el => getComputedStyle(el).containerName), "none");
        console.log("Bottom player controls, embedded clocks, variable width seeking and disabled fallback passed");
    } finally { await page.close(); }
}

async function verifyDesktopNavigation(browser, styles) {
    const page = await browser.newPage();
    try {
        const links = Array.from({ length: 7 }, (_, i) =>
            `<li aria-current="${i === 6 ? "page" : "false"}"><a role="link" href="#${i}">
                <svg></svg><div class="_textContainer_native"><span>Раздел ${i}</span></div>
            </a></li>`).join("");
        await page.setContent(`<!doctype html><style>
            body { margin:0; display:flex; height:100vh }
            aside { display:flex; flex-direction:column }
            .NavbarDesktop_scrollableContainer__test { width:100%; overflow:hidden }
            .NavbarDesktop_scrollableContent__test { display:flex; flex-direction:column; width:100% }
            .NavbarDesktopUserWidget_userProfileContainer__test { display:flex; flex:none }
            .VibeResetButton_root__test { width:230px; height:48px }
            .VibeResetButton_button__test { max-width:100%; display:flex; align-items:center }
            .VibeResetButton_icon__test { flex:none }
        </style><aside class="Navbar_root__test"><div class="NavbarDesktop_root__test">
            <div class="NavbarDesktop_logoWrapper__test"><button id="expand"></button></div>
            <div class="NavbarDesktop_scrollableContainer__test"><div class="NavbarDesktop_scrollableContent__test">
                <nav class="NavbarDesktop_navigation__test"><ol>${links}
                    <li><button class="appya-sidebar-button"><svg></svg><span class="appya-sidebar-label">AppYa</span></button></li>
                </ol></nav>
            </div></div>
            <div class="NavbarDesktopUserWidget_userProfileContainer__test"><button id="account">Ю</button></div>
        </div></aside>
        <div class="VibeResetButton_root__test"><button class="VibeResetButton_button__test">
            <span class="VibeResetButton_context__test">Станция с очень длинным названием для проверки переноса</span>
            <svg class="VibeResetButton_icon__test"></svg></button></div>`);
        await page.addStyleTag({ content: styles });
        assert.equal(await page.locator("#expand").isVisible(), false);
        const dock = page.locator(".NavbarDesktop_root__test");
        const bounds = await dock.boundingBox();
        assert.ok(bounds.y > 20 && bounds.height < 600 && bounds.width <= 72);
        const linksInDock = dock.locator("li > a, li > button");
        const active = linksInDock.nth(6);
        assert.notEqual(await active.evaluate(e => getComputedStyle(e).color),
            await linksInDock.first().evaluate(e => getComputedStyle(e).color));
        for (const link of [linksInDock.first(), linksInDock.nth(7)]) {
            await link.hover();
            const label = link.locator(":scope > :last-child");
            const rect = await label.boundingBox();
            const target = await link.boundingBox();
            assert.ok(rect.x > bounds.x + bounds.width);
            assert.ok(Math.abs(rect.y + rect.height / 2 - target.y - target.height / 2) < 1);
            assert.ok(await label.evaluate(e => !e.offsetParent), "fixed label clipped by sidebar");
        }
        const button = page.locator(".VibeResetButton_button__test");
        const station = await button.boundingBox();
        const reset = await button.locator("svg").boundingBox();
        assert.ok(reset.x + reset.width <= station.x + station.width && station.height <= 48);
        await button.click();
        await page.setViewportSize({ width: 850, height: 320 });
        await page.locator("aside").evaluate(el => el.classList.add("Navbar_root_collapsed__test"));
        for (const el of [linksInDock.last(), linksInDock.first(), page.locator("#account")]) {
            await el.focus();
            assert.ok(await el.evaluate(e => {
                const r = e.getBoundingClientRect();
                return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            }));
        }
        console.log("Desktop floating navigation, expanded labels, narrow scrolling, profile and station passed");
    } finally { await page.close(); }
}

async function main() {
    const { chromium } = require(process.argv[2] || "playwright");
    const root = path.resolve(__dirname, "../..");
    const { buildYandexUI } = await import("../../scripts/build-ui.mjs");
    const surface = await buildYandexUI();
    const read = file => fs.readFileSync(path.join(root, file), "utf8");
    const assets = {
        "/equalizer.js": [read("js/sites/yandex/download-common.js"), read("js/sites/yandex/player-dom.js"),
            read("js/sites/yandex/equalizer.js"), surface.factory, read("ui/injected/yandex/equalizer.js")].join("\n"),
        "/styles.css": read("css/yandex.css") + surface.css,
    };
    const server = http.createServer((request, response) => {
        response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'");
        if (request.url === "/equalizer.js" || request.url === "/styles.css") {
            response.setHeader("Content-Type", request.url.endsWith(".js") ? "text/javascript" : "text/css");
            response.end(assets[request.url]);
        } else {
            response.setHeader("Content-Type", "text/html; charset=utf-8");
            response.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>body{background:#191919;color:white;font-family:Arial}</style><script src="/equalizer.js"></script>');
        }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    let browser;
    try {
        browser = await chromium.launch({ channel: "chrome", headless: true });
        const page = await browser.newPage({ viewport: { width: 1080, height: 880 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript(() => { window.AudioContext = window.OfflineAudioContext; });
        await page.goto(`http://127.0.0.1:${server.address().port}`);

        const iconColors = await page.evaluate(() => {
            const holder = document.createElement("div");
            holder.className = "appya-vibe-cover-container";
            holder.style.setProperty("--ym-controls-color-secondary-default-enabled", "#fff");
            document.body.append(holder);
            const colors = ["fullscreen", "lyrics"].map(key => {
                const b = document.createElement("button");
                b.className = "appya-vibe-cover-" + key;
                holder.append(b);
                const computed = getComputedStyle(b);
                return [computed.backgroundColor, computed.color, computed.backdropFilter];
            });
            holder.remove();
            return colors;
        });
        assert.deepEqual(iconColors[0], iconColors[1]);
        assert.notEqual(iconColors[0][0], "rgb(255, 255, 255)");

        async function render(params = {}) {
            return page.evaluate(async (options) => {
                const eq = window.appYaEqualizer;
                eq.resetEqualizer();
                eq.setEnabled(options.enabled !== false);
                eq.setDynamicsEnabled(options.protect !== false);
                eq.setPreamp(options.preamp || 0);
                for (const [name, value] of Object.entries(eq.defaults)) {
                    eq.setSound(name, options.sound?.[name] ?? value);
                }
                for (const [index, gain] of options.bands || []) eq.setBand(index, gain);
                const rate = options.rate || 48000;
                const length = Math.round(rate * 1.6);
                const ctx = new AudioContext(2, length, rate);
                const buffer = ctx.createBuffer(2, length, rate);
                for (let ch = 0; ch < 2; ch++) {
                    const data = buffer.getChannelData(ch);
                    for (let i = 0; i < length; i++) {
                        const amp = options.kind === "release" ? (i < rate * 0.4 ? 4 : 0.01) : (options.amplitude ?? 0.01);
                        const value = options.kind === "impulse" ? (i === Math.floor(rate * 0.5) ? 100 : 0)
                            : amp * Math.sin(2 * Math.PI * (options.frequency || 1000) * i / rate);
                        data[i] = value * (ch ? (options.right ?? 0.25) : 1);
                    }
                }
                const source = ctx.createBufferSource();
                source.buffer = buffer;
                source.connect(ctx.destination);
                await eq.whenAudioReady();
                const mode = eq.getProtectionLabel();
                source.start(0);
                const audio = await ctx.startRendering();
                const left = audio.getChannelData(0);
                const right = audio.getChannelData(1);
                let crossings = 0, latePeak = 0, peak = 0, sum = 0, count = 0, stereoError = 0, dryError = 0;
                const start = Math.round(rate * 0.8), end = Math.round(rate * 1.5);
                const delay = Math.ceil(rate * 0.005);
                for (let i = 0; i < length; i++) {
                    if (!Number.isFinite(left[i]) || !Number.isFinite(right[i])) throw new Error("Non-finite audio output");
                    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
                    if (i > rate * 0.53) latePeak = Math.max(latePeak, Math.abs(left[i]));
                    stereoError = Math.max(stereoError, Math.abs(left[i] * 0.25 - right[i]));
                    if (i >= start && i < end) {
                        sum += left[i] * left[i];
                        if (left[i - 1] < 0 && left[i] >= 0) crossings++;
                        count++;
                        dryError = Math.max(dryError, Math.abs(left[i] - buffer.getChannelData(0)[i - delay]));
                    }
                }
                const harmonics = [];
                for (let harmonic = 1; harmonic <= 8; harmonic++) {
                    let re = 0, im = 0;
                    for (let i = start; i < end; i++) {
                        const phase = 2 * Math.PI * (options.frequency || 1000) * harmonic * i / rate;
                        re += left[i] * Math.cos(phase);
                        im += left[i] * Math.sin(phase);
                    }
                    harmonics.push(re * re + im * im);
                }
                return {
                    peak, latePeak, hz: crossings / 0.7, rms: Math.sqrt(sum / count), stereoError, dryError, mode,
                    thd: Math.sqrt(harmonics.slice(1).reduce((a, b) => a + b, 0) / Math.max(1e-20, harmonics[0])),
                    preampDb: eq.effectivePreampDb
                };
            }, params);
        }

        const results = {};
        results.flat = await render();
        assert.match(results.flat.mode, /потолок/);
        assert.ok(results.flat.dryError < 1e-6, "flat EQ and quiet limiter have unity gain");
        results.preamp = await render({ preamp: 12 });
        results.preamp.gainDb = 20 * Math.log10(results.preamp.rms / results.flat.rms);
        assert.ok(Math.abs(results.preamp.gainDb - 12) < 0.02, "+12 dB actually amplifies quiet audio by 12 dB");
        results.bass = await render({ frequency: 40, amplitude: 0.4, preamp: 15.1, bands: [[0, 15], [1, 15], [2, 15]] });
        assert.equal(results.bass.preampDb, 15);
        assert.ok(results.bass.peak <= Math.pow(10, -1 / 20) + 1e-6, "boosted bass stays below the sample ceiling");
        assert.ok(results.bass.thd < 0.02, "sustained 40 Hz bass is limited without hard clipping");
        results.impulse = await render({ kind: "impulse" });
        assert.ok(Math.abs(results.impulse.peak - Math.pow(10, -1 / 20)) < 1e-6);
        assert.ok(results.impulse.stereoError < 1e-6);
        results.bypass = await render({ protect: false, preamp: 20, amplitude: 0.5 });
        assert.ok(Math.abs(results.bypass.peak - 0.5 * 10 ** (15 / 20)) < 0.001, "disabled protection leaves manual gain intact");
        results.disabled = await render({ enabled: false, preamp: 20, bands: [[0, 15], [8, 15]] });
        assert.ok(results.disabled.dryError < 1e-6, "EQ bypass preserves dry audio");
        results.release = await render({ kind: "release" });
        assert.ok(results.release.rms / results.flat.rms > 0.98, "limiter recovers after loud passages");
        for (const rate of [32000, 44100, 96000]) {
            results[`rate${rate}`] = await render({ rate, bands: [[19, 15]], amplitude: 0.5 });
            assert.ok(results[`rate${rate}`].peak < 1);
        }
        const middle = [[8, 6], [9, 6], [10, 6], [11, 6], [12, 6]];
        for (const hz of [350, 500, 700, 1000, 1400, 2000, 2800]) {
            const tone = await render({ bands: middle, frequency: hz });
            results["mid" + hz] = 20 * Math.log10(tone.rms / results.flat.rms);
            assert.ok(Math.abs(results["mid" + hz] - (hz === 350 || hz === 2800 ? 0 : 6)) < .04,
                "calibrated response at " + hz + " Hz: " + results["mid" + hz]);
        }
        results.log = await render({ sound: { master: 50 } });
        results.linear = await render({ sound: { master: 50, logarithmic: false } });
        assert.ok(Math.abs(results.log.rms / results.flat.rms - 1 / 11) < .0001);
        assert.ok(Math.abs(results.linear.rms / results.flat.rms - .5) < .0001);
        results.ceiling = await render({ sound: { ceiling: -4 }, kind: "impulse" });
        assert.ok(Math.abs(results.ceiling.peak - 10 ** (-4 / 20)) < .00001);
        results.peakNorm = await render({ sound: { normalization: "peak", gainMax: 6 } });
        assert.ok(results.peakNorm.rms / results.flat.rms > 1.75 && results.peakNorm.rms / results.flat.rms < 2);
        results.loudNorm = await render({ sound: { normalization: "replay" } });
        assert.ok(results.loudNorm.rms > results.flat.rms * 4);
        results.pitch = await render({ frequency: 400, sound: { pitch: 12 } });
        assert.ok(Math.abs(results.pitch.hz - 800) < 4, "octave shift at fixed duration");
        results.echo = await render({ sound: { echo: 50 }, kind: "impulse" });
        assert.ok(results.echo.latePeak > 0.5);
        results.reverb = await render({ sound: { reverb: 60 }, kind: "impulse" });
        assert.ok(results.reverb.latePeak > 0.5);
        results.center = await render({ right: 1, sound: { suppressVoice: true } });
        assert.equal(results.center.peak, 0);
        results.pan = await render({ sound: { balance: 100 } });
        assert.equal(results.pan.rms, 0);
        results.bypassFx = await render({ enabled: false, sound: { balance: 100, pitch: 12, bass: 90 } });
        assert.ok(results.bypassFx.dryError < 1e-6);
        // Render a two-deck switch on real audio clocks. Each deck has a
        // synthetic signal and Sonata's own preamp -> lowshelf -> volume path.
        results.mix = await page.evaluate(async () => {
            const eq = appYaEqualizer;
            eq.resetPage("general");
            eq.setEnabled(true);
            const makeDeck = () => {
                const ctx = new AudioContext(2, 57600, 48000);
                const src = ctx.createConstantSource();
                src.offset.value = .2;
                const audio = { __appYaSourceNode: src, __appYaSourceContext: ctx, currentTime: 1,
                    paused: false, duration: 300, playbackRate: 1 };
                src.mediaElement = audio;
                const preamp = ctx.createGain();
                const shelf = ctx.createBiquadFilter();
                shelf.type = "lowshelf";
                const volume = ctx.createGain();
                preamp.gain.linearRampToValueAtTime(.3, .1);
                preamp.connect(shelf).connect(volume).connect(ctx.destination);
                src.connect(preamp);
                preamp.gain.linearRampToValueAtTime(.5, .2);
                volume.gain.value = .75;
                src.start();
                return { currentAudioElement: { value: audio }, ctx, async play() {}, stop() {} };
            };
            const a = makeDeck(), b = makeDeck();
            const player = {
                firstMediaPlayer: a, secondMediaPlayer: b, currentMediaPlayer: a,
                state: { event: {} }, ticker: { clearInterval() {} },
                play() { throw new Error("unexpected native play"); }, startTimeTracking() {},
                pause() {}, resume() {}, stop() {}, swapCurrentMediaPlayer() { this.currentMediaPlayer = b; },
            };
            await eq.whenAudioReady();
            const bar = document.createElement("section");
            bar.className = "PlayerBarDesktop_root__fixture";
            bar.__reactFiber$fixture = { dependencies: { firstContext: { memoizedValue: {
                state: { currentMediaPlayer: { value: player } },
            } } } };
            document.body.append(bar);
            eq.connectTransport();
            bar.remove();
            if (!eq.getMeters().mixer) throw new Error("Transport not found");
            await player.play({ currentContextEntityPair: { entity: {}, lastChangeMethod: "moveForward" } });
            const frames = await Promise.all([a.ctx.startRendering(), b.ctx.startRendering()]);
            const levels = frames.map(buffer => [0.25, 0.5, 0.75, 1.1].map(t =>
                buffer.getChannelData(0)[Math.round(t * 48000) + 240] / .15));
            eq.setEnabled(false);
            return levels;
        });
        const [outgoing, incoming] = results.mix;
        console.log("Deck gains", JSON.stringify(results.mix));
        assert.ok(outgoing[0] > .91 && outgoing[2] < .4 && outgoing[3] < 0.00001);
        assert.ok(incoming[0] < .4 && incoming[2] > .91 && Math.abs(incoming[3] - 1) < .00001);
        for (let i = 0; i < 4; i++) assert.ok(Math.abs(outgoing[i] ** 2 + incoming[i] ** 2 - 1) < .002);
        assert.deepEqual(errors, []);
        await page.evaluate(() => {
            const eq = window.appYaEqualizer;
            eq.resetEqualizer();
            eq.resetPage("general");
            eq.setEnabled(true);
            eq.setPreamp(6);
            [0, 1, 2].forEach((index) => eq.setBand(index, 15));
            eq.toggleDesktopModal();
        });
        assert.equal(await page.locator(".yandex-opt-normalize").count(), 0);
        assert.equal(await page.locator(".yandex-studio-slider").count(), 20);
        await page.locator(".yandex-studio-preamp-slider").fill("6");
        assert.equal(await page.evaluate(() => appYaEqualizer.effectivePreampDb), 6);
        await page.locator(".yandex-opt-dynamics").uncheck();
        assert.equal(await page.evaluate(() => appYaEqualizer.dynamicsEnabled), false);
        await page.locator(".yandex-opt-dynamics").check();
        const graph = page.locator(".ya-eq-chart svg");
        const box = await graph.boundingBox();
        await page.mouse.move(box.x + 1, box.y + box.height * .2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width + 15, box.y + box.height * .8);
        await page.mouse.up();
        const drawn = await page.evaluate(() => appYaEqualizer.bands);
        assert.equal(drawn.length, 20);
        assert.ok(drawn[0] >= 9.5 && drawn[19] <= -9.5, JSON.stringify(drawn));
        assert.ok(drawn.slice(1).every((db, i) => db < drawn[i]), "fast moves must interpolate skipped bands");
        await page.mouse.click(box.x + 1, box.y + box.height * .2, { button: "right" });
        assert.equal(await page.evaluate(() => appYaEqualizer.bands[0]), 0);
        await page.mouse.move(box.x + box.width - 1, box.y + box.height * .35);
        await page.mouse.down();
        await page.mouse.move(box.x - 16, box.y + box.height * .65);
        await page.mouse.up();
        const reverse = await page.evaluate(() => appYaEqualizer.bands);
        assert.ok(reverse[19] > 4.5 && reverse[0] < -4.5 && reverse.slice(1).every((db, i) => db > reverse[i]));
        await page.evaluate(() => appYaEqualizer.setBands(Array.from({length:20}, (_, i) => [i, i < 3 ? 15 : 0])));
        assert.equal(await page.evaluate(() => appYaEqualizer.preampDb), 6);
        const buildDir = path.join(root, "build", "desktop");
        fs.mkdirSync(buildDir, { recursive: true });
        await page.screenshot({ path: path.join(buildDir, "equalizer-ui.png") });
        for (const tab of ["general", "volume", "mix", "eq"]) {
            await page.locator('[data-page="' + tab + '"]').click();
            if (tab === "general") await page.locator('[data-sound="chorus"]').fill("30");
            if (tab === "volume") await page.getByRole("button", {name: "ReplayGain", exact: true}).click();
            if (tab === "mix") {
                await page.locator('[data-sound="manualOverlap"]').fill("1350");
                await page.locator('[data-sound="manualOverlap"]').press("Enter");
            }
            await page.screenshot({ path: path.join(buildDir, "studio-" + tab + ".png") });
        }
        await page.setViewportSize({ width: 420, height: 680 });
        for (const tab of ["general", "volume", "mix", "eq"]) {
            await page.locator('[data-page="' + tab + '"]').click();
            const overflow = await page.locator(".appya-vibe-settings-dialog").evaluate(e => e.scrollWidth - e.clientWidth);
            assert.equal(overflow, 0, tab + " should only scroll horizontally within the band strip");
        }
        await page.setViewportSize({ width: 1080, height: 880 });
        const settings = await page.evaluate(() => appYaEqualizer.sound);
        assert.equal(settings.chorus, 30);
        assert.equal(settings.normalization, "replay");
        assert.equal(settings.manualOverlap, 1350);
        const bands = page.locator(".yandex-studio-slider");
        const levels = Array.from({ length: 20 }, (_, i) => i - 10);
        for (const [index, level] of levels.entries()) await bands.nth(index).fill(String(level));
        const current = () => page.evaluate(() => [...appYaEqualizer.bands]);
        assert.deepEqual(await current(), levels);
        await page.locator(".yandex-studio-btn-add-preset").click();
        const input = page.getByLabel("Название пресета");
        await input.fill("Тест <b>20</b>");
        await input.press("Enter");
        const trigger = page.locator(".yandex-studio-preset-trigger");
        assert.equal(await trigger.textContent(), "Тест <b>20</b>");
        assert.equal(await trigger.locator("b").count(), 0);
        await bands.nth(19).click({ button: "right" });
        assert.deepEqual(await current(), [...levels.slice(0, -1), 0]);
        await trigger.click();
        assert.equal(await page.locator(".yandex-studio-presets-menu").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(34, 35, 45)");
        await page.locator('[data-preset-id^="custom-"]').first().locator("button").first().click();
        assert.deepEqual(await current(), levels);
        await trigger.click();
        await page.locator("[data-del-id]").click();
        await page.locator(".yandex-preset-del").click();
        assert.equal(await page.locator('[data-preset-id^="custom-"]').count(), 0);
        assert.deepEqual(await current(), levels.map(() => 0));
        await trigger.press("Escape");
        assert.equal(await trigger.getAttribute("aria-expanded"), "false");
        assert.equal(await page.locator(".yandex-eq-switch").count(), 0);
        await page.setViewportSize({ width: 950, height: 460 });
        await bands.first().hover();
        const initial = await current();
        await page.mouse.wheel(0, 180);
        await page.waitForFunction(() => document.querySelector(".appya-vibe-settings-dialog").scrollTop > 0);
        assert.deepEqual(await current(), initial);
        await page.setViewportSize({ width: 1080, height: 880 });
        assert.equal(await bands.count(), 20);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".appya-vibe-settings-dialog").count(), 0);
        assert.deepEqual(errors, []);
        const desktopStyles = assets["/styles.css"] + read("desktop/mod/styles.css") +
            read("desktop/mod/vibe-controls.css") + read("desktop/mod/player-bar.css") + read("desktop/mod/desktop-theme.css") + read("desktop/mod/client-surfaces.css");
        await verifyWave(browser, desktopStyles);
        await verifyBottomPlayer(browser, desktopStyles);
        await verifyDesktopNavigation(browser, desktopStyles);
        for (const blocked of [false, true]) await verifyLiveEdits(browser, page.url(), blocked);
        fs.writeFileSync(path.join(buildDir, "equalizer-audio-results.json"), JSON.stringify(results, null, 2));
        console.log(JSON.stringify(results, null, 2));
        console.log("PASS: Web Audio, calibrated bands, limiter, preamp, stereo, effects, normalization, logarithmic volume, transitions, presets and four responsive tabs");
    } finally {
        if (browser) await browser.close();
        await new Promise((resolve) => server.close(resolve));
    }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
