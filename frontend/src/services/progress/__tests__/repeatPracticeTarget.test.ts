import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { authEpoch, setCurrentLogin } from '@/services/loginSessionLog';
import { clearOpenAttempt, getOpenAttemptForUser, setOpenAttempt, subscribeOpenAttempt } from '../openAttempt';
import { resolveRepeatTarget, useRepeatPracticeTarget, validateDisplayedTarget, type DisplayedRepeatTarget } from '../repeatPracticeTarget';

const { rowRead, focusRead, eq } = vi.hoisted(() => ({ rowRead: vi.fn(), focusRead: vi.fn(), eq: vi.fn() }));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ from: () => ({ select: () => {
    const query = { eq: (...args: unknown[]) => { eq(...args); return query; }, maybeSingle: () => rowRead() };
    return query;
} }) }) }));
vi.mock('@/services/objective/savedFocusPointsCoverage', () => ({ loadSavedFocusPointsCoverage: () => focusRead() }));
/**
 * R3 #2176 (Sam, #2187): the repeat target is the take's saved action (its saved pace cue, or its missed Focus points), never
 * the AI sentence. The row read is `product,next_action_signal`; `ai_suggestions` is never read for the target.
 */
const cue = (reasonCode: 'PACE_TOO_FAST' | 'PACE_TOO_SLOW', value: number) => ({
    reasonCode, actionCode: reasonCode === 'PACE_TOO_FAST' ? 'SLOW_DOWN' : 'SPEED_UP', metric: 'wpm', value,
    comparator: reasonCode === 'PACE_TOO_FAST' ? 'above_target' : 'below_target', templateVersion: 'rec_v1',
});
const SLOW_DOWN = cue('PACE_TOO_FAST', 172);
const SLOW_TEXT = 'Slow toward 150 words per minute.';
const SPEED_UP = cue('PACE_TOO_SLOW', 112);
const SPEED_TEXT = 'Lift pace toward 130 words per minute.';
const ON_TRACK = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' };
const FOCUS_TEXT = 'Make this point next run: “Two”.';
const row = (product: unknown, signal: unknown = SLOW_DOWN, extra: Record<string, unknown> = {}) => ({ data: { product, next_action_signal: signal, ...extra }, error: null });
const focus = { projectId: 'p1', briefId: 'b1', topic: 'Pitch', points: ['One', 'Two'] };
const coverage = () => ({ kind: 'coverage', brief: { projectId: 'p1', briefId: 'b1', topic: 'Pitch' },
    points: [{ label: 'One', status: 'detected', meaningVerified: true }, { label: 'Two', status: 'not_detected', meaningVerified: true }] });
const snapshot = (overrides: Partial<DisplayedRepeatTarget> = {}): DisplayedRepeatTarget => ({
    ownerId: 'owner-1', epoch: authEpoch(), sessionId: 'source-1', product: 'open_mic',
    instruction: overrides.product === 'focus_points' ? FOCUS_TEXT : SLOW_TEXT, focus: null, isCurrent: () => true, ...overrides,
});
const handoff = async (target = snapshot()) => {
    const reference = await validateDisplayedTarget(target);
    setOpenAttempt({ userId: 'owner-1', attemptId: 'a1', sourceSessionId: 'source-1', repeatTarget: reference });
    return reference;
};
beforeEach(() => {
    vi.clearAllMocks(); localStorage.clear(); setCurrentLogin('owner-1', 100);
    vi.stubGlobal('crypto', webcrypto);
    rowRead.mockResolvedValue(row('open_mic'));
    focusRead.mockResolvedValue(coverage());
});
afterEach(() => { vi.unstubAllGlobals(); clearOpenAttempt(); setCurrentLogin(null, null); });

describe('PO 2027-01-01: the pause step carries into the repeat', () => {
    const PAUSE_TEXT = 'Shorten your pauses.';
    const pauseRow = (silencePercentage: number) => row('open_mic', ON_TRACK, { wpm: 140, duration: 60,
        pause_metrics: { silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2 } });
    it('the step shown is the step practised', async () => {
        rowRead.mockResolvedValue(pauseRow(32));
        const reference = await validateDisplayedTarget(snapshot({ instruction: PAUSE_TEXT }));
        await expect(resolveRepeatTarget('owner-1', 'source-1', reference, () => true)).resolves.toMatchObject({ instruction: PAUSE_TEXT });
    });
    it('CONTROL: the same words on a take whose silence was on target are refused', async () => {
        rowRead.mockResolvedValue(pauseRow(12));
        await expect(validateDisplayedTarget(snapshot({ instruction: PAUSE_TEXT }))).rejects.toThrow('repeat-target-unavailable');
    });
});

