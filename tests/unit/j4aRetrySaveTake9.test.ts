/**
 * #9 (J4.a, Sam 16 Dec) — THE TAKE THE READBACK BINDS IS THE ONE TAKE THE DATABASE SAVED.
 *
 * No telemetry field carries the database session id, so the binding is corroboration under a PROVEN constraint, not an id
 * join: exactly one eligible Start press (`mic-download` on a cold model, whose one press downloads and starts, or `mic-start`),
 * no other Start control pressed by the end, the parity tap's one take wrote only the dropped session, every completion post
 * (the dropped one and the Retry) named it, the owner holds exactly that one row, and exactly one canary `session_started` was
 * sent in the take's window. Anything else is a named miss, so the readback stays unverified and the leg HOLDs.
 */
import { describe, expect, it } from 'vitest';
import { awaitRetryReceipt, j4aRetrySaveTake, retryReceiptEnvelopeJourney, retryReceiptPathCounts, retryReceiptSighting, type J4aTakeEvidence } from '../live/helpers/rwtSaveRetryAttempts';
import { bindReadbackJourneys } from '../live/helpers/rwtOracles';

const S = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const start = (attemptId: string, journeyId = 'j-1', trafficType = 'canary') => ({ event: 'session_started', at: 1, journeyId, attemptId, trafficType });
const presses = (over: Record<string, number> = {}) =>
    ({ 'mic-start': 1, 'mic-download': 0, 'mic-retry': 0, 'verdict-practice-again': 0, 'focus-points-retry': 0, ...over });
const evidence = (over: Partial<J4aTakeEvidence> = {}): J4aTakeEvidence => ({
    events: [{ event: 'telemetry_positive_control', at: 0, trafficType: 'canary' }, start('att-1')],
    fromIndex: 0, toIndex: 2,
    presses: presses(),
    takeBindings: { takes: [{ control: 'mic-start', ids: [S] }], stray: [] },
    completionSessionIds: [S, S],
    droppedSessionId: S,
    ownerSessionIds: [S],
    ...over,
});

