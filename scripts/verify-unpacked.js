"use strict";

// Test the actual extension worker, popup, site styles and MAIN-world player.
// Use an empty browser profile. All site requests are fulfilled locally.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.argv[2] || "playwright-core");
const root = path.resolve(__dirname, "..");
const search = `<section class="PlayerBarDesktopWithBackgroundProgressBar_root__fixture">
    <div class="PlayerBarDesktopWithBackgroundProgressBar_meta__fixture"><button>⋯</button></div></section>
    <div class="QualitySettingsModal_root__fixture"><div class="QualitySettings_equalizer__fixture">
    <div class="Equalizer_header__fixture">Эквалайзер <button role="switch" aria-checked="true"></button></div>
    <div class="Equalizer_equalizer__fixture">Native</div></div></div>`;
const wave = `<div class="VibePage_root__fixture">
    <section class="VibePage_wheel__fixture"><section class="WheelDesktop_root__fixture">
    <div class="swiper-wrapper WheelDesktop_wrapper__fixture">
    <div class="swiper-slide WheelDesktop_slide__fixture"><a href="/album/1/track/2"></a></div>
    </div></section></section>
    <section class="VibePlayerBar_root__fixture VibePage_player__fixture">
    <div class="AlbumCover_coverContainer__fixture"><a class="AlbumCover_link__fixture"></a></div>
    <div class="VibePlayerBar_progress__fixture"><button aria-label="Не нравится"></button>
    <button aria-label="Нравится"></button><button aria-haspopup="menu"></button></div>
    </section></div>`;

async function verify(dir) {
    const context = await chromium.launchPersistentContext("", {
        channel: "chromium", headless: true, args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
    });
    try {
        const errors = [];
        const site = "https://music.yandex.ru/";
        await context.route(/^https?:/, route => route.fulfill(route.request().url() === site + "search?test"
            ? { contentType: "text/html", body: '<!doctype html><html><meta charset="utf-8"><body>' + search + "</body></html>" }
            : { contentType: "application/json", body: "{}" }));
        const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 8000 });
        const base = new URL(worker.url()).host;
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
        page.on("console", event => {
            if (event.type() === "error") console.error(event.text().slice(0, 220));
        });
        console.log("Extension", path.relative(root, dir) || "checkout", new URL(worker.url()).pathname);
        await page.goto("chrome-extension://" + base + "/html/popup.html");
        await page.locator("#app > *").first().waitFor();
        await page.goto("chrome-extension://" + base + "/html/options.html");
        await page.locator("#app > *").first().waitFor();
        console.log("Popup and options mounted");
        await page.goto(site + "search?test");
        await page.locator('[data-appya-download="player"]').waitFor({ state: "attached" });
        await page.locator(".yandex-native-eq-replacement > *").first().waitFor({ state: "attached" });
        assert.equal(await page.locator(".Equalizer_equalizer__fixture").isVisible(), false);
        console.log("Search, player control and studio loaded");
        for (let pass = 0; pass < 2; pass++) {
            await page.evaluate(html => {
                globalThis.history.pushState(null, "", "/");
                globalThis.document.body.innerHTML = html;
            }, wave);
            for (const selector of ['[data-appya-vibe-action="equalizer"]', '[data-appya-vibe-action="fullscreen"]',
                '[data-appya-download="vibe-player"]', ".yandex-vibe-grid"]) {
                await page.locator(selector).waitFor({ state: "attached" });
                assert.equal(await page.locator(selector).count(), 1);
            }
        }
        await page.locator('[data-appya-vibe-action="equalizer"]').click();
        await page.locator(".appya-vibe-settings-overlay").waitFor();
        console.log("Wave home, remount and equalizer passed");
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
}

(async () => {
    await verify(root);
    await verify(path.join(root, "dist/chrome"));
})().catch(error => { console.error(error); process.exitCode = 1; });
