const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { unzipSync } = require("fflate");
const { createPackages, validatePackage } = require("../scripts/build-release.js");

const root = path.resolve(__dirname, "..");
let result;
before(async () => { result = await createPackages(); });

function makeContext(manifest, href = "https://soundcloud.com/artist/track") {
	const listeners = [];
	const event = { addListener: (listener) => listeners.push(listener), removeListener() {} };
	const noop = () => {};
	const document = { readyState: "loading", documentElement: {}, body: {},
		querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
		addEventListener: noop, removeEventListener: noop };
	const chrome = {
		runtime: { onMessage: event, onInstalled: event, getManifest: () => manifest,
			getURL: (file) => `chrome-extension://release-test/${file}`, sendMessage: async () => ({ success: true }) },
		storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { remove: noop }, onChanged: event },
		downloads: { onChanged: event, onCreated: event, onDeterminingFilename: event },
		tabs: { onRemoved: event, onUpdated: event },
		webRequest: { onBeforeSendHeaders: event }, action: { setBadgeText: noop, setBadgeBackgroundColor: noop },
	};
	const context = vm.createContext({ document, chrome, URL, URLSearchParams, TextEncoder, TextDecoder,
		Blob, AbortController, Uint8Array, ArrayBuffer, DataView, crypto: globalThis.crypto,
		console: { log: noop, info: noop, warn: noop, error: noop }, location: new URL(href), navigator: { onLine: true },
		addEventListener: noop, removeEventListener: noop, dispatchEvent: noop, postMessage: noop,
		// The encoder yields with a zero-delay timer. Keep background polling timers inert.
		setTimeout: (callback, delay) => delay === 0 ? setImmediate(callback) : ({ unref: noop }),
		clearTimeout: noop, setInterval: () => ({ unref: noop }), clearInterval: noop,
		localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
		fetch: async () => { throw new Error("Unexpected network request during bundle startup"); },
	});
	context.window = context;
	context.self = context;
	return { context, listeners };
}
const run = (pkg, context, scripts) => scripts.forEach((file) => vm.runInContext(pkg.files.get(file).toString(), context, { filename: file, timeout: 10000 }));

