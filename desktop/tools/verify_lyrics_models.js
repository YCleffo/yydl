"use strict";

// Exercise the language tags (including non-ASCII variants) through the
// actual worker and the native pipe. No network or recordings are needed.
const assert = require("node:assert/strict");
const path = require("node:path");
const { models } = require("../mod/lyrics-models");
const { options } = require("../mod/lyrics-languages");
const { createRecognizer } = require("../mod/lyrics-recognizer");

async function check(backend, executable) {
    const recognizer = createRecognizer({ executable });
    const folder = path.resolve(__dirname, "../../models/tinyasr");
    try {
        for (const name of new Set(Object.values(models))) {
            for (const { value } of options) {
                if (models[value] !== name) continue;
                const result = await recognizer.run(folder, { language: value, pcm: new ArrayBuffer(64000) });
                assert.equal(recognizer.backend, backend, name + " " + value);
                assert.deepEqual(result, [], name + " " + value);
            }
        }
        console.log(backend, options.length, "language settings passed");
    } finally {
        recognizer.close();
    }
}

async function verify() {
    assert.deepEqual(options.map(o => o.value).sort(), Object.keys(models).sort());
    if (process.platform === "win32" && !process.argv.includes("--wasm"))
        await check("native", path.resolve(__dirname, "../../build/desktop/lyrics-engine.exe"));
    await check("wasm", null);
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
