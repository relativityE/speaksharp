// @vitest-environment node
/**
 * #2262 review items 1–2 (Sam's mapping): how the journeys record the end of on-device model preparation.
 * A settled terminal model failure is a product FAIL with a fixed reason; an unsettled setup is an explicit HOLD; anything
 * else passes through untouched. Every stop throws RwtJourneyStopped so the journey's `finally` still runs cleanup.
 */
import { describe, expect, it, vi } from 'vitest';
import { PrivateModelReadinessError } from '../live/helpers/benchmark-utils';
import {
    APPROVED_ORIGIN, JOURNEY_STOPPED_ROW, PRIVATE_MODEL_STOP_REASONS, RwtJourneyStopped, stopOnPrivateModelStartFailure,
} from '../live/helpers/rwtJourney';
import { privateFinalSurfaceStop, privateProofStop, requirePrivateBenchmarkSurface } from '../helpers/longformCredentials';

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
    it('Sam (6cd2a664): the post-click loading-forever deadline is a HOLD in both classifiers, a terminal failure a FAIL', async () => {
        const deadline = new PrivateModelReadinessError('setup-deadline');
        expect(privateProofStop('cache', deadline)).toBe('HOLD private benchmark: setup-deadline');
        expect(privateProofStop('longform', deadline)).toBe('HOLD private benchmark: setup-deadline');
        const { receipt, rows } = fakeReceipt();
        await expect(stopOnPrivateModelStartFailure(receipt as never, 'model acquisition', async () => { throw deadline; }))
            .rejects.toBeInstanceOf(RwtJourneyStopped);
        expect(rows.map((r) => [r.step, r.verdict, r.evidence?.reason])).toEqual([[JOURNEY_STOPPED_ROW, 'HOLD', 'private-setup-deadline']]);
        expect(privateProofStop('cache', new PrivateModelReadinessError('model-init-failed'))).toBe('FAIL private benchmark: cache/model-start-failed');
        expect(privateProofStop('cache', new Error('generic playwright assertion'))).toBeNull();
    });
});

describe('Private final browser surface keeps exact release and mock-free requirements', () => {
    it('allows only the same exact surface as before and reports closed reasons without raw values', async () => {
        const release = 'a'.repeat(40);
        const page = { evaluate: async (fn: (input: unknown) => unknown, input: unknown) => fn(input) } as never;
        const check = async (origin: string, w: Record<string, unknown>) => {
            vi.stubGlobal('location', { origin });
            vi.stubGlobal('window', w);
            try {
                return await requirePrivateBenchmarkSurface(page, release).then(() => 'exact', privateFinalSurfaceStop);
            } finally { vi.unstubAllGlobals(); }
        };
        const exact = { __APP_RELEASE__: release };
        expect(await check(APPROVED_ORIGIN, exact)).toBe('exact');
        expect(await check('https://planted.example', exact)).toBe('HOLD private benchmark: final-surface-origin');
        expect(await check(APPROVED_ORIGIN, { __APP_RELEASE__: 'PLANTED' })).toBe('HOLD private benchmark: final-surface-release');
        expect(await check(APPROVED_ORIGIN, {})).toBe('HOLD private benchmark: final-surface-release');
        expect(await check(APPROVED_ORIGIN, { ...exact, __APP_RUNTIME_CONFIG__: { testMode: true } })).toBe('HOLD private benchmark: final-surface-test-mode');
        for (const key of ['__e2e_PLANTED', '__MOCK_PLANTED', '__MSW_PLANTED', '__FORCE_TRANSFORMERS_JS__', 'TEST_MODE_PLANTED']) {
            expect(await check(APPROVED_ORIGIN, { ...exact, [key]: false })).toBe('HOLD private benchmark: final-surface-mock-flag');
        }
        const unreadable = { evaluate: async () => { throw new Error('PLANTED'); } } as never;
        expect(await requirePrivateBenchmarkSurface(unreadable, release).then(() => 'exact', privateFinalSurfaceStop))
            .toBe('HOLD private benchmark: final-surface-unreadable');
        expect(privateFinalSurfaceStop(new Error('PLANTED'))).toBe('HOLD private benchmark: final-surface-unreadable');
    });
});
