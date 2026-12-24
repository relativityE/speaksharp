// @vitest-environment node
/**
 * w7-time §1b (nightly audit Dec 23), the PM's ruling, option 1 narrowly: a 42501 on a leg's OWN save-journal delete is accepted
 * only when the secret the delete presented is the claim the proof names (CB), this exact run, leg, owner and claim's deletion is
 * proven, there is no residue, and a fresh owner-bound journal readback taken AFTER the denial is exactly zero. Everything else is HOLD (not proven) or FAIL (wrong scope, nonzero, other
 * error). The pure verdict; its wiring and the two-leg interleaving are in runOwnedCleanupJournalSweepRace.test.ts and
 * tests/db/save-journal-run-sweep-race-realpg.test.mjs.
 */
import { describe, expect, it } from 'vitest';
import {
    canonicalRunKey, journalDenialSettledVerdict, SAVE_JOURNAL_SWEEP_DENIAL_CODE,
    type FreshJournalReadback, type JournalDenialScope, type JournalDenialVerdict, type JournalOwnerResidueRead, type ProvenJournalOwnerDeletion,
} from '../live/helpers/saveJournalDenialVerdict';

/** The verdict's own input type: `denial.code` is `unknown`, so any probe code type-checks under every tsconfig (strict or not). */
type VerdictInput = Parameters<typeof journalDenialSettledVerdict>[0];
/**
 * Every case is judged, then the whole list is compared at once: a mismatch names its case (the label) in the diff, and no
 * message argument is passed to expect (vitest/valid-expect). Same strictness as one toEqual per case: every case must match.
 */
const judgeAll = (cases: ReadonlyArray<readonly [string, Partial<VerdictInput>, JournalDenialVerdict]>) => ({
    got: cases.map(([label, o]) => [label, verdict(o)] as const),
    want: cases.map(([label, , v]) => [label, v] as const),
});

const RUN = canonicalRunKey({ repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
    runId: '51100986170', runAttempt: '1', role: 'rwt-journey' });
const OTHER_RUN = canonicalRunKey({ repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
    runId: '51100986170', runAttempt: '2', role: 'rwt-journey' });
const SCOPE: JournalDenialScope = { run: RUN, leg: 'rwt-journey-j4-a-1798000000000-51100986170@example.com',
    ownerId: '00000000-0000-4000-8000-00000000000a', claimId: 'a'.repeat(64) };
const T = 1_000; // the denial came back at T

const deletion = (o: Partial<ProvenJournalOwnerDeletion> = {}): ProvenJournalOwnerDeletion => ({ ...SCOPE, provenAt: T - 30, ...o });
const residue = (o: Partial<JournalOwnerResidueRead> = {}): JournalOwnerResidueRead =>
    ({ run: SCOPE.run, leg: SCOPE.leg, ownerId: SCOPE.ownerId, count: 0, readAt: T - 10, ...o });
const readback = (o: Partial<Extract<FreshJournalReadback, { status: 'read' }>> = {}): FreshJournalReadback =>
    ({ status: 'read', run: SCOPE.run, ownerId: SCOPE.ownerId, count: 0, readAt: T + 5, ...o });
const proven = (): VerdictInput => ({ denial: { code: SAVE_JOURNAL_SWEEP_DENIAL_CODE, at: T }, expected: SCOPE, deletion: deletion(), residue: residue(), readback: readback(),
    presentedClaimId: SCOPE.claimId });
const PASS: JournalDenialVerdict = { verdict: 'PASS', reason: 'accepted_proven_scope_zero_readback' };
const verdict = (o: Partial<VerdictInput> = {}) => journalDenialSettledVerdict({ ...proven(), ...o });

