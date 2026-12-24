// @vitest-environment node
/**
 * Finding #14 on #2302, with the journey author's hunk E-F14R in rwtJourney.ts: the analytics tap keeps `focus_points_decided`'s governed
 * fields (closed enums and integers only), so the J3 row can judge the take's one event. Bodies below are what #2302's emitter
 * sends (focusMeaningTelemetry.ts:40-49).
 */
import { describe, expect, it } from 'vitest';
import { AnalyticsTap } from '../live/helpers/rwtJourney';
import { focusDecidedEventVerdict } from '../live/helpers/rwtFocusDecidedEvent';

type Handler = (request: unknown) => void;
const fakePage = () => {
    const handlers: Handler[] = [];
    return { page: { on: (event: string, handler: Handler) => { if (event === 'request') handlers.push(handler); } }, fire: (r: unknown) => handlers.forEach((h) => h(r)) };
};
const post = (body: string) => ({ url: () => 'https://us.i.posthog.com/e/?ip=0', method: () => 'POST', postDataBuffer: () => Buffer.from(body, 'utf8') });
const envelope = { journey_id: 'j-1', attempt_id: 'a-first', traffic_type: 'canary' };

describe('AnalyticsTap keeps focus_points_decided fields for the #14 row', () => {
    it('a decoded event carries its engine, reason, count and ordered results; prose is dropped', () => {
        const { page, fire } = fakePage();
        const tap = new AnalyticsTap();
        tap.attach(page as never);
        fire(post(JSON.stringify([
            { event: 'session_started', properties: envelope },
            { event: 'focus_points_decided', properties: { ...envelope, decided_by: 'meaning', fallback_reason: 'none', points_decided: 4,
                point_verdicts: ['covered', 'covered', 'partial', 'missing'] } },
            { event: 'focus_points_decided', properties: { ...envelope, attempt_id: 'a-repeat', decided_by: 'My topic text', point_verdicts: ['a label'] } },
        ])));
        const decided = tap.sent('focus_points_decided');
        expect(decided[0].focusDecided).toEqual({ decidedBy: 'meaning', fallbackReason: 'none', pointsDecided: 4, pointVerdicts: ['covered', 'covered', 'partial', 'missing'] });
        expect(decided[1].focusDecided).toEqual({ decidedBy: null, fallbackReason: null, pointsDecided: null, pointVerdicts: [null] });
        // Other events carry no such field.
        expect(tap.sent('session_started')[0].focusDecided).toBeUndefined();
        expect(focusDecidedEventVerdict({ events: tap.events, take: { attemptId: 'a-first', journeyId: 'j-1' }, expectedPoints: 4,
            savedVerdicts: ['covered', 'covered', 'partial', 'missing'], words: 'spoken', blindInWindow: 0 }))
            .toEqual({ status: 'PASS', reason: 'decided_by_meaning' });
    });
});
