"use strict";

const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { playerScripts } = require("./module-lists.js");
const yandex = require("../config/sources.json").sources.find((source) => source.id === "yandex");

const root = path.resolve(__dirname, "..");
const outputDir = path.join(root, "build/desktop");

function assemble(sources) {
    const content = sources.map((source) =>
        fs.readFileSync(path.join(root, source), "utf8").trimEnd()
    );
    return content.join("\n\n") + "\n";
}

function bundleDesktopEntry(name) {
    const result = esbuild.buildSync({
        absWorkingDir: root,
        entryPoints: ["desktop/mod/" + name],
        outfile: path.join(outputDir, name),
        bundle: true,
        platform: "node",
        target: "node20",
        external: ["electron"],
        legalComments: "inline",
        write: false,
    });
    return result.outputFiles[0].contents;
}

function buildDesktopModules() {
    // The renderer runs the shared page scripts in the same order as the extension.
    return {
        "main.js": bundleDesktopEntry("main.js"),
        "preload.js": bundleDesktopEntry("preload.js"),
        "renderer.js": assemble([
            ...playerScripts(yandex),
            "js/sites/yandex/keyboard.js",
            "desktop/mod/renderer.js",
            "desktop/mod/taskbar-player.js",
            "desktop/mod/lyrics-local.js",
            "desktop/mod/lyrics-timing.js",
            "desktop/mod/lyrics-panel.js",
            "desktop/mod/wallpaper-player.js",
        ]),
        "styles.css": assemble([...yandex.styles, "desktop/mod/styles.css"]),
    };
}

if (require.main === module) {
    fs.mkdirSync(outputDir, { recursive: true });
    for (const [name, content] of Object.entries(buildDesktopModules())) {
        fs.writeFileSync(path.join(outputDir, name), content);
    }
}

module.exports = { buildDesktopModules };
