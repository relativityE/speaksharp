import { describe, it, expect } from 'vitest';
import { focusPointsEvidence, openMicEvidence } from '../sessionEvidence';

const signal = (over: Record<string, unknown> = {}) => ({
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate', value: 6.24, comparator: 'above_target', templateVersion: 'rec_v1', ...over,
});

describe('openMicEvidence — the stored measured signal, and nothing invented (#1258 G20)', () => {
    it('fillers per minute, against the target', () => {
        expect(openMicEvidence(signal())).toEqual(['6.2 filler words a minute, above your target.']);
    });
    it('pace, against the target', () => {
        expect(openMicEvidence(signal({ reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 181.6 }))).toEqual(['182 words a minute, above your target.']);
    });
    it('a measurement with no comparison states the number only', () => {
        expect(openMicEvidence(signal({ comparator: 'no_baseline' }))).toEqual(['6.2 filler words a minute.']);
    });
    it('CASUALTY: no metric, or an invalid signal, yields no line rather than an invented one', () => {
        expect(openMicEvidence(signal({ reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target' }))).toEqual([]);
        expect(openMicEvidence(signal({ metric: 'made_up' }))).toEqual([]);
        expect(openMicEvidence({ ...signal(), prose: 'x' })).toEqual([]);
        expect(openMicEvidence(null)).toEqual([]);
    });
});

describe('focusPointsEvidence — saved point results and recorded length (#1258 G20)', () => {
    const points = [
        { label: 'Shared task board', status: 'detected' as const, detectedAtSeconds: 21, meaningVerified: true },
        { label: ' Two-week pilot. ', status: 'detected' as const, detectedAtSeconds: 64, meaningVerified: true },
        { label: 'Friday review', status: 'not_detected' as const, detectedAtSeconds: null, meaningVerified: true },
        { label: '', status: 'not_detected' as const, detectedAtSeconds: null, meaningVerified: true },
    ];
    it('#46 (PO 2026-12-24): names points by their own saved words (a number only when a saved label is blank), with times, not-detected points, and the recorded length', () => {
        expect(focusPointsEvidence(points, 204)).toEqual([
            'Detected: “Shared task board” at 0:21, “Two-week pilot” at 1:04.',
            'Not detected: “Friday review”, point 4.',
            'Recorded for 3:24.',
        ]);
    });
    it('NC (item 7): results whose engine is unknown are never shown as findings, even when only one point is unproven', () => {
        for (const unproven of [points.map((p) => ({ ...p, meaningVerified: false })), points.map((p, i) => ({ ...p, meaningVerified: i !== 2 }))]) {
            expect(focusPointsEvidence(unproven, 204)).toEqual(['Meaning unverified for this take’s points.', 'Recorded for 3:24.']);
        }
    });
    it('NC: a point with no result keeps the whole take unverified, whether it is the only kind or one among checked points', () => {
        const unavailable = { status: 'unavailable' as const, detectedAtSeconds: null };
        for (const meaningVerified of [undefined, false, true]) { // even a contradictory flag never certifies a missing result
            for (const mixed of [points.map((p) => ({ ...p, ...unavailable, meaningVerified })), points.map((p, i) => (i === 3 ? { ...p, ...unavailable, meaningVerified } : p))]) {
                expect(focusPointsEvidence(mixed, 204)).toEqual(['Meaning unverified for this take’s points.', 'Recorded for 3:24.']);
            }
        }
    });
    it('never compares against a pace guide (the guide is not saved)', () => {
        expect(focusPointsEvidence(points, 204).join(' ')).not.toMatch(/guide/i);
    });
    it('4/4 detected names no missing point; no results means no line at all', () => {
        const all = points.map((p, i) => ({ ...p, status: 'detected' as const, detectedAtSeconds: (i + 1) * 10, meaningVerified: true }));
        expect(focusPointsEvidence(all, 60).some((l) => /Not detected/.test(l))).toBe(false);
        expect(focusPointsEvidence([], 60)).toEqual([]);
    });
});
