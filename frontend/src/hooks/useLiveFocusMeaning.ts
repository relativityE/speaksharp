/**
 * #12 (PO 2026-12-23): Focus Points light up by MEANING while the user speaks, with the same model and rules as the saved
 * result. Keywords remain only as a fallback, and the page labels them as one.
 *
 * One pass runs at a time over the words on screen; words that arrive meanwhile are picked up by the next pass. Answers are
 * remembered for the take, so a pass only asks about text it has not judged yet, and a point once fully covered is asked about
 * again only when the latest words may take something back ("Actually, ...", "but ..."); if they do, its mark goes away (Sam, 2026-12-27). Nothing here loads a model, and it all stops the moment the take does, so the saved check never queues behind
 * live work. The text stays in memory, on this device, and is dropped when the take ends.
 */
import { useEffect, useRef, useState } from 'react';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import type { MeaningMatcher } from '@/services/objective/meaning/MeaningMatcher';
import { judgedClauses, mayTakeBack, type NliScores } from '@/services/objective/meaning/meaningCoverage';
import type { CoverageStatus } from '@/services/rehearsal/outcomeScorecard';
import { measureFocusTake, recordFocusMark, resetFocusMarks, type FocusTakeEnd } from '@/services/telemetry/focusMarkTiming';
import type { FocusCut } from '@/services/transcription/utils/focusDetectionPass';
import { segmentTranscript, type FocusCoverageRow } from '@/utils/focusCoverage';

/** Rest between passes, so checking never competes with speech recognition for the whole take. */
export const LIVE_MEANING_REST_MS = 400;

/** Every point as last judged by the meaning model, in point order; null until one pass has finished (or if it never can). */
export type LiveFocusMeaning = FocusCoverageRow[] | null;

const RANK: Record<CoverageStatus, number> = { missing: 0, partial: 1, covered: 2 };

/**
 * PO 2026-12-25: while recording, a point turns green only when it was fully made. A partly made one stays open, with no mark, quote or
 * time: half of a later point can be heard in an earlier sentence. "Partly detected" is a result after Stop, from the saved check.
 */
const shownLive = (row: FocusCoverageRow): FocusCoverageRow => (row.status === 'partial'
    ? { ...row, status: 'missing', covered: false, coveredAtSec: null, quote: null } : row);

