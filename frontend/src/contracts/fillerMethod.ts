/**
 * #1818: how a saved take's fillers were counted. One recording read by the plain decode and again with the filler pass can go from 4
 * fillers to 12 with no change in the speech, so filler movement is shown only between takes counted the same way.
 *
 * The saved mark is one content-free constant inside the take's existing measurements JSON (`pause_metrics`), written only when a
 * complete filler pass produced the transcript that was saved. No mark = the plain decode: every older row, and every take whose
 * pass failed, ran out of time or was not the saved text. Any other value is unknown and compares with nothing.
 * It says nothing about pauses: a mark alone is never pause evidence (`pauseEvidence.ts` still needs every pause field).
 */
export const FILLER_PASS_KEY = 'fillerPass';
/** 2: the take is cut at its pauses and the model settles the remaining gaps. It finds more fillers than 1, so the two aren't compared. */
export const FILLER_PASS_VERSION = 2;

export type FillerMethod = 'plain' | 'filler-pass-1' | 'filler-pass-2';

export function fillerMethodOf(savedMeasurements: unknown): FillerMethod | null {
    if (savedMeasurements === null || savedMeasurements === undefined) return 'plain';
    if (typeof savedMeasurements !== 'object' || Array.isArray(savedMeasurements)) return null;
    if (!Object.prototype.hasOwnProperty.call(savedMeasurements, FILLER_PASS_KEY)) return 'plain';
    const mark = (savedMeasurements as Record<string, unknown>)[FILLER_PASS_KEY];
    return mark === 1 ? 'filler-pass-1' : mark === FILLER_PASS_VERSION ? 'filler-pass-2' : null;
}

/** Both takes' fillers were counted the same known way. */
export function sameFillerMethod(a: unknown, b: unknown): boolean {
    const method = fillerMethodOf(a);
    return method !== null && method === fillerMethodOf(b);
}

/** Words only: before a save the app tidies capitals and punctuation ("today i" becomes "Today, I"), which changes no word. */
const wordsOf = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, ' ').trim();

/**
 * The text being saved is, word for word, the one a complete filler pass produced. Stop can save a longer live preview instead
 * (`selectStopTranscript`), and one that only contains the pass's words was not counted the pass's way.
 */
export const savedFromFillerPass = (savedText: string, fillerPassText: string | null | undefined): boolean => {
    const produced = wordsOf(fillerPassText ?? '');
    return produced !== '' && wordsOf(savedText) === produced;
};

export const FILLER_METHOD_DIFFERS_COPY = 'Fillers were counted in a different way in these two sessions, so they aren\u2019t compared.';
export const CLARITY_METHOD_LEFT_OUT_COPY = 'Sessions whose fillers were counted in a different way are left out.';
export const FILLERS_MIXED_METHODS_COPY = 'includes sessions counted in two different ways';
