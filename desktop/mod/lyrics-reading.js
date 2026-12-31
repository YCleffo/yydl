"use strict";

// Pronunciation is a display aid, never input to alignment or transcription.
// Preserve the source script, punctuation, timings and order in lyrics-text.
(() => {
    const data = typeof module !== "undefined" && module.exports
        ? require("../../scripts/reading-data").readingData() : globalThis.appYaReadingData;
    const blocks = new Map();
    function ascii(value) {
        return Array.from(value, c => {
            const n = c.codePointAt(0);
            if (n < 128) return c;
            const page = n >>> 8;
            if (!blocks.has(page)) blocks.set(page, data?.blocks[page]?.split("\t") || []);
            return blocks.get(page)[n & 255] ?? c;
        }).join("");
    }

    const hasLatin = /\p{Script=Latin}/u;
    const cyrillic = /\p{Script=Cyrillic}/u;
    const armenian = /\p{Script=Armenian}/u;
    const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
    const foreign = /[^\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]|[іїєґўђћљњџјќѓѕәғқңөұүһҷӣҙҫҡҗҳ]/iu;
    const latinHints = [
        ["vi", /[ơưạảếệắớọ]|xin chào/iu],
        ["es", /\b(?:hola|mundo|quiero|coraz[oó]n|gracias|noche|contigo|eres|amor de|mi vida|buenos|hasta|sueño|ojos|siempre|donde|cielo)\b|[ñ¿¡]/iu],
        ["pt", /\b(?:obrigad[oa]|voce|meu|minha|saudade|noite|estou|muito)\b|[ãõ]/iu],
        ["it", /\b(?:ciao|amore|buongiorno|mondo|grazie|cuore|notte|bella|voglio|sono)\b/iu],
        ["fr", /\b(?:bonjour|monde|avec|vous|amour|toujours|jamais|merci|soleil|nuit|aime|dans|pour|moi|toi|une|je)\b|[œèêà]/iu],
        ["de", /\b(?:hallo|welt|liebe|ich|dich|nicht|guten|herz|mein|deine|und|schon|eine|wir|bist)\b|ß/iu],
        ["tr", /\b(?:merhaba|seni|seviyorum|benim|güzel)\b|[ğışİ]/u],
        ["pl", /\b(?:kocham|ciebie|dzień)\b|[ąćęłńśźż]/iu],
        ["ro", /[ășț]/iu], ["cs", /[řěů]/iu],
        ["sv", /\b(?:hej|tack|jag|och)\b|[åä]r/iu], ["no", /\b(?:hei|takk|ikke)\b|[øæ]/iu],
        ["fi", /\b(?:kiitos|terve|minun|kaikki)\b/iu], ["sq", /[ëç].*\bsh|përshëndetje/iu],
        ["en", /\b(?:you|your|hello|world|love|the|this|that|i'm|don't|it's|night|with|have|from|there|never|what)\b/iu],
    ];
    const hint = text => latinHints.find(([, pattern]) => pattern.test(text))?.[0];

    function languageOf(text, preferred) {
        if (kana.test(text)) return "ja";
        const latin = (text.match(/[\p{Script=Latin}'’]+/gu) || []).join(" ").slice(0, 2048);
        if (!latin) return preferred;
        if (preferred && !["auto", "und", "ru", "hy"].includes(preferred)) return preferred;
        const guess = latin.length >= 40 && globalThis.appYaLyricLanguages?.languageOf?.(latin);
        return guess || hint(latin) || "en";
    }

    const roman = {
        a: "а", b: "б", c: "к", d: "д", e: "е", f: "ф", g: "г", h: "х", i: "и",
        j: "дж", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п", q: "к", r: "р",
        s: "с", t: "т", u: "у", v: "в", w: "в", x: "кс", y: "й", z: "з",
    };
    function russian(text) {
        return text.toLowerCase().replace(/shch/g, "щ").replace(/sh/g, "ш").replace(/ch/g, "ч")
            .replace(/zh/g, "ж").replace(/kh/g, "х").replace(/ts/g, "ц").replace(/dz/g, "дз")
            .replace(/ya/g, "я").replace(/yu/g, "ю").replace(/yo/g, "ё").replace(/ye/g, "е")
            .replace(/[a-z]/g, c => roman[c]);
    }
    const basic = {
        "i": "ай", "i'm": "айм", "i've": "айв", "i'll": "айл", "i'd": "айд", "am": "эм",
        "a": "э", "the": "зэ", "to": "ту", "of": "ов", "and": "энд", "are": "ар", "is": "из",
        "your": "ёр", "you're": "ёр", "don't": "доунт", "can't": "кэнт", "you": "ю", "me": "ми",
        "hello": "хэллоу", "world": "уорлд", "english": "инглиш", "love": "лав", "live": "лив",
        "baby": "бэйби", "beautiful": "бьютифул", "music": "мьюзик", "one": "уан",
        "wanna": "уонна", "gonna": "гонна", "gotta": "гота", "yeah": "йеа", "oh": "оу",
        "through": "сру", "tonight": "тунайт", "goodbye": "гудбай", "together": "тугэзэр",
    };
    let dictionary;
    function englishDictionary() {
        if (!dictionary) {
            dictionary = new Map();
            for (const entry of data?.english.split("\n") || []) {
                const [key, sound] = entry.split(" ");
                dictionary.set(key, sound);
            }
        }
        return dictionary;
    }
    function english(word) {
        if (Object.hasOwn(basic, word)) return basic[word];
        if (englishDictionary().has(word)) return dictionary.get(word);
        if (word.endsWith("in'") && dictionary.has(word.slice(0, -1) + "g"))
            return dictionary.get(word.slice(0, -1) + "g").replace(/нг$/, "н");
        const stem = word.replace(/(?:'s|s)$/, "");
        if (stem !== word && dictionary.has(stem)) return dictionary.get(stem) + (/[ptkf]$/.test(stem) ? "с" : "з");
        return russian(word.replace(/^kn/, "n").replace(/^wr/, "r").replace(/tch/g, "ч")
            .replace(/tion/g, "шэн").replace(/sion/g, "жэн").replace(/igh/g, "ай")
            .replace(/ough/g, "о").replace(/ght/g, "t").replace(/th/g, "с").replace(/ph/g, "f")
            .replace(/ee|ea/g, "и").replace(/oo/g, "у").replace(/ai|ay|ey/g, "эй")
            .replace(/oa|ow$/g, "оу").replace(/ou/g, "ау").replace(/qu/g, "кв")
            .replace(/c(?=[eiy])/g, "с").replace(/g(?=[ey])/g, "дж")
            .replace(/a([^aeiou])e$/, "эй$1").replace(/i([^aeiou])e$/, "ай$1")
            .replace(/o([^aeiou])e$/, "оу$1").replace(/e$/, "").replace(/y$/, "и")
            .replace(/u/g, "а").replace(/e/g, "э"));
    }

    function latinWord(word, lang) {
        let s = word.toLowerCase().replaceAll("’", "'");
        switch (lang) {
            case "en": if (/^[a-z']+$/.test(s)) return english(s); break;
            case "es":
                s = s.replace(/ch/g, "ч").replace(/ll/g, "й").replace(/ñ/g, "нь").replace(/qu(?=[eiéí])/g, "к")
                    .replace(/gu(?=[eiéí])/g, "г").replace(/j|g(?=[eiéí])/g, "х").replace(/h/g, "")
                    .replace(/z|c(?=[eiéí])/g, "с").replace(/^y$|y$/g, "и").replace(/^e/, "э");
                break;
            case "fr":
                if (s === "le") return "лё";
                if (s === "les") return "ле";
                if (s === "la") return "ля";
                if (s === "de") return "дё";
                if (s === "monde") return "монд";
                if (s === "bonjour") return "бонжур";
                if (s === "je") return "жё";
                if (s === "est") return "э";
                s = s.replace(/ch/g, "ш").replace(/gn/g, "нь").replace(/qu/g, "к").replace(/ç|c(?=[eéèiy])/g, "с")
                    .replace(/j|g(?=[eéèiy])/g, "ж").replace(/eau|au/g, "о").replace(/oi/g, "уа")
                    .replace(/ou/g, "у").replace(/eu|œu/g, "ё").replace(/ai|ei/g, "э").replace(/ph/g, "ф")
                    .replace(/ill(?=[aeou])/g, "й").replace(/h/g, "").replace(/er$/, "э")
                    .replace(/(?:es?|[stdxz])$/, "").replace(/u/g, "ю").replace(/é/g, "э").replaceAll("'", "");
                break;
            case "it":
                s = s.replace(/gli/g, "льи").replace(/gn/g, "нь").replace(/ci(?=[aou])/g, "ч").replace(/gi(?=[aou])/g, "дж")
                    .replace(/c(?=[ie])/g, "ч").replace(/g(?=[ie])/g, "дж").replace(/ch/g, "к").replace(/h/g, "").replace(/z/g, "ц");
                break;
            case "pt":
                s = s.replace(/nh/g, "нь").replace(/lh/g, "ль").replace(/ch/g, "ш").replace(/ão/g, "ау")
                    .replace(/ç|c(?=[ei])/g, "с").replace(/j|g(?=[ei])/g, "ж").replace(/qu/g, "к")
                    .replace(/^r/g, "х").replace(/o$/, "у").replace(/e$/, "и");
                break;
            case "de":
                s = s.replace(/sch/g, "ш").replace(/^s(?=[tp])/, "ш").replace(/ch/g, "х").replace(/ei|ai/g, "ай")
                    .replace(/ie/g, "и").replace(/eu|äu/g, "ой").replace(/h(?=[^aeiou]|$)/g, "")
                    .replace(/^s(?=[aeiou])/, "з").replace(/z/g, "ц").replace(/ß/g, "с").replace(/ü/g, "ю")
                    .replace(/ö/g, "ё").replace(/ä/g, "э").replace(/j/g, "й").replace(/v/g, "ф");
                break;
            case "az": case "tr":
                s = s.replace(/c/g, "дж").replace(/ç/g, "ч").replace(/ş/g, "ш").replace(/ğ/g, "")
                    .replace(/ı/g, "ы").replace(/ö/g, "ё").replace(/ü/g, "ю").replace(/j/g, "ж").replace(/ə/g, "э");
                break;
            case "pl":
                s = s.replace(/cz/g, "ч").replace(/sz/g, "ш").replace(/rz|ż/g, "ж").replace(/ch/g, "х")
                    .replace(/ł/g, "у").replace(/ś/g, "сь").replace(/ę/g, "ен").replace(/ą/g, "он").replace(/ó/g, "у").replace(/y/g, "ы");
                break;
            case "sv": case "no": case "da": case "is":
                s = s.replace(/skj|sj/g, "ш").replace(/kj/g, "хь").replace(/^hj/g, "й")
                    .replace(/j/g, "й").replace(/å/g, "о").replace(/[äæ]/g, "э").replace(/[öø]/g, "ё")
                    .replace(/y/g, "ю").replace(/þ/g, "т").replace(/ð/g, "д");
                if (lang === "sv") s = s.replace(/g(?=[eiйэё])/g, "й").replace(/k(?=[eiэё])/g, "ш");
                break;
            case "fi": case "et":
                s = s.replace(/j/g, "й").replace(/ä/g, "э").replace(/ö/g, "ё").replace(/õ/g, "ы").replace(/y|ü/g, "ю");
                break;
            case "vi":
                s = s.replace(/đ/g, "д").replace(/d|gi/g, "з").replace(/ph/g, "ф").replace(/nh/g, "нь")
                    .replace(/ng/g, "нг").replace(/ch|tr/g, "ч").replace(/x/g, "с").replace(/ư/g, "ы");
                break;
            case "sq":
                s = s.replace(/ç/g, "ч").replace(/xh/g, "дж").replace(/j/g, "й").replace(/ë/g, "э").replace(/c/g, "ц");
                break;
            case "ku": case "tk": case "uz":
                s = s.replace(/ç/g, "ч").replace(/ş/g, "ш").replace(/ž/g, "ж").replace(/ý/g, "й").replace(/x/g, "х");
                break;
            case "id": case "ms": s = s.replace(/c/g, "ч").replace(/ny/g, "нь"); break;
            case "ro": s = s.replace(/ș/g, "ш").replace(/ț/g, "ц").replace(/â|î/g, "ы").replace(/ă/g, "э"); break;
            case "af": case "nl": s = s.replace(/ij|ei/g, "эй").replace(/oe/g, "у").replace(/g/g, "х").replace(/j/g, "й"); break;
            case "hu": s = s.replace(/sz/g, "с").replace(/cs/g, "ч").replace(/gy/g, "дь").replace(/s/g, "ш"); break;
        }
        if (/^(?:pl|cs|sk|hr|bs|sl|sr|sr_latn|lt|lv)$/.test(lang || ""))
            s = s.replace(/č|ć/g, "ч").replace(/š/g, "ш").replace(/ž/g, "ж").replace(/c/g, "ц").replace(/j/g, "й");
        return russian(s.replace(/\p{Script=Latin}/gu, ascii));
    }

    const consonants = ["к", "кк", "н", "т", "тт", "р", "м", "п", "пп", "с", "сс", "", "ч", "чч", "чх", "кх", "тх", "пх", "х"];
    const vowels = ["а", "э", "я", "е", "о", "е", "ё", "е", "о", "ва", "вэ", "ве", "ё", "у", "во", "ве", "ви", "ю", "ы", "ый", "и"];
    const finals = ["", "к", "к", "к", "н", "н", "н", "т", "ль", "к", "м", "ль", "ль", "ль", "п", "ль", "м", "п", "п", "т", "т", "н", "т", "т", "к", "т", "п", "т"];
    function hangul(word) {
        return word.replace(/[가-힣]/gu, (c, i) => {
            const n = c.charCodeAt(0) - 0xac00;
            const onset = Math.floor(n / 588);
            const vowel = vowels[Math.floor(n % 588 / 28)];
            const voiced = i && ({ 0: "г", 3: "д", 7: "б", 12: "дж" })[onset];
            return (voiced || consonants[onset]) + vowel + finals[n % 28];
        });
    }
    function pinyin(syllable) {
        const s = syllable.toLowerCase().replace(/^zh/, "чж").replace(/^x/, "с").replace(/^q/, "ц")
            .replace(/^j/, "цз").replace(/^c(?!h)/, "ц").replace(/^z/, "цз").replace(/^r/, "ж")
            .replace(/^yi/, "и").replace(/^wu/, "у").replace(/^w/, "в").replace(/(sh|ch|ж|чж|цз|ц)i$/, "$1ы")
            .replace(/ong$/, "ун").replace(/ng$/, "н").replace(/iao$/, "яо").replace(/ia/g, "я")
            .replace(/ie/g, "е").replace(/uo/g, "о").replace(/iu/g, "ю").replace(/ui$/, "уй")
            .replace(/ei$/, "эй").replace(/ai$/, "ай").replace(/an$/, "ань").replace(/in$/, "инь");
        return russian(s);
    }
    const japaneseWords = {
        今日: "кё", 明日: "асита", 私: "ватаси", 君: "кими", 僕: "боку", 人: "хито", 好: "су", 愛: "ай",
        月: "цуки", 夜: "ёру", 夢: "юмэ", 心: "кокоро", 歌: "ута", 空: "сора", 光: "хикари", 星: "хоси",
        日本語: "нихонго", 学校: "гакко", 言葉: "котоба", 大切: "тайсэцу", 大好: "дайсу", 貴方: "аната",
        東京: "токё", 世界: "сэкай", 日本: "нихон", 桜: "сакура", 雨: "амэ", 風: "кадзэ", 花: "хана",
    };
    let kanji;
    const compounds = new RegExp(Object.keys(japaneseWords).filter(s => s.length > 1)
        .sort((a, b) => b.length - a.length).join("|") + "|\\p{Script=Han}", "gu");
    function readKana(s) {
        return russian(ascii(s).replace(/shi/g, "си").replace(/chi/g, "ти").replace(/tsu/g, "цу")
            .replace(/ji/g, "дзи").replace(/ou/g, "o").replace(/([kstnmhrgpb])iy/g, "$1y")
            .replace(/([kg])yo/g, "$1ё").replace(/([bksntmhrgp])e/g, "$1э"));
    }
    function japanese(word) {
        return word.replace(/こんにちは/g, "коннитива").replace(/こんばんは/g, "комбанва")
            .replace(compounds, (c, i, source) => {
                if (japaneseWords[c]) return japaneseWords[c];
                kanji ??= data?.kanji?.split("\t") || [];
                const choices = kanji[c.codePointAt(0) - 0x4e00];
                if (!choices) return c;
                const [on, kun] = choices.split("/");
                if (!kun || /\p{Script=Han}/u.test((source[i - 1] || "") + (source[i + 1] || ""))) return readKana(on);
                // Avoid repeating an ending already spelled out in hiragana.
                const after = source.slice(i + 1);
                for (let j = 1; j < kun.length; j++) if (after.startsWith(kun.slice(j))) return readKana(kun.slice(0, j));
                return readKana(kun);
            })
            .replace(/[\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu, readKana);
    }
    const special = {
        "שלום": "шалом", "עולם": "олам", "תודה": "тода", "אהבה": "ахава",
        "سلام": "салам", "مرحبا": "мархаба", "العالم": "аль-алям", "بالعالم": "биль-алям",
        "حبيبي": "хабиби", "شكرا": "шукран", "أحبك": "ухиббук", "สวัสดี": "саватди",
        "नमस्ते": "намасте", "दुनिया": "дуния", "नमस्कार": "намаскар", "হ্যালো": "хелло",
    };
    const cyr = { і: "и", ї: "йи", є: "е", ґ: "г", ў: "у", ђ: "дж", ћ: "ч", љ: "ль", њ: "нь", џ: "дж",
        ј: "й", ќ: "к", ѓ: "г", ѕ: "дз", ә: "э", ғ: "г", қ: "к", ң: "нг", ө: "ё", ұ: "у", ү: "ю", ҳ: "х",
        һ: "х", ҷ: "дж", ӣ: "и", ҙ: "з", ҫ: "с", ҡ: "к", җ: "дж" };
    function other(word, lang) {
        if (cyrillic.test(word)) return word.replace(/\p{Script=Cyrillic}/gu, c => cyr[c] || c);
        if (Object.hasOwn(special, word)) return special[word];
        if (lang === "ja" || kana.test(word)) {
            if (kana.test(word) || /\p{Script=Han}/u.test(word)) return japanese(word);
        }
        if (/\p{Script=Hangul}/u.test(word)) return hangul(word);
        if (/\p{Script=Han}/u.test(word)) return Array.from(word, c => pinyin(ascii(c))).join(" ");
        if (/\p{Script=Greek}/u.test(word)) {
            return russian(ascii(word.normalize("NFD").replace(/\p{M}/gu, "")
                .replace(/γεια/g, "я").replace(/ου/g, "у").replace(/αι/g, "э").replace(/ει|οι|υ|η/g, "и").replace(/γ(?=[ει])/g, "й")
                .replace(/θ/g, "ф").replace(/β/g, "в").replace(/χ/g, "х").replace(/δ/g, "д")));
        }
        if (/\p{Script=Hebrew}/u.test(word)) return russian(ascii(word.replace(/ש/g, "ш").replace(/ו/g, "о")));
        if (/\p{Script=Arabic}/u.test(word)) return russian(ascii(word.replace(/و/g, "у").replace(/ي/g, "и").replace(/ا/g, "а")));
        // Indic consonants normally carry an implicit vowel unless followed
        // by a vowel sign or virama. Avoid adding one at a silent Hindi ending.
        const indic = word.replace(/[\u0915-\u0939\u0995-\u09b9\u0a15-\u0a39\u0a95-\u0ab9\u0b15-\u0b39\u0b95-\u0bb9\u0c15-\u0c39\u0c95-\u0cb9\u0d15-\u0d39](?!\p{M}|$)/gu, "$&a");
        return russian(ascii(indic).replaceAll("'", ""));
    }
    function render(word, lang) {
        const latin = hasLatin.test(word);
        if (armenian.test(word)) return word;
        if (cyrillic.test(word) && !foreign.test(word)) return word;
        const lower = word.toLowerCase();
        let result = latin ? latinWord(word, lang) : other(lower, lang);
        if (!result || !/[а-яё]/iu.test(result)) return word;
        if (word !== lower && word === word.toUpperCase() && word.length > 1) result = result.toUpperCase();
        else if (word[0] !== lower[0]) result = result[0].toUpperCase() + result.slice(1);
        return result;
    }

    const latinLanguages = new Set(["en", "fr", "es", "de", "it", "pt", "tr", "az", "pl", "cs", "sk", "lt", "lv",
        "hr", "bs", "sl", "sr", "sq", "af", "ku", "tk", "nl", "ro", "hu", "vi", "fi", "sv", "id", "ms", "no", "da", "is", "et", "uz"]);
    function read(text, lang) {
        const latin = hasLatin.test(text);
        const base = lang?.split(/[-_]/)[0];
        const language = latin && (hint(text) || (latinLanguages.has(base) ? base : "en"));
        return text.replace(/\p{Script=Latin}+(?:['’]\p{Script=Latin}+)*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+|\p{Script=Cyrillic}+|(?:(?![\p{Script=Latin}\p{Script=Cyrillic}])[\p{L}\p{M}])+/gu,
            word => render(word, hasLatin.test(word) ? language : base));
    }
    const api = { read, languageOf, ascii, titleHint: hint, needsReading: text => foreign.test(text),
        isEnglishWord: word => Object.hasOwn(basic, word) || englishDictionary().has(word) };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaReading = api;
})();
