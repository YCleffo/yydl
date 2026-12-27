const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
const unique = (items) => [...new Set(items)];
const coreContent = [
	"js/core/icons.js",
	"js/core/sources.js",
	"js/generated/source-catalog.js",
	"js/core/url-policy.js",
	"js/core/media.js",
	"js/core/job-state.js",
	"js/core/format-planner.js",
	"js/core/download-planner.js",
	"js/core/filename-builder.js",
	"js/core/download-runner.js",
	"js/core/runtime.js",
	"js/core/ui.js",
	"js/core/media-session.js",
];
const optionalCore = {
	"audio-tagging": [
		"js/core/audio-tagger.js",
		"js/vendor/browser-id3-writer.6.0.0.js",
	],
	muxing: ["js/core/mp4-muxer.js", "js/core/muxer-registry.js", "js/sites/youtube/progressive.js"],
	"page-bridge": ["js/core/page-bridge.js"],
	"mp3-encoding": ["js/vendor/lamejs.1.2.7.js", "js/core/audio-encoder.js"],
};
const coreBackground = [
	"js/core/sources.js",
	"js/generated/source-catalog.js",
	"js/core/url-policy.js",
	"js/core/media.js",
	"js/core/job-state.js",
	"js/core/format-planner.js",
	"js/core/filename-builder.js",
	"js/core/download-planner.js",
	"js/core/media-session.js",
	"js/core/audio-tagger.js",
	"js/core/mp4-muxer.js",
	"js/core/muxer-registry.js",
];
const commonBackground = [
	"js/background/dispatcher.js",
	"js/background/media-jobs.js",
	"js/background/download-manager.js",
];

function validate(config) {
	if (!Array.isArray(config?.sources))
		throw new Error("sources must be an array");
	const ids = new Set();
	for (const source of config.sources) {
		if (!/^[a-z][a-z0-9_-]*$/.test(source.id || "") || ids.has(source.id))
			throw new Error(`Invalid or duplicate source id: ${source.id}`);
		ids.add(source.id);
		if (
			!source.name ||
			!Array.isArray(source.matches) ||
			!source.matches.length ||
			!source.capabilities ||
			typeof source.capabilities !== "object"
		)
			throw new Error(`Incomplete source declaration: ${source.id}`);
		for (const key of [
			"matches",
			"permissions",
			"styles",
			"contentScripts",
			"pageScripts",
			"backgroundScripts",
			"popupScripts",
			"coreModules",
		])
			if (!Array.isArray(source[key]))
				throw new Error(`${source.id}.${key} must be an array`);
		for (const feature of source.coreModules)
			if (!optionalCore[feature])
				throw new Error(`Unknown Core module: ${feature}`);
		for (const file of [
			...source.styles,
			...source.contentScripts,
			...source.pageScripts,
			...source.backgroundScripts,
			...source.popupScripts,
		]) {
			if (
				!file.startsWith(`js/sites/${source.id}/`) &&
				!(
					source.id === "fixture-site" &&
					file.startsWith("test/fixtures/fixture-site/")
				) &&
				!file.startsWith("js/core/") &&
				file !== "js/generated/source-catalog.js" &&
				!file.startsWith("css/")
			)
				throw new Error(`Unexpected adapter file: ${file}`);
			if (!fs.existsSync(path.join(root, file)))
				throw new Error(`Missing adapter file: ${file}`);
		}
	}
	return config.sources;
}

function generatedContent(source) {
	const scripts = [];
	if (source.pageRunAt)
		scripts.push({
			matches: source.matches,
			js: source.pageScripts,
			run_at: source.pageRunAt,
			world: "MAIN",
		});
	scripts.push({
		matches: source.matches,
		css: source.styles,
		js: unique([
			...coreContent,
			...source.coreModules.flatMap((feature) => optionalCore[feature]),
			...source.contentScripts,
			"js/core/download-client.js",
		]),
		run_at: source.runAt || "document_idle",
	});
	return scripts;
}

