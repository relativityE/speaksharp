// @vitest-environment node
/**
 * J1.b D2 (PO 2026-12-20, three conditions; Sam's gate review): the retention-succession row, the scripted-change precondition
 * and the repeat's audio source. Pure verdicts plus a fake page for the completion observer.
 */
import { describe, expect, it } from 'vitest';
import {
    COMPLETION_RPC_PATH, coachableFillerTotal, coachingNamesFillers, observeCompletions, observeRetention, retentionSuccessionVerdict,
    paceChangeVerdict, savedEndingHeard, scriptedChangeVerdict, type CompletionExchange, type RetentionObservation,
} from '../live/helpers/rwtRetentionSuccession';
import { armRepeatMicSource, disarmRepeatMicSource, repeatAudioOf } from '../live/helpers/rwtRepeatMicSource';
import { fileURLToPath } from 'node:url';

const B = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const U = '33333333-3333-4333-8333-333333333333';
const present = (at: number): RetentionObservation => ({ at, kind: 'present' });
const expired = (at: number): RetentionObservation => ({ at, kind: 'expired' });
const save = (o: Partial<CompletionExchange> = {}): CompletionExchange => ({ sessionId: C, requestedAt: 200, respondedAt: 260, httpStatus: 200, ...o });
const base = { predecessorId: B, persistedSuccessorId: C, before: present(100), completions: [save()], after: expired(300) };

describe('retentionSuccessionVerdict (condition 1)', () => {
    it('PASS: present before the successor save began, expired on the first read after its own acknowledgement', () => {
        const v = retentionSuccessionVerdict(base);
        expect(v.verdict).toBe('PASS');
        expect(v.evidence).toMatchObject({ beforePrecedesSuccessorSave: true, afterFollowsAck: true, successorAcknowledged: true });
    });
    it('FAIL: deleted before the successor save began (a take the user still had)', () => {
        expect(retentionSuccessionVerdict({ ...base, before: expired(100) })).toMatchObject({ verdict: 'FAIL', reason: 'deleted-before-successor-save' });
    });
    it('FAIL: still retained after the acknowledged successor save', () => {
        expect(retentionSuccessionVerdict({ ...base, after: present(300) })).toMatchObject({ verdict: 'FAIL', reason: 'retained-after-successor-save' });
        // Sam D2 review: residue after the acknowledged successor save FAILs (not PASS, not HOLD); before it, it is early deletion.
        const residue = (at: number) => ({ at, kind: 'expired-with-residue' as const, residue: 'coaching' as const });
        expect(retentionSuccessionVerdict({ ...base, after: residue(300) })).toMatchObject({ verdict: 'FAIL', reason: 'residue-after-expiry', evidence: { residue: 'coaching' } });
        expect(retentionSuccessionVerdict({ ...base, before: residue(100) })).toMatchObject({ verdict: 'FAIL', reason: 'deleted-before-successor-save' });
    });
    it('Sam (6cd2a664): early deletion FAILs only on complete known save order; with no observed successor save it HOLDs', () => {
        const residue = (at: number) => ({ at, kind: 'expired-with-residue' as const, residue: 'inputs' as const });
        for (const before of [expired(100), residue(100)]) {
            expect(retentionSuccessionVerdict({ ...base, before, completions: [] })).toMatchObject({ verdict: 'HOLD', reason: 'save-order-unknown' });
            // Another session's save POST is not C's: still unknown order.
            expect(retentionSuccessionVerdict({ ...base, before, completions: [save({ sessionId: B })] })).toMatchObject({ verdict: 'HOLD', reason: 'save-order-unknown' });
            // An expired read that resolved AFTER C's save request began is not early: HOLD, never FAIL.
            expect(retentionSuccessionVerdict({ ...base, before: { ...before, at: 250 } })).toMatchObject({ verdict: 'HOLD', reason: 'before-not-before-successor-save' });
        }
    });
    it('Sam (6cd2a664): the reads are this witness\'s own, and the evidence says so (no all-reader firstness claim)', () => {
        expect(retentionSuccessionVerdict(base).evidence).toMatchObject({ readOrder: 'retention-witness-own-reads' });
        expect(retentionSuccessionVerdict({ ...base, before: null }).evidence).toMatchObject({ readOrder: 'retention-witness-own-reads' });
    });
    it('HOLD: the successor save is not proven (no POST, a failed response, no response)', () => {
        expect(retentionSuccessionVerdict({ ...base, completions: [] }).reason).toBe('successor-save-not-observed');
        expect(retentionSuccessionVerdict({ ...base, completions: [save({ httpStatus: 500 })] }).reason).toBe('successor-save-unconfirmed');
        expect(retentionSuccessionVerdict({ ...base, completions: [save({ respondedAt: null, httpStatus: null })] }).reason).toBe('successor-save-unconfirmed');
    });
    it('HOLD: the acknowledgement is for another session than the one the page persisted', () => {
        const v = retentionSuccessionVerdict({ ...base, completions: [save({ sessionId: B }), save({ sessionId: 'other' })] });
        expect(v).toMatchObject({ verdict: 'HOLD', reason: 'successor-save-not-observed' });
    });
    it('HOLD: an expired read that resolved AFTER the successor save began is not called early deletion (ambiguous race)', () => {
        expect(retentionSuccessionVerdict({ ...base, before: expired(250) })).toMatchObject({ verdict: 'HOLD', reason: 'before-not-before-successor-save' });
    });
    it('HOLD: an after-read that started before the acknowledgement proves nothing', () => {
        expect(retentionSuccessionVerdict({ ...base, after: expired(250) })).toMatchObject({ verdict: 'HOLD', reason: 'after-not-after-ack' });
    });
    it('HOLD: unreadable, identity-mismatched or unidentified takes', () => {
        expect(retentionSuccessionVerdict({ ...base, before: null }).reason).toBe('before-unreadable');
        expect(retentionSuccessionVerdict({ ...base, before: { at: 100, kind: 'unreadable' } }).reason).toBe('before-unreadable');
        expect(retentionSuccessionVerdict({ ...base, before: { at: 100, kind: 'identity-contradiction' } }).reason).toBe('before-identity-mismatch');
        expect(retentionSuccessionVerdict({ ...base, after: { at: 300, kind: 'identity-contradiction' } }).reason).toBe('after-identity-mismatch');
        expect(retentionSuccessionVerdict({ ...base, after: null }).reason).toBe('after-unreadable');
        expect(retentionSuccessionVerdict({ ...base, persistedSuccessorId: null }).reason).toBe('takes-not-identified');
        expect(retentionSuccessionVerdict({ ...base, persistedSuccessorId: B }).reason).toBe('successor-is-predecessor');
    });
});

