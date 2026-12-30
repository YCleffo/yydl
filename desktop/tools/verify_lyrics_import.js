"use strict";

// End-to-end check of the packaged main process, preload and Vue renderer.
// The profile, song, sources, external links and file picker are all isolated.
const { app, BrowserWindow, shell, session, dialog, protocol } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "../../.cache/verification");
fs.mkdirSync(root, { recursive: true });
const profile = fs.mkdtempSync(path.join(root, "lyrics-import-"));
app.setPath("userData", profile);
process.env.LOCALAPPDATA = process.env.APPDATA = profile;
protocol.registerSchemesAsPrivileged([{ scheme: "music-application", privileges: { secure: true, standard: true } }]);

const track = { title: "Тайнами", artist: "The Adresov", duration: 168.494 };
const lrc = "[ti:Тайнами]\n[ar:The Adresov]\n[length:02:48]\n[00:08.05]Первая проверка.\n[00:12.44]Второе предложение.";
const input = path.join(profile, "fixture.lrc");
fs.writeFileSync(input, lrc);

let choices = 0;
const targets = [];
dialog.showOpenDialog = async (_, options) => {
    choices++;
    assert.deepEqual(options.filters[0].extensions, ["lrc", "txt"]);
    return { canceled: false, filePaths: [input] };
};
shell.openExternal = async url => { targets.push(new URL(url).hostname); };
globalThis.fetch = async (url, options) => {
    const { hostname, pathname } = new URL(url);
    assert.equal(options.credentials, "omit");
    if (hostname === "lrclib.net") return Response.json([]);
    if (hostname === "txtsong.ru")
        return new Response('<h1>Текст песни The Adresov - Тайнами</h1><div class="song-text">Пример.<br>Вариант.</div>');
    if (hostname === "www.lyricsify.com") return new Response(pathname === "/search"
        ? '<a href="/lyric/the-adresov/taynami.555">The Adresov - Тайнами</a>'
        : '<title>The Adresov - Тайнами LRC [02:48] - Lyrics Download</title><div id="lyrics_555_details">' + lrc + "</div>");
    return new Response(null, { status: 404 });
};

