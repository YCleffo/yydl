"use strict";

// Build only the display dictionary. Neither a speech engine nor a network
// client is needed to show pronunciation in Lite.
const fs = require("node:fs");
const path = require("node:path");

const phones = {
    AA: "а", AE: "э", AH: "а", AO: "о", AW: "ау", AY: "ай", B: "б", CH: "ч", D: "д",
    DH: "з", EH: "э", ER: "ёр", EY: "эй", F: "ф", G: "г", HH: "х", IH: "и", IY: "и",
    JH: "дж", K: "к", L: "л", M: "м", N: "н", NG: "нг", OW: "оу", OY: "ой", P: "п",
    R: "р", S: "с", SH: "ш", T: "т", TH: "с", UH: "у", UW: "у", V: "в", W: "у",
    Y: "й", Z: "з", ZH: "ж",
};
function pronounce(value) {
    return value.split(" ").map(p => p === "ER0" ? "эр" : p === "AH0" ? "э" : phones[p.replace(/\d/, "")])
        .join("").replaceAll("йу", "ю").replaceAll("йа", "я").replaceAll("йэ", "е")
        .replace(/^(у)([иэ])/u, "в$2");
}

let cache;
function readingData() {
    if (cache) return cache;
    const { dictionary } = require("cmu-pronouncing-dictionary");
    const { words } = require("popular-english-words");
    const ascii = require("any-ascii").default;
    const selected = new Set(words.getMostPopular(18000).map(s => s.toLowerCase()));
    for (const key of Object.keys(dictionary)) if (/^[a-z]+'[a-z]+$/.test(key)) selected.add(key);
    const english = [...selected].filter(word => /^[a-z']+$/.test(word) && typeof dictionary[word] === "string")
        .sort().map(word => word + " " + pronounce(dictionary[word])).join("\n");
    // Keep the table lazy and skip symbols, emoji, variant Han ranges and
    // Hangul syllables (the renderer decomposes Hangul algorithmically).
    const blocks = {};
    for (let i = 0; i <= 255; i++) {
        const block = [];
        for (let offset = 0; offset < 256; offset++) {
            const code = i * 256 + offset;
            if (code < 128 || (code >= 0x3400 && code < 0x4e00) || (code >= 0xac00 && code <= 0xd7a3)) continue;
            const c = String.fromCharCode(code);
            if (!/[\p{L}\p{M}]/u.test(c)) continue;
            const value = ascii(c);
            if (value) block[offset] = value;
        }
        if (block.length) blocks[i] = block.join("\t");
    }
    // Two compact choices per character for Japanese. Prefer the native
    // reading in isolation, and the Sino-Japanese one in compounds.
    const { getKanjiReadings } = require("unicode-kanji-readings");
    const kanji = [];
    for (let code = 0x4e00; code <= 0x9fff; code++) {
        const entry = getKanjiReadings(code);
        if (!entry) continue;
        const on = entry.on[0], kun = entry.kun[0];
        if (on || kun) kanji[code - 0x4e00] = on && kun ? on + "/" + kun : on || kun;
    }
    cache = { english, blocks, kanji: kanji.join("\t") };
    return cache;
}

function bundleReadings() {
    const license = file => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8").trim();
    const isc = license("node_modules/cmu-pronouncing-dictionary/license");
    const notices = [
        "CMUdict (converted pronunciation data)", license("desktop/mod/CMUdict-LICENSE.txt"),
        "cmu-pronouncing-dictionary", isc,
        "popular-english-words (word selection)", isc.replace(/Copyright .+/, "Copyright (c) Tim Koop"),
        "AnyAscii", license("node_modules/any-ascii/LICENSE"),
        "unicode-kanji-readings", license("node_modules/unicode-kanji-readings/LICENSE"),
        license("desktop/mod/Unicode-LICENSE.txt"),
    ].join("\n\n");
    return "/* " + notices + " */\n" + "globalThis.appYaReadingData = " + JSON.stringify(readingData()) + ";\n";
}
module.exports = { readingData, bundleReadings };
