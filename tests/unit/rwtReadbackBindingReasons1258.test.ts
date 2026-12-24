// @vitest-environment node
/**
 * #1258 F3 (RWT run 38104864048): `readback journey binding` HOLD listed `share_feedback` and `session_pdf_export` as
 * missing although both actions succeeded in the UI, and the receipt could not say why — capture refusals and oracle
 * rejections all collapsed to `null`. Every miss now carries one closed, content-free reason: the capture's own refusal
 * (`no_capture/<outcome>`) or the oracle check that failed. Valid bindings are unchanged.
 */
import { describe, expect, it } from 'vitest';
import { bindReadbackJourneys } from '../live/helpers/rwtOracles';
import { AnalyticsTap } from '../live/helpers/rwtJourney';
import type { ReadbackActionBinding, ReadbackActionStage } from '../live/helpers/rwtAcceptance';

const RELEASE = 'a'.repeat(40);
const RUN_ID = '38104864048';
const RUN_ATTEMPT = '1';
const ORIGIN = 'https://speaksharp.example';
const control = { event: 'telemetry_positive_control', at: 6, journeyId: 'journey-reloaded', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary' };
const backToList = { event: 'journey_step', at: 7, journeyId: 'journey-reloaded', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary', journeyStep: 'route_change', toRoute: '/analytics' };
const action = (stage: ReadbackActionStage, overrides: Partial<ReadbackActionBinding> = {}): ReadbackActionBinding => ({
    stage, journeyId: 'journey-reloaded', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary',
    runId: RUN_ID, runAttempt: RUN_ATTEMPT, entry: 'route_change', capturedAt: 10, ...overrides,
});
const plan = (events: readonly object[], extra: Record<string, unknown>) => bindReadbackJourneys(events as never, {
    recording: [], feedback: true, pdfExport: true,
    expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT, ...extra,
});
/** The run-1 order: detail reload (boot 2, Analytics), Back to Dashboard (route), PDF, then feedback on the list. */
const reloadedTap = (events: readonly object[]) => {
    const tap = new AnalyticsTap();
    tap.noteDocument(`${ORIGIN}/analytics/s-1`, 5);
    tap.events.push(...(events as never[]));
    return tap;
};

describe('#1258 F3 — every missing readback binding says why (closed, content-free)', () => {
    it('valid feedback and PDF captures still bind, with no reasons emitted', () => {
        const tap = reloadedTap([control, backToList]);
        tap.captureActionBinding('session_pdf_export', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics`);
        tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics`);
        expect(tap.actionCaptures).toEqual([
            { stage: 'session_pdf_export', outcome: 'captured', at: expect.any(Number) },
            { stage: 'share_feedback', outcome: 'captured', at: expect.any(Number) },
        ]);
        const result = plan(tap.events, { actionBindings: tap.actionBindings, actionCaptures: tap.actionCaptures });
        expect(result).toEqual({
            journeys: [{ journeyId: 'journey-reloaded', stages: ['share_feedback', 'session_pdf_export'] }],
            reportedJourneyIds: [], missingBindings: [],
        });
    });

    it.each([
        ['the reloaded boot\'s positive control was not yet sent', [], `${ORIGIN}/analytics`, 'no_current_boot_control'],
        ['the action ran off Analytics', [control, backToList], `${ORIGIN}/session`, 'not_analytics_page'],
        ['the boot\'s latest route left Analytics', [control, { ...backToList, toRoute: '/session' }], `${ORIGIN}/analytics`, 'route_not_analytics'],
    ])('a refused capture is reported as no_capture/<outcome>: %s', (_label, events, url, outcome) => {
        const tap = reloadedTap(events as object[]);
        expect(tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, url as string)).toBeNull();
        expect(tap.actionCaptures).toEqual([{ stage: 'share_feedback', outcome, at: expect.any(Number) }]);
        const result = plan(tap.events, { pdfExport: false, actionBindings: tap.actionBindings, actionCaptures: tap.actionCaptures });
        expect(result.missingBindings).toEqual(['share_feedback']);
        expect(result.bindingReasons).toEqual({ share_feedback: `no_capture/${outcome}` });
    });

    it('wrong run, release or attempt identity is identity_mismatch (still fail-closed)', () => {
        for (const changed of [{ runId: '38104864047' }, { releaseSha: 'b'.repeat(40) }, { runAttempt: '2' }, { trafficType: 'user' }]) {
            const result = plan([control, backToList], { pdfExport: false, actionBindings: [action('share_feedback', changed)], actionCaptures: [] });
            expect(result.journeys).toEqual([]);
            expect(result.bindingReasons).toEqual({ share_feedback: 'identity_mismatch' });
        }
    });

    it('a stale boot is boot_not_latest; a moved route is route_not_latest; a foreign anchor is anchor_mismatch', () => {
        const newerBoot = { ...control, at: 8, bootId: 'boot-3', journeyId: 'journey-3' };
        expect(plan([control, backToList, newerBoot], { pdfExport: false, actionBindings: [action('share_feedback')] }).bindingReasons)
            .toEqual({ share_feedback: 'boot_not_latest' });
        const moved = { ...backToList, at: 8, journeyId: 'journey-moved' };
        expect(plan([control, backToList, moved], { pdfExport: false, actionBindings: [action('share_feedback')] }).bindingReasons)
            .toEqual({ share_feedback: 'route_not_latest' });
        const foreign = { event: 'feedback_submit', at: 11, journeyId: 'journey-x', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary' };
        expect(plan([control, backToList, foreign], { pdfExport: false, actionBindings: [action('share_feedback')] }).bindingReasons)
            .toEqual({ share_feedback: 'anchor_mismatch' });
    });

    it('no capture attempt at all is no_capture; two captures for one action are duplicate_capture', () => {
        expect(plan([control, backToList], { actionBindings: [action('share_feedback')], actionCaptures: [] }).bindingReasons)
            .toEqual({ session_pdf_export: 'no_capture' });
        expect(plan([control, backToList], { pdfExport: false, actionBindings: [action('share_feedback'), action('share_feedback')] }).bindingReasons)
            .toEqual({ share_feedback: 'duplicate_capture' });
    });

    it('Practice again never started: repeat recording stays absent (take_not_started), never borrowed', () => {
        const result = bindReadbackJourneys([control] as never, {
            recording: [], repeatRecording: ['session_during'], takes: { first: null, repeat: null }, feedback: false,
        });
        expect(result.journeys).toEqual([]);
        expect(result.missingBindings).toEqual(['repeat_recording']);
        expect(result.bindingReasons).toEqual({ repeat_recording: 'take_not_started' });
    });

    it('reasons are closed tokens: no ids, emails, routes or run numbers leak into them', () => {
        const tap = reloadedTap([]);
        tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics/s-1`);
        const result = plan(tap.events, { actionBindings: tap.actionBindings, actionCaptures: tap.actionCaptures });
        expect(JSON.stringify(result.bindingReasons)).not.toMatch(/journey-|boot-|s-1|38104864048|@|\/analytics/);
    });
});

describe.each(['/progress', '/analytics'])('paired readback refusal reasons: %s', (route) => {
    const events = [control, { ...backToList, toRoute: route }];
    it('binds the current boot under either alias and keeps all identity mismatch reasons', () => {
        const tap = new AnalyticsTap();
        tap.noteDocument(`${ORIGIN}${route}/s-1`, 5);
        tap.events.push(...events);
        tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}${route}`);
        expect(plan(tap.events, { pdfExport: false, actionBindings: tap.actionBindings, actionCaptures: tap.actionCaptures }).missingBindings).toEqual([]);
        for (const changed of [{ runId: 'wrong' }, { runAttempt: '99' }, { releaseSha: 'b'.repeat(40) }, { trafficType: 'user' }]) {
            expect(plan(events, { pdfExport: false, actionBindings: [action('share_feedback', changed)] }).bindingReasons)
                .toEqual({ share_feedback: 'identity_mismatch' });
        }
        const newer = { ...control, at: 8, bootId: 'boot-3', journeyId: 'other' };
        expect(plan([...events, newer], { pdfExport: false, actionBindings: [action('share_feedback')] }).bindingReasons)
            .toEqual({ share_feedback: 'boot_not_latest' });
    });
    it('reports route_not_latest for a lookalike normalized route without exposing it', () => {
        const result = plan([control, { ...backToList, toRoute: `${route}ive` }], {
            pdfExport: false, actionBindings: [action('share_feedback')],
        });
        expect(result.journeys).toEqual([]);
        expect(result.bindingReasons).toEqual({ share_feedback: 'route_not_latest' });
        expect(JSON.stringify(result.bindingReasons)).not.toMatch(/progress|analytics|journey-|boot-|38104864048/);
    });
});

// Moved from tests/unit/rwtReadbackActionBinding1570.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtOracles.ts's helper contract runs this file, so its bindReadbackJourneys cases are one contract.
describe('the readback action bindings (#1570), with the binding reasons', () => {
    const RELEASE = 'a'.repeat(40);
    const RUN_ID = '37658306531';
    const RUN_ATTEMPT = '2';
    const ORIGIN = 'https://speaksharp.example';
    const BASE = [
        { event: 'telemetry_positive_control', at: 1, journeyId: 'journey-pre-product', bootId: 'boot-current', releaseSha: RELEASE, trafficType: 'canary' },
        { event: 'journey_step', at: 2, journeyId: 'journey-current', bootId: 'boot-current', releaseSha: RELEASE, trafficType: 'canary', journeyStep: 'route_change', toRoute: '/analytics/id' },
    ];
    const action = (stage: ReadbackActionStage, overrides: Partial<ReadbackActionBinding> = {}): ReadbackActionBinding => ({
        stage, journeyId: 'journey-current', bootId: 'boot-current', releaseSha: RELEASE,
        trafficType: 'canary', runId: RUN_ID, runAttempt: RUN_ATTEMPT, entry: 'route_change', capturedAt: 10, ...overrides,
    });
    const plan = (actionBindings: readonly ReadbackActionBinding[]) => bindReadbackJourneys(BASE, {
        recording: [], feedback: true, pdfExport: true, actionBindings,
        expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
    });

    describe('#1570 P1 — action-time readback bindings survive blind anchor beacons', () => {
        it('binds both declared stages from their pre-action route snapshots when both anchor beacons are hidden', () => {
            const result = plan([action('share_feedback'), action('session_pdf_export')]);
            expect(result).toEqual({
                journeys: [{ journeyId: 'journey-current', stages: ['share_feedback', 'session_pdf_export'] }],
                reportedJourneyIds: ['journey-pre-product'], missingBindings: [],
            });
            expect(JSON.stringify(result)).not.toMatch(/boot-current|37658306531|session_id|transcript|email/i);
        });

        it('requires an independent binding even when an anchor happened to be decoded', () => {
            const events = [...BASE, { event: 'feedback_submit', at: 3, journeyId: 'journey-current', bootId: 'boot-current', releaseSha: RELEASE, trafficType: 'canary' }];
            const result = bindReadbackJourneys(events, {
                recording: [], feedback: true, actionBindings: [], expectedReleaseSha: RELEASE,
                expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
            });
            expect(result.journeys).toEqual([]);
            expect(result.missingBindings).toEqual(['share_feedback']);
        });

        it.each([
            ['wrong run', { runId: '37658306530' }],
            ['wrong boot', { bootId: 'boot-from-another-page' }],
            ['wrong release', { releaseSha: 'b'.repeat(40) }],
            ['wrong traffic class', { trafficType: 'user' }],
        ])('fails closed for %s action identity', (_label, changed) => {
            const result = bindReadbackJourneys(BASE, {
                recording: [], feedback: true, actionBindings: [action('share_feedback', changed)],
                expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
            });
            expect(result.journeys).toEqual([]);
            expect(result.missingBindings).toEqual(['share_feedback']);
        });

        it('rejects mixed action and decoded-anchor journeys instead of borrowing either identity', () => {
            const events = [...BASE, { event: 'feedback_submit', at: 3, journeyId: 'journey-other', bootId: 'boot-other', releaseSha: RELEASE, trafficType: 'canary' }];
            const result = bindReadbackJourneys(events, {
                recording: [], feedback: true, actionBindings: [action('share_feedback')],
                expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
            });
            expect(result.journeys).toEqual([]);
            expect(result.missingBindings).toEqual(['share_feedback']);
        });

        it('rejects duplicate bindings for one action and a route without a same-boot positive control', () => {
            expect(plan([action('share_feedback'), action('share_feedback'), action('session_pdf_export')]).missingBindings)
                .toEqual(['share_feedback']);
            const noBoot = [{ ...BASE[1], bootId: 'unobserved-boot' }];
            const result = bindReadbackJourneys(noBoot, {
                recording: [], feedback: true, actionBindings: [action('share_feedback')],
                expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
            });
            expect(result.missingBindings).toEqual(['share_feedback']);
        });

        it('accepts the boot-scoped positive control from the pre-product journey', () => {
            expect(plan([action('share_feedback'), action('session_pdf_export')]).missingBindings).toEqual([]);
        });

        it('does not accept a positive control from another boot or traffic class', () => {
            for (const control of [
                { ...BASE[0], bootId: 'boot-other' },
                { ...BASE[0], trafficType: 'user' },
            ]) {
                const result = bindReadbackJourneys([control, BASE[1]], {
                    recording: [], feedback: true, actionBindings: [action('share_feedback')],
                    expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
                });
                expect(result.missingBindings).toEqual(['share_feedback']);
            }
        });

        it('AnalyticsTap snapshots the last decoded Analytics route identity before the action anchor exists', () => {
            const tap = new AnalyticsTap();
            tap.events.push(...BASE);
            const captured = tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics/s-1`);
            expect(captured).toEqual(action('share_feedback', { capturedAt: expect.any(Number) }));
            expect(tap.actionBindings).toEqual([captured]);
            expect(tap.events.some((event) => event.event === 'feedback_submit')).toBe(false);
            expect(tap.captureActionBinding('session_pdf_export', 'b'.repeat(40), RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics`)).toBeNull();
            expect(tap.captureActionBinding('session_pdf_export', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/session`)).toBeNull();
            expect(tap.actionBindings).toHaveLength(1);
        });

        describe('Codex P1 r4212726964 — a hard reload binds the post-reload boot, never the pre-reload route', () => {
            // The Focus journey: Analytics detail reached by route_change (boot 1), hard reload (boot 2: its first render emits no
            // route_change), then Share Feedback. The Node tap still holds boot 1's route.
            const preReload = [
                { event: 'telemetry_positive_control', at: 1, journeyId: 'journey-home', bootId: 'boot-1', releaseSha: RELEASE, trafficType: 'canary' },
                { event: 'journey_step', at: 2, journeyId: 'journey-stale', bootId: 'boot-1', releaseSha: RELEASE, trafficType: 'canary', journeyStep: 'route_change', toRoute: '/analytics/id' },
            ];
            const postReload = { event: 'telemetry_positive_control', at: 6, journeyId: 'journey-reloaded', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary' };
            const reloadedTap = (events: readonly (typeof preReload)[number][]) => {
                const tap = new AnalyticsTap();
                tap.events.push(...preReload);
                tap.noteDocument(`${ORIGIN}/analytics/s-1`, 5);
                tap.events.push(...events);
                return tap;
            };
            const bindFeedback = (events: readonly object[], bindings: readonly ReadbackActionBinding[]) => bindReadbackJourneys(events as never, {
                recording: [], feedback: true, actionBindings: bindings,
                expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
            });

            it('captures the reloaded boot and binds feedback to it when the feedback beacon is blind', () => {
                const tap = reloadedTap([postReload]);
                const captured = tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics/s-1`);
                expect(captured).toMatchObject({ journeyId: 'journey-reloaded', bootId: 'boot-2', entry: 'boot_load' });
                const result = bindFeedback(tap.events, tap.actionBindings);
                expect(result.journeys).toEqual([{ journeyId: 'journey-reloaded', stages: ['share_feedback'] }]);
                expect(result.missingBindings).toEqual([]);
            });

            it('binds the reloaded boot when its feedback_submit was decoded too (no anchor/binding mismatch)', () => {
                const tap = reloadedTap([postReload]);
                tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics/s-1`);
                const submit = { event: 'feedback_submit', at: 8, journeyId: 'journey-reloaded', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary' };
                const result = bindFeedback([...tap.events, submit], tap.actionBindings);
                expect(result.journeys).toEqual([{ journeyId: 'journey-reloaded', stages: ['share_feedback'] }]);
                expect(result.missingBindings).toEqual([]);
            });

            it('refuses to capture before the reloaded boot\'s positive control is seen (never falls back to boot 1)', () => {
                const tap = reloadedTap([]);
                expect(tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics/s-1`)).toBeNull();
                expect(tap.actionBindings).toEqual([]);
            });

            it('the oracle rejects a pre-reload route binding once a newer boot\'s control preceded the action', () => {
                const stale = action('share_feedback', { journeyId: 'journey-stale', bootId: 'boot-1', capturedAt: 7 });
                const result = bindFeedback([...preReload, postReload], [stale]);
                expect(result.journeys).toEqual([]);
                expect(result.missingBindings).toEqual(['share_feedback']);
            });

            it('the oracle rejects a boot_load binding when that boot routed before the action', () => {
                const routed = { event: 'journey_step', at: 7, journeyId: 'journey-later', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary', journeyStep: 'route_change', toRoute: '/analytics' };
                const bootLoad = action('share_feedback', { journeyId: 'journey-reloaded', bootId: 'boot-2', entry: 'boot_load', capturedAt: 9 });
                expect(bindFeedback([...preReload, postReload, routed], [bootLoad]).missingBindings).toEqual(['share_feedback']);
            });

            it('after the reload, a later in-boot route to the Analytics list (the PDF path) binds by that route', () => {
                const back = { event: 'journey_step', at: 7, journeyId: 'journey-reloaded', bootId: 'boot-2', releaseSha: RELEASE, trafficType: 'canary', journeyStep: 'route_change', toRoute: '/analytics' };
                const tap = reloadedTap([postReload, back]);
                const captured = tap.captureActionBinding('session_pdf_export', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics`);
                expect(captured).toMatchObject({ journeyId: 'journey-reloaded', bootId: 'boot-2', entry: 'route_change' });
                const result = bindReadbackJourneys(tap.events, {
                    recording: [], pdfExport: true, actionBindings: tap.actionBindings,
                    expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
                });
                expect(result.journeys).toEqual([{ journeyId: 'journey-reloaded', stages: ['session_pdf_export'] }]);
            });

            it('a boot loaded onto a non-Analytics page is not bound by its control alone', () => {
                const tap = new AnalyticsTap();
                tap.noteDocument(`${ORIGIN}/session`, 5);
                tap.events.push(postReload);
                expect(tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}/analytics/s-1`)).toBeNull();
            });
        });
    });

    describe.each(['/progress', '/analytics'])('paired readback identity fences: %s', (route) => {
        const events = BASE.map((event) => event.event === 'journey_step' ? { ...event, toRoute: `${route}/id` } : event);
        const bind = (bindings: readonly ReadbackActionBinding[], inputEvents = events) => bindReadbackJourneys(inputEvents, {
            recording: [], feedback: true, actionBindings: bindings,
            expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
        });

        it('captures and binds the normalized route and actual detail URL without needing an action beacon', () => {
            const tap = new AnalyticsTap();
            tap.events.push(...events);
            const captured = tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}${route}/s-1`);
            expect(captured).toEqual(action('share_feedback', { capturedAt: expect.any(Number) }));
            expect(bind(tap.actionBindings).journeys).toEqual([{ journeyId: 'journey-current', stages: ['share_feedback'] }]);
        });

        it.each([
            ['wrong run', { runId: 'wrong-run' }],
            ['wrong attempt', { runAttempt: '99' }],
            ['wrong boot', { bootId: 'other-boot' }],
            ['wrong release', { releaseSha: 'b'.repeat(40) }],
            ['wrong traffic', { trafficType: 'user' }],
        ])('still rejects %s', (_label, changed) => {
            const result = bind([action('share_feedback', changed)]);
            expect(result.journeys).toEqual([]);
            expect(result.missingBindings).toEqual(['share_feedback']);
        });

        it('still rejects duplicate action bindings, foreign anchors and a moved latest route', () => {
            expect(bind([action('share_feedback'), action('share_feedback')]).missingBindings).toEqual(['share_feedback']);
            const foreign = { event: 'feedback_submit', at: 3, journeyId: 'foreign', bootId: 'boot-current', releaseSha: RELEASE, trafficType: 'canary' };
            expect(bind([action('share_feedback')], [...events, foreign]).missingBindings).toEqual(['share_feedback']);
            const moved = { ...events[1], at: 3, toRoute: '/session' };
            expect(bind([action('share_feedback')], [...events, moved]).missingBindings).toEqual(['share_feedback']);
        });

        it('will not capture a query-only route, lookalike prefix or extra segment', () => {
            for (const pathname of [`/session?next=${route}`, `${route}ive`, `${route}/s-1/extra`]) {
                const tap = new AnalyticsTap();
                tap.events.push(...events);
                expect(tap.captureActionBinding('share_feedback', RELEASE, RUN_ID, RUN_ATTEMPT, `${ORIGIN}${pathname}`)).toBeNull();
                expect(tap.actionBindings).toEqual([]);
            }
        });
    });

    describe('Sam, Dec 24 ruling 3 — J1.a\'s PDF event is proved for its own take, not merely first globally', () => {
        // The action-time capture is taken just before J1 presses its own take's download (download-pdf-btn-<take>), at 10.
        const pdf = (at: number, journeyId: string, bootId: string) => ({ event: 'session_pdf_downloaded', at, journeyId, bootId, releaseSha: RELEASE, trafficType: 'canary' });
        const pdfPlan = (events: readonly Record<string, unknown>[]) => bindReadbackJourneys([...BASE, ...events] as never, {
            recording: [], feedback: false, pdfExport: true, actionBindings: [action('session_pdf_export')],
            expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT,
        });
        it('an earlier PDF event of another take or leg (another journey, e.g. M8\'s) is report-only: J1.a binds the one its own press sent', () => {
            const r = pdfPlan([pdf(5, 'journey-other', 'boot-other'), pdf(12, 'journey-current', 'boot-current')]);
            expect(r.missingBindings).toEqual([]);
            expect(r.journeys).toEqual([{ journeyId: 'journey-current', stages: ['session_pdf_export'] }]);
            expect(r.reportedJourneyIds).toEqual(expect.arrayContaining(['journey-other']));
        });
        it('a later PDF event in another journey is report-only too, never this binding\'s anchor', () => {
            const r = pdfPlan([pdf(12, 'journey-current', 'boot-current'), pdf(20, 'journey-later', 'boot-later')]);
            expect(r.missingBindings).toEqual([]);
            expect(r.reportedJourneyIds).toEqual(expect.arrayContaining(['journey-later']));
        });
        it('the first PDF event after its own press landing in another journey still fails closed (anchor_mismatch), whatever came before', () => {
            for (const events of [[pdf(12, 'journey-other', 'boot-other')], [pdf(5, 'journey-current', 'boot-current'), pdf(12, 'journey-other', 'boot-other')]]) {
                const r = pdfPlan(events);
                expect(r.missingBindings).toEqual(['session_pdf_export']);
                expect(r.bindingReasons).toEqual({ session_pdf_export: 'anchor_mismatch' });
            }
        });
        it('feedback keeps its own rule: the first canary feedback_submit, unchanged', () => {
            const events = [...BASE, { event: 'feedback_submit', at: 12, journeyId: 'journey-other', bootId: 'boot-other', releaseSha: RELEASE, trafficType: 'canary' }];
            const r = bindReadbackJourneys(events, { recording: [], feedback: true, actionBindings: [action('share_feedback')],
                expectedReleaseSha: RELEASE, expectedRunId: RUN_ID, expectedRunAttempt: RUN_ATTEMPT });
            expect(r.missingBindings).toEqual(['share_feedback']);
        });
    });
});
