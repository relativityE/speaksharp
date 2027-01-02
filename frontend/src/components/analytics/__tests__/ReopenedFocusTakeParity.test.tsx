/**
 * A reopened Focus take shows the results the person saw after Stop. The take is saved by the real finalizer, stored as the server
 * stores it (that SQL is proven in tests/db/focus-point-decided-by.integration.test.ts), and reopened by the real loaders and cards.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { TalkingPointCoverage } from '@/services/rehearsal/outcomeScorecard';

type Signal = { brief_point_id: string; detected_at_seconds: number | null; coverage?: string; decided_by?: string };
type Row = { brief_point_id: string; verdict: string; detected_at_seconds: number | null; coverage: string | null; decided_by: string | null };
const db = vi.hoisted(() => ({
    evidence: [] as unknown[], points: [] as unknown[], signals: [] as unknown[],
    match: null as null | (() => Promise<unknown>),
}));
const COACH = 'You covered every topic with confidence.';

vi.mock('@/lib/supabaseClient', () => {
    const answer = (table: string) => ({ error: null, data: table === 'objective_evidence' ? db.evidence : table === 'objective_brief_point' ? db.points
        : table === 'objective_session' ? { id: 'os1', brief_id: 'b1' }
            : table === 'objective_brief' ? { project_id: 'proj', event_goal: 'Team update' }
                : { id: 's1', ai_suggestions: { version: 'gemini_coaching_focus_v1', what_worked: 'You covered every topic with confidence.', what_to_try_next: 'Slow down.' },
                    transcript_state: 'available', next_action_signal: null, duration: 60, product: 'focus_points' } });
    const from = (table: string) => {
        const chain: Record<string, unknown> = {};
        for (const op of ['select', 'eq', 'order', 'limit']) chain[op] = () => chain;
        chain.maybeSingle = () => Promise.resolve(answer(table));
        chain.then = (ok: (value: unknown) => unknown, no: (reason: unknown) => unknown) => Promise.resolve(answer(table)).then(ok, no);
        return chain;
    };
    const rpc = (name: string, args: { p_signals?: unknown[] }) => {
        if (name === 'objective_finalize_evidence_v1') db.signals = args.p_signals ?? [];
        return Promise.resolve({ data: name === 'objective_start_session_v1' ? 'os1' : db.signals.length, error: null });
    };
    return { getSupabaseClient: () => ({ from, rpc, functions: { invoke: () => Promise.resolve({ data: { registered: true }, error: null }) } }) };
});
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() } }));
vi.mock('@/services/objective/meaning/MeaningMatcher', () => ({ peekMeaningMatcher: () => ({ isReady: () => true, match: () => db.match!() }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useLinkedRepeat', () => ({ useLinkedRepeat: () => ({
    userId: 'u1', signedOutByUser: false, recommendationId: null, linkState: 'direct', view: undefined, accept: vi.fn(), accepting: false, actionError: null, retryBlocked: false,
    query: { refetch: vi.fn(), isFetching: false, isPending: false, isError: false },
}) }));

const { finalizeObjectiveSessionOnSave } = await import('@/services/objective/finalizeObjectiveSessionOnSave');
const { focusMeaningReview, POINTS_NOT_CREDITED, strengthFor, noFocusActionReason } = await import('@/services/review/focusMeaningReview');
const { savedNextActionCopy } = await import('@/services/review/savedNextAction');
const { SavedPracticeLoopReview } = await import('../SavedPracticeLoopReview');
const { SavedFocusPointsCoverage } = await import('../SavedFocusPointsCoverage');
const { loadSavedFocusPointsCoverage } = await import('@/services/objective/savedFocusPointsCoverage');
const { pointsMade } = await import('@/services/progress/sessionImprovement');
const { comparePoints } = await import('@/services/progress/repeatTakeComparison');

const LABELS = ['Costs fell ten percent', 'Hiring two engineers', 'Launch in March'];
const SEGMENTS = [{ text: 'Spending dropped by a tenth, and we go live in spring.', startSec: 6 }];
const judged = (statuses: TalkingPointCoverage['status'][]): TalkingPointCoverage[] => statuses.map((status, i) => ({
    point: LABELS[i], status, matchRatio: 0, evidence: status === 'missing' ? null : { quote: SEGMENTS[0].text, timestampSec: 6 },
} as TalkingPointCoverage));

/** What the finalize RPC writes from these signals. */
const stored = (signals: Signal[]): Row[] => signals.map((s) => ({
    brief_point_id: s.brief_point_id, verdict: s.detected_at_seconds === null ? 'not_detected' : 'detected', detected_at_seconds: s.detected_at_seconds,
    coverage: s.detected_at_seconds === null ? null : s.coverage ?? null, decided_by: s.decided_by ?? null,
}));

