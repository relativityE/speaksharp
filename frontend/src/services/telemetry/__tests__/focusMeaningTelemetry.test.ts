/** #14 — loading the meaning model, and what decided a take, are recorded; read through the real governed projection. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsBuffer } from '../../AnalyticsBuffer';
import { projectEventProps } from '../../telemetryAllowlist';
import { emitFocusPointsDecided, emitMeaningSetup } from '../focusMeaningTelemetry';
import { measureFocusTake, recordFocusMark } from '../focusMarkTiming';
import { emptyFocusDetectionStats } from '@/services/transcription/utils/focusDetectionPass';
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

describe('focus_mark_timing and focus_take_timing (PO 2026-12-25)', () => {
    const SPEECH = { speech_passes: 4, speech_pass_last_ms: 3100, speech_pass_max_ms: 8200, extra_passes: 1, extra_pass_max_ms: 900 };
    beforeEach(() => { window.__PRIVATE_FOCUS_DETECT__ = { ...emptyFocusDetectionStats(), runs: 1, extraMaxMs: 900, mainPasses: 4, mainLastMs: 3100, mainMaxMs: 8200 }; });
    afterEach(() => { vi.useRealTimers(); delete window.__PRIVATE_FOCUS_DETECT__; delete window.__FOCUS_MARK_TIMING__; });
    it('one event per green point: its position, each step, and the speech passes so far; nothing else', () => {
        recordFocusMark({ point: 2, textAtMs: 1000, askedAtMs: 1400, answeredAtMs: 2000, committedAtMs: 2016 });
        expect(sent('focus_mark_timing')).toEqual([{ point_position: 2, text_to_ask_ms: 400, ask_to_answer_ms: 600, answer_to_commit_ms: 16, ...SPEECH }]);
    });
    it('a clock that steps back, or no speech numbers, is zero and never dropped', () => {
        delete window.__PRIVATE_FOCUS_DETECT__;
        recordFocusMark({ point: 0, textAtMs: 5000, askedAtMs: 4000, answeredAtMs: 4100, committedAtMs: 4100 });
        expect(sent('focus_mark_timing')[0]).toMatchObject({ text_to_ask_ms: 0, speech_passes: 0, speech_pass_max_ms: 0 });
    });
    it('a stalled take with no green point still sends its take event, with what was still running when it ended', () => {
        vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
        window.__PRIVATE_FOCUS_DETECT__!.mainRunningSinceMs = 1_000_000 - 12_000;
        measureFocusTake({ ended: 'abandoned', points: 4, green: 0, checks: { done: 2, maxMs: 700, startedAtMs: 1_000_000 - 9_000 } })();
        expect(sent('focus_take_timing')).toEqual([{ ended: 'abandoned', points_total: 4, points_green: 0, meaning_checks: 2, meaning_check_max_ms: 700,
            meaning_check_unfinished_ms: 9000, ...SPEECH, speech_pass_unfinished_ms: 12_000 }]);
    });
});
