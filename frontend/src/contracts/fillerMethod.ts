/**
 * #1818: how a saved take's fillers were counted. One recording read by the plain decode and again with the filler pass can go from 4
 * fillers to 12 with no change in the speech, so filler movement is shown only between takes counted the same way.
 *
 * The saved mark is one content-free constant inside the take's existing measurements JSON (`pause_metrics`), one for each way of
 * counting (`FILLER_MARKS`), written only when that way produced the transcript that was saved. No mark = the older plain decode: every
 * older row, and a take whose saved text was not the finished decode. Any other value is unknown and compares with nothing.
 * It says nothing about pauses: a mark alone is never pause evidence (`pauseEvidence.ts` still needs every pause field).
 */
export const FILLER_PASS_KEY = 'fillerPass';
/**
 * How much of the work the time after Stop allowed decides the way, and each finds a different share of the fillers. So each is its own
 * method, and two takes are compared only when they were counted the same way.
 */
export const FILLER_MARKS = Object.freeze({
    /** Before 2026-12-30: overlapping windows, and the fillers a second decode agreed on. No longer written; kept takes carry it. */
    firstPass: 1,
    /** The take cut at its pauses, the fillers a second decode agreed on, then the gaps the model itself settled. */
    agreedAndSettled: 2,
    /** A take too long for the second decode: the settled gaps alone. */
    settledOnly: 3,
    /** The last step did not finish: the agreed fillers alone. */
    agreedOnly: 4,
    /** The take cut at its pauses, with no filler step completed. */
    pauseCutPlain: 5,
} as const);
export type FillerMark = (typeof FILLER_MARKS)[keyof typeof FILLER_MARKS];
/** What a take recorded now may be marked with. */
export type NewFillerMark = Exclude<FillerMark, 1>;
/** A finished transcript and how its fillers were found. */
export interface CountedTranscript { text: string; mark: NewFillerMark }
const KNOWN_MARKS: ReadonlySet<unknown> = new Set(Object.values(FILLER_MARKS));
export const isFillerMark = (value: unknown): value is FillerMark => KNOWN_MARKS.has(value);

export type FillerMethod = 'plain' | `mark-${FillerMark}`;

export function fillerMethodOf(savedMeasurements: unknown): FillerMethod | null {
    if (savedMeasurements === null || savedMeasurements === undefined) return 'plain';
    if (typeof savedMeasurements !== 'object' || Array.isArray(savedMeasurements)) return null;
    if (!Object.prototype.hasOwnProperty.call(savedMeasurements, FILLER_PASS_KEY)) return 'plain';
    const mark = (savedMeasurements as Record<string, unknown>)[FILLER_PASS_KEY];
    return isFillerMark(mark) ? `mark-${mark}` : null;
}

/** Both takes' fillers were counted the same known way. */
export function sameFillerMethod(a: unknown, b: unknown): boolean {
    const method = fillerMethodOf(a);
    return method !== null && method === fillerMethodOf(b);
}

/** Words only: before a save the app tidies capitals and punctuation ("today i" becomes "Today, I"), which changes no word. */
const wordsOf = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, ' ').trim();

/**
 * The text being saved is, word for word, the finished decode the mark describes. Stop can save a longer live preview instead
 * (`selectStopTranscript`), and one that only contains its words was not counted its way.
 */
export const savedFromFinalDecode = (savedText: string, finalDecodeText: string | null | undefined): boolean => {
    const produced = wordsOf(finalDecodeText ?? '');
    return produced !== '' && wordsOf(savedText) === produced;
};

export const FILLER_METHOD_DIFFERS_COPY = 'Fillers were counted in a different way in these two sessions, so they aren\u2019t compared.';
export const CLARITY_METHOD_LEFT_OUT_COPY = 'Sessions whose fillers were counted in a different way are left out.';
export const FILLERS_MIXED_METHODS_COPY = 'includes sessions counted in different ways';

/** Local evaluator only: what each filler step of one finished take gave, and its time. Never sent or saved. */
export interface PrivateFillerStages {
    /** The take cut at its pauses and decoded once. */
    plain: { text: string; ms: number };
    /** The second, hinted decode: the fillers both agree on. */
    secondListen: { text: string | null; ms: number } | null;
    /** The last step, on top of the ones before it. */
    gapCheck: { text: string | null; ms: number } | null;
    mark: NewFillerMark;
}
