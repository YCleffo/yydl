"use strict";

const { models } = require("./lyrics-models");

const writing = {
    am: /\p{Script=Ethiopic}/u, el: /\p{Script=Greek}/u, gu: /\p{Script=Gujarati}/u,
    pa: /\p{Script=Gurmukhi}/u, si: /\p{Script=Sinhala}/u, or: /\p{Script=Oriya}/u,
    hy: /\p{Script=Armenian}/u, ka: /\p{Script=Georgian}/u, he: /\p{Script=Hebrew}/u,
    km: /\p{Script=Khmer}/u, ko: /\p{Script=Hangul}/u, my: /\p{Script=Myanmar}/u,
    ta: /\p{Script=Tamil}/u, te: /\p{Script=Telugu}/u, kn: /\p{Script=Kannada}/u,
    ml: /\p{Script=Malayalam}/u, th: /\p{Script=Thai}/u, lo: /\p{Script=Lao}/u,
};
const groups = [
    ["ru be uk bg sr mk kk ky mn tg tt ba", /\p{Script=Cyrillic}/u],
    ["ar fa ur", /\p{Script=Arabic}/u], ["hi mr", /\p{Script=Devanagari}/u],
    ["bn as", /\p{Script=Bengali}/u],
];
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const latin = /\p{Script=Latin}/u;
const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const cyrillic = /\p{Script=Cyrillic}/u;
const exceptions = {
    sr_latn: latin, "ku-Sorani": /\p{Script=Arabic}/u, "uz-Cyrl": cyrillic,
    hi: /[\p{Script=Devanagari}\p{Script=Latin}]/u,
    mr: /[\p{Script=Devanagari}\p{Script=Latin}]/u,
    "uz-Latin-Russian": /[\p{Script=Latin}\p{Script=Cyrillic}]/u,
    "zh-Hans": /\p{Script=Han}/u, "zh-Hant": /\p{Script=Han}/u, yue: /\p{Script=Han}/u,
};
const scripts = Object.create(null);
for (const code of Object.keys(models)) {
    const base = code.split(/[-_]/)[0];
    scripts[code] = exceptions[code] || (base === "ja" && japanese) || writing[base] ||
        groups.find(([codes]) => codes.split(" ").includes(base))?.[1] || latin;
}

module.exports = { writing, groups, kana, latin, cyrillic, scripts };
