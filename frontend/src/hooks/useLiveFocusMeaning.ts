/**
 * #12 (PO 2026-12-23): Focus Points light up by MEANING while the user speaks, with the same model and rules as the saved
 * result. Keywords remain only as a fallback, and the page labels them as one.
 *
 * One pass runs at a time over the words on screen; words that arrive meanwhile are picked up by the next pass. Answers are
 * remembered for the take, so a pass only asks about text it has not judged yet, and a point once fully covered is not asked
 * about again. Nothing here loads a model, and it all stops the moment the take does, so the saved check never queues behind
 * live work. The text stays in memory, on this device, and is dropped when the take ends.
 */
import { useEffect, useRef, useState } from 'react';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import type { MeaningMatcher } from '@/services/objective/meaning/MeaningMatcher';
import { judgedClauses, type NliScores } from '@/services/objective/meaning/meaningCoverage';
import type { CoverageStatus } from '@/services/rehearsal/outcomeScorecard';
import { segmentTranscript, type FocusCoverageRow } from '@/utils/focusCoverage';

/** Rest between passes, so checking never competes with speech recognition for the whole take. */
export const LIVE_MEANING_REST_MS = 400;

/** Every point as last judged by the meaning model, in point order; null until one pass has finished (or if it never can). */
export type LiveFocusMeaning = FocusCoverageRow[] | null;

const RANK: Record<CoverageStatus, number> = { missing: 0, partial: 1, covered: 2 };

/** Whether the meaning model can check a point right now. It never loads the model. */
export function useMeaningReady(recording: boolean): boolean {
    const [ready, setReady] = useState(false);
    const active = recording && isFocusMeaningMatcherEnabled();
    useEffect(() => {
        if (!active) return;
        let over = false;
        let unsubscribe = () => {};
        void import('@/services/objective/meaning/MeaningMatcher').then(({ peekMeaningMatcher }) => {
            const matcher = over ? null : peekMeaningMatcher();
            if (!matcher) return;
            const read = () => setReady(matcher.isReady());
            unsubscribe = matcher.subscribe(read);
            read();
        }).catch(() => { /* Not ready; the page keeps saying these are keyword-based. */ });
        return () => { over = true; unsubscribe(); setReady(false); };
    }, [active]);
    return active && ready;
}

export function useLiveFocusMeaning(input: {
    recording: boolean;
    points: readonly string[];
    transcript: string;
    elapsedSeconds: number;
    /** J3.b: the engine's re-read of two live pieces. It can raise a mark; its words are never quoted or timed. */
    detectionTexts: readonly string[];
}): LiveFocusMeaning {
    const [rows, setRows] = useState<LiveFocusMeaning>(null);
    const latest = useRef(input);
    latest.current = input;
    const wake = useRef<() => void>(() => {});
    const active = input.recording && input.points.length > 0 && isFocusMeaningMatcherEnabled();
    const pointsKey = JSON.stringify(input.points);

    useEffect(() => {
        if (!active) return;
        const points = JSON.parse(pointsKey) as string[];
        const best = new Map<number, FocusCoverageRow>();
        const known = new Map<string, NliScores>();
        let over = false;
        let busy = false;
        let again = false;
        let matcher: MeaningMatcher | null = null;
        let rest: ReturnType<typeof setTimeout> | undefined;
        let unsubscribe = () => {};

        /** One pass. False when the model could not judge every open point. */
        const pass = async (): Promise<boolean> => {
            const open = points.map((_, i) => i).filter((i) => best.get(i)?.status !== 'covered');
            if (open.length === 0) return true;
            const { transcript, elapsedSeconds, detectionTexts } = latest.current;
            const ask = (segments: { text: string; startSec: number }[]) => matcher!.matchLive(
                open.map((i) => points[i]), segments, { known, cancelled: () => over },
            );
            const heard: FocusCoverageRow[][] = [];
            // With nothing to judge the rules answer "missing" without asking the model; that is not a check.
            const segments = segmentTranscript(transcript, elapsedSeconds);
            if (judgedClauses(segments).length > 0) {
                const spoken = await ask(segments);
                if (!spoken) return false;
                heard.push(open.map((i, k) => ({
                    label: points[i], status: spoken[k].status, meaningVerified: true, covered: spoken[k].status !== 'missing',
                    coveredAtSec: spoken[k].evidence?.timestampSec ?? null, quote: spoken[k].evidence?.quote ?? null,
                })));
            }
            for (const text of detectionTexts) {
                if (judgedClauses([{ text, startSec: 0 }]).length === 0) continue;
                const read = await ask([{ text, startSec: 0 }]);
                if (!read) return false;
                heard.push(open.map((i, k) => ({
                    label: points[i], status: read[k].status, meaningVerified: true, covered: read[k].status !== 'missing',
                    coveredAtSec: null, quote: null,
                })));
            }
            if (over || heard.length === 0) return false;
            for (const read of heard) read.forEach((row, k) => {
                const prior = best.get(open[k]);
                if (!prior || RANK[row.status] > RANK[prior.status]) best.set(open[k], row);
            });
            return true;
        };

        const run = async () => {
            if (over || !matcher?.isReady()) return;
            if (busy) { again = true; return; }
            busy = true;
            again = false;
            const judged = await pass();
            if (over) return;
            if (judged) setRows(points.map((_, i) => best.get(i)!));
            rest = setTimeout(() => {
                busy = false;
                if (again) void run();
            }, LIVE_MEANING_REST_MS);
        };
        wake.current = () => { void run(); };

        void import('@/services/objective/meaning/MeaningMatcher').then(({ peekMeaningMatcher }) => {
            if (over) return;
            matcher = peekMeaningMatcher();
            if (!matcher) return;
            // The model may finish loading mid-take. If it is lost, what it already confirmed stands; the rest is unverified.
            unsubscribe = matcher.subscribe(() => {
                if (matcher!.isReady()) { void run(); return; }
                setRows((shown) => shown && shown.map((row) => (row.covered ? row : { ...row, meaningVerified: false })));
            });
            void run();
        }).catch(() => { /* No live check; the page keeps saying these are keyword-based. */ });

        return () => {
            over = true;
            wake.current = () => {};
            unsubscribe();
            if (rest !== undefined) clearTimeout(rest);
            known.clear();
            setRows(null);
        };
    }, [active, pointsKey]);

    const heardCount = input.detectionTexts.length;
    useEffect(() => { wake.current(); }, [input.transcript, heardCount]);

    return active ? rows : null;
}
