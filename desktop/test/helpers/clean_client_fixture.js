"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const hash = (buffer) =>
	crypto.createHash("sha256").update(buffer).digest("hex");

// CompactBackupHeader v2 is packed to 231 bytes in patcher.h.
const BACKUP_HEADER_SIZE = 231;
const BOOTSTRAP_PREFIX = 'try{const _fs=require("fs")';

function prepareCleanFixture(sourcePath, targetPath, backupDir) {
	const source = fs.readFileSync(sourcePath);
	const base = 8 + source.readUInt32LE(4);
	const tree = JSON.parse(
		source.subarray(16, 16 + source.readUInt32LE(12)).toString("utf8"),
	);
	const indexStart = base + Number(tree.files["index.js"].offset);
	const isPatched = source
		.subarray(indexStart, indexStart + BOOTSTRAP_PREFIX.length)
		.equals(Buffer.from(BOOTSTRAP_PREFIX));

	let clean = source;
	if (isPatched) {
		clean = null;
		const names = fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : [];
		for (const name of names.filter((name) => name.endsWith(".bak"))) {
			const backup = fs.readFileSync(path.join(backupDir, name));
			if (
				backup.length < BACKUP_HEADER_SIZE ||
				backup.subarray(0, 8).toString("ascii") !== "APPYABAK" ||
				backup.readUInt32LE(8) !== 2
			) continue;

			const headerSize = backup.readUInt32LE(142);
			const fileSize = backup.readBigUInt64LE(158);
			const originalHash = backup.subarray(12, 76).toString("ascii");
			if (
				headerSize !== base ||
				backup.length !== BACKUP_HEADER_SIZE + headerSize ||
				fileSize < BigInt(headerSize) ||
				fileSize > BigInt(source.length) ||
				!/^[0-9a-f]{64}$/i.test(originalHash)
			) continue;

			const candidate = Buffer.concat([
				backup.subarray(BACKUP_HEADER_SIZE),
				source.subarray(headerSize, Number(fileSize)),
			]);
			if (hash(candidate) === originalHash.toLowerCase()) {
				clean = candidate;
				break;
			}
		}
		if (!clean) {
			throw new Error(
				"Installed app.asar is patched, but no SHA-256 verified v2 backup matches it",
			);
		}
	}

	fs.mkdirSync(path.dirname(targetPath), { recursive: true });
	fs.writeFileSync(targetPath, clean);
}

module.exports = { prepareCleanFixture };
