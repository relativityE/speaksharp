// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { boundFocusReviewPair, readBoundFocusReviewPairInPage } from '../live/helpers/rwtCoachingCollector';

const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const c = '00000000-0000-4000-8000-000000000003';
const TITLE = 'Cover point 2 next run.', MEASURE = 'This take: 3 of 4 points detected.';
const block = (id: string, title = TITLE) => `<div data-testid="review-next-action" data-next-action-session="${id}" data-next-action-kind="focus_coverage" data-next-action-source="app"><h4>Try this next run</h4>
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
