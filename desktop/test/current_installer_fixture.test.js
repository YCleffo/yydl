"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { derive } = require("../tools/derive-asar-descriptor.js");
const { bundleDesktopEntry } = require("../../scripts/build-desktop-mod.js");
const { prepareCleanFixture } = require("./helpers/clean_client_fixture.js");

const programDirs = [
	process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
	process.env.LOCALAPPDATA,
	process.env.PROGRAMFILES,
	process.env["PROGRAMFILES(X86)"],
	process.env.ProgramW6432,
].filter(Boolean);

const asarCandidates = programDirs.flatMap((dir) => [
	path.join(dir, "YandexMusic", "resources", "app.asar"),
	path.join(dir, "Programs", "YandexMusic", "resources", "app.asar"),
]);
const sourceAsar = asarCandidates.find((c) => fs.existsSync(c)) || asarCandidates[0];

const exeCandidates = [
	path.join(path.dirname(path.dirname(sourceAsar)), "Яндекс Музыка.exe"),
	path.join(path.dirname(path.dirname(sourceAsar)), "YandexMusic.exe"),
];
const sourceExe = exeCandidates.find(c => fs.existsSync(c)) || exeCandidates[0];
const { exePath: executable, lite } = require("../tools/desktop-target");
const hashFile = (file) =>
	crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test(
	"Active official Yandex Music client builder patches and restores isolated fixture",
	{
		skip:
			!fs.existsSync(sourceAsar) || !fs.existsSync(executable)
				? "Official app.asar or compiled builder unavailable"
				: false,
	},
	() => {
		const initialSourceHash = hashFile(sourceAsar);
		const initialClientExeHash = fs.existsSync(sourceExe)
			? hashFile(sourceExe)
			: null;
		const initialExeHash = hashFile(executable);

		const tempDir = fs.mkdtempSync(
			path.join(os.tmpdir(), "appya-test-client-"),
		);
		const fixtureDir = path.join(tempDir, "client");
		const appyaDir = path.join(tempDir, "mod");
		const fixtureAsar = path.join(fixtureDir, "resources", "app.asar");
		const run = (action) =>
			execFileSync(
				executable,
				[
					action,
					"/quiet",
					"/fixture",
					fixtureDir,
					"/appya-dir",
					appyaDir,
				],
				{ windowsHide: true, timeout: 60000 },
			);
		try {
			prepareCleanFixture(
				sourceAsar,
				fixtureAsar,
				path.join(process.env.LOCALAPPDATA || "", "AppYa", "backup"),
			);
			const descriptor = derive(fixtureAsar);
			const expectedVersion = descriptor.version;
			const sourceHash = descriptor.originalAsarSha256;
			const patchedHash = descriptor.patchedAsarSha256;

			fs.writeFileSync(path.join(fixtureDir, "Яндекс Музыка.exe"), "");
			run("/install");
			assert.equal(hashFile(fixtureAsar), patchedHash);
			assert.ok(!fs.existsSync(path.join(appyaDir, "mod", "tinyasr.asar")));
			assert.ok(fs.statSync(path.join(appyaDir, "mod", "wallpaper-host.exe")).size < 400 * 1024);
			if (lite) {
				for (const name of ["tinyasr.wasm", "lyrics-engine.exe", "lyrics-worker.js"])
					assert.ok(!fs.existsSync(path.join(appyaDir, "mod", name)));
			} else {
				assert.ok(fs.statSync(path.join(appyaDir, "mod", "tinyasr.wasm")).size > 0);
				assert.ok(fs.statSync(path.join(appyaDir, "mod", "lyrics-engine.exe")).size > 0);
				assert.equal(hashFile(path.join(appyaDir, "mod", "lyrics-worker.js")),
					crypto.createHash("sha256").update(bundleDesktopEntry("lyrics-worker.js")).digest("hex"));
			}
			for (const name of ["wallpaper.html", "wallpaper-view.js"]) {
				assert.equal(
					hashFile(path.join(appyaDir, "mod", name)),
					hashFile(path.join(__dirname, "../mod", name)),
					"Installer must include the tested " + name,
				);
			}
			assert.equal(
				fs.existsSync(path.join(appyaDir, "mod", "equalizer.js")),
				true,
			);
			const state = JSON.parse(
				fs.readFileSync(path.join(appyaDir, "state.json"), "utf8"),
			);
			assert.equal(state.appVersion, expectedVersion);
			assert.equal(state.originalAsarSha256, sourceHash);
			assert.equal(state.patchedAsarSha256, patchedHash);
			run("/uninstall");
			assert.equal(hashFile(fixtureAsar), sourceHash);
		} finally {
			assert.equal(
				hashFile(sourceAsar),
				initialSourceHash,
				"Installed client must stay untouched",
			);
			if (initialClientExeHash) {
				assert.equal(
					hashFile(sourceExe),
					initialClientExeHash,
					"Installed client executable must stay untouched",
				);
			}
			assert.equal(
				hashFile(executable),
				initialExeHash,
				"Builder must stay untouched",
			);
			const resolved = path.resolve(tempDir);
			assert.ok(
				resolved.startsWith(path.resolve(os.tmpdir()) + path.sep),
			);
			fs.rmSync(resolved, { recursive: true, force: true });
		}
	},
);