describe('observeRetention: the owner-bound read classified by the database\'s own retention state', () => {
    const row = (o: Record<string, unknown> = {}) => ({ ok: true as const, row: { id: B, user_id: U, status: 'completed', transcript_state: 'available',
        transcript: 'some words', created_at: '2026-12-20T21:00:00Z', ai_suggestions: null, ...o } });
    it('available → present; expired with NULL text → expired; another session or owner → identity-contradiction', () => {
        expect(observeRetention(row(), { sessionId: B, uid: U }, 1).kind).toBe('present');
        expect(observeRetention(row({ transcript_state: 'expired', transcript: null }), { sessionId: B, uid: U }, 1).kind).toBe('expired');
        expect(observeRetention(row({ id: C }), { sessionId: B, uid: U }, 1).kind).toBe('identity-contradiction');
        expect(observeRetention(row({ user_id: 'someone-else' }), { sessionId: B, uid: U }, 1).kind).toBe('identity-contradiction');
        expect(observeRetention({ ok: false }, { sessionId: B, uid: U }, 1).kind).toBe('unreadable');
    });
    it('Sam D2 review: marked expired yet still readable inputs and/or coaching is residue, never a clean expiry', () => {
        const PAIR = { what_worked: 'You paused well.', what_to_try_next: 'Drop the um.' };
        const obs = (o: Record<string, unknown>) => observeRetention(row({ transcript_state: 'expired', ...o }), { sessionId: B, uid: U }, 1);
        expect(obs({ transcript: 'kept' })).toEqual({ at: 1, kind: 'expired-with-residue', residue: 'inputs' });
        expect(obs({ transcript: null, ai_suggestions: PAIR })).toEqual({ at: 1, kind: 'expired-with-residue', residue: 'coaching' });
        expect(obs({ transcript: 'kept', ai_suggestions: PAIR })).toEqual({ at: 1, kind: 'expired-with-residue', residue: 'inputs-and-coaching' });
        // A partial or malformed leftover is still residue.
        expect(obs({ transcript: null, ai_suggestions: { what_worked: 'You paused well.' } }).kind).toBe('expired-with-residue');
        // Clean expiry (null text, no coaching) is unchanged; blank text is not readable content.
        expect(obs({ transcript: null, ai_suggestions: null }).kind).toBe('expired');
        expect(obs({ transcript: '   ' }).kind).not.toBe('expired-with-residue');
        // Another session or owner is never judged for residue.
        expect(observeRetention(row({ id: C, transcript_state: 'expired', transcript: 'kept' }), { sessionId: B, uid: U }, 1).kind).toBe('identity-contradiction');
    });
});

