/**
 * #1818: Whisper base.en writes clean text, so it leaves out most spoken "um", "uh" and "ah". Decoding the same audio again with a
 * prompt full of fillers makes it write them, but that decode alone is unsafe: it can drop ordinary words or repeat a phrase.
 *
 * So the hinted text is never shown. The ordinary transcript is kept word for word, and one filler is added in a gap only where the
 * two ordinary words on EACH side of it agree in both texts (the start and the end of the recording count as agreement).
 * Where a repeated phrase leaves more than one place it could belong, it is not added.
 */
export const CANONICAL: Readonly<Record<string, 'um' | 'uh' | 'ah'>> = {
    um: 'um', umm: 'um', uhm: 'um', uh: 'uh', uhh: 'uh', ah: 'ah', ahh: 'ah',
};
/** Ordinary words that must agree on each side of a hinted filler. */
export const HINT_CONTEXT_WORDS = 2;
/** A longer text is left as it is: the comparison is (words × words), and no 10-minute take reaches this. */
const MAX_WORDS = 4_000;

type Token = { word: string; start: number };

function tokens(text: string): Token[] {
    // Bracketed tags ("[BLANK_AUDIO]") are not words; blank them in place so offsets still match the original text.
    const plain = text.replace(/\[[^\]]*\]/g, (tag) => ' '.repeat(tag.length)).replace(/’/g, "'").toLowerCase();
    return [...plain.matchAll(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu)].map((m) => ({ word: m[0], start: m.index }));
}

/** Ordinary words, and for each filler the number of ordinary words before it (its gap). */
function split(all: Token[]): { words: Token[]; fillers: Array<{ gap: number; word: 'um' | 'uh' | 'ah' }> } {
    const words: Token[] = [];
    const fillers: Array<{ gap: number; word: 'um' | 'uh' | 'ah' }> = [];
    for (const t of all) {
        const filler = Object.prototype.hasOwnProperty.call(CANONICAL, t.word) ? CANONICAL[t.word] : undefined;
        if (filler) fillers.push({ gap: words.length, word: filler }); else words.push(t);
    }
    return { words, fillers };
}

/**
 * For each hinted word, the one ordinary-transcript word it can be, or -1. Every best alignment (longest common subsequence) counts:
 * when a phrase was said twice and the hinted decode has it once, its words could be either one, so they are neither.
 */
function align(kept: Token[], hinted: Token[]): Int32Array {
    const n = kept.length;
    const m = hinted.length;
    const width = m + 1;
    const same = (i: number, j: number) => kept[i].word === hinted[j].word;
    // Longest common run of words in the first i and j words, and in the words from i and j on.
    const before = new Uint16Array((n + 1) * width);
    const after = new Uint16Array((n + 1) * width);
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
        before[i * width + j] = same(i - 1, j - 1) ? before[(i - 1) * width + j - 1] + 1 : Math.max(before[(i - 1) * width + j], before[i * width + j - 1]);
    }
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        after[i * width + j] = same(i, j) ? after[(i + 1) * width + j + 1] + 1 : Math.max(after[(i + 1) * width + j], after[i * width + j + 1]);
    }
    const map = new Int32Array(m).fill(-1);
    for (let j = 0; j < m; j++) for (let i = 0, found = 0; i < n; i++) {
        if (!same(i, j) || before[i * width + j] + 1 + after[(i + 1) * width + j + 1] !== after[0]) continue;
        found += 1;
        map[j] = found === 1 ? i : -1;
    }
    return map;
}

export function mergeHintedFillers(transcript: string, hintedText: string): { text: string; added: number } {
    const kept = split(tokens(transcript));
    const hinted = split(tokens(hintedText));
    const unchanged = { text: transcript, added: 0 };
    if (kept.words.length === 0 || hinted.fillers.length === 0) return unchanged;
    if (kept.words.length > MAX_WORDS || hinted.words.length > MAX_WORDS) return unchanged;
    const map = align(kept.words, hinted.words);
    const taken = new Set(kept.fillers.map((f) => f.gap));
    const add: Array<{ gap: number; word: string }> = [];
    for (const { gap, word } of hinted.fillers) {
        // The gap in the kept text this filler falls in, from the word after it, else the word before it.
        const at = gap < map.length && map[gap] >= 0 ? map[gap] : gap > 0 && map[gap - 1] >= 0 ? map[gap - 1] + 1 : -1;
        if (at < 0 || taken.has(at)) continue;
        let agrees = true;
        for (let k = 0; k < HINT_CONTEXT_WORDS && agrees; k++) {
            const before = gap - 1 - k < 0 ? at - 1 - k < 0 : map[gap - 1 - k] === at - 1 - k;
            const after = gap + k >= hinted.words.length ? at + k >= kept.words.length : map[gap + k] === at + k;
            agrees = before && after;
        }
        if (!agrees) continue;
        taken.add(at);
        add.push({ gap: at, word });
    }
    let text = transcript;
    // From the end, so earlier offsets stay valid. Only text is inserted; nothing kept is changed.
    for (const { gap, word } of add.sort((a, b) => b.gap - a.gap)) {
        if (gap >= kept.words.length) {
            const last = kept.words[kept.words.length - 1];
            const end = last.start + last.word.length;
            const stop = /^[^\s[]*/.exec(text.slice(end))![0].length;
            const own = /[.!?]/.test(text.slice(end, end + stop)) ? word[0].toUpperCase() + word.slice(1) : word;
            text = `${text.slice(0, end + stop)} ${own}.${text.slice(end + stop)}`;
            continue;
        }
        // Keep an opening quote or bracket with its own word.
        let start = kept.words[gap].start;
        while (start > 0 && /[^\s\]]/.test(text[start - 1])) start -= 1;
        const opensSentence = /(?:^\s*|[.!?]["'”’)]*\s*|\]\s*)$/.test(text.slice(0, start));
        text = `${text.slice(0, start)}${opensSentence ? word[0].toUpperCase() + word.slice(1) : word}, ${text.slice(start)}`;
    }
    return { text, added: add.length };
}
