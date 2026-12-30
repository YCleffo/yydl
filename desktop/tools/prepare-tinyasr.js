"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { assets, modelBase } = require("../mod/lyrics-models");

const root = path.resolve(__dirname, "../..");
const folder = path.join(root, "models/tinyasr");
const output = path.join(root, "build/desktop/tinyasr.asar");
const runtime = "https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/";
const files = [
    ...Object.entries(assets).map(([name, [, digest]]) => [name,
        name.endsWith(".wasm") ? runtime + "web/" + name : modelBase + name, digest]),
    ["LICENSE.tinyasr", runtime + "LICENSE", "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"],
    ["LICENSE.silero", "https://raw.githubusercontent.com/snakers4/silero-vad/caddb3b7ce1dee88a14d5621a0e9a8fdeb2c2c48/LICENSE",
        "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b"],
];
const hash = data => crypto.createHash("sha256").update(data).digest("hex");

async function prepare(runtimeOnly) {
    fs.mkdirSync(folder, { recursive: true });
    const tree = { files: {} };
    let offset = 0;
    function add(name, bytes) {
        const blockSize = 4 * 1024 * 1024, blocks = [];
        for (let i = 0; i < bytes.length; i += blockSize) blocks.push(hash(bytes.subarray(i, i + blockSize)));
        tree.files[name] = { size: bytes.length, offset: String(offset),
            integrity: { algorithm: "SHA256", hash: hash(bytes), blockSize, blocks } };
        offset += bytes.length;
    }
    for (const [name, url, expected] of files) {
        if (runtimeOnly && name.endsWith(".gz")) continue;
        const local = path.join(folder, name);
        let bytes;
        if (fs.existsSync(local)) bytes = fs.readFileSync(local);
        else {
            const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
            if (!response.ok) throw Error(name + " HTTP " + response.status);
            bytes = Buffer.from(await response.arrayBuffer());
        }
        if (hash(bytes) !== expected) throw Error("Unexpected SHA-256 for " + name);
        if (!fs.existsSync(local)) fs.writeFileSync(local, bytes, { flag: "wx" });
        add(name, bytes);
    }
    const notice = Buffer.from([
        "TinyASR multilingual models by Telegram Messenger, GNU GPL v3. See LICENSE.tinyasr.",
        "https://huggingface.co/TelegramMessenger/TinyASR/tree/fd84d0d9d53869464859e521b7e783ddae89f056",
        "https://github.com/dkaraush/tinyasr/tree/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0",
        "Silero VAD (MIT, see LICENSE.silero) https://github.com/snakers4/silero-vad",
    ].join("\n"));
    if (runtimeOnly) {
        const build = path.dirname(output);
        fs.mkdirSync(build, { recursive: true });
        fs.copyFileSync(path.join(folder, "tinyasr.wasm"), path.join(build, "tinyasr.wasm"));
        const licenses = ["LICENSE.tinyasr", "LICENSE.silero"].map(file =>
            "\n\n" + file + "\n\n" + fs.readFileSync(path.join(folder, file), "utf8"));
        fs.writeFileSync(path.join(build, "TinyASR-LICENSES.txt"), notice.toString() + licenses.join(""));
        console.log("TinyASR runtime verified. Language data is optional.");
        return;
    }
    add("NOTICE.txt", notice);
    const json = Buffer.from(JSON.stringify(tree));
    const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
    [4, header.length - 8, header.length - 12, json.length].forEach((value, i) => header.writeUInt32LE(value, i * 4));
    json.copy(header, 16);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    // The complete set is over a gigabyte. Keep only one model in memory
    // at a time, and verify the bytes actually written to the archive.
    fs.writeFileSync(output, header);
    for (const [name, , expected] of files) {
        const data = fs.readFileSync(path.join(folder, name));
        if (hash(data) !== expected) throw Error("TinyASR file changed: " + name);
        fs.appendFileSync(output, data);
    }
    fs.appendFileSync(output, notice);
    console.log("TinyASR package verified and built", header.length + offset);
}
if (require.main === module) prepare(process.argv.includes("--runtime")).catch(e => { console.error(e); process.exitCode = 1; });

module.exports = { files, output, runtime };
