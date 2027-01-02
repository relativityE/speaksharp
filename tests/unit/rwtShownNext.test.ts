// @vitest-environment jsdom
/**
 * PO 2026-12-23 (#40): ONE next step per take. The live checks derive the step from the take's SAVED row and compare the
 * visible words with it, so a page whose own markers agree with each other but not with the row still fails.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AI_ACTION_LABEL, AI_TIP_KIND, NEXT_ACTION_HEADING, NO_MEASURED_STEP_TEXT, classifyShownNext, collectShownNextInPage, expectedFocusNext, expectedLiveFocusNext, expectedReopenedFocus, expectedReopenedFocusWell, expectedLiveFocusWell,
    expectedOpenMicNext, nextStepShownFor,
    renderedCoachingOf, shownNextAgrees, type ShownActionRaw, type ShownNext,
} from '../live/helpers/rwtShownNext';
import { ALL_POINTS_FOUND_NOTE, KEYWORDS_ONLY_NOTE, RECHECK_PENDING_NOTE } from '../../frontend/src/services/review/focusMeaningReview';
import { NO_MEASURED_STEP, ON_TRACK_STEP } from '../e2e/helpers/shownNextStep';
import { AI_TIP_NOT_MEASURED_COPY, OPEN_MIC_ON_TRACK_COPY } from '../../frontend/src/services/review/openMicAiTip';
import { boundFocusReviewPair, readBoundFocusReviewPairInPage } from '../live/helpers/rwtCoachingCollector';

const ID = '00000000-0000-4000-8000-0000000000a2';
const OTHER = '00000000-0000-4000-8000-0000000000b3';
const FAST = { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 172, comparator: 'above_target', templateVersion: 'rec_v1' };
const TITLE = 'Slow toward 150 words per minute.', MEASURE = 'This take: 172 words per minute.';
const raw = (over: Partial<ShownActionRaw> = {}): ShownActionRaw => ({ sessionId: ID, kind: 'pace', source: 'app', label: '', title: TITLE, measure: MEASURE, ...over });
const page = (over: Partial<Parameters<typeof classifyShownNext>[0]> = {}) => ({ aiSteps: [], actions: [], noStep: [], ...over });
const shown = (over: Partial<Extract<ShownNext, { kind: 'saved_action' }>> = {}): ShownNext =>
    ({ kind: 'saved_action', sessionId: ID, actionKind: 'pace', source: 'app', title: TITLE, measure: MEASURE, ...over });
const NONE: ShownNext = { kind: 'no_measured_step' };
const MEASURED = { wpm: 140, duration: 60, pause_metrics: { silencePercentage: 12, transitionPauses: 6, extendedPauses: 1, longestPause: 2 } };
const pace = expectedOpenMicNext({ ...MEASURED, next_action_signal: FAST });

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
        ['another heading (#43)', { actions: [raw({ heading: 'Try this next' })] }],
        ['no heading (#43)', { actions: [raw({ heading: '' })] }],
        ['the heading twice (#43)', { actions: [raw({ heading: 'What to improve\nWhat to improve' })] }],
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
    it('uses the actual J3.b durable coverage field: two covered, one partial, one missing', async () => {
        const { savedFocusCoachingVerdicts } = await import('../live/helpers/rwtShownNext');
        const { focusCoachingIntegrityVerdict } = await import('../live/helpers/rwtFocusCoachingIntegrity');
        const labels = ['First', 'Second', 'Third', 'Fourth'];
        const points = labels.map((label, i) => ({ id: `p${i}`, label, sort_order: i }));
        const saved = [
            { brief_point_id: 'p0', verdict: 'detected', coverage: 'covered' },
            { brief_point_id: 'p1', verdict: 'detected', coverage: 'covered' },
            { brief_point_id: 'p2', verdict: 'detected', coverage: 'partial' },
            { brief_point_id: 'p3', verdict: 'not_detected', coverage: null },
        ];
        const v = savedFocusCoachingVerdicts(points, saved, labels);
        expect(v).toEqual(['detected', 'detected', 'partial', 'not_detected']);
        const livePoints = labels.map((label, i) => ({ label, verdict: v?.[i] ?? null }));
        const well = expectedLiveFocusWell(livePoints, 'Good delivery.');
        expect(well).toBe('You made “First” and “Second”.');
        const observation = { shownWell: well!, shownNext: '', actionShown: false, expectedWell: well, clip: { well: false, next: null },
            savedWell: 'Good delivery.', savedNext: 'Pause briefly.', ceiling: { what_worked: 240, what_to_try_next: 240 } };
        expect(focusCoachingIntegrityVerdict(observation).status).toBe('PASS');
        const wronglyCredited = 'You made “First”, “Second” and “Third”.';
        expect(focusCoachingIntegrityVerdict({ ...observation, shownWell: wronglyCredited }).status).toBe('FAIL');
        expect(expectedLiveFocusWell(labels.map((label, i) => ({ label, verdict: saved[i].verdict })), 'Good delivery.')).toBe(wronglyCredited);
        expect(savedFocusCoachingVerdicts(points, saved, [...labels].reverse())).toBeNull();
        expect(savedFocusCoachingVerdicts(points, [...saved, saved[2]], labels)?.[2]).toBeNull();
        expect(savedFocusCoachingVerdicts(points, saved.map((r, i) => i === 2 ? { ...r, coverage: null } : r), labels)?.[2]).toBeNull();
        const journey = readFileSync(path.join(__dirname, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');
        expect(journey.includes("withDecidedBy('brief_point_id,verdict,coverage',")).toBe(true);
        expect(journey.includes('savedFocusCoachingVerdicts(')).toBe(true);
        expect(journey.includes('saved.coachingVerdicts')).toBe(true);
    });
    it('Focus right after the take names the points its check missed, and never the AI tip', () => {
        const focus = expectedLiveFocusNext(POINTS);
        const step = (title: string) => shown({ actionKind: 'focus_coverage', title, measure: 'This take: 1 of 3 points made, 1 partly.' });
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
    it('REOPENED: a take decided by meaning shows what it showed after Stop; any other take stays neutral; an unread one agrees with nothing', () => {
        const all = POINTS.map((p) => ({ ...p, verdict: 'detected' }));
        const step = shown({ actionKind: 'focus_coverage', title: 'Make this point next run: “Hiring plan”.', measure: 'This take: 1 of 3 points made, 1 partly.' });
        const missed = expectedReopenedFocus(POINTS, true, 'Good delivery.');
        expect(missed.well).toBe('You made “Costs fell”.');
        expect([step, NONE, FOUND].map((s) => shownNextAgrees(s, ID, 'x', missed.next))).toEqual([true, false, false]);
        const complete = expectedReopenedFocus(all, true, 'Good delivery.');
        expect(complete.well).toBe('Good delivery.');
        expect([step, NONE, FOUND].map((s) => shownNextAgrees(s, ID, 'x', complete.next))).toEqual([false, false, true]);
        const keywords = expectedReopenedFocus(POINTS, false, 'Good delivery.');
        expect(keywords.well).toMatch(/none are credited here/);
        expect([step, NONE, FOUND].map((s) => shownNextAgrees(s, ID, 'x', keywords.next))).toEqual([false, true, false]);
        const unread = expectedReopenedFocus(POINTS, null, 'Good delivery.');
        expect(unread.well).toBeNull();
        expect([step, NONE, FOUND].map((s) => shownNextAgrees(s, ID, 'x', unread.next))).toEqual([false, false, false]);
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
        ['a reopened Focus take that missed a point', expectedFocusNext(['detected', 'not_detected', 'partial', null])],
        ['a reopened Focus take with every point found', expectedFocusNext(['detected', 'detected'])],
        ['no usable point result', expectedFocusNext(['unavailable', null])],
    ])('no saved action (%s): only the sentence agrees', (_label, expected) => {
        expect(expected).toBeNull();
        expect(shownNextAgrees(NONE, ID, 'Pause.', expected)).toBe(true);
        expect(shownNextAgrees(shown(), ID, 'Pause.', expected), 'an action the row does not give').toBe(false);
    });
    describe('PO 2027-01-02: an Open Mic take with no measured step', () => {
        const TIP = 'Name the price first.';
        const tipShown = (over = {}) => shown({ actionKind: AI_TIP_KIND, source: 'ai', title: TIP, measure: AI_TIP_NOT_MEASURED_COPY, ...over });
        const CUE = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' };
        const onTrack = expectedOpenMicNext({ ...MEASURED, next_action_signal: CUE });
        const close = expectedOpenMicNext({ ...MEASURED, pause_metrics: { ...MEASURED.pause_metrics, silencePercentage: 23 }, next_action_signal: CUE });
        const ON_TRACK: ShownNext = { kind: 'on_track' };
        it('a tip it may show: exactly that saved tip, for this take, and no sentence in its place', () => {
            expect([onTrack, close]).toEqual([{ kind: 'open_mic_no_step', onTrack: true }, { kind: 'open_mic_no_step', onTrack: false }]);
            for (const expected of [onTrack, close]) {
                expect(shownNextAgrees(tipShown(), ID, TIP, expected)).toBe(true);
                for (const other of [NONE, ON_TRACK, shown(), tipShown({ title: 'Lead with the ask.' }), tipShown({ sessionId: OTHER }), tipShown({ measure: MEASURE })]) {
                    expect(shownNextAgrees(other, ID, TIP, expected)).toBe(false);
                }
            }
        });
        it('no saved on-track cue: never "on track", whatever the other numbers say', () => {
            for (const cue of [null, { ...CUE, value: 7 }]) expect(expectedOpenMicNext({ ...MEASURED, next_action_signal: cue })).toEqual({ kind: 'open_mic_no_step', onTrack: false });
        });
        it('a tip about a measured subject: only the sentence its own measurements allow', () => {
            const PAUSE = 'Pause before the price.';
            expect([ON_TRACK, NONE, tipShown({ title: PAUSE })].map((s) => shownNextAgrees(s, ID, PAUSE, onTrack))).toEqual([true, false, false]);
            expect([ON_TRACK, NONE, tipShown({ title: PAUSE })].map((s) => shownNextAgrees(s, ID, PAUSE, close))).toEqual([false, true, false]);
        });
        it('the page\'s tip must be labelled AI and called not measured, and a measured step never is', () => {
            const tip = raw({ kind: AI_TIP_KIND, source: 'ai', label: AI_ACTION_LABEL, title: TIP, measure: AI_TIP_NOT_MEASURED_COPY });
            expect(classifyShownNext(page({ actions: [tip] }))).toEqual(tipShown());
            expect(classifyShownNext(page({ noStep: [OPEN_MIC_ON_TRACK_COPY] }))).toEqual(ON_TRACK);
            for (const bad of [{ ...tip, measure: MEASURE }, { ...tip, source: 'app', label: '' }, { ...tip, kind: 'pace' }]) {
                expect(classifyShownNext(page({ actions: [bad] }))).toEqual({ kind: 'conflict' });
            }
            expect(ON_TRACK_STEP).toBe(OPEN_MIC_ON_TRACK_COPY);
            expect(nextStepShownFor(ON_TRACK, ID)).toBe(true);
        });
    });
    it('an on-pace take with too much silence shows exactly its pause step, never the "none" sentence', () => {
        const pause = expectedOpenMicNext({ ...MEASURED, pause_metrics: { ...MEASURED.pause_metrics, silencePercentage: 32 }, next_action_signal: {
            reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' } });
        expect(shownNextAgrees(shown({ actionKind: 'pause', title: 'Shorten your pauses.', measure: 'This take: 32% silence. Aim for 5\u201320%.' }), ID, 'Pause.', pause)).toBe(true);
        expect(shownNextAgrees(NONE, ID, 'Pause.', pause)).toBe(false);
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
        for (const row of [null, undefined, {}, { next_action_signal: FAST }, { ...MEASURED }]) expect(expectedOpenMicNext(row)).toBe('unread');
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
        <h4>WHAT TO IMPROVE</h4><p data-testid="review-next-action-title">${TITLE}</p><p data-testid="review-next-action-measure">${MEASURE}</p>${inner}</div>`;
    it('reads the action whole, the AI step and the sentence', () => {
        expect(collectShownNextInPage(mount(`${block()}<p data-testid="review-try-next">Pause.</p><p data-testid="review-no-measured-step">x</p>`)))
            .toEqual({ aiSteps: ['Pause.'], actions: [raw({ heading: 'WHAT TO IMPROVE' })], noStep: ['x'] });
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
    expect(src).toContain(`>${NEXT_ACTION_HEADING}</h4>`);
    expect(NO_MEASURED_STEP).toBe(NO_MEASURED_STEP_TEXT);
    expect(src.split(`data-testid="review-next-action-source">${AI_ACTION_LABEL}<`)).toHaveLength(3);
    expect(src).toContain(`data-next-action-kind="${AI_TIP_KIND}" data-next-action-source="ai"`);
});

// Moved from tests/unit/rwtBoundFocusReview.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtShownNext.ts's helper contract runs this file, beside the other review-next-action reads.
describe('the bound Focus review pair (rwtCoachingCollector), with the shown next step', () => {
    const a = '00000000-0000-4000-8000-000000000001';
    const b = '00000000-0000-4000-8000-000000000002';
    const c = '00000000-0000-4000-8000-000000000003';
    const TITLE = 'Cover point 2 next run.', MEASURE = 'This take: 3 of 4 points made.';
    const block = (id: string, title = TITLE) => `<div data-testid="review-next-action" data-next-action-session="${id}" data-next-action-kind="focus_coverage" data-next-action-source="app"><h4>What to improve</h4>
        <p data-testid="review-next-action-title">${title}</p><p data-testid="review-next-action-measure">${MEASURE}</p></div>`;
    const stepOf = (id: string) => ({ kind: 'saved_action', sessionId: id, actionKind: 'focus_coverage', source: 'app', title: TITLE, measure: MEASURE });
    const card = (id: string, phrase: string, attrs = '') =>
        `<section data-testid="saved-review" data-session-id="${id}" data-review-state="review" data-product="focus_points" ${attrs}>
        <div data-testid="saved-review-pair"><p data-testid="review-what-went-well">${phrase}</p>
        ${block(id)}</div></section>`;
    function mount(path: string, html: string) {
        window.location.pathname = path;
        document.body.innerHTML = html;
        // jsdom has no layout. Simulate browser rects only for shown content; keep real DOM querying and CSS visibility.
        for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
            el.style.visibility = 'visible';
            Object.defineProperty(el, 'innerText', { configurable: true, get: () => el.textContent });
            vi.spyOn(el, 'getClientRects').mockReturnValue((el.closest('[hidden]') ? [] : [new DOMRect()]) as unknown as DOMRectList);
        }
    }
    afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); window.location.pathname = '/'; });

    /** The take's one saved action (`aiStep` adds the AI's own step beside it, a contradiction). */
    const actionCard = (id: string, phrase: string, actionFor: string, o: { aiStep?: boolean; title?: string; two?: boolean } = {}) => {
        const action = block(actionFor, o.title);
        return `<section data-testid="saved-review" data-session-id="${id}" data-review-state="review" data-product="focus_points">
        <div data-testid="saved-review-pair">${action}${o.two ? action : ''}<p data-testid="review-what-went-well">${phrase}</p>
        ${o.aiStep ? `<p data-testid="review-try-next">Next: ${phrase}</p>` : ''}</div></section>`;
    };

    describe('PO 2026-12-23 (#40): one next step, bound to the take', () => {
        it('reads What went well and the take its saved action is bound to, never the AI\'s step', () => {
            mount('/progress/' + b, actionCard(b, 'B', b));
            expect(boundFocusReviewPair(readBoundFocusReviewPairInPage(b), b)).toEqual({
                version: 'gemini_coaching_focus_v1', what_worked: 'B', next_step: stepOf(b), view: 'saved',
            });
        });
        it('a take with no measured action reads its exact sentence, and the AI step by itself is refused', () => {
            const plain = (inner: string) => actionCard(b, 'B', b).replace(block(b), inner);
            mount('/progress/' + b, plain('<p data-testid="review-no-measured-step">No measured next step for this take.</p>'));
            expect(boundFocusReviewPair(readBoundFocusReviewPairInPage(b), b)).toMatchObject({ what_worked: 'B', next_step: { kind: 'no_measured_step' } });
            mount('/progress/' + b, plain('<p data-testid="review-try-next">Next: B</p>'));
            expect(boundFocusReviewPair(readBoundFocusReviewPairInPage(b), b)).toBeNull();
        });
        it.each([
            ['another take\'s action', actionCard(b, 'B', a)],
            ['the AI\'s step beside the action', actionCard(b, 'B', b, { aiStep: true })],
            ['two actions', actionCard(b, 'B', b, { two: true })],
            ['an action with no step', actionCard(b, 'B', b, { title: '' })],
        ])('refuses %s', (_name, html) => {
            mount('/progress/' + b, html);
            expect(boundFocusReviewPair(readBoundFocusReviewPairInPage(b), b)).toBeNull();
        });
    });

    describe('J3.b: read only the repeat’s own canonical saved review', () => {
        it('reads B on its canonical route even with A and C present', () => {
            mount('/progress/' + b, card(a, 'A') + card(b, 'B') + card(c, 'C'));
            expect(boundFocusReviewPair(readBoundFocusReviewPairInPage(b), b)).toEqual({
                version: 'gemini_coaching_focus_v1', what_worked: 'B', next_step: stepOf(b), view: 'saved',
            });
        });
        it.each([
            ['wrong canonical URL', '/progress/' + a, card(b, 'B')],
            ['legacy alias before redirect', '/analytics/' + b, card(b, 'B')],
            ['A/C cannot stand in', '/progress/' + b, card(a, 'A') + card(c, 'C')],
            ['duplicate B', '/progress/' + b, card(b, 'B') + card(b, 'other')],
            ['hidden B', '/progress/' + b, card(b, 'B', 'hidden')],
            ['wrong product', '/progress/' + b, card(b, 'B').replace('focus_points', 'open_mic')],
            ['loading B', '/progress/' + b, card(b, 'B').replace('data-review-state="review"', 'data-review-state="loading"')],
        ])('refuses %s', (_name, path, html) => {
            mount(path, html);
            expect(boundFocusReviewPair(readBoundFocusReviewPairInPage(b), b)).toBeNull();
        });
    });
});
