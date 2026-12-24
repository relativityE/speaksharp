// @vitest-environment node
/**
 * Three legs of one run (set-sweep-fix SW; the PM's ruling, option A, narrowly): a 42501 on the run-wide SWEEP's own delete is accepted
 * only for an id this sweep's own successful resume answer (this run and attempt) returned exactly once, from a delete that presented
 * the very secret that resume call re-keyed the claim to (CB), with its Auth
 * deletion confirmed, a counted zero residue and a fresh owner-bound zero journal readback taken AFTER the denial. Everything else
 * is HOLD (not proven) or FAIL (wrong scope, foreign or duplicate id, nonzero, other error). The pure verdict; its wiring is in
 * runOwnedCleanupJournalSweepRace.test.ts and the real-SQL interleaving in tests/db/save-journal-run-sweep-race-realpg.test.mjs.
 */
import { describe, expect, it } from 'vitest';
import { canonicalRunKey, type FreshJournalReadback } from '../live/helpers/saveJournalDenialVerdict';
import { sweepDenialSettledVerdict, type SweepDenialVerdict } from '../live/helpers/saveJournalSweepDenialVerdict';

const RUN = { repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
    runId: '51100986170', runAttempt: '1', role: 'rwt-journey' };
const A = '00000000-0000-4000-8000-00000000000a';
const Z = '00000000-0000-4000-8000-00000000000f';
const T = 1_000; // the denial came back at T; the resume answer at T - 50
const CLAIM = 'c'.repeat(64); // the SHA-256 of the secret this sweep presented to its resume call

type VerdictInput = Parameters<typeof sweepDenialSettledVerdict>[0];
const readback = (o: Partial<Extract<FreshJournalReadback, { status: 'read' }>> = {}): FreshJournalReadback =>
    ({ status: 'read', run: canonicalRunKey(RUN), ownerId: A, count: 0, readAt: T + 5, ...o });
const proven = (): VerdictInput => ({
    denial: { code: '42501', at: T },
    authority: { binding: RUN, ids: [Z, A], answeredAt: T - 50, claimId: CLAIM },
    target: { binding: RUN, ownerId: A },
    deletion: { ownerId: A, provenAt: T + 2 },
    residue: { ownerId: A, count: 0, readAt: T - 20 },
    readback: readback(),
    presentedClaimId: CLAIM,
});
const verdict = (o: Partial<VerdictInput> = {}) => sweepDenialSettledVerdict({ ...proven(), ...o });
/** Judge every case, then compare the whole labelled list (a mismatch names its case; no message argument to expect). */
const judgeAll = (cases: ReadonlyArray<readonly [string, Partial<VerdictInput>, SweepDenialVerdict]>) => ({
    got: cases.map(([label, o]) => [label, verdict(o)] as const),
    want: cases.map(([label, , v]) => [label, v] as const),
});
const FAIL = (reason: Extract<SweepDenialVerdict, { verdict: 'FAIL' }>['reason']): SweepDenialVerdict => ({ verdict: 'FAIL', reason });
const HOLD = (reason: Extract<SweepDenialVerdict, { verdict: 'HOLD' }>['reason']): SweepDenialVerdict => ({ verdict: 'HOLD', reason });

