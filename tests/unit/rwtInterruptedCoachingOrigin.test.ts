// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    INTERRUPTED_COACHING_HTTP, INTERRUPTED_COACHING_JOURNEY, INTERRUPTED_COACHING_ORIGINS, INTERRUPTED_COACHING_PRODUCER_ORDER,
    INTERRUPTED_COACHING_REQUEST_CORRELATION,
    interruptedCoachingRequestOrigin, type OriginTapEvent,
} from '../live/helpers/rwtInterruptedCoachingOrigin';
import { producerTsOf } from '../live/helpers/rwtJourney';

// J3.b evidence-only diagnostic (Sam, Dec 20): closed words, bounded counts, no verdict and no readback change.
const TAKE = 'att-take-a';
const BOOT = 'boot-1';
const REL = 'a'.repeat(40);
const JOURNEY = 'jr-take';
const REQ = 'req-answered';
const start: OriginTapEvent = { event: 'session_started', trafficType: 'canary', journeyId: JOURNEY, attemptId: TAKE, bootId: BOOT, releaseSha: REL, producerTs: 1_000 };
const saved = (ts = 5_000): OriginTapEvent => ({ event: 'session_saved', attemptId: TAKE, bootId: BOOT, releaseSha: REL, producerTs: ts });
const req = (origin: string | undefined, o: Partial<OriginTapEvent> = {}): OriginTapEvent => ({
    event: 'ai_coaching_lifecycle', stage: 'requested', trafficType: 'canary', journeyId: JOURNEY, bootId: BOOT, releaseSha: REL, originAttemptId: origin,
    diagnosticRequestId: REQ, producerTs: 4_000, ...o,
});
const before: OriginTapEvent[] = [{ event: 'session_started', trafficType: 'canary', attemptId: 'att-earlier', bootId: BOOT, releaseSha: REL }];
// The take's bounded window covers the events under test unless a test narrows it.
const win = (events: OriginTapEvent[]): [number, number] => [before.length, before.length + events.length];
const run = (events: OriginTapEvent[], opts: { window?: [number, number] | null; complete?: boolean; sent?: { attemptId: string | null }[] | null; answered?: (string | null)[] | null } = {}) =>
    interruptedCoachingRequestOrigin([...before, ...events], opts.window === undefined ? win(events) : opts.window, opts.complete ?? true,
        opts.sent === undefined ? [{ attemptId: TAKE }] : opts.sent, opts.answered === undefined ? [REQ] : opts.answered);

