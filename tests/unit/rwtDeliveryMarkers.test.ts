// @vitest-environment node
/**
 * Offline controls for rwtDeliveryMarkers.ts (J3 #17 and J9.a #2/#24/#25/#26, over #2300's markers, merged 1dae5123).
 * Each bad fixture is a page #2300 must never render; the old checks (rows visible; a Pace cell equal to saved wpm; fillers and
 * clarity "not a number") could not see any of them. #2300's own unit tests own the #38 reader's full fixtures; only the rule's
 * edges are smoke-tested here.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { pauseDenominatorSeconds, pauseMethodOf } from '../../frontend/src/contracts/pauseMethod';
import { PDF_SAVED_COLUMNS } from '../live/helpers/rwtPdfTruth';
import {
    deliveryMarkerVerdict, deliverySaveConfirmed, deliverySignalsVerdict, focusDeliveryAfterSaveVerdict, readSessionRowMarkersInPage,
    FOCUS_STRIP_REASONS, savedDeliverySignals, savedFillerRate, savedPauseSeconds, SIGNAL_REASON_WORDS,
    type MarkerRead,
} from '../live/helpers/rwtDeliveryMarkers';

const measured = (value: string, text = value): MarkerRead => ({ state: 'measured', value, reason: null, text });
const unavailable = (reason: string | null, text = 'Not measured'): MarkerRead => ({ state: 'unavailable', value: null, reason, text });

describe('readSessionRowMarkersInPage: by marker id (the real Progress row is rwtProgressRowReader.test.tsx)', () => {
    it('reads one marker, reports an absent one as null and a doubled one as duplicated', () => {
        const el = { getAttribute: (n: string) => (({ 'data-state': 'measured', 'data-value': '2.4' }) as Record<string, string>)[n] ?? null, textContent: 'Fillers (/min)2.4' };
        const byId: Record<string, unknown[]> = { f: [el], p: [], d: [el, el] };
        vi.stubGlobal('document', { querySelectorAll: (q: string) => byId[/"(.+)"/.exec(q)![1]] });
        try {
            expect(readSessionRowMarkersInPage({ fillers: 'f', pace: 'p', pauses: 'd' })).toEqual({
                fillers: { state: 'measured', value: '2.4', reason: null, text: 'Fillers (/min)2.4' }, pace: null,
                pauses: { state: 'duplicated', value: null, reason: null, text: null } });
        } finally { vi.unstubAllGlobals(); }
    });
});

describe('deliveryMarkerVerdict: marker = visible = saved', () => {
    it('good: a measured value equal to the visible number and the saved value as the product rounds it', () => {
        expect(deliveryMarkerVerdict(measured('84', '84 wpm'), { state: 'measured', value: 84 })).toEqual({ status: 'PASS', reason: 'measured_equals_saved' });
        expect(deliveryMarkerVerdict(measured('2.00', '2.00/min'), { state: 'measured', value: 2 })).toMatchObject({ status: 'PASS' });
    });
    it('a rate must be the exact one-decimal number: 2 counted in 51 s shows 2.4, and the raw count 2 FAILs (fillers and pauses)', () => {
        const saved = savedDeliverySignals({ wpm: 141.2, duration: 51, filler_counts: { um: 1, you_know: 1 }, pause_metrics: { silencePercentage: 10, transitionPauses: 1, extendedPauses: 1, longestPause: 1.2 } });
        for (const k of ['fillers', 'pauses'] as const) {
            expect(deliveryMarkerVerdict(measured('2.4'), saved[k]).status).toBe('PASS');
            for (const wrong of ['2', '2.0', '2.3', '2.35', '2.5', '1']) expect([k, wrong, deliveryMarkerVerdict(measured(wrong), saved[k]).reason]).toEqual([k, wrong, 'not_saved']);
        }
        // A whole-number rate may be written either way.
        for (const same of ['2', '2.0']) expect(deliveryMarkerVerdict(measured(same), savedFillerRate({ um: 2 }, 60)).status).toBe('PASS');
    });
    it('pace follows each page: Progress shows the stored value, the Focus review the rounded one', () => {
        const row = { wpm: 141.6, duration: 60 };
        expect(deliveryMarkerVerdict(measured('141.6'), savedDeliverySignals(row).pace).status).toBe('PASS');
        expect(deliveryMarkerVerdict(measured('142'), savedDeliverySignals(row).pace).status).toBe('FAIL');
        expect(deliveryMarkerVerdict(measured('142'), savedDeliverySignals(row, { pace: 'rounded' }).pace).status).toBe('PASS');
        expect(deliveryMarkerVerdict(measured('141'), savedDeliverySignals(row, { pace: 'rounded' }).pace).status).toBe('FAIL');
    });
    it('good: unavailable with a reason and no number, where nothing was saved', () => {
        expect(deliveryMarkerVerdict(unavailable('no_filler_map'), { state: 'unavailable', reason: 'no_filler_map' })).toEqual({ status: 'PASS', reason: 'unavailable_with_reason' });
    });
    it.each([
        ['an invented measured zero where nothing was saved (#26)', measured('0'), { state: 'unavailable', reason: 'no_filler_map' }, 'invented_value'],
        ['unavailable while the saved row has a value', unavailable('none'), { state: 'measured', value: 3 }, 'saved_value_hidden'],
        ['unavailable with no reason (#25)', unavailable(''), { state: 'unavailable', reason: 'x' }, 'no_reason'],
        ['unavailable that still shows a number', unavailable('no map', '0 per min'), { state: 'unavailable', reason: 'x' }, 'unavailable_shows_number'],
        ['marker value differs from the visible number', measured('84', '81 wpm'), { state: 'measured', value: 84 }, 'visible_differs'],
        ['marker and visible agree but differ from the saved row (#8 live/saved drift)', measured('81', '81 wpm'), { state: 'measured', value: 92 }, 'not_saved'],
        ['one tenth off', measured('4.4', '4.4'), { state: 'measured', value: 4.3 }, 'not_saved'],
        ['a value that is not a number', measured('fast', 'fast'), { state: 'measured', value: 3 }, 'value_not_number'],
        ['the marker is absent', null, { state: 'measured', value: 3 }, 'marker_missing'],
        ['an unknown or duplicated state', { state: 'duplicated', value: null, reason: null, text: null }, { state: 'measured', value: 3 }, 'unknown_state'],
    ] as const)('bad: %s FAILs', (_n, marker, saved, reason) => {
        expect(deliveryMarkerVerdict(marker as MarkerRead | null, saved as never)).toEqual({ status: 'FAIL', reason });
    });
    it('missing evidence HOLDs, never PASS', () => {
        expect(deliveryMarkerVerdict(undefined, { state: 'measured', value: 3 }).status).toBe('HOLD');
        expect(deliveryMarkerVerdict(measured('3'), { state: 'unread' }).status).toBe('HOLD');
    });
    it('all three: the worst signal decides, FAIL over HOLD', () => {
        const saved = savedDeliverySignals({ wpm: 84, duration: 60, filler_counts: { um: 2 }, pause_metrics: { silencePercentage: 10, transitionPauses: 4, extendedPauses: 1, longestPause: 2 } });
        const good = { pace: measured('84'), pauses: measured('5.0'), fillers: measured('2.0') };
        expect(deliverySignalsVerdict(good, saved).status).toBe('PASS');
        expect(deliverySignalsVerdict({ ...good, pauses: undefined }, saved).status).toBe('HOLD');
        expect(deliverySignalsVerdict({ ...good, pauses: undefined, fillers: measured('0') }, saved)).toMatchObject({ status: 'FAIL', reason: 'not_saved' });
    });
});

describe('savedDeliverySignals: the seeded J9.a row and the #38 smoke cases', () => {
    it('the seeded older row (wpm 12, no filler map, no pause metrics): pace measured, fillers and pauses unavailable', () => {
        expect(savedDeliverySignals({ wpm: 12, duration: 60 })).toEqual({
            pace: { state: 'measured', value: 12 }, pauses: { state: 'unavailable', reason: 'no_pause_metrics' }, fillers: { state: 'unavailable', reason: 'no_filler_map' },
        });
    });
    it('#38 smoke: mixed 2.00/min; discourse words never count; total-only, malformed and no counted filler are unavailable', () => {
        expect(savedFillerRate({ um: 1, you_know: 1, like: 3 }, 60)).toEqual({ state: 'measured', value: 2 });
        expect(savedFillerRate({ like: 4, so: 2 }, 60)).toEqual({ state: 'unavailable', reason: 'no_counted_filler' });
        expect(savedFillerRate({ total: 4 }, 60)).toEqual({ state: 'unavailable', reason: 'total_only' });
        expect(savedFillerRate({ um: -1 }, 60)).toEqual({ state: 'unavailable', reason: 'malformed_filler_map' });
        expect(savedFillerRate({}, 60)).toEqual({ state: 'unavailable', reason: 'no_counted_filler' });
        expect(savedFillerRate({ um: 0, like: 4 }, 60)).toEqual({ state: 'unavailable', reason: 'no_counted_filler' });
        // A count that ran writes its own 0 for every counted word: a best-effort 0.0.
        expect(savedFillerRate({ um: 0, uh: 0, ah: 0, you_know: 0, like: 4 }, 60)).toEqual({ state: 'measured', value: 0 });
        // #2300 refuses the whole map for any unapproved key, a `total` beside per-word keys included (fillerCounts.ts).
        expect(savedFillerRate({ um: 2, total: 2 }, 60)).toEqual({ state: 'unavailable', reason: 'malformed_filler_map' });
        expect(savedFillerRate({ um: 2, hmm: 1 }, 60)).toEqual({ state: 'unavailable', reason: 'malformed_filler_map' });
        expect(savedFillerRate({ Um: 2 }, 60)).toEqual({ state: 'unavailable', reason: 'malformed_filler_map' });
    });
    const ZERO = { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 };
    it('pauses: (transition + extended) per minute of the saved duration, from a complete snapshot (#2300 AnalyticsDashboard.tsx)', () => {
        expect(savedDeliverySignals({ wpm: 80, duration: 90, pause_metrics: { silencePercentage: 10, transitionPauses: 2, extendedPauses: 1, longestPause: 2 } }).pauses).toEqual({ state: 'measured', value: 2 });
        // The draft's assumed field is not what #2300 reads: a lone pausesPerMinute is an incomplete snapshot.
        expect(savedDeliverySignals({ wpm: 80, duration: 60, pause_metrics: { pausesPerMinute: 5, totalPauses: 5 } }).pauses)
            .toEqual({ state: 'unavailable', reason: 'incomplete_pause_metrics' });
        expect(savedDeliverySignals({ wpm: 80, duration: 0, pause_metrics: { silencePercentage: 10, transitionPauses: 2, extendedPauses: 1, longestPause: 2 } }).pauses).toEqual({ state: 'unavailable', reason: 'no_duration' });
    });
    it('pauses are divided by the speech a new take saved, and by the whole recording only without that mark; an unusable length is unavailable', () => {
        const row = (more: Record<string, unknown>, duration: unknown = 90) => ({ wpm: 80, duration, pause_metrics: { silencePercentage: 10, transitionPauses: 2, extendedPauses: 1, longestPause: 2, ...more } });
        expect(savedDeliverySignals(row({ speechSpanSeconds: 60 })).pauses).toEqual({ state: 'measured', value: 3 });
        expect(deliveryMarkerVerdict(measured('2.0', 'Pauses (/min): 2.0'), savedDeliverySignals(row({ speechSpanSeconds: 60 })).pauses)).toEqual({ status: 'FAIL', reason: 'not_saved' });
        for (const bad of [0, -1, null, '60', Number.NaN, 95.5, 3_601]) {
            expect([bad, savedDeliverySignals(row({ speechSpanSeconds: bad })).pauses]).toEqual([bad, { state: 'unavailable', reason: 'unusable_speech_span' }]);
        }
    });
    it('savedPauseSeconds says what the app says for every kind of saved measurement', () => {
        for (const pm of [null, undefined, {}, { speechSpanSeconds: 60 }, { speechSpanSeconds: 94.9 }, { speechSpanSeconds: 95 }, { speechSpanSeconds: 95.1 }, { speechSpanSeconds: 0 }, { speechSpanSeconds: null }, { speechSpanSeconds: '60' }, { speechSpanSeconds: 3_601 }, [], 'x', 5]) {
            for (const d of [90, 0, null, '90', 4_000]) {
                const mine = savedPauseSeconds(pm, d);
                const seconds = pauseDenominatorSeconds(pm, d);
                expect([pm, d, mine]).toEqual([pm, d, seconds === null ? null : { method: pauseMethodOf(pm), seconds }]);
            }
        }
    });
    it('an untouched all-zero pause object is unavailable on a reopened row, never a measured 0; an unread row is unread', () => {
        expect(savedDeliverySignals({ wpm: 80, duration: 30, pause_metrics: ZERO }).pauses).toEqual({ state: 'unavailable', reason: 'all_zero_pause_metrics' });
        expect(savedDeliverySignals(null).pace).toEqual({ state: 'unread' });
    });
    it('right after the save (Focus review) an all-zero snapshot may be a measured 0.0 or unavailable with a reason, nothing else', () => {
        const saved = savedDeliverySignals({ wpm: 80, duration: 30, pause_metrics: ZERO }, { allZeroPauses: 'either' }).pauses;
        expect(deliveryMarkerVerdict(measured('0.0', 'Pauses (/min): 0.0'), saved).status).toBe('PASS');
        expect(deliveryMarkerVerdict(unavailable('No pauses were saved', 'Pauses (/min): —'), saved).status).toBe('PASS');
        expect(deliveryMarkerVerdict(measured('1.0', 'Pauses (/min): 1.0'), saved)).toEqual({ status: 'FAIL', reason: 'not_saved' });
        expect(deliveryMarkerVerdict(unavailable('', 'Pauses (/min): —'), saved)).toEqual({ status: 'FAIL', reason: 'no_reason' });
        expect(deliveryMarkerVerdict({ state: 'duplicated', value: null, reason: null, text: null }, saved)).toEqual({ status: 'FAIL', reason: 'unknown_state' });
    });
});

describe('CP-1: an unavailable signal\'s reason must be about that signal, not any reason on the strip', () => {
    const ID = 'take-1';
    const confirmed = { persisted: 'true', id: ID };
    const { savedNumbers, savedPace, fillerRate, rateLength } = FOCUS_STRIP_REASONS;
    // J3.a/J3.b fixtures have no um/uh/ah/"you know": a row without the counted zeros has no filler rate (no_counted_filler).
    const saved = savedDeliverySignals({ wpm: 132, duration: 60, filler_counts: { so: 1 }, pause_metrics: { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 } },
        { allZeroPauses: 'either', pace: 'rounded' });
    // FocusDeliveryStrip.tsx:69-77 (both builds): ONE `focus-delivery-signals-reason` for the whole strip, given to every unavailable marker.
    const strip = (reason: string | null) => ({ pace: measured('132'), pauses: unavailable(reason, 'Pauses (/min): —'), fillers: unavailable(reason, 'Fillers (/min): —') });
    const verdict = (reason: string | null, markers = strip(reason), s = saved) => focusDeliveryAfterSaveVerdict({ confirmation: confirmed, persistedId: ID, markers, saved: s });
    /** savedTakeMetrics.ts:142 PAUSES_ALL_ZERO_REASON (both builds). */
    const PAUSE_ONLY = 'No pauses were saved for this take, so its pause rate isn\u2019t known.';

    it('TODAY 0045e15a (SessionOverhaulView.tsx:1356-1357: pace and pause reasons only): the pause sentence does not cover fillers → FAIL', () => {
        const today = [null, PAUSE_ONLY].filter(Boolean).join(' ');
        expect(verdict(today)).toMatchObject({ status: 'FAIL', reason: 'filler_reason_missing' });
        expect(verdict(today).perKey).toEqual({ pace: 'measured_equals_saved', pauses: 'unavailable_with_reason', fillers: 'filler_reason_missing' });
        // Both rates of a fully measured pause snapshot: no reason node at all today → FAIL no_reason, as before.
        expect(verdict(null, { ...strip(null), pauses: measured('0.0', 'Pauses (/min): 0.0') })).toMatchObject({ status: 'FAIL', reason: 'no_reason' });
    });
    it('v4 (SessionOverhaulView.tsx:691-697 joins each "—"\'s own sentence): PASS, also with several sentences together', () => {
        expect(verdict(`${PAUSE_ONLY} ${fillerRate}`).status).toBe('PASS');
        expect(verdict(fillerRate, { ...strip(fillerRate), pauses: measured('0.0', 'Pauses (/min): 0.0') }).status).toBe('PASS');
        expect(verdict(`${savedPace} ${PAUSE_ONLY} ${fillerRate}`, { ...strip(`${savedPace} ${PAUSE_ONLY} ${fillerRate}`), pace: unavailable(`${savedPace} ${PAUSE_ONLY} ${fillerRate}`) },
            savedDeliverySignals({ duration: 60, filler_counts: { so: 1 }, pause_metrics: null }, { allZeroPauses: 'either', pace: 'rounded' })).status).toBe('PASS');
        // None of the numbers readable: the one sentence covers every signal.
        expect(verdict(savedNumbers).status).toBe('PASS');
    });
    it('fillers need the filler sentence itself; the rate-length sentence counts only when the take has counted fillers and no length', () => {
        // A take whose fillers are unconfirmed: a generic "rates aren\'t shown" is not the filler reason.
        expect(verdict(`${PAUSE_ONLY} ${rateLength}`).perKey.fillers).toBe('filler_reason_missing');
        expect(verdict('Fillers were not shown.').perKey.fillers).toBe('filler_reason_missing');
        const noLength = savedDeliverySignals({ wpm: 132, duration: null, filler_counts: { um: 2 }, pause_metrics: { silencePercentage: 10, transitionPauses: 2, extendedPauses: 1, longestPause: 1 } },
            { allZeroPauses: 'either', pace: 'rounded' });
        expect(noLength.fillers).toEqual({ state: 'unavailable', reason: 'no_duration' });
        expect(verdict(rateLength, undefined, noLength)).toMatchObject({ status: 'PASS' });
        expect(verdict(PAUSE_ONLY, undefined, noLength).perKey.fillers).toBe('filler_reason_missing');
    });
    it('Progress rows (one reason per signal, AnalyticsDashboard.tsx RowMetric) keep the word rule; each word set names only its signal', () => {
        const row = savedDeliverySignals({ wpm: 12, duration: 60 });
        expect(deliverySignalsVerdict({ pace: measured('12'), pauses: unavailable('Pauses weren\u2019t measured for this take'), fillers: unavailable('Fillers weren\u2019t measured for this take') }, row).status).toBe('PASS');
        expect(deliverySignalsVerdict({ pace: measured('12'), pauses: unavailable('No recorded length for this take, so no pause rate'), fillers: unavailable('No recorded length for this take, so no filler rate') }, row).status).toBe('PASS');
        expect(deliverySignalsVerdict({ pace: measured('12'), pauses: unavailable('Fillers weren\u2019t measured for this take'), fillers: unavailable('Fillers weren\u2019t measured for this take') }, row))
            .toMatchObject({ status: 'FAIL', reason: 'reason_not_about_signal' });
        expect(SIGNAL_REASON_WORDS.pace.test(savedPace)).toBe(true);
        expect(SIGNAL_REASON_WORDS.fillers.test(PAUSE_ONLY)).toBe(false);
        // Without a key the single-marker rule is unchanged (callers that judge one marker on its own).
        expect(deliveryMarkerVerdict(unavailable(PAUSE_ONLY), saved.fillers).status).toBe('PASS');
        expect(deliveryMarkerVerdict(unavailable(PAUSE_ONLY), saved.fillers, 'fillers').reason).toBe('reason_not_about_signal');
        expect(deliveryMarkerVerdict(unavailable(PAUSE_ONLY), saved.fillers, 'fillers', 'focus_strip').reason).toBe('filler_reason_missing');
    });
});

