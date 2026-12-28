"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

function findVcvars() {
    // 1. Check if cl is already in PATH
    try {
        execSync("where cl", { stdio: "ignore" });
        return "ALREADY_IN_PATH;";
    } catch (_) { }

    // 2. Query vswhere.exe
    const vswhereBases = [
        process.env["ProgramFiles(x86)"],
        process.env.ProgramFiles,
        "C:\\Program Files (x86)",
        "C:\\Program Files",
    ];

    for (const base of vswhereBases) {
        if (!base) continue;
        const vswhere = path.join(base, "Microsoft Visual Studio", "Installer", "vswhere.exe");
        if (fs.existsSync(vswhere)) {
            try {
                const vsDir = execSync(
                    `"${vswhere}" -latest -prerelease -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`,
                    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
                ).trim();
                if (vsDir) {
                    const vcvars64 = path.join(vsDir, "VC", "Auxiliary", "Build", "vcvars64.bat");
                    if (fs.existsSync(vcvars64)) return `${vcvars64};`;
                    const vcvarsall = path.join(vsDir, "VC", "Auxiliary", "Build", "vcvarsall.bat");
                    if (fs.existsSync(vcvarsall)) return `${vcvarsall};x64`;
                }
            } catch (_) { }
        }
    }

    // 3. Fallback filesystem search across standard drives
    const drives = new Set([
        process.env.SystemDrive || "C:",
        process.env.HOMEDRIVE || "C:",
        path.parse(process.cwd()).root.replace(/[\\\/]$/, ""),
    ]);

    const programDirNames = ["Program Files", "Program Files (x86)"];
    const years = ["2022", "2019", "2017"];
    const editions = ["Enterprise", "Professional", "Community", "BuildTools", "Preview"];

    for (const drv of drives) {
        for (const prog of programDirNames) {
            for (const yr of years) {
                for (const ed of editions) {
                    const candidate64 = path.join(drv, prog, "Microsoft Visual Studio", yr, ed, "VC", "Auxiliary", "Build", "vcvars64.bat");
                    if (fs.existsSync(candidate64)) return `${candidate64};`;
                    const candidateAll = path.join(drv, prog, "Microsoft Visual Studio", yr, ed, "VC", "Auxiliary", "Build", "vcvarsall.bat");
                    if (fs.existsSync(candidateAll)) return `${candidateAll};x64`;
                }
            }
        }
    }

    return null;
}

const result = findVcvars();
if (result) {
    console.log(result);
}
