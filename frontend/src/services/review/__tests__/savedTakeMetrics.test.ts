import { describe, it, expect } from 'vitest';
import { PAUSES_ALL_ZERO_REASON, PAUSES_NOT_MEASURED_REASON, resolveReviewPace, resolveReviewPauses, resolveReviewTotals, savedReceiptNumbers, selectSavedTakeMetrics, savedTakeDisplayedWpm } from '../savedTakeMetrics';
import type { FinalTakeMetrics } from '@/stores/useSessionStore';
import { calculateOverallStats } from '@/lib/analyticsUtils';
import type { PracticeSession } from '@/types/session';
import { calculateRatePerMinute, selectReviewFillerSnapshot } from '@/utils/sessionAnalysis';

const metrics: FinalTakeMetrics = {
    durationSeconds: 36, wordCount: 40, wpm: 66.4, fillerCount: null, fillerCounts: {}, fillerEvidenceKind: 'unobservable',
    clarityScore: null, pauseMetrics: {}, pauseEvidence: 'unavailable',
};
const snap = { sessionId: 'take-1', ownerId: 'owner-1', metrics };

describe('selectSavedTakeMetrics (#8 A6): same take and owner only', () => {
    it('returns the snapshot for the same take and owner', () => {
        expect(selectSavedTakeMetrics(snap, 'take-1', 'owner-1')).toBe(metrics);
    });
    it.each([
        ['another take', 'take-2', 'owner-1'],
        ['another owner', 'take-1', 'owner-2'],
        ['no take id', null, 'owner-1'],
        ['signed out', 'take-1', null],
    ])('fails closed for %s', (_label, sessionId, ownerId) => {
        expect(selectSavedTakeMetrics(snap, sessionId, ownerId)).toBeNull();
    });
    it('fails closed with no snapshot', () => {
        expect(selectSavedTakeMetrics(null, 'take-1', 'owner-1')).toBeNull();
    });
    it('passes absent pause evidence through as absent, never a measured zero', () => {
        expect(selectSavedTakeMetrics(snap, 'take-1', 'owner-1')?.pauseMetrics).toEqual({});
    });
});

describe('savedTakeDisplayedWpm: one rounding for every surface', () => {
    it('rounds once (66.4 → 66), so the evidence block and This run cannot show 66 and 67', () => {
        expect(savedTakeDisplayedWpm(metrics)).toBe(66);
    });
    it('withholds an unknown pace', () => {
        expect(savedTakeDisplayedWpm({ ...metrics, wpm: null })).toBeNull();
        expect(savedTakeDisplayedWpm(null)).toBeNull();
    });
});

describe('resolveReviewPace (2026-12-23): a confirmed save never shows a timer pace', () => {
    const row = { id: 'take-1', user_id: 'owner-1', wpm: 66.1 };
    const base = { reviewSessionId: 'take-1', authUserId: 'owner-1' };
    // Synthetic fixture: 40 words / 36.3 s is canonical 66; recomputing from the displayed 36 s gives 67.
    it('owned snapshot wins (canonical 66)', () => {
        expect(resolveReviewPace({ ...base, snapshotMetrics: { ...metrics, wpm: 40 / 36.3 * 60 }, savedRow: null, saveConfirmed: true }))
            .toEqual({ kind: 'saved', wpm: 66 });
    });
    it('no snapshot: the same-take, same-owner persisted row', () => {
        expect(resolveReviewPace({ ...base, snapshotMetrics: null, savedRow: row, saveConfirmed: true })).toEqual({ kind: 'saved', wpm: 66 });
    });
    it.each([
        ['another take', { ...row, id: 'take-2' }],
        ['another owner', { ...row, user_id: 'owner-2' }],
        ['no wpm on the row', { ...row, wpm: undefined }],
        ['no row', null],
    ])('NC: confirmed save with %s → unavailable, never the timer', (_l, savedRow) => {
        expect(resolveReviewPace({ ...base, snapshotMetrics: null, savedRow, saveConfirmed: true })).toEqual({ kind: 'unavailable' });
    });
    it('CONTROL: a genuinely unsaved take is live', () => {
        expect(resolveReviewPace({ ...base, snapshotMetrics: null, savedRow: null, saveConfirmed: false })).toEqual({ kind: 'live' });
    });
});

