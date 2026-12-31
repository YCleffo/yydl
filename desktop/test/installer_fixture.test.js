"use strict";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { buildSyntheticAsar } = require("./helpers/synthetic_asar.js");
const { buildDesktopModules } = require("../../scripts/build-desktop-mod.js");
const { createRecognizer } = require("../mod/lyrics-recognizer.js");

function sha256File(filePath) {
	const buf = fs.readFileSync(filePath);
	return crypto.createHash("sha256").update(buf).digest("hex");
}

const { lite, exePath: appyaExe, out } = require("../tools/desktop-target");

// ============================================================================
// SUITE 1: Standalone Reproducible Unit Tests (Zero External Dependencies)
// ============================================================================
describe("AppYa Standalone Reproducible C-Patcher Tests", () => {
	const testBaseDir = path.join(
		os.tmpdir(),
		"appya_test_synthetic_" + process.pid,
	);
	const fixtureDir = path.join(testBaseDir, "fixture");
	const appyaDir = path.join(testBaseDir, "appya");
	const fixtureResources = path.join(fixtureDir, "resources");
	const fixtureAsar = path.join(fixtureResources, "app.asar");
	const clientExe = path.join(fixtureDir, "Яндекс Музыка.exe");

	let originalSha = "";
	let modules;

	function runPatcher(args) {
		try {
			execFileSync(appyaExe, args, {
				windowsHide: true,
				timeout: 60000,
			});
			return { exitCode: 0 };
		} catch (e) {
			return {
				exitCode: e.status !== undefined ? e.status : 1,
				error: e,
			};
		}
	}

	before(async () => {
		assert.ok(
			fs.existsSync(appyaExe),
			appyaExe + " must be compiled before running tests!",
		);
		modules = await buildDesktopModules();

		if (fs.existsSync(testBaseDir)) {
			fs.rmSync(testBaseDir, { recursive: true, force: true });
		}
		fs.mkdirSync(fixtureResources, { recursive: true });

		const syntheticBuf = buildSyntheticAsar({ version: "5.99.0" });
		fs.writeFileSync(fixtureAsar, syntheticBuf);
		fs.writeFileSync(clientExe, "");

		originalSha = sha256File(fixtureAsar);
		assert.ok(originalSha && originalSha.length === 64);
	});

	after(() => {
		if (fs.existsSync(testBaseDir)) {
			try {
				fs.rmSync(testBaseDir, { recursive: true, force: true });
			} catch (_) {}
		}
	});

	test("Clean Install: Directory creation, mod extraction, backup & state", () => {
		assert.equal(
			fs.existsSync(appyaDir),
			false,
			"AppYa dir must not exist prior to clean install",
		);

		const res = runPatcher([
			"/install",
			"/quiet",
			"/fixture",
			fixtureDir,
			"/appya-dir",
			appyaDir,
		]);
		assert.equal(res.exitCode, 0, "Installer must return exit code 0");

		// 1. Recursive directory creation
		assert.ok(fs.existsSync(path.join(appyaDir, "mod")), "mod directory created");
		assert.ok(fs.existsSync(path.join(appyaDir, "backup")), "backup directory created");
		assert.ok(fs.existsSync(path.join(appyaDir, "logs")), "logs directory created");

		// 2. Mod files extracted
		assert.ok(fs.existsSync(path.join(appyaDir, "mod", "main.js")), "main.js extracted");
		assert.ok(fs.existsSync(path.join(appyaDir, "mod", "preload.js")), "preload.js extracted");
		assert.ok(fs.existsSync(path.join(appyaDir, "mod", "renderer.js")), "renderer.js extracted");
		assert.ok(fs.existsSync(path.join(appyaDir, "mod", "styles.css")), "styles.css extracted");

		// 3. Compact backup file created (< 1 MB)
		const expectedBackupName = `app.asar.5.99.0.${originalSha}.bak`;
		const backupPath = path.join(appyaDir, "backup", expectedBackupName);
		assert.ok(fs.existsSync(backupPath), "Backup file must exist");
		const bakStat = fs.statSync(backupPath);
		assert.ok(bakStat.size < 1024 * 1024, "Backup must be under 1 MB");
		const bakHdr = fs.readFileSync(backupPath).subarray(0, 8).toString("utf8");
		assert.equal(bakHdr, "APPYABAK", "Backup magic must be APPYABAK");

		// 4. State file written and valid
		const statePath = path.join(appyaDir, "state.json");
		assert.ok(fs.existsSync(statePath), "state.json must exist");
		const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
		assert.equal(state.schemaVersion, 1);
		assert.equal(state.appVersion, "5.99.0");
		assert.equal(state.modVersion, require("../../manifest.json").version);
		assert.match(state.modBuild, /^[0-9a-f]{8}$/);
		assert.equal(state.originalAsarSha256, originalSha);
		assert.ok(state.patchedAsarSha256 && state.patchedAsarSha256.length === 64);
		assert.ok(state.installedAtUtc && state.installedAtUtc.endsWith("Z"));
		assert.ok(state.installedAtEpoch > 0);
		assert.equal(state.patchStrategy, "index.js-bootstrap-v1");

		// 5. Patched ASAR file updated
		const currentSha = sha256File(fixtureAsar);
		assert.equal(currentSha, state.patchedAsarSha256);
		assert.notEqual(currentSha, originalSha);
	});

	test("Check compares client, release, build, launcher and actual files before reporting success", () => {
		const run = command => execFileSync(appyaExe,
			[command, "/quiet", "/fixture", fixtureDir, "/appya-dir", appyaDir],
			{ encoding: "utf8", windowsHide: true, timeout: 30000 });
		const check = () => JSON.parse(run("/check"));
		const file = path.join(appyaDir, "state.json");
		const state = JSON.parse(fs.readFileSync(file, "utf8"));
		const expected = { status: "installed", client: "5.99.0", version: state.modVersion,
			build: state.modBuild, installedVersion: state.modVersion, installedBuild: state.modBuild };
		assert.deepEqual(check(), expected);
		const missing = clientExe + ".old";
		fs.renameSync(clientExe, missing);
		try {
			assert.throws(check, error => error.status === 1 && JSON.parse(error.stdout).status === "missing");
			assert.equal(sha256File(fixtureAsar), state.patchedAsarSha256);
		} finally {
			fs.renameSync(missing, clientExe);
		}
		assert.deepEqual(check(), expected);
		for (const [entry, status] of [
			[{ modVersion: "2.1.53" }, "different"], [{ modVersion: "99.1.0" }, "newer"],
			[{ modBuild: "badd00d0" }, "different"], [{ appVersion: "4.9.0" }, "client-updated"],
		]) {
			fs.writeFileSync(file, JSON.stringify({ ...state, ...entry }));
			assert.equal(check().status, status);
			assert.equal(check().client, "5.99.0");
		}
		fs.writeFileSync(file, JSON.stringify(state, null, 2));
		for (const name of ["AppYa.exe", "mod/renderer.js"]) {
			const target = path.join(appyaDir, name);
			const previous = fs.readFileSync(target);
			const damaged = Buffer.from(previous);
			damaged[damaged.length - 1] ^= 1;
			fs.writeFileSync(target, damaged);
			assert.equal(check().status, "repair");
			run("/update");
			assert.deepEqual(check(), expected);
			assert.ok(fs.readFileSync(target).equals(previous));
		}
	});

	test("ASAR Integrity & Bootstrap Verification", () => {
		const fd = fs.openSync(fixtureAsar, "r");
		const prefix = Buffer.alloc(16);
		fs.readSync(fd, prefix, 0, 16, 0);

		const headerPayloadSize = prefix.readUInt32LE(4);
		const jsonLen = prefix.readUInt32LE(12);
		const baseOffset = 8 + headerPayloadSize;

		const headerBuf = Buffer.alloc(jsonLen);
		fs.readSync(fd, headerBuf, 0, jsonLen, 16);
		const header = JSON.parse(headerBuf.toString("utf8"));

		const idxEntry = header.files["index.js"];
		assert.ok(idxEntry, "index.js entry must exist in header");
		assert.equal(idxEntry.size, 10000 + 453, "Size must increase by 453-byte bootstrap");

		const idxData = Buffer.alloc(idxEntry.size);
		fs.readSync(
			fd,
			idxData,
			0,
			idxEntry.size,
			baseOffset + parseInt(idxEntry.offset, 10),
		);
		fs.closeSync(fd);

		const idxStr = idxData.toString("utf8", 0, 200);
		assert.ok(idxStr.startsWith('try{const _fs=require("fs")'), "Bootstrap at start of index.js");

		const fullIdxStr = idxData.toString("utf8");
		const matches = fullIdxStr.match(/bootstrap\.log/g);
		assert.equal(matches ? matches.length : 0, 1, "Bootstrap occurs exactly once in index.js");

		if (idxEntry.integrity && idxEntry.integrity.hash) {
			const actualIndexSha = crypto.createHash("sha256").update(idxData).digest("hex");
			assert.equal(
				idxEntry.integrity.hash,
				actualIndexSha,
				"Integrity hash in ASAR header must match SHA256 of patched index.js!",
			);
		}
	});

	test("Idempotent Repair: Repeated repairs maintain consistent state and single backup", () => {
		const hashBefore = sha256File(fixtureAsar);

		for (let i = 0; i < 3; i++) {
			const res = runPatcher([
				"/repair",
				"/quiet",
				"/fixture",
				fixtureDir,
				"/appya-dir",
				appyaDir,
			]);
			assert.equal(res.exitCode, 0, `Repair run ${i + 1} must succeed`);
			const hashAfter = sha256File(fixtureAsar);
			assert.equal(hashAfter, hashBefore, `Hash after repair ${i + 1} must remain identical`);
		}

		const backupFiles = fs.readdirSync(path.join(appyaDir, "backup"));
		assert.equal(backupFiles.length, 1, "Backup must not multiply upon repeated repair");
	});

	test("State Corruption: Invalid JSON in state.json does not crash repair", () => {
		const statePath = path.join(appyaDir, "state.json");
		fs.writeFileSync(statePath, "{ INVALID JSON CORRUPTED DATA !!!", "utf8");

		const res = runPatcher([
			"/repair",
			"/quiet",
			"/fixture",
			fixtureDir,
			"/appya-dir",
			appyaDir,
		]);
		assert.equal(res.exitCode, 0, "Repair must handle corrupted state without crashing");

		const reloaded = JSON.parse(fs.readFileSync(statePath, "utf8"));
		assert.equal(reloaded.schemaVersion, 1);
		assert.equal(reloaded.appVersion, "5.99.0");
	});

	test("Full Uninstall: Exact bit-for-bit restoration & cleanup of mod artifacts", () => {
		const res = runPatcher([
			"/uninstall",
			"/quiet",
			"/fixture",
			fixtureDir,
			"/appya-dir",
			appyaDir,
		]);
		assert.equal(res.exitCode, 0, "Uninstall must return exit code 0");

		const restoredSha = sha256File(fixtureAsar);
		assert.equal(
			restoredSha,
			originalSha,
			"Restored app.asar MUST match original SHA-256 bit-for-bit!",
		);

		assert.equal(fs.existsSync(path.join(appyaDir, "mod")), false, "mod directory removed");
		assert.equal(fs.existsSync(path.join(appyaDir, "state.json")), false, "state.json removed");
	});

	test("Electron Fuses Gate: Incompatible fuses halt install and exit with code 1", () => {
		const fuseFixtureDir = path.join(testBaseDir, "fuse_fixture");
		const fuseResDir = path.join(fuseFixtureDir, "resources");
		const fuseAppyaDir = path.join(testBaseDir, "fuse_appya");
		fs.mkdirSync(fuseResDir, { recursive: true });

		const fuseAsar = path.join(fuseResDir, "app.asar");
		fs.writeFileSync(fuseAsar, buildSyntheticAsar());

		// Create mock client EXE with active fuse sentinel (fuses enabled, no hash pattern)
		const fuseExe = path.join(fuseFixtureDir, "Яндекс Музыка.exe");
		const exeBuffer = Buffer.alloc(2 * 1024 * 1024);
		const sentinel = Buffer.from("dL7pKGdnNz796PbbjQW5bGaO");
		sentinel.copy(exeBuffer, 1024);
		exeBuffer[1024 + 24] = 1; // fuse version
		exeBuffer[1024 + 25 + 4] = 0x91; // enableEmbeddedAsarIntegrityValidation strictly enabled
		fs.writeFileSync(fuseExe, exeBuffer);

		const res = runPatcher([
			"/install",
			"/quiet",
			"/fixture",
			fuseFixtureDir,
			"/appya-dir",
			fuseAppyaDir,
		]);

		assert.notEqual(res.exitCode, 0, "Installer must reject incompatible Electron fuses");
	});

	test("End-to-End Packaging: Extracted files match the built app and the shared equalizer", async () => {
		const pkgFixtureDir = path.join(testBaseDir, "pkg_fixture");
		const pkgResDir = path.join(pkgFixtureDir, "resources");
		const pkgAppyaDir = path.join(testBaseDir, "pkg_appya");
		fs.mkdirSync(pkgResDir, { recursive: true });

		fs.writeFileSync(path.join(pkgResDir, "app.asar"), buildSyntheticAsar());
		fs.writeFileSync(path.join(pkgFixtureDir, "Яндекс Музыка.exe"), "");

		const res = runPatcher([
			"/install",
			"/quiet",
			"/fixture",
			pkgFixtureDir,
			"/appya-dir",
			pkgAppyaDir,
		]);
		assert.equal(res.exitCode, 0, "Install must succeed");

		const modDir = path.join(pkgAppyaDir, "mod");
		const root = path.resolve(__dirname, "../..");
		const sources = {
			"equalizer.js": "js/sites/yandex/equalizer.js",
			"wallpaper-view.js": "desktop/mod/wallpaper-view.js",
			"wallpaper.html": "desktop/mod/wallpaper.html",
		};
		const binaries = lite ? ["wallpaper-host.exe"] : ["lyrics-engine.exe", "wallpaper-host.exe"];
		const runtime = lite ? [] : ["tinyasr.wasm", "TinyASR-LICENSES.txt"];
		assert.deepEqual(fs.readdirSync(modDir).sort(),
			[...Object.keys(modules), ...Object.keys(sources), ...runtime, ...binaries].sort());
		assert.ok(fs.statSync(appyaExe).size < 3 * 1024 * 1024, "the installer must stay independent of language packs");
		for (const name of binaries) {
			const file = path.join(modDir, name);
			const built = path.join(out, name);
			if (fs.existsSync(built)) assert.equal(sha256File(file), sha256File(built));
			assert.equal(fs.readFileSync(file).toString("ascii", 0, 2), "MZ");
		}
		const host = path.join(modDir, "wallpaper-host.exe");
		assert.ok(fs.statSync(host).size < 400 * 1024);
		const probe = execFileSync(host, ["/wallpaper-visibility"], { input: Buffer.alloc(8), windowsHide: true, timeout: 5000 });
		assert.equal(probe.filter(b => b !== 2 && b !== 3).length, 1);
		assert.ok(probe.every(b => b <= 3));
		const events = execFileSync(host, ["/wallpaper-events"], { input: Buffer.alloc(0), windowsHide: true, timeout: 5000 });
		assert.ok(events.every(b => b === 2 || b === 3), "event-only mode must not perform coverage checks");
		for (const [name, content] of Object.entries(modules)) {
			const digest = crypto.createHash("sha256").update(content).digest("hex");
			assert.equal(sha256File(path.join(modDir, name)), digest, name);
		}
		for (const [name, source] of Object.entries(sources)) {
			assert.equal(sha256File(path.join(modDir, name)), sha256File(path.join(root, source)), name);
		}
		if (lite) {
			for (const name of ["main.js", "preload.js", "renderer.js"]) {
				assert.doesNotMatch(fs.readFileSync(path.join(modDir, name), "utf8"),
					/huggingface\.co|tinyasr\.wasm|whisper-cli|silero_vad|appya:lyrics:(?:recognize|deep|audio|prefetch|choose|model)|franc-all/);
			}
			return;
		}
		const { assets, models } = require("../mod/lyrics-models");
		assert.equal(sha256File(path.join(modDir, "tinyasr.wasm")), assets["tinyasr.wasm"][1]);
		const notices = fs.readFileSync(path.join(modDir, "TinyASR-LICENSES.txt"), "utf8");
		assert.ok(notices.includes("GNU GENERAL PUBLIC LICENSE") && notices.includes("Silero VAD"));
		// A clean offline build need not download any weights. Run an actual
		// recognition when the developer has the local test packs available.
		const cacheDir = path.join(root, "models/tinyasr");
		const engine = path.join(modDir, "lyrics-engine.exe");
		const { createInstalledRecognizer } = require("../mod/lyrics-recognizer");
		const { createModelCache } = require("../mod/lyrics-cache");
		const modelDir = path.join(modDir, "models");
		const packs = [models.ru, "silero_vad.onnx.gz"].sort();
		async function checkPacks(available) {
			const reads = [];
			const cache = createModelCache(modDir, { fetchFile: async url => {
				const file = path.basename(url);
				reads.push(file);
				// A missing pack is an HTTP error. Opening a nonexistent stream
				// here can emit ENOENT before the cache attaches its reader.
				if (!available) return new Response(null, { status: 404 });
				return { ok: true, body: fs.createReadStream(path.join(cacheDir, file)) };
			} });
			const installed = createInstalledRecognizer({ modDir, cache });
			try {
				assert.equal(await installed.run(null, "ru"), null);
				assert.deepEqual(reads, [], "a warmup cannot initiate downloads");
				const result = await installed.run({ pcm: new ArrayBuffer(64000), language: "ru" });
				assert.deepEqual(reads.sort(), packs);
				assert.deepEqual(result, available ? [] : null);
				assert.deepEqual(fs.readdirSync(modelDir).sort(), available ? packs : []);
				if (available) assert.equal(installed.backend, "native");
			} finally { installed.close(); }
		}
		// Always cover an offline first run, even on a developer machine.
		await checkPacks(false);
		if (!packs.every(name => fs.existsSync(path.join(cacheDir, name)))) return;
		await checkPacks(true);
		for (const [backend, executable] of [["native", engine], ["wasm", path.join(modDir, "absent.exe")]]) {
			const decoder = createRecognizer({ modDir, executable });
			try {
				const warm = decoder.run(modelDir, null, "ru");
				const frame = decoder.run(modelDir, { pcm: new ArrayBuffer(2 * 64000), language: "ru" });
				assert.ok(await warm);
				assert.deepEqual(await frame, []);
				assert.deepEqual(await decoder.run(modelDir, {
					pcm: new ArrayBuffer(2 * 64000), language: "ru", verify: true,
				}), { words: [], check: [] });
				assert.equal(decoder.backend, backend);
			} finally { decoder.close(); }
		}
	});

	test("One installer switches editions and remembers Lite through repairs", { skip: lite }, async () => {
		const client = path.join(testBaseDir, "edition-client");
		const data = path.join(testBaseDir, "edition-data");
		const mod = path.join(data, "mod");
		const archive = path.join(client, "resources", "app.asar");
		fs.mkdirSync(path.dirname(archive), { recursive: true });
		fs.writeFileSync(archive, buildSyntheticAsar());
		fs.writeFileSync(path.join(client, "Яндекс Музыка.exe"), "");
		const original = sha256File(archive);
		const run = (...args) => execFileSync(appyaExe,
			[...args, "/quiet", "/fixture", client, "/appya-dir", data],
			{ windowsHide: true, timeout: 30000, encoding: "utf8" });
		const edition = () => JSON.parse(fs.readFileSync(path.join(data, "state.json"), "utf8")).edition;
		const light = await buildDesktopModules(true);
		run("/install", "/lite");
		assert.equal(JSON.parse(run("/check", "/full")).status, "different");
		for (const command of ["/check", "/repair"]) {
			run(command);
			assert.equal(edition(), "lite");
			assert.equal(JSON.parse(run("/check")).status, "installed");
			for (const [name, source] of Object.entries(light))
				assert.ok(fs.readFileSync(path.join(mod, name)).equals(Buffer.from(source)), name);
			for (const name of ["lyrics-worker.js", "lyrics-engine.exe", "tinyasr.wasm", "models"])
				assert.equal(fs.existsSync(path.join(mod, name)), false, name);
		}
		run("/update", "/full");
		assert.equal(edition(), "full");
		assert.equal(JSON.parse(run("/check")).status, "installed");
		assert.ok(fs.existsSync(path.join(mod, "lyrics-engine.exe")));
		assert.equal(fs.existsSync(path.join(mod, "models")), false, "quiet install stays offline");
		run("/update", "/lite");
		assert.equal(edition(), "lite");
		assert.equal(fs.existsSync(path.join(mod, "lyrics-engine.exe")), false);
		run("/uninstall");
		assert.equal(sha256File(archive), original);
	});

	test("End-to-End Repair: Overwrites stale/modified mod files with fresh embedded resources", () => {
		const repFixtureDir = path.join(testBaseDir, "rep_fixture");
		const repResDir = path.join(repFixtureDir, "resources");
		const repAppyaDir = path.join(testBaseDir, "rep_appya");
		fs.mkdirSync(repResDir, { recursive: true });

		fs.writeFileSync(path.join(repResDir, "app.asar"), buildSyntheticAsar());
		fs.writeFileSync(path.join(repFixtureDir, "Яндекс Музыка.exe"), "");

		let res = runPatcher([
			"/install",
			"/quiet",
			"/fixture",
			repFixtureDir,
			"/appya-dir",
			repAppyaDir,
		]);
		assert.equal(res.exitCode, 0);

		const modDir = path.join(repAppyaDir, "mod");
		const installedStyles = path.join(modDir, "styles.css");
		fs.writeFileSync(installedStyles, "/* STALE_CORRUPTED_CSS */", "utf8");
		const obsolete = path.join(modDir, "yandex-download-common.js");
		fs.writeFileSync(obsolete, "stale");
		const host = path.join(modDir, "wallpaper-host.exe");
		const previousWrite = fs.statSync(host).mtimeMs;
		fs.writeFileSync(path.join(modDir, "tinyasr.asar"), "offline archive");
		fs.mkdirSync(path.join(modDir, "models"));
		fs.writeFileSync(path.join(modDir, "models", "test.tzf.gz"), "cached pack");

		res = runPatcher([
			"/repair",
			"/quiet",
			"/fixture",
			repFixtureDir,
			"/appya-dir",
			repAppyaDir,
		]);
		assert.equal(res.exitCode, 0);
		assert.equal(fs.existsSync(obsolete), false);
		assert.equal(fs.statSync(host).mtimeMs, previousWrite);
		assert.equal(fs.readFileSync(path.join(modDir, "tinyasr.asar"), "utf8"), "offline archive");
		assert.equal(fs.readFileSync(path.join(modDir, "models", "test.tzf.gz"), "utf8"), "cached pack");

		assert.equal(
			fs.readFileSync(installedStyles, "utf8"),
			modules["styles.css"],
			"Repair must overwrite stale styles.css with fresh embedded resource",
		);
	});
});

