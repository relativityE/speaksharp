/**
 * #13/#15/#16 (PO 2026-12-23, item 7) — the meaning check of THIS take, on THIS device, in memory only.
 *
 * This holds the result of a meaning model that actually finished on this exact take, for the review right after Stop. It is
 * never saved or sent, never merged into the saved rows, and shown under its own label (`LOCAL_MEANING_LABEL`,
 * focusMeaningReview.ts). The saved rows separately record which check decided each point, for a reopened take.
 *
 * It is bound to the saved session, the person, their login, the ordered point set and the exact final words. A reader
 * that differs in any of these gets null. A new take, an identity change, expiry (no readable words) and a reload clear it.
 * A late re-check must present the generation it started from, so work that finishes after a clear can never publish.
 */
import { authEpoch, currentOwnerId, subscribeToIdentityChange } from '@/services/loginSessionLog';
import { judgedClauses } from './meaning/meaningCoverage';
import { splitAtPauses, type SpokenPauses } from './meaning/spokenPauses';
import type { CoverageEngine, MeaningFallbackReason, TranscriptSegment } from './objectiveCoverage';
import { textFingerprint } from './textFingerprint';

export type LocalMeaningStatus = 'covered' | 'partial' | 'missing';
export interface LocalMeaningPoint { readonly id: string; readonly label: string; readonly status: LocalMeaningStatus }

export interface LocalMeaningEvaluation {
    readonly sessionId: string;
    readonly ownerId: string;
    readonly epoch: number;
    readonly points: readonly LocalMeaningPoint[];
    /** Identity of the final words, not the words: nothing here can recreate an expired transcript. */
    readonly transcriptKey: string;
}

const STATUSES: ReadonlySet<string> = new Set(['covered', 'partial', 'missing']);

/** This tab finished this take, for this person and login, with these points. Says nothing about which points were made. */
export interface TakeWitness { readonly sessionId: string; readonly ownerId: string; readonly epoch: number; readonly pointsKey: string;
    /** Where the speaker paused (numbers only), so a late re-check reads the take the way the check at Stop does. */
    readonly pauses?: SpokenPauses }
const pointsKeyOf = (points: readonly { id: string; label: string }[]): string => JSON.stringify(points.map(({ id, label }) => [id, label]));

let current: LocalMeaningEvaluation | null = null;
let witness: TakeWitness | null = null;
let generation = 0;
const listeners = new Set<() => void>();
const notify = (): void => { listeners.forEach((listener) => listener()); };

/**
 * What the meaning check actually judged: the exact words and punctuation (line breaks aside), and its own list of clauses, by
 * its own splitting rules and nothing looser, since punctuation, apostrophes and hyphens can change the meaning. The same
 * words split in other places are other clauses, so another identity. When the text on screen would be read differently,
 * the result is not used for it and the take gets a fresh check of that text (`useTakeMeaning`).
 */
export function transcriptIdentity(text: string | readonly TranscriptSegment[] | null | undefined): string | null {
    const segments = typeof text === 'string' ? [{ text, startSec: 0 }] : [...(text ?? [])];
    const clauses = judgedClauses(segments);
    if (clauses.length === 0) return null;
    const exact = segments.map((segment) => segment.text).join(' ').trim().replace(/\s+/g, ' ');
    return `${textFingerprint(exact)}|${textFingerprint(JSON.stringify(clauses))}`;
}

/**
 * Did the meaning model itself judge these words? Not when keywords decided, or stood in for it, and not for a take with no words
 * to judge: the rules call every point missing without asking the model. The page after Stop and the saved result both ask this.
 */
export function judgedByMeaning(
    check: { engine?: CoverageEngine; engineFallback?: MeaningFallbackReason }, segments: readonly TranscriptSegment[],
): boolean {
    return check.engine === 'nli' && check.engineFallback === undefined && transcriptIdentity(segments) !== null;
}

/** Take this BEFORE starting a check and hand it to `publishLocalMeaning`. */
export function localMeaningGeneration(): number { return generation; }

export function clearLocalMeaning(): void {
    generation += 1;
    if (current === null && witness === null) return;
    current = null;
    witness = null;
    notify();
}