describe('#1548 legacy Focus sessions without a product marker (Codex P1 r4340455532)', () => {
    // Focus sessions saved before sessions.product existed: the saved review already resolves them as Focus from durable
    // coverage, so Practice again must too, and only from complete durable Focus identity with a saved missed point.
    const legacy = () => rowRead.mockResolvedValue(row(null, null));

    it('CASUALTY: markerless row + complete durable Focus set + a missed point validates and resolves as Focus', async () => {
        legacy();
        const reference = await validateDisplayedTarget(snapshot({ product: 'focus_points', focus }));
        expect(reference).toMatchObject({ product: 'focus_points', focus: { projectId: 'p1', briefId: 'b1' } });
        await expect(resolveRepeatTarget('owner-1', 'source-1', reference, () => true))
            .resolves.toEqual({ instruction: FOCUS_TEXT, focus });
    });
    it.each([
        ['no durable coverage', () => focusRead.mockResolvedValue({ kind: 'none' })],
        ['failed coverage read', () => focusRead.mockResolvedValue({ kind: 'error' })],
        ['point set failed to read', () => focusRead.mockResolvedValue({ ...coverage(), briefReadFailed: true })],
        ['missing brief', () => focusRead.mockResolvedValue({ ...coverage(), brief: null })],
        ['no points', () => focusRead.mockResolvedValue({ ...coverage(), points: [] })],
    ])('CONTROL: markerless row with %s fails closed', async (_label, arrange) => {
        legacy(); arrange();
        await expect(validateDisplayedTarget(snapshot({ product: 'focus_points', focus }))).rejects.toThrow('repeat-target-unavailable');
    });
    it('CONTROL: markerless row whose points were all detected has no saved action, so no target is invented', async () => {
        legacy(); focusRead.mockResolvedValue({ ...coverage(), points: [{ label: 'One', status: 'detected', meaningVerified: true }, { label: 'Two', status: 'detected', meaningVerified: true }] });
        await expect(validateDisplayedTarget(snapshot({ product: 'focus_points', focus }))).rejects.toThrow('repeat-target-unavailable');
    });
    it('CONTROL: a markerless row is never guessed as Open Mic, even with a saved pace cue', async () => {
        legacy();
        await expect(validateDisplayedTarget(snapshot())).rejects.toThrow('repeat-target-unavailable');
        rowRead.mockResolvedValue(row(null, SLOW_DOWN));
        await expect(validateDisplayedTarget(snapshot())).rejects.toThrow('repeat-target-unavailable');
    });
});