describe('observeCompletions: the session id the BODY named, and its own response', () => {
    it('records completion POSTs only, with status and order; dispose removes both listeners', () => {
        const handlers = new Map<string, (x: unknown) => void>();
        const page = { on: (e: string, h: (x: unknown) => void) => { handlers.set(e, h); }, off: (e: string) => { handlers.delete(e); } };
        let t = 0;
        const obs = observeCompletions(page as never, () => ++t);
        const req = (path: string, body: unknown) => ({ method: () => 'POST', url: () => `https://x.supabase.co${path}`, postData: () => JSON.stringify(body) });
        const done = req(COMPLETION_RPC_PATH, { p_session_id: C, p_status: 'completed' });
        handlers.get('request')!(done);
        handlers.get('request')!(req('/rest/v1/rpc/other', { p_session_id: C }));
        handlers.get('response')!({ request: () => done, status: () => 200 });
        expect(obs.exchanges()).toEqual([{ sessionId: C, requestedAt: 1, respondedAt: 2, httpStatus: 200 }]);
        obs.dispose();
        expect(handlers.size).toBe(0);
    });
});

describe('scriptedChangeVerdict (condition 2): different pairs over unchanged behaviour prove nothing', () => {
    const ok = { repeatAudio: 'fixture' as const, firstNamesFillers: true, firstCoachable: 7, repeatCoachable: 0 };
    it('PASS only with the fixture heard, fillers dropped and the first coaching on fillers', () => {
        expect(scriptedChangeVerdict(ok).verdict).toBe('PASS');
    });
    it('HOLD: device, mixed or unknown repeat audio; equal totals; first coaching not on fillers; unread totals', () => {
        expect(scriptedChangeVerdict({ ...ok, repeatAudio: 'device' }).reason).toBe('repeat-audio-device');
        expect(scriptedChangeVerdict({ ...ok, repeatAudio: 'mixed' }).reason).toBe('repeat-audio-mixed');
        expect(scriptedChangeVerdict({ ...ok, repeatCoachable: 7 }).reason).toBe('behaviour-not-changed');
        expect(scriptedChangeVerdict({ ...ok, firstNamesFillers: false }).reason).toBe('first-coaching-not-on-fillers');
        expect(scriptedChangeVerdict({ ...ok, firstCoachable: null }).reason).toBe('filler-totals-unread');
    });
    it('coachable total is um + uh + ah + "you know" (PO 2026-12-23), never a discourse marker; malformed counts are unread', () => {
        expect(coachableFillerTotal({ um: 4, uh: 0, ah: 3, you_know: 1, so: 5, like: 2 })).toBe(8);
        expect(coachableFillerTotal({})).toBe(0);
        expect(coachableFillerTotal({ um: -1 })).toBeNull();
        expect(coachableFillerTotal(null)).toBeNull();
    });
    it('coaching names fillers as a boolean only', () => {
        expect(coachingNamesFillers({ well: 'Clear structure.', next: 'Pause instead of saying um.' })).toBe(true);
        expect(coachingNamesFillers({ well: 'Clear structure.', next: 'Slow down at the close.' })).toBe(false);
        expect(coachingNamesFillers(null)).toBeNull();
    });
});

describe('repeatAudioOf: the repeat heard exactly one fixture-served acquisition', () => {
    it('fixture only for one new fixture acquisition that the source served once', () => {
        expect(repeatAudioOf(['device', 'device'], ['device', 'device', 'fixture'], 1)).toBe('fixture');
    });
    it('a reused or stale device mic, none, several, or an unreadable log is never fixture', () => {
        expect(repeatAudioOf(['device'], ['device', 'device'], 0)).toBe('device');
        expect(repeatAudioOf(['device'], ['device'], 0)).toBe('none');
        expect(repeatAudioOf(['device'], ['device', 'fixture', 'fixture'], 2)).toBe('mixed');
        expect(repeatAudioOf(['device'], ['device', 'fixture'], null)).toBe('unknown');
        expect(repeatAudioOf(null, ['fixture'], 1)).toBe('unknown');
    });
});

