"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.resolve(__dirname, "../..");
const folder = path.join(root, "models/tinyasr");
const output = path.join(root, "build/desktop/tinyasr.asar");
const telegram = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/fd84d0d9d53869464859e521b7e783ddae89f056/models/";
const runtime = "https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/";
const files = [
    ["en-ru-uk.tzf.gz", telegram + "en-ru-uk.tzf.gz", "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53"],
    ["silero_vad.onnx.gz", telegram + "silero_vad.onnx.gz", "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13"],
    ["tinyasr.wasm", runtime + "web/tinyasr.wasm", "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7"],
    ["LICENSE.tinyasr", runtime + "LICENSE", "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"],
    ["LICENSE.silero", "https://raw.githubusercontent.com/snakers4/silero-vad/caddb3b7ce1dee88a14d5621a0e9a8fdeb2c2c48/LICENSE",
        "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b"],
];
const hash = data => crypto.createHash("sha256").update(data).digest("hex");

async function prepare() {
    fs.mkdirSync(folder, { recursive: true });
    const chunks = [];
    const tree = { files: {} };
    let offset = 0;
    function add(name, bytes) {
        const blockSize = 4 * 1024 * 1024, blocks = [];
        for (let i = 0; i < bytes.length; i += blockSize) blocks.push(hash(bytes.subarray(i, i + blockSize)));
        tree.files[name] = { size: bytes.length, offset: String(offset),
            integrity: { algorithm: "SHA256", hash: hash(bytes), blockSize, blocks } };
        offset += bytes.length;
        chunks.push(bytes);
    }
    for (const [name, url, expected] of files) {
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
    add("NOTICE.txt", Buffer.from([
        "TinyASR by Telegram Messenger, GNU GPL v3. See LICENSE.tinyasr.",
        "https://huggingface.co/TelegramMessenger/TinyASR/tree/fd84d0d9d53869464859e521b7e783ddae89f056",
        "https://github.com/dkaraush/tinyasr/tree/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0",
        "Silero VAD (MIT, see LICENSE.silero) https://github.com/snakers4/silero-vad",
    ].join("\n")));
    const json = Buffer.from(JSON.stringify(tree));
    const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
    [4, header.length - 8, header.length - 12, json.length].forEach((value, i) => header.writeUInt32LE(value, i * 4));
    json.copy(header, 16);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, Buffer.concat([header, ...chunks]));
    console.log("TinyASR package verified and built", header.length + offset);
}
if (require.main === module) prepare().catch(e => { console.error(e); process.exitCode = 1; });

module.exports = { files, output };