describe('resolveReviewTotals (#2, #17): a confirmed take shows its SAVED words, duration and fillers', () => {
    const row = { id: 'take-1', user_id: 'owner-1', total_words: 121, duration: 60, filler_counts: { um: 2 } };
    const base = { reviewSessionId: 'take-1', authUserId: 'owner-1' };
    const observed: FinalTakeMetrics = { ...metrics, fillerCount: 3, fillerCounts: { um: 3 }, fillerEvidenceKind: 'observed' };

    it('owned snapshot wins over a row that disagrees with the acknowledged total', () => {
        expect(resolveReviewTotals({ ...base, snapshotMetrics: observed, savedRow: row, saveConfirmed: true }))
            .toEqual({ kind: 'saved', words: 40, durationSeconds: 36, fillerCounts: { um: 3 } });
    });
    it('RED: the same total with other words is not the same evidence; the persisted words win, then the frozen ones', () => {
        const uh = { ...row, filler_counts: { uh: 2, um: 1 } };
        expect(resolveReviewTotals({ ...base, snapshotMetrics: observed, savedRow: uh, saveConfirmed: true })).toMatchObject({ fillerCounts: { uh: 2, um: 1 } });
        for (const other of [null, { ...uh, id: 'take-2' }, { ...uh, user_id: 'owner-2' }]) {
            expect(resolveReviewTotals({ ...base, snapshotMetrics: observed, savedRow: other, saveConfirmed: true })).toMatchObject({ fillerCounts: { um: 3 } });
        }
    });
    it('RED: with neither the row nor a frozen map, a known total alone names no words', () => {
        expect(resolveReviewTotals({ ...base, snapshotMetrics: { ...observed, fillerCounts: null }, savedRow: null, saveConfirmed: true })).toMatchObject({ fillerCounts: null });
    });
    it('no snapshot: the same-take, same-owner persisted row', () => {
        expect(resolveReviewTotals({ ...base, snapshotMetrics: null, savedRow: row, saveConfirmed: true }))
            .toEqual({ kind: 'saved', words: 121, durationSeconds: 60, fillerCounts: { um: 2 } });
    });
    it('the person\'s own words come only from this take\'s snapshot, beside the fillers and never inside them', () => {
        const withOwn: FinalTakeMetrics = { ...observed, ownWordCounts: { detectiontest: 2 } };
        expect(resolveReviewTotals({ ...base, snapshotMetrics: withOwn, savedRow: row, saveConfirmed: true }))
            .toEqual({ kind: 'saved', words: 40, durationSeconds: 36, fillerCounts: { um: 3 }, ownWordCounts: { detectiontest: 2 } });
        expect(savedReceiptNumbers(withOwn), 'the receipt never carries what the person typed').toEqual(savedReceiptNumbers(observed));
        // NC: a reopened take has no snapshot, and the row never stores these words, so nothing is claimed.
        expect(resolveReviewTotals({ ...base, snapshotMetrics: null, savedRow: row, saveConfirmed: true })).not.toHaveProperty('ownWordCounts');
    });
    it('a map that does not add up to the acknowledged total is refused', () => {
        expect(resolveReviewTotals({ ...base, snapshotMetrics: { ...observed, fillerCount: 2 }, savedRow: row, saveConfirmed: true }))
            .toMatchObject({ fillerCounts: { um: 2 } });
        expect(resolveReviewTotals({ ...base, snapshotMetrics: { ...observed, fillerCount: 9 }, savedRow: row, saveConfirmed: true }))
            .toMatchObject({ fillerCounts: null });
        expect(resolveReviewTotals({ ...base, snapshotMetrics: { ...observed, fillerCount: null, fillerEvidenceKind: 'unavailable' }, savedRow: null, saveConfirmed: true }))
            .toMatchObject({ fillerCounts: null });
    });
    it('keeps a saved zero as zero and a missing field as unknown', () => {
        expect(resolveReviewTotals({ ...base, snapshotMetrics: null, savedRow: { ...row, total_words: 0, duration: undefined, filler_counts: null }, saveConfirmed: true }))
            .toEqual({ kind: 'saved', words: 0, durationSeconds: null, fillerCounts: null });
    });
    it.each([
        ['another take', { ...row, id: 'take-2' }],
        ['another owner', { ...row, user_id: 'owner-2' }],
        ['no row', null],
    ])('NC: a confirmed save with %s is unavailable, never the page values', (_label, savedRow) => {
        expect(resolveReviewTotals({ ...base, snapshotMetrics: null, savedRow, saveConfirmed: true })).toEqual({ kind: 'unavailable' });
    });
    it('CONTROL: an unsaved take stays live, even with a row present', () => {
        expect(resolveReviewTotals({ ...base, snapshotMetrics: null, savedRow: row, saveConfirmed: false })).toEqual({ kind: 'live' });
    });
});