describe('sweepDenialSettledVerdict: a sweep\'s 42501 is never success by itself', () => {
    it('PASS only on the fully proven case: an id of this sweep\'s own answer, deletion confirmed, residue zero, fresh zero readback after', () => {
        expect(verdict()).toEqual({ verdict: 'PASS', reason: 'accepted_proven_scope_zero_readback' });
    });

    it('CB: the delete must present the secret this sweep\'s resume call re-keyed the claim to; another claim FAILs, an unknown one HOLDs', () => {
        const unknown: unknown[] = [null, undefined, '', 7];
        const { got, want } = judgeAll([
            ['presented another claim', { presentedClaimId: 'd'.repeat(64) }, FAIL('wrong_claim')],
            ['answer re-keyed to another claim', { authority: { binding: RUN, ids: [Z, A], answeredAt: T - 50, claimId: 'd'.repeat(64) } }, FAIL('wrong_claim')],
            ['presented another claim, no deletion proof', { presentedClaimId: 'd'.repeat(64), deletion: null }, FAIL('wrong_claim')],
            ['presented another claim, nothing read back', { presentedClaimId: 'd'.repeat(64), residue: null, readback: null }, FAIL('wrong_claim')],
            ...unknown.map((claimId) => [`answer claim ${String(claimId)}`, { authority: { binding: RUN, ids: [Z, A], answeredAt: T - 50, claimId } }, HOLD('authority_claim_missing')] as const),
            ...unknown.map((presentedClaimId) => [`presented digest ${String(presentedClaimId)}`, { presentedClaimId }, HOLD('claim_digest_unknown')] as const),
            ['the claim this answer re-keyed', { presentedClaimId: CLAIM }, { verdict: 'PASS', reason: 'accepted_proven_scope_zero_readback' }],
        ]);
        expect(got).toEqual(want);
    });

    it('FAIL on the authority: a foreign or duplicate id, another attempt, another run', () => {
        const { got, want } = judgeAll([
            ['foreign id', { authority: { binding: RUN, ids: [Z], answeredAt: T - 50, claimId: CLAIM } }, FAIL('foreign_id')],
            ['empty answer', { authority: { binding: RUN, ids: [], answeredAt: T - 50, claimId: CLAIM } }, FAIL('foreign_id')],
            ['duplicate id', { authority: { binding: RUN, ids: [A, Z, A], answeredAt: T - 50, claimId: CLAIM } }, FAIL('duplicate_id')],
            ['attempt 2\'s answer', { authority: { binding: { ...RUN, runAttempt: '2' }, ids: [A], answeredAt: T - 50, claimId: CLAIM } }, FAIL('wrong_attempt')],
            ['attempt 2\'s target', { target: { binding: { ...RUN, runAttempt: '2' }, ownerId: A } }, FAIL('wrong_attempt')],
            ['another run', { authority: { binding: { ...RUN, runId: '51100986171' }, ids: [A], answeredAt: T - 50, claimId: CLAIM } }, FAIL('wrong_run')],
            ['another workflow', { authority: { binding: { ...RUN, workflow: 'x' }, ids: [A], answeredAt: T - 50, claimId: CLAIM } }, FAIL('wrong_run')],
            ['readback of attempt 2', { readback: readback({ run: canonicalRunKey({ ...RUN, runAttempt: '2' }) }) }, FAIL('wrong_run')],
        ]);
        expect(got).toEqual(want);
    });

    it('FAIL on another owner, residue present, a nonzero journal, or any other error code', () => {
        const codes: unknown[] = ['42P01', '23503', '55000', '42883', 'P0002', '54000', '', undefined, null, 42501];
        const { got, want } = judgeAll([
            ['readback owner', { readback: readback({ ownerId: Z }) }, FAIL('wrong_owner')],
            ['deletion owner', { deletion: { ownerId: Z, provenAt: T + 2 } }, FAIL('wrong_owner')],
            ['residue owner', { residue: { ownerId: Z, count: 0, readAt: T - 20 } }, FAIL('wrong_owner')],
            ['residue 1', { residue: { ownerId: A, count: 1, readAt: T - 20 } }, FAIL('residue_present')],
            ['journal 1', { readback: readback({ count: 1 }) }, FAIL('journal_nonzero')],
            ['journal 2', { readback: readback({ count: 2 }) }, FAIL('journal_nonzero')],
            ['no denial', { denial: null }, FAIL('not_sweep_denial')],
            ...codes.map((code) => [`code ${String(code)}`, { denial: { code, at: T } }, FAIL('not_sweep_denial')] as const),
        ]);
        expect(got).toEqual(want);
    });

    it('HOLD when the authority or target is missing or malformed', () => {
        const { got, want } = judgeAll([
            ['no authority', { authority: null }, HOLD('authority_missing')],
            ['empty binding', { authority: { binding: {}, ids: [A], answeredAt: T - 50, claimId: CLAIM } }, HOLD('authority_missing')],
            ['ids not a list', { authority: { binding: RUN, ids: { count: 1 }, answeredAt: T - 50, claimId: CLAIM } }, HOLD('authority_malformed')],
            ['ids not strings', { authority: { binding: RUN, ids: [A, 7], answeredAt: T - 50, claimId: CLAIM } }, HOLD('authority_malformed')],
            ['no target', { target: null }, HOLD('target_missing')],
            ['target without owner', { target: { binding: RUN, ownerId: '' } }, HOLD('target_missing')],
        ]);
        expect(got).toEqual(want);
    });

    it('HOLD when the deletion, the residue or the readback is missing, uncounted or out of order', () => {
        const uncounted: unknown[] = [null, undefined, -1, 0.5, '0', Number.NaN];
        const { got, want } = judgeAll([
            ['denial time', { denial: { code: '42501', at: Number.NaN } }, HOLD('denial_time_unknown')],
            ['answer after the denial', { authority: { binding: RUN, ids: [A], answeredAt: T + 1, claimId: CLAIM } }, HOLD('authority_time_unknown')],
            ['answer time unknown', { authority: { binding: RUN, ids: [A], answeredAt: Number.NaN, claimId: CLAIM } }, HOLD('authority_time_unknown')],
            ['no deletion', { deletion: null }, HOLD('deletion_unproven')],
            ['deletion before the answer', { deletion: { ownerId: A, provenAt: T - 60 } }, HOLD('deletion_stale')],
            ['no residue', { residue: null }, HOLD('residue_unread')],
            ...uncounted.map((count) => [`residue ${String(count)}`, { residue: { ownerId: A, count, readAt: T - 20 } }, HOLD('residue_uncounted')] as const),
            ['residue before the answer', { residue: { ownerId: A, count: 0, readAt: T - 60 } }, HOLD('residue_stale')],
            ['residue after the denial', { residue: { ownerId: A, count: 0, readAt: T + 1 } }, HOLD('residue_stale')],
            ['no readback', { readback: null }, HOLD('readback_missing')],
            ['unreadable', { readback: { status: 'unreadable' } }, HOLD('readback_unreadable')],
            ...uncounted.map((count) => [`readback ${String(count)}`, { readback: readback({ count }) }, HOLD('readback_uncounted')] as const),
            ['readback before the denial', { readback: readback({ readAt: T - 1 }) }, HOLD('readback_stale')],
            ['readback at the denial', { readback: readback({ readAt: T }) }, HOLD('readback_stale')],
        ]);
        expect(got).toEqual(want);
    });

    it('a FAIL is never softened to HOLD by something else missing', () => {
        const { got, want } = judgeAll([
            ['foreign, no deletion', { deletion: null, authority: { binding: RUN, ids: [Z], answeredAt: T - 50, claimId: CLAIM } }, FAIL('foreign_id')],
            ['nonzero, no residue', { residue: null, readback: readback({ count: 3, readAt: T - 1 }) }, FAIL('journal_nonzero')],
            ['wrong attempt, no readback', { readback: null, target: { binding: { ...RUN, runAttempt: '2' }, ownerId: A } }, FAIL('wrong_attempt')],
        ]);
        expect(got).toEqual(want);
    });
});
