// @vitest-environment jsdom
/**
 * #2187 (Sam's call on review P2: "Keep What went well; omit the independent AI action when a saved action exists").
 * The shown next step is classified once, so every live check tells the AI's step and the take's saved action apart and
 * never waves either through.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    classifyShownNext, collectShownNextInPage, renderedCoachingOf, savedActionShownFor, shownAiStep, shownNextAgrees,
} from '../live/helpers/rwtShownNext';

const ID = '00000000-0000-4000-8000-0000000000a2';
const OTHER = '00000000-0000-4000-8000-0000000000b3';
const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();
const action = (sessionId: string | null = ID, title = 'Lift pace toward 130 words per minute.') => ({ sessionId, title });

describe('classifyShownNext', () => {
    it('the AI step alone → ai; nothing → none; the bound action alone → saved_action', () => {
        expect(classifyShownNext({ aiSteps: ['  Pause before the close. '], actions: [] })).toEqual({ kind: 'ai', text: 'Pause before the close.' });
        expect(classifyShownNext({ aiSteps: [], actions: [] })).toEqual({ kind: 'none' });
        expect(classifyShownNext({ aiSteps: [], actions: [action()] }))
            .toEqual({ kind: 'saved_action', sessionId: ID, title: 'Lift pace toward 130 words per minute.' });
    });
    it.each([
        ['both the AI step and the action', { aiSteps: ['Pause.'], actions: [action()] }],
        ['two actions', { aiSteps: [], actions: [action(), action(OTHER)] }],
        ['an unbound action', { aiSteps: [], actions: [action(null)] }],
        ['an action with an empty title', { aiSteps: [], actions: [action(ID, '   ')] }],
        ['two AI steps', { aiSteps: ['One.', 'Two.'], actions: [] }],
        ['an empty AI step', { aiSteps: ['  '], actions: [] }],
    ])('control: %s → conflict', (_label, raw) => {
        expect(classifyShownNext(raw)).toEqual({ kind: 'conflict' });
    });
});

describe('shownNextAgrees / renderedCoachingOf', () => {
    it('the AI step agrees only with the saved step, word for word after normalising', () => {
        expect(shownNextAgrees({ kind: 'ai', text: 'Pause  before the close.' }, ID, 'pause before the close.', norm)).toBe(true);
        expect(shownNextAgrees({ kind: 'ai', text: 'Something else.' }, ID, 'Pause before the close.', norm)).toBe(false);
        expect(shownNextAgrees({ kind: 'ai', text: 'Pause.' }, ID, '', norm)).toBe(false);
    });
    it('the saved action agrees only when bound to this take', () => {
        const shown = { kind: 'saved_action', sessionId: ID, title: 'Lift pace.' } as const;
        expect(shownNextAgrees(shown, ID, 'Pause.', norm)).toBe(true);
        expect(shownNextAgrees(shown, OTHER, 'Pause.', norm)).toBe(false);
        expect(shownNextAgrees(shown, null, 'Pause.', norm)).toBe(false);
        expect(savedActionShownFor(shown, ID)).toBe(true);
        expect(savedActionShownFor(shown, OTHER)).toBe(false);
        expect(shownAiStep(shown)).toBe('');
    });
    it('none and conflict never agree', () => {
        expect(shownNextAgrees({ kind: 'none' }, ID, 'Pause.', norm)).toBe(false);
        expect(shownNextAgrees({ kind: 'conflict' }, ID, 'Pause.', norm)).toBe(false);
    });
    it('the rendered record is the AI pair, or "What went well" bound to the take; anything else is null', () => {
        expect(renderedCoachingOf('gemini_coaching_v1', ' Clear opening. ', { kind: 'ai', text: 'Pause.' }, ID))
            .toEqual({ version: 'gemini_coaching_v1', what_worked: 'Clear opening.', what_to_try_next: 'Pause.' });
        expect(renderedCoachingOf('gemini_coaching_v1', 'Clear opening.', { kind: 'saved_action', sessionId: ID, title: 'Lift.' }, ID))
            .toEqual({ version: 'gemini_coaching_v1', what_worked: 'Clear opening.', next_action_session_id: ID });
        expect(renderedCoachingOf('gemini_coaching_v1', 'Clear opening.', { kind: 'saved_action', sessionId: OTHER, title: 'Lift.' }, ID)).toBeNull();
        expect(renderedCoachingOf('gemini_coaching_v1', '', { kind: 'ai', text: 'Pause.' }, ID)).toBeNull();
        expect(renderedCoachingOf('gemini_coaching_v1', 'Clear opening.', { kind: 'none' }, ID)).toBeNull();
        expect(renderedCoachingOf('gemini_coaching_v1', 'Clear opening.', { kind: 'conflict' }, ID)).toBeNull();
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
    it('reads the bound action and its title, and the AI step, from visible nodes', () => {
        const root = mount(`<div data-testid="review-next-action" data-next-action-session="${ID}">
            <p data-testid="review-next-action-title">Lift pace.</p></div><p data-testid="review-try-next">Pause.</p>`);
        expect(collectShownNextInPage(root)).toEqual({ aiSteps: ['Pause.'], actions: [{ sessionId: ID, title: 'Lift pace.' }] });
    });
    it('a hidden AI step is not shown, so the bound action alone classifies as the saved action', () => {
        const root = mount(`<div data-testid="review-next-action" data-next-action-session="${ID}">
            <p data-testid="review-next-action-title">Lift pace.</p></div><p data-testid="review-try-next">Pause.</p>`, ['review-try-next']);
        expect(classifyShownNext(collectShownNextInPage(root))).toEqual({ kind: 'saved_action', sessionId: ID, title: 'Lift pace.' });
    });
});
