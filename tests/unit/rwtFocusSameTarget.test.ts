// AHT-02 / AHT-03 row `Practice again keeps the saved target` (front-run review fix 4): the harness `sameTarget` oracle for the
// Focus journey. R3 #2176 (Sam, #2187): the repeat practises the first take's ONE saved action, derived here from the saved
// per-point results, never the AI sentence. The shown target and its stored open attempt must name exactly that action under
// `repeat_saved_action_v1` and this Focus set; the saved results must still give that action after the repeat; the repeat must
// save under the same set. Fail closed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { focusNextAction, savedNextActionCopy } from '../../frontend/src/services/review/savedNextAction';
import {
    FOCUS_SAME_TARGET_ROW, LEGACY_AI_CRITERION, OPEN_ATTEMPT_KEY, PENDING_TARGET_TEXT, SAVED_ACTION_CRITERION, decidingRead,
    displayedTargetMatches, expectedFocusAction, focusSameTargetVerdict, focusSetHash, instructionHash, pointHash, readTargetInPage,
    type FocusSameTargetInput, type FocusSet, type SessionRow, type TargetRead,
} from '../live/helpers/rwtFocusSameTarget';
import { NO_COMPARISON_ROW, REPEAT_METRIC_ROW, noComparisonVerdict, panelFromReadings, type PanelReading } from '../live/helpers/repeatMetricWording';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';

const here = path.dirname(fileURLToPath(import.meta.url));
const journey = readFileSync(path.join(here, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
const openAttemptSrc = readFileSync(path.join(here, '../../frontend/src/services/progress/openAttempt.ts'), 'utf8');
const OWNER = 'owner-uid';
/** The first take's saved results: point 2 was not detected, point 4 has no usable result. */
const ACTION = 'Cover point 2 next run.';
const WRONG_ACTION = 'Cover point 1 next run.';
const AI_SENTENCE = 'Name the budget before the timeline.';
const source: SessionRow = { id: 'src', user_id: OWNER, product: 'focus_points', status: 'completed', transcript_state: 'kept' };
const focus: FocusSet = {
    briefId: 'brief-1', projectId: 'proj-1', topic: 'Quarterly review', labels: ['Budget', 'Timeline', 'Risks', 'Ask'],
    verdicts: ['detected', 'not_detected', 'detected', 'unavailable'],
};
const setHash = focusSetHash(focus.projectId, focus.briefId, focus.topic, focus.labels);
const attempt = (over: Record<string, unknown> = {}, focusOver: Record<string, unknown> = {}) => ({
    userId: OWNER, sourceSessionId: 'src',
    repeatTarget: {
        version: 1, criterion: SAVED_ACTION_CRITERION, product: 'focus_points', instructionHash: instructionHash('focus_coverage', ACTION),
        focus: { briefId: focus.briefId, projectId: focus.projectId, setHash, ...focusOver },
        ...over,
    },
});
const ready = (o: unknown = attempt(), instruction = ACTION): TargetRead => ({ kind: 'ready', instruction, openAttempt: o });
const input = (over: Partial<FocusSameTargetInput> = {}): FocusSameTargetInput => ({
    ownerId: OWNER, source, sourceFocus: focus, reads: [{ kind: 'pending', instruction: null, openAttempt: attempt() }, ready()],
    sourceFocusAfter: { ...focus }, repeatSessionId: 'rep', repeatFocus: { briefId: focus.briefId, labels: [...focus.labels] }, ...over,
});
const allDetected: FocusSet = { ...focus, verdicts: ['detected', 'detected', 'detected', 'unavailable'] };

describe('hashes and criterion match the product (repeatPracticeTarget.ts, openAttempt.ts)', () => {
    const subtle = async (tuple: unknown[]) => {
        const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(tuple)));
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    };
    it('instruction, set and point hashes', async () => {
        expect(instructionHash('focus_coverage', ACTION)).toBe(await subtle(['repeat_saved_action_v1', 'focus_coverage', ACTION]));
        expect(focusSetHash('p', 'b', 't', ['x', 'y'])).toBe(await subtle(['focus_set_v1', 'p', 'b', 't', ['x', 'y']]));
        expect(pointHash(['x', 'y'])).toBe(createHash('sha256').update(JSON.stringify(['x', 'y'])).digest('hex'));
    });
    it('the saved-action criterion is the product\'s, and the legacy AI criterion is a different one', () => {
        expect(openAttemptSrc).toContain(`REPEAT_TARGET_CRITERION = '${SAVED_ACTION_CRITERION}'`);
        expect(SAVED_ACTION_CRITERION).toBe('repeat_saved_action_v1');
        expect(LEGACY_AI_CRITERION).toBe('repeat_cached_instruction_v1');
        expect(instructionHash('focus_coverage', ACTION)).not.toBe(instructionHash('focus_coverage', WRONG_ACTION));
        expect(instructionHash('focus_coverage', ACTION)).not.toBe(instructionHash('pace', ACTION));
    });
    it('the set hash depends on order, topic and every label', () => {
        const base = focusSetHash('p', 'b', 't', ['x', 'y']);
        expect(focusSetHash('p', 'b', 't', ['y', 'x'])).not.toBe(base);
        expect(focusSetHash('p', 'b', 'T', ['x', 'y'])).not.toBe(base);
        expect(focusSetHash('p', 'b', 't', ['x'])).not.toBe(base);
    });
});

