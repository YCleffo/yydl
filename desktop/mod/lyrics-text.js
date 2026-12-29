"use strict";

(() => {
    // A readable approximation of Eastern Armenian pronunciation for Russian
    // speakers. Preserve the supplied text and keep one timestamp per pair.
    const letters = {
        ա: "а", բ: "б", գ: "г", դ: "д", ե: "е", զ: "з", է: "э", ը: "ы", թ: "т", ժ: "ж",
        ի: "и", լ: "л", խ: "х", ծ: "ц", կ: "к", հ: "х", ձ: "дз", ղ: "г", ճ: "ч", մ: "м",
        յ: "й", ն: "н", շ: "ш", ո: "о", չ: "ч", պ: "п", ջ: "дж", ռ: "р", ս: "с", վ: "в",
        տ: "т", ր: "р", ց: "ц", ւ: "в", փ: "п", ք: "к", օ: "о", ֆ: "ф", և: "ев",
    };
    const hasArmenian = text => /[Ա-Ֆա-և]/u.test(text);

    // Only strip introductory stage directions. A pause marker in the
    // middle of a verse is part of the supplied timeline.
    function fromFirstPhrase(lines) {
        const start = lines.findIndex(({ text }) => /[\p{L}\p{N}]/u.test(text) &&
            !/^\s*[\[(]\s*(?:intro|instrumental|music|вступление|проигрыш|музыка|интро)\s*[\])]\s*$/iu.test(text));
        return start === 0 ? lines : start < 0 ? [] : lines.slice(start);
    }

    // These positions are hints for word matching only. Both the player's
    // plain text and external catalogs must start with the same sung phrase.
    function estimatedLines(value, duration) {
        if (typeof value !== "string") return [];
        const lines = fromFirstPhrase(value.slice(0, 32000).split(/\r\n?|\n/)
            .map(line => line.trim().replace(/\s+/g, " ").slice(0, 500))
            .filter(text => text && !/^\[.*\]$/.test(text)).slice(0, 1000)
            .map(text => ({ text })));
        const weights = lines.map(({ text }) => Math.min(60, Math.max(12, text.length)));
        const total = weights.reduce((sum, n) => sum + n, 0);
        let elapsed = 0;
        for (const [i, line] of lines.entries()) {
            line.fromSec = duration * elapsed / total;
            elapsed += weights[i];
        }
        return lines;
    }

    function readWord(raw) {
        const word = raw.replace(/[՛՜՞]/gu, "");
        const plain = word.toLowerCase();
        const allCaps = word.length > 1 && word === word.toUpperCase();
        let reading = "";
        for (let i = 0; i < word.length; i++) {
            const letter = plain[i];
            const capital = word[i] !== letter;
            let sound = letters[letter] || letter;
            if (letter === "ո" && plain[i + 1] === "ւ") {
                sound = "у";
                i++;
            } else if (i === 0 && letter === "ո" && !plain.startsWith("ով")) sound = "во";
            reading += capital ? sound[0].toUpperCase() + sound.slice(1) : sound;
        }
        return allCaps ? reading.toUpperCase() : reading;
    }

    function readingOf(text) {
        if (!hasArmenian(text)) return "";
        return text.normalize("NFKC").replace(/[^։\n.!?]+։?/gu, sentence => {
            if (!hasArmenian(sentence)) return sentence;
            const mark = sentence.includes("՞") ? "?" : sentence.includes("՜") ? "!" : "";
            const spoken = sentence.replace(/[Ա-Ֆա-և][Ա-Ֆա-և՛՜՞]*/gu, readWord).replace(/՝/gu, ",");
            return mark ? spoken.replace(/։?$/u, mark) : spoken.replace(/։/gu, ".");
        });
    }

    function addReadings(lyrics) {
        if (!lyrics?.lines?.some(line => hasArmenian(line.text))) return lyrics;
        const lines = lyrics.lines.map(line => {
            const reading = readingOf(line.text);
            return reading ? { ...line, reading } : line;
        });
        return { ...lyrics, lines, hasReadings: true };
    }

    const api = { hasArmenian, readingOf, addReadings, fromFirstPhrase, estimatedLines };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricText = api;
})();
