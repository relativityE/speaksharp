// @vitest-environment jsdom
/**
 * PO 2026-12-23 (#40): ONE next step per take. The live checks derive the step from the take's SAVED row and compare the
 * visible words with it, so a page whose own markers agree with each other but not with the row still fails.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AI_ACTION_LABEL, NO_MEASURED_STEP_TEXT, classifyShownNext, collectShownNextInPage, expectedFocusNext, expectedLiveFocusNext, expectedReopenedFocusWell, expectedLiveFocusWell,
    expectedOpenMicNext, nextStepShownFor,
    renderedCoachingOf, shownNextAgrees, type ShownActionRaw, type ShownNext,
} from '../live/helpers/rwtShownNext';
import { ALL_POINTS_FOUND_NOTE, KEYWORDS_ONLY_NOTE, RECHECK_PENDING_NOTE } from '../../frontend/src/services/review/focusMeaningReview';
import { NO_MEASURED_STEP } from '../e2e/helpers/shownNextStep';

const ID = '00000000-0000-4000-8000-0000000000a2';
const OTHER = '00000000-0000-4000-8000-0000000000b3';
const FAST = { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 172, comparator: 'above_target', templateVersion: 'rec_v1' };
const TITLE = 'Slow toward 150 words per minute.', MEASURE = 'This take: 172 words per minute.';
const raw = (over: Partial<ShownActionRaw> = {}): ShownActionRaw => ({ sessionId: ID, kind: 'pace', source: 'app', label: '', title: TITLE, measure: MEASURE, ...over });
const page = (over: Partial<Parameters<typeof classifyShownNext>[0]> = {}) => ({ aiSteps: [], actions: [], noStep: [], ...over });
const shown = (over: Partial<Extract<ShownNext, { kind: 'saved_action' }>> = {}): ShownNext =>
    ({ kind: 'saved_action', sessionId: ID, actionKind: 'pace', source: 'app', title: TITLE, measure: MEASURE, ...over });
const NONE: ShownNext = { kind: 'no_measured_step' };
const pace = expectedOpenMicNext({ next_action_signal: FAST });

describe('classifyShownNext', () => {
    it('one bound action, the exact sentence, or nothing', () => {
        expect(classifyShownNext(page({ actions: [raw()] }))).toEqual(shown());
        expect(classifyShownNext(page({ actions: [raw({ source: 'ai', label: AI_ACTION_LABEL, title: 'Slow down a little.' })] }))).toEqual(shown({ source: 'ai', title: 'Slow down a little.' }));
        expect(classifyShownNext(page({ noStep: [`  ${NO_MEASURED_STEP_TEXT} `] }))).toEqual(NONE);
        expect(classifyShownNext(page({ noStep: [ALL_POINTS_FOUND_NOTE] }))).toEqual({ kind: 'all_points_found' });
        for (const note of [KEYWORDS_ONLY_NOTE, `${KEYWORDS_ONLY_NOTE} ${RECHECK_PENDING_NOTE}`]) expect(classifyShownNext(page({ noStep: [note] }))).toEqual({ kind: 'keywords_only' });
        expect(classifyShownNext(page())).toEqual({ kind: 'none' });
    });
    it.each([
        ['the AI step by itself', { aiSteps: ['Pause.'] }],
        ['the AI step beside the action', { aiSteps: ['Pause.'], actions: [raw()] }],
        ['two actions', { actions: [raw(), raw({ sessionId: OTHER })] }],
        ['an action beside the "none" sentence', { actions: [raw()], noStep: [NO_MEASURED_STEP_TEXT] }],
        ['the "none" sentence twice', { noStep: [NO_MEASURED_STEP_TEXT, NO_MEASURED_STEP_TEXT] }],
        ['other words where the "none" sentence goes', { noStep: ['Drop the um.'] }],
        ['an unbound action', { actions: [raw({ sessionId: null })] }],
        ['an action with no kind', { actions: [raw({ kind: null })] }],
        ['an empty title', { actions: [raw({ title: '   ' })] }],
        ['no measurement', { actions: [raw({ measure: '' })] }],
        ['an AI title with no label', { actions: [raw({ source: 'ai' })] }],
        ['a rule title labelled as AI', { actions: [raw({ label: AI_ACTION_LABEL })] }],
        ['no source', { actions: [raw({ source: null })] }],
    ])('control: %s → conflict', (_label, over) => expect(classifyShownNext(page(over))).toEqual({ kind: 'conflict' }));
});

describe('shownNextAgrees: the saved row decides, not the page', () => {
    it('Open Mic with a saved pace action shows exactly that action', () => {
        expect(shownNextAgrees(shown(), ID, 'Pause before key points.', pace)).toBe(true);
    });
    it('the AI tip is the title only when it names the same saved target', () => {
        const ai = shown({ source: 'ai', title: 'Slow down a little.' });
        expect(shownNextAgrees(ai, ID, 'Slow down a little.', pace)).toBe(true);
        expect(shownNextAgrees(shown(), ID, 'Slow down a little.', pace), 'the permitted tip must be the one shown').toBe(false);
        expect(shownNextAgrees(ai, ID, 'Pause before key points.', pace), 'not the saved tip').toBe(false);
        expect(shownNextAgrees(shown({ source: 'ai', title: 'Pause before key points.' }), ID, 'Pause before key points.', pace), 'an unsupported tip').toBe(false);
        expect(shownNextAgrees(shown({ source: 'ai', title: 'Speak faster.' }), ID, 'Speak faster.', pace), 'the opposite target').toBe(false);
    });
    const POINTS = [['Costs fell', 'detected'], ['Hiring plan', 'not_detected'], ['Launch date', 'partial']].map(([label, verdict]) => ({ label, verdict }));
    const FOUND: ShownNext = { kind: 'all_points_found' }, KEYWORDS: ShownNext = { kind: 'keywords_only' };
    it('Focus right after the take names the points its check missed, and never the AI tip', () => {
        const focus = expectedLiveFocusNext(POINTS);
        const step = (title: string) => shown({ actionKind: 'focus_coverage', title, measure: 'This take: 2 of 3 points detected.' });
        expect(shownNextAgrees(step('Make this point next run: “Hiring plan”.'), ID, 'Slow down.', focus)).toBe(true);
        for (const other of [step('Make this point next run: “Costs fell”.'), step('Cover point 2 next run.'), shown(), NONE, FOUND, KEYWORDS]) {
            expect(shownNextAgrees(other, ID, 'x', focus), `${other.kind} is not this step`).toBe(false);
        }
    });
    it('every point found: only that sentence agrees; a reopened take: only the ordinary one', () => {
        const all = expectedLiveFocusNext(POINTS.map((p) => ({ ...p, verdict: 'detected' })));
        expect([FOUND, NONE, KEYWORDS].map((s) => shownNextAgrees(s, ID, 'x', all))).toEqual([true, false, false]);
        expect([FOUND, NONE, KEYWORDS].map((s) => shownNextAgrees(s, ID, 'x', expectedFocusNext(['detected', 'not_detected'])))).toEqual([false, true, false]);
    });
    it('a point with no usable result, or no name, is unread right after the take', () => {
        for (const points of [null, [], [{ label: 'A', verdict: null }], [{ label: 'A', verdict: 'unavailable' }], [{ label: ' ', verdict: 'detected' }], [{ label: 'A', verdict: 'toString' }]]) {
            expect(expectedLiveFocusNext(points)).toBe('unread');
            expect(expectedLiveFocusWell(points, 'Clear.')).toBeNull();
        }
    });
    it('"What went well": the coach\'s sentence only when every point was fully made; reopened, no point is credited', () => {
        expect(expectedLiveFocusWell(POINTS.map((p) => ({ ...p, verdict: 'detected' })), ' You kept a steady pace. ')).toBe('You kept a steady pace.');
        expect(expectedLiveFocusWell(POINTS, ' You kept a steady pace. '), 'a paraphrase could hide in any sentence').toBe('You made “Costs fell”.');
        expect(expectedReopenedFocusWell('Your hiring update was clear.')).toMatch(/none are credited here/);
        expect(expectedReopenedFocusWell(' '), 'no saved sentence').toBeNull();
        expect(expectedLiveFocusWell(POINTS, 'Your hiring update was clear.')).toBe('You made “Costs fell”.');
        expect(expectedLiveFocusWell(POINTS, ' '), 'no saved sentence').toBeNull();
    });
    it.each([
        ['on target', expectedOpenMicNext({ next_action_signal: null })],
        ['a reopened Focus take that missed a point', expectedFocusNext(['detected', 'not_detected', 'partial', null])],
        ['a reopened Focus take with every point found', expectedFocusNext(['detected', 'detected'])],
        ['no usable point result', expectedFocusNext(['unavailable', null])],
    ])('no saved action (%s): only the sentence agrees', (_label, expected) => {
        expect(expected).toBeNull();
        expect(shownNextAgrees(NONE, ID, 'Pause.', expected)).toBe(true);
        expect(shownNextAgrees(shown(), ID, 'Pause.', expected), 'an action the row does not give').toBe(false);
    });
    it.each([
        ['a missing eligible action', NONE, ID, pace],
        ['another take\'s action', shown({ sessionId: OTHER }), ID, pace],
        ['an unknown take', shown(), null, pace],
        ['a wrong measurement', shown({ measure: 'This take: 150 words per minute.' }), ID, pace],
        ['a wrong kind', shown({ actionKind: 'focus_coverage' }), ID, pace],
        ['nothing shown', { kind: 'none' } as ShownNext, ID, pace],
        ['a contradiction', { kind: 'conflict' } as ShownNext, ID, null],
        ['an unread row, action shown', shown(), ID, 'unread' as const],
        ['an unread row, sentence shown', NONE, ID, 'unread' as const],
    ])('control: %s never agrees', (_label, step, id, expected) => expect(shownNextAgrees(step, id, 'Pause.', expected)).toBe(false));
    it('a row or a result set that was not read is unread, never "no action"', () => {
        for (const row of [null, undefined, {}]) expect(expectedOpenMicNext(row)).toBe('unread');
        for (const verdicts of [null, undefined, [], ['something_else']]) expect(expectedFocusNext(verdicts)).toBe('unread');
    });
});

describe('renderedCoachingOf', () => {
    it('keeps What went well with the one step shown for this take; anything else is null', () => {
        expect(renderedCoachingOf('gemini_coaching_v1', ' Clear opening. ', shown(), ID, 'live')).toEqual({ version: 'gemini_coaching_v1', what_worked: 'Clear opening.', next_step: shown(), view: 'live' });
        expect(renderedCoachingOf('gemini_coaching_v1', 'Clear opening.', NONE, ID, 'saved')).toEqual({ version: 'gemini_coaching_v1', what_worked: 'Clear opening.', next_step: NONE, view: 'saved' });
        for (const [well, step] of [['', shown()], ['Clear.', shown({ sessionId: OTHER })], ['Clear.', { kind: 'none' }], ['Clear.', { kind: 'conflict' }]] as const) {
            expect(renderedCoachingOf('gemini_coaching_v1', well, step, ID, 'live')).toBeNull();
        }
        expect(nextStepShownFor(NONE, null)).toBe(false);
    });
    it('nextStepShownFor: this take\'s own action or the sentence counts; another take\'s action, a conflict or nothing never does', () => {
        expect(nextStepShownFor(shown(), ID)).toBe(true);
        expect(nextStepShownFor(NONE, ID)).toBe(true);
        for (const step of [shown({ sessionId: OTHER }), { kind: 'conflict' }, { kind: 'none' }] as ShownNext[]) expect(nextStepShownFor(step, ID)).toBe(false);
        expect(nextStepShownFor(shown(), null)).toBe(false);
    });
});

describe('collectShownNextInPage (visible nodes only)', () => {
    afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });
    const mount = (html: string, hidden: string[] = []) => {
        document.body.innerHTML = `<section id="root">${html}</section>`;
        for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
            Object.defineProperty(el, 'innerText', { configurable: true, get: () => el.textContent });
            const isHidden = hidden.some((id) => el.closest(`[data-testid="${id}"]`));
            vi.spyOn(el, 'getClientRects').mockReturnValue((isHidden ? [] : [new DOMRect()]) as unknown as DOMRectList);
        }
        return document.getElementById('root')!;
    };
    const block = (inner = '') => `<div data-testid="review-next-action" data-next-action-session="${ID}" data-next-action-kind="pace" data-next-action-source="app">
        <p data-testid="review-next-action-title">${TITLE}</p><p data-testid="review-next-action-measure">${MEASURE}</p>${inner}</div>`;
    it('reads the action whole, the AI step and the sentence', () => {
        expect(collectShownNextInPage(mount(`${block()}<p data-testid="review-try-next">Pause.</p><p data-testid="review-no-measured-step">x</p>`)))
            .toEqual({ aiSteps: ['Pause.'], actions: [raw()], noStep: ['x'] });
    });
    it('a hidden AI step is not shown; a second title inside the action is', () => {
        expect(classifyShownNext(collectShownNextInPage(mount(`${block()}<p data-testid="review-try-next">Pause.</p>`, ['review-try-next'])))).toEqual(shown());
        const doubled = classifyShownNext(collectShownNextInPage(mount(block('<p data-testid="review-next-action-title">Pause.</p>'))));
        expect(shownNextAgrees(doubled, ID, 'Pause.', pace)).toBe(false);
    });
});

it('the sentence and the label are the component\'s own', () => {
    const src = readFileSync(path.join(__dirname, '../../frontend/src/components/review/PracticeLoopReviewPair.tsx'), 'utf8');
    expect(src).toContain(`NO_MEASURED_STEP_COPY = '${NO_MEASURED_STEP_TEXT}'`);
    expect(NO_MEASURED_STEP).toBe(NO_MEASURED_STEP_TEXT);
    expect(src).toContain(`data-testid="review-next-action-source">${AI_ACTION_LABEL}<`);
});