const newTake = () => ({ points: 0, best: new Map<number, FocusCoverageRow>(), checks: { done: 0, maxMs: 0, startedAtMs: null as number | null } });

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
    /** Up to two latest cuts, oldest first. Only the engine decides if their audio is still fresh enough to hear again. */
    cuts?: readonly FocusCut[];
    hearAgain?: (cutId: number) => void;
}): LiveFocusMeaning {
    const [rows, setRows] = useState<LiveFocusMeaning>(null);
    const latest = useRef(input);
    latest.current = input;
    const wake = useRef<() => void>(() => {});
    /** When the text last changed (on screen or in the second reading). Not when one point's own last word arrived: that is not known. */
    const textAt = useRef(0);
    /** Points the last pass made green, waiting for the page to be updated. */
    const toDraw = useRef<{ point: number; textAtMs: number; askedAtMs: number; answeredAtMs: number }[]>([]);
    const active = input.recording && input.points.length > 0 && isFocusMeaningMatcherEnabled();
    const pointsKey = JSON.stringify(input.points);
    /** This take's counts, for its one timing event. They outlive a change of the points in the middle of it. */
    const take = useRef(newTake());

    // One event per take, on its own effect: the checks below also restart when the points change, and that is not the end of a take.
    useEffect(() => {
        if (!active) return;
        const mine = take.current = newTake();
        resetFocusMarks();
        toDraw.current = [];
        const end = (how: FocusTakeEnd) => measureFocusTake({ ended: how, points: mine.points,
            green: [...mine.best.values()].filter((row) => row.status === 'covered').length, checks: mine.checks });
        return () => {
            if (!latest.current.recording) { end('stopped')(); return; }
            // The page went away, or these checks stopped, while still recording. React's development double mount starts again at once: no event.
            // Measured here, sent after: the checks' own cleanup, which runs next, clears the time an unfinished check started.
            const send = end('abandoned');
            queueMicrotask(() => { if (take.current === mine) send(); });
        };
    }, [active]);

    useEffect(() => {
        if (!active) return;
        const points = JSON.parse(pointsKey) as string[];
        const best = new Map<number, FocusCoverageRow>();
        const known = new Map<string, NliScores>();
        /** Points the speaker took back. An older second reading must not bring the mark back; saying the point again does. */
        const takenBack = new Set<number>();
        let over = false;
        let busy = false;
        let again = false;
        let matcher: MeaningMatcher | null = null;
        let cutJudged = latest.current.cuts?.slice(-1)[0]?.id ?? 0;
        let rest: ReturnType<typeof setTimeout> | undefined;
        let unsubscribe = () => {};
        const { checks } = take.current;
        take.current.points = points.length;
        take.current.best = best;

        /** One pass. False when the model could not judge every open point. */
        const pass = async (): Promise<boolean> => {
            const { transcript, elapsedSeconds, detectionTexts } = latest.current;
            const green = new Set(points.map((_, i) => i).filter((i) => best.get(i)?.status === 'covered'));
            const open = points.map((_, i) => i).filter((i) => !green.has(i) || mayTakeBack(transcript));
            if (open.length === 0) return true;
            const times = { textAtMs: textAt.current, askedAtMs: Date.now() };
            const ask = (segments: { text: string; startSec: number }[]) => matcher!.matchLive(
                open.map((i) => points[i]), segments, { known, cancelled: () => over },
            );
            // Each read uses the same complete meaning judgment it did before. Once a read has finished, publish its
            // confirmed marks without waiting for unrelated supplemental audio. Still merge every subsequent read in order.
            let heard = false;
            let dirty = false;
            let published = false;
            const publish = () => {
                if (over || (published && !dirty)) return;
                const answeredAtMs = Date.now();
                for (const point of open) {
                    if (!green.has(point) && best.get(point)?.status === 'covered') {
                        toDraw.current.push({ point, ...times, answeredAtMs });
                        green.add(point);
                    }
                }
                setRows(points.map((_, i) => shownLive(best.get(i)!)));
                dirty = false;
                published = true;
            };
            const heardRead = (read: FocusCoverageRow[]) => {
                heard = true;
                read.forEach((row, k) => {
                    const prior = best.get(open[k]);
                    if (!prior || RANK[row.status] > RANK[prior.status]) {
                        best.set(open[k], row);
                        dirty = true;
                    }
                });
                // If newer words arrived during this read, keep the existing end-of-pass display behavior.
                if (latest.current.transcript === transcript) publish();
            };
            // With nothing to judge the rules answer "missing" without asking the model; that is not a check.
            const segments = segmentTranscript(transcript, elapsedSeconds);
            if (judgedClauses(segments).length > 0) {
                const spoken = await ask(segments);
                if (!spoken || over) return false;
                spoken.forEach((row, k) => {
                    if (row.status === 'covered') takenBack.delete(open[k]);
                    else if (row.takenBack) { takenBack.add(open[k]); best.delete(open[k]); }
                });
                heardRead(open.map((i, k) => ({
                    label: points[i], status: spoken[k].status, meaningVerified: true, covered: spoken[k].status !== 'missing',
                    coveredAtSec: spoken[k].evidence?.timestampSec ?? null, quote: spoken[k].evidence?.quote ?? null,
                })));
            }
            for (const text of detectionTexts) {
                if (judgedClauses([{ text, startSec: 0 }]).length === 0) continue;
                const read = await ask([{ text, startSec: 0 }]);
                if (!read || over) return false;
                heardRead(open.map((i, k) => ({
                    label: points[i], status: takenBack.has(i) ? 'missing' : read[k].status, meaningVerified: true,
                    covered: !takenBack.has(i) && read[k].status !== 'missing', coveredAtSec: null, quote: null,
                })));
            }
            if (over || !heard) return false;
            publish();
            return true;
        };

        /** At most the two latest cuts per pass, in order, and only for points still open. A cut can become stale while
         * waiting for the model; the engine decides whether it can reread. No judgment here is itself a green mark. */
        const judgeCuts = async () => {
            for (let i = 0; i < 2 && !over; i += 1) {
                const { cuts, hearAgain } = latest.current;
                const cut = cuts?.find((candidate) => candidate.id > cutJudged);
                if (!cut || !hearAgain) return;
                cutJudged = cut.id;
                const open = points.filter((_, index) => best.get(index)?.status !== 'covered' && !takenBack.has(index));
                if (open.length > 0 && await matcher!.mayCrossCut(open, cut, { known, cancelled: () => over })
                    && !over && latest.current.cuts?.some((candidate) => candidate.id === cut.id)) {
                    hearAgain(cut.id);
                }
            }
        };

        const run = async () => {
            if (over || !matcher?.isReady()) return;
            if (busy) { again = true; return; }
            busy = true;
            again = false;
            checks.startedAtMs = Date.now();
            const judged = await pass();
            if (over) return;
            if (judged) { checks.done += 1; checks.maxMs = Math.max(checks.maxMs, Date.now() - checks.startedAtMs); }
            checks.startedAtMs = null;
            await judgeCuts();
            if (over) return;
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
            checks.startedAtMs = null;
            wake.current = () => {};
            unsubscribe();
            if (rest !== undefined) clearTimeout(rest);
            known.clear();
            setRows(null);
        };
    }, [active, pointsKey]);

    const heardCount = input.detectionTexts.length;
    const latestCutId = input.cuts?.slice(-1)[0]?.id;
    useEffect(() => { textAt.current = Date.now(); wake.current(); }, [input.transcript, heardCount, latestCutId]);

    // After React put the rows on the page (its commit; the screen paints just after): this mark's steps. Numbers only.
    useEffect(() => {
        if (!rows) return;
        for (const mark of toDraw.current.splice(0)) recordFocusMark({ ...mark, committedAtMs: Date.now() });
    }, [rows]);

    return active ? rows : null;
}
