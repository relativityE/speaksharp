/** #14 — loading the meaning model, and what decided a take, are recorded; read through the real governed projection. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsBuffer } from '../../AnalyticsBuffer';
import { projectEventProps } from '../../telemetryAllowlist';
import { emitFocusPointsDecided, emitMeaningSetup } from '../focusMeaningTelemetry';
import { MeaningMatcher } from '@/services/objective/meaning/MeaningMatcher';
import { meaningConsentTerms, recordMeaningConsent } from '@/services/objective/meaning/meaningModelConsent';
import { MEANING_NOT_CACHED } from '@/services/objective/meaning/meaningWorkerProtocol';
import { createFakeMeaningWorker, memoryStore } from '@/services/objective/meaning/__tests__/fakeMeaningWorker';

let push: ReturnType<typeof vi.spyOn>;
/** What would actually leave: each event's properties after the allowlist, and proof that nothing was dropped. */
const sent = (event: string) => push.mock.calls.filter(([name]: unknown[]) => name === event).map(([name, props]: unknown[]) => {
    const projected = projectEventProps(name as never, props as never);
    if (projected.dropped.length > 0) throw new Error(`ungoverned fields: ${projected.dropped.join(', ')}`);
    return projected.props as Record<string, unknown>;
});
beforeEach(() => { push = vi.spyOn(analyticsBuffer, 'push').mockImplementation(() => undefined); });
afterEach(() => { push.mockRestore(); });

describe('focus_meaning_setup, from the real matcher', () => {
    const load = async (start: (m: MeaningMatcher) => Promise<void>, end: { type: 'loaded'; loadTimeMs: number } | { type: 'error'; code: string }, consented = false) => {
        const worker = createFakeMeaningWorker();
        const store = memoryStore();
        if (consented) recordMeaningConsent(meaningConsentTerms(), '2026-12-23T00:00:00.000Z', store);
        const matcher = new MeaningMatcher({ createWorker: () => worker, store, origin: 'https://app.test' });
        const running = start(matcher).catch(() => undefined);
        worker.emit({ id: worker.last('load').id, ...end } as never);
        await running;
        return sent('focus_meaning_setup');
    };
    it('a download that works: started, then ready with its time', async () => {
        expect(await load((m) => m.ensureLoaded(), { type: 'loaded', loadTimeMs: 1 })).toEqual([
            { setup_stage: 'started', setup_source: 'download' },
            { setup_stage: 'ready', setup_source: 'download', elapsed_ms: expect.any(Number) },
        ]);
    });
    it('a download that fails names the reason', async () => {
        expect((await load((m) => m.ensureLoaded(), { type: 'error', code: 'MEANING_MODEL_DOWNLOAD_FAILED' }))[1])
            .toMatchObject({ setup_stage: 'failed', setup_source: 'download', failure_code: 'MEANING_MODEL_DOWNLOAD_FAILED' });
    });
    it('a cache miss is not a failure', async () => {
        const miss = (await load((m) => m.warmFromCache(), { type: 'error', code: MEANING_NOT_CACHED }, true))[1];
        expect(miss).toMatchObject({ setup_stage: 'not_cached', setup_source: 'cache' });
        expect(miss).not.toHaveProperty('failure_code');
    });
    it('NC: an unexpected error is OTHER; its text never leaves', () => {
        emitMeaningSetup({ stage: 'failed', source: 'download', failureCode: 'could not read https://x/y for a@b.c' });
        expect(sent('focus_meaning_setup')).toEqual([{ setup_stage: 'failed', setup_source: 'download', failure_code: 'OTHER' }]);
    });
});

describe('focus_points_decided', () => {
    const verdicts = ['covered', 'missing', 'partial'] as const;
    it('every point is in the one event, in order', () => {
        emitFocusPointsDecided({ engine: 'nli', fallbackReason: undefined, verdicts });
        expect(sent('focus_points_decided')).toEqual([
            { decided_by: 'meaning', fallback_reason: 'none', points_decided: 3, point_verdicts: ['covered', 'missing', 'partial'] },
        ]);
    });
    it.each([
        ['the model was not ready', 'keyword', 'not_ready', 'not_ready'],
        ['the check timed out', 'keyword', 'timeout', 'timeout'],
        ['the feature is off', undefined, undefined, 'feature_off'],
        ['keywords decided and nobody said why', 'keyword', undefined, 'unknown'],
    ] as const)('%s: keywords, with the reason', (_label, engine, fallbackReason, expected) => {
        emitFocusPointsDecided({ engine, fallbackReason, verdicts });
        expect(sent('focus_points_decided')[0]).toMatchObject({ decided_by: 'keyword', fallback_reason: expected });
    });
    it('no words to judge: nothing decided the points, whatever engine was ready', () => {
        emitFocusPointsDecided({ engine: 'nli', fallbackReason: undefined, verdicts, nothingToJudge: true });
        expect(sent('focus_points_decided')).toEqual([{ decided_by: 'none', fallback_reason: 'no_words', points_decided: 0, point_verdicts: [] }]);
    });
});
