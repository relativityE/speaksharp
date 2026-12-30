/**
 * Where the speaker paused, found again in the finished transcript, for the meaning check after Stop only.
 *
 * The finished transcript is one block, and the speech model sometimes writes several sentences with no full stop between
 * them. The meaning check then reads them as one long sentence and can miss a point that was plainly made. While recording,
 * each live piece says whether it ended in a pause. Those places are looked up in the finished words. The finished words
 * themselves never change, and live text is never a source of words: it is only used to find a place.
 *
 * A place counts only when the words around it occur exactly once in the finished transcript, in the order they were spoken,
 * and the finished transcript itself starts a new capitalized word there. A piece that can't be found that way is skipped. If
 * the places come out in a different order, none is used, and the check reads the transcript as it did before.
 */
import type { TranscriptSegment } from '../objectiveCoverage';

export interface LivePiece {
    text: string;
    /** Seconds of the take heard by the end of this piece. */
    heardSeconds: number;
    endedAtPause: boolean;
}

/** Numbers only, so it may outlive the words: nothing here can recreate a transcript. */
export interface SpokenPauses {
    /** How many words the finished transcript had. Any other text has other places. */
    readonly words: number;
    /** `word`: the first word after the pause. `seconds`: about when it was spoken (the end of the piece before it). */
    readonly at: readonly { readonly word: number; readonly seconds: number }[];
}

/** A transcript segment that may know where the speaker paused in it. */
export interface PausedSegment extends TranscriptSegment { pauses?: SpokenPauses }

const ANCHOR = 3;
const wordsOf = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean);
const plain = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const startsCapital = (word: string): boolean => /^[^\p{L}\p{N}]*\p{Lu}/u.test(word);

/** Where `sought` starts in `words`, only when it occurs exactly once. */
function onlyPlace(words: readonly string[], sought: readonly string[]): number | null {
    let found: number | null = null;
    for (let at = 0; at + sought.length <= words.length; at += 1) {
        if (!sought.every((word, i) => words[at + i] === word)) continue;
        if (found !== null) return null;
        found = at;
    }
    return found;
}

export function findSpokenPauses(finished: string, pieces: readonly LivePiece[]): SpokenPauses | undefined {
    const written = wordsOf(finished);
    const words = written.map(plain);
    const at: { word: number; seconds: number }[] = [];
    let lastWord = 0;
    let lastSeconds = 0;
    for (let i = 0; i < pieces.length - 1; i += 1) {
        const { text, heardSeconds, endedAtPause } = pieces[i];
        if (!endedAtPause) continue;
        const before = wordsOf(text).map(plain).filter(Boolean).slice(-ANCHOR);
        const after = wordsOf(pieces[i + 1].text).map(plain).filter(Boolean).slice(0, ANCHOR);
        // Words on both sides together, or the end of the piece alone when the words after it were heard differently.
        const across = before.length > 0 && before.length + after.length > ANCHOR ? onlyPlace(words, [...before, ...after]) : null;
        const alone = across === null && before.length === ANCHOR ? onlyPlace(words, before) : null;
        const place = across ?? alone;
        if (place === null) continue;
        const word = place + before.length;
        if (word >= words.length) continue;
        if (word <= lastWord || !Number.isFinite(heardSeconds) || heardSeconds < lastSeconds) return undefined;
        lastWord = word;
        lastSeconds = heardSeconds;
        if (startsCapital(written[word])) at.push({ word, seconds: heardSeconds });
    }
    return at.length > 0 ? { words: words.length, at } : undefined;
}

/** What the meaning check reads: the same words in the same order, one part for each stretch between pauses. */
export function splitAtPauses(segments: readonly PausedSegment[]): TranscriptSegment[] {
    return segments.flatMap(({ pauses, ...segment }) => {
        const words = wordsOf(segment.text);
        if (!pauses || pauses.words !== words.length) return [segment];
        const starts = [{ word: 0, seconds: 0 }, ...pauses.at];
        return starts.map(({ word, seconds }, i) => ({ text: words.slice(word, starts[i + 1]?.word).join(' '), startSec: seconds }));
    });
}