describe('j4aRetrySaveTake: one eligible Start, one saved take, one sent Start', () => {
    it('binds the take on the warm path (mic-start) and the cold path (one mic-download press that also starts)', () => {
        expect(j4aRetrySaveTake(evidence())).toEqual({ take: { attemptId: 'att-1', journeyId: 'j-1' } });
        expect(j4aRetrySaveTake(evidence({ presses: presses({ 'mic-start': 0, 'mic-download': 1 }),
            takeBindings: { takes: [{ control: 'mic-download', ids: [S] }], stray: [] } }))).toEqual({ take: { attemptId: 'att-1', journeyId: 'j-1' } });
    });

    it('no eligible Start, or no sent Start in the window, is no_take', () => {
        expect(j4aRetrySaveTake(evidence({ presses: presses({ 'mic-start': 0 }) }))).toEqual({ reason: 'no_take' });
        expect(j4aRetrySaveTake(evidence({ events: [start('att-1')], fromIndex: 1, toIndex: 1 }))).toEqual({ reason: 'no_take' });
        // A non-canary Start is not this run's.
        expect(j4aRetrySaveTake(evidence({ events: [start('att-1', 'j-1', 'user')], fromIndex: 0, toIndex: 1 }))).toEqual({ reason: 'no_take' });
    });

    it('two eligible presses, a late extra Start of any control, or two sent Starts is ambiguous_take', () => {
        expect(j4aRetrySaveTake(evidence({ presses: presses({ 'mic-download': 1 }) }))).toEqual({ reason: 'ambiguous_take' });
        expect(j4aRetrySaveTake(evidence({ presses: presses({ 'mic-start': 2 }) }))).toEqual({ reason: 'ambiguous_take' });
        // The final parity check: a later Start (e.g. the review's practice-again) rules the window out even though it is outside it.
        expect(j4aRetrySaveTake(evidence({ presses: presses({ 'verdict-practice-again': 1 }) }))).toEqual({ reason: 'ambiguous_take' });
        expect(j4aRetrySaveTake(evidence({ presses: presses({ 'mic-retry': 1 }) }))).toEqual({ reason: 'ambiguous_take' });
        expect(j4aRetrySaveTake(evidence({ events: [start('att-1'), start('att-2')], fromIndex: 0, toIndex: 2 }))).toEqual({ reason: 'ambiguous_take' });
        // A Start for the same attempt sent twice is still two observations, not one.
        expect(j4aRetrySaveTake(evidence({ events: [start('att-1'), start('att-1')], fromIndex: 0, toIndex: 2 }))).toEqual({ reason: 'ambiguous_take' });
    });

    it('every canary Start in the window counts BEFORE identity is checked: an extra malformed Start is ambiguous_take', () => {
        const noAttempt = { event: 'session_started', at: 1, journeyId: 'j-1', trafficType: 'canary' };
        const noJourney = { event: 'session_started', at: 1, attemptId: 'att-2', trafficType: 'canary' };
        const emptyAttempt = { ...start('att-2'), attemptId: '' };
        for (const extra of [noAttempt, noJourney, emptyAttempt]) {
            expect(j4aRetrySaveTake(evidence({ events: [start('att-1'), extra], fromIndex: 0, toIndex: 2 }))).toEqual({ reason: 'ambiguous_take' });
            expect(j4aRetrySaveTake(evidence({ events: [extra, start('att-1')], fromIndex: 0, toIndex: 2 }))).toEqual({ reason: 'ambiguous_take' });
        }
        // The sole canary Start must carry its full identity; without it there is no take to bind.
        expect(j4aRetrySaveTake(evidence({ events: [noAttempt], fromIndex: 0, toIndex: 1 }))).toEqual({ reason: 'no_take' });
        expect(j4aRetrySaveTake(evidence({ events: [noJourney], fromIndex: 0, toIndex: 1 }))).toEqual({ reason: 'no_take' });
        // A non-canary Start alongside the valid one is still not this run's.
        expect(j4aRetrySaveTake(evidence({ events: [start('att-1'), start('att-2', 'j-2', 'user')], fromIndex: 0, toIndex: 2 })))
            .toEqual({ take: { attemptId: 'att-1', journeyId: 'j-1' } });
    });

    it('PO 12-20 (J4.a diagnostic): the declared take\'s receipts are counted by closed path; another take\'s apart; ids never written', () => {
        const began = { ...start('att-1'), bootId: 'b-1' };
        const receipt = (path: string | undefined, over = {}) => ({ event: 'model_attribution_receipt', bootId: 'b-1', attemptId: 'att-9',
            subjectJourneyId: 'j-1', subjectAttemptId: 'att-1', receiptPath: path, ...over });
        expect(retryReceiptPathCounts([began, receipt('retry_full_save')], 0)).toBe('first_try:0,retry_attribution:0,retry_full_save:1,other:0,other_take:0');
        expect(retryReceiptPathCounts([began, receipt('first_try'), receipt('retry_attribution'), receipt('PLANTED'), receipt(undefined)], 0))
            .toBe('first_try:1,retry_attribution:1,retry_full_save:0,other:2,other_take:0');
        // Negative controls: another take, journey or boot is never counted as the declared take's path.
        expect(retryReceiptPathCounts([began, receipt('retry_full_save', { subjectAttemptId: 'att-2' }), receipt('retry_full_save', { subjectJourneyId: 'j-2' }),
            receipt('retry_full_save', { bootId: 'b-2' })], 0)).toBe('first_try:0,retry_attribution:0,retry_full_save:0,other:0,other_take:3');
        // No single identified take: nothing is counted.
        expect(retryReceiptPathCounts([began, { ...began, attemptId: 'att-2' }, receipt('retry_full_save')], 0)).toBe('take-unidentified');
        expect(retryReceiptPathCounts([receipt('retry_full_save')], 0)).toBe('take-unidentified');
        // Before the window: not counted.
        expect(retryReceiptPathCounts([receipt('first_try'), began], 1)).toBe('first_try:0,retry_attribution:0,retry_full_save:0,other:0,other_take:0');
        expect(retryReceiptPathCounts([began, receipt('PLANTED')], 0)).not.toContain('PLANTED');
    });

    it('only the window counts: an unrelated Start before or after it does not bind, and neither does a receipt for another take', async () => {
        const events = [start('att-0'), start('att-1'), start('att-2')];
        expect(j4aRetrySaveTake(evidence({ events, fromIndex: 1, toIndex: 2 }))).toEqual({ take: { attemptId: 'att-1', journeyId: 'j-1' } });
        // Sam, 20 Dec: after the Retry Save click, only a receipt naming this take counts as this take's; any other is the family alone.
        const began = { ...start('att-1'), bootId: 'b-1' };
        const receipt = (over = {}) => ({ event: 'model_attribution_receipt', bootId: 'b-1', attemptId: 'att-9', subjectJourneyId: 'j-1', subjectAttemptId: 'att-1', ...over });
        expect(retryReceiptSighting([began, receipt()], 0, 1)).toBe('this_take');
        expect(retryReceiptSighting([began, receipt({ subjectAttemptId: 'att-2' }), receipt()], 0, 1)).toBe('this_take');
        for (const other of [{ subjectAttemptId: 'att-2' }, { subjectJourneyId: 'j-2' }, { bootId: 'b-2' }, { subjectAttemptId: undefined, attemptId: 'att-1' }]) {
            expect(retryReceiptSighting([began, receipt(other)], 0, 1)).toBe('family_only');
        }
        // No single identified take to compare with: two Starts, none, or one without its ids.
        expect(retryReceiptSighting([began, { ...began, attemptId: 'att-2' }, receipt()], 0, 2)).toBe('family_only');
        expect(retryReceiptSighting([receipt()], 0, 0)).toBe('family_only');
        expect(retryReceiptSighting([start('att-1'), receipt({ bootId: undefined })], 0, 1)).toBe('family_only');
        // A receipt sent before the click, and no receipt at all.
        expect(retryReceiptSighting([began, receipt()], 0, 2)).toBe('not_seen');
        expect(retryReceiptSighting([began], 0, 1)).toBe('not_seen');
        // The wait ends on this take's receipt, stays bounded on any other, and survives a closed page.
        const waitOn = async (answers: ReturnType<typeof retryReceiptSighting>[], closed = false) => {
            let polls = 0;
            const seen = await awaitRetryReceipt({ isClosed: () => closed, waitForTimeout: async () => { polls += 1; } },
                () => answers[Math.min(polls, answers.length - 1)], 500, 100);
            return [seen, polls];
        };
        expect(await waitOn(['not_seen', 'family_only', 'this_take'])).toEqual(['this_take', 2]);
        expect(await waitOn(['family_only'])).toEqual(['family_only', 5]);
        expect(await waitOn(['not_seen'], true)).toEqual(['not_seen', 0]);
        // Sam V2 review: with an expected path, a same-take receipt on another path does NOT end the wait (negative control);
        // only the expected path is this_take. Without one, behaviour is unchanged.
        const full = receipt({ receiptPath: 'retry_full_save' }), attr = receipt({ receiptPath: 'retry_attribution' });
        expect(retryReceiptSighting([began, attr], 0, 1, 'retry_full_save')).toBe('this_take_other_path');
        expect(retryReceiptSighting([began, attr, full], 0, 1, 'retry_full_save')).toBe('this_take');
        expect(retryReceiptSighting([began, receipt({ receiptPath: 'retry_full_save', subjectAttemptId: 'att-2' })], 0, 1, 'retry_full_save')).toBe('family_only');
        expect(retryReceiptSighting([began, attr], 0, 1)).toBe('this_take');
        expect(await waitOn(['this_take_other_path'])).toEqual(['this_take_other_path', 5]);
        expect(await waitOn(['this_take_other_path', 'this_take'])).toEqual(['this_take', 1]);
    });

    it('a swapped or unproven database take is db_take_mismatch, even when telemetry and the one-take count look valid', () => {
        expect(j4aRetrySaveTake(evidence({ droppedSessionId: null }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ ownerSessionIds: [S2] }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ ownerSessionIds: [S, S2] }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ ownerSessionIds: null }))).toEqual({ reason: 'db_take_mismatch' });
        // The Retry named another session.
        expect(j4aRetrySaveTake(evidence({ completionSessionIds: [S, S2] }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ completionSessionIds: [S, null] }))).toEqual({ reason: 'db_take_mismatch' });
        // The dropped post alone is not a Retry.
        expect(j4aRetrySaveTake(evidence({ completionSessionIds: [S] }))).toEqual({ reason: 'db_take_mismatch' });
        // The parity tap's one take wrote another id, a second id, or nothing; or a stray save happened.
        expect(j4aRetrySaveTake(evidence({ takeBindings: { takes: [{ control: 'mic-start', ids: [S2] }], stray: [] } }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ takeBindings: { takes: [{ control: 'mic-start', ids: [S, S2] }], stray: [] } }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ takeBindings: { takes: [{ control: 'mic-start', ids: [] }], stray: [] } }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ takeBindings: { takes: [{ control: 'mic-start', ids: [S] }], stray: [S2] } }))).toEqual({ reason: 'db_take_mismatch' });
        expect(j4aRetrySaveTake(evidence({ takeBindings: { takes: [], stray: [] } }))).toEqual({ reason: 'db_take_mismatch' });
    });
});

