"use strict";

const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { playerScripts } = require("./module-lists.js");
const yandex = require("../config/sources.json").sources.find((source) => source.id === "yandex");

const root = path.resolve(__dirname, "..");
const { lite, out: outputDir } = require("../desktop/tools/desktop-target");

function assemble(sources) {
    const content = sources.map((source) =>
        fs.readFileSync(path.join(root, source), "utf8").trimEnd()
    );
    return content.join("\n\n") + "\n";
}

function bundleDesktopEntry(name, lightweight = lite) {
    const result = esbuild.buildSync({
        absWorkingDir: root,
        entryPoints: ["desktop/mod/" + name],
        outfile: path.join(outputDir, name),
        define: { "globalThis.__APPYA_LITE__": JSON.stringify(lightweight) },
        minifySyntax: lightweight,
        bundle: true,
        platform: "node",
        target: "node20",
        external: ["electron"],
        legalComments: "inline",
        write: false,
    });
    return result.outputFiles[0].contents;
}

async function bundleLyricsLanguages() {
    const { only } = require("../desktop/mod/lyrics-languages");
    const runtime = await esbuild.build({
        absWorkingDir: root,
        entryPoints: ["desktop/mod/lyrics-languages.js"],
        bundle: true, platform: "browser", target: "chrome120", format: "iife",
        globalName: "appYaLyricLanguages", charset: "utf8", minify: true, write: false,
        // franc-all normally builds a dictionary for every language on
        // import, even those excluded by the caller's "only" option.
        plugins: [{ name: "vocal-languages", setup(build) {
            build.onLoad({ filter: /[\\/]franc-all[\\/]data\.js$/ }, ({ path: source }) => {
                const data = {};
                for (const [script, languages] of Object.entries(require(source).data)) {
                    data[script] = Object.fromEntries(Object.entries(languages).filter(([code]) => only.includes(code)));
                }
                return { contents: "export const data = " + JSON.stringify(data), loader: "js" };
            });
        } }],
    });
    const license = fs.readFileSync(path.join(root, "node_modules/trigram-utils/license"), "utf8");
    return "/* franc-all, trigram-utils, n-gram and collapse-white-space\n" +
        "Copyright (c) 2015 Titus Wormer <tituswormer@gmail.com>\n" + license + "*/\n" +
        runtime.outputFiles[0].text + "\nglobalThis.appYaLyricLanguages = appYaLyricLanguages;\n";
}

async function buildDesktopModules(lightweight = lite) {
    const { buildDesktopUI } = await import("./build-ui.mjs");
    const ui = await buildDesktopUI();
    // The renderer runs the shared page scripts in the same order as the extension.
    return {
        "main.js": bundleDesktopEntry("main.js", lightweight),
        "preload.js": bundleDesktopEntry("preload.js", lightweight),
        ...(!lightweight && { "lyrics-worker.js": bundleDesktopEntry("lyrics-worker.js", false) }),
        "renderer.js": ";(() => {\n" + (lightweight ? "" : await bundleLyricsLanguages()) + "\n" + ui.factory + "\n" + assemble([
            ...playerScripts(yandex),
            "js/sites/yandex/keyboard.js",
            "ui/injected/yandex/equalizer.js",
            "ui/injected/yandex/desktop.js",
            "desktop/mod/renderer.js",
            "desktop/mod/taskbar-player.js",
            "desktop/mod/lyrics-text.js",
            "desktop/mod/lyrics-marks.js",
            ...(lightweight ? ["desktop/mod/lyrics-manual.js"] : [
                "desktop/mod/lyrics-local.js",
                "desktop/mod/lyrics-repeats.js",
                "desktop/mod/lyrics-timing.js",
                "desktop/mod/lyrics-start.js",
            ]),
            "desktop/mod/lyrics-panel.js",
            "desktop/mod/wallpaper-player.js",
        ]) + "\n})();\n",
        "styles.css": assemble([...yandex.styles, "desktop/mod/styles.css"]) + ui.css,
    };
}

async function writeModules() {
    fs.mkdirSync(outputDir, { recursive: true });
    for (const [name, content] of Object.entries(await buildDesktopModules())) {
        fs.writeFileSync(path.join(outputDir, name), content);
    }
}

if (require.main === module) writeModules().catch(error => { console.error(error); process.exitCode = 1; });

module.exports = { buildDesktopModules, bundleDesktopEntry, bundleLyricsLanguages };
