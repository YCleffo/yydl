"use strict";

const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
const outputDir = path.join(root, "build/desktop");

function assemble(sources) {
	const content = sources.map((source) =>
		fs.readFileSync(path.join(root, source), "utf8").trimEnd()
	);
	return content.join("\n\n") + "\n";
}

function buildDesktopModules() {
	const main = esbuild.buildSync({
		absWorkingDir: root,
		entryPoints: ["desktop/mod/main.js"],
		outfile: path.join(outputDir, "main.js"),
		bundle: true,
		platform: "node",
		target: "node20",
		external: ["electron"],
		legalComments: "inline",
		write: false,
	});
	// The renderer runs the shared page scripts in the same order as the extension.
	return {
		"main.js": main.outputFiles[0].contents,
		"renderer.js": assemble([
			"js/core/icons.js",
			"js/core/runtime.js",
			"js/core/ui.js",
			"js/sites/yandex/download-common.js",
			"js/sites/yandex/keyboard.js",
			"js/sites/yandex/player-ui.js",
			"desktop/mod/renderer.js",
			"desktop/mod/taskbar-player.js",
			"desktop/mod/wallpaper-player.js",
		]),
		"styles.css": assemble(["css/yandex.css", "desktop/mod/styles.css"]),
	};
}

if (require.main === module) {
	fs.mkdirSync(outputDir, { recursive: true });
	for (const [name, content] of Object.entries(buildDesktopModules())) {
		fs.writeFileSync(path.join(outputDir, name), content);
	}
}

module.exports = { buildDesktopModules };
