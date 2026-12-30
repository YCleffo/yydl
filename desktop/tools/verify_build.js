"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function verifyBuild(distExePath) {
    const exePath =
        distExePath || path.resolve(__dirname, "../../dist/desktop/AppYa.exe");

    console.log("============================================================");
    console.log("             APPYA BUILD-TIME VERIFICATION");
    console.log("============================================================");
    console.log(`Checking binary: ${exePath}`);

    if (!fs.existsSync(exePath)) {
        console.error(`[ERROR] Build artifact not found at: ${exePath}`);
        return false;
    }

    const buf = fs.readFileSync(exePath);
    if (buf.length < 4096) {
        console.error(`[ERROR] Binary is suspiciously small: ${buf.length} bytes`);
        return false;
    }

    // 1. Check DOS Header (MZ)
    if (buf[0] !== 0x4d || buf[1] !== 0x5a) {
        console.error("[ERROR] Invalid DOS header: missing 'MZ' signature (0x4D, 0x5A)");
        return false;
    }

    // 2. Read e_lfanew (PE Header Offset)
    const peOffset = buf.readUInt32LE(0x3c);
    if (peOffset + 24 > buf.length) {
        console.error(`[ERROR] Invalid PE offset in DOS header: ${peOffset}`);
        return false;
    }

    // 3. Check PE Signature
    if (
        buf[peOffset] !== 0x50 ||
        buf[peOffset + 1] !== 0x45 ||
        buf[peOffset + 2] !== 0x00 ||
        buf[peOffset + 3] !== 0x00
    ) {
        console.error("[ERROR] Invalid PE signature at offset " + peOffset);
        return false;
    }

    // 4. Check Machine Architecture (COFF Header)
    const machine = buf.readUInt16LE(peOffset + 4);
    if (machine !== 0x8664) {
        console.error(
            `[ERROR] Unexpected Machine architecture: 0x${machine.toString(16)}. Expected 0x8664 (x64/AMD64)`,
        );
        return false;
    }

    // 5. Check Optional Header Magic and Subsystem
    const optMagic = buf.readUInt16LE(peOffset + 24);
    if (optMagic !== 0x020b) {
        console.error(
            `[ERROR] Invalid Optional Header Magic: 0x${optMagic.toString(16)}. Expected 0x20B (PE32+)`,
        );
        return false;
    }

    // In PE32+, Subsystem is at offset 68 from start of Optional Header (peOffset + 24 + 68)
    const subsystem = buf.readUInt16LE(peOffset + 24 + 68);
    if (subsystem !== 2) {
        console.error(
            `[ERROR] Unexpected Subsystem: ${subsystem}. Expected 2 (IMAGE_SUBSYSTEM_WINDOWS_GUI)`,
        );
        return false;
    }

    // 6. Validate the actual RCDATA entries. A source string inside the
    // installer is no longer evidence that the compressed file is present.
    try {
        const { resources } = require("./pack-resources");
        const directory = buf.readUInt32LE(peOffset + 24 + 112 + 2 * 8);
        const sections = peOffset + 24 + buf.readUInt16LE(peOffset + 20);
        const count = buf.readUInt16LE(peOffset + 6);
        let offset;
        for (let i = 0; i < count; i++) {
            const section = sections + i * 40;
            const address = buf.readUInt32LE(section + 12);
            if (directory >= address && directory < address + buf.readUInt32LE(section + 16)) {
                offset = buf.readUInt32LE(section + 20) + directory - address;
                break;
            }
        }
        if (!offset) throw Error("Missing resources");
        function entry(dir, id) {
            const total = buf.readUInt16LE(dir + 12) + buf.readUInt16LE(dir + 14);
            for (let i = 0; i < total; i++) {
                const pos = dir + 16 + i * 8;
                if (id == null || buf.readUInt32LE(pos) === id)
                    return offset + (buf.readUInt32LE(pos + 4) & 0x7fffffff);
            }
            throw Error("Missing resource " + id);
        }
        const data = entry(offset, 10); // RT_RCDATA
        entry(offset, 16); // RT_VERSION
        if (!buf.includes(Buffer.from(require("../../manifest.json").version + "\0", "utf16le")))
            throw Error("Missing AppYa version");
        for (const { id, packed, file } of resources) {
            const record = entry(entry(data, id));
            const start = offset + buf.readUInt32LE(record) - directory;
            const length = buf.readUInt32LE(record + 4);
            if (length < 16 || start < offset || start + length > buf.length ||
                (fs.existsSync(packed) && !buf.subarray(start, start + length).equals(fs.readFileSync(packed))))
                throw Error("Invalid compressed resource " + path.basename(file));
        }
        if (!buf.includes(Buffer.from("8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a"))) throw Error("Missing manifest");
    } catch (error) {
        console.error("[ERROR] " + error.message);
        return false;
    }

    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    console.log(`[PASS] PE Format: Valid PE32+ (x64) Windows GUI Executable`);
    console.log(`[PASS] Target Architecture: x64 (IMAGE_FILE_MACHINE_AMD64)`);
    console.log(`[PASS] Subsystem: Windows GUI (subsystem 2)`);
    console.log(`[PASS] Embedded Payload: All required mod resources embedded`);
    console.log(`[PASS] Binary Size: ${buf.length.toLocaleString()} bytes (${(buf.length / 1024).toFixed(1)} KB)`);
    console.log(`[PASS] SHA-256: ${sha256}`);
    console.log("============================================================");
    return true;
}

if (require.main === module) {
    const ok = verifyBuild(process.argv[2]);
    process.exit(ok ? 0 : 1);
}

module.exports = {
    verifyBuild,
};
