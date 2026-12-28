const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { buildPlan } = require("../scripts/generate-loaders.js");

const root = path.resolve(__dirname, "..");
const fixture = {
	id: "fixture-site",
	name: "Fixture Site",
	matches: ["https://fixture.example/*"],
	permissions: ["https://cdn.fixture.example/*"],
	styles: [],
	coreModules: [],
	mediaScript: "test/fixtures/fixture-site/media.js",
	contentScripts: ["test/fixtures/fixture-site/content.js"],
	pageScripts: [],
	backgroundScripts: [],
	runAt: "document_idle",
	capabilities: { image: true, audio: true, video: true, collections: true },
};

test("a new site joins the loader plan and media pipeline without production registration", async () => {
	const config = JSON.parse(
		fs.readFileSync(path.join(root, "config/sources.json"), "utf8"),
	);
	const production = buildPlan(config);
	const withFixture = buildPlan({ sources: [...config.sources, fixture] });
	assert.equal(production.sources.length, config.sources.length);
	assert.equal(withFixture.sources.length, config.sources.length + 1);
	assert.ok(
		withFixture.content.some(
			(entry) =>
				entry.js.includes("test/fixtures/fixture-site/content.js") &&
				entry.matches.includes("https://fixture.example/*"),
		),
	);
	assert.ok(
		withFixture.background.includes("test/fixtures/fixture-site/media.js"),
	);
	assert.ok(withFixture.hosts.includes("https://cdn.fixture.example/*"));
	const added = withFixture.sources.find((source) => source.id === fixture.id);
	assert.deepEqual(added.popupScripts, [fixture.mediaScript]);
	assert.ok(withFixture.offscreen.includes(fixture.mediaScript));
	assert.equal(
		production.hosts.includes("https://cdn.fixture.example/*"),
		false,
	);
	for (const file of ["manifest.json", "manifest_Firefox.json"]) {
		const manifest = JSON.parse(
			fs.readFileSync(path.join(root, file), "utf8"),
		);
		assert.deepEqual(manifest.content_scripts, production.content);
		assert.equal(
			manifest.content_scripts.some((entry) =>
				entry.matches.includes("https://fixture.example/*"),
			),
			false,
		);
	}

	const context = vm.createContext({ URL, console });
	for (const file of [
		"js/core/sources.js",
		"js/generated/source-catalog.js",
		"js/core/url-policy.js",
		"js/core/media.js",
		"js/core/format-planner.js",
		"js/core/filename-builder.js",
		"js/core/download-planner.js",
		"test/fixtures/fixture-site/media.js",
	])
		vm.runInContext(
			fs.readFileSync(path.join(root, file), "utf8"),
			context,
			{ filename: file },
		);
	const core = context.appYaCore;
	const source = core.sources.match(
		new URL("https://fixture.example/collection"),
	);
	assert.equal(source.id, "fixture-site");
	assert.equal(
		core.sources.match(new URL("https://other.example/collection")),
		null,
	);
	assert.equal(
		core.sources.requireCapability("fixture-site", "collections"),
		source,
	);
	assert.throws(
		() => core.sources.requireCapability("fixture-site", "mux"),
		/does not support mux/,
	);
	const entity = source.getCurrentMedia();
	assert.equal(entity.items.length, 3);
	for (const item of entity.items) {
		const formats = source.getFormats(item);
		assert.equal(formats.length, 1);
		const selected = core.formatPlanner.select(item);
		assert.equal(selected.capability.canDownload, true);
		const plan = core.downloadPlanner.plan({ entity, item });
		assert.equal(plan.source, "fixture-site");
		assert.equal(plan.kind, item.kind);
		assert.match(plan.filename, /Fixture Collection/);
	}
});
