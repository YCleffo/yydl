const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildPlan } = require("../scripts/generate-loaders.js");
const { pages, documentFor } = require("../scripts/extension-pages.js");
const { playerScripts } = require("../scripts/module-lists.js");

test("the popup shell is reproducible and links each adapter only once", () => {
    const file = "js/sites/youtube/media.js";
    const { popup } = pages({ sources: [{ popupScripts: [file, file] }] });
    const output = documentFor("popup", popup, popup.scripts);
    assert.match(output, /\.\.\/js\/generated\/source-catalog\.js/);
    assert.equal(output.split(file).length, 2);
    assert.match(output, /<div id="app"><\/div>/);
    assert.match(output, /type="module" src="\.\.\/assets\/ui-popup\.js"/);
    assert.equal(documentFor("popup", popup, popup.scripts), output);
});

test("shared player and processing modules load once in the relevant contexts", () => {
	const config = require("../config/sources.json");
	const plan = buildPlan(config);
	const yandex = config.sources.find((source) => source.id === "yandex");
	const page = plan.sources.find((source) => source.id === "yandex").pageScripts;
	const player = playerScripts(yandex);
	assert.deepEqual(page.filter((file) => player.includes(file)), player);
	const processor = pages(plan)["media-offscreen"];
	const offscreen = documentFor("media-offscreen", processor, processor.scripts);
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