describe('J3.b interrupted-take coaching request origin (evidence only)', () => {
    it('own take: a requested row naming the take, produced before the save', () => {
        const r = run([start, req(TAKE), saved()]);
        expect(r).toEqual({ origin: 'own-take', counts: { own: 1, other: 0, blank: 0, outOfScope: 0 }, producerOrder: 'before-save', ownObservedAfterSave: 0,
            http: 'http-observed-own', requestCorrelation: 'own-origin-same-request', ownOriginJourney: 'take-journey' });
    });

    it('Sam (1): the window opens at the take start, not the save, so a request produced before the save is seen', () => {
        expect(run([start, req(TAKE), saved()]).origin).toBe('own-take');
        // Opening at the save would have missed it: the same rows read from the save index see nothing.
        expect(interruptedCoachingRequestOrigin([...before, start, req(TAKE), saved()], [before.length + 2, before.length + 3], true, []).origin).toBe('take-unidentified');
    });

    it('Sam (1): producer order is reported apart from observation order (a late flush stays before-save by producer time)', () => {
        const r = run([start, saved(5_000), req(TAKE, { producerTs: 4_000 })]);
        expect(r.producerOrder).toBe('before-save');
        expect(r.ownObservedAfterSave).toBe(1);
        expect(run([start, saved(5_000), req(TAKE, { producerTs: 6_000 })]).producerOrder).toBe('after-save');
        expect(run([start, saved(5_000), req(TAKE, { producerTs: undefined })]).producerOrder).toBe('producer-time-missing');
        expect(run([start, req(TAKE)]).producerOrder).toBe('producer-time-missing');
    });

    it('other take, blank origin, and none observed are distinct; none-observed never claims non-emission', () => {
        expect(run([start, req('att-other'), saved()]).origin).toBe('other-take');
        expect(run([start, req(undefined), saved()]).origin).toBe('no-origin');
        expect(run([start, req('  '), saved()]).origin).toBe('no-origin');
        expect(run([start, saved()]).origin).toBe('none-observed');
        expect(INTERRUPTED_COACHING_ORIGINS).not.toContain('not-emitted');
    });

    it('Sam (3): own + other, own + blank, other + blank and duplicates are mixed with bounded counts, never resolved by precedence', () => {
        for (const rows of [[req(TAKE), req('att-other')], [req(TAKE), req(undefined)], [req('att-other'), req(undefined)]]) {
            expect(run([start, ...rows, saved()]).origin).toBe('mixed');
        }
        const dup = run([start, req(TAKE), req(TAKE), saved()]);
        expect(dup.origin).toBe('own-take');
        expect(dup.counts.own).toBe(2);
        const flood = run([start, ...Array.from({ length: 50 }, () => req('att-other')), saved()]);
        expect(flood.counts.other).toBe(20);
    });

    it('NEGATIVE: an unrelated boot or release is out of scope, never counted as own or other', () => {
        const r = run([start, req(TAKE, { bootId: 'boot-2' }), req(TAKE, { releaseSha: 'b'.repeat(40) }), saved()]);
        expect(r.origin).toBe('none-observed');
        expect(r.counts).toEqual({ own: 0, other: 0, blank: 0, outOfScope: 2 });
    });

    it('NEGATIVE: an unrelated earlier take before the window is not the take, and its request is not counted', () => {
        const r = interruptedCoachingRequestOrigin([...before, req('att-earlier'), start, saved()], [before.length + 1, before.length + 3], true, []);
        expect(r.origin).toBe('none-observed');
        expect(r.counts.other).toBe(0);
    });

    it('NEGATIVE: non-requested lifecycle stages and other events never count', () => {
        expect(run([start, req(TAKE, { stage: 'settled' }), { event: 'ai_coaching_diagnostic', originAttemptId: TAKE }, saved()]).origin).toBe('none-observed');
    });

    it('NEGATIVE: unreadable capture or an unknown window is window-unproven; an unidentified take is take-unidentified', () => {
        expect(run([start, req(TAKE), saved()], { complete: false }).origin).toBe('window-unproven');
        expect(run([start, req(TAKE), saved()], { window: null }).origin).toBe('window-unproven');
        expect(run([start, req(TAKE), saved()], { window: [-1, 2] }).origin).toBe('window-unproven');
        expect(run([start, req(TAKE), saved()], { window: [3, 2] }).origin).toBe('window-unproven');
        expect(run([start, req(TAKE), saved()], { window: [1, 99] }).origin).toBe('window-unproven');
        expect(run([{ ...start, bootId: undefined }, req(TAKE), saved()]).origin).toBe('take-unidentified');
        expect(run([{ ...start, trafficType: 'organic' }, req(TAKE), saved()]).origin).toBe('take-unidentified');
    });

    it('Sam (6cd2a664): the take is the ONE canary Start inside its own bounded window; two are ambiguous, never first-wins', () => {
        const later: OriginTapEvent = { ...start, attemptId: 'att-later' };
        expect(run([start, later, req(TAKE), saved()]).origin).toBe('window-unproven');
        // A later take's Start AFTER the bounded window cannot stand in for it, and the window still observes late rows.
        const events = [start, saved(), later, req(TAKE)];
        expect(interruptedCoachingRequestOrigin([...before, ...events], [before.length, before.length + 2], true, [], [REQ]).origin).toBe('own-take');
        // A window holding only the later take's Start binds THAT take: this take's request is then another take's, never its own.
        expect(interruptedCoachingRequestOrigin([...before, ...events], [before.length + 2, before.length + 3], true, [], [REQ]).origin).toBe('other-take');
    });

    it('NEGATIVE (6cd2a664): a requested row of another traffic class is out of scope', () => {
        const r = run([start, req(TAKE, { trafficType: 'organic' }), req(TAKE, { trafficType: undefined }), saved()]);
        expect(r.origin).toBe('none-observed');
        expect(r.counts.outOfScope).toBe(2);
    });

    it('Sam (2): HTTP is observation only: own, other, mixed, not observed, unreadable', () => {
        expect(run([start, req(TAKE), saved()], { sent: [{ attemptId: TAKE }] }).http).toBe('http-observed-own');
        expect(run([start, req(TAKE), saved()], { sent: [{ attemptId: 'att-other' }] }).http).toBe('http-observed-other');
        expect(run([start, req(TAKE), saved()], { sent: [{ attemptId: null }] }).http).toBe('http-observed-other');
        expect(run([start, req(TAKE), saved()], { sent: [{ attemptId: TAKE }, { attemptId: 'x' }] }).http).toBe('http-observed-mixed');
        expect(run([start, req(TAKE), saved()], { sent: [] }).http).toBe('http-not-observed');
        expect(run([start, req(TAKE), saved()], { sent: null }).http).toBe('unreadable');
        expect(INTERRUPTED_COACHING_HTTP).not.toContain('not-sent');
    });

    it('Sam: the answered exact-session request is correlated by id; a right-origin row for a DIFFERENT request is a decoy', () => {
        expect(run([start, req(TAKE), saved()]).requestCorrelation).toBe('own-origin-same-request');
        const decoy = run([start, req(TAKE, { diagnosticRequestId: 'req-decoy' }), saved()]);
        expect(decoy.origin).toBe('own-take');
        expect(decoy.requestCorrelation).toBe('own-origin-other-request');
        expect(run([start, req(TAKE, { diagnosticRequestId: undefined }), saved()]).requestCorrelation).toBe('own-origin-other-request');
    });

    it('Sam: the answered request under a wrong or blank origin is named as such, and both at once are ambiguous', () => {
        expect(run([start, req('att-other'), saved()]).requestCorrelation).toBe('request-under-other-origin');
        expect(run([start, req(undefined), saved()]).requestCorrelation).toBe('request-under-blank-origin');
        expect(run([start, req(TAKE), req('att-other'), saved()]).requestCorrelation).toBe('request-ambiguous');
        expect(run([start, req('att-other', { diagnosticRequestId: 'x' }), saved()]).requestCorrelation).toBe('request-not-observed');
    });

    it('NEGATIVE: the answered request on another boot or release is out of scope, so it is not observed', () => {
        expect(run([start, req(TAKE, { bootId: 'boot-2' }), saved()]).requestCorrelation).toBe('request-not-observed');
        expect(run([start, req(TAKE, { releaseSha: 'b'.repeat(40) }), saved()]).requestCorrelation).toBe('request-not-observed');
    });

    it('no answered exchange, or one with no readable request id, is said as such; never inferred', () => {
        expect(run([start, req(TAKE), saved()], { answered: [] }).requestCorrelation).toBe('no-answered-exchange');
        expect(run([start, req(TAKE), saved()], { answered: null }).requestCorrelation).toBe('answered-unreadable');
        expect(run([start, req(TAKE), saved()], { answered: [REQ, null] }).requestCorrelation).toBe('answered-unreadable');
        expect(run([start, req(TAKE), saved()], { complete: false }).requestCorrelation).toBe('not-applicable');
    });

    it('Sam: an own-origin row under a different ambient journey is told apart from a wrong or missing origin', () => {
        expect(run([start, req(TAKE), saved()]).ownOriginJourney).toBe('take-journey');
        const ambient = run([start, req(TAKE, { journeyId: 'jr-ambient' }), saved()]);
        expect(ambient.origin).toBe('own-take');
        expect(ambient.ownOriginJourney).toBe('other-journey');
        expect(run([start, req(TAKE), req(TAKE, { journeyId: 'jr-ambient', diagnosticRequestId: 'r2' }), saved()]).ownOriginJourney).toBe('mixed');
        expect(run([start, req(TAKE, { journeyId: undefined }), saved()]).ownOriginJourney).toBe('journey-missing');
        expect(run([start, req('att-other', { journeyId: 'jr-ambient' }), saved()]).ownOriginJourney).toBe('not-applicable');
    });

    it('every word is from the closed sets, and the output carries no id, content or timestamp', () => {
        const r = run([start, req(TAKE), req('att-other'), saved()]);
        expect(INTERRUPTED_COACHING_ORIGINS).toContain(r.origin);
        expect(INTERRUPTED_COACHING_PRODUCER_ORDER).toContain(r.producerOrder);
        expect(INTERRUPTED_COACHING_HTTP).toContain(r.http);
        expect(INTERRUPTED_COACHING_REQUEST_CORRELATION).toContain(r.requestCorrelation);
        expect(INTERRUPTED_COACHING_JOURNEY).toContain(r.ownOriginJourney);
        const text = JSON.stringify(r);
        for (const forbidden of [TAKE, 'att-other', BOOT, REL, JOURNEY, REQ, '4000', '5000']) expect(text).not.toContain(forbidden);
    });

    it('the tap reads producer time exactly as the readback does', () => {
        expect(producerTsOf(12.5)).toBe(12.5);
        expect(producerTsOf(' 42 ')).toBe(42);
        expect(producerTsOf(Number.NaN)).toBeUndefined();
        expect(producerTsOf('42ms')).toBeUndefined();
        expect(producerTsOf(null)).toBeUndefined();
    });

    it('the Focus journey records it as meta only (no row, no verdict) and the readback binding is unchanged', () => {
        const src = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
        const at = src.indexOf('const seen = interruptedCoachingRequestOrigin(');
        expect(at).toBeGreaterThan(-1);
        const block = src.slice(at, src.indexOf('receipt.write(testInfo,', at));
        expect(block).not.toMatch(/receipt\.(row|halt)\(/);
        expect(block.match(/receipt\.meta\.interruptedCoaching\w+ = /g)).toHaveLength(10);
        expect(src).toContain("repeatRecording: ['session_during', 'session_interrupted_repeat'],");
    });
});
