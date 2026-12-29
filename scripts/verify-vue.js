"use strict";

// Browser-level checks of the packaged ES modules. No site, user profile or media network is used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const engines = require(process.argv[2] || "playwright");
const root = path.resolve(__dirname, "..");
const out = path.join(root, ".cache/verification/vue");
const base = "https://appya.invalid/";
fs.mkdirSync(out, { recursive: true });

function installFixture() {
    const values = { app_setting: { unknown: 48, audioQuality: "high", downloadFolder: "music/", downlodadCount: 3 } };
    const calls = [];
    const site = "youtube";
    const entity = {
        source: site, type: "video", id: "0123456789A", title: "Тишина на высоте. Путешествие к вершинам Алтая",
        author: "Студия Север", bestThumbnail: { url: "/icons/logo.png", width: 1280, height: 720 },
        items: [{ id: "clip:1", kind: "video", representations: [360, 720, 1080].map(height => ({
            id: "video" + height, kind: "video", url: "https://r.googlevideo.com/video?itag=" + height,
            height, role: "muxed", hasAudio: true, hasVideo: true, container: "mp4",
        })) }],
    };
    const context = {
        supported: true, source: site, entity, selectedFormatId: "video720",
        capabilities: { downloadAudio: true, downloadVideo: true, downloadThumbnail: true },
    };
    const jobs = [{ title: "Другой трек", kind: "audio", taskId: "audio", generation: 1, state: "downloading", percent: 43 }];
    globalThis.fixture = { values, calls, context };
    const api = globalThis.chrome ??= {};
    Object.assign(api, {
        storage: {
            local: {
                get: () => structuredClone(values),
                set: patch => Object.assign(values, structuredClone(patch)),
            },
        },
        runtime: {
            getManifest: () => ({ version: "4.0.4" }),
            openOptionsPage: () => calls.push("options"),
            sendMessage(message) {
                if (message.action === "appya.media.queue.get") return { success: true, jobs };
                if (message.action === "appya.media.cancel") jobs.splice(0, 1);
                return { success: true };
            },
        },
        tabs: {
            query: () => [{ id: 11, url: "https://www.youtube.com/watch?v=0123456789A" }],
            sendMessage(_id, command) {
                calls.push(command);
                if (command.action === "appya.get-page-context") return structuredClone(context);
                return { success: true, formatId: command.formatId };
            },
        },
    });
}

async function checkWidths(page, widths) {
    for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(() => {
            const html = globalThis.document.documentElement;
            const container = globalThis.document.querySelector(".au");
            return Math.max(html.scrollWidth - html.clientWidth, container.scrollWidth - container.clientWidth);
        });
        assert.equal(overflow, 0, "Horizontal overflow at width " + width);
    }
}

async function verify(name) {
    const browser = await engines[name].launch({ headless: true });
    const target = name === "chromium" ? "chrome" : name;
    const errors = [];
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 970 } });
        page.on("pageerror", error => errors.push(error.message));
        page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
        page.setDefaultTimeout(4000);
        await page.route("**/*", route => {
            const url = route.request().url();
            const file = url.slice(base.length);
            if (!url.startsWith(base) || !/^(?:html|assets|icons)\/[\w.-]+\.(?:js|css|html|png)$/.test(file))
                return route.abort();
            return route.fulfill({
                path: path.join(root, "dist", target, file),
                headers: { "content-security-policy": "default-src 'self'; object-src 'none'; script-src 'self'" },
            });
        });
        await page.addInitScript(installFixture);
        const capture = state => page.screenshot({ path: path.join(out, target + "-" + state + ".png"), fullPage: true });
        await page.goto(base + "html/options.html");
        await page.waitForSelector("#settingsForm");
        assert.equal(await page.inputValue("#audioQuality"), "nq");
        assert.equal(await page.inputValue("#downloadCount"), "3");
        await capture("options");
        await page.selectOption("#audioQuality", "lossless");
        await page.selectOption("#coverResolution", "1000");
        await page.click('[data-var="%artist%"]');
        await page.click('[data-var="%album%"]');
        await page.click("#numberingTracks");
        await page.click("#aiSuspicion");
        await page.selectOption("#appya_youtube_quality", "1080");
        assert.match(await page.textContent("#trackExample"), /^01\. .+\.flac$/);
        await capture("edited");
        await page.click('button[type="submit"]');
        await page.waitForSelector(".saved-state");
        const saved = await page.evaluate(() => globalThis.fixture.values);
        assert.equal(saved.app_setting.downloadFolder, "music/%artist%/%album%/");
        assert.equal(saved.app_setting.coverQuality, 1000);
        assert.equal(saved.app_setting.unknown, 48);
        assert.equal(saved.app_setting.aiSuspicion, true);
        assert.equal(saved.appya_youtube_quality, "1080");
        await checkWidths(page, [1080, 941, 781, 660, 480, 375, 320]);
        await capture("small");
        await page.setViewportSize({ width: 376, height: 600 });
        await page.goto(base + "html/popup.html");
        await page.waitForSelector(".quality-select");
        assert.equal(await page.inputValue(".quality-select"), "video720");
        await capture("popup");
        await page.selectOption(".quality-select", "video1080");
        await page.click("#settingsButton");
        await page.waitForSelector(".quick-settings select");
        await capture("quick");
        await page.click("#siteOptions");
        await page.click("#homeButton");
        await page.click(".queue-item button");
        await page.waitForSelector(".queue-item", { state: "hidden" });
        await page.click('[data-label="Скачать видео"]');
        await page.waitForSelector(".status");
        const calls = await page.evaluate(() => globalThis.fixture.calls);
        assert.ok(calls.includes("options"));
        assert.ok(calls.some(item => item.action === "appya.download-current-media" && item.formatId === "video1080"));
        await checkWidths(page, [376, 340, 320]);
        assert.deepEqual(errors, []);
        console.log(name, browser.version(), "settings, popup, CSP and layout passed");
    } catch (error) {
        console.error(errors.slice(0, 5));
        throw error;
    } finally { await browser.close(); }
}

(async () => {
    for (const engine of ["chromium", "firefox"]) await verify(engine);
})().catch(error => { console.error(error); process.exitCode = 1; });
