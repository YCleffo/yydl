"use strict";

const key = text => text.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu)?.join(" ") || "";
const credits = /^(?:(?:редактор|автор|корректор|переводчик)?\s*субтитр|спасибо за просмотр|продолжение следует|подписывайтесь на канал|thanks for watching|subtitles? (?:by|created)|translated by)|(?:dimatorzok|amara\.org)/iu;

function confidence(rows) {
    let sum = 0, count = 0;
    for (const { tokens } of rows) {
        for (const token of tokens || []) {
            // Ignore timestamps, control tokens and standalone punctuation.
            if (!/[\p{L}\p{N}]/u.test(token.text) || token.text.startsWith("[") ||
                !Number.isFinite(token.p) || token.p < 0 || token.p > 1) continue;
            sum += token.p;
            count++;
        }
    }
    return count ? sum / count : null;
}

function phrases(rows, { offset, duration }) {
    const lines = [];
    for (const row of rows) {
        const text = row.text?.replace(/\[[^\]]{0,60}\]/gu, "").replace(/\s+/g, " ").trim();
        const words = text && key(text);
        const start = offset + row.offsets?.from / 1000;
        const end = Math.min(duration, offset + row.offsets?.to / 1000);
        if (!words || text.length > 240 || credits.test(text) || !(start >= offset && start < duration && end >= start)) continue;
        const last = lines.at(-1);
        if (last && start < last.start) continue;
        if (last && start - last.start < .12) {
            if (words !== last.words) {
                last.text += " " + text;
                last.words += " " + words;
            }
            last.end = Math.max(end, last.end);
            last.tokens = (last.tokens || []).concat(row.tokens || []);
            continue;
        }
        // A stretched segment often includes a whole instrumental intro.
        // Keep its ending, avoid lighting a line for half a minute.
        const span = Math.max(4, Math.min(9, words.length / 5));
        lines.push({ text, words, tokens: row.tokens, start: end - start > span + 3 ? end - span : start, end });
    }
    // Long identical runs without a new phrase are a common decoder loop.
    // Keep short repetitions and choruses separated by actual verses.
    return lines.filter((line, i) => !i || line.words !== lines[i - 1].words ||
        line.words !== lines[i - 2]?.words || line.words !== lines[i - 3]?.words);
}

// A one-word refrain can have two spellings even in a single pass. Only
// transfer a spelling actually heard in other repetitions of this track.
function reconcileRefrain(lines, alternate, title) {
    if (title.length < 5 || title.includes(" ")) return;
    const repeat = row => {
        const words = row.words.split(" ");
        return words.length >= 3 && words.every(w => w === words[0]) ? words[0] : "";
    };
    const readings = [...lines, ...alternate].filter(row => repeat(row) === title);
    if (readings.length < 2 || !readings.some(row => Math.abs(row.start - readings[0].start) > 2)) return;
    for (const row of [...lines, ...alternate]) {
        const word = repeat(row);
        if (word.length !== title.length || [...word].filter((c, i) => c !== title[i]).length !== 1) continue;
        row.text = row.text.replace(/[\p{L}\p{N}]+/gu, match => match[0] === match[0].toUpperCase()
            ? title[0].toUpperCase() + title.slice(1) : title);
        row.words = key(row.text);
    }
    // When one pass absorbed the pickup into the first repeated syllable,
    // prefer the split only if both passes agree on the end of the line.
    const [first, next] = alternate;
    if (lines.length && next && repeat(lines[0]) === title && next.words === lines[0].words &&
        Math.abs(next.end - lines[0].end) < .35 && Math.abs(first.start - lines[0].start) < .25 &&
        next.start - first.start >= .4 && first.end <= next.start + .1 && first.words !== title)
        lines.splice(0, 1, first, next);
}

