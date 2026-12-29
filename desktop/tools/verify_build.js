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

    // 6. Check Embedded Mod Payload (RT_RCDATA verification)
    const requiredModMarkers = [
        "AppYa",
        "electron",
        "styles.css",
        "renderer.js",
        "createYandexPlayerUI",
        "appya:wallpaper:state",
        "appya:wallpaper:ready",
        "appya:lyrics:recognize",
        "lyrics-engine.exe",
        "appYa-lyrics-dialog",
        "appya-vibe-cover-lyrics",
        "8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a", // supportedOS in installer/compatibility.manifest
        "appya-peak-limiter",
    ];
    for (const marker of requiredModMarkers) {
        if (!buf.includes(Buffer.from(marker, "utf8"))) {
            console.error(`[ERROR] Missing required embedded component marker: '${marker}'`);
            return false;
        }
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
