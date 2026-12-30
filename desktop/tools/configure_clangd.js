"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

function queryRegistry(key, valName) {
    try {
        const out = execSync(`reg query "${key}" /v ${valName}`, {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        });
        const match = out.match(new RegExp(`${valName}\\s+REG_SZ\\s+(.+)`, "i"));
        if (match && match[1]) {
            return match[1].trim();
        }
    } catch (_) { }
    return null;
}

function getLatestVersionDir(baseDir) {
    try {
        const versions = fs
            .readdirSync(baseDir)
            .filter((v) => v.startsWith("10.") && fs.statSync(path.join(baseDir, v)).isDirectory())
            .sort()
            .reverse();
        return versions.length > 0 ? versions[0] : null;
    } catch (_) {
        return null;
    }
}

function getStandardProgramDirectories() {
    const dirs = new Set();
    for (const envVar of ["ProgramFiles(x86)", "ProgramFiles", "ProgramW6432"]) {
        if (process.env[envVar]) dirs.add(process.env[envVar]);
    }

    const sysDrive =
        process.env.SystemDrive ||
        process.env.HOMEDRIVE ||
        process.cwd().match(/^[a-zA-Z]:/)?.[0];
    if (sysDrive) {
        dirs.add(path.join(sysDrive, "Program Files (x86)"));
        dirs.add(path.join(sysDrive, "Program Files"));
    }

    return Array.from(dirs).filter((d) => d && fs.existsSync(d));
}

function findWinKits() {
    // 1. Direct environment variable (set by vcvarsall.bat / Visual Studio developer prompt)
    if (
        process.env.WindowsSdkDir &&
        fs.existsSync(path.join(process.env.WindowsSdkDir, "include"))
    ) {
        const incBase = path.join(process.env.WindowsSdkDir, "include");
        const version =
            process.env.WindowsSDKVersion?.replace(/[\\\/]/g, "") ||
            getLatestVersionDir(incBase);
        if (version && fs.existsSync(path.join(incBase, version, "um"))) {
            return [
                path.join(incBase, version, "ucrt").replace(/\\/g, "/"),
                path.join(incBase, version, "shared").replace(/\\/g, "/"),
                path.join(incBase, version, "um").replace(/\\/g, "/"),
            ];
        }
    }

    // 2. Windows Registry query (standard for Windows Kits 10 / 11)
    const regRoots = [
        queryRegistry(
            "HKLM\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots",
            "KitsRoot10",
        ),
        queryRegistry(
            "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows Kits\\Installed Roots",
            "KitsRoot10",
        ),
    ].filter(Boolean);

    for (const root of regRoots) {
        const incBase = path.join(root, "include");
        if (fs.existsSync(incBase)) {
            const version = getLatestVersionDir(incBase);
            if (version) {
                return [
                    path.join(incBase, version, "ucrt").replace(/\\/g, "/"),
                    path.join(incBase, version, "shared").replace(/\\/g, "/"),
                    path.join(incBase, version, "um").replace(/\\/g, "/"),
                ];
            }
        }
    }

    // 3. Fallback across all standard program directories derived from OS environment
    const programDirs = getStandardProgramDirectories();
    for (const pDir of programDirs) {
        const incBase = path.join(pDir, "Windows Kits", "10", "include");
        if (fs.existsSync(incBase)) {
            const version = getLatestVersionDir(incBase);
            if (version) {
                return [
                    path.join(incBase, version, "ucrt").replace(/\\/g, "/"),
                    path.join(incBase, version, "shared").replace(/\\/g, "/"),
                    path.join(incBase, version, "um").replace(/\\/g, "/"),
                ];
            }
        }
    }

    return [];
}