// Compare short stretches with the same boundaries. The decoder may break
// the same phrase into different numbers of lines in different passes.
function review(lines, alternate, additional, stem = false) {
    let index = 0;
    for (let i = 0; i < alternate.length; i++) {
        const row = alternate[i];
        while (index < lines.length && lines[index].end <= row.start + .22) index++;
        if (!lines[index] || lines[index].start >= row.end - .22) {
            // A new loop inside an instrumental break is not evidence of a
            // missing verse. Only use it if one of the original passes heard it.
            if (additional && alternate.slice(Math.max(0, i - 2), i + 3).filter(next =>
                next.words === row.words && Math.abs(next.start - row.start) < 12).length >= 3) continue;
            // A separator can also turn a quiet passage into filler. Do not
            // fill it with an unscored cue or a low-confidence isolated word.
            if (stem && (confidence([row]) ?? 0) < (row.words.includes(" ") ? .45 : .8)) continue;
            if (lines.slice(Math.max(0, index - 1), index + 1).some(line =>
                Math.abs(line.start - row.start) < .45 ||
                (line.words === row.words && Math.abs(line.start - row.start) < 2))) continue;
            lines.splice(index++, 0, row);
            continue;
        }
        if (Math.abs(lines[index].start - row.start) > .65) continue;
        let j = index, k = i;
        while (j < Math.min(lines.length, index + 4) && k < Math.min(alternate.length, i + 4)) {
            const delta = lines[j].end - alternate[k].end;
            if (delta < -.65) { j++; continue; }
            if (delta > .65) { k++; continue; }
            const current = lines.slice(index, j + 1), next = alternate.slice(i, k + 1);
            const a = current.map(line => line.words).join(" "), b = next.map(line => line.words).join(" ");
            const oldScore = confidence(current), newScore = confidence(next);
            // A mask can erase consonants and produce confident, unrelated
            // words. Require shared wording as well as matching time bounds.
            if (stem && (newScore < .7 || !b.split(" ").some(word => (" " + a + " ").includes(" " + word + " ")))) break;
            if (a !== b && b.length >= a.length * .7 && b.length <= a.length * 1.4 &&
                oldScore !== null && newScore !== null && newScore > oldScore + .07 &&
                (!index || row.start > lines[index - 1].start + .3) &&
                (!lines[j + 1] || next.at(-1).start < lines[j + 1].start - .3)) {
                lines.splice(index, current.length, ...next);
                index += next.length;
                i = k;
            }
            break;
        }
    }
}

function mergePasses(mix, voice, options, slow = [], large = [], isolated = []) {
    const main = phrases(mix, options), other = phrases(voice, options);
    // Prefer continuous, varied coverage. The track name may corroborate a
    // reading, but is never inserted into a line or used to invent a cue.
    const title = key(options.title);
    function score(rows) {
        const seen = new Set();
        let value = 0;
        for (const { words } of rows) {
            value += Math.min(words.length, 54) * (seen.has(words) ? .6 : 1);
            if (title.length >= 4 && (" " + words + " ").includes(" " + title + " "))
                value += Math.min(4, words.split(title).length - 1) * 12;
            seen.add(words);
        }
        return value;
    }
    const preferVoice = score(other) > score(main) * 1.025;
    const lines = preferVoice ? other : main;
    const alternate = preferVoice ? main : other;
    reconcileRefrain(lines, alternate, title);
    review(lines, alternate, false);
    review(lines, phrases(slow, options), true);
    review(lines, phrases(large, options), true);
    if (isolated.length) {
        const offset = options.vocalStart ?? options.offset;
        review(lines, phrases(isolated, { ...options, offset }), true, true);
    }
    if (lines.length < 2 || new Set(lines.map(row => row.words)).size < 2)
        return { error: "Не удалось уверенно разобрать вокал" };
    lines.sort((a, b) => a.start - b.start);
    return { provider: "Глубокий анализ", generated: true,
        lines: lines.map(({ start, text }) => ({ fromSec: Math.round(start * 1000) / 1000, text })) };
}

module.exports = { mergePasses };