// ============================================================================
// SUITE 2: Optional Historical Official Client Regression Tests (5.122.0)
// ============================================================================
const historicalSha = "58ac03a5fb4979b4c256b642a432fd1864a206cad513339ae247c27e522917d6";
function findHistoricalFixture() {
	const cached = path.resolve(__dirname, "../../.cache/fixtures/5.122.0/app.asar");
	// An explicitly supplied fixture must pass the test's SHA check, even on a
	// machine with a valid AppYa backup.
	if (fs.existsSync(cached)) return cached;

	const backupDir = path.join(process.env.LOCALAPPDATA || ".", "AppYa", "backup");
	if (!fs.existsSync(backupDir)) return;
	return fs.readdirSync(backupDir)
		.filter((name) => name === "app.asar.original" ||
			(name.startsWith("app.asar.") && name.includes(historicalSha)))
		.map((name) => path.join(backupDir, name))
		.find((file) => sha256File(file) === historicalSha);
}
const origBackupSource = findHistoricalFixture();

describe(
	"AppYa Historical 5.122.0 Client Regression",
	{
		skip: !origBackupSource
			? "Historical 5.122.0 official client backup not present on this machine (Optional historical regression skipped)"
			: false,
	},
	() => {
		const histTestDir = path.join(
			os.tmpdir(),
			"appya_test_historical_" + process.pid,
		);
		const fixtureDir = path.join(histTestDir, "fixture");
		const appyaDir = path.join(histTestDir, "appya");
		const fixtureResources = path.join(fixtureDir, "resources");
		const fixtureAsar = path.join(fixtureResources, "app.asar");

		before(() => {
			if (fs.existsSync(histTestDir)) {
				fs.rmSync(histTestDir, { recursive: true, force: true });
			}
			fs.mkdirSync(fixtureResources, { recursive: true });
			fs.copyFileSync(origBackupSource, fixtureAsar);
			fs.writeFileSync(path.join(fixtureDir, "Яндекс Музыка.exe"), "");
		});

		after(() => {
			if (fs.existsSync(histTestDir)) {
				try {
					fs.rmSync(histTestDir, { recursive: true, force: true });
				} catch (_) {}
			}
		});

		test("Historical 5.122.0: Clean install, full-tree validation & bit-for-bit restore", () => {
			const initialSha = sha256File(fixtureAsar);
			assert.equal(initialSha, historicalSha, "Expected the original 5.122.0 app.asar");

			// Install
			execFileSync(
				appyaExe,
				["/install", "/quiet", "/fixture", fixtureDir, "/appya-dir", appyaDir],
				{ windowsHide: true, timeout: 30000 },
			);

			const patchedSha = sha256File(fixtureAsar);
			assert.equal(patchedSha, "1ea554ffaf5bb2e9388d5f1efdf5957efa36b6053ddfe3599dd3dd2c2c03fe54");

			// Uninstall
			execFileSync(
				appyaExe,
				["/uninstall", "/quiet", "/fixture", fixtureDir, "/appya-dir", appyaDir],
				{ windowsHide: true, timeout: 30000 },
			);

			const restoredSha = sha256File(fixtureAsar);
			assert.equal(restoredSha, initialSha, "Must restore historical 5.122.0 bit-for-bit");
		});
	},
);