describe('expectedFocusAction: the action derived from the saved per-point results', () => {
    it.each([
        [['detected', 'not_detected'], 'Cover point 2 next run.'],
        [['not_detected', 'detected', 'not_detected'], 'Cover point 1 and point 3 next run.'],
        [['not_detected', 'not_detected', 'unavailable', 'not_detected'], 'Cover point 1, point 2 and point 4 next run.'],
        [['detected', null, 'unavailable', 'not_detected'], 'Cover point 4 next run.'],
    ])('%j → %s', (verdicts, expected) => {
        expect(expectedFocusAction(verdicts)).toBe(expected);
    });
    it('no missed point is no action; no points or an unsaved verdict cannot be read', () => {
        expect(expectedFocusAction(['detected', 'unavailable', null])).toBeNull();
        expect(expectedFocusAction([])).toBe('invalid');
        expect(expectedFocusAction(['detected', 'missed'])).toBe('invalid');
    });
    it('gives the same words as the product\'s own action for the same saved results', () => {
        const cases: (string | null)[][] = [
            ['detected', 'not_detected'], ['not_detected', 'detected', 'not_detected'], ['not_detected', 'not_detected', 'unavailable', 'not_detected'],
            ['detected', 'detected'], ['unavailable', null, 'not_detected'],
        ];
        for (const verdicts of cases) {
            const action = focusNextAction(verdicts.map((v, i) => ({ label: `p${i}`, status: (v ?? 'unavailable') as 'detected', detectedAtSeconds: null, partial: false })));
            expect(expectedFocusAction(verdicts)).toBe(action ? savedNextActionCopy(action).title : null);
        }
    });
});

describe('decidingRead', () => {
    it('the last ready read wins over later pending reads; with no ready read, the last read', () => {
        const a = ready(attempt(), 'first');
        const b = ready(attempt(), 'second');
        const pending: TargetRead = { kind: 'pending', instruction: null, openAttempt: null };
        expect(decidingRead([a, b, pending])).toBe(b);
        expect(decidingRead([pending, { kind: 'absent', instruction: null, openAttempt: null }])?.kind).toBe('absent');
        expect(decidingRead([])).toBeNull();
    });
});

describe('displayedTargetMatches (harness phase recording)', () => {
    it('matches the saved action, this owner, this source and this Focus set', () => {
        expect(displayedTargetMatches(ready(), OWNER, source, focus, ACTION)).toBe(true);
    });
    it.each([
        ['another owner', { userId: 'other' }],
        ['another source', { sourceSessionId: 'other' }],
    ])('rejects %s', (_n, top) => {
        expect(displayedTargetMatches(ready({ ...attempt(), ...top }), OWNER, source, focus, ACTION)).toBe(false);
    });
    it.each([
        ['version', { version: 2 }], ['criterion', { criterion: 'other' }], ['legacy AI criterion', { criterion: LEGACY_AI_CRITERION }],
        ['product', { product: 'open_mic' }], ['action kind in the hash', { instructionHash: instructionHash('pace', ACTION) }],
        ['instruction hash', { instructionHash: instructionHash('focus_coverage', `  ${ACTION}  `) }],
    ])('rejects a changed %s', (_n, over) => {
        expect(displayedTargetMatches(ready(attempt(over)), OWNER, source, focus, ACTION)).toBe(false);
    });
    it.each([
        ['brief', { briefId: 'brief-2' }], ['project', { projectId: 'proj-2' }],
        ['set hash', { setHash: focusSetHash(focus.projectId, focus.briefId, focus.topic, [...focus.labels].reverse()) }],
    ])('rejects another Focus %s', (_n, over) => {
        expect(displayedTargetMatches(ready(attempt({}, over)), OWNER, source, focus, ACTION)).toBe(false);
    });
    it('rejects shown text that is not the saved action, a missing attempt, and a non-ready read', () => {
        expect(displayedTargetMatches(ready(attempt(), AI_SENTENCE), OWNER, source, focus, ACTION)).toBe(false);
        expect(displayedTargetMatches(ready(null), OWNER, source, focus, ACTION)).toBe(false);
        expect(displayedTargetMatches({ kind: 'pending', instruction: ACTION, openAttempt: attempt() }, OWNER, source, focus, ACTION)).toBe(false);
    });
});

