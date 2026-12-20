// @vitest-environment node
/**
 * #2262 review items 1–2 (Sam's mapping): how the journeys record the end of on-device model preparation.
 * A settled terminal model failure is a product FAIL with a fixed reason; an unsettled setup is an explicit HOLD; anything
 * else passes through untouched. Every stop throws RwtJourneyStopped so the journey's `finally` still runs cleanup.
 */
import { describe, expect, it } from 'vitest';
import { PrivateModelReadinessError } from '../live/helpers/benchmark-utils';
import {
    JOURNEY_STOPPED_ROW, PRIVATE_MODEL_STOP_REASONS, RwtJourneyStopped, stopOnPrivateModelStartFailure,
} from '../live/helpers/rwtJourney';

type Row = { step: string; verdict: string; detail: string; evidence?: Record<string, unknown> };
const fakeReceipt = () => {
    const rows: Row[] = [];
    const receipt = { row: (step: string, verdict: string, detail: string, evidence?: Record<string, unknown>) => { rows.push({ step, verdict, detail, evidence }); } };
    return { rows, receipt: receipt as never };
};

describe('stopOnPrivateModelStartFailure', () => {
    it('model-init-failed is a product FAIL with the fixed reason, and stops the journey', async () => {
        const { rows, receipt } = fakeReceipt();
        await expect(stopOnPrivateModelStartFailure(receipt, 'first take', async () => { throw new PrivateModelReadinessError('model-init-failed'); }))
            .rejects.toBeInstanceOf(RwtJourneyStopped);
        expect(rows).toEqual([{ step: JOURNEY_STOPPED_ROW, verdict: 'FAIL', detail: expect.stringContaining('did not start'),
            evidence: { afterStep: 'first take', reason: 'private-model-start-failed' } }]);
    });

    it.each(['setup-deadline', 'setup-unobserved', 'setup-ambiguous'] as const)('%s is an explicit HOLD, never a pass or a product FAIL', async (code) => {
        const { rows, receipt } = fakeReceipt();
        await expect(stopOnPrivateModelStartFailure(receipt, 'model acquisition', async () => { throw new PrivateModelReadinessError(code); }))
            .rejects.toBeInstanceOf(RwtJourneyStopped);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ step: JOURNEY_STOPPED_ROW, verdict: 'HOLD', evidence: { afterStep: 'model acquisition', reason: `private-${code}` } });
    });

    it('every code has exactly one mapping, and only init failure is a FAIL', () => {
        expect(Object.keys(PRIVATE_MODEL_STOP_REASONS).sort()).toEqual(['model-init-failed', 'setup-ambiguous', 'setup-deadline', 'setup-unobserved']);
        expect(Object.entries(PRIVATE_MODEL_STOP_REASONS).filter(([, v]) => v.verdict === 'FAIL').map(([k]) => k)).toEqual(['model-init-failed']);
    });

    it('negative controls: other errors pass through unchanged with no row; success returns the value with no row', async () => {
        const { rows, receipt } = fakeReceipt();
        const other = new Error('INVALID_SETUP something else');
        await expect(stopOnPrivateModelStartFailure(receipt, 's', async () => { throw other; })).rejects.toBe(other);
        const unknownCode = new PrivateModelReadinessError('PLANTED' as never);
        await expect(stopOnPrivateModelStartFailure(receipt, 's', async () => { throw unknownCode; })).rejects.toBe(unknownCode);
        await expect(stopOnPrivateModelStartFailure(receipt, 's', async () => ({ recordingAlreadyStarted: true }))).resolves.toEqual({ recordingAlreadyStarted: true });
        expect(rows).toEqual([]);
    });
});