describe('#1548 displayed source, canonicalization and exact retry reference', () => {
    it('rejects a saved action other than the one displayed; server query explicitly binds owner and source', async () => {
        rowRead.mockResolvedValue(row('open_mic', SPEED_UP));
        await expect(validateDisplayedTarget(snapshot())).rejects.toThrow('repeat-target-unavailable');
        expect(eq).toHaveBeenCalledWith('user_id', 'owner-1'); expect(eq).toHaveBeenCalledWith('id', 'source-1');
        expect(localStorage.length).toBe(0);
    });
    it('the AI sentence never decides the target: contrary or absent coaching on the row leaves the same reference', async () => {
        const reference = await validateDisplayedTarget(snapshot());
        expect(reference).toMatchObject({ version: 1, criterion: 'repeat_saved_action_v1', product: 'open_mic' });
        for (const ai of [null, { version: 'gemini_coaching_v1', what_worked: 'A', what_to_try_next: 'Speed up and add energy.' }]) {
            rowRead.mockResolvedValue(row('open_mic', SLOW_DOWN, { ai_suggestions: ai }));
            await expect(resolveRepeatTarget('owner-1', 'source-1', reference, () => true)).resolves.toEqual({ instruction: SLOW_TEXT, focus: null });
        }
        // The AI sentence is never offered as the target, whatever the row holds.
        await expect(validateDisplayedTarget(snapshot({ instruction: 'Speed up and add energy.' }))).rejects.toThrow('repeat-target-unavailable');
    });
    it('a changed saved cue after acceptance never resolves the accepted reference', async () => {
        const reference = await validateDisplayedTarget(snapshot());
        rowRead.mockResolvedValue(row('open_mic', SPEED_UP));
        await expect(resolveRepeatTarget('owner-1', 'source-1', reference, () => true)).rejects.toThrow();
        await expect(validateDisplayedTarget(snapshot({ instruction: SPEED_TEXT }))).resolves.toMatchObject({ product: 'open_mic' });
    });
    it.each([null, ON_TRACK, { ...SLOW_DOWN, value: 0 }, { ...SLOW_DOWN, comparator: 'below_target' }, 'not-a-cue'])('no valid saved action fails closed, never an invented target: %j', async bad => {
        rowRead.mockResolvedValue(row('open_mic', bad));
        await expect(validateDisplayedTarget(snapshot())).rejects.toThrow('repeat-target-unavailable');
    });
    it('product mutation cannot turn the displayed Open Mic instruction into a Focus repeat', async () => {
        rowRead.mockResolvedValue(row('focus_points', SLOW_DOWN));
        await expect(validateDisplayedTarget(snapshot())).rejects.toThrow();
    });
    it.each(['topic', 'order', 'label', 'brief'] as const)('Focus %s change rejects the displayed snapshot', async change => {
        rowRead.mockResolvedValue(row('focus_points', null));
        const saved = coverage();
        if (change === 'topic') saved.brief.topic = 'Other';
        if (change === 'brief') saved.brief.briefId = 'b2';
        if (change === 'order') saved.points.reverse();
        if (change === 'label') saved.points[0].label = 'ONE';
        focusRead.mockResolvedValue(saved);
        await expect(validateDisplayedTarget(snapshot({ product: 'focus_points', focus }))).rejects.toThrow();
    });
    it('a legitimate empty optional Focus topic stays empty and does not become a new readiness requirement', async () => {
        rowRead.mockResolvedValue(row('focus_points', null));
        const saved = coverage(); saved.brief.topic = ''; focusRead.mockResolvedValue(saved);
        const reference = await validateDisplayedTarget(snapshot({ product: 'focus_points', focus: { ...focus, topic: '' } }));
        await expect(resolveRepeatTarget('owner-1', 'source-1', reference, () => true)).resolves.toMatchObject({ focus: { topic: '' } });
    });
    it.each(['owner', 'ABA', 'generation'] as const)('late source completion after %s change is rejected', async change => {
        let complete!: (v: unknown) => void;
        rowRead.mockReturnValue(new Promise(resolve => { complete = resolve; }));
        let active = true;
        const pending = validateDisplayedTarget(snapshot({ isCurrent: () => active }));
        if (change === 'owner') setCurrentLogin('owner-2', 200);
        if (change === 'ABA') { setCurrentLogin('owner-2', 200); setCurrentLogin('owner-1', 100); }
        if (change === 'generation') active = false;
        complete(row('open_mic'));
        await expect(pending).rejects.toThrow();
    });
    it('auth change while SHA-256 is pending cannot publish the derived reference', async () => {
        let complete!: (value: ArrayBuffer) => void;
        const digest = vi.fn(() => new Promise<ArrayBuffer>(resolve => { complete = resolve; }));
        vi.stubGlobal('crypto', { subtle: { digest } });
        const pending = validateDisplayedTarget(snapshot());
        await waitFor(() => expect(digest).toHaveBeenCalledOnce());
        setCurrentLogin('owner-2', 200);
        complete(new ArrayBuffer(32));
        await expect(pending).rejects.toThrow();
    });
    it('auth change while saved Focus read is pending cannot publish its labels or reference', async () => {
        let complete!: (value: ReturnType<typeof coverage>) => void;
        rowRead.mockResolvedValue(row('focus_points', null));
        focusRead.mockReturnValue(new Promise(resolve => { complete = resolve; }));
        const pending = validateDisplayedTarget(snapshot({ product: 'focus_points', focus }));
        await waitFor(() => expect(focusRead).toHaveBeenCalledOnce());
        setCurrentLogin('owner-2', 200); setCurrentLogin('owner-1', 100);
        complete(coverage());
        await expect(pending).rejects.toThrow();
    });
});

