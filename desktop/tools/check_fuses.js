"use strict";

const fs = require("node:fs");
const path = require("node:path");

function checkElectronFuses(targetExe) {
    let exePath = targetExe || process.argv[2];
    if (!exePath) {
        const programDirs = [
            process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
            process.env.LOCALAPPDATA,
            process.env.PROGRAMFILES,
            process.env["PROGRAMFILES(X86)"],
            process.env.ProgramW6432,
        ].filter(Boolean);

        const candidates = programDirs.flatMap((dir) => [
            path.join(dir, "YandexMusic", "Яндекс Музыка.exe"),
            path.join(dir, "YandexMusic", "YandexMusic.exe"),
            path.join(dir, "Programs", "YandexMusic", "Яндекс Музыка.exe"),
            path.join(dir, "Programs", "YandexMusic", "YandexMusic.exe"),
        ]);
        exePath = candidates.find((c) => fs.existsSync(c)) || candidates[0];
    }

    if (!fs.existsSync(exePath)) {
        return {
            found: false,
            error: `Executable not found: ${exePath}`,
            exePath,
        };
    }

    const fd = fs.openSync(exePath, "r");
    const stat = fs.fstatSync(fd);

    const sentinel = Buffer.from("dL7pKGdnNz796PbbjQW5bGaO");
    let found = -1;
    const chunkSize = 2 * 1024 * 1024;
    const buf = Buffer.alloc(chunkSize + sentinel.length);

    for (let offset = 0; offset < stat.size; offset += chunkSize) {
        const bytesRead = fs.readSync(
            fd,
            buf,
            0,
            chunkSize + sentinel.length,
            offset,
        );
        const idx = buf.indexOf(sentinel);
        if (idx !== -1 && idx < bytesRead) {
            found = offset + idx;
            break;
        }
    }

    const result = {
        found: found !== -1,
        exePath,
        size: stat.size,
        sentinelOffset: found,
        fuses: {},
        isCompatible: true,
    };

    if (found !== -1) {
        const fuseWire = Buffer.alloc(64);
        fs.readSync(fd, fuseWire, 0, 64, found);
        result.fuseVersion = fuseWire[24];

        const fuseNames = [
            "runAsNode",
            "enableCookieEncryption",
            "enableNodeOptionsEnvironmentVariable",
            "enableNodeCliInspectArguments",
            "enableEmbeddedAsarIntegrityValidation",
            "onlyLoadAppFromAsar",
            "loadBrowserProcessSpecificV8Snapshot",
            "grantFileProtocolExtraPrivileges",
        ];

        for (let i = 0; i < fuseNames.length; i++) {
            const val = fuseWire[25 + i];
            const status = val === 0x90 ? "disabled" : val === 0x91 ? "enabled" : "0x" + val.toString(16);

            result.fuses[fuseNames[i]] = status;

            // If embedded asar integrity validation is strictly enabled, check PE manifest compatibility
            if (
                fuseNames[i] === "enableEmbeddedAsarIntegrityValidation" &&
                status === "enabled"
            ) {
                const fsBuf = fs.readFileSync(exePath);
                const pattern =
                    '"resources\\\\app.asar","alg":"SHA256","value":"';
                if (!fsBuf.includes(pattern)) {
                    result.isCompatible = false;
                }
            }
        }
    } else {
        // Sentinel not configured in official client: Electron fuses are not locking ASAR
        result.isCompatible = true;
    }

    fs.closeSync(fd);
    return result;
}

if (require.main === module) {
    const res = checkElectronFuses();
    console.log("Electron Fuses Audit Report:");
    if (!res.exePath || !fs.existsSync(res.exePath)) {
        console.log("Executable: (not installed on this system)");
        console.log("Status: [SKIP] Live Electron fuses check skipped (Yandex Music client not present).");
        console.log("Compatible with AppYa bootstrap mod: true (Unconstrained)");
        process.exit(0);
    }

    console.log("Executable:", res.exePath);
    console.log("Sentinel Found:", res.found);
    if (res.found) {
        console.log("Offset:", res.sentinelOffset);
        console.log("Fuses:", JSON.stringify(res.fuses, null, 2));
    } else {
        console.log("No fuse sentinel found (Default Electron configuration)");
    }
    console.log("Compatible with AppYa bootstrap mod:", res.isCompatible);
    if (!res.isCompatible) {
        console.error(
            "[ERROR] Incompatible Electron fuses detected in installed client! Refusing build.",
        );
        process.exit(1);
    }
}

module.exports = {
    checkElectronFuses,
};