/**
 * The take whose results this tab just finished, whatever decided them. Only this lets a late re-check run: a reopened,
 * recovered or reloaded take has none, however well its saved row matches. Cleared with the result.
 */
export function witnessFinishedTake(input: {
    startedAtGeneration: number; sessionId: string; ownerId: string | null; epoch: number; points: readonly { id: string; label: string }[];
    pauses?: SpokenPauses;
}): boolean {
    if (input.startedAtGeneration !== generation || !input.sessionId || input.ownerId === null || input.ownerId !== currentOwnerId()
        || input.epoch !== authEpoch() || input.points.length === 0) return false;
    witness = Object.freeze({ sessionId: input.sessionId, ownerId: input.ownerId, epoch: input.epoch, pointsKey: pointsKeyOf(input.points),
        ...(input.pauses ? { pauses: input.pauses } : {}) });
    notify();
    return true;
}

export function isWitnessedTake(taken: TakeWitness | null, view: {
    sessionId: string | null; ownerId: string | null; points: readonly { id: string; label: string }[] | null;
}): boolean {
    return taken !== null && view.points !== null && taken.sessionId === view.sessionId && taken.ownerId === view.ownerId
        && taken.ownerId === currentOwnerId() && taken.epoch === authEpoch() && taken.pointsKey === pointsKeyOf(view.points);
}

export function takeWitnessSnapshot(): TakeWitness | null { return witness; }

export function publishLocalMeaning(input: {
    startedAtGeneration: number;
    sessionId: string;
    ownerId: string | null;
    epoch: number;
    /** The exact input the check was given, split the way it was judged. */
    judged: string | readonly TranscriptSegment[];
    engine: CoverageEngine | undefined;
    fallbackReason: MeaningFallbackReason | undefined;
    points: readonly { id: string; label: string; status: string }[];
}): boolean {
    const transcriptKey = transcriptIdentity(input.judged);
    const owned = input.ownerId !== null && input.ownerId === currentOwnerId() && input.epoch === authEpoch();
    if (input.startedAtGeneration !== generation || !owned || !input.sessionId || transcriptKey === null
        || input.engine !== 'nli' || input.fallbackReason !== undefined
        || input.points.length === 0 || !input.points.every((p) => STATUSES.has(p.status))) return false;
    current = Object.freeze({
        sessionId: input.sessionId, ownerId: input.ownerId as string, epoch: input.epoch, transcriptKey,
        points: Object.freeze(input.points.map(({ id, label, status }) => Object.freeze({ id, label, status: status as LocalMeaningStatus }))),
    });
    notify();
    return true;
}

/** The evaluation, only when every part of its identity still matches what is on screen; otherwise null. */
export function selectLocalMeaning(evaluation: LocalMeaningEvaluation | null, view: {
    sessionId: string | null | undefined;
    ownerId: string | null | undefined;
    /** The point set the review shows, in order. */
    points: readonly { id: string; label: string }[] | null | undefined;
    /** The words this person may read right now; null once they expired, were not kept, or could not be loaded. */
    transcript: string | null | undefined;
}): LocalMeaningEvaluation | null {
    if (!evaluation || !view.sessionId || !view.ownerId || !view.points) return null;
    const samePoints = view.points.length === evaluation.points.length
        && view.points.every((p, i) => p.id === evaluation.points[i].id && p.label === evaluation.points[i].label);
    // Read the text on screen the way this take is read now: a result for the same words split in other places is not its result.
    const pauses = witness?.sessionId === evaluation.sessionId ? witness.pauses : undefined;
    const asRead = view.transcript ? splitAtPauses([{ text: view.transcript, startSec: 0, pauses }]) : null;
    return evaluation.sessionId === view.sessionId && evaluation.ownerId === view.ownerId
        && evaluation.ownerId === currentOwnerId() && evaluation.epoch === authEpoch()
        && samePoints && transcriptIdentity(asRead) === evaluation.transcriptKey ? evaluation : null;
}

export function localMeaningSnapshot(): LocalMeaningEvaluation | null { return current; }

export function subscribeToLocalMeaning(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

subscribeToIdentityChange(clearLocalMeaning);