async function verify() {
    const bundle = process.argv[2] ? path.resolve(process.argv[2]) : path.join(profile, "mod");
    if (!process.argv[2]) {
        const { buildDesktopModules } = require("../../scripts/build-desktop-mod");
        fs.mkdirSync(bundle);
        for (const [file, bytes] of Object.entries(await buildDesktopModules())) fs.writeFileSync(path.join(bundle, file), bytes);
        fs.copyFileSync(path.resolve(__dirname, "../../js/sites/yandex/equalizer.js"), path.join(bundle, "equalizer.js"));
    }
    protocol.handle("music-application", () => new Response(
        '<header style="height:64px" class="HeaderDesktop_userControls__test"></header>' +
        '<section class="PlayerBarDesktop_root__test"><div class="PlayerBarDesktop_meta__test"></div></section>',
        { headers: { "content-type": "text/html;charset=utf-8" } }));
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] },
        (_, reply) => reply({ cancel: true }));
    require(path.join(bundle, "main.js"));
    const win = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: {
        backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false,
    } });
    const run = js => win.webContents.executeJavaScript(js, true).catch(error => {
        throw new Error("Renderer check failed at " + js.trim().slice(0, 115), { cause: error });
    });
    async function until(condition) {
        const deadline = Date.now() + 5000;
        while (!await run(condition)) {
            assert.ok(Date.now() < deadline, condition);
            await delay(50);
        }
    }
    await win.loadURL("music-application://desktop/");
    await until("typeof window.appYaDesktop?.importLyrics === 'function'");
    await run("window.meta = " + JSON.stringify(track));
    const found = await run("appYaDesktop.lookupLyrics(meta)");
    assert.equal(found.provider, "Lyricsify");
    assert.deepEqual(found.lines.map(line => line.fromSec), [8.05, 12.44]);
    const file = await run("appYaDesktop.importLyrics(meta)");
    assert.equal(file.provider, "Мой LRC");
    assert.deepEqual(file.lines, found.lines);
    assert.equal(await run("appYaDesktop.importLyrics(meta,'[ti:Wrong]\\n[00:01]Ошибка')"), false);
    const plain = await run("appYaDesktop.importLyrics(meta,'Пример строки.\\nВторая строка.')");
    assert.ok(plain.imported && plain.untimed);
    assert.deepEqual(plain.lines.map(line => line.text), ["Пример строки.", "Вторая строка."]);
    assert.equal(choices, 1);
    for (const site of ["YouTube", "Genius", "TxTsong", "Lyricsify"])
        assert.equal(await run("appYaDesktop.openLyricsSource(meta," + JSON.stringify(site) + ")"), true);
    assert.deepEqual(targets, ["www.youtube.com", "genius.com", "txtsong.ru", "www.lyricsify.com"]);
    console.log("OK: packaged IPC, track validation, file selection, pasted text and source links");

    await run(`
        window.one = selector => document.querySelector(selector);
        window.model = { isRootModel: true, sonataState: { isPlaying: false, position: 9, duration: meta.duration,
            entityMeta: { id: 101, title: meta.title, artists: [{ name: meta.artist }] } } };
        one("section.PlayerBarDesktop_root__test").__reactFiber$test = {
            memoizedProps: { value: model }, return: { memoizedProps: { value: { state: { queueState: {} } } } }
        };
        void 0;
    `);
    await until('one(".appYa-mini-line")?.textContent === "Первая проверка."');
    await run('one(".appYa-lyrics-trigger").click()');
    await until('!!one(".appYa-lyrics .appYa-sources button")');
    await run('one(".appYa-lyrics .appYa-sources button").click()');
    await until('!!one(".appYa-choice-popup [data-value=paste]")');
    await run('one(".appYa-choice-popup [data-value=paste]").click()');
    await until('!!one(".appYa-paste-lyrics:modal textarea")');
    await run(`
        const area = one(".appYa-paste-lyrics textarea");
        area.value = "[00:03]Короткий тест.\\n[00:15]Другая фраза.";
        area.dispatchEvent(new Event("input", { bubbles: true }));
    `);
    await run('one(".appYa-paste-lyrics button[type=submit]").click()');
    await until('!one(".appYa-paste-lyrics") && one(".appYa-mini-line")?.textContent === "Короткий тест."');
    assert.equal(await run('one(".appYa-lyrics [role=status]").textContent'), "Мой LRC");
    console.log("OK: packaged Vue -> preload -> main -> player, no external connections");

    if (process.argv.includes("--lite")) {
        const settings = await run("appYaDesktop.getSettings()");
        assert.ok(settings.lyricsLite && !settings.lyricsAnalysis);
        assert.deepEqual(await run("Object.keys(appYaDesktop).filter(k => /recognizeLyrics|deepLyrics|lyricsModel|LyricsAudio|warmLyrics|savedLyrics/i.test(k))"), []);
        const updated = await run("appYaDesktop.updateSettings({lyricsAnalysis:true,lyricsDeepMode:'max'})");
        assert.equal(updated.lyricsAnalysis, false);
        assert.equal(updated.lyricsDeepMode, "manual");
        await until('!!one(".appYa-lyrics .appYa-lyrics-edit")');
        await run('one(".appYa-lyrics .appYa-lyrics-edit").click()');
        await until('!!one(".appYa-edit-row button")');
        await run('one(".appYa-edit-row button").click()');
        await until('one(".appYa-edit-row button")?.dataset.time === "0:09.0"');
        await until('!!one(".appYa-settings-fallback")');
        await run('one(".appYa-settings-fallback").click()');
        await until('!!one("#appya-lyrics-check")');
        assert.equal(await run('!!one("#appya-deep-mode, #appya-lyrics-mode, #appya-lyrics-before-play")'), false);
        assert.ok(!fs.existsSync(path.join(profile, "AppYa", "mod", "models")));
        console.log("OK: Lite manual marking, settings and no audio/model bridge");
        app.quit();
        return;
    }
    const output = path.join(profile, "export.lrc");
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
    const recording = { ...track, id: "102", title: "Тест библиотеки" };
    const sample = { generated: true, lines: [
        { fromSec: 8.05, text: "Первая проверка.", words: [
            { fromSec: 8.05, toSec: 9.1, text: "Первая" },
            { fromSec: 9.1, toSec: 10.3, text: "проверка." },
        ] },
        { fromSec: 12.44, text: "Вторая строка." },
    ] };
    await run("window.recording = " + JSON.stringify(recording));
    assert.ok(await run("appYaDesktop.saveLyrics(recording," + JSON.stringify(sample) + ")"));
    assert.deepEqual((await run("appYaDesktop.savedLyrics(recording)")).lines, sample.lines);
    await run(`
        model.sonataState.entityMeta = { id: 102, title: recording.title, artists: [{ name: recording.artist }] };
        void 0;
    `);
    await until('parseInt(one(".appYa-karaoke > span")?.style.getPropertyValue("--sung")) > 60');
    await run('if (!one(".appYa-lyrics .appYa-sources button")) one(".appYa-lyrics-trigger").click()');
    await until('!!one(".appYa-lyrics .appYa-sources button")');
    await run('one(".appYa-lyrics .appYa-sources button").click()');
    await until('!!one(".appYa-choice-popup [data-value=details]")');
    await run('one(".appYa-choice-popup [data-value=details]").click()');
    await until('one(".appYa-search-report:modal")?.innerText.includes("Whisper")');
    await run('one(".appYa-search-report:modal button").click()');
    await run('one(".appYa-lyrics .appYa-lyrics-edit").click()');
    await until('!!one(".appYa-lyrics-editor .appYa-pencil")');
    await run('one(".appYa-lyrics-editor .appYa-pencil").click()');
    await until('!!one(".appYa-edit-row input")');
    await run(`
        const edit = one(".appYa-edit-row input");
        edit.value = "Моя проверка.";
        edit.dispatchEvent(new Event("input", { bubbles: true }));
        edit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        void 0;
    `);
    await until('appYaDesktop.savedLyrics(recording).then(o => o?.lines[0].text === "Моя проверка.")');
    await run('one(".appYa-edit-footer button:last-child").click()');
    await until('one(".appYa-lyrics-editor [role=status]")?.textContent === "Файл сохранён"');
    assert.ok(fs.readFileSync(output, "utf8").includes("[00:08.050]Моя проверка."));
    const loaded = new Promise(resolve => win.webContents.once("did-finish-load", resolve));
    win.reload();
    await loaded;
    await until("!!window.appYaDesktop?.savedLyrics");
    const saved = await run("appYaDesktop.savedLyrics(" + JSON.stringify(recording) + ")");
    assert.equal(saved.lines[0].words[0].text, "Моя");
    console.log("OK: word timing, diagnostics, editor, export and restored corrections");
    app.quit();
}

app.whenReady().then(verify).catch(error => { console.error(error); app.exit(1); });