describe('journalDenialSettledVerdict: a 42501 is never success by itself', () => {
    it('PASS only on the fully proven case: own run/leg/owner/claim deletion proven, residue zero, fresh zero readback after the denial', () => {
        expect(SAVE_JOURNAL_SWEEP_DENIAL_CODE).toBe('42501');
        expect(verdict()).toEqual(PASS);
    });

    it('CB: the secret the delete actually presented must be the claim the proof names; another claim FAILs, an unknown digest HOLDs', () => {
        const unknown: unknown[] = [null, undefined, '', 7];
        const { got, want } = judgeAll([
            ['presented another claim', { presentedClaimId: 'b'.repeat(64) }, { verdict: 'FAIL', reason: 'wrong_claim' }],
            ['presented another claim, deletion and scope agree', { presentedClaimId: 'c'.repeat(64), deletion: deletion(), expected: SCOPE }, { verdict: 'FAIL', reason: 'wrong_claim' }],
            ['presented another claim, no deletion proof', { presentedClaimId: 'b'.repeat(64), deletion: null }, { verdict: 'FAIL', reason: 'wrong_claim' }],
            ['presented another claim, nothing read back', { presentedClaimId: 'b'.repeat(64), readback: null, residue: null }, { verdict: 'FAIL', reason: 'wrong_claim' }],
            ...unknown.map((presentedClaimId) => [`presented digest ${String(presentedClaimId)}`, { presentedClaimId }, { verdict: 'HOLD', reason: 'claim_digest_unknown' }] as const),
            ['the claim the proof names', { presentedClaimId: SCOPE.claimId }, PASS],
        ]);
        expect(got).toEqual(want);
    });

    it('FAIL on wrong scope: another owner, run, leg or claim (in the deletion, the residue read or the readback)', () => {
        const otherOwner = '00000000-0000-4000-8000-00000000000b';
        const otherLeg = 'rwt-journey-j5-a-1798000000001-51100986170@example.com';
        const fail = (reason: 'wrong_owner' | 'wrong_run' | 'wrong_leg' | 'wrong_claim'): JournalDenialVerdict => ({ verdict: 'FAIL', reason });
        const { got, want } = judgeAll([
            ['readback owner', { readback: readback({ ownerId: otherOwner }) }, fail('wrong_owner')],
            ['deletion owner', { deletion: deletion({ ownerId: otherOwner }) }, fail('wrong_owner')],
            ['residue owner', { residue: residue({ ownerId: otherOwner }) }, fail('wrong_owner')],
            ['readback run', { readback: readback({ run: OTHER_RUN }) }, fail('wrong_run')],
            ['deletion run', { deletion: deletion({ run: OTHER_RUN }) }, fail('wrong_run')],
            ['residue run', { residue: residue({ run: OTHER_RUN }) }, fail('wrong_run')],
            ['deletion leg', { deletion: deletion({ leg: otherLeg }) }, fail('wrong_leg')],
            ['residue leg', { residue: residue({ leg: otherLeg }) }, fail('wrong_leg')],
            ['deletion claim', { deletion: deletion({ claimId: 'b'.repeat(64) }) }, fail('wrong_claim')],
        ]);
        expect(got).toEqual(want);
    });

    it('FAIL on residue present or a nonzero journal readback', () => {
        expect(verdict({ residue: residue({ count: 1 }) })).toEqual({ verdict: 'FAIL', reason: 'residue_present' });
        for (const count of [1, 2, 40]) expect(verdict({ readback: readback({ count }) })).toEqual({ verdict: 'FAIL', reason: 'journal_nonzero' });
    });

    it('FAIL on any other error code (it is not what a sibling sweep causes): 42P01, 23503, 55000, 42883, P0002, none', () => {
        const codes: unknown[] = ['42P01', '23503', '55000', '42883', 'P0002', '', undefined, null, 42501];
        const { got, want } = judgeAll(codes.map((code) => [String(code), { denial: { code, at: T } }, { verdict: 'FAIL', reason: 'not_sweep_denial' }] as const));
        expect(got).toEqual(want);
        expect(verdict({ denial: null })).toEqual({ verdict: 'FAIL', reason: 'not_sweep_denial' });
    });

    it('FAIL for an unbound or recovery claim: no sibling sweep of a bound run can have re-keyed it', () => {
        const unbound = { ...SCOPE, run: '' };
        expect(verdict({ expected: unbound, deletion: deletion({ run: '' }), residue: residue({ run: '' }), readback: readback({ run: '' }) }))
            .toEqual({ verdict: 'FAIL', reason: 'no_sibling_sweep_scope' });
    });

    it('HOLD when the deletion is not proven, or proven only after the denial', () => {
        expect(verdict({ deletion: null })).toEqual({ verdict: 'HOLD', reason: 'deletion_unproven' });
        expect(verdict({ deletion: deletion({ provenAt: T + 1 }) })).toEqual({ verdict: 'HOLD', reason: 'deletion_after_denial' });
        expect(verdict({ deletion: deletion({ provenAt: Number.NaN }) })).toEqual({ verdict: 'HOLD', reason: 'deletion_after_denial' });
    });

    it('HOLD when the residue read is missing, uncounted or out of order', () => {
        expect(verdict({ residue: null })).toEqual({ verdict: 'HOLD', reason: 'residue_unread' });
        const residueCounts: unknown[] = [null, undefined, -1, 0.5, '0'];
        const uncountedResidue = judgeAll(residueCounts.map((count) => [String(count), { residue: residue({ count }) }, { verdict: 'HOLD', reason: 'residue_uncounted' }] as const));
        expect(uncountedResidue.got).toEqual(uncountedResidue.want);
        expect(verdict({ residue: residue({ readAt: T - 40 }) })).toEqual({ verdict: 'HOLD', reason: 'residue_stale' });   // before the deletion proof
        expect(verdict({ residue: residue({ readAt: T + 1 }) })).toEqual({ verdict: 'HOLD', reason: 'residue_stale' });    // after the denial
    });

    it('HOLD when the readback is missing, unreadable, uncounted, or stale (taken at or before the denial)', () => {
        expect(verdict({ readback: null })).toEqual({ verdict: 'HOLD', reason: 'readback_missing' });
        expect(verdict({ readback: { status: 'unreadable' } })).toEqual({ verdict: 'HOLD', reason: 'readback_unreadable' });
        const readbackCounts: unknown[] = [null, undefined, -1, 0.5, '0', Number.NaN];
        const uncountedReadback = judgeAll(readbackCounts.map((count) => [String(count), { readback: readback({ count }) }, { verdict: 'HOLD', reason: 'readback_uncounted' }] as const));
        expect(uncountedReadback.got).toEqual(uncountedReadback.want);
        expect(verdict({ readback: readback({ readAt: T - 1 }) })).toEqual({ verdict: 'HOLD', reason: 'readback_stale' });
        expect(verdict({ readback: readback({ readAt: T }) })).toEqual({ verdict: 'HOLD', reason: 'readback_stale' });
        expect(verdict({ readback: readback({ readAt: Number.NaN }) })).toEqual({ verdict: 'HOLD', reason: 'readback_stale' });
        expect(verdict({ denial: { code: '42501', at: Number.NaN } })).toEqual({ verdict: 'HOLD', reason: 'denial_time_unknown' });
    });

    it('HOLD when this cleanup\'s own scope is missing a field', () => {
        expect(verdict({ expected: null })).toEqual({ verdict: 'HOLD', reason: 'scope_missing' });
        const keys = ['leg', 'ownerId', 'claimId'] as const;
        const { got, want } = judgeAll(keys.map((k) => [k, { expected: { ...SCOPE, [k]: '' } }, { verdict: 'HOLD', reason: 'scope_missing' }] as const));
        expect(got).toEqual(want);
    });

    it('a FAIL is never softened to HOLD by something else missing: wrong owner or nonzero with no deletion proof is still FAIL', () => {
        expect(verdict({ deletion: null, readback: readback({ ownerId: '00000000-0000-4000-8000-00000000000b' }) })).toEqual({ verdict: 'FAIL', reason: 'wrong_owner' });
        expect(verdict({ deletion: null, readback: readback({ count: 3 }) })).toEqual({ verdict: 'FAIL', reason: 'journal_nonzero' });
        expect(verdict({ residue: null, readback: readback({ readAt: T - 1, count: 1 }) })).toEqual({ verdict: 'FAIL', reason: 'journal_nonzero' });
    });

    it('canonicalRunKey: key order never matters, every field does, none is empty', () => {
        expect(canonicalRunKey({ b: '1', a: '2' })).toBe(canonicalRunKey({ a: '2', b: '1' }));
        expect(canonicalRunKey({ a: '1' })).not.toBe(canonicalRunKey({ a: '2' }));
        expect(canonicalRunKey(null)).toBe('');
        expect(RUN).not.toBe(OTHER_RUN);
    });
});