function buildPlan(config) {
	const sources = validate(config);
	const siteBackground = sources.flatMap(
		(source) => source.backgroundScripts,
	);
	const background = unique([
		...coreBackground,
		...siteBackground.filter((file) => !file.endsWith("/background.js")),
		...commonBackground,
		...siteBackground.filter((file) => file.endsWith("/background.js")),
		"js/background/site-offscreen.js",
	]);
	const content = sources.flatMap(generatedContent);
	const hosts = unique(
		sources.flatMap((source) => [...source.matches, ...source.permissions]),
	);
	return { sources, background, content, hosts };
}

function replacePopupScripts(popup, sources) {
	const marker = /^[\t ]*<!-- BEGIN GENERATED SITE SCRIPTS -->[\s\S]*?^[\t ]*<!-- END GENERATED SITE SCRIPTS -->/m;
	const match = marker.exec(popup);
	if (!match) throw new Error("Popup script block not found");
	const indent = /^[\t ]*/.exec(match[0])[0];
	const tags = [
		"js/generated/source-catalog.js",
		...sources.flatMap((source) => source.popupScripts),
	]
		.map((file) => `${indent}<script src="../${file}"></script>`)
		.join("\n");
	const block = `${indent}<!-- BEGIN GENERATED SITE SCRIPTS -->\n${tags}\n${indent}<!-- END GENERATED SITE SCRIPTS -->`;
	return popup.replace(match[0], block);
}

function generate(config = JSON.parse(read("config/sources.json"))) {
	const { sources, background, content, hosts } = buildPlan(config);
	const popup = replacePopupScripts(read("html/popup.html"), sources);
	for (const file of ["manifest.json", "manifest_Firefox.json"]) {
		const manifest = JSON.parse(read(file));
		manifest.content_scripts = content;
		if (manifest.manifest_version === 3) manifest.host_permissions = hosts;
		else {
			manifest.permissions = [
				...manifest.permissions.filter(
					(permission) => !permission.startsWith("https://"),
				),
				...hosts,
			];
			manifest.background.scripts = [
				"js/service_worker.js",
				...background,
			];
		}
		write(file, `${JSON.stringify(manifest, null, 2)}\n`);
	}
	const worker = read("js/service_worker.js");
	const block = `// BEGIN GENERATED BACKGROUND IMPORTS\nif (typeof importScripts === "function") importScripts(\n${background
		.map((file) => `\t${JSON.stringify(file.slice(3))},`)
		.join("\n")}\n);\n// END GENERATED BACKGROUND IMPORTS`;
	const pattern =
		/\/\/ BEGIN GENERATED BACKGROUND IMPORTS[\s\S]*?\/\/ END GENERATED BACKGROUND IMPORTS|if \(typeof importScripts === "function"\) \{[\s\S]*?\n\}/;
	if (!pattern.test(worker)) throw new Error("Worker import block not found");
	write("js/service_worker.js", worker.replace(pattern, block));

	const catalog = sources.map(
		({
			id,
			name,
			matches,
			permissions,
			contentScripts,
			pageScripts,
			styles,
			capabilities,
			popup,
		}) => ({
			id,
			name,
			matches,
			permissions,
			contentScripts,
			pageScripts,
			styles,
			capabilities,
			popup,
		}),
	);
	fs.mkdirSync(path.join(root, "js/generated"), { recursive: true });
	write(
		"js/generated/source-catalog.js",
		`// Generated by scripts/generate-loaders.js from config/sources.json.\n` +
			`globalThis.appYaSourceCatalog = ${JSON.stringify(catalog, null, 2)};\n`,
	);

	write("html/popup.html", popup);
	return {
		sources: sources.length,
		content: content.length,
		background: background.length,
	};
}

if (require.main === module) console.log(generate());
module.exports = { generate, validate, buildPlan, replacePopupScripts };
