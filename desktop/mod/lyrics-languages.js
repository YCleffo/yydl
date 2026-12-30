"use strict";

const { models } = require("./lyrics-models");

// The text classifier uses ISO 639-3. Decoder identifiers come from the
// model, including its choice of alphabet for multi-script languages.
const decoder = {
    amh: "am", arb: "ar", bel: "be", bul: "bg", srp: "sr", hrv: "hr", bos: "bs", slv: "sl", mkd: "mk",
    ben: "bn", ell: "el", eng: "en", spa: "es", ita: "it", por: "pt", pes: "fa", khm: "km",
    rus: "ru", ukr: "uk", fra: "fr", deu: "de", guj: "gu", pan: "pa", sin: "si", heb: "he",
    hin: "hi", mar: "mr", urd: "ur", hun: "hu", fin: "fi", ekk: "et", ind: "id", jpn: "ja",
    kat: "ka", hye: "hy", kaz: "kk", kir: "ky", kor: "ko", ckb: "ku-Sorani", lit: "lt", lvs: "lv",
    khk: "mn", mya: "my", nld: "nl", swe: "sv", nob: "no-Bokmål", nno: "no-Nynorsk", dan: "da", isl: "is",
    afr: "af", pol: "pl", ces: "cs", slk: "sk", ron: "ro", als: "sq", tam: "ta", tel: "te",
    kan: "kn", mal: "ml", tgk: "tg", tha: "th", lao: "lo", tuk: "tk", tur: "tr", azj: "az",
    tat: "tt", uzn: "uz-Latn", vie: "vi", cmn: "zh-Hans", zlm: "ms",
};
const only = Object.keys(decoder);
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

function primary(text) {
    if (kana.test(text)) return "ja";
    for (const [code, pattern] of Object.entries(writing)) if (pattern.test(text)) return code;
    if (scripts.yue.test(text)) {
        if (/[嘅唔咗喺啲佢哋]/u.test(text)) return "yue";
        return /[這們說聽國與從個見學過來會時長為後愛開]/u.test(text) ? "zh-Hant" : "zh-Hans";
    }
    if (/[ѓќѕ]/iu.test(text)) return "mk";
    if (/[ђћ]/iu.test(text)) return "sr";
    if (/[ӣҷ]/iu.test(text)) return "tg";
    if (/[ҙҫҡ]/iu.test(text)) return "ba";
    if (/ў/iu.test(text) && /[ғқҳ]/iu.test(text)) return "uz-Cyrl";
    if (/[ў]/iu.test(text) && !/[ғқҳ]/iu.test(text)) return "be";
    if (/[ұқ]/iu.test(text) && !/[ўҳ]/iu.test(text)) return "kk";
    if (/[әҗ]/iu.test(text) && !/[қғі]/iu.test(text)) return "tt";
    if (/[іїєґ]/iu.test(text)) return "uk";
    if (/[ৰৱ]/u.test(text)) return "as";
    if (/[ڕڵێۆە]/u.test(text)) return "ku-Sorani";
    const fallback = groups.find(([, pattern]) => pattern.test(text))?.[0].split(" ")[0];
    if (!fallback && !latin.test(text)) return null;
    // A handful of Cyrillic words is too little for a reliable trigram
    // ranking. Keep the default unless the alphabet identifies a language.
    if (text.length >= 40 || (fallback && fallback !== "ru" && text.length >= 18)) {
        const { francAll } = require("franc-all");
        const guesses = francAll(text, { only });
        if (fallback === "ru" && guesses.some(([code, score]) => code === "rus" && score > .9)) return "ru";
        const language = decoder[guesses[0][0]];
        if (language === "sr" && latin.test(text) && !cyrillic.test(text)) return "sr_latn";
        if (language === "uz-Latn" && cyrillic.test(text)) return "uz-Cyrl";
        if (language === "hi" || language === "mr") return language + "-Deva";
        if (language && scripts[language]?.test(text)) return language;
    }
    return fallback || "en";
}

function languagesOf(text) {
    // Repeated refrains must not drown out a second verse in another
    // language. Use distinct lines, and never classify the playback audio.
    const rows = [...new Set(text.toLowerCase().split("\n").map(s => s.trim()).filter(Boolean))];
    const sample = rows.join(" ");
    const main = primary(sample);
    if (!main) return [null];
    const votes = new Map();
    function vote(code, weight) {
        if (Object.hasOwn(models, code)) votes.set(code, (votes.get(code) || 0) + weight);
    }
    const other = rows.filter(row => !scripts[main].test(row)).join(" ");
    if ((other.match(/\p{L}/gu) || []).length >= 10) vote(primary(other), 35);
    // Short lines in closely related Latin languages are individually
    // ambiguous. Distinct common words help separate mixed English/Portuguese.
    const vocabulary = new Set(sample.match(/[\p{L}]+/gu));
    const count = list => list.split(" ").filter(word => vocabulary.has(word)).length;
    const pt = count("você voce vocês não nao eu meu minha uma quero isso quando seu sua estou tenho muito também ela ele tudo");
    const en = count("the you your she he we my is are this that with need what how can will and for don have got");
    if (pt >= 3 || (pt && /[ãõ]|você/iu.test(sample))) vote("pt", Math.max(45, pt * 15));
    if (en >= 3) vote("en", en * 15);
    // A few blocks are sufficient for language selection, even for a large
    // paste. Bound the work on the renderer's playback thread.
    if (sample.length > 100) {
        for (let i = 0; i < Math.min(8, rows.length); i++) {
            const start = Math.floor(i * rows.length / Math.min(8, rows.length));
            const block = rows.slice(start, start + 3).join(" ");
            if (block.length >= 45) vote(primary(block), 20);
        }
    }
    if (!votes.size) return [main];
    if (sample.length >= 40 || !latin.test(sample) || other.length >= 10) vote(main, 40);
    return [...votes].filter(([, score]) => score >= 30 || votes.size === 1)
        .sort((a, b) => b[1] - a[1]).slice(0, 2).map(([code]) => code);
}

const variants = {
    "ar-Levantine": "Арабский (Левант)", "ar-Gulf": "Арабский (Персидский залив)",
    "ku-Kurmanji": "Курдский (курманджи)", "ku-Sorani": "Курдский (сорани)",
    "no-Bokmål": "Норвежский (букмол)", "no-Nynorsk": "Норвежский (нюнорск)",
    "uz-Latin-Russian": "Узбекский (латиница) и русский",
};
function languageOptions() {
    const names = new Intl.DisplayNames("ru", { type: "language" });
    return Object.keys(models).map(value => {
        const name = variants[value] || names.of(value.replaceAll("_", "-"));
        return { value, label: name[0].toUpperCase() + name.slice(1) };
    }).sort((a, b) => a.label.localeCompare(b.label, "ru"));
}

let options;
module.exports = { get options() { return options ??= languageOptions(); },
    only, scripts, languagesOf, languageOf: text => languagesOf(text)[0] };