describe('savedReceiptNumbers (#8): the saved receipt says what was saved', () => {
    const saved: FinalTakeMetrics = { ...metrics, durationSeconds: 60, wordCount: 121, wpm: 121, fillerCount: 2, fillerCounts: { um: 2 }, fillerEvidenceKind: 'observed', clarityScore: 83.6 };
    it('the review and the receipt carry the same take\'s numbers (121 words, never the live 135)', () => {
        const receipt = savedReceiptNumbers(saved);
        expect(receipt).toEqual({ duration_seconds: 60, word_count: 121, wpm: 121, filler_count: 2, clarity_score: 84 });
        const review = resolveReviewTotals({ snapshotMetrics: saved, savedRow: null, reviewSessionId: 'take-1', authUserId: 'owner-1', saveConfirmed: true });
        expect(review).toMatchObject({ words: receipt.word_count, durationSeconds: receipt.duration_seconds });
    });
    it('66 or 67: the receipt keeps the canonical pace the review rounds', () => {
        const wpm = 40 / 36.3 * 60;
        expect(Math.round(savedReceiptNumbers({ ...metrics, wpm }).wpm as number)).toBe(savedTakeDisplayedWpm({ ...metrics, wpm }));
    });
    it('a field that was not measured is absent, never zero; no snapshot carries nothing', () => {
        expect(savedReceiptNumbers({ ...metrics, wpm: null })).toEqual({ duration_seconds: 36, word_count: 40 });
        expect(savedReceiptNumbers(null)).toEqual({});
    });
});

describe('resolveReviewPauses (PO 2026-12-23): the saved take\'s pauses', () => {
    const zeros = { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 };
    const some = { silencePercentage: 12, transitionPauses: 3, extendedPauses: 1, longestPause: 2 };
    const row = { id: 'take-1', user_id: 'owner-1', pause_metrics: some as unknown };
    const base = { reviewSessionId: 'take-1', authUserId: 'owner-1', snapshotMetrics: null, savedRow: row, saveConfirmed: true };

    it('right after saving, a zero this take measured is 0', () => {
        expect(resolveReviewPauses({ ...base, savedRow: null, snapshotMetrics: { ...metrics, pauseMetrics: zeros, pauseEvidence: 'measured' } })).toEqual({ kind: 'measured', count: 0 });
    });
    it('CASUALTY: the same zeros without a measurement, or reopened from the row, are unavailable with a reason', () => {
        expect(resolveReviewPauses({ ...base, snapshotMetrics: { ...metrics, pauseMetrics: zeros, pauseEvidence: 'unavailable' } })).toEqual({ kind: 'unavailable', reason: PAUSES_NOT_MEASURED_REASON });
        expect(resolveReviewPauses({ ...base, savedRow: { ...row, pause_metrics: zeros } })).toEqual({ kind: 'unavailable', reason: PAUSES_ALL_ZERO_REASON });
    });
    it('reopened: short and long pauses from the same take and owner', () => {
        expect(resolveReviewPauses(base)).toEqual({ kind: 'measured', count: 4 });
    });
    it.each([
        ['another take', { ...row, id: 'take-2' }], ['another owner', { ...row, user_id: 'owner-2' }], ['no row', null], ['no pauses saved', { ...row, pause_metrics: {} }],
    ])('CASUALTY: %s is unavailable', (_name, savedRow) => {
        expect(resolveReviewPauses({ ...base, savedRow })).toEqual({ kind: 'unavailable', reason: PAUSES_NOT_MEASURED_REASON });
    });
    it('CONTROL: an unsaved take is still settling', () => {
        expect(resolveReviewPauses({ ...base, saveConfirmed: false })).toEqual({ kind: 'live' });
    });
});

describe('THREE SIGNALS (PO 2026-12-23): the review and Progress read one saved take the same way', () => {
    it.each([
        ['um with discourse markers', { um: 2, so: 5, like: 3 }], ['every counted word', { um: 1, uh: 1, ah: 1, you_know: 1, so: 7 }],
    ])('pace, pauses and filler rate agree for a reopened take: %s', (_name, filler_counts) => {
        const saved = { id: 'take-1', user_id: 'owner-1', created_at: '2026-12-23T12:00:00Z', duration: 90, total_words: 190, wpm: 126.7, filler_counts,
            pause_metrics: { silencePercentage: 12, transitionPauses: 3, extendedPauses: 1, longestPause: 2 } };
        const input = { snapshotMetrics: null, finalizedFillerCounts: null, savedRow: saved, reviewSessionId: 'take-1', authUserId: 'owner-1', saveConfirmed: true };
        const progress = calculateOverallStats([saved as unknown as PracticeSession]);
        const pace = resolveReviewPace(input); const totals = resolveReviewTotals(input); const pauses = resolveReviewPauses(input);
        if (pace.kind !== 'saved' || totals.kind !== 'saved' || pauses.kind !== 'measured') throw new Error('expected a saved take');
        const seconds = totals.durationSeconds ?? 0;
        const fillers = selectReviewFillerSnapshot({ inAfter: true, finalizedFillerData: totals.fillerCounts }).total;
        expect(pace.wpm).toBe(progress.averageWPM);
        expect(calculateRatePerMinute(pauses.count, seconds, 1)).toBe(progress.avgPausesPerMin);
        expect(calculateRatePerMinute(fillers, seconds, 1)).toBe(progress.avgFillerWordsPerMin);
    });
});
