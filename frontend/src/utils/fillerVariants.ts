import { FILLER_WORD_KEYS } from '../config';

/**
 * PO 2026-12-23 (#37): THE one table of how each built-in filler can be spelled in a transcript. The counter
 * (`fillerWordUtils`), the transcript highlighter (`highlightUtils`) and the counting-tier check (`fillerTiers`)
 * all read it, so a word the count includes is the word the transcript highlights and the waveform marks — "er"
 * and "umm" used to count as uh/um while staying unhighlighted.
 */
export const STATIC_FILLER_VARIANTS: Readonly<Record<string, readonly string[]>> = {
    [FILLER_WORD_KEYS.UM]: ['um', 'umm', 'ummm', 'uhm'],
    [FILLER_WORD_KEYS.UH]: ['uh', 'uhh', 'uhhh', 'er', 'err', 'erh'],
    [FILLER_WORD_KEYS.AH]: ['ah', 'ahm', 'ahhh'],
    [FILLER_WORD_KEYS.LIKE]: ['like'],
    [FILLER_WORD_KEYS.YOU_KNOW]: ['you know', "y'know", 'ya know'],
    [FILLER_WORD_KEYS.SO]: ['so'],
    [FILLER_WORD_KEYS.OH]: ['oh', 'ooh', 'ohh'],
    [FILLER_WORD_KEYS.I_MEAN]: ['i mean'],
    [FILLER_WORD_KEYS.KIND_OF]: ['kind of', 'kinda'],
    [FILLER_WORD_KEYS.SORT_OF]: ['sort of', 'sorta'],
    [FILLER_WORD_KEYS.ACTUALLY]: ['actually'],
    [FILLER_WORD_KEYS.BASICALLY]: ['basically'],
    [FILLER_WORD_KEYS.LITERALLY]: ['literally'],
};

const VARIANT_TO_KEY: ReadonlyMap<string, string> = new Map(
    Object.entries(STATIC_FILLER_VARIANTS).flatMap(([key, variants]) => variants.map((v) => [v, key] as const)),
);

const normalizeVariant = (text: string): string => text.toLowerCase().replace(/[_\s]+/g, ' ').trim();

/** The built-in filler key a transcript spelling belongs to ("Umm" → um, "er" → uh), or null. */
export const builtInFillerKeyFor = (text: string): string | null => VARIANT_TO_KEY.get(normalizeVariant(text)) ?? null;