describe('focusSameTargetVerdict', () => {
    it('PASS: the shown and stored target are the saved action, it is kept, and the repeat saved under the same set', () => {
        const r = focusSameTargetVerdict(input());
        expect(r).toMatchObject({ verdict: 'PASS', evidence: { shown: 'ready', savedAction: true, targetMatches: true, actionKept: true, sameSet: true, reason: 'ok', reads: 2 } });
    });
    it('evidence carries no instruction, label, topic or id', () => {
        for (const r of [focusSameTargetVerdict(input()), focusSameTargetVerdict(input({ reads: [ready(attempt(), WRONG_ACTION)] }))]) {
            const text = JSON.stringify(r.evidence);
            for (const secret of [ACTION, WRONG_ACTION, 'Budget', 'Quarterly review', 'src', 'brief-1', 'proj-1', OWNER]) expect(text).not.toContain(secret);
        }
    });
    // Sam (#2187): a negative that binds the same take and the same points but shows the wrong action.
    it('FAIL: the same take and the same points, but the wrong action shown and stored', () => {
        const wrong = attempt({ instructionHash: instructionHash('focus_coverage', WRONG_ACTION) });
        expect(displayedTargetMatches(ready(wrong, WRONG_ACTION), OWNER, source, focus, WRONG_ACTION)).toBe(true); // well-formed for its own action
        expect(focusSameTargetVerdict(input({ reads: [ready(wrong, WRONG_ACTION)] })))
            .toMatchObject({ verdict: 'FAIL', evidence: { reason: 'displayed-target-mismatch', targetMatches: false, savedAction: true } });
    });
    it('FAIL: the right words on screen but the wrong action stored, or the right action stored but other words shown', () => {
        const storedWrong = attempt({ instructionHash: instructionHash('focus_coverage', WRONG_ACTION) });
        expect(focusSameTargetVerdict(input({ reads: [ready(storedWrong, ACTION)] })).evidence.reason).toBe('displayed-target-mismatch');
        expect(focusSameTargetVerdict(input({ reads: [ready(attempt(), WRONG_ACTION)] })).evidence.reason).toBe('displayed-target-mismatch');
    });
    it('FAIL: the legacy AI-sentence target is its own failure, not a mismatch', () => {
        const legacy = attempt({ criterion: LEGACY_AI_CRITERION, instructionHash: createHash('sha256').update(JSON.stringify([LEGACY_AI_CRITERION, 'gemini_coaching_focus_v1', AI_SENTENCE])).digest('hex') });
        expect(focusSameTargetVerdict(input({ reads: [ready(legacy, AI_SENTENCE)] })))
            .toMatchObject({ verdict: 'FAIL', evidence: { reason: 'legacy-ai-target', targetMatches: false } });
    });
    it('no saved action: nothing shown or stored HOLDs; a shown or stored target is an invented one and FAILs', () => {
        const none = { sourceFocus: allDetected, sourceFocusAfter: allDetected };
        expect(focusSameTargetVerdict(input({ ...none, reads: [{ kind: 'absent', instruction: null, openAttempt: null }] })))
            .toMatchObject({ verdict: 'HOLD', evidence: { reason: 'no-saved-action', savedAction: false } });
        expect(focusSameTargetVerdict(input({ ...none, reads: [{ kind: 'absent', instruction: null, openAttempt: { userId: OWNER, sourceSessionId: 'src' } }] })).verdict).toBe('HOLD');
        expect(focusSameTargetVerdict(input({ ...none, reads: [ready(attempt(), ACTION)] })))
            .toMatchObject({ verdict: 'FAIL', evidence: { reason: 'invented-target', targetMatches: false } });
        expect(focusSameTargetVerdict(input({ ...none, reads: [{ kind: 'absent', instruction: null, openAttempt: attempt() }] })).evidence.reason).toBe('invented-target');
        expect(focusSameTargetVerdict(input({ ...none, reads: [{ kind: 'pending', instruction: null, openAttempt: attempt() }] })).evidence.reason).toBe('invented-target');
    });
    it('every point spoken (J3.a only): a settled absent target PASSes; missing, unsettled, changed or invented evidence never does', () => {
        const every: FocusSet = { ...focus, verdicts: ['detected', 'detected', 'detected', 'detected'] };
        const absent: TargetRead = { kind: 'absent', instruction: null, openAttempt: null };
        const full = (over: Partial<FocusSameTargetInput> = {}) => focusSameTargetVerdict(input({
            everyPointSpoken: true, sourceFocus: every, sourceFocusAfter: { ...every }, reads: [absent], ...over }));
        expect(full()).toMatchObject({ verdict: 'PASS', evidence: { reason: 'no-target-correct', savedAction: false, shown: 'absent', targetMatches: null, actionKept: true, sameSet: true } });
        const unavailable: TargetRead = { kind: 'unavailable', instruction: null, openAttempt: null };
        const pending: TargetRead = { kind: 'pending', instruction: null, openAttempt: null };
        for (const [over, verdict, reason] of [
            [{ everyPointSpoken: false }, 'HOLD', 'no-saved-action'],
            [{ sourceFocus: allDetected, sourceFocusAfter: allDetected }, 'HOLD', 'not-all-detected'],
            [{ sourceFocus: { ...every, verdicts: ['detected', null, 'detected', 'detected'] } }, 'HOLD', 'not-all-detected'],
            [{ reads: [] }, 'HOLD', 'not-observed'],
            [{ reads: [absent, pending] }, 'HOLD', 'no-target-unsettled'],
            [{ reads: [unavailable, absent] }, 'HOLD', 'no-target-unsettled'],
            [{ reads: [ready(), absent] }, 'FAIL', 'invented-target'],
            [{ reads: [{ ...absent, openAttempt: attempt() }] }, 'FAIL', 'invented-target'],
            [{ sourceFocusAfter: 'error' }, 'HOLD', 'source-after-unread'],
            [{ sourceFocusAfter: focus }, 'FAIL', 'saved-action-changed'],
            [{ repeatFocus: 'error' }, 'HOLD', 'repeat-set-unread'],
            [{ repeatFocus: { briefId: 'brief-2', labels: [...focus.labels] } }, 'FAIL', 'set-changed'],
            [{ repeatSessionId: 'src' }, 'HOLD', 'no-distinct-repeat'],
        ] as Array<[Partial<FocusSameTargetInput>, string, string]>) expect(full(over)).toMatchObject({ verdict, evidence: { reason } });
        // A missed point on this fixture still takes the full saved-action path.
        expect(focusSameTargetVerdict(input({ everyPointSpoken: true, reads: [absent] }))).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'no-target-shown' } });
    });
    it('unreadable or missing sources HOLD before anything else', () => {
        expect(focusSameTargetVerdict(input({ source: 'error' })).evidence.reason).toBe('source-unread');
        expect(focusSameTargetVerdict(input({ sourceFocus: 'error' })).evidence.reason).toBe('source-unread');
        expect(focusSameTargetVerdict(input({ source: null })).evidence.reason).toBe('saved-take-missing');
        expect(focusSameTargetVerdict(input({ source: { ...source, user_id: 'other' } })).evidence.reason).toBe('saved-take-missing');
        expect(focusSameTargetVerdict(input({ source: { ...source, product: 'open_mic' } })).evidence.reason).toBe('saved-take-missing');
        expect(focusSameTargetVerdict(input({ sourceFocus: null })).evidence.reason).toBe('source-set-missing');
        expect(focusSameTargetVerdict(input({ sourceFocus: { ...focus, labels: [], verdicts: [] } })).evidence.reason).toBe('source-set-missing');
        expect(focusSameTargetVerdict(input({ sourceFocus: { ...focus, verdicts: focus.verdicts.slice(1) } })).evidence.reason).toBe('saved-results-invalid');
        expect(focusSameTargetVerdict(input({ sourceFocus: { ...focus, verdicts: ['detected', 'missed', 'detected', 'detected'] } })).evidence.reason).toBe('saved-results-invalid');
        for (const id of [null, 'src']) expect(focusSameTargetVerdict(input({ repeatSessionId: id })).evidence.reason).toBe('no-distinct-repeat');
    });
    it('what the page showed: none read, nothing shown, never resolved HOLD; the page refusing the target FAILs', () => {
        expect(focusSameTargetVerdict(input({ reads: [] }))).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'not-observed' } });
        expect(focusSameTargetVerdict(input({ reads: [{ kind: 'absent', instruction: null, openAttempt: null }] }))).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'no-target-shown' } });
        expect(focusSameTargetVerdict(input({ reads: [{ kind: 'pending', instruction: null, openAttempt: attempt() }] }))).toMatchObject({ verdict: 'HOLD', evidence: { reason: 'target-pending' } });
        expect(focusSameTargetVerdict(input({ reads: [{ kind: 'unavailable', instruction: null, openAttempt: attempt() }] }))).toMatchObject({ verdict: 'FAIL', evidence: { reason: 'target-unavailable', targetMatches: false } });
    });
    it('a shown target bound to another Focus set FAILs', () => {
        expect(focusSameTargetVerdict(input({ reads: [ready(attempt({}, { briefId: 'brief-2' }))] }))).toMatchObject({ verdict: 'FAIL', evidence: { reason: 'displayed-target-mismatch' } });
    });
    it('after the repeat: an unreadable re-read HOLDs; saved results that now give another action, or another set, FAIL', () => {
        expect(focusSameTargetVerdict(input({ sourceFocusAfter: 'error' })).evidence.reason).toBe('source-after-unread');
        expect(focusSameTargetVerdict(input({ sourceFocusAfter: null })).evidence.reason).toBe('source-after-unread');
        for (const sourceFocusAfter of [
            { ...focus, verdicts: ['not_detected', 'detected', 'detected', 'unavailable'] }, allDetected,
            { ...focus, verdicts: focus.verdicts.slice(1) }, { ...focus, briefId: 'brief-2' }, { ...focus, labels: [...focus.labels].reverse() },
        ]) expect(focusSameTargetVerdict(input({ sourceFocusAfter }))).toMatchObject({ verdict: 'FAIL', evidence: { reason: 'saved-action-changed', actionKept: false } });
    });
    it('the repeat\'s set: unreadable HOLDs; another brief, order or label FAILs; no objective session FAILs', () => {
        expect(focusSameTargetVerdict(input({ repeatFocus: 'error' })).evidence.reason).toBe('repeat-set-unread');
        for (const repeatFocus of [
            { briefId: 'brief-2', labels: [...focus.labels] }, { briefId: focus.briefId, labels: [...focus.labels].reverse() },
            { briefId: focus.briefId, labels: focus.labels.slice(1) }, null,
        ]) expect(focusSameTargetVerdict(input({ repeatFocus }))).toMatchObject({ verdict: 'FAIL', evidence: { reason: 'set-changed', sameSet: false } });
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
        expect(displayedTargetMatches(readTargetInPage()!, OWNER, source, focus, ACTION)).toBe(true);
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
    it('the repeat-metric row reads the Progress panel in the journey\'s one page (#2055); the numeric step reads that page', () => {
        const from = journey.indexOf("test.step('the repeat result names the measured metric'");
        const numeric = journey.indexOf("test.step('saved and displayed comparison numbers match'");
        const metric = journey.slice(from, numeric);
        expect(metric).toContain("const tab = page; // #2055: the journey's one page");
        expect(metric).not.toMatch(/newPage\(|\.close\(/);
        expect(metric).toContain('receipt.row(REPEAT_METRIC_ROW');
        // The numeric step reads the same page and never closes it; observeActive itself refuses any other route.
        expect(journey.slice(numeric)).toContain('const panelPage = page;');
        expect(journey).not.toContain('progressPanelTab');
    });
});

describe('J3.a: no comparison is shown or stored when the repeat correctly has no target', () => {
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
    it('J3.a requires this row and J3.b keeps the comparison row; neither borrows the other', () => {
        const full = requiredAutomatedRows('focus-points-session')!.product, partial = requiredAutomatedRows('focus-points-partial')!.product;
        expect([full.includes(NO_COMPARISON_ROW), full.includes(REPEAT_METRIC_ROW)]).toEqual([true, false]);
        expect([partial.includes(NO_COMPARISON_ROW), partial.includes(REPEAT_METRIC_ROW)]).toEqual([false, true]);
    });
});