describe('#1548 persistence, reload, replacement and first-render masking', () => {
    it('retires inherited advice once saved repeat B is resolution-bound, preserving the pending metric attempt', async () => {
        await handoff();
        const open = getOpenAttemptForUser('owner-1')!;
        setOpenAttempt({ ...open, resolutionSessionId: 'saved-repeat-B' });
        rowRead.mockClear();
        const view = renderHook(() => useRepeatPracticeTarget('owner-1', null));
        expect(view.result.current).toEqual({ kind: 'none' });
        expect(getOpenAttemptForUser('owner-1')).toMatchObject({ attemptId: 'a1', resolutionSessionId: 'saved-repeat-B' });
        expect(rowRead).not.toHaveBeenCalled();
    });
    it('a pending source response cannot resurrect advice after the real handoff becomes resolution-bound', async () => {
        await handoff();
        let complete!: (value: unknown) => void;
        rowRead.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
        const view = renderHook(() => useRepeatPracticeTarget('owner-1', null));
        expect(view.result.current.kind).toBe('pending');
        const open = getOpenAttemptForUser('owner-1')!;
        act(() => { setOpenAttempt({ ...open, resolutionSessionId: 'saved-repeat-B' }); });
        expect(view.result.current).toEqual({ kind: 'none' });
        await act(async () => complete(row('open_mic')));
        expect(view.result.current).toEqual({ kind: 'none' });
        expect(getOpenAttemptForUser('owner-1')?.resolutionSessionId).toBe('saved-repeat-B');
    });
    it('a throwing observer cannot falsely fail a durable write or erase its metric handoff', () => {
        const off = subscribeOpenAttempt(() => { throw new Error('observer-failed'); });
        try {
            expect(setOpenAttempt({ userId: 'owner-1', attemptId: 'a1', sourceSessionId: 'source-1' })).toBe(true);
            expect(getOpenAttemptForUser('owner-1')?.attemptId).toBe('a1');
        } finally { off(); }
    });
    it('only allowlisted references persist; absent/future/malformed metadata preserve the metric attempt', async () => {
        const reference = await validateDisplayedTarget(snapshot());
        for (const metadata of [undefined, { version: 2, instruction: 'SECRET' }, { version: 1, instruction: 'SECRET' }, { ...reference, instruction: 'SECRET', topic: 'SECRET', labels: ['SECRET'] }]) {
            setOpenAttempt({ userId: 'owner-1', attemptId: 'a1', sourceSessionId: 'source-1', repeatTarget: metadata } as Parameters<typeof setOpenAttempt>[0]);
            expect(getOpenAttemptForUser('owner-1')).toMatchObject({ attemptId: 'a1', sourceSessionId: 'source-1' });
            expect(JSON.stringify(localStorage)).not.toContain('SECRET');
        }
    });
    it('a reloaded Open Mic reference resolves the same instruction, then replacement immediately clears it', async () => {
        await handoff();
        const view = renderHook(() => useRepeatPracticeTarget('owner-1', null));
        await waitFor(() => expect(view.result.current).toEqual({ kind: 'ready', instruction: SLOW_TEXT }));
        act(() => { setOpenAttempt({ userId: 'owner-1', attemptId: 'a2', sourceSessionId: 'source-2' }); });
        expect(view.result.current).toEqual({ kind: 'none' });
        expect(getOpenAttemptForUser('owner-1')?.attemptId).toBe('a2');
    });
    it('late source A cannot overwrite a same-attempt replacement that already rendered source B', async () => {
        const oldReference = await validateDisplayedTarget(snapshot());
        rowRead.mockResolvedValue(row('open_mic', SPEED_UP));
        const newReference = await validateDisplayedTarget(snapshot({ sessionId: 'source-2', instruction: SPEED_TEXT }));
        setOpenAttempt({ userId: 'owner-1', attemptId: 'a1', sourceSessionId: 'source-1', repeatTarget: oldReference });
        let complete!: (value: unknown) => void;
        rowRead.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
        const view = renderHook(() => useRepeatPracticeTarget('owner-1', null));
        expect(view.result.current.kind).toBe('pending');
        act(() => { setOpenAttempt({ userId: 'owner-1', attemptId: 'a1', sourceSessionId: 'source-2', repeatTarget: newReference }); });
        await waitFor(() => expect(view.result.current).toEqual({ kind: 'ready', instruction: SPEED_TEXT }));
        await act(async () => complete(row('open_mic')));
        expect(view.result.current).toEqual({ kind: 'ready', instruction: SPEED_TEXT });
        expect(getOpenAttemptForUser('owner-1')?.sourceSessionId).toBe('source-2');
    });
    it('Focus null after reload stays unmatched; selecting the exact saved set enables the same reference', async () => {
        rowRead.mockResolvedValue(row('focus_points', null));
        await handoff(snapshot({ product: 'focus_points', focus }));
        const view = renderHook(({ selected }) => useRepeatPracticeTarget('owner-1', selected), { initialProps: { selected: null as typeof focus | null } });
        expect(view.result.current.kind).toBe('unavailable');
        view.rerender({ selected: focus });
        await waitFor(() => expect(view.result.current.kind).toBe('ready'));
        view.rerender({ selected: { ...focus, topic: 'Deliberately selected other topic' } });
        expect(view.result.current.kind).not.toBe('ready');
        expect(focus.topic).toBe('Pitch');
    });
    it('retry never adopts a changed saved action and account ABA hides an already rendered target immediately', async () => {
        await handoff();
        const view = renderHook(() => useRepeatPracticeTarget('owner-1', null));
        await waitFor(() => expect(view.result.current.kind).toBe('ready'));
        rowRead.mockResolvedValue(row('open_mic', SPEED_UP));
        act(() => { setCurrentLogin('owner-2', 200); setCurrentLogin('owner-1', 100); view.rerender(); });
        expect(view.result.current.kind).not.toBe('ready');
        await waitFor(() => expect(view.result.current.kind).toBe('unavailable'));
        act(() => { if (view.result.current.kind === 'unavailable') view.result.current.retry(); });
        await waitFor(() => expect(view.result.current.kind).toBe('unavailable'));
        expect(JSON.stringify(view.result.current)).not.toContain(SPEED_TEXT);
    });
});
