const storageKey = "appya-playlist-languages-v1";
const names = new Intl.DisplayNames("ru", { type: "language", fallback: "none" });
const known = new Map();
const labels = new Map([["und", "Не определён"], ["zxx", "Без вокала"]]);
const aliases = { rus: "ru", eng: "en", hye: "hy", arm: "hy", ukr: "uk", deu: "de", ger: "de",
    fra: "fr", fre: "fr", spa: "es", ita: "it", kor: "ko", jpn: "ja", zho: "zh", por: "pt", tur: "tr" };

export function label(code) {
    if (!labels.has(code)) {
        const name = names.of(code) || code;
        labels.set(code, name[0].toUpperCase() + name.slice(1));
    }
    return labels.get(code);
}

function codes(values) {
    const result = new Set();
    for (const value of values.flat()) {
        if (typeof value !== "string") continue;
        const base = value.trim().toLowerCase().split(/[-_]/)[0];
        const code = aliases[base] || base;
        if (/^[a-z]{2,3}$/.test(code) && code !== "und" && code !== "mul" && (labels.has(code) || names.of(code))) {
            label(code);
            result.add(code);
        }
    }
    return [...result];
}

export function trackLanguages(track) {
    if (track.instrumental === true || track.isInstrumental === true) return ["zxx"];
    return codes([track.vocalLanguage, track.language, track.languages, track.lyricsInfo?.language, track.lyricsInfo?.languages]);
}

const scripts = [
    ["hy", /\p{Script=Armenian}|\b(?:hayastan|hayastani|lusabac|lusabats|sirun|sirts|sirt|gyanqs|kyanqs|sirum em|im ser)\b/iu],
    ["ka", /\p{Script=Georgian}/u], ["ko", /\p{Script=Hangul}/u],
    ["ja", /[\p{Script=Katakana}\p{Script=Hiragana}]/u], ["zh", /\p{Script=Han}/u],
    ["el", /\p{Script=Greek}/u], ["he", /\p{Script=Hebrew}/u], ["th", /\p{Script=Thai}/u],
    ["fa", /[پچژگ]/u], ["ar", /\p{Script=Arabic}/u], ["hi", /\p{Script=Devanagari}/u],
    ["be", /ў/iu], ["kk", /[ұқғәөңү]/iu], ["uk", /[іїєґ]/iu], ["sr", /[ђћљњџ]/iu],
    ["ru", /\p{Script=Cyrillic}{2}/u],
];

export function titleLanguage(track) {
    const title = (track.title || "").replace(/\s*[(\[]?(?:feat\.?|ft\.)\s+.*$/i, "");
    if (/\binstrumental\b|инструментал(?:ьная версия)?|без вокала/iu.test(title + " " + (track.version || ""))) return "zxx";
    for (const [code, pattern] of scripts) if (pattern.test(title)) return code;
    const hint = globalThis.appYaReading?.titleHint?.(title);
    if (hint) return hint;
    if (/\b(?:hay|jan|du|es|mer|im|qez|siro|ser|em)\b/i.test(title) && track.artists?.some(a =>
        /\p{Script=Armenian}|[a-z]{3,}(?:yan|ian)\b/iu.test(a.name))) return "hy";
    const words = title.toLowerCase().match(/[a-z]+(?:'[a-z]+)*/g) || [];
    if (words.some(w => w.length >= 3) &&
        words.filter(w => globalThis.appYaReading?.isEnglishWord?.(w)).length >= Math.ceil(words.length * .65)) return "en";
    return "und";
}

// Cache only language codes for tracks whose words the player has already shown.
let timer;
export function rememberLanguages(id, languages) {
    const list = codes(languages);
    if (!/^\d{1,20}$/.test(id) || !list.length || String(known.get(String(id))) === list.join()) return;
    known.set(String(id), list);
    clearTimeout(timer);
    timer = setTimeout(() => {
        try { globalThis.window?.localStorage.setItem(storageKey, JSON.stringify([...known].slice(-10000))); } catch { /* private profile */ }
    }, 500);
    for (const listener of listeners) listener(String(id));
}

const listeners = new Set();
export function followLanguages(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
export function remembered(id) { return known.get(String(id)); }

export function learn(id, text, detected) {
    const trusted = codes([detected]);
    if (trusted.length) return rememberLanguages(id, trusted);
    if (typeof text !== "string" || (text.match(/\p{L}/gu) || []).length < 30) return;
    const languages = codes(globalThis.appYaLyricLanguages?.languagesOf?.(text) || []);
    rememberLanguages(id, languages?.length ? languages : [titleLanguage({ title: text })]);
}

export function learnLyrics(id, value, detected) {
    if (!value || value.draft) return;
    const text = typeof value.text === "string" ? value.text : value.lines?.slice(0, 24).map(row => row.text).join("\n");
    learn(id, text?.slice(0, 1200), value.language || detected);
}
try {
    const saved = JSON.parse(globalThis.window?.localStorage.getItem(storageKey) || "[]");
    for (const [id, list] of saved.slice(-10000)) {
        if (!/^\d{1,20}$/.test(id) || !Array.isArray(list)) continue;
        const languages = codes(list);
        if (languages.length) known.set(String(id), languages);
    }
} catch { /* No saved information on first use. */ }