describe('arm/disarm in the live document (offline fake page; the browser body is exercised by the live run)', () => {
    const fixturePath = fileURLToPath(new URL('../fixtures/rwt/open_mic_repeat_tts.wav', import.meta.url));
    it('arm routes the pinned bytes then installs in the current document; disarm restores and unroutes', async () => {
        const calls: string[] = [];
        let routedBytes = 0;
        const page = {
            route: async (_glob: string, handler: (r: unknown) => unknown) => {
                calls.push('route');
                await handler({ fulfill: (o: { body: Buffer }) => { routedBytes = o.body.length; } });
            },
            evaluate: async () => { calls.push('evaluate'); return calls.filter((c) => c === 'evaluate').length === 1 ? 55.985 : 1; },
            unroute: async () => { calls.push('unroute'); },
        };
        expect(await armRepeatMicSource(page as never, fixturePath)).toEqual({ decodedSeconds: 55.985 });
        expect(routedBytes).toBe(1791564);
        expect(await disarmRepeatMicSource(page as never)).toBe(1);
        expect(calls).toEqual(['route', 'evaluate', 'evaluate', 'unroute']);
    });
    it('disarm on a page that cannot evaluate reports null (unknown), never a served count', async () => {
        const page = { evaluate: async () => { throw new Error('closed'); }, unroute: async () => undefined };
        expect(await disarmRepeatMicSource(page as never)).toBeNull();
    });
});

