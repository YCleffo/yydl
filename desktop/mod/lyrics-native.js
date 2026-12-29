"use strict";

const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

// The recognizer serializes requests. Keep a single local child and stream
// PCM over its private pipes, with no file paths or song metadata in the API.
async function createNative(executable, checked) {
    const child = spawn(executable, [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const lines = output[Symbol.asyncIterator]();
    function close() {
        output.close();
        child.stdin.destroy();
        if (child.pid && child.exitCode == null && !child.killed) child.kill();
    }
    child.on("error", close);
    child.stdin.on("error", close);
    child.stdout.on("error", close);
    async function reply() {
        const rows = [];
        for (;;) {
            const { value, done } = await lines.next();
            if (done) throw Error("Decoder exited");
            if (!value) return rows;
            if (rows.length >= 4096 || value.length > 8192) throw Error("Invalid decoder reply");
            const [a, b, text] = value.split("\t");
            if (!Number.isFinite(+a) || !Number.isFinite(+b) || text == null) throw Error("Invalid decoder row");
            rows.push([+a, +b, text]);
        }
    }
    async function request(command, bytes) {
        if (child.stdin.destroyed) throw Error("Decoder unavailable");
        const header = Buffer.alloc(6);
        header.write(command, 0, 2, "ascii");
        header.writeUInt32LE(bytes.byteLength, 2);
        // Leave time for a portable retry inside the worker's 15 s budget.
        const timeout = setTimeout(close, 6000);
        try {
            child.stdin.write(header);
            child.stdin.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
            return await reply();
        } finally { clearTimeout(timeout); }
    }
    try {
        await request("VD", checked("silero_vad.onnx.gz"));
        await request("ID", checked("tinylid.bin.gz"));
    } catch (error) {
        close();
        throw error;
    }
    let active;
    return {
        backend: "native",
        close,
        async load(name) {
            if (active === name) return;
            await request("AS", checked(name));
            active = name;
        },
        async detect(samples) {
            const [result] = await request("??", samples);
            if (!result) return null;
            const [count, score, language] = result;
            return { count, score, language };
        },
        async recognize(samples, language) {
            const rows = await request(language, samples);
            return rows.map(([start, end, text]) => ({ start, end, text }));
        },
    };
}

module.exports = { createNative };