/**
 * PIN: FOCUS_STRIP_REASONS are copied from SessionOverhaulView.tsx (it cannot be imported in Node; see the helper). Each copy must
 * equal the exported constant in the source. This series lands with Elon's v5, which exports all four, so this pin requires
 * them unconditionally (on main 0045e15a alone it fails, as it should: today's strip has no filler reason).
 */
describe('PIN: the Focus strip reason sentences equal SessionOverhaulView.tsx', () => {
    const src = readFileSync('frontend/src/components/session/SessionOverhaulView.tsx', 'utf8');
    const exported = (name: string) => new RegExp(`export const ${name} = "([^"]*)";`).exec(src)?.[1] ?? null;
    it('saved-numbers and saved-pace sentences (both builds)', () => {
        expect(exported('SAVED_NUMBERS_UNAVAILABLE_REASON')).toBe(FOCUS_STRIP_REASONS.savedNumbers);
        expect(exported('SAVED_PACE_UNAVAILABLE_REASON')).toBe(FOCUS_STRIP_REASONS.savedPace);
    });
    it('the two rate sentences equal the exported constants, and the filler one is used when no filler rate is shown (v5)', () => {
        expect(exported('FILLER_RATE_UNAVAILABLE_REASON')).toBe(FOCUS_STRIP_REASONS.fillerRate);
        expect(exported('RATE_LENGTH_UNAVAILABLE_REASON')).toBe(FOCUS_STRIP_REASONS.rateLength);
        expect(src).toContain('reviewFillerCount === null ? FILLER_RATE_UNAVAILABLE_REASON : null');
    });
});