describe('paceChangeVerdict (J1.b, PO 2026-12-22): fast baseline B, then an in-band repeat C', () => {
    const pairB = { well: 'You kept a clear structure.', next: 'Slow toward 150 words per minute.' };
    const pairC = { well: 'Your pace stayed in range.', next: 'Keep this pace next time.' };
    const ok = {
        baselineAudio: 'fixture' as const, repeatAudio: 'fixture' as const,
        baseline: { id: B, wpm: 186, actionCode: 'SLOW_DOWN' }, repeat: { id: C, wpm: 141, actionCode: 'MAINTAIN' },
        baselinePair: pairB, repeatPair: pairC, repeatEndingSaved: true as boolean | null,
    };
    it('PASS only: distinct takes, both fixtures heard, B fast with SLOW_DOWN, C in band with MAINTAIN, pairs bound and different', () => {
        expect(paceChangeVerdict(ok)).toEqual({ verdict: 'PASS', reason: 'pace-change-proven' });
        expect(paceChangeVerdict({ ...ok, repeat: { id: C, wpm: 150, actionCode: 'MAINTAIN' } }).verdict).toBe('PASS');
        expect(paceChangeVerdict({ ...ok, repeat: { id: C, wpm: 130, actionCode: 'MAINTAIN' } }).verdict).toBe('PASS');
    });
    it('negative control: the reverse direction (in band, then too fast: the user got worse) never PASSes', () => {
        const reverse = { ...ok, baseline: { id: B, wpm: 141, actionCode: 'MAINTAIN' }, repeat: { id: C, wpm: 186, actionCode: 'SLOW_DOWN' } };
        expect(paceChangeVerdict(reverse)).toEqual({ verdict: 'HOLD', reason: 'baseline-not-fast' });
    });
    it('HOLD: a repeat outside 130-150 (still fast, or overcorrected slow)', () => {
        expect(paceChangeVerdict({ ...ok, repeat: { id: C, wpm: 162, actionCode: 'SLOW_DOWN' } }).reason).toBe('repeat-not-in-band');
        expect(paceChangeVerdict({ ...ok, repeat: { id: C, wpm: 120, actionCode: 'SPEED_UP' } }).reason).toBe('repeat-not-in-band');
    });
    it('FAIL: a saved action that contradicts its own saved pace (the product rule), on either take', () => {
        expect(paceChangeVerdict({ ...ok, baseline: { id: B, wpm: 186, actionCode: 'MAINTAIN' } })).toEqual({ verdict: 'FAIL', reason: 'baseline-action-contradicts-pace' });
        expect(paceChangeVerdict({ ...ok, repeat: { id: C, wpm: 141, actionCode: 'SLOW_DOWN' } })).toEqual({ verdict: 'FAIL', reason: 'repeat-action-contradicts-pace' });
    });
    it('HOLD: no pace-scored action (too little speech, or unread)', () => {
        expect(paceChangeVerdict({ ...ok, baseline: { id: B, wpm: 186, actionCode: 'RECORD_BASELINE' } }).reason).toBe('baseline-action-not-pace-scored');
        expect(paceChangeVerdict({ ...ok, repeat: { id: C, wpm: 141, actionCode: null } }).reason).toBe('repeat-action-not-pace-scored');
    });
    it('HOLD: identical coaching on both takes, or a pair not bound to its own take', () => {
        expect(paceChangeVerdict({ ...ok, repeatPair: { well: ` ${pairB.well}`, next: pairB.next } }).reason).toBe('pairs-identical');
        expect(paceChangeVerdict({ ...ok, baselinePair: null }).reason).toBe('pairs-unbound');
        expect(paceChangeVerdict({ ...ok, repeatPair: null }).reason).toBe('pairs-unbound');
    });
    it('HOLD: B unread (already expired) or C unread; the same session for both takes', () => {
        expect(paceChangeVerdict({ ...ok, baseline: null }).reason).toBe('baseline-unread');
        expect(paceChangeVerdict({ ...ok, repeat: null }).reason).toBe('repeat-unread');
        expect(paceChangeVerdict({ ...ok, repeat: { ...ok.repeat, id: B } }).reason).toBe('takes-not-distinct');
    });
    it('HOLD: device, mixed, none or unknown audio on either take; an unmeasured pace', () => {
        expect(paceChangeVerdict({ ...ok, baselineAudio: 'device' }).reason).toBe('baseline-audio-device');
        expect(paceChangeVerdict({ ...ok, baselineAudio: 'unknown' }).reason).toBe('baseline-audio-unknown');
        expect(paceChangeVerdict({ ...ok, repeatAudio: 'mixed' }).reason).toBe('repeat-audio-mixed');
        expect(paceChangeVerdict({ ...ok, repeatAudio: 'none' }).reason).toBe('repeat-audio-none');
        expect(paceChangeVerdict({ ...ok, baseline: { id: B, wpm: null, actionCode: 'SLOW_DOWN' } }).reason).toBe('pace-unread');
        expect(paceChangeVerdict({ ...ok, repeat: { id: C, wpm: 0, actionCode: 'MAINTAIN' } }).reason).toBe('pace-unread');
    });
});

describe('J1.b pace proof: the repeat\'s whole clip was saved (PO 2026-12-22, C-only 60 s window)', () => {
    const spoken = 'Everyone should know what comes next and who can help.';
    it('HOLD in the verdict when C\'s saved ending is missing or unread', () => {
        const base = {
            baselineAudio: 'fixture' as const, repeatAudio: 'fixture' as const,
            baseline: { id: B, wpm: 186, actionCode: 'SLOW_DOWN' }, repeat: { id: C, wpm: 141, actionCode: 'MAINTAIN' },
            baselinePair: { well: 'a', next: 'b' }, repeatPair: { well: 'c', next: 'd' },
        };
        expect(paceChangeVerdict({ ...base, repeatEndingSaved: false }).reason).toBe('repeat-ending-not-saved');
        expect(paceChangeVerdict({ ...base, repeatEndingSaved: null }).reason).toBe('repeat-ending-unread');
    });
    it('true only when the last fixture words are the last saved words (case, punctuation and a little slack ignored)', () => {
        expect(savedEndingHeard('... and who can help', spoken)).toBe(true);
        expect(savedEndingHeard('...and WHO can help. Okay', spoken)).toBe(true);
    });
    it('NEGATIVE: a clip cut before its end, the ending far from the end, or an unread transcript is never true', () => {
        expect(savedEndingHeard('everyone should know what comes next and', spoken)).toBe(false);
        expect(savedEndingHeard('who can help and then many more words were spoken here', spoken)).toBe(false);
        expect(savedEndingHeard(null, spoken)).toBeNull();
        expect(savedEndingHeard('who can help', 'help')).toBeNull();
    });
});
