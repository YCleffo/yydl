const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

describe("Architecture Consolidation contract tests", () => {
	// FINAL TREE GATE
	test("FINAL TREE GATE: legacy directories and flat site files do NOT exist", () => {
		// Forbidden directories
		assert.equal(
			fs.existsSync(path.join(root, "js/page")),
			false,
			"js/page/ must NOT exist",
		);
		assert.equal(
			fs.existsSync(path.join(root, "js/background/sites")),
			false,
			"js/background/sites/ must NOT exist",
		);

		// Forbidden flat site files and legacy paths
		const forbiddenFiles = [
			"js/options.js",
			"js/popup.js",
			"js/core/ui.js",
			"js/core/icons.js",
			"js/content.js",
			"js/sites/youtube.js",
			"js/sites/youtube-media.js",
			"js/sites/youtube/page-resolver.js",
			"js/sites/instagram.js",
			"js/sites/instagram-media.js",
			"js/sites/yandex.js",
			"js/sites/yandex-popup.js",
			"js/sites/yandex/popup.js",
			"js/background/messages.js",
			"js/background/download-queue.js",
			"css/appya.css",
		];
		for (const file of forbiddenFiles) {
			assert.equal(
				fs.existsSync(path.join(root, file)),
				false,
				`${file} must NOT exist (must be canonicalized)`,
			);
		}

		// Old unpacked installations still address these URLs. Keep only
		// generated shells here, with no UI or executable code of their own.
		for (const name of ["popup", "options", "media-offscreen"]) {
			const html = fs.readFileSync(path.join(root, "html", name + ".html"), "utf8");
			assert.match(html, /src="\.\.\/dist\/chrome\/assets\//);
			assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)|<style|\.\.\/js\//i);
		}
		const config = JSON.parse(
			fs.readFileSync(path.join(root, "config/sources.json"), "utf8"),
		);
		for (const source of config.sources) {
			const declarations = [
				source.mediaScript, source.modelScripts, source.processingScripts, source.playerScripts,
				source.contentScripts, source.pageScripts, source.backgroundScripts, source.popupScripts,
			].flat().filter(Boolean);
			for (const file of declarations)
				assert.ok(
					fs.existsSync(path.join(root, file)),
					`${source.id} declares missing file ${file}`,
				);
		}

		// Required canonical files
		const requiredFiles = [
			"css/yandex.css",
			"css/youtube.css",
			"css/instagram.css",
			"ui/injected/icons.js",
			"js/sites/youtube/background.js",
			"js/sites/youtube/content.js",
			"js/sites/youtube/main.js",
			"js/sites/youtube/media.js",
			"js/sites/instagram/background.js",
			"js/sites/instagram/content.js",
			"js/sites/instagram/main.js",
			"js/sites/instagram/media.js",
			"js/sites/yandex/background.js",
			"js/sites/yandex/content.js",
			"js/sites/yandex/main.js",
			"js/sites/yandex/media.js",
			"js/background/dispatcher.js",
			"js/background/download-manager.js",
			"js/background/media-jobs.js",
		];
		for (const file of requiredFiles) {
			assert.equal(
				fs.existsSync(path.join(root, file)),
				true,
				`${file} must exist`,
			);
		}
	});

	test("site adapters and core modules keep markup in the UI layer", () => {
		for (const dir of ["js/core", "js/sites", "js/background"]) {
			const folder = path.join(root, dir);
			for (const file of fs.readdirSync(folder, { recursive: true })) {
				if (!file.endsWith(".js") || file === path.join("youtube", "progressive.js")) continue;
				const code = fs.readFileSync(path.join(folder, file), "utf8");
				assert.doesNotMatch(code, /\.(?:createElement(?:NS)?|insertAdjacentHTML)\s*\(|\.(?:inner|outer)HTML\s*=/u, file);
			}
		}
	});

	// TEST A: Forbidden legacy implementations in site adapters
	test("TEST A: forbidden legacy implementations do NOT exist in site adapters", () => {
		const ytCode = fs.readFileSync(
			path.join(root, "js/sites/youtube/content.js"),
			"utf8",
		);
		const igCode = fs.readFileSync(
			path.join(root, "js/sites/instagram/content.js"),
			"utf8",
		);

		const forbiddenPatterns = [
			{
				name: "fetchBinaryWithProgress declaration",
				regex: /async\s+function\s+fetchBinaryWithProgress\b/,
			},
			{
				name: "saveBlobToDisk declaration",
				regex: /function\s+saveBlobToDisk\b/,
			},
			{
				name: "fetchInstagramBinary declaration",
				regex: /async\s+function\s+fetchInstagramBinary\b/,
			},
			{
				name: "saveInstagramBlob declaration",
				regex: /function\s+saveInstagramBlob\b/,
			},
			{
				name: "captureWaiters declaration",
				regex: /(?:const|let|var)\s+captureWaiters\b/,
			},
			{
				name: "captureRequestSeq declaration",
				regex: /(?:const|let|var)\s+captureRequestSeq\b/,
			},
		];

		for (const { name, regex } of forbiddenPatterns) {
			assert.equal(
				regex.test(ytCode),
				false,
				`Forbidden pattern '${name}' found in youtube/content.js`,
			);
			assert.equal(
				regex.test(igCode),
				false,
				`Forbidden pattern '${name}' found in instagram/content.js`,
			);
		}
	});

	// TEST B: Core does NOT know site names or branch on them
	test("TEST B: generic Core modules contain no site-name branching", () => {
		const coreFiles = [
			"js/core/media.js",
			"js/core/filename-builder.js",
			"js/core/url-policy.js",
			"js/core/format-planner.js",
			"js/core/download-runner.js",
			"js/core/page-bridge.js",
			"ui/injected/actions.js",
		];

		const forbiddenBranches = [
			/if\s*\(\s*(?:source|site|platform)\s*===\s*["']youtube["']\s*\)/i,
			/if\s*\(\s*(?:source|site|platform)\s*===\s*["']instagram["']\s*\)/i,
			/if\s*\(\s*(?:source|site|platform)\s*===\s*["']yandex["']\s*\)/i,
			/case\s*["']youtube["']\s*:/i,
			/case\s*["']instagram["']\s*:/i,
			/case\s*["']yandex["']\s*:/i,
		];

		for (const file of coreFiles) {
			const content = fs.readFileSync(path.join(root, file), "utf8");
			for (const pattern of forbiddenBranches) {
				assert.equal(
					pattern.test(content),
					false,
					`Forbidden site-branching pattern ${pattern} found in generic ${file}`,
				);
			}
		}
	});

	// TEST C: Site media modules are strictly located in js/sites/<site>/
	test("TEST C: site-specific media modules are strictly located in js/sites/<site>/", () => {
		assert.equal(
			fs.existsSync(path.join(root, "js/core/youtube-media.js")),
			false,
			"youtube-media.js must NOT be in js/core/",
		);
		assert.equal(
			fs.existsSync(path.join(root, "js/core/instagram-media.js")),
			false,
			"instagram-media.js must NOT be in js/core/",
		);
		assert.equal(
			fs.existsSync(path.join(root, "js/sites/youtube/media.js")),
			true,
			"media.js must exist in js/sites/youtube/",
		);
		assert.equal(
			fs.existsSync(path.join(root, "js/sites/instagram/media.js")),
			true,
			"media.js must exist in js/sites/instagram/",
		);
		assert.equal(
			fs.existsSync(path.join(root, "js/sites/yandex/media.js")),
			true,
			"media.js must exist in js/sites/yandex/",
		);
	});

	// TEST D: Site adapters must NOT duplicate tab download pipeline
	test("TEST D: one Core tab client owns processed downloads", () => {
		const ytCode = fs.readFileSync(
			path.join(root, "js/sites/youtube/content.js"),
			"utf8",
		);
		const igCode = fs.readFileSync(
			path.join(root, "js/sites/instagram/content.js"),
			"utf8",
		);

		const client = fs.readFileSync(
			path.join(root, "js/extension/download-client.js"),
			"utf8",
		);
		assert.match(client, /core\.executeTabDownload\(job,/);
		assert.doesNotMatch(ytCode, /core\.executeTabDownload\(job,/);
		assert.doesNotMatch(igCode, /core\.executeTabDownload\(job,/);
	});

	// TEST E: Fail-fast capability assertion when Core is missing or incomplete
	test("TEST E: core.assertCapabilities throws explicit error when required capability is missing", () => {
		const context = vm.createContext({ URL, console });
		vm.runInContext(
			fs.readFileSync(path.join(root, "js/core/sources.js"), "utf8"),
			context,
		);

		const core = context.appYaCore;
		assert.equal(typeof core.assertCapabilities, "function");

		assert.throws(() => {
			core.assertCapabilities(
				["download.execute", "download.saveBlob"],
				"TestCaller",
			);
		}, /Missing required capability: download\.execute, download\.saveBlob \(required by TestCaller\)/);
	});

	// TEST F: Manifests enforce canonical load order
	test("TEST F: manifests load Core dependencies before site adapters", () => {
		for (const manifestFile of ["manifest.json", "manifest_Firefox.json"]) {
			const manifest = JSON.parse(
				fs.readFileSync(path.join(root, manifestFile), "utf8"),
			);
			const requiredCore = [
				"js/core/media.js",
				"js/core/sources.js",
				"js/core/url-policy.js",
				"js/core/download-runner.js",
				"ui/injected/actions.js",
				"js/core/runtime.js",
			];

			const checkList = [
				{ name: "YouTube", matchRegex: /youtube\.com/ },
				{ name: "Instagram", matchRegex: /instagram\.com/ },
			];

			for (const { matchRegex } of checkList) {
				const section = manifest.content_scripts.find(
					(s) =>
						s.matches.some((m) => matchRegex.test(m)) &&
						s.world !== "MAIN",
				);
				assert.ok(
					section,
					`${manifestFile} must have content_script for ${matchRegex}`,
				);
				const scripts = section.js;
				const targetSiteIndex = scripts.findIndex((s) =>
					s.endsWith("/content.js"),
				);
				assert.ok(
					targetSiteIndex !== -1,
					`${manifestFile} must include site content script`,
				);

				for (const coreScript of requiredCore) {
					const coreIndex = scripts.indexOf(coreScript);
					assert.ok(
						coreIndex !== -1,
						`${manifestFile} must include ${coreScript}`,
					);
					assert.ok(
						coreIndex < targetSiteIndex,
						`${manifestFile}: ${coreScript} (index ${coreIndex}) must load BEFORE site adapter (index ${targetSiteIndex})`,
					);
				}
			}
		}
	});

	// TEST G: Generic dispatcher and site background modules
	test("TEST G: Generic dispatcher routes actions to registered site handlers", () => {
		const ytBgCode = fs.readFileSync(
			path.join(root, "js/sites/youtube/background.js"),
			"utf8",
		);
		const igBgCode = fs.readFileSync(
			path.join(root, "js/sites/instagram/background.js"),
			"utf8",
		);
		const yxBgCode = fs.readFileSync(
			path.join(root, "js/sites/yandex/background.js"),
			"utf8",
		);
		const dispatcherCode = fs.readFileSync(
			path.join(root, "js/background/dispatcher.js"),
			"utf8",
		);

		assert.ok(
			igBgCode.split("\n").length < 400,
			"Instagram background must stay a thin capture and routing adapter",
		);
		assert.doesNotMatch(
			igBgCode,
			/async function appYaResolveInstagramMainWorld/,
		);
		const sources = new Map(["yandex", "instagram", "youtube"].map((id) => [id, {}]));
		const context = vm.createContext({ appYaCore: { sources }, setTimeout, clearTimeout });
		for (const file of ["js/sites/yandex/download-common.js", "js/background/dispatcher.js"])
			vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context);
		for (const code of [ytBgCode, igBgCode, yxBgCode]) vm.runInContext(code, context);
		assert.equal(typeof sources.get("youtube").resolve, "function");
		assert.equal(typeof sources.get("instagram").resolve, "function");
		assert.equal(typeof sources.get("yandex").resolveRequest, "function");
		assert.equal(typeof sources.get("yandex").getProcessingTabId, "function");

		// Dispatcher must be generic
		assert.equal(
			/fetchInnertubeFallback/.test(dispatcherCode),
			false,
			"dispatcher must not contain fetchInnertubeFallback",
		);
		assert.equal(
			/parseDashManifest/.test(dispatcherCode),
			false,
			"dispatcher must not contain parseDashManifest",
		);
		assert.equal(
			/PAGE_SCRIPTS/.test(dispatcherCode),
			false,
			"dispatcher must not contain PAGE_SCRIPTS",
		);
	});

	// TEST H: core.MediaSession contract and capabilities
	test("TEST H: core.MediaSession is defined, registered in CAPABILITY_MAP, and manages state", () => {
		const context = vm.createContext({
			URL,
			console,
			setTimeout,
			clearTimeout,
		});
		vm.runInContext(
			fs.readFileSync(path.join(root, "js/core/sources.js"), "utf8"),
			context,
		);
		vm.runInContext(
			fs.readFileSync(path.join(root, "js/core/job-state.js"), "utf8"),
			context,
		);
		vm.runInContext(
			fs.readFileSync(
				path.join(root, "js/core/media-session.js"),
				"utf8",
			),
			context,
		);

		const core = context.appYaCore;
		assert.equal(
			typeof core.MediaSession,
			"function",
			"core.MediaSession must be a constructor function/class",
		);
		assert.equal(
			typeof core.createMediaSession,
			"function",
			"core.createMediaSession must be a factory function",
		);

		assert.doesNotThrow(() => {
			core.assertCapabilities(["media.session"], "MediaSessionTest");
		});

		let notified = 0;
		const session = core.createMediaSession({
			source: "youtube",
			onUpdate: () => {
				notified++;
			},
		});

		assert.equal(session.isActive(), false);
		assert.equal(session.getJob(), null);

		session.setJob({
			taskId: "task-100",
			state: "downloading",
			phase: "downloading",
			percent: 25,
			bytesReceived: 1024,
			totalBytes: 4096,
		});

		assert.equal(session.isActive(), true);
		assert.equal(session.getJob().percent, 25);
		assert.equal(notified >= 1, true);

		session.updateProgress({ percent: 50, bytesReceived: 2048 });
		assert.equal(session.getJob().percent, 50);

		session.updateProgress({ percent: 100, state: "completed" });
		assert.equal(session.isActive(), false);
		assert.equal(session.getJob().state, "completed");
		assert.equal(session.getJob().percent, 100);

		session.setJob(null);
		assert.equal(session.getJob(), null);
		assert.equal(session.isActive(), false);
	});

	// TEST I: Phase 2 dead code and payload minimization guards
	test("TEST I: Phase 2 architectural guards enforce dead code elimination and manifest hygiene", () => {
		// 1. lame.min.js must not exist on disk
		assert.equal(
			fs.existsSync(path.join(root, "js/vendor/lame.min.js")),
			false,
			"lame.min.js must be deleted",
		);

		// 2. Manifests must not reference lame or load id3-writer on YouTube
		for (const manifestFile of ["manifest.json", "manifest_Firefox.json"]) {
			const raw = fs.readFileSync(path.join(root, manifestFile), "utf8");
			assert.equal(
				raw.includes("lame.min.js"),
				false,
				`${manifestFile} must not reference lame`,
			);
			const manifest = JSON.parse(raw);
			const ytBlock = manifest.content_scripts.find((cs) =>
				cs.matches?.some((m) => m.includes("youtube.com")),
			);
			assert.ok(ytBlock, "YouTube content script block must exist");
			assert.equal(
				ytBlock.js.some((f) => f.includes("browser-id3-writer")),
				false,
				"YouTube must not load ID3Writer",
			);
			assert.equal(
				ytBlock.js.some((f) => f.includes("page-bridge.js")),
				false,
				"YouTube must not load page-bridge",
			);
			assert.equal(
				ytBlock.js.some((f) => f.includes("auth-modal.js")),
				false,
				"YouTube must not load auth-modal",
			);
		}

		// 3. appYa.ICONS must not exist
		const iconsCode = fs.readFileSync(
			path.join(root, "ui/injected/icons.js"),
			"utf8",
		);
		assert.equal(
			/appYa\.ICONS\s*=/.test(iconsCode),
			false,
			"appYa.ICONS alias must be deleted",
		);

		// 4. Dead Core APIs must not exist
		const mediaCode = fs.readFileSync(
			path.join(root, "js/core/media.js"),
			"utf8",
		);
		assert.equal(
			mediaCode.includes("MEDIA_SCHEMA_VERSION"),
			false,
			"MEDIA_SCHEMA_VERSION must be deleted",
		);
		assert.equal(
			mediaCode.includes("MEDIA_SOURCES"),
			false,
			"MEDIA_SOURCES must be deleted",
		);
		assert.equal(
			mediaCode.includes("createHistoryMetadata"),
			false,
			"createHistoryMetadata must be deleted",
		);

		const sourcesCode = fs.readFileSync(
			path.join(root, "js/core/sources.js"),
			"utf8",
		);
		assert.equal(
			sourcesCode.includes("clear()"),
			false,
			"sources.clear must be deleted",
		);

		// 5. Generic runtime must not have YouTube-specific events
		const runtimeCode = fs.readFileSync(
			path.join(root, "js/core/runtime.js"),
			"utf8",
		);
		assert.equal(
			runtimeCode.includes("yt-navigate-finish"),
			false,
			"core runtime must not mention yt-navigate-finish",
		);
		assert.equal(
			runtimeCode.includes("selectSiteAdapter"),
			false,
			"selectSiteAdapter must be deleted",
		);

		// 6. DASH parser and decodeXmlText must be canonical (exactly 1 implementation)
		function walkJs(dir) {
			let res = [];
			for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, e.name);
				if (e.isDirectory()) res = res.concat(walkJs(full));
				else if (e.name.endsWith(".js") && !full.includes("vendor"))
					res.push(full);
			}
			return res;
		}
		const allProductionJs = walkJs(path.join(root, "js"));
		const dashParserFiles = allProductionJs.filter((f) =>
			fs.readFileSync(f, "utf8").includes("function parseDashManifest("),
		);
		assert.equal(
			dashParserFiles.length,
			1,
			"Exactly one parseDashManifest implementation allowed in production JS",
		);
		assert.ok(
			dashParserFiles[0].includes("instagram"),
			"Single parseDashManifest must reside in instagram",
		);

		const decodeXmlFiles = allProductionJs.filter((f) =>
			fs.readFileSync(f, "utf8").includes("function decodeXmlText("),
		);
		assert.equal(
			decodeXmlFiles.length,
			1,
			"Exactly one decodeXmlText implementation allowed in production JS",
		);
	});

	// TEST J: Yandex site integration strictly adheres to thin adapter invariants
	test("TEST J: Yandex site integration strictly adheres to thin adapter invariants", () => {
		const yxBgCode = fs.readFileSync(
			path.join(root, "js/sites/yandex/background.js"),
			"utf8",
		);
		const yxContentCode = fs.readFileSync(
			path.join(root, "js/sites/yandex/content.js"),
			"utf8",
		);
		const yxMainCode = fs.readFileSync(
			path.join(root, "js/sites/yandex/main.js"),
			"utf8",
		);
		const yxMediaCode = fs.readFileSync(
			path.join(root, "js/sites/yandex/media.js"),
			"utf8",
		);
		const allYxCode = yxBgCode + yxContentCode + yxMainCode + yxMediaCode;

		// 1. Zero direct chrome.downloads.download
		assert.equal(
			/chrome\.downloads\.download/.test(allYxCode),
			false,
			"Yandex site layer must NOT call chrome.downloads.download directly",
		);

		// 2. Zero direct chrome.downloads.onChanged
		assert.equal(
			/chrome\.downloads\.onChanged/.test(allYxCode),
			false,
			"Yandex site layer must NOT call chrome.downloads.onChanged directly",
		);

		// 3. Zero DownloadManager private API calls (_startChromeDownload, etc.)
		assert.equal(
			/downloadManager\._/.test(allYxCode),
			false,
			"Yandex site layer must NOT call private DownloadManager APIs",
		);

		// 4. Zero direct ID3Writer generic tagging implementation
		assert.equal(
			/new\s+ID3Writer\b/.test(allYxCode),
			false,
			"Yandex site layer must NOT instantiate ID3Writer directly (must use core.createTaggedAudioBlob / core.tagAudioBuffer)",
		);

		// 5. Zero legacy standalone modal
		assert.equal(
			/openStandaloneModal/.test(allYxCode),
			false,
			"Yandex site layer must NOT contain legacy openStandaloneModal",
		);
		assert.equal(
			/yandex-standalone-studio-modal/.test(allYxCode),
			false,
			"Yandex site layer must NOT reference yandex-standalone-studio-modal",
		);
	});
});
