"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "..", "dist", "desktop");
const exePath = path.join(distDir, "AppYa.exe");
const { resources, version, buildId } = require("./pack-resources");

if (!fs.existsSync(exePath)) {
	console.error("[ERROR] dist/desktop/AppYa.exe does not exist!");
	process.exit(1);
}

const exeBuf = fs.readFileSync(exePath);
const exeSize = exeBuf.length;
const exeSha256 = crypto.createHash("sha256").update(exeBuf).digest("hex");

// Calculate embedded mod payload size
let modPayloadBytes = 0;
for (const { packed } of resources) modPayloadBytes += fs.statSync(packed).size;

// Write dist/desktop/SHA256SUMS.txt
const sumsContent = `${exeSha256}  AppYa.exe\n`;
fs.writeFileSync(path.join(distDir, "SHA256SUMS.txt"), sumsContent, "utf8");

// Generate dist/desktop/BUILD_INFO.txt
const now = new Date();
const localTimeStr = now.toLocaleString("ru-RU", {
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	timeZoneName: "short",
});
const nowUtc = now.toISOString();
const buildInfo = [
	"============================================================",
	"            APPYA DESKTOP BUILD INFORMATION",
	"============================================================",
	`AppYa Desktop ${version} · ${buildId()}`,
	`Build Timestamp (Local): ${localTimeStr}`,
	`Build Timestamp (UTC):   ${nowUtc}`,
	`Executable: dist/desktop/AppYa.exe`,
	`AppYa.exe Size: ${exeSize.toLocaleString("en-US")} bytes (${(exeSize / 1024).toFixed(1)} KB)`,
	`Embedded Mod Payload Size: ${modPayloadBytes.toLocaleString("en-US")} bytes (${(modPayloadBytes / 1024).toFixed(1)} KB)`,
	`Total Dist Size: ${exeSize.toLocaleString("en-US")} bytes`,
	`SHA-256 (AppYa.exe): ${exeSha256}`,
	"",
	"------------------------------------------------------------",
	"Client version and ASAR hashes are derived at install time.",
	"============================================================",
].join("\n");

fs.writeFileSync(path.join(distDir, "BUILD_INFO.txt"), buildInfo, "utf8");

// Remove only the files embedded in the executable and the compiler intermediates.
const intermediateDir = path.resolve(rootDir, "../build/desktop");
for (const name of [
	"main.js", "preload.js", "renderer.js", "styles.css", "tinyasr.wasm", "TinyASR-LICENSES.txt", "resources.res", "AppYa.exe.manifest",
	"lyrics-engine.exe", "lyrics-engine.pdb", "lyrics-worker.js", "wallpaper-host.exe",
	"resources.rc", "pack-resources.exe", "pack-resources.obj", ...resources.map(r => path.basename(r.packed)),
	"main.obj", "window.obj", "mod_extractor.obj", "patcher.obj", "wallpaper.obj", "wallpaper-lyrics.obj",
]) {
	fs.rmSync(path.join(intermediateDir, name), { force: true });
}

console.log(
	"[BUILD_INFO] Generated dist/desktop/BUILD_INFO.txt and dist/desktop/SHA256SUMS.txt.",
);
console.log(
	`AppYa.exe size: ${exeSize} bytes | SHA256: ${exeSha256}`,
);