async function saveAndReopen(match: () => Promise<unknown>, change: (rows: Row[]) => Row[] = (rows) => rows, segments = SEGMENTS) {
    db.match = match;
    const result = await finalizeObjectiveSessionOnSave({ projectId: 'proj', briefId: 'b1', sourceSessionId: 's1', idempotencyKey: 's1', segments, durationSeconds: 60 });
    expect(result.ok).toBe(true);
    db.evidence = change(stored(db.signals as Signal[]));
    render(<><SavedPracticeLoopReview sessionId="s1" /><SavedFocusPointsCoverage sessionId="s1" /></>);
    await waitFor(() => expect(screen.getByTestId('saved-review')).toHaveAttribute('data-review-state', 'review'));
    await screen.findByTestId('saved-focus-points');
    return result;
}
const rail = () => LABELS.map((_, i) => screen.getByTestId(`focus-point-${i}`).getAttribute('data-status'));
const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => {
    cleanup();
    vi.stubEnv('VITE_FOCUS_MEANING_MATCHER_ENABLED', 'true');
    db.points = LABELS.map((label, i) => ({ id: `p${i}`, label, cue: null, sort_order: i }));
    db.evidence = []; db.signals = [];
});

describe('a reopened Focus take shows what the review showed after Stop', () => {
    it.each([
        ['a point missed', ['covered', 'missing', 'covered']],
        ['a point partly made', ['covered', 'partial', 'missing']],
        ['nothing made', ['missing', 'missing', 'missing']],
    ] as const)('%s: the same marks, "What went well" and next step', async (_label, statuses) => {
        const { coverage } = await saveAndReopen(async () => judged([...statuses]));
        const afterStop = focusMeaningReview({ points: coverage!.map((c) => ({ label: c.point, status: c.status })) });
        const next = savedNextActionCopy(afterStop.action!);
        expect(rail()).toEqual([...statuses]);
        expect(text('review-what-went-well')).toBe(strengthFor(afterStop, COACH).text);
        expect(screen.queryByTestId('review-what-went-well-source')).toBeNull();
        expect([text('review-next-action-title'), text('review-next-action-measure')]).toEqual([next.title, next.measure]);
        expect(document.body.textContent).not.toMatch(/unverified|could not be verified|weren’t confirmed/i);
    });

    it('every point made: the coach’s own sentence, credited, and the same reason for no next step', async () => {
        const { coverage } = await saveAndReopen(async () => judged(['covered', 'covered', 'covered']));
        const afterStop = focusMeaningReview({ points: coverage!.map((c) => ({ label: c.point, status: c.status })) });
        expect(text('review-what-went-well')).toBe(COACH);
        expect(screen.getByTestId('review-what-went-well-source')).toBeInTheDocument();
        expect(text('review-no-measured-step')).toBe(noFocusActionReason(afterStop, undefined));
        expect(text('saved-coverage-total')).toBe('3/3 points made');
    });

    it('a partly made point is named as partly detected, with no time, in both places', async () => {
        await saveAndReopen(async () => judged(['covered', 'partial', 'missing']));
        const lines = [...screen.getByTestId('review-evidence').querySelectorAll('p')].slice(1).map((p) => p.textContent);
        expect(lines).toEqual(['Detected: “Costs fell ten percent”.', 'Partly detected: “Hiring two engineers”.', 'Not detected: “Launch in March”.', 'Recorded for 1:00.']);
        expect(text('focus-point-1-verdict')).toBe('Partly detected');
    });
});

