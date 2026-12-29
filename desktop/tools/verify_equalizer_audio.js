"use strict";

// Optional real-browser DSP verification. Uses an existing Playwright installation:
// node desktop/tools/verify_equalizer_audio.js [path-to-playwright-or-playwright-core]
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

async function main() {
    const { chromium } = require(process.argv[2] || "playwright");
    const root = path.resolve(__dirname, "../..");
    const { buildYandexUI } = await import("../../scripts/build-ui.mjs");
    const surface = await buildYandexUI();
    const read = file => fs.readFileSync(path.join(root, file), "utf8");
    const assets = {
        "/equalizer.js": [read("js/sites/yandex/equalizer.js"), surface.factory, read("ui/injected/yandex/equalizer.js")].join("\n"),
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

        async function render(params = {}) {
            return page.evaluate(async (options) => {
                const eq = window.appYaEqualizer;
                eq.resetEqualizer();
                eq.setEnabled(options.enabled !== false);
                eq.setDynamicsEnabled(options.protect !== false);
                eq.setPreamp(options.preamp || 0);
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
                        data[i] = value * (ch ? 0.25 : 1);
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
                let peak = 0, sum = 0, count = 0, stereoError = 0, dryError = 0;
                const start = Math.round(rate * 0.8), end = Math.round(rate * 1.5);
                const delay = Math.ceil(rate * 0.005);
                for (let i = 0; i < length; i++) {
                    if (!Number.isFinite(left[i]) || !Number.isFinite(right[i])) throw new Error("Non-finite audio output");
                    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
                    stereoError = Math.max(stereoError, Math.abs(left[i] * 0.25 - right[i]));
                    if (i >= start && i < end) {
                        sum += left[i] * left[i];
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
                    peak, rms: Math.sqrt(sum / count), stereoError, dryError, mode,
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
        assert.equal(results.bass.preampDb, 15.1);
        assert.ok(results.bass.peak <= Math.pow(10, -1 / 20) + 1e-6, "boosted bass stays below the sample ceiling");
        assert.ok(results.bass.thd < 0.02, "sustained 40 Hz bass is limited without hard clipping");
        results.impulse = await render({ kind: "impulse" });
        assert.ok(Math.abs(results.impulse.peak - Math.pow(10, -1 / 20)) < 1e-6);
        assert.ok(results.impulse.stereoError < 1e-6);
        results.bypass = await render({ protect: false, preamp: 20, amplitude: 0.5 });
        assert.ok(results.bypass.peak > 4.9, "disabled protection leaves manual gain intact");
        results.disabled = await render({ enabled: false, preamp: 20, bands: [[0, 15], [8, 15]] });
        assert.ok(results.disabled.dryError < 1e-6, "EQ bypass preserves dry audio");
        results.release = await render({ kind: "release" });
        assert.ok(results.release.rms / results.flat.rms > 0.98, "limiter recovers after loud passages");
        for (const rate of [32000, 44100, 96000]) {
            results[`rate${rate}`] = await render({ rate, bands: [[19, 15]], amplitude: 0.5 });
            assert.ok(results[`rate${rate}`].peak < 1);
        }
        assert.deepEqual(errors, []);
        await page.evaluate(() => {
            const eq = window.appYaEqualizer;
            eq.resetEqualizer();
            eq.setPreamp(15.1);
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
        const buildDir = path.join(root, "build", "desktop");
        fs.mkdirSync(buildDir, { recursive: true });
        await page.screenshot({ path: path.join(buildDir, "equalizer-ui.png") });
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
        await page.locator('[data-preset-id^="custom-"] > button:first-child').click();
        assert.deepEqual(await current(), levels);
        await trigger.click();
        await page.locator("[data-del-id]").click();
        await page.locator(".yandex-preset-del").click();
        assert.equal(await page.locator('[data-preset-id^="custom-"]').count(), 0);
        assert.deepEqual(await current(), levels.map(() => 0));
        await trigger.press("Escape");
        assert.equal(await trigger.getAttribute("aria-expanded"), "false");
        await page.locator(".yandex-eq-switch").uncheck();
        assert.equal(await bands.count(), 0);
        await page.locator(".yandex-eq-switch").check();
        assert.equal(await bands.count(), 20);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".appya-vibe-settings-dialog").count(), 0);
        assert.deepEqual(errors, []);
        fs.writeFileSync(path.join(buildDir, "equalizer-audio-results.json"), JSON.stringify(results, null, 2));
        console.log(JSON.stringify(results, null, 2));
        console.log("PASS: native WebAudio renders, limiter, preamp, bypass, stereo, sample rates, all 20 bands, presets and UI controls");
    } finally {
        if (browser) await browser.close();
        await new Promise((resolve) => server.close(resolve));
    }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
