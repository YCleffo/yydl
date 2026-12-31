"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const { lite, flavor, out, filename } = require("./desktop-target");
const { version } = require("../../manifest.json");
if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version) || version.split(".").some(n => Number(n) > 65535))
    throw Error("Invalid AppYa version");
const template = fs.readFileSync(path.join(root, "installer/resources.rc"), "utf8")
    .replaceAll("../build/desktop/", "../build/" + flavor + "/")
    .replaceAll('"AppYa Desktop"', lite ? '"AppYa Desktop Lite"' : '"AppYa Desktop"')
    .replace('"AppYa.exe"', '"' + filename + '"');
const ids = fs.readFileSync(path.join(root, "installer/mod_extractor.h"), "utf8");
const resources = [];
const compiled = template.replace(/(IDR_\w+)\s+RCDATA\s+"([^"]+)"/g, (_, label, file) => {
    if (lite && /^IDR_(LYRICS_|TINYASR_)/.test(label)) return "";
    const id = Number(ids.match(new RegExp("#define " + label + "\\s+(\\d+)"))?.[1]);
    if (!id || resources.some(row => row.id === id)) throw Error("Unexpected resource " + label);
    const packed = "../build/" + flavor + "/" + label + ".lzms";
    if (!lite && /^IDR_(MAIN|PRELOAD|RENDERER)_JS$/.test(label)) file += ".pair";
    resources.push({ id, file: path.resolve(root, file), packed: path.resolve(root, packed) });
    return label + ' RCDATA "' + packed + '"';
});

// The release version is shared with the manifest. A content ID distinguishes
// local builds of the same release. Exclude compiler timestamps from the ID.
function buildId() {
    const digest = createHash("sha256").update(version).update(flavor);
    const sources = [
        ...resources.map(row => row.file).filter(file => !file.endsWith(".exe")),
        ...fs.readdirSync(path.join(root, "installer")).filter(name => /\.(c|h|rc|ico|manifest)$/.test(name))
            .sort().map(name => path.join(root, "installer", name)),
        ...["mod/lyrics-models.js", "native/lyrics-engine.rs", "tools/build-lyrics-engine.js", "tools/build-desktop.cmd", "tools/pack-resources.js", "tools/desktop-target.js"]
            .map(name => path.join(root, name)),
    ];
    for (const source of sources) {
        const bytes = fs.readFileSync(source);
        digest.update(path.basename(source) + "\0" + bytes.length + "\0").update(bytes);
    }
    return digest.digest("hex").slice(0, 8);
}

if (require.main === module) {
    const id = buildId();
    const numeric = version.split(".").concat("0").slice(0, 4).join(",");
    fs.writeFileSync(path.join(out, "appya-version.h"), [
        ...(lite ? ["#define APPYA_LITE 1"] : []),
        "#define APPYA_VERSION \"" + version + "\"",
        "#define APPYA_VERSION_NUM " + numeric,
        "#define APPYA_BUILD \"" + id + "\"",
        "#define APPYA_VERSION_W L\"" + version + "\"",
        "#define APPYA_BUILD_W L\"" + id + "\"", "",
    ].join("\n"));
    if (!lite) {
        const { assets, modelBase, models, languageDetector } = require("../mod/lyrics-models");
        const base = new URL(modelBase);
        if (base.protocol !== "https:") throw Error("Only HTTPS model files are supported");
        const starter = ["silero_vad.onnx.gz", languageDetector, models.ru];
        fs.writeFileSync(path.join(out, "starter-models.h"), [
            '#define MODEL_HOST L"' + base.hostname + '"',
            '#define MODEL_BASE L"' + base.pathname + '"',
            'static const ModelFile kModels[] = {',
            ...starter.map(name => '    {L"' + name + '", ' + assets[name][0] + ', "' + assets[name][1] + '"},'),
            '};', '',
        ].join("\n"));
    }
    execFileSync(path.join(out, "pack-resources.exe"), resources.flatMap(({ file, packed }) => [file, packed]),
        { cwd: root, windowsHide: true, stdio: "inherit" });
    fs.writeFileSync(path.join(out, "resources.rc"), compiled);
}

module.exports = { resources, version, buildId };
