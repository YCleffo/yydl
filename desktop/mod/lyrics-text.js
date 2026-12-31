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
        const lines = fromFirstPhrase(value.slice(0, 96000).split(/\r\n?|\n/)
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

    function armenianReading(text) {
        if (!hasArmenian(text)) return "";
        return text.normalize("NFKC").replace(/[^։\n.!?]+։?/gu, sentence => {
            if (!hasArmenian(sentence)) return sentence;
            const mark = sentence.includes("՞") ? "?" : sentence.includes("՜") ? "!" : "";
            const spoken = sentence.replace(/[Ա-Ֆա-և][Ա-Ֆա-և՛՜՞]*/gu, readWord).replace(/՝/gu, ",");
            return mark ? spoken.replace(/։?$/u, mark) : spoken.replace(/։/gu, ".");
        });
    }

    // Keep display dictionaries out of main.js and the recognizer worker.
    function reader() {
        return !globalThis.__APPYA_NODE_BUNDLE__ && typeof module !== "undefined" && module.exports
            ? require("./lyrics-reading") : globalThis.appYaReading;
    }
    function needsReading(text) {
        return hasArmenian(text) || reader()?.needsReading(text);
    }
    function readingOf(text, language) {
        if (!text || !needsReading(text)) return "";
        const engine = reader();
        const spoken = armenianReading(text) || text;
        const result = engine?.read(spoken, language || engine.languageOf(text)) || spoken;
        return result !== text ? result : "";
    }

    function addReadings(lyrics) {
        if (!lyrics) return lyrics;
        if (!lyrics.lines && typeof lyrics.text === "string" && needsReading(lyrics.text)) {
            // Display only. Do not schedule analysis or introduce seekable
            // timestamps just because the wallpaper needs a second row.
            const lines = lyrics.text.slice(0, 32000).split(/\r\n?|\n/).filter(s => s.trim())
                .slice(0, 1000).map(text => ({ text: text.slice(0, 500) }));
            const displayed = addReadings({ ...lyrics, lines, untimed: true });
            return displayed.hasReadings ? displayed : lyrics;
        }
        if (!lyrics.lines?.some(line => line.reading || needsReading(line.text))) return lyrics;
        const sample = [...new Set(lyrics.lines.map(line => line.text))].join("\n").slice(0, 4096);
        const language = reader()?.languageOf(sample, lyrics.language);
        const unique = new Map();
        let hasReadings = false;
        const lines = lyrics.lines.map(line => {
            if (!unique.has(line.text)) unique.set(line.text, readingOf(line.text, language));
            const reading = line.reading || unique.get(line.text);
            if (!reading) return line;
            hasReadings = true;
            return line.reading ? line : { ...line, reading };
        });
        return hasReadings ? { ...lyrics, lines, hasReadings } : lyrics;
    }

    const api = { hasArmenian, readingOf, addReadings, fromFirstPhrase, estimatedLines };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricText = api;
})();
