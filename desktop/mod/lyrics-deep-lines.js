"use strict";

const { scripts } = require("./lyrics-scripts");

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

// A stuck decoder assigns very high probabilities to its own repeated
// syllables. Do this before coalescing rows or measuring text coverage.
function loop(words) {
    const parts = words.split(" ");
    if (/(\p{L})\1{8}/u.test(words)) return true;
    if (parts.length < 8) return false;
    const counts = new Map();
    for (const word of parts) counts.set(word, (counts.get(word) || 0) + 1);
    return counts.size <= 2 || Math.max(...counts.values()) >= parts.length * .75 ||
        (parts.length >= 12 && counts.size <= 3);
}

function phrases(rows, { offset, duration, failures }) {
    const lines = [];
    for (const row of rows) {
        const text = row.text?.replace(/\[[^\]]{0,60}\]/gu, "").replace(/\s+/g, " ").trim();
        const words = text && key(text);
        const start = offset + row.offsets?.from / 1000;
        const end = Math.min(duration, offset + row.offsets?.to / 1000);
        if (!words || text.length > 240 || credits.test(text) || !(start >= offset && start < duration && end >= start)) continue;
        if (loop(words) || text.includes("\uFFFD")) {
            if (end - start > 3) failures?.push({ start, end });
            continue;
        }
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
        const continuous = last && start - last.end < .3 && end - start < 16;
        lines.push({ text, words, tokens: row.tokens, offset, start: !continuous && end - start > span + 3 ? end - span : start, end });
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
function review(lines, alternate, additional, stem = false, primary) {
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
        if (primary && primary.test(row.words) !== primary.test(lines[index].words)) continue;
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

const seconds = t => Math.round(t * 1000) / 1000;

function timedLine(line, until) {
    const { text, offset, tokens = [] } = line;
    const cue = { fromSec: seconds(line.start), text };
    // Whisper outputs subwords. Count boundaries before trimming spaces,
    // using the decoded string for display (a UTF-8 character may span tokens).
    const groups = [];
    let boundary = false;
    for (const token of tokens) {
        if (!token.text || token.text.trim().startsWith("[")) continue;
        if (!token.text.trim()) { boundary = true; continue; }
        if (!groups.length || boundary || /^\s/.test(token.text)) groups.push({});
        const group = groups.at(-1);
        boundary = /\s$/.test(token.text);
        const from = token.offsets?.from, to = token.offsets?.to;
        if (from >= 0 && to >= from) {
            group.start ??= seconds(offset + from / 1000);
            group.end = seconds(offset + to / 1000);
        }
    }
    const parts = text.split(" ");
    if (parts.length !== groups.length) return cue;
    const words = [];
    for (const [i, group] of groups.entries()) {
        const fromSec = Math.max(words.at(-1)?.toSec ?? cue.fromSec, group.start);
        const limit = Math.min(seconds(until), seconds(line.end), groups[i + 1]?.start ?? Infinity);
        const toSec = group.end > fromSec ? Math.min(limit, group.end) : limit;
        if (!(toSec > fromSec)) return cue;
        words.push({ text: parts[i], fromSec, toSec });
    }
    return { ...cue, words };
}

function consensus(line, passes, disputes) {
    // At most one vote per pass, including the local recheck. Never match
    // by text alone, which would mix up choruses at different positions.
    const readings = [];
    for (const rows of passes) {
        const distance = row => Math.abs(row.start - line.start) + Math.abs(row.end - line.end);
        const match = rows.filter(row => Math.abs(row.start - line.start) <= .6 &&
            Math.abs(row.end - line.end) <= .6 && Math.min(line.end, row.end) - Math.max(line.start, row.start) > .25)
            .sort((a, b) => distance(a) - distance(b))[0];
        if (match) readings.push(match);
    }
    if (readings.length < 2 || readings.every(row => row.words === line.words)) return line;
    const parts = line.text.split(" ");
    const aligned = readings.filter(row => row.text.split(" ").length === parts.length);
    let uncertain = aligned.length < readings.length;
    const voted = parts.map((word, i) => {
        const groups = new Map();
        for (const row of aligned) {
            const text = row.text.split(" ")[i], k = key(text);
            if (!k) continue;
            const group = groups.get(k) || { text, count: 0, score: 0 };
            group.count++;
            group.score += confidence([row]) ?? .5;
            groups.set(k, group);
        }
        const best = [...groups.values()].sort((a, b) => b.count - a.count || b.score - a.score)[0];
        if (!best || best.count < 3 || best.count * 2 <= readings.length ||
            best.score / best.count < Math.max(.4, (confidence([line]) ?? .5) - .25)) {
            uncertain ||= groups.size > 1;
            return word;
        }
        return key(best.text) === key(word) ? word : best.text;
    });
    if (uncertain && line.end - line.start <= 8) disputes?.push({
        start: line.start, end: line.end, priority: readings.length - (confidence([line]) ?? .5),
    });
    return { ...line, text: voted.join(" ") };
}

const overlaps = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
const substantial = row => row.words.length >= 8 && row.end - row.start >= .6 && (confidence([row]) ?? .5) >= .45;

// Different scripts are a useful signal, but the same script can also
// contain several languages. Probe gaps and decoder loops independently.
function planSections(passes, base, primary, failures, options) {
    const candidates = [];
    const mixed = primary && passes.some(rows => rows.filter(row => substantial(row) &&
        !primary.test(row.words)).length >= 2) && passes.some(rows => rows.some(row =>
        substantial(row) && primary.test(row.words)));
    if (mixed && passes[3].length >= 2) base = 3;
    const anchor = passes[base];
    if (options.sections) {
        const rows = passes.flat().filter(substantial);
        for (const span of failures[base]) {
            candidates.push({ ...span, priority: 3 });
        }
        for (const row of rows) {
            const match = anchor.find(line => overlaps(row, line) > .5);
            if (!match || (mixed && primary.test(match.words) !== primary.test(row.words) &&
                !primary.test(row.words) && confidence([match]) < .75))
                candidates.push({ start: row.start, end: row.end, priority: match ? 1 : 2 });
        }
        // Even when every decoder stops at the switch, the separated
        // voice can still identify intervals worth decoding from scratch.
        for (const start of options.vocals || []) {
            if (!rows.some(row => row.end > start && row.start < start + 2))
                candidates.push({ start, end: start + 2, priority: 2 });
        }
        // Coalesce adjacent failures across passes. Keep each decoder
        // invocation within one Whisper context and cap the total work.
        const ranges = options.sections;
        for (const part of candidates.sort((a, b) => a.start - b.start)) {
            const last = ranges.at(-1);
            if (last && part.start <= last.end + 2) {
                last.end = Math.max(part.end, last.end);
                last.priority = Math.max(last.priority, part.priority);
            } else ranges.push(part);
        }
        const spans = ranges.splice(0);
        for (const span of spans) {
            if (span.end - span.start < 4) continue;
            const start = Math.max(options.offset, span.start - 1);
            const end = Math.min(options.duration, Math.max(start + 12, span.end + 1));
            const count = Math.ceil((end - start) / 28);
            const size = (end - start) / count;
            for (let i = 0; i < count; i++) {
                ranges.push({ start: start + size * i, end: start + size * (i + 1), priority: span.priority });
            }
        }
        ranges.sort((a, b) => b.priority - a.priority || b.end - b.start - (a.end - a.start));
    }
    return { mixed, anchor };
}

function votes(row, passes) {
    return passes.filter(rows => rows.some(other => overlaps(other, row) > .2 && other.words === row.words)).length;
}

function applySections(lines, sections, passes) {
    for (const section of sections) {
        const script = scripts[section.language];
        const local = phrases(section.rows, { offset: 0, duration: section.end })
            .filter(row => substantial(row) && (!script || script.test(row.words)));
        // Reject short guesses, credits and unrelated transliterations. A
        // local decode may repair a hole, but must not erase a good verse.
        const words = new Set(local.flatMap(row => row.words.split(" ")));
        if (local.length < 2 || words.size < 5 || confidence(local) < .65) continue;
        const nearby = passes.flat().filter(row => overlaps(row, section) > .4);
        const shared = new Set(nearby.flatMap(row => row.words.split(" ")).filter(w => w.length > 1 && words.has(w)));
        if (shared.size < 2 && (confidence(local) < .83 || words.size < 9)) continue;
        for (const row of local) {
            const matches = lines.filter(line => overlaps(row, line) > .22);
            if (matches.some(line => line.start < section.start - .4 || line.end > section.end + .4 ||
                (confidence([line]) >= .65 && votes(line, passes) >= 2))) continue;
            if (matches.length && (shared.size < 2 || matches.some(line =>
                (script?.test(line.words) && confidence([line]) >= confidence([row]) - .1) ||
                overlaps(row, line) < .6 * (line.end - line.start)))) continue;
            if (lines.some(line => !matches.includes(line) && Math.abs(row.start - line.start) < .4)) continue;
            for (const line of matches) lines.splice(lines.indexOf(line), 1);
            lines.push(row);
        }
    }
}

function mergePasses(mix, voice, options, slow = [], large = [], isolated = []) {
    const failures = [];
    const passes = [mix, voice, slow, large, isolated].map((rows, i) => {
        failures.push([]);
        const offset = i === 4 ? options.vocalStart ?? options.offset : options.offset;
        return phrases(rows, { offset, duration: options.duration, failures: failures[i] });
    });
    const [main, other] = passes;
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
    let lines = preferVoice ? other : main;
    const alternate = preferVoice ? main : other;
    reconcileRefrain(lines, alternate, title);
    const primary = scripts[options.language];
    const { mixed, anchor } = planSections(passes, preferVoice ? 1 : 0, primary, failures, options);
    // A long romanisation often beats the original alphabet on character
    // count alone. Use Large's multilingual segmentation where available,
    // then fill each hole from the other readings at that same time.
    const useLarge = anchor === passes[3];
    lines = anchor.slice();
    if (mixed) {
        // At a switch two independent decoders can agree on the new
        // words even when the anchor is still forcing the old alphabet.
        for (const row of passes.flat()) {
            if (!substantial(row) || votes(row, passes) < 2) continue;
            const index = lines.findIndex(line => Math.abs(line.start - row.start) < .7 &&
                Math.abs(line.end - row.end) < .7 && primary.test(line.words) !== primary.test(row.words));
            if (index < 0 || votes(lines[index], passes) >= 2) continue;
            // A confident native spelling takes priority over its repeated
            // transliteration. A low-scoring forced reading does not.
            if (primary.test(lines[index].words) && confidence([lines[index]]) >= .78) continue;
            lines[index] = row;
        }
    }
    if (useLarge) review(lines, preferVoice ? other : main, false, false, primary);
    const guard = mixed ? primary : null;
    review(lines, alternate, false, false, guard);
    review(lines, passes[2], true, false, guard);
    if (!useLarge) review(lines, passes[3], true, false, guard);
    review(lines, passes[4], true, true, guard);
    if (options.local?.length) applySections(lines, options.local, passes);
    if (options.reviewRows?.length) passes.push(phrases(options.reviewRows, { ...options, offset: 0 }));
    if (lines.length < 2 || new Set(lines.map(row => row.words)).size < 2)
        return { error: "Не удалось уверенно разобрать вокал" };
    lines.sort((a, b) => a.start - b.start);
    return { provider: "Глубокий анализ", generated: true,
        lines: lines.map((line, i) => timedLine(consensus(line, passes, options.disputes), lines[i + 1]?.start ?? options.duration)) };
}

module.exports = { mergePasses };
