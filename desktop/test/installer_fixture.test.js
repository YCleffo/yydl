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

const appyaExe = path.resolve(__dirname, "../../dist/desktop/AppYa.exe");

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
				timeout: 15000,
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
			"dist/desktop/AppYa.exe must be compiled before running tests!",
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
		assert.deepEqual(fs.readdirSync(modDir).sort(),
			[...Object.keys(modules), ...Object.keys(sources), "tinyasr.asar", "lyrics-engine.exe"].sort());
		const engine = path.join(modDir, "lyrics-engine.exe");
		const built = path.join(root, "build/desktop/lyrics-engine.exe");
		if (fs.existsSync(built)) assert.equal(sha256File(engine), sha256File(built));
		assert.equal(fs.readFileSync(engine).toString("ascii", 0, 2), "MZ");
		const model = fs.readFileSync(path.join(modDir, "tinyasr.asar"));
		const start = 8 + model.readUInt32LE(4);
		const tree = JSON.parse(model.toString("utf8", 16, 16 + model.readUInt32LE(12)));
		const modelDir = path.join(pkgFixtureDir, "models");
		fs.mkdirSync(modelDir);
		for (const [file, , expected] of require("../tools/prepare-tinyasr").files) {
			const entry = tree.files[file];
			const pos = start + Number(entry.offset);
			const bytes = model.subarray(pos, pos + entry.size);
			assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), expected, file);
			if (file !== "ka-hy.tzf.gz") fs.writeFileSync(path.join(modelDir, file), bytes);
		}
		for (const [name, content] of Object.entries(modules)) {
			const digest = crypto.createHash("sha256").update(content).digest("hex");
			assert.equal(sha256File(path.join(modDir, name)), digest, name);
		}
		for (const [name, source] of Object.entries(sources)) {
			assert.equal(sha256File(path.join(modDir, name)), sha256File(path.join(root, source)), name);
		}
		// Use the packed worker, binary and models, even when the build cache
		// no longer exists. An absent binary must still support the same API.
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
