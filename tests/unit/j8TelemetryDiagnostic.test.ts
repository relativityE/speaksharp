/**
 * PO option B (2026-12-20): the J8 per-family analytics diagnostic, browser side. Pure counting over synthetic tap events.
 */
import { describe, expect, it } from 'vitest';
import { J8_DIAGNOSTIC_FAMILIES, j8TelemetryDiagnostic, lastSend2xxAt, legBindingValid, legDiagnostic, type DiagnosticEvent } from '../live/helpers/j8TelemetryDiagnostic';

const J = 'journey-PLANTED-1';
const R = 'release-sha-1'; // the file carries the release by design (the runner binds it and never prints it)
let at = 0;
const ev = (event: string, over: Partial<DiagnosticEvent> = {}): DiagnosticEvent => ({ event, at: (at += 1), journeyId: J, bootId: 'boot-PLANTED-1', batch: 1, trafficType: 'canary', releaseSha: R, ...over });
const submit = (outcome: string, seq: number, over: Partial<DiagnosticEvent> = {}) => ev('feedback_submit', { fields: { outcome, submit_seq: seq }, ...over });
const ok = [{ batches: [1], outcome: '2xx' }];

describe('J8 telemetry diagnostic (browser side)', () => {
    it('counts each family for the leg\'s one journey, and transport2xx only for events in a 2xx request', () => {
        const events = [ev('feedback_dialog_opened'), ev('feedback_field', { batch: 2 }), ev('feedback_field', { batch: 3 }),
            submit('attempted', 1), submit('storage_ok', 1), ev('feedback_field', { journeyId: 'journey-OTHER' })];
        const d = legDiagnostic(events, [...ok, { batches: [2], outcome: '5xx' }, { batches: [3], outcome: 'pending' }], [J], R);
        if (d === 'unbound') throw new Error('expected a bound leg');
        expect(d.families.feedback_dialog_opened).toEqual({ envelope: 1, transport2xx: 1 });
        expect(d.families.feedback_field).toEqual({ envelope: 2, transport2xx: 0 });
        expect(d.families.feedback_submit).toEqual({ envelope: 2, transport2xx: 2 });
        expect(Object.keys(d.families)).toEqual([...J8_DIAGNOSTIC_FAMILIES]);
    });

    it('pre-journey families count by the journey\'s ONE boot; another boot is not counted; two boots are boot-unbound', () => {
        const pre = [ev('account_identified', { journeyId: undefined }), ev('account_identified', { journeyId: undefined, bootId: 'boot-OTHER' }),
            ev('telemetry_positive_control', { journeyId: undefined, bootId: 'boot-OTHER' })];
        const one = legDiagnostic([...pre, ev('feedback_field')], ok, [J], R);
        if (one === 'unbound') throw new Error('expected a bound leg');
        expect(one.families.account_identified).toEqual({ envelope: 1, transport2xx: 1 });
        expect(one.families.telemetry_positive_control).toEqual({ envelope: 0, transport2xx: 0 });
        const two = legDiagnostic([...pre, ev('feedback_field'), ev('feedback_submit', { bootId: 'boot-OTHER' })], ok, [J], R);
        if (two === 'unbound') throw new Error('expected a bound leg');
        expect(two.families.account_identified).toBe('boot-unbound');
        expect(two.families.telemetry_positive_control).toBe('boot-unbound');
    });

    it('feedback: attempts resolve to their own outcome; unresolved attempts and unmatched outcome events are counted apart', () => {
        const d = legDiagnostic([submit('attempted', 1), submit('storage_ok', 1), submit('attempted', 2), submit('storage_failed', 3)], ok, [J], R);
        if (d === 'unbound') throw new Error('expected a bound leg');
        expect(d.feedback).toEqual({ attempts: 2, stored: 1, failed: 0, unresolved: 1, observedOutcomeEvents: 2, observedOutcomeEventsUnmatched: 1 });
        const none = legDiagnostic([ev('feedback_field')], ok, [J], R);
        if (none === 'unbound') throw new Error('expected a bound leg');
        expect(none.feedback).toEqual({ attempts: 0, stored: 0, failed: 0, unresolved: 0, observedOutcomeEvents: 0, observedOutcomeEventsUnmatched: 0 });
    });

    it('a leg not bound to exactly one journey is unbound (negative control)', () => {
        expect(legDiagnostic([ev('feedback_field')], ok, [])).toBe('unbound');
        expect(legDiagnostic([ev('feedback_field')], ok, [J, 'journey-PLANTED-2'])).toBe('unbound');
    });

    it('the file carries closed names and counts only: no journey or boot id, payload or property value', () => {
        const out = j8TelemetryDiagnostic({ suite: 's', release: R, runnerAttempt: 'a', blindBeacons: 2, legs: ['J8.a', 'J8.b', 'J8.c'],
            legJourneys: { 'J8.a': [J], 'J8.b': [], 'J8.c': ['journey-PLANTED-3'] },
            events: [ev('account_identified', { journeyId: undefined }), submit('attempted', 1, { fields: { outcome: 'attempted', submit_seq: 1, error_category: 'PLANTED' } })],
            transports: ok });
        if (out === null) throw new Error('expected a file');
        expect(out.attempted).toBe('unknown');
        expect(out.blindBeaconsRun).toBe(2);
        expect(out.legs['J8.b']).toBe('unbound');
        expect(JSON.stringify(out)).not.toContain('PLANTED');
    });

    it('Sam V2 review 1: user-class traffic and another release are never counted (negative controls)', () => {
        const events = [ev('feedback_field'), ev('feedback_field', { trafficType: 'user' }), ev('feedback_field', { trafficType: undefined }),
            ev('feedback_field', { releaseSha: 'release-OTHER' }), ev('feedback_field', { releaseSha: undefined }),
            ev('account_identified', { journeyId: undefined, trafficType: 'user' }), submit('attempted', 1, { trafficType: 'user' })];
        const d = legDiagnostic(events, ok, [J], R);
        if (d === 'unbound') throw new Error('expected a bound leg');
        expect(d.families.feedback_field).toEqual({ envelope: 1, transport2xx: 1 });
        expect(d.families.account_identified).toEqual({ envelope: 0, transport2xx: 0 });
        expect(d.feedback.attempts).toBe(0);
        const noRelease = legDiagnostic(events, ok, [J], '');
        if (noRelease === 'unbound') throw new Error('expected a bound leg');
        expect(noRelease.families.feedback_field).toEqual({ envelope: 0, transport2xx: 0 });
    });

    it('Sam V2 review 2: one journey bound to two legs writes no file at all (negative control)', () => {
        const base = { suite: 's', release: R, runnerAttempt: 'a', blindBeacons: 0, legs: ['J8.a', 'J8.b', 'J8.c'], events: [ev('feedback_field')], transports: ok };
        expect(j8TelemetryDiagnostic({ ...base, legJourneys: { 'J8.a': [J], 'J8.b': [], 'J8.c': [J] } })).toBeNull();
        expect(j8TelemetryDiagnostic({ ...base, legJourneys: { 'J8.a': [J, J], 'J8.b': [], 'J8.c': [] } })).toBeNull();
        expect(legBindingValid(['J8.a', 'J8.b'], { 'J8.a': [J], 'J8.b': ['journey-PLANTED-2'] })).toBe(true);
        expect(j8TelemetryDiagnostic({ ...base, legJourneys: { 'J8.a': [J], 'J8.b': [], 'J8.c': [] } })).not.toBeNull();
    });
    it('#2262 item 5: lastSend2xxAt is the latest 2xx answer that carried this release\'s canary events; nothing else counts', () => {
        const events = [ev('feedback_field', { batch: 1 }), ev('feedback_submit', { batch: 2 }), ev('feedback_field', { batch: 3, trafficType: 'user' }),
            ev('feedback_field', { batch: 4, releaseSha: 'other-release' })];
        const t = (batches: number[], outcome: string, answeredAt?: number) => ({ batches, outcome, ...(answeredAt === undefined ? {} : { answeredAt }) });
        expect(lastSend2xxAt(events, [t([1], '2xx', 100), t([2], '2xx', 200)], R)).toBe(200);
        // Negative controls: a non-2xx answer, user traffic, another release, a missing time.
        expect(lastSend2xxAt(events, [t([1], '2xx', 100), t([2], '5xx', 900)], R)).toBe(100);
        expect(lastSend2xxAt(events, [t([1], '2xx', 100), t([3], '2xx', 900), t([4], '2xx', 900)], R)).toBe(100);
        expect(lastSend2xxAt(events, [t([1], '2xx')], R)).toBe(null);
        expect(lastSend2xxAt([], [t([1], '2xx', 100)], R)).toBe(null);
        const file = j8TelemetryDiagnostic({ suite: 's', release: R, runnerAttempt: 'a', blindBeacons: 0, legs: ['J8.a'], legJourneys: { 'J8.a': [J] },
            events, transports: [t([2], '2xx', 300)] });
        expect(file?.lastSend2xxAt).toBe(300);
    });
});
