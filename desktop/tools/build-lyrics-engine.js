"use strict";

// Windows x64, run from the same MSVC environment as the installer. No Cargo,
// global installation, PATH or user profile changes are required.
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { runtime } = require("./prepare-tinyasr");

const root = path.resolve(__dirname, "../..");
const cache = path.join(root, ".cache/lyrics-engine");
const out = path.join(root, "build/desktop");
const version = "1.96.0";
const target = "x86_64-pc-windows-msvc";
const archiveHashes = {
    rustc: "cfba935dbd6d0deaf0a02339f9b6c0573b30f41697919ba7532b60ef2e6306b4",
    "rust-std": "48b22b9237d5d43cbec4f7076e816a4d0b1b682932dfa82afd2573434d43fc53",
};
const sourceHash = "c6a24d7e3079b3786a3b4f66403f91cd2dc134641fc58e64910c6ae84fb07e77";
const sources = [
    "compat", "context", "fbank", "ffi", "file", "kernels", "lib", "lid/ffi", "lid/gemm", "lid/mod",
    "model", "no_std_runtime", "onnx", "par", "pool", "session", "text", "tinypar", "vad", "zapformer",
].map(name => "src/" + name + ".rs");
const exec = (command, args) => execFileSync(command, args, { cwd: cache, windowsHide: true, stdio: "inherit" });

async function download(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw Error(url + " HTTP " + response.status);
    return Buffer.from(await response.arrayBuffer());
}

async function compiler() {
    const tools = path.join(cache, "rust-" + version);
    const rustc = path.join(tools, "bin/rustc.exe");
    if (fs.existsSync(path.join(tools, "installed")) && fs.existsSync(rustc)) return rustc;
    fs.mkdirSync(tools, { recursive: true });
    for (const [name, hash] of Object.entries(archiveHashes)) {
        const base = name + "-" + version + "-" + target;
        const archive = base + ".tar.xz";
        const file = path.join(cache, archive);
        const cached = fs.existsSync(file);
        const bytes = cached ? fs.readFileSync(file) : await download("https://static.rust-lang.org/dist/2026-05-28/" + archive);
        if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Unexpected Rust component " + name);
        if (!cached) fs.writeFileSync(file, bytes, { flag: "wx" });
        const part = name === "rustc" ? name : name + "-" + target;
        exec("tar.exe", ["-xf", file, "-C", tools, "--strip-components", "2", base + "/" + part]);
    }
    exec(rustc, ["--version"]);
    fs.writeFileSync(path.join(tools, "installed"), target);
    return rustc;
}

async function library(rustc, flags) {
    // Fetch just the pinned sources. The upstream model collection is over a gigabyte.
    const dir = path.join(cache, "tinyasr-" + sourceHash);
    fs.mkdirSync(path.join(dir, "src/lid"), { recursive: true });
    const digest = createHash("sha256");
    const additions = [];
    for (let i = 0; i < sources.length; i += 5) {
        const batch = await Promise.all(sources.slice(i, i + 5).map(async name => {
            const file = path.join(dir, name);
            const cached = fs.existsSync(file);
            const bytes = cached ? fs.readFileSync(file) : await download(runtime + name);
            if (!cached) additions.push({ file, bytes });
            return { name, bytes };
        }));
        for (const { name, bytes } of batch) {
            digest.update(name + "\0" + bytes.length + "\0").update(bytes);
        }
    }
    if (digest.digest("hex") !== sourceHash) throw Error("Unexpected TinyASR source");
    for (const { file, bytes } of additions) fs.writeFileSync(file, bytes, { flag: "wx" });
    const lib = path.join(dir, "libtinyasr-" + version + ".rlib");
    if (!fs.existsSync(lib)) {
        exec(rustc, [...flags, "--crate-type", "rlib", "--crate-name", "tinyasr", "--cfg", 'feature="std"',
            "-C", "codegen-units=1", path.join(dir, "src/lib.rs"), "-o", lib]);
    }
    return lib;
}

async function build() {
    fs.mkdirSync(cache, { recursive: true });
    fs.mkdirSync(out, { recursive: true });
    const rustc = await compiler();
    const flags = ["--edition", "2024", "-C", "opt-level=3", "-C", "panic=abort", "-C", "target-feature=+crt-static",
        "--remap-path-prefix", root + "=/appya"];
    const lib = await library(rustc, flags);
    // MSVC otherwise embeds a changing age counter from an existing PDB.
    exec(rustc, [...flags, "--extern", "tinyasr=" + lib, "-C", "strip=symbols",
        "-C", "link-arg=/Brepro", "-C", "link-arg=/DEBUG:NONE",
        path.join(root, "desktop/native/lyrics-engine.rs"), "-o", path.join(out, "lyrics-engine.exe")]);
    console.log("Built local TinyASR engine for Windows x64");
}

build().catch(error => { console.error(error); process.exitCode = 1; });
