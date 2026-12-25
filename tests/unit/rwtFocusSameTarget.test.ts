// AHT-02 / AHT-03 row `Practice again keeps the saved target`. PO 2026-12-23 (item 7): a saved Focus take names no missed point, so
// repeating it shows and stores no target; Practice again from the LIVE review shows exactly that review's step, labelled as an
// unsaved on-device suggestion, and stores nothing. Fail closed.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    CUE_DISCLOSURE, CUE_LABEL, FOCUS_SAME_TARGET_ROW, OPEN_ATTEMPT_KEY, PENDING_TARGET_TEXT, focusSameTargetVerdict, readCueInPage,
    LOCAL_MEANING_LABEL, readDeviceCheckInPage, readReviewStepInPage, readTargetInPage, type CueRead, type FocusSameTargetInput, type FocusSet, type SessionRow, type TargetRead,
} from '../live/helpers/rwtFocusSameTarget';
import { NO_COMPARISON_ROW, REPEAT_METRIC_ROW, noComparisonVerdict, panelFromReadings, readSettledPanel, type PanelReading } from '../live/helpers/repeatMetricWording';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';

const here = path.dirname(fileURLToPath(import.meta.url));
const journey = readFileSync(path.join(here, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
const card = readFileSync(path.join(here, '../../frontend/src/components/session/CoachingCard.tsx'), 'utf8');
const OWNER = 'owner-uid';
const ACTION = 'Make this point next run: “Timeline”.';
const source: SessionRow = { id: 'src', user_id: OWNER, product: 'focus_points', status: 'completed', transcript_state: 'kept' };
const focus: FocusSet = {
    briefId: 'brief-1', projectId: 'proj-1', topic: 'Quarterly review', labels: ['Budget', 'Timeline', 'Risks', 'Ask'],
    verdicts: ['detected', 'not_detected', 'detected', 'unavailable'],
};
const attempt = () => ({ userId: OWNER, sourceSessionId: 'src', repeatTarget: { version: 1 } });
const absent: TargetRead = { kind: 'absent', instruction: null, openAttempt: null };
const ready: TargetRead = { kind: 'ready', instruction: ACTION, openAttempt: attempt() };
const cueRead = (over: Partial<NonNullable<CueRead['recording']>> = {}, reviewStep: CueRead['reviewStep'] = ACTION): CueRead =>
    ({ reviewStep, checkedOnDevice: true, recording: { cue: ACTION, label: CUE_LABEL, disclosure: CUE_DISCLOSURE, target: absent, ...over } });
const NO_CUE = cueRead({ cue: null, label: null, disclosure: null }, null);
const input = (over: Partial<FocusSameTargetInput> = {}): FocusSameTargetInput => ({
    ownerId: OWNER, source, sourceFocus: focus, reads: [absent], cue: cueRead(), everyPointSpoken: false,
    sourceFocusAfter: { ...focus }, repeatSessionId: 'rep', repeatFocus: { briefId: focus.briefId, labels: [...focus.labels] }, ...over,
});

it('the harness label is the product\'s own', () => {
    expect(readFileSync(path.join(here, '../../frontend/src/services/review/focusMeaningReview.ts'), 'utf8')).toContain(`LOCAL_MEANING_LABEL = '${LOCAL_MEANING_LABEL}'`);
});

describe('focusSameTargetVerdict', () => {
    it('J3.b: no target from the saved take, and the live review\'s step repeated word for word, unsaved', () => {
        expect(focusSameTargetVerdict(input())).toMatchObject({ verdict: 'PASS',
            evidence: { reason: 'no-target-correct', shown: 'absent', resultsKept: true, sameSet: true, reviewStep: true, cueShown: true, cueMatches: true } });
    });
    it('J3.a: every point found, so the review has no step and the recording shows none', () => {
        expect(focusSameTargetVerdict(input({ everyPointSpoken: true, cue: NO_CUE }))).toMatchObject({ verdict: 'PASS',
            evidence: { reason: 'no-target-correct', reviewStep: false, cueShown: false, cueMatches: true } });
    });
    it.each<[string, Partial<FocusSameTargetInput>, 'FAIL' | 'HOLD', string]>([
        ['the source could not be read', { source: 'error' }, 'HOLD', 'source-unread'],
        ['its set could not be read', { sourceFocus: 'error' }, 'HOLD', 'source-unread'],
        ['there is no source', { source: null }, 'HOLD', 'saved-take-missing'],
        ['the source is another account\'s', { source: { ...source, user_id: 'other' } }, 'HOLD', 'saved-take-missing'],
        ['the source is Open Mic', { source: { ...source, product: 'open_mic' } }, 'HOLD', 'saved-take-missing'],
        ['there is no set', { sourceFocus: null }, 'HOLD', 'source-set-missing'],
        ['a saved result is missing', { sourceFocus: { ...focus, verdicts: focus.verdicts.slice(1) } }, 'HOLD', 'saved-results-invalid'],
        ['a saved result is unreadable', { sourceFocus: { ...focus, verdicts: ['detected', null, 'detected', 'detected'] } }, 'HOLD', 'saved-results-invalid'],
        ['a saved result is not one the product saves', { sourceFocus: { ...focus, verdicts: ['detected', 'missed', 'detected', 'detected'] } }, 'HOLD', 'saved-results-invalid'],
        ['the repeat did not save', { repeatSessionId: null }, 'HOLD', 'no-distinct-repeat'],
        ['the repeat is the same take', { repeatSessionId: 'src' }, 'HOLD', 'no-distinct-repeat'],
        ['the page was never read', { reads: [] }, 'HOLD', 'not-observed'],
        ['a target was shown for the saved take', { reads: [ready, absent] }, 'FAIL', 'invented-target'],
        ['a target was stored for the saved take', { reads: [{ ...absent, openAttempt: attempt() }] }, 'FAIL', 'invented-target'],
        ['the page was still checking', { reads: [absent, { ...absent, kind: 'pending' }] }, 'HOLD', 'no-target-unsettled'],
        ['the page said a target could not be matched', { reads: [{ ...absent, kind: 'unavailable' }, absent] }, 'HOLD', 'no-target-unsettled'],
        ['the source could not be re-read', { sourceFocusAfter: 'error' }, 'HOLD', 'source-after-unread'],
        ['a saved result changed', { sourceFocusAfter: { ...focus, verdicts: ['detected', 'detected', 'detected', 'unavailable'] } }, 'FAIL', 'saved-results-changed'],
        ['the saved points were reordered', { sourceFocusAfter: { ...focus, labels: [...focus.labels].reverse() } }, 'FAIL', 'saved-results-changed'],
        ['the repeat\'s set could not be read', { repeatFocus: 'error' }, 'HOLD', 'repeat-set-unread'],
        ['the repeat saved under another set', { repeatFocus: { briefId: 'brief-2', labels: [...focus.labels] } }, 'FAIL', 'set-changed'],
        ['the live-review repeat never ran', { cue: null }, 'HOLD', 'review-unsettled'],
        ['the review showed neither a step nor none', { cue: cueRead({}, 'unsettled') }, 'HOLD', 'review-unsettled'],
        ['the review did not say this device checked the points', { cue: { ...cueRead(), checkedOnDevice: false } }, 'FAIL', 'not-checked-on-device'],
        ['no step was shown because only keywords were checked', { everyPointSpoken: true, cue: { ...NO_CUE, checkedOnDevice: false } }, 'FAIL', 'not-checked-on-device'],
        ['the review\'s evidence could not be read', { cue: { ...cueRead(), checkedOnDevice: null } }, 'HOLD', 'device-check-unread'],
        ['the recording was not read', { cue: { reviewStep: ACTION, checkedOnDevice: true, recording: null } }, 'HOLD', 'cue-unread'],
        ['the suggestion was stored as a target', { cue: cueRead({ target: { ...absent, openAttempt: attempt() } }) }, 'FAIL', 'cue-stored'],
        ['the suggestion was shown as a target', { cue: cueRead({ target: ready }) }, 'FAIL', 'cue-stored'],
        ['the recording showed no suggestion', { cue: cueRead({ cue: null }) }, 'FAIL', 'cue-mismatch'],
        ['the recording showed other words', { cue: cueRead({ cue: 'Make this point next run: “Budget”.' }) }, 'FAIL', 'cue-mismatch'],
        ['a suggestion appeared from nowhere', { cue: cueRead({}, null) }, 'FAIL', 'cue-mismatch'],
        ['every point was spoken but one was named', { everyPointSpoken: true }, 'FAIL', 'invented-step'],
        ['a point was left out but none was named', { cue: NO_CUE }, 'HOLD', 'no-step-shown'],
        ['it was not labelled as from the last take', { cue: cueRead({ label: 'Your practice target' }) }, 'FAIL', 'cue-unlabelled'],
        ['it did not say it is unsaved', { cue: cueRead({ disclosure: null }) }, 'FAIL', 'cue-unlabelled'],
    ])('NC: never passes when %s', (_label, over, verdict, reason) => {
        expect(focusSameTargetVerdict(input(over))).toMatchObject({ verdict, evidence: { reason } });
    });
    it('the receipt carries no sentence, label, topic or id', () => {
        for (const r of [focusSameTargetVerdict(input()), focusSameTargetVerdict(input({ cue: cueRead({ cue: 'other' }) }))]) {
            expect(JSON.stringify(r)).not.toMatch(/Timeline|Budget|Quarterly|brief-1|proj-1|"src"|owner-uid/);
        }
    });
    it('the label and disclosure are the product\'s own words', () => {
        expect(card).toContain(`text="${CUE_LABEL}"`);
        expect(card).toContain(CUE_DISCLOSURE);
    });
});

describe('the live review\'s step and the recording\'s cue, read in the page (jsdom)', () => {
    const route = (pathname: string) => { (window.location as { pathname: string }).pathname = pathname; };
    afterEach(() => { document.body.innerHTML = ''; route('/'); });
    const review = (inner: string, state = 'after') => { document.body.innerHTML = `<div data-testid="session-shell" data-session-state="${state}">${inner}</div>`; };
    const step = (kind = 'focus_coverage', title = ` ${ACTION} `) => `<div data-testid="review-next-action" data-next-action-kind="${kind}"><p data-testid="review-next-action-title">${title}</p></div>`;
    const none = '<p data-testid="review-no-measured-step">None</p>';
    it('reads one Focus step, an explicit none, and nothing else', () => {
        review(step()); expect(readReviewStepInPage()).toBe(ACTION);
        review(none); expect(readReviewStepInPage()).toBeNull();
        for (const inner of ['', step() + step(), step() + none, none + none, step('pace'), step('focus_coverage', '')]) { review(inner); expect(readReviewStepInPage()).toBe('unsettled'); }
        review(step(), 'during'); expect(readReviewStepInPage()).toBe('unsettled');
        const evidence = (line: string) => `<div data-testid="review-evidence"><p>${line}</p></div>`;
        const label = `${LOCAL_MEANING_LABEL}.`;
        review(step() + evidence(label)); expect(readDeviceCheckInPage(LOCAL_MEANING_LABEL)).toBe(true);
        review(step() + evidence('Meaning unverified for this take’s points.')); expect(readDeviceCheckInPage(LOCAL_MEANING_LABEL)).toBe(false);
        review(step()); expect(readDeviceCheckInPage(LOCAL_MEANING_LABEL)).toBeNull();
        review(step() + evidence(label) + evidence(label)); expect(readDeviceCheckInPage(LOCAL_MEANING_LABEL), 'never two').toBeNull();
        review(step() + evidence(label), 'during'); expect(readDeviceCheckInPage(LOCAL_MEANING_LABEL)).toBeNull();
    });
    it('reads the one cue only while recording on /session', () => {
        const cue = `<div data-testid="practice-cue"><p data-testid="coaching-eyebrow">${CUE_LABEL}</p><p data-testid="practice-cue-text">${ACTION}</p><p data-testid="practice-cue-note">${CUE_DISCLOSURE}</p></div>`;
        review(cue, 'during'); expect(readCueInPage()).toBeNull();
        route('/session'); expect(readCueInPage()).toEqual({ cue: ACTION, label: CUE_LABEL, disclosure: CUE_DISCLOSURE });
        review('', 'during'); expect(readCueInPage()).toEqual({ cue: null, label: null, disclosure: null });
        review(cue + cue, 'during'); expect(readCueInPage()).toBeNull();
        review(cue, 'after'); expect(readCueInPage()).toBeNull();
    });
});

describe('readTargetInPage (jsdom)', () => {
    // The shared setup replaces window.location with a writable plain object, so the route is set on it directly.
    const route = (pathname: string) => { (window.location as { pathname: string }).pathname = pathname; };
    afterEach(() => { document.body.innerHTML = ''; localStorage.clear(); route('/'); });
    const recording = (target: string | null) => {
        route('/session');
        document.body.innerHTML = `<div data-testid="session-shell" data-session-state="during">${target ?? ''}</div>`;
    };
    it('reads nothing off /session or outside recording', () => {
        document.body.innerHTML = '<div data-testid="session-shell" data-session-state="during"></div>';
        expect(readTargetInPage()).toBeNull();
        route('/session');
        document.body.innerHTML = '<div data-testid="session-shell" data-session-state="after"></div>';
        expect(readTargetInPage()).toBeNull();
    });
    it('classifies absent, pending, unavailable and ready, with the parsed open attempt', () => {
        localStorage.setItem(OPEN_ATTEMPT_KEY, JSON.stringify(attempt()));
        recording(null);
        expect(readTargetInPage()).toEqual({ kind: 'absent', instruction: null, openAttempt: attempt() });
        recording(`<div data-testid="repeat-practice-target"><p data-testid="coaching-eyebrow" class="text-xs uppercase">Your practice target</p><p class="mt-2">${PENDING_TARGET_TEXT}</p></div>`);
        expect(readTargetInPage()?.kind).toBe('pending');
        recording('<div data-testid="repeat-practice-target"><p data-testid="coaching-eyebrow" class="text-xs uppercase">Your practice target</p><p class="mt-2">  </p></div>');
        expect(readTargetInPage()?.kind).toBe('pending');
        recording('<div data-testid="repeat-practice-target"><button>Try again</button></div>');
        expect(readTargetInPage()?.kind).toBe('unavailable');
        recording(`<div data-testid="repeat-practice-target"><p data-testid="coaching-eyebrow" class="text-xs uppercase">Your practice target</p><p class="mt-2"> ${ACTION} </p></div>`);
        expect(readTargetInPage()).toEqual({ kind: 'ready', instruction: ACTION, openAttempt: attempt() });
    });
    it('an eyebrow without an instruction is pending, never a ready target', () => {
        recording('<div data-testid="repeat-practice-target"><p data-testid="coaching-eyebrow">Your practice target</p></div>');
        expect(readTargetInPage()?.kind).toBe('pending');
    });
    it('ambiguous instruction paragraphs remain pending', () => {
        recording('<div data-testid="repeat-practice-target"><p data-testid="coaching-eyebrow">Your practice target</p><p>One</p><p>Two</p></div>');
        expect(readTargetInPage()?.kind).toBe('pending');
    });
    it('an unparseable open attempt reads as null, never thrown', () => {
        localStorage.setItem(OPEN_ATTEMPT_KEY, '{');
        recording(`<div data-testid="repeat-practice-target"><p data-testid="coaching-eyebrow" class="text-xs uppercase">Your practice target</p><p class="mt-2">${ACTION}</p></div>`);
        expect(readTargetInPage()?.openAttempt).toBeNull();
    });
    it('is self-contained for page.evaluate: no module value inside its body', () => {
        const body = readTargetInPage.toString();
        expect(body).not.toMatch(/OPEN_ATTEMPT_KEY|PENDING_TARGET_TEXT|_vite|__vite/);
        expect(body).toContain(OPEN_ATTEMPT_KEY);
        expect(body).toContain(PENDING_TARGET_TEXT);
    });
});

describe('Focus journey wiring', () => {
    const step = journey.slice(journey.indexOf("test.step('Practice again — Analytics action"), journey.indexOf("test.step('next Start without a hold'"));
    it('reads the source and its set BEFORE the Practice-again take, and judges after it', () => {
        const before = step.indexOf('const sameTargetSource = await readFocusSource(persistedId)');
        expect(before).toBeGreaterThan(0);
        expect(step.indexOf('const sameTargetSet = await readFocusSet(persistedId)')).toBeGreaterThan(before);
        expect(step.indexOf('practiceAgainEvidence(page')).toBeGreaterThan(before);
        expect(step.indexOf('focusSameTargetVerdict(')).toBeGreaterThan(step.indexOf('practiceAgainEvidence(page'));
        expect(step).toContain('sourceFocusAfter: await readFocusSet(persistedId)');
        expect(step).not.toContain('ai_suggestions');
        expect(step).toContain('receipt.row(FOCUS_SAME_TARGET_ROW');
        expect(FOCUS_SAME_TARGET_ROW).toBe('Practice again keeps the saved target');
    });
    it('the page reads are passive, stop at the save take\'s Stop and are always awaited', () => {
        expect(step).toContain('page.evaluate(readTargetInPage)');
        expect(step).toMatch(/onSaveTakeStopped|\(\) => \{ saveTakeEnd = tap\.events\.length; targetWatch = false; \}/);
        expect(step).toMatch(/finally \{\s*targetWatch = false;\s*await targetWatcher;/);
    });
    it('writes a HOLD row when there is no saved first take', () => {
        const noSource = step.slice(0, step.indexOf('return;'));
        expect(noSource).toContain("receipt.row(FOCUS_SAME_TARGET_ROW, 'HOLD'");
    });
    it('the source reads are owner-scoped', () => {
        const helpers = journey.slice(journey.indexOf('const readFocusSource'), journey.indexOf('let claimed = false;'));
        expect(helpers.match(/\.eq\('user_id', owner\.uid\)/g)?.length).toBeGreaterThanOrEqual(4);
    });
    it('the live review is read before its press, and the recording it starts is read after', () => {
        expect(step).toMatch(/beforeRepeatPress: async \(\) => \{[\s\S]*?readReviewStepInPage[\s\S]*?\}, onRepeatRecording: async \(\) => \{[\s\S]*?readCueInPage/);
        expect(step).toContain('cue: cueRead');
        const again = readFileSync(path.join(here, '../live/helpers/rwtJourney.ts'), 'utf8');
        const press = again.indexOf('await pressRepeatAction(page, again');
        expect(again.lastIndexOf('await opts.beforeRepeatPress?.()', press)).toBeGreaterThan(0);
        expect(again.indexOf('await opts.onRepeatRecording?.()')).toBeGreaterThan(press);
    });
});

describe('J3.a and J3.b: no comparison is shown or stored when the repeat correctly has no target', () => {
    type Input = Parameters<typeof noComparisonVerdict>[0];
    const good: Input = { sameTargetReason: 'no-target-correct', linkage: { kind: 'unlinked' }, stored: { boundToRepeat: 0, onSource: 0 },
        page: { state: 'eligible', attemptLines: 0, readsStable: true } };
    const judged = (over: Partial<Input>) => { const r = noComparisonVerdict({ ...good, ...over }); return [r.verdict, r.evidence.reason]; };
    it('passes only on a verified no-target repeat, a proven unlinked press, nothing stored and a settled panel showing nothing', () => {
        expect(judged({})).toEqual(['PASS', 'no-comparison-correct']);
        expect(judged({ page: { state: 'insufficient', attemptLines: 0, readsStable: true } })).toEqual(['PASS', 'no-comparison-correct']);
    });
    it('fails on an invented comparison, stored or shown', () => {
        expect(judged({ stored: { boundToRepeat: 1, onSource: 0 } })).toEqual(['FAIL', 'attempt_stored']);
        expect(judged({ stored: { boundToRepeat: 0, onSource: 1 } })).toEqual(['FAIL', 'attempt_stored']);
        expect(judged({ page: { state: 'eligible', attemptLines: 1, readsStable: true } })).toEqual(['FAIL', 'comparison_shown']);
    });
    it('holds whenever any part was not proven', () => {
        for (const sameTargetReason of [null, 'no-target-unsettled', 'no-saved-action']) expect(judged({ sameTargetReason })).toEqual(['HOLD', 'no_target_unverified']);
        expect(judged({ linkage: { kind: 'linked', linkedAttempt: 'ok' } })).toEqual(['HOLD', 'press_not_unlinked']);
        expect(judged({ linkage: { kind: 'unverified', reason: 'no_proceeding_press', contradictory: false } })).toEqual(['HOLD', 'press_not_unlinked']);
        expect(judged({ stored: null })).toEqual(['HOLD', 'server_read_failed']);
        for (const page of [null, { state: 'not_settled', attemptLines: 0, readsStable: true }, { state: 'error', attemptLines: 0, readsStable: true },
            { state: 'eligible', attemptLines: 0, readsStable: false }] as Input['page'][]) expect(judged({ page })).toEqual(['HOLD', 'panel_not_settled']);
    });
    it('an alert beside the eligible panel, or a reading that changes, never passes', () => {
        const calm: PanelReading = { loading: false, alert: false, eligible: true, insufficient: false, ineligible: false, attemptLines: 0 };
        const of = (a: PanelReading, b: PanelReading, sameDocument = true) => judged({ page: panelFromReadings(a, b, sameDocument) });
        expect(of(calm, calm)).toEqual(['PASS', 'no-comparison-correct']);
        for (const changed of [{ alert: true }, { loading: true }, { eligible: false }, { eligible: false, ineligible: true }] as Partial<PanelReading>[]) {
            expect(of({ ...calm, ...changed }, calm)).toEqual(['HOLD', 'panel_not_settled']);
            expect(of(calm, { ...calm, ...changed })).toEqual(['HOLD', 'panel_not_settled']);
        }
        const alerted = { ...calm, alert: true };
        expect(of(alerted, alerted)).toEqual(['HOLD', 'panel_not_settled']);
        expect(of(calm, calm, false)).toEqual(['HOLD', 'panel_not_settled']);
        // A line that appears only in the second reading is still a shown comparison.
        expect(of(calm, { ...calm, attemptLines: 1 })).toEqual(['FAIL', 'comparison_shown']);
    });
    it('both Focus legs require this row and neither requires a comparison; J1 keeps its comparison row', () => {
        for (const suite of ['focus-points-session', 'focus-points-partial'] as const) {
            const rows = requiredAutomatedRows(suite)!.product;
            expect([rows.includes(NO_COMPARISON_ROW), rows.includes(REPEAT_METRIC_ROW)]).toEqual([true, false]);
        }
    });
});

describe('no comparison: the panel read belongs to the first take, never to the page it was opened from (J3.b, nightly 51804393186)', () => {
    const FIRST = 'take-first', REPEAT = 'take-repeat';
    const none: PanelReading = { loading: false, alert: false, eligible: false, insufficient: false, ineligible: false, attemptLines: 0 };
    const settled = { ...none, ineligible: true };
    const good = { sameTargetReason: 'no-target-correct', linkage: { kind: 'unlinked' as const }, stored: { boundToRepeat: 0, onSource: 0 } };
    /** Each frame is what the page shows for one read; the last one stays. */
    const read = async (frames: Array<{ take: string | null; panel: PanelReading | Error; oldPanel?: boolean }>, stillHere = true) => {
        let i = 0, t = 0;
        const at = () => frames[Math.min(i, frames.length - 1)];
        const page = await readSettledPanel({ takeId: FIRST, shownTakeId: async () => at().take, ownPanel: async () => !at().oldPanel,
            reading: async () => { const f = at(); i += 1; if (f.panel instanceof Error) throw f.panel; return f.panel; },
            stillHere: async () => stillHere, wait: async (ms) => { t += ms; if (at().take !== FIRST || at().oldPanel) i += 1; }, now: () => t, timeoutMs: 5_000 });
        const v = noComparisonVerdict({ ...good, page });
        return { verdict: v.verdict, reason: v.evidence.reason, waited: t };
    };

    it('the repeat\'s page is still showing when the read starts → waits for the first take\'s own settled panel and PASSes', async () => {
        expect(await read([{ take: REPEAT, panel: settled }, { take: REPEAT, panel: settled }, { take: null, panel: { ...none, loading: true } },
            { take: FIRST, panel: { ...none, loading: true } }, { take: FIRST, panel: settled }])).toMatchObject({ verdict: 'PASS', reason: 'no-comparison-correct' });
    });
    it('a comparison that only the first take shows is still FAILed, never hidden by the earlier page', async () => {
        const shown = { ...none, eligible: true, attemptLines: 2 };
        expect(await read([{ take: REPEAT, panel: settled }, { take: REPEAT, panel: settled }, { take: REPEAT, panel: settled }, { take: FIRST, panel: { ...none, loading: true } },
            { take: FIRST, panel: shown }])).toMatchObject({ verdict: 'FAIL', reason: 'comparison_shown' });
    });
    it('the earlier page\'s panel beside the first take\'s review ID is never read as the first take\'s (review of 93c9eb58)', async () => {
        const mixed = { take: FIRST, panel: settled, oldPanel: true };
        expect(await read([mixed])).toMatchObject({ verdict: 'HOLD', reason: 'panel_not_settled' });
        expect(await read([mixed, { take: FIRST, panel: { ...none, loading: true } }, { take: FIRST, panel: settled }])).toMatchObject({ verdict: 'PASS' });
        expect(await read([mixed, { take: FIRST, panel: { ...none, eligible: true, attemptLines: 1 } }])).toMatchObject({ verdict: 'FAIL', reason: 'comparison_shown' });
    });
    it('negative controls: another take\'s panel, a panel that never settles, an alert and a changed document all HOLD', async () => {
        for (const frames of [[{ take: REPEAT, panel: settled }], [{ take: null, panel: settled }], [{ take: FIRST, panel: { ...none, loading: true } }],
            [{ take: FIRST, panel: { ...settled, alert: true } }], [{ take: FIRST, panel: none }]]) {
            expect(await read(frames)).toMatchObject({ verdict: 'HOLD', reason: 'panel_not_settled' });
        }
        expect(await read([{ take: FIRST, panel: settled }], false)).toMatchObject({ verdict: 'HOLD', reason: 'panel_not_settled' });
    });
    it('a panel that is already settled is not waited for', async () => {
        expect(await read([{ take: FIRST, panel: settled }])).toMatchObject({ verdict: 'PASS', waited: 0 });
    });
});
