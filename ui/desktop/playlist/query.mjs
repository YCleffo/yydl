// Build keys once per track. Keep the original labels and playback IDs intact.
const en = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const ru = "йцукенгшщзхъфывапролджэячсмитьбю";
const keys = new Map([...(en + ru)].map((c, i) => [c, (ru + en)[i]]));
const letters = "a b v g d e zh z i y k l m n o p r s t u f kh ts ch sh shch  y  e yu ya i yi ye g".split(" ");
const roman = Object.fromEntries([..."абвгдежзийклмнопрстуфхцчшщъыьэюяіїєґ"].map((c, i) => [c, letters[i]]));

export function fold(value) {
    return String(value || "").toLowerCase().normalize("NFKC").replace(/ё/g, "е")
        .replace(/\p{Script=Latin}/gu, c => c.normalize("NFD")[0])
        .replace(/['’ʼ\x60]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
}

function forms(text) {
    const latin = text.replace(/[а-яіїєґ]/g, c => roman[c] ?? c);
    const ascii = /[^\x00-\x7f]/.test(latin) ? fold(globalThis.appYaReading?.ascii?.(latin) || latin) : latin;
    return [...new Set([text, ascii.replace(/kh/g, "h").replace(/y/g, "i")])].filter(Boolean);
}

export function makeRecord(track) {
    const artists = (track.artists || []).map(a => a.name).join(" ");
    const album = (track.albums || []).map(a => a.title).join(" ");
    const title = [track.title, track.version].filter(Boolean).join(" ");
    const fields = [track.title, title, artists, album, title + " " + artists, artists + " " + title].map(fold);
    const aliases = forms((fields[4] + " " + fields[3]).trim());
    return { track, fields, aliases, words: [...new Set(aliases.flatMap(s => s.split(" ")))] };
}

// One missing, extra, exchanged or mistyped character, also for word prefixes.
function nearWord(term, word) {
    if (word.length < term.length - 1) return false;
    let i = 0;
    while (i < term.length && term[i] === word[i]) i++;
    const rest = term.slice(i + 1);
    return word.startsWith(rest, i) || word.startsWith(rest, i + 1) ||
        word.startsWith(term.slice(i), i + 1) ||
        (term[i] === word[i + 1] && term[i + 1] === word[i] && word.startsWith(term.slice(i + 2), i + 2));
}

export function compileQuery(input) {
    const raw = input.toLowerCase().trim().slice(0, 160);
    const phrase = fold(raw);
    if (!phrase) return null;
    // Treat each word separately for mixed artist/title keyboard layouts.
    const terms = raw.split(/\s+/).flatMap(part => {
        const plain = fold(part);
        if (!plain) return [];
        const switched = fold([...part].map(c => keys.get(c) || c).join(""));
        return plain.split(" ").map(term => ({
            term, alternatives: [...new Set([...forms(term), ...(term === plain && switched ? forms(switched) : [])])],
        }));
    });
    return { phrase, terms };
}

export function score(record, query) {
    if (!query) return 0;
    const { fields, words, aliases } = record;
    const index = fields.indexOf(query.phrase);
    if (index !== -1) return [1000, 990, 950, 800, 980, 980][index];
    let total = 0;
    for (const { term, alternatives } of query.terms) {
        let best = 0;
        for (const value of alternatives) {
            const bonus = value === term ? 8 : 0;
            if (words.includes(value)) best = Math.max(best, 70 + bonus);
            else if (words.some(w => w.startsWith(value))) best = Math.max(best, 56 + bonus);
            else if (value.length >= 2 && aliases.some(s => s.includes(value))) best = Math.max(best, 40 + bonus);
        }
        if (!best && term.length >= 4 && words.some(w => nearWord(term, w))) best = 15;
        if (!best) return -1;
        total += best;
    }
    const bonus = fields[1].startsWith(query.phrase) ? 95 :
        fields[1].includes(query.phrase) ? 75 : fields[2].includes(query.phrase) ? 52 : 0;
    return total / query.terms.length + bonus;
}