test("release ZIPs contain only runtime assets and notices, with a root manifest and valid references", () => {
	for (const pkg of result.packages) {
		const entries = unzipSync(pkg.archive);
		assert.deepEqual(Object.keys(entries).sort(), [...pkg.files.keys()].sort());
		const manifest = JSON.parse(Buffer.from(entries["manifest.json"]).toString());
		validatePackage(pkg.files, manifest);
		assert.equal(manifest.manifest_version, pkg.browser === "chrome" ? 3 : 2);
		assert.ok(pkg.archive.length < 800 * 1024);
		for (const [file, bytes] of pkg.files) {
			assert.ok(/^(?:manifest\.json|assets\/|html\/|icons\/|licenses\/)/.test(file), file);
			assert.doesNotMatch(file, /node_modules|(?:^|\/)test\/|\.map$|package-lock|config\/|scripts\//);
			assert.deepEqual(Buffer.from(entries[file]), bytes);
			if (/\.(?:js|css|html)$/.test(file)) assert.doesNotMatch(bytes.toString(), /\/\*!|<!--/);
			if (file.endsWith(".html")) {
				assert.ok(bytes.toString().split("\n").length <= 2);
				assert.ok([...bytes.toString().matchAll(/rel=stylesheet/g)].length <= 1);
			}
		}
		assert.ok(pkg.files.has("licenses/LGPL-3.0.txt"));
		assert.ok(pkg.files.has("licenses/mediabunny.txt"));
		assert.ok(pkg.files.has("assets/mp3-encoder.js"), "MP3 encoder remains replaceable");
	}
});

test("release preserves content-script hosts, execution worlds, timings, and permissions", () => {
	for (const pkg of result.packages) {
		const original = JSON.parse(fs.readFileSync(path.join(root, pkg.browser === "chrome" ? "manifest.json" : "manifest_Firefox.json"), "utf8"));
		const manifest = JSON.parse(pkg.files.get("manifest.json"));
		assert.deepEqual(manifest.permissions, original.permissions);
		assert.deepEqual(manifest.host_permissions, original.host_permissions);
		assert.equal(manifest.content_scripts.length, original.content_scripts.length);
		manifest.content_scripts.forEach((entry, index) => {
			const { js, css, ...scope } = entry;
			const { js: oldJs, css: oldCss, ...oldScope } = original.content_scripts[index];
			assert.deepEqual(scope, oldScope);
			assert.ok(js.length <= 3);
			assert.ok(!css || css.length === 1);
		});
	}
});

test("bundled content scripts start for all four services without changing global library exports", async () => {
	const pkg = result.packages[0];
	const manifest = JSON.parse(pkg.files.get("manifest.json"));
	for (const id of ["yandex", "youtube", "instagram", "soundcloud"]) {
		const entry = manifest.content_scripts.find((entry) => entry.world !== "MAIN" && entry.js.includes(`assets/content-${id}.js`));
		const href = { yandex: "https://music.yandex.ru/", youtube: "https://www.youtube.com/watch?v=abcdefghijk", instagram: "https://www.instagram.com/p/fixture/", soundcloud: "https://soundcloud.com/artist/track" }[id];
		const { context, listeners } = makeContext(manifest, href);
		run(pkg, context, entry.js);
		assert.ok(context.appYaCore.sources.get(id));
		assert.ok(listeners.length);
		if (["soundcloud", "youtube"].includes(id)) {
			assert.equal(typeof context.lamejs.Mp3Encoder, "function");
			const encoded = await context.appYaCore.audioEncoder.encodePcm({ sampleRate: 44100, length: 2304, numberOfChannels: 1, getChannelData: () => new Float32Array(2304) });
			context.releaseAudio = encoded;
			const tagged = vm.runInContext("appYaCore.tagAudioBuffer(releaseAudio,{title:'Release',artist:'Artist'},'mp3')", context);
			assert.equal(Buffer.from(tagged).subarray(0, 3).toString(), "ID3");
		}
	}
});

test("bundled background and processing document register all sources and runtime handlers", () => {
	for (const pkg of result.packages) {
		const manifest = JSON.parse(pkg.files.get("manifest.json"));
		const { context, listeners } = makeContext(manifest);
		run(pkg, context, ["assets/background.js"]);
		for (const id of ["yandex", "youtube", "instagram", "soundcloud"]) assert.ok(context.appYaCore.sources.get(id), id);
		for (const id of ["yandex", "soundcloud"]) assert.equal(typeof context.appYaCore.sources.get(id).resolveRequest, "function");
		assert.equal(typeof context.appYaCore.sources.get("youtube").resolve, "function");
		assert.ok(listeners.length);
		const yandexPages = context.appYaSourceCatalog.find((source) => source.id === "yandex").pageScripts;
		assert.deepEqual([...yandexPages], ["assets/page-yandex.js"]);
		const offscreen = makeContext(manifest);
		const scripts = [...pkg.files.get("html/media-offscreen.html").toString().matchAll(/src="\.\.\/([^"]+)"/g)].map((match) => match[1]);
		run(pkg, offscreen.context, scripts);
		assert.equal(typeof offscreen.context.appYaYoutubeProgressive.remux, "function");
		assert.equal(typeof offscreen.context.appYaSoundcloudAudio.prepareAudioBytes, "function");
		assert.equal(offscreen.listeners.length, 2);
		for (const id of ["yandex", "youtube", "instagram", "soundcloud"]) {
			assert.equal(typeof context.appYaCore.sources.get(id).dispatchProcessed, "function");
			assert.equal(offscreen.context.appYaCore.sources.get(id).offscreenProcessing, true);
		}
	}
});

test("the packaged media resolver validates the tab before dispatching to a site", async () => {
	for (const pkg of result.packages) {
		const manifest = JSON.parse(pkg.files.get("manifest.json"));
		const { context } = makeContext(manifest);
		run(pkg, context, ["assets/background.js"]);
		const calls = [];
		context.chrome.scripting = {
			async executeScript(options) {
				calls.push(options);
				return [{ result: { bindings: [{ kind: "image" }] } }];
			},
		};
		const request = (source, url, data) => new Promise((resolve) => {
			context.messageRouter.handle({ action: "appya.media.resolve", data: { source, ...data } },
				{ tab: { id: 8, url } }, resolve);
		});
		const pageRef = { surface: "post", id: "AbCdE" };
		const instagram = "https://www.instagram.com/p/AbCdE/";
		const youtube = "https://www.youtube.com/watch?v=abcdefghijk";
		assert.equal((await request("instagram", youtube, { pageRef })).success, false);
		assert.equal((await request("youtube", instagram, { videoId: "abcdefghijk" })).success, false);
		assert.equal((await request("youtube", youtube, { videoId: "invalid" })).success, false);
		assert.equal(calls.length, 0);
		const response = await request("instagram", instagram, { pageRef, activeKind: "image" });
		assert.equal(response.success, true);
		assert.equal(response.payload.bindings[0].kind, "image");
		assert.equal(calls.length, 1);
		assert.equal(calls[0].world, "MAIN");
		assert.equal(calls[0].target.tabId, 8);
		assert.equal(calls[0].args[0].id, pageRef.id);
	}
});

test("MAIN-world bundles still initialize independently and the injected resolver survives serialization", async () => {
	const pkg = result.packages[0];
	const manifest = JSON.parse(pkg.files.get("manifest.json"));
	for (const id of ["yandex", "youtube", "instagram", "soundcloud"]) {
		const { context } = makeContext(manifest);
		run(pkg, context, [`assets/page-${id}.js`]);
		const global = { yandex: "appYa", youtube: "appYaYoutubeCapturedPlayers", instagram: "appYaResolveInstagramMainWorld", soundcloud: "__yyidl_sc_capture_installed" }[id];
		assert.ok(context[global], id);
	}
	const worker = makeContext(manifest).context;
	run(pkg, worker, ["assets/background.js"]);
	const page = makeContext(manifest, "https://www.youtube.com/watch?v=abcdefghijk").context;
	page.ytInitialPlayerResponse = { videoDetails: { videoId: "abcdefghijk", title: "Video", author: "Author" },
		streamingData: { formats: [{ itag: 18, mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
			url: "https://r.googlevideo.com/videoplayback?itag=18", height: 360, qualityLabel: "360p" }] } };
	page.document.scripts = [];
	run(pkg, page, ["assets/youtube-resolver.js"]);
	vm.runInContext(`globalThis.resolver=(${worker.appYaYoutubeResolvePageData.toString()});`, page);
	const media = await page.resolver("abcdefghijk");
	assert.equal(media.entity.items[0].representations[0].id, "18");
});

test("release archives are reproducible from the same source files", async () => {
	const repeated = await createPackages();
	result.packages.forEach((pkg, index) => assert.deepEqual(repeated.packages[index].archive, pkg.archive));
});
