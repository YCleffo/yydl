"use strict";

// Test the actual extension worker, popup, site styles and MAIN-world player.
// Use an empty browser profile. All site requests are fulfilled locally.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.argv[2] || "playwright-core");
const root = path.resolve(__dirname, "..");
const search = `<style>
    html { color: white; font: 14px sans-serif; background: #111 }
    .QualitySettingsModal_root__fixture { margin: auto; width: 100%; max-width: 430px; padding: 24px; background: #191919 }
    .QualitySettings_equalizer__fixture { max-width: 430px }
    </style><section class="PlayerBarDesktopWithBackgroundProgressBar_root__fixture">
    <div class="PlayerBarDesktopWithBackgroundProgressBar_meta__fixture"><button>⋯</button></div>
    <button data-test-id="PLAY_BUTTON">Play</button></section><textarea></textarea>
    <div class="QualitySettingsModal_root__fixture"><div class="QualitySettings_equalizer__fixture">
    <div class="Equalizer_header__fixture">Эквалайзер <button role="switch" aria-checked="true"></button></div>
    <div class="Equalizer_equalizer__fixture">Native</div></div></div>`;
const wave = `<div class="VibePage_root__fixture">
    <div class="VibeResetButton_root__test" style="display:flex;height:44px;align-items:center">
        <button class="VibeContextButton_trigger__test">Моя волна</button>
    </div>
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
        await page.setViewportSize({ width: 38, height: 600 });
        await page.goto("chrome-extension://" + base + "/html/popup.html");
        await page.locator("#app > *").first().waitFor();
        assert.equal(await page.evaluate(() => globalThis.document.body.offsetWidth), 416, "popup must grow beyond the initial viewport");
        await page.setViewportSize({ width: 1280, height: 940 });
        await page.goto("chrome-extension://" + base + "/html/options.html");
        await page.locator("#app > *").first().waitFor();
        await worker.evaluate(() => globalThis.chrome.action.openPopup());
        await page.waitForFunction(() => {
            const [popup] = globalThis.chrome.extension.getViews({ type: "popup" });
            return popup?.document.querySelector("#app > *") && popup.innerWidth === 416 && popup.innerHeight > 100;
        });
        const popupSize = await page.evaluate(() => {
            const [popup] = globalThis.chrome.extension.getViews({ type: "popup" });
            const size = [popup.innerWidth, popup.innerHeight, popup.document.documentElement.scrollWidth];
            popup.close();
            return size;
        });
        assert.equal(popupSize[0], popupSize[2]);
        console.log("Popup, options and native action size passed", popupSize);
        await page.goto(site + "search?test");
        await page.locator('[data-appya-download="player"]').waitFor({ state: "attached" });
        const toggle = page.locator('[data-test-id="PLAY_BUTTON"]');
        await toggle.evaluate(button => {
            button.addEventListener("click", () => { button.dataset.count = String(Number(button.dataset.count || 0) + 1); });
        });
        await toggle.click();
        assert.equal(await toggle.evaluate(el => el === el.ownerDocument.activeElement), false);
        await page.keyboard.down("Space");
        await page.keyboard.down("Space");
        await page.keyboard.up("Space");
        assert.equal(await toggle.getAttribute("data-count"), "2");
        await page.locator("textarea").focus();
        await page.keyboard.press("Space");
        assert.equal(await page.locator("textarea").inputValue(), " ");
        assert.equal(await toggle.getAttribute("data-count"), "2");
        await page.locator(".yandex-native-eq-replacement > *").first().waitFor({ state: "attached" });
        assert.equal(await page.locator(".Equalizer_equalizer__fixture").isVisible(), false);
        const studio = page.locator(".yandex-native-eq-replacement");
        assert.equal(await studio.locator("[data-page]").count(), 4);
        assert.equal(await studio.locator(".yandex-studio-slider").count(), 20);
        const size = await studio.locator(".yandex-studio-bands-scroll").evaluate(e => [e.clientWidth, e.scrollWidth]);
        assert.ok(size[0] >= 792 && size[1] === size[0], "Native sound modal clips the EQ " + size);
        for (const name of ["general", "volume", "mix", "eq"]) await studio.locator('[data-page="' + name + '"]').click();
        const modes = await page.evaluate(async () => {
            const eq = globalThis.appYaEqualizer;
            const test = async blocked => {
                const ctx = new globalThis.AudioContext();
                if (blocked) Object.defineProperty(ctx, "audioWorklet", { value: null });
                const silence = ctx.createGain();
                silence.gain.value = 0;
                silence.connect(ctx.destination);
                await eq.whenAudioReady();
                const mode = eq.getMeters().mode;
                await ctx.close();
                return mode;
            };
            return [await test(false), await test(true)];
        });
        assert.deepEqual(modes, ["worklet", "compatibility"]);
        console.log("Player, four studio tabs, desktop layout and both audio paths passed", size);
        const collection = `<style>
            body { margin:0; display:grid; height:100vh; grid-template: "nav main" 1fr "nav bar" 80px / 160px 1fr }
            main { grid-area:main; position:relative; overflow:hidden }
            footer { grid-area:bar; display:grid; place-items:center }
            </style>
            <aside><ul class="NavbarDesktop_navigationGroup__fixture"><li><a href="/">Моя волна</a></li></ul></aside>
            <main class="CommonLayout_content__fixture"><div>Коллекция</div></main>
            <footer class="CommonLayout_playerBar__fixture" data-test-id="PLAYERBAR_DESKTOP">
                <button data-test-id="PAUSE_BUTTON">Pause</button>
            </footer>`;
        await page.evaluate(html => {
            globalThis.history.pushState(null, "", "/collection");
            const doc = globalThis.document;
            doc.body.innerHTML = html;
            doc.querySelector("footer button").onclick = event => {
                const button = event.currentTarget;
                button.dataset.count = String(Number(button.dataset.count || 0) + 1);
            };
            doc.querySelector("aside a").onclick = event => { event.preventDefault(); doc.body.dataset.home = "clicked"; };
            const items = Array.from({ length: 32 }, (_, id) => ({ id, type: "WAVE", data: { title: "Станция " + id } }));
            items[0].data.seeds = ["artist:42"];
            doc.querySelector("main").__reactFiber$fixture = { memoizedProps: { value: { isRootModel: true, wheel: { items } } } };
        }, collection);
        const recs = page.locator(".yandex-nav-vibe-recs button");
        await recs.waitFor();
        const player = await page.locator("footer button").elementHandle();
        const before = await player.boundingBox();
        assert.ok(before);
        await recs.click();
        await page.locator(".yandex-radio-item").last().waitFor();
        assert.equal(new URL(page.url()).hash, "#appya/stations");
        assert.equal(await page.locator(".yandex-radio-item").count(), 32);
        await page.keyboard.down("Space");
        await page.keyboard.down("Space");
        await page.keyboard.up("Space");
        assert.equal(await player.getAttribute("data-count"), "1", "Space on the focused page must pause exactly once");
        await page.locator(".yandex-radio-item").first().focus();
        await page.keyboard.press("Space");
        assert.equal(await player.getAttribute("data-count"), "2", "Space on a card must not select a station");
        const stations = page.locator(".appya-stations-page");
        assert.equal(await stations.locator("input, nav, [role=tab]").count(), 0);
        assert.equal(await stations.locator("h1").textContent(), "Рекомендации");
        await page.setViewportSize({ width: 1920, height: 1024 });
        const grid = await stations.locator(".appya-station-grid").boundingBox();
        const panel = await stations.boundingBox();
        assert.ok(grid.width >= panel.width - 60 && grid.width > 1500);
        await page.setViewportSize({ width: 1280, height: 940 });
        const scroll = page.locator(".appya-stations-scroll");
        const offset = await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
        assert.ok(offset > 0);
        assert.deepEqual(await player.boundingBox(), before);
        await player.click();
        await recs.click();
        await page.locator(".appya-page-frame").waitFor({ state: "detached" });
        assert.equal(new URL(page.url()).hash, "");
        await page.goForward();
        await scroll.waitFor();
        assert.equal(await scroll.evaluate(el => el.scrollTop), offset);
        assert.equal(await page.locator(".appya-page-frame").count(), 1);
        await page.keyboard.press("Alt+ArrowLeft");
        await page.locator(".appya-page-frame").waitFor({ state: "detached" });
        assert.deepEqual(await player.boundingBox(), before);
        assert.equal(await page.locator("body").getAttribute("data-home"), null);
        assert.equal(new URL(page.url()).pathname, "/collection");
        console.log("Full-width station grid, scroll restoration and original player position passed");
        for (let pass = 0; pass < 2; pass++) {
            await page.evaluate(html => {
                globalThis.history.pushState(null, "", "/");
                globalThis.document.body.innerHTML = html;
                const badge = globalThis.document.querySelector(".VibeResetButton_root__test");
                badge.__reactFiber$test = { return: { memoizedProps: {
                    context: "Любимое", isResetAvailable: true,
                    onReset() { badge.dataset.resets = String(Number(badge.dataset.resets || 0) + 1); },
                } } };
            }, wave);
            for (const selector of ['[data-appya-vibe-action="equalizer"]', '[data-appya-vibe-action="fullscreen"]',
                '[data-appya-download="vibe-player"]', ".yandex-vibe-grid"]) {
                await page.locator(selector).waitFor({ state: "attached" });
                assert.equal(await page.locator(selector).count(), 1);
            }
            const badge = page.locator(".VibeResetButton_root__test");
            const reset = badge.locator(".appya-station-reset");
            await reset.waitFor({ state: "attached" });
            await badge.hover();
            await reset.hover();
            await reset.click();
            assert.equal(await badge.getAttribute("data-resets"), "1");
            await badge.evaluate(el => {
                el.__reactFiber$test.return.memoizedProps.isResetAvailable = false;
                el.firstElementChild.firstChild.data = "Обычная волна";
            });
            await reset.waitFor({ state: "detached" });
            await badge.evaluate(el => {
                el.__reactFiber$test.return.memoizedProps.isResetAvailable = true;
                el.firstElementChild.firstChild.data = "Любимое";
            });
            await reset.waitFor({ state: "attached" });
            await badge.evaluate(el => {
                el.innerHTML = '<button class="VibeResetButton_button__test" data-test-id="RESET_VIBE_CONTEXT_BUTTON">×</button>';
            });
            await page.waitForTimeout(150);
            assert.equal(await badge.locator("button").count(), 1);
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