describe('NC: a take the meaning check did not decide stays unverified and credits nothing', () => {
    const made = async () => judged(['covered', 'missing', 'covered']);
    it.each<[string, () => Promise<unknown>, ((rows: Row[]) => Row[])?, typeof SEGMENTS?]>([
        ['the model failed, so keywords decided', async () => { throw new Error('MEANING_WORKER_ERROR'); }],
        ['no words to judge', async () => judged(['missing', 'missing', 'missing']), undefined, []],
        ['saved before the fix', made, (rows) => rows.map((r) => ({ ...r, decided_by: null }))],
        ['one point is not known', made, (rows) => rows.map((r, i) => (i === 1 ? { ...r, decided_by: null } : r))],
        ['one point has no saved row', made, (rows) => rows.slice(0, 2)],
    ])('%s', async (_label, match, change, segments) => {
        await saveAndReopen(match, change, segments);
        expect(text('saved-coverage-total')).toBe('Meaning unverified');
        expect(text('review-what-went-well')).toBe(POINTS_NOT_CREDITED);
        expect(screen.queryByTestId('review-next-action')).toBeNull();
        expect(text('review-evidence')).toContain('Meaning unverified for this take’s points.');
        expect(text('review-evidence')).not.toMatch(/etected:/);
    });
});

describe('a meaning check that ran out of time never turns matching words into a made point', () => {
    // Every point's words are here and every point is denied: the keyword check alone would call all three made.
    const TRAP = [{ text: 'It is false that costs fell ten percent. We are not hiring two engineers. Nobody will launch in March.', startSec: 6 }];
    it.each<[string, string, () => Promise<unknown>]>([
        ['no answer within the limit', 'timeout', () => new Promise(() => {})],
        ['the check gave up by itself', 'no_result', async () => null],
    ])('%s: saved as undecided, and no reader credits or scores it', async (_label, reason, match) => {
        const result = await saveAndReopen(match, undefined, TRAP);
        expect(result.engineFallback).toBe(reason);
        const signals = db.signals as Signal[];
        // The trap is real: keywords matched every point. None is saved as decided by meaning.
        expect(signals.map((s) => s.detected_at_seconds !== null)).toEqual([true, true, true]);
        expect(signals.map((s) => s.decided_by)).toEqual(['keyword', 'keyword', 'keyword']);

        expect(rail()).toEqual(['unverified', 'unverified', 'unverified']);
        expect(LABELS.map((_, i) => text(`focus-point-${i}-verdict`))).toEqual(Array(3).fill('Meaning unverified'));
        expect(text('saved-coverage-total')).toBe('Meaning unverified');
        expect(text('saved-focus-points-note')).toBe('Meaning-based detection could not be verified for every point in this take.');
        expect(text('review-what-went-well')).toBe(POINTS_NOT_CREDITED);
        expect(screen.queryByTestId('review-next-action')).toBeNull();

        const undecided = await loadSavedFocusPointsCoverage('s1');
        if (undecided.kind !== 'coverage') throw new Error('expected the saved points');
        expect(undecided).toMatchObject({ verifiedDetected: null, verifiedCovered: null });
        // No transcript points, so no score, and it is never one side of a points comparison.
        expect(pointsMade(undecided.points)).toBeNull();
        const decided = { ...undecided, points: undecided.points.map((p) => ({ ...p, meaningVerified: true })) };
        expect(comparePoints(decided, undecided)).toEqual({ status: 'not_checked' });
        expect(comparePoints(undecided, decided)).toEqual({ status: 'not_checked' });
        // Control: the same rows, decided by the meaning check, do count.
        expect(pointsMade(decided.points)).toBe(100);
        expect(comparePoints(decided, decided)).toMatchObject({ status: 'compared', before: 3, after: 3 });
    }, 10_000);

    it('control: the meaning check in time on the same words keeps its own verdicts', async () => {
        await saveAndReopen(async () => judged(['missing', 'missing', 'missing']), undefined, TRAP);
        expect((db.signals as Signal[]).map((s) => s.decided_by)).toEqual(['nli', 'nli', 'nli']);
        expect(rail()).toEqual(['missing', 'missing', 'missing']);
        expect(text('saved-coverage-total')).toBe('0/3 points made');
    });
});
