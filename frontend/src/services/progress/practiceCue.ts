/**
 * PO 2026-12-23 (item 7), scope agreed with review — the practice cue: when a Focus review names the points its meaning check
 * missed and the person presses Practice again there, the next recording shows that same sentence.
 *
 * It repeats an on-device suggestion. It is not a saved target and no improvement is measured from it: nothing here is stored,
 * sent, or linked to an attempt. It exists only from that press to the end of the ONE recording it starts, for the same person,
 * login and point set. The press gets its own token, and only the start carrying that token can take the cue: any other
 * accepted recording ends it, as do a failed or cancelled start, an identity change and a reload.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { authEpoch, currentOwnerId, subscribeToIdentityChange } from '@/services/loginSessionLog';
import { localMeaningSnapshot, type LocalMeaningEvaluation } from '@/services/objective/localMeaningEvaluation';
import { focusMeaningReview } from '@/services/review/focusMeaningReview';
import { savedNextActionCopy } from '@/services/review/savedNextAction';

export interface CueBrief { projectId: string; briefId: string; points?: readonly string[] }
interface PracticeCue {
    /** The press this belongs to. In memory only. */
    readonly token: string;
    /** The reviewed take and the exact check (its points and what it read) the sentence came from. */
    readonly source: LocalMeaningEvaluation;
    readonly projectId: string;
    readonly briefId: string;
    readonly instruction: string;
    /** Null from the press until the recording it asked for is accepted. */
    readonly recordingId: string | null;
}

let cue: PracticeCue | null = null;
let presses = 0;
const listeners = new Set<() => void>();
const set = (next: PracticeCue | null): void => {
    if (cue === next) return;
    cue = next;
    listeners.forEach((listener) => listener());
};
const owned = (value: PracticeCue): boolean => value.source.ownerId === currentOwnerId() && value.source.epoch === authEpoch();
const sameSet = (source: LocalMeaningEvaluation, brief: CueBrief | null | undefined): boolean => Boolean(brief?.points)
    && JSON.stringify(brief?.points) === JSON.stringify(source.points.map((p) => p.label));

/** Practice again, pressed on the review that shows this evaluation's action. The returned token goes with the start it makes. */
export function armPracticeCue(source: LocalMeaningEvaluation | null, brief: CueBrief | null): string | null {
    set(null);
    if (!source || !brief || source !== localMeaningSnapshot() || !sameSet(source, brief)) return null;
    const { action } = focusMeaningReview(source);
    if (!action) return null;
    presses += 1;
    const armed: PracticeCue = {
        token: `practice-again-${presses}`, source, projectId: brief.projectId, briefId: brief.briefId, instruction: savedNextActionCopy(action).title, recordingId: null,
    };
    if (!owned(armed)) return null;
    set(armed);
    return armed.token;
}

/** The press settled. If its recording was never accepted, its cue goes with it; a newer press keeps its own. */
export function dropUnusedPracticeCue(token: string | null): void { if (cue?.recordingId === null && cue.token === token) set(null); }

/** A recording was accepted: it takes the waiting cue only if its own start carried that press, and ends any other. */
export function acceptPracticeCue(recordingId: string, brief: CueBrief | null | undefined, token: string | undefined): void {
    const waiting = cue;
    set(waiting && waiting.recordingId === null && waiting.token === token && owned(waiting) && brief?.projectId === waiting.projectId
        && brief.briefId === waiting.briefId && sameSet(waiting.source, brief) ? { ...waiting, recordingId } : null);
}

export function clearPracticeCue(): void { set(null); }
export function practiceCueSnapshot(): PracticeCue | null { return cue; }
subscribeToIdentityChange(clearPracticeCue);

/** The sentence to show while the recording it was accepted for runs; null otherwise. */
export function usePracticeCue(ownerId: string | null, brief: CueBrief | null, isListening: boolean): string | null {
    const current = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, practiceCueSnapshot, () => null);
    const wasListening = useRef(false);
    useEffect(() => {
        if (wasListening.current && !isListening) clearPracticeCue(); // Used once: over when its recording ends.
        wasListening.current = isListening;
    }, [isListening]);
    return isListening && current && current.recordingId !== null && owned(current) && ownerId === current.source.ownerId
        && brief?.projectId === current.projectId && brief.briefId === current.briefId ? current.instruction : null;
}