describe('A21 (J3 #17): the Focus delivery read is tied to this take\'s confirmed save', () => {
    const ID = 'take-1';
    const saved = savedDeliverySignals({ wpm: 132, duration: 60, filler_counts: { um: 2, uh: 1 }, pause_metrics: { silencePercentage: 10, transitionPauses: 3, extendedPauses: 1, longestPause: 2 } }, { allZeroPauses: 'either' });
    const none = { pace: null, pauses: null, fillers: null };
    const good = { pace: measured('132'), pauses: measured('4.0'), fillers: measured('3.0') };
    const confirmed = { persisted: 'true', id: ID };
    it('slow save, not yet confirmed: HOLD save_unconfirmed, where the old fixed-wait read gave FAIL marker_missing', () => {
        // The old step judged whatever was attached after 5 s, so a save confirmed later FAILed a correct review.
        expect(deliverySignalsVerdict(none, saved)).toMatchObject({ status: 'FAIL', reason: 'marker_missing' });
        expect(focusDeliveryAfterSaveVerdict({ confirmation: { persisted: null, id: null }, persistedId: ID, markers: none, saved }))
            .toEqual({ status: 'HOLD', reason: 'save_unconfirmed', perKey: { pace: 'save_unconfirmed', pauses: 'save_unconfirmed', fillers: 'save_unconfirmed' } });
        // Another take's marker, a missing id or 'false' is no confirmation of this take.
        for (const c of [{ persisted: 'true', id: 'take-0' }, { persisted: 'true', id: null }, { persisted: 'false', id: ID }, null]) {
            expect(deliverySaveConfirmed(c, ID)).toBe(false);
            expect(focusDeliveryAfterSaveVerdict({ confirmation: c, persistedId: ID, markers: none, saved }).reason).toBe('save_unconfirmed');
        }
    });
    it('confirmed save, marker missing: still FAIL marker_missing (a confirmed save with no signals is a product miss)', () => {
        expect(deliverySaveConfirmed(confirmed, ID)).toBe(true);
        expect(focusDeliveryAfterSaveVerdict({ confirmation: confirmed, persistedId: ID, markers: none, saved })).toMatchObject({ status: 'FAIL', reason: 'marker_missing' });
        expect(focusDeliveryAfterSaveVerdict({ confirmation: confirmed, persistedId: ID, markers: { ...good, pauses: null }, saved })).toMatchObject({ status: 'FAIL', reason: 'marker_missing' });
    });
    it('confirmed save: judged exactly as before (good PASSes, an invented or different number FAILs)', () => {
        expect(focusDeliveryAfterSaveVerdict({ confirmation: confirmed, persistedId: ID, markers: good, saved }).status).toBe('PASS');
        expect(focusDeliveryAfterSaveVerdict({ confirmation: confirmed, persistedId: ID, markers: { ...good, fillers: measured('2.0') }, saved })).toMatchObject({ status: 'FAIL', reason: 'not_saved' });
    });
    it('an unread page marker or no saved take HOLDs, never PASS', () => {
        expect(deliverySaveConfirmed(undefined, ID)).toBe(false);
        expect(focusDeliveryAfterSaveVerdict({ confirmation: undefined, persistedId: ID, markers: good, saved }).reason).toBe('confirmation_unread');
        expect(deliverySaveConfirmed(confirmed, null)).toBe(false);
        expect(focusDeliveryAfterSaveVerdict({ confirmation: confirmed, persistedId: null, markers: good, saved }).reason).toBe('no_saved_take');
    });
    it('the product renders the signals only after the confirmed save, and the page marker is published with that confirmation', () => {
        const VIEW = readFileSync('frontend/src/components/session/SessionOverhaulView.tsx', 'utf8');
        const METRICS = readFileSync('frontend/src/services/review/savedTakeMetrics.ts', 'utf8');
        const PAGE = readFileSync('frontend/src/pages/SessionPage.tsx', 'utf8');
        const ANCHORS = readFileSync('frontend/src/lib/forensicAnchors.ts', 'utf8');
        const CTRL = readFileSync('frontend/src/services/SpeechRuntimeController.ts', 'utf8');
        expect(VIEW).toContain("signals={inAfter && reviewPauses.kind !== 'live' ? {");
        expect(METRICS).toContain("if (!input.saveConfirmed) return { kind: 'live' };");
        expect(PAGE).toContain('saveConfirmed: completedSessionId !== null && completedSessionId === reviewSessionId,');
        expect(ANCHORS).toContain("root.setAttribute('data-session-persisted', 'true');");
        expect(ANCHORS).toContain("root.setAttribute('data-session-persisted-id', sessionId);");
        // One synchronous callback publishes the page marker and completedSessionId (the product's saveConfirmed) together.
        const start = CTRL.indexOf("this.publishIfStopOwner(stopAuthority, token, 'saved_marker', () => {");
        const callback = CTRL.slice(start, CTRL.indexOf('// Track 1 finalized reconciliation', start));
        expect(start).toBeGreaterThan(0);
        expect(callback).toContain('this.updateSessionPersisted(true, persistedSessionMarker ?? undefined);');
        expect(callback).toContain('useSessionStore.getState().setCompletedSessionId(sessionId ?? null);');
    });
    it('wiring: the step waits for this take\'s confirmation, reads it, gates the panel wait on it and judges with the confirmed verdict', () => {
        const FPJ = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
        const step = FPJ.slice(FPJ.indexOf("test.step('row 11 — Focus delivery signals (#17)'"), FPJ.indexOf("receipt.row('Focus delivery signals shown = saved'"));
        const order = [
            "document.documentElement.getAttribute('data-session-persisted') === 'true'\n                    && document.documentElement.getAttribute('data-session-persisted-id') === id, persistedId, { timeout: 5_000 })",
            "persisted: document.documentElement.getAttribute('data-session-persisted'),",
            'if (deliverySaveConfirmed(confirmation, persistedId)) {',
            "getByTestId('focus-delivery-signals').first().waitFor({ state: 'attached', timeout: 5_000 })",
            'const v = focusDeliveryAfterSaveVerdict({ confirmation, persistedId, markers,',
        ].map((t) => step.indexOf(t));
        expect(order.every((n) => n >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(step).not.toContain('deliverySignalsVerdict(');
        expect(step.match(/waitForFunction\(/g)).toHaveLength(1);
    });
});

describe('wiring: the J3 row and the J9.a reads use #2300\'s marker names, and the reviewed lists require the J3 row', () => {
    const FPJ = readFileSync('tests/live/helpers/rwtFocusPointsJourney.ts', 'utf8');
    const BILL = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
    const ACC = readFileSync('tests/live/helpers/rwtAcceptance.ts', 'utf8');
    const ALLOW = readFileSync('tools/cloud-test/nightly/coaching-row-allowlist.cjs', 'utf8');
    it('J3 #17', () => {
        expect(FPJ).toContain('page.getByTestId(`focus-delivery-${key}`)');
        expect(FPJ).toContain("page.getByTestId('focus-delivery-signals-reason')");
        // No fixed wait: one condition wait for the panel; the reason node is counted, never awaited.
        const step = FPJ.slice(FPJ.indexOf("test.step('row 11 — Focus delivery signals (#17)'"), FPJ.indexOf("receipt.row('Focus delivery signals shown = saved'"));
        expect(step.match(/waitFor\(/g)).toHaveLength(1);
        expect(step).toContain("getByTestId('focus-delivery-signals').first().waitFor({ state: 'attached', timeout: 5_000 })");
        expect(step).not.toMatch(/waitForTimeout|setTimeout|textContent\(\{ timeout/);
        expect(FPJ).toContain("{ allZeroPauses: 'either', pace: 'rounded' }");
        expect(FPJ).toContain("receipt.row('Focus delivery signals shown = saved', v.status,");
        expect(ACC).toContain("'Focus delivery signals shown = saved'");
        expect(ALLOW).toContain("['Focus delivery signals shown = saved', 'focus-delivery-signals-shown-saved']");
    });
    it('the marker ids and attributes are the ones main renders', () => {
        const DASH = readFileSync('frontend/src/components/AnalyticsDashboard.tsx', 'utf8');
        const STRIP = readFileSync('frontend/src/components/session/FocusDeliveryStrip.tsx', 'utf8');
        for (const k of ['pace', 'pauses', 'fillers']) expect(DASH).toContain('id={`session-row-' + k + '-${session.id}`}');
        expect(DASH).toMatch(/data-state=\{value === null \? 'unavailable' : 'measured'\}\s+data-value=\{value \?\? undefined\}\s+data-reason=/);
        expect(DASH).toContain('calculateRatePerMinute(getSessionPauseCount(session), pauseDenominatorSeconds(session.pause_metrics, seconds) ?? 0, 1)');
        expect(STRIP).toContain('data-testid={`focus-delivery-${key}`}');
        expect(STRIP).toContain('data-testid="focus-delivery-signals-reason"');
    });
    it('J9.a: each owned row, its three markers, against the member\'s saved rows', () => {
        expect(BILL).toContain('other.getByTestId(`session-row-${key}-${sid}`)');
        // M8 (Sam's hunk S-M8) widens J9.a's select to PDF_SAVED_COLUMNS; the three-marker read still needs all five columns.
        expect(BILL).toContain('.select(PDF_SAVED_COLUMNS)');
        for (const c of ['id', 'wpm', 'duration', 'filler_counts', 'pause_metrics']) expect(PDF_SAVED_COLUMNS.split(',')).toContain(c);
        expect(BILL).not.toContain('session-history-metric-');
    });
});
