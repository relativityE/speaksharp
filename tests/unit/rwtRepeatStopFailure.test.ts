// @vitest-environment node
/**
 * PO 2026-12-22 (evidence only): the repeated take's "repeated take stopped, microphone off" row carries ONE closed code for the
 * predicate that failed, and the kept receipt copy keeps that code with the row's Stop/hold counters. The row's verdict and
 * detail are exactly as before: the code is derived from the same evidence and read by nothing that scores.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** `receipt.row` raises `expect.soft` for each FAIL; a stand-in that records nothing is enough here. */
vi.mock('@playwright/test', () => ({ expect: Object.assign(() => ({}), { soft: () => ({ toBe: () => undefined }) }), test: {} }));

const { REPEAT_STOP_FAILURES, repeatStopFailure, REPEAT_NOT_STOPPED_REASON, MIC_LIVE_AFTER_STOP_REASON, saveHoldVerdict, stopClickVerdict } =
    await import('../live/helpers/rwtSaveHold');
const { practiceAgainRows, RwtReceipt } = await import('../live/helpers/rwtJourney');
const require = createRequire(import.meta.url);
const { REPEAT_STOP_KINDS } = require('../../tools/cloud-test/nightly/regression-run.cjs') as { REPEAT_STOP_KINDS: Set<string> };
const { REPEAT_STOP_CODES } = require('../../tools/cloud-test/nightly/repeat-stop-codes.cjs') as { REPEAT_STOP_CODES: readonly string[] };
const { projectReceipt } = require('../../tools/cloud-test/nightly/human-review-evidence.cjs') as {
    projectReceipt: (receipt: unknown, contract: string) => { rows: Array<{ step: string; verdict: string; detail: string; evidence: Record<string, unknown> }> } | null };

const ROW = 'repeated take stopped, microphone off';
const held = { ok: true, heldMs: 51_000, reason: null };
const failedHold = (reason: string) => ({ ok: false, heldMs: 51_000, reason });

describe('repeatStopFailure: one closed code per failed predicate', () => {
    it('maps every reason the hold, the Stop click and the pass write, and nothing else', () => {
        // The hold's own reasons, produced by the hold's own verdicts (never retyped here).
        const holdReasons = [
            saveHoldVerdict(0, []).reason,
            saveHoldVerdict(0, [{ t: 7_000, same: false, stopEnabled: true }]).reason,
            saveHoldVerdict(0, [{ t: 7_000, same: true, stopEnabled: false }]).reason,
            saveHoldVerdict(0, [{ t: 1_000, same: true, stopEnabled: true }]).reason,
            stopClickVerdict(held, 'replaced').reason, stopClickVerdict(held, 'not-stoppable').reason, stopClickVerdict(held, 'unreadable').reason,
        ];
        expect(holdReasons.map((r) => repeatStopFailure({ stopped: true, liveTracksAfterStop: 0, saveHold: failedHold(r!), reason: r })))
            .toEqual(['hold-never-observed', 'hold-replaced', 'hold-not-stoppable', 'hold-below-minimum', 'stop-replaced', 'stop-not-stoppable', 'stop-unreadable']);
        expect(repeatStopFailure({ stopped: true, liveTracksAfterStop: 0, saveHold: held, reason: null })).toBe('none');
        expect(repeatStopFailure({ stopped: true, liveTracksAfterStop: 0, saveHold: null, reason: null })).toBe('none');
        expect(repeatStopFailure({ stopped: false, liveTracksAfterStop: 1, saveHold: failedHold('x'), reason: REPEAT_NOT_STOPPED_REASON })).toBe('stop-not-confirmed');
        expect(repeatStopFailure({ stopped: true, liveTracksAfterStop: 2, saveHold: held, reason: MIC_LIVE_AFTER_STOP_REASON })).toBe('mic-live-after-stop');
        // Anything the map does not name is `unlisted`, never a guess.
        expect(repeatStopFailure({ stopped: false, liveTracksAfterStop: null, saveHold: null, reason: 'something else' })).toBe('unlisted');
        expect(repeatStopFailure({ stopped: true, liveTracksAfterStop: 0, saveHold: failedHold('a new reason'), reason: 'a new reason' })).toBe('unlisted');
        expect(repeatStopFailure({ stopped: true, liveTracksAfterStop: null, saveHold: held, reason: null })).toBe('unlisted');
    });

    it('the published kinds are exactly the codes a FAIL can carry (drift guard)', () => {
        expect([...REPEAT_STOP_CODES]).toEqual([...REPEAT_STOP_FAILURES]);
        expect([...REPEAT_STOP_KINDS].sort()).toEqual(REPEAT_STOP_FAILURES.filter((c) => c !== 'none').sort());
        const allowlist = readFileSync(path.join(__dirname, '..', '..', 'tools', 'cloud-test', 'nightly', 'coaching-row-allowlist.cjs'), 'utf8');
        expect(allowlist).toMatch(/\['repeat-take-stopped', new Set\(require\('\.\/repeat-stop-codes\.cjs'\)\.REPEAT_STOP_FAIL_CODES\)\]/);
    });
});

