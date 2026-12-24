import { FILLER_WORD_KEYS, TRUE_FILLER_WORDS, DISCOURSE_MARKER_WORDS } from '../config';
import { builtInFillerKeyFor, STATIC_FILLER_VARIANTS } from './fillerVariants';

// Interfaces for our data structures
export interface FillerData {
    count: number;
    color: string;
}

export interface FillerCounts {
    [key: string]: FillerData;
}

interface FillerPatterns {
    [key: string]: RegExp;
}

interface WordConfidence {
    word: string;
    confidence: number;
}

interface FinalChunk {
    transcript: string;
}

export interface TranscriptStats {
    transcript: string;
    total_words: number;
    accuracy: number;
    duration: number;
}

const escapeVariant = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// #37: built from the one variant table the highlighter also reads (same `\b(...)\b` shape as before).
const STATIC_FILLER_PATTERNS: FillerPatterns = Object.fromEntries(
    Object.entries(STATIC_FILLER_VARIANTS).map(([key, variants]) => [key, new RegExp(`\\b(${variants.map(escapeVariant).join('|')})\\b`, 'gi')]),
);

// Cache for compiled user word regex patterns
const userWordRegexCache = new Map<string, RegExp>();

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The filler-data fill series, read from the token authority rather than hardcoded here.
 *
 * Pastel fills, deliberately a different series from the saturated `--brand-filler-series-*` used for word
 * TEXT: these sit behind content and those sit on it. The seven values are unchanged and now live once in
 * `index.css`. One of them also happened to duplicate the `--brand-money-on-ink` role value exactly, so the
 * literal read as a role copy to the token ratchet while meaning something unrelated here; going through a
 * named series removes that coincidence.
 */
const FILLER_WORD_COLORS: string[] = Array.from({ length: 7 }, (_, i) => `var(--brand-filler-fill-${i + 1})`);
let cachedPatterns: FillerPatterns | null = null;
let cachedUserWordsKey: string = '';

const countPatternMatches = (text: string, pattern: RegExp): number => {
    pattern.lastIndex = 0;
    const matches = text.match(pattern);
    pattern.lastIndex = 0;
    return matches?.length ?? 0;
};

export const createInitialFillerData = (userWords: string[] = []): FillerCounts => {
    const initial: FillerCounts = {
        total: { count: 0, color: '' }
    };
    const allFillerKeys: string[] = [...Object.values(FILLER_WORD_KEYS), ...userWords];
    allFillerKeys.forEach((key, index) => {
        initial[key] = {
            count: 0,
            color: FILLER_WORD_COLORS[index % FILLER_WORD_COLORS.length]
        };
    });
    return initial;
};

export const createFillerPatterns = (userWords: string[] = []): FillerPatterns => {
    const currentKey = userWords.join('|');

    // Memoization: Return cached patterns if user words haven't changed
    if (cachedPatterns && currentKey === cachedUserWordsKey) {
        return cachedPatterns;
    }

    const patterns: FillerPatterns = { ...STATIC_FILLER_PATTERNS };
    userWords.forEach((word) => {
        let regex = userWordRegexCache.get(word);
        if (!regex) {
            regex = new RegExp(`(?:^|\\W)(${escapeRegExp(word)})(?=$|\\W)`, 'gi');
            userWordRegexCache.set(word, regex);
        }
        patterns[word] = regex;
    });

    cachedPatterns = patterns;
    cachedUserWordsKey = currentKey;

    return patterns;
};

/**
 * Counts filler words with word-boundary REGEX only. There is NO NLP / context classification:
 * ambiguous words such as "so", "like", and "actually" are counted on every match, including
 * semantic/non-filler uses (e.g. conjunction "so", comparison "like"). Callers must treat the result
 * as a candidate count, not a context-aware filler judgement.
 */
const TRUE_FILLER_SET: ReadonlySet<string> = new Set(TRUE_FILLER_WORDS);
const DISCOURSE_SET: ReadonlySet<string> = new Set(DISCOURSE_MARKER_WORDS);

/**
 * #1324 finding 3 — THE single definition of which keys reach the headline `total`.
 *
 * Coaching gates on the TRUE filler tier (um/uh/ah) plus words the user explicitly chose to track.
 * Static discourse markers (so/like/actually/…) are legitimate speech, are still counted PER KEY for
 * overuse analysis, but must not inflate the coachable number — "So um I think" is one filler, not two,
 * and a purely discourse-marker utterance is zero, not three.
 *
 * A user word ALWAYS counts even if it collides with a built-in marker: the explicit choice wins.
 */
export const isCoachableFillerKey = (key: string, userWords: string[] = []): boolean => {
    if (key === 'total') return false;
    if (userWords.includes(key)) return true;      // explicit user choice overrides the marker tier
    if (DISCOURSE_SET.has(key)) return false;
    return TRUE_FILLER_SET.has(key) || !STATIC_FILLER_PATTERNS[key];
};

/** Recompute `total` from the coachable tier. The one place every producer must agree on. */
export const withCoachableTotal = (counts: FillerCounts, userWords: string[] = []): FillerCounts => {
    const total = Object.entries(counts).reduce(
        (sum, [key, data]) => (isCoachableFillerKey(key, userWords) ? sum + (data?.count ?? 0) : sum),
        0,
    );
    return { ...counts, total: { ...(counts.total ?? { color: '' }), count: total } };
};

export const countFillerWords = (text: string, userWords: string[] = []): FillerCounts => {
    const counts: FillerCounts = createInitialFillerData(userWords);
    const patterns: FillerPatterns = createFillerPatterns(userWords);

    // 1. Process unambiguous fillers and user words via Regex
    for (const key in patterns) {
        const pattern: RegExp = patterns[key];
        const count = countPatternMatches(text, pattern);
        if (count > 0) {
            counts[key].count = count;
        }
    }

    return withCoachableTotal(counts, userWords);
};

export const calculateTranscriptStats = (
    finalChunks: FinalChunk[],
    wordConfidences: WordConfidence[],
    interimTranscript: string = '',
    duration: number = 0
): TranscriptStats => {
    const finalTranscriptText: string = [...finalChunks.map(c => c.transcript), interimTranscript].join(' ').trim();
    const total_words = finalTranscriptText.split(/\s+/).filter(Boolean).length;

    const averageConfidence: number = wordConfidences.length > 0
        ? wordConfidences.reduce((sum, word) => sum + word.confidence, 0) / wordConfidences.length
        : 0;

    return {
        transcript: finalTranscriptText,
        total_words: total_words,
        accuracy: averageConfidence,
        duration: duration,
    };
};

export const limitArray = <T>(array: T[], maxLength: number): T[] => {
    return array.length > maxLength ? array.slice(-maxLength) : array;
};

/**
 * The person's own tracked words in a live per-word map: words they chose, unless the word is already in the filler count.
 * A word they chose that the app also tracks ("literally") is theirs; one they did not choose is not.
 */
export const ownWordCounts = (counts: FillerCounts | null | undefined, userWords: readonly string[]): Record<string, number> => Object.fromEntries(
    Object.entries(counts ?? {}).flatMap(([word, entry]) => {
        const count = entry?.count;
        const builtIn = builtInFillerKeyFor(word);
        const theirs = word !== 'total' && (builtIn === null || (userWords.includes(word) && !TRUE_FILLER_SET.has(builtIn)));
        return theirs && Number.isInteger(count) && count > 0 ? [[word, count]] : [];
    }),
);
