"use strict";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { buildSyntheticAsar } = require("./helpers/synthetic_asar.js");
const { prepareCleanFixture } = require("./helpers/clean_client_fixture.js");
const { derive } = require("../tools/derive-asar-descriptor.js");

describe("Official client fixture backup selection", () => {
	let tempDir, source, clean, patched, backup, staleBackup;
	const target = (name) => path.join(tempDir, name, "app.asar");

	before(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-clean-fixture-"));
		const clientDir = path.join(tempDir, "client");
		const modDir = path.join(tempDir, "mod");
		source = path.join(clientDir, "resources", "app.asar");
		fs.mkdirSync(path.dirname(source), { recursive: true });
		clean = buildSyntheticAsar();
		fs.writeFileSync(source, clean);
		fs.writeFileSync(path.join(clientDir, "Яндекс Музыка.exe"), "");
		execFileSync(path.join(__dirname, "../../dist/desktop/AppYa.exe"), [
			"/install", "/quiet", "/fixture", clientDir, "/appya-dir", modDir,
		], { windowsHide: true, timeout: 15000 });
		patched = fs.readFileSync(source);
		const backupDir = path.join(modDir, "backup");
		backup = fs.readFileSync(path.join(backupDir, fs.readdirSync(backupDir)[0]));

		// Same archive layout, different client contents and checksums.
		const stale = buildSyntheticAsar({ indexCode: "console.log('old client');\n" });
		staleBackup = Buffer.from(backup);
		staleBackup.write(crypto.createHash("sha256").update(stale).digest("hex"), 12, "ascii");
		stale.copy(staleBackup, 231, 0, stale.readUInt32LE(4) + 8);
	});

	after(() => {
		try {
			assert.deepEqual(fs.readFileSync(source), patched, "Source client stays untouched");
		} finally {
			const resolved = path.resolve(tempDir);
			assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
			fs.rmSync(resolved, { recursive: true, force: true });
		}
	});

	function writeBackups(name, buffers) {
		const dir = path.join(tempDir, name);
		fs.mkdirSync(dir);
		buffers.forEach((buffer, i) => fs.writeFileSync(path.join(dir, `${i}.bak`), buffer));
		return dir;
	}

	test("clean updated client ignores stale backups from older clients", () => {
		const cleanSource = target("clean-source");
		fs.mkdirSync(path.dirname(cleanSource));
		fs.writeFileSync(cleanSource, clean);
		const dest = target("clean-output");
		prepareCleanFixture(cleanSource, dest, writeBackups("stale", [staleBackup]));
		assert.deepEqual(fs.readFileSync(dest), clean);
		assert.equal(derive(dest).version, "5.99.0");
	});

	test("patched client tries later backups until the full restored SHA-256 matches", () => {
		const dest = target("restored");
		const dir = writeBackups("multiple", [staleBackup, backup]);
		prepareCleanFixture(source, dest, dir);
		assert.deepEqual(fs.readFileSync(dest), clean);
		assert.deepEqual(fs.readFileSync(path.join(dir, "1.bak")), backup);
	});

	test("truncated, unsupported and invalid-sized backups are ignored", () => {
		const unsupported = Buffer.from(backup);
		unsupported.writeUInt32LE(1, 8);
		const oversized = Buffer.from(backup);
		oversized.writeBigUInt64LE(BigInt(patched.length + 1), 158);
		const badHeader = Buffer.from(backup);
		badHeader.writeUInt32LE(0xffffffff, 142);
		const dir = writeBackups("invalid", [
			Buffer.from("APPYABAK"), backup.subarray(0, -1), unsupported,
			oversized, badHeader, backup,
		]);
		const dest = target("valid-after-invalid");
		prepareCleanFixture(source, dest, dir);
		assert.deepEqual(fs.readFileSync(dest), clean);
	});

	test("patched client without a matching backup fails before changing the target", () => {
		const dest = target("no-match");
		fs.mkdirSync(path.dirname(dest));
		fs.writeFileSync(dest, "existing fixture");
		assert.throws(() => prepareCleanFixture(
			source, dest, writeBackups("unmatched", [staleBackup]),
		), /no SHA-256 verified v2 backup matches/);
		assert.equal(fs.readFileSync(dest, "utf8"), "existing fixture");
	});

	test("missing backup directory reports why a patched client cannot be restored", () => {
		const dest = target("missing-backup");
		assert.throws(() => prepareCleanFixture(
			source, dest, path.join(tempDir, "absent"),
		), /no SHA-256 verified v2 backup matches/);
		assert.equal(fs.existsSync(dest), false);
	});
});