describe('practiceAgainRows: the code rides beside an unchanged verdict', () => {
    const base = {
        analyticsActionOpened: true, sameSetPending: null, reviewReached: true, afterActionEnabledMs: 1_000, holdSeen: false, afterStartMs: 1_000,
        stopped: true, liveTracksAfterStop: 0, reason: null, savedSessionId: 'take-2', actionBefore: null, actionAfter: null, saveTakePersisted: true,
        saveTakeNewSession: true, enabledWhileHolding: null, stopToSaveMs: null, saveToGateClearMs: null, pressToWarmupDoneMs: null, pressToRecordingMs: null,
        startFailure: null, saveTakeFailedStep: null, saveTakeStartPressed: true, saveTakeStopPressed: true, saveTakeFailure: null, saveHold: held,
    };
    const offRow = (over: Record<string, unknown>) => {
        const receipt = new RwtReceipt('open-mic-first-session');
        practiceAgainRows(receipt, 'open_mic', { ...base, ...over } as never);
        return receipt.rows.find((r) => r.step === ROW)!;
    };
    it.each([
        [{}, 'PASS', 'none'],
        [{ saveHold: failedHold('the recording was dropped or replaced during the hold'), reason: 'the recording was dropped or replaced during the hold' }, 'FAIL', 'hold-replaced'],
        [{ stopped: false, liveTracksAfterStop: 0, reason: REPEAT_NOT_STOPPED_REASON }, 'FAIL', 'stop-not-confirmed'],
        [{ liveTracksAfterStop: 1, reason: MIC_LIVE_AFTER_STOP_REASON }, 'FAIL', 'mic-live-after-stop'],
    ] as const)('%o → %s with %s', (over, verdict, code) => {
        const row = offRow(over);
        expect(row.verdict).toBe(verdict);
        expect(row.evidence?.stopFailure).toBe(code);
        // The detail and the other evidence are exactly what they were before the code existed.
        const ev = { ...base, ...over } as typeof base;
        expect(row.detail).toBe(verdict === 'PASS' ? 'the take stopped and every microphone track ended' : (ev.reason ?? 'the take could not be stopped'));
        const rest = Object.fromEntries(Object.entries(row.evidence as Record<string, unknown>).filter(([k]) => k !== 'stopFailure'));
        expect(rest).toEqual({ stopped: ev.stopped, liveTracksAfterStop: ev.liveTracksAfterStop, saveHeldMs: ev.saveHold.heldMs, saveHoldOk: ev.saveHold.ok });
    });
    it('an unreached review still writes the HOLD row without a code', () => {
        const row = offRow({ reviewReached: null });
        expect([row.verdict, 'stopFailure' in (row.evidence ?? {})]).toEqual(['HOLD', false]);
    });
});