function findMsvc() {
    // 1. Direct environment variable (if vcvarsall.bat / developer shell was executed)
    if (
        process.env.VCToolsInstallDir &&
        fs.existsSync(path.join(process.env.VCToolsInstallDir, "include"))
    ) {
        return path.join(process.env.VCToolsInstallDir, "include").replace(/\\/g, "/");
    }

    // 2. Microsoft vswhere.exe locator (official MS tool for locating VS 2017 / 2019 / 2022 / BuildTools)
    const programDirs = getStandardProgramDirectories();
    for (const pDir of programDirs) {
        const vswhere = path.join(pDir, "Microsoft Visual Studio", "Installer", "vswhere.exe");
        if (fs.existsSync(vswhere)) {
            try {
                const vsPath = execSync(
                    `"${vswhere}" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`,
                    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
                ).trim();
                if (vsPath && fs.existsSync(vsPath)) {
                    const msvcRoot = path.join(vsPath, "VC", "Tools", "MSVC");
                    if (fs.existsSync(msvcRoot)) {
                        const versions = fs.readdirSync(msvcRoot).sort().reverse();
                        for (const v of versions) {
                            const inc = path.join(msvcRoot, v, "include");
                            if (fs.existsSync(inc)) return inc.replace(/\\/g, "/");
                        }
                    }
                }
            } catch (_) { }
        }
    }

    // 3. Fallback scan across all Microsoft Visual Studio installations in standard directories
    for (const pDir of programDirs) {
        const vsRoot = path.join(pDir, "Microsoft Visual Studio");
        if (!fs.existsSync(vsRoot)) continue;
        try {
            for (const year of fs.readdirSync(vsRoot)) {
                const yearPath = path.join(vsRoot, year);
                if (!fs.statSync(yearPath).isDirectory()) continue;
                for (const edition of fs.readdirSync(yearPath)) {
                    const msvcRoot = path.join(yearPath, edition, "VC", "Tools", "MSVC");
                    if (fs.existsSync(msvcRoot)) {
                        const versions = fs.readdirSync(msvcRoot).sort().reverse();
                        for (const v of versions) {
                            const inc = path.join(msvcRoot, v, "include");
                            if (fs.existsSync(inc)) return inc.replace(/\\/g, "/");
                        }
                    }
                }
            }
        } catch (_) { }
    }

    return null;
}

function configure() {
    const rootDir = path.resolve(__dirname, "..");
    const absDir = rootDir.replace(/\\/g, "/");
    const winKits = findWinKits();
    const msvc = findMsvc();

    const systemIncludes = [];
    for (const k of winKits) {
        systemIncludes.push("-isystem", k);
    }
    if (msvc) {
        systemIncludes.push("-isystem", msvc);
    }

    const extraIncludeFlags = systemIncludes
        .map((arg, idx) => (idx % 2 === 0 ? arg : `"${arg}"`))
        .join(" ");

    const { out: outputDir } = require("./desktop-target");
    const baseCommand = `clang -target x86_64-pc-windows-msvc -fms-extensions -fms-compatibility -fms-compatibility-version=19.29 -DUNICODE -D_UNICODE -D_CRT_SECURE_NO_WARNINGS -Iinstaller -I"${outputDir}" ${extraIncludeFlags}`.trim();

    const sourceFiles = [
        "installer/main.c",
        "installer/window.c",
        "installer/patcher.c",
        "installer/mod_extractor.c",
        "installer/wallpaper.c",
        "installer/wallpaper-lyrics.c",
    ];

    const compileCommands = sourceFiles.map((rel) => ({
        directory: absDir,
        command: `${baseCommand} -c ${rel}`,
        file: rel,
    }));

    fs.mkdirSync(outputDir, { recursive: true });
    const compileCommandsPath = path.join(outputDir, "compile_commands.json");
    fs.writeFileSync(
        compileCommandsPath,
        JSON.stringify(compileCommands, null, "\t") + "\n",
        "utf8",
    );

    console.log("[configure_clangd] Successfully generated clean compiler configuration:");
    console.log("  WinKits:", winKits);
    console.log("  MSVC:", msvc);
}

configure();
