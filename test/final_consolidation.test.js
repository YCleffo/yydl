const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const productionFiles = (dir) =>
	fs
		.readdirSync(path.join(root, dir), { withFileTypes: true })
		.flatMap((entry) =>
			entry.isDirectory()
				? productionFiles(`${dir}/${entry.name}`)
				: entry.name.endsWith(".js")
					? [`${dir}/${entry.name}`]
					: [],
		);

test("Core and generic background contain no site names or source URL rules", () => {
	for (const file of [
		...productionFiles("js/core"),
		...productionFiles("js/background"),
	]) {
		assert.doesNotMatch(
			read(file),
			/\b(?:youtube|instagram|yandex|soundcloud)\b|Яндекс/i,
			file,
		);
	}
});

test("shared download rules delegate browser API calls to the extension", () => {
	for (const file of productionFiles("js/core"))
		assert.doesNotMatch(read(file), /\bchrome\b|\bbrowser\.runtime\b/, file);
});

test("service worker only bootstraps modules and dispatches messages", () => {
	const worker = read("js/service_worker.js");
	assert.match(worker, /importScripts\(/);
	assert.match(worker, /messageRouter\?\.handle/);
	assert.doesNotMatch(
		worker,
		/(?:webRequest|declarativeNetRequest|onRemoved|onUpdated|resolvePageData|oauth_success|download_Tracks)/,
	);
});

test("one source registry, URL policy lookup, job merge, and filename sanitizer remain", () => {
	const files = [
		...productionFiles("js/core"),
		...productionFiles("js/background"),
		...productionFiles("js/sites"),
	];
	const code = files.map(read).join("\n");
	assert.equal((code.match(/core\.sources\s*=\s*sources/g) || []).length, 1);
	assert.equal(
		(code.match(/core\.getUrlPolicy\s*=\s*function/g) || []).length,
		1,
	);
	assert.equal(
		(code.match(/core\.sanitizeFilename\s*=\s*function/g) || []).length,
		1,
	);
	assert.equal((code.match(/\bmergeJobSnapshot\s*\(/g) || []).length, 0);
	assert.doesNotMatch(
		code,
		/urlPolicyRegistry|filename\.registerStrategy|yandexDownloadStrategy\s*=\s*globalThis/,
	);
	assert.match(read("js/core/media-session.js"), /core\.jobState\.merge\(/);
});

test("site adapters require Core capabilities and do not register duplicate source definitions", () => {
	for (const site of ["youtube", "instagram"]) {
		const code = read(`js/sites/${site}/content.js`);
		assert.match(code, /core\.assertCapabilities\(\s*\[/);
		assert.doesNotMatch(code, /if\s*\(typeof core\.assertCapabilities/);
		assert.doesNotMatch(code, /core\.sources\.register\(/);
	}
});

test("manifest and worker load source definitions before site backgrounds and adapters", () => {
	for (const manifestFile of ["manifest.json", "manifest_Firefox.json"]) {
		const manifest = JSON.parse(read(manifestFile));
		for (const script of manifest.content_scripts || []) {
			for (const site of ["youtube", "instagram", "yandex"]) {
				const adapter =
					script.js?.indexOf(`js/sites/${site}/content.js`) ?? -1;
				if (adapter >= 0)
					assert.ok(
						script.js.indexOf(`js/sites/${site}/media.js`) <
							adapter,
						`${manifestFile}: ${site}`,
					);
			}
		}
	}
	const worker = read("js/service_worker.js");
	for (const site of ["youtube", "instagram", "yandex"]) {
		assert.ok(
			worker.indexOf(`sites/${site}/media.js`) <
				worker.indexOf(`sites/${site}/background.js`),
		);
	}
});

test("extension has no account-management routes", () => {
	const dispatcher = read("js/background/dispatcher.js");
	const popup = fs.readdirSync(path.join(__dirname, "../ui/popup")).map(file => read("ui/popup/" + file)).join("\n");
	assert.equal(dispatcher.includes("appya.auth."), false);
	assert.equal(popup.includes("core.auth"), false);
	assert.equal(
		fs.existsSync(path.join(__dirname, "../js/background/auth-manager.js")),
		false,
	);
});