describe('the kept receipt copy keeps the row\'s counters and code, never its detail', () => {
    const contract = readFileSync(path.join(__dirname, '..', 'live', 'helpers', 'rwtAcceptance.ts'), 'utf8');
    const receiptWith = (evidence: Record<string, unknown>) => ({ suite: 'open-mic-first-session', release: 'a'.repeat(40), meta: {},
        readback: { journeys: [], missingBindings: [], reportedJourneyIds: [] },
        rows: [{ step: 'human: coaching is about this speech', verdict: 'HUMAN', detail: 'x', evidence: { observationId: 'open_mic_coaching_relevant',
            runbookRow: 'Product 1 row 5', passCriterion: 'each phrase relates to what was said in this take — not generic advice' } },
        { step: ROW, verdict: 'FAIL', detail: 'the recording was dropped or replaced during the hold', evidence }] });
    it('keeps exactly the five fields, each by its own validator', () => {
        const evidence = { stopped: true, liveTracksAfterStop: 0, saveHeldMs: 51_000, saveHoldOk: false, stopFailure: 'hold-replaced', other: 'dropped' };
        const kept = projectReceipt(receiptWith(evidence), contract)!.rows.find((r) => r.step === ROW)!;
        expect(kept).toEqual({ step: ROW, verdict: 'FAIL', detail: '',
            evidence: { stopped: true, liveTracksAfterStop: 0, saveHeldMs: 51_000, saveHoldOk: false, stopFailure: 'hold-replaced' } });
        expect(projectReceipt(receiptWith({ ...evidence, liveTracksAfterStop: null }), contract)!.rows.find((r) => r.step === ROW)!.evidence.liveTracksAfterStop).toBeNull();
    });
    // Sam's review on 8f66a2d1: a malformed Stop field is left out; the copy, the row's step and its verdict are kept as they are.
    it.each([
        ['stopFailure', 'the recording was replaced'], ['stopFailure', 'hold_replaced'], ['stopFailure', 7],
        ['stopped', 'true'], ['stopped', 1], ['saveHoldOk', 'false'], ['saveHoldOk', null],
        ['liveTracksAfterStop', -1], ['liveTracksAfterStop', 1.5], ['liveTracksAfterStop', 65], ['liveTracksAfterStop', '0'],
        ['saveHeldMs', -1], ['saveHeldMs', 51_000.5], ['saveHeldMs', 600_001], ['saveHeldMs', null], ['saveHeldMs', '51000'],
    ] as const)('malformed %s = %o is omitted, nothing else changes', (field, value) => {
        const good = { stopped: true, liveTracksAfterStop: 0, saveHeldMs: 51_000, saveHoldOk: false, stopFailure: 'hold-replaced' };
        const keptGood = projectReceipt(receiptWith(good), contract)!;
        const kept = projectReceipt(receiptWith({ ...good, [field]: value }), contract)!;
        expect(kept).not.toBeNull();
        const row = kept.rows.find((r) => r.step === ROW)!;
        expect([row.step, row.verdict, row.detail]).toEqual([ROW, 'FAIL', '']);
        expect(row.evidence).toEqual(Object.fromEntries(Object.entries(good).filter(([k]) => k !== field)));
        expect(kept.rows.filter((r) => r.step !== ROW)).toEqual(keptGood.rows.filter((r) => r.step !== ROW));
    });
    it('the Stop fields are kept on the repeated-take row only', () => {
        const fields = { stopped: true, liveTracksAfterStop: 0, saveHeldMs: 51_000, saveHoldOk: true, stopFailure: 'none' };
        const receipt = receiptWith(fields);
        receipt.rows.push({ step: 'next take stopped, microphone off', verdict: 'PASS', detail: 'x', evidence: fields } as never);
        const next = projectReceipt(receipt, contract)!.rows.find((r) => r.step === 'next take stopped, microphone off')!;
        expect(next.evidence).toEqual({});
    });
});