describe('bindReadbackJourneys: the J4.a retrySave binding', () => {
    const events = [start('att-1')];
    it('binds the retry_full_save_receipt stage to the proven take, with its attempt', () => {
        const plan = bindReadbackJourneys(events, { recording: [], feedback: false, retrySave: { take: { attemptId: 'att-1', journeyId: 'j-1' } } });
        expect(plan.journeys).toEqual([{ journeyId: 'j-1', stages: ['retry_full_save_receipt'], attemptIds: ['att-1'] }]);
        expect(plan.missingBindings).toEqual([]);
    });

    it('an unproven take is a named missing binding with its reason, never an empty or guessed one', () => {
        for (const reason of ['no_take', 'ambiguous_take', 'db_take_mismatch'] as const) {
            const plan = bindReadbackJourneys(events, { recording: [], feedback: false, retrySave: { reason } });
            expect(plan.journeys).toEqual([]);
            expect(plan.missingBindings).toEqual(['retry_save']);
            expect(plan.bindingReasons).toEqual({ retry_save: reason });
        }
    });

    it('UNCHANGED-LEG CONTROL: a plan without retrySave (J4.b, J5–J7) reads exactly as before', () => {
        expect(bindReadbackJourneys(events, { recording: [], feedback: false })).toEqual({ journeys: [], reportedJourneyIds: ['j-1'], missingBindings: [] });
    });
    it('#2262 J4.a diagnostic: the envelope journey the receipts naming the take went out under (closed words; negative controls)', () => {
        const began = { ...start('att-1'), bootId: 'b-1' };
        const r = (journeyId: string | undefined, over = {}) => ({ event: 'model_attribution_receipt', bootId: 'b-1', journeyId,
            subjectJourneyId: 'j-1', subjectAttemptId: 'att-1', receiptPath: 'retry_full_save', ...over });
        expect(retryReceiptEnvelopeJourney([began, r('j-1')], 0, 1)).toBe('same-journey');
        expect(retryReceiptEnvelopeJourney([began, r('j-2')], 0, 1)).toBe('other-journey');
        // Sam (6cd2a664): a missing or blank envelope journey is unresolved, never inferred to be another journey.
        expect(retryReceiptEnvelopeJourney([began, r(undefined)], 0, 1)).toBe('envelope-unknown');
        expect(retryReceiptEnvelopeJourney([began, r('  ')], 0, 1)).toBe('envelope-unknown');
        expect(retryReceiptEnvelopeJourney([began, r('j-1'), r(undefined)], 0, 1)).toBe('envelope-unknown');
        expect(retryReceiptEnvelopeJourney([began, r('j-2'), r('')], 0, 1)).toBe('envelope-unknown');
        expect(retryReceiptEnvelopeJourney([began, r('j-1'), r('j-2')], 0, 1)).toBe('mixed');
        // Receipts naming another take, another boot, or sent before the retry are not this take's.
        expect(retryReceiptEnvelopeJourney([began, r('j-1', { subjectAttemptId: 'att-2' }), r('j-1', { bootId: 'b-2' })], 0, 1)).toBe('none');
        expect(retryReceiptEnvelopeJourney([began, r('j-2')], 0, 2)).toBe('none');
        expect(retryReceiptEnvelopeJourney([r('j-1')], 0, 0)).toBe('take-unidentified');
        expect(retryReceiptEnvelopeJourney([began, { ...began }, r('j-1')], 0, 2)).toBe('take-unidentified');
    });
});
