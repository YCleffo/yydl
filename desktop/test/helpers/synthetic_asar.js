"use strict";

const crypto = require("node:crypto");

/**
 * Builds a synthetically valid, standalone Electron ASAR archive for testing.
 * Compatible with AppYa's in-place header patching and dynamic descriptor derivation.
 *
 * @param {Object} options
 * @param {string} [options.version="5.99.0"] - Package version
 * @param {string} [options.indexCode="console.log('AppYa synthetic fixture');\n"] - Root index.js content
 * @returns {Buffer} Valid ASAR binary buffer
 */
function buildSyntheticAsar({
	version = "5.99.0",
	indexCode = "console.log('original clean fixture index.js');\n",
} = {}) {
	const pkgContent = JSON.stringify({ name: "yandex-music-desktop", version });
	const pkgBuf = Buffer.from(pkgContent, "utf8");

	// Size with 5 digits (10000 + 453 = 10453, both exactly 5 digits)
	const origIndexSize = 10000;
	const indexBuf = Buffer.alloc(origIndexSize, 0x20); // fill with spaces
	indexBuf.write(indexCode, 0, "utf8");

	// Pad dummy file so that origIndexOffset has 6 digits (100000)
	// and appendDataOffset also has 6 digits (110000)
	const dummySize = 100000 - pkgBuf.length;
	const dummyBuf = Buffer.alloc(dummySize, 0x00);

	let currentOffset = 0;
	const files = {};

	// 1. package.json at offset 0
	files["package.json"] = {
		size: pkgBuf.length,
		offset: currentOffset.toString(),
	};
	currentOffset += pkgBuf.length;

	// 2. dummy.dat (spacing buffer)
	files["dummy.dat"] = {
		size: dummyBuf.length,
		offset: currentOffset.toString(),
	};
	currentOffset += dummyBuf.length;

	// 3. index.js at offset 100000 (6 digits)
	const indexHash = crypto.createHash("sha256").update(indexBuf).digest("hex");
	files["index.js"] = {
		size: origIndexSize,
		offset: currentOffset.toString(),
		integrity: {
			algorithm: "SHA256",
			hash: indexHash,
		},
	};
	currentOffset += indexBuf.length;

	const headerObj = { files };
	const jsonBuf = Buffer.from(JSON.stringify(headerObj), "utf8");
	const jsonLen = jsonBuf.length;
	const pad = (4 - (jsonLen % 4)) % 4;
	const paddedJsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(pad, 0x00)]);
	const paddedJsonLen = paddedJsonBuf.length;
	const headerPayloadSize = paddedJsonLen + 8;

	const prefix = Buffer.alloc(16);
	prefix.writeUInt32LE(4, 0);
	prefix.writeUInt32LE(headerPayloadSize, 4);
	prefix.writeUInt32LE(4, 8);
	prefix.writeUInt32LE(jsonLen, 12); // unpadded JSON length!

	return Buffer.concat([prefix, paddedJsonBuf, pkgBuf, dummyBuf, indexBuf]);
}

module.exports = {
	buildSyntheticAsar,
};
