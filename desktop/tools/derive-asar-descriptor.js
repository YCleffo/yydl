"use strict";

// Read-only compatibility derivation. Never patches the source archive.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function sha256(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

function derive(asarPath) {
    const source = fs
        .readFileSync(path.join(__dirname, "../installer/patcher.c"), "utf8")
        .replace(/\r\n/g, "\n");
    const start = source.indexOf("static const char BOOTSTRAP_CODE[] =");
    const end = source.indexOf(";\n", start);
    if (start < 0 || end < 0)
        throw new Error("Bootstrap declaration not found");
    const literals = [
        ...source.slice(start, end + 1).matchAll(/"(?:\\.|[^"\\])*"/g),
    ];
    const bootstrap = Buffer.from(
        literals.map((item) => JSON.parse(item[0])).join(""),
    );
    if (!bootstrap.length) throw new Error("Bootstrap is empty");

    const asar = fs.readFileSync(asarPath);
    if (asar.readUInt32LE(0) !== 4) throw new Error("Unsupported ASAR header");
    const jsonLength = asar.readUInt32LE(12);
    const base = 8 + asar.readUInt32LE(4);
    const header = asar.subarray(16, 16 + jsonLength).toString("utf8");
    const tree = JSON.parse(header);
    const indexEntry = tree.files["index.js"];
    const packageEntry = tree.files["package.json"];
    if (!indexEntry || !packageEntry)
        throw new Error("Root index.js or package.json missing");
    const readEntry = (entry) =>
        asar.subarray(
            base + Number(entry.offset),
            base + Number(entry.offset) + entry.size,
        );
    const version = JSON.parse(
        readEntry(packageEntry).toString("utf8"),
    ).version;
    const originalIndex = readEntry(indexEntry);
    const originalIndexHash = sha256(originalIndex);
    if (originalIndexHash !== indexEntry.integrity?.hash) {
        throw new Error("Root index.js integrity mismatch");
    }
    const patchedIndex = Buffer.concat([bootstrap, originalIndex]);
    const patchedIndexHash = sha256(patchedIndex);
    const indexStart = header.lastIndexOf('"index.js":{');
    if (indexStart < 0) throw new Error("Root index.js metadata missing");
    let indexHeader = header.slice(indexStart);
    const replaceSameWidth = (before, after) => {
        if (!indexHeader.includes(before) || before.length !== after.length) {
            throw new Error(
                `ASAR header field cannot be updated in place: ${before}`,
            );
        }
        indexHeader = indexHeader.replace(before, after);
    };
    replaceSameWidth(
        `"size":${indexEntry.size}`,
        `"size":${patchedIndex.length}`,
    );
    replaceSameWidth(
        `"offset":"${indexEntry.offset}"`,
        `"offset":"${asar.length - base}"`,
    );
    indexHeader = indexHeader.replaceAll(originalIndexHash, patchedIndexHash);
    const patchedHeader = Buffer.from(
        header.slice(0, indexStart) + indexHeader,
    );
    if (patchedHeader.length !== jsonLength)
        throw new Error("ASAR header size changed");
    const padding = Buffer.alloc(base - 16 - jsonLength);
    const patchedAsarHash = crypto
        .createHash("sha256")
        .update(asar.subarray(0, 16))
        .update(patchedHeader)
        .update(padding)
        .update(asar.subarray(base))
        .update(patchedIndex)
        .digest("hex");
    return {
        version,
        originalAsarSha256: sha256(asar),
        patchedAsarSha256: patchedAsarHash,
        originalIndexSha256: originalIndexHash,
        patchedIndexSha256: patchedIndexHash,
        patchedHeaderSha256: sha256(patchedHeader),
        bootstrapBytes: bootstrap.length,
    };
}

if (require.main === module) {
    const asarPath = process.argv[2];
    if (!asarPath)
        throw new Error(
            "Usage: node desktop/tools/derive-asar-descriptor.js <app.asar>",
        );
    console.log(JSON.stringify(derive(asarPath), null, 2));
}

module.exports = { derive };
