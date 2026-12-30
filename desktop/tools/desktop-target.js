"use strict";

const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const lite = process.env.APPYA_LITE === "1";
const flavor = lite ? "desktop-lite" : "desktop";
const out = path.join(root, "build", flavor);
const distDir = path.join(root, "dist", flavor);
const filename = lite ? "AppYa-Lite.exe" : "AppYa.exe";
module.exports = { lite, flavor, out, distDir, filename, exePath: path.join(distDir, filename) };
