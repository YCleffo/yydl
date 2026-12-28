const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
const youtube = path.join(root, "js", "sites", "youtube");

esbuild.buildSync({
    entryPoints: [path.join(root, "js", "sites", "youtube", "progressive-source.js")],
    outfile: path.join(youtube, "progressive.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome110", "firefox115"],
    minify: true,
    legalComments: "inline",
});

fs.copyFileSync(
    path.join(root, "node_modules", "mediabunny", "LICENSE"),
    path.join(youtube, "mediabunny-LICENSE.txt"),
);

// Ship the encoder separately so it can be replaced independently (LGPL).
fs.copyFileSync(
    path.join(root, "node_modules", "@breezystack", "lamejs", "dist", "lamejs.iife.js"),
    path.join(root, "js", "vendor", "lamejs.1.2.7.js"),
);
fs.copyFileSync(
    path.join(root, "node_modules", "@breezystack", "lamejs", "LICENSE"),
    path.join(root, "js", "vendor", "lamejs-LICENSE.txt"),
);
