const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildPlan, replacePopupScripts } = require("../scripts/generate-loaders.js");
const { playerScripts } = require("../scripts/module-lists.js");

test("popup loader generation accepts tabs and spaces and is repeatable", () => {
	const sources = [{ popupScripts: ["js/sites/youtube/media.js"] }];
	for (const indent of ["\t", "    "]) {
		const original = `<main></main>\n${indent}<!-- BEGIN GENERATED SITE SCRIPTS -->\n` +
			`${indent}<script src="../old.js"></script>\n` +
			`${indent}<!-- END GENERATED SITE SCRIPTS -->\n<footer></footer>\n`;
		const generated = replacePopupScripts(original, sources);
		assert.match(generated, /\.\.\/js\/generated\/source-catalog\.js/);
		assert.match(generated, /\.\.\/js\/sites\/youtube\/media\.js/);
		assert.doesNotMatch(generated, /old\.js/);
		assert.equal(replacePopupScripts(generated, sources), generated);
	}
	assert.throws(() => replacePopupScripts("<main></main>", sources),
		/Popup script block not found/);
});

test("shared player and processing modules load once in the relevant contexts", () => {
	const config = require("../config/sources.json");
	const plan = buildPlan(config);
	const yandex = config.sources.find((source) => source.id === "yandex");
	const page = plan.sources.find((source) => source.id === "yandex").pageScripts;
	const player = playerScripts(yandex);
	assert.deepEqual(page.filter((file) => player.includes(file)), player);
	const offscreen = fs.readFileSync(path.resolve(__dirname, "../html/media-offscreen.html"), "utf8");
	const scripts = [...offscreen.matchAll(/src="\.\.\/([^"]+)"/g)].map((match) => match[1]);
	assert.deepEqual(scripts, plan.offscreen);
	assert.equal(new Set(scripts).size, scripts.length);
	assert.equal(scripts.filter((file) => file.endsWith("offscreen-document.js")).length, 1);
	for (const source of config.sources) {
		const entry = plan.content.find((item) => item.js.includes(source.contentScripts.at(-1)));
		assert.equal(entry.run_at, source.runAt);
		assert.equal(entry.world, undefined);
		assert.equal(entry.js.filter((file) => file === source.mediaScript).length, 1);
		assert.ok(scripts.includes(source.mediaScript));
		assert.ok(plan.background.includes(source.mediaScript));
		if (source.pageRunAt) {
			const injected = plan.content.find((item) => item.js.includes(source.pageScripts.at(-1)));
			assert.equal(injected.world, "MAIN");
			assert.equal(injected.run_at, source.pageRunAt);
		}
	}
});
