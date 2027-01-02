// @vitest-environment jsdom
/**
 * The e2e reader of a saved review's ONE next step (`tests/e2e/helpers/shownNextStep.ts`), driven on a small stand-in page.
 * Playwright's web-first matchers are replaced by strict equivalents over that page, so each case proves what the helper accepts
 * and what it refuses: this take's saved action alone, or else exactly the "no measured next step" sentence (PO 2026-12-23, #40).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Node = { testId?: string; text?: string; attrs?: Record<string, string>; children?: Node[] };
type FakeLocator = { nodes: () => Node[]; getByTestId(id: string): FakeLocator; or(other: FakeLocator): FakeLocator; first(): FakeLocator; count(): Promise<number> };

const descendants = (n: Node): Node[] => (n.children ?? []).flatMap((c) => [c, ...descendants(c)]);
const locator = (nodes: () => Node[]): FakeLocator => ({
    nodes,
    getByTestId: (id) => locator(() => nodes().flatMap(descendants).filter((n) => n.testId === id)),
    or: (other) => locator(() => [...nodes(), ...other.nodes()]),
    first: () => locator(() => nodes().slice(0, 1)),
    count: async () => nodes().length,
});

vi.mock('@playwright/test', () => {
    const isLocator = (v: unknown): v is FakeLocator => typeof (v as FakeLocator)?.nodes === 'function';
    const check = (pass: boolean, negate: boolean, message: string) => { if (pass === negate) throw new Error(message); };
    const matchers = (received: unknown, message = 'assertion', negate = false) => {
        const nodes = () => (isLocator(received) ? received.nodes() : []);
        const one = () => nodes().length === 1;
        const api = {
            toBeVisible: async () => check(nodes().length > 0, negate, `${message}: visible`),
            toHaveCount: async (n: number) => check(nodes().length === n, negate, `${message}: count ${nodes().length} vs ${n}`),
            toHaveAttribute: async (name: string, value: string) => check(one() && nodes()[0].attrs?.[name] === value, negate, `${message}: attribute`),
            toHaveText: async (text: string | RegExp) => check(one() && (typeof text === 'string' ? (nodes()[0].text ?? '') === text : text.test(nodes()[0].text ?? '')), negate, `${message}: text`),
            toBeNull: () => check(received === null, negate, `${message}: null`),
        };
        return api;
    };
    const expect = (received: unknown, message?: string) => ({ ...matchers(received, message), not: matchers(received, message, true) });
    return { expect };
});

const { NO_MEASURED_STEP, ON_TRACK_STEP, expectShownNextStep, nextStepLocator, persistedSessionId } = await import('../e2e/helpers/shownNextStep');

const ID = '00000000-0000-4000-8000-0000000000a2';
const OTHER = '00000000-0000-4000-8000-0000000000b3';
const AI = 'Pause before your closing line.';
const ai = (text = AI): Node => ({ testId: 'review-try-next', text });
const none = (text = NO_MEASURED_STEP): Node => ({ testId: 'review-no-measured-step', text });
const action = (session = ID, title = 'Slow toward 150 words per minute.', o: { source?: string; labelled?: boolean; measure?: string } = {}): Node =>
    ({ testId: 'review-next-action', attrs: { 'data-next-action-session': session, 'data-next-action-source': o.source ?? 'app' }, children: [
        { testId: 'review-next-action-title', text: title }, { testId: 'review-next-action-measure', text: o.measure ?? 'This take: 172 words per minute.' },
        ...(o.labelled ? [{ testId: 'review-next-action-source', text: 'AI coaching' }] : [])] });
const stage = (...cards: Node[]) => {
    const root: Node = { children: cards };
    const page = {
        getByTestId: (id: string) => locator(() => [root]).getByTestId(id),
        getByText: (text: string, o: { exact: boolean }) => locator(() => descendants(root).filter((n) => o.exact && n.text === text)),
        evaluate: async <T>(fn: () => T) => fn(),
    };
    return { page, scope: locator(() => [root]) };
};
const run = (s: ReturnType<typeof stage>, sessionId: string | null = ID, aiStep = AI) =>
    expectShownNextStep(s.page as never, s.scope as never, aiStep, sessionId, 'review');

describe('expectShownNextStep: one next step, and the right one', () => {
    it('without a saved action, only the exact sentence is accepted; the AI step by itself never is', async () => {
        await expect(run(stage(none()))).resolves.toBe('no_measured_step');
        await expect(run(stage(none(ON_TRACK_STEP)))).resolves.toBe('no_measured_step');
        await expect(run(stage(none('Something else.')))).rejects.toThrow(/exact "no measured next step" sentence/);
        await expect(run(stage(none(), ai()))).rejects.toThrow(/never shown by itself/);
        await expect(run(stage(none(), { testId: 'coach-note', text: AI }))).rejects.toThrow(/nowhere on the page/);
        await expect(run(stage(ai()))).rejects.toThrow(/a next step is shown/);
    });
    it('an AI-worded action is accepted when it is labelled', async () => {
        await expect(run(stage(action(ID, AI, { source: 'ai', labelled: true })))).resolves.toBe('saved_action');
    });
    it('the take\'s saved action alone, bound to this take, is accepted', async () => {
        await expect(run(stage(action()))).resolves.toBe('saved_action');
    });
    it.each([
        ['the AI step is shown beside it', () => stage(action(), ai()), ID, /never shown by itself/],
        ['the "none" sentence is shown beside it', () => stage(action(), none()), ID, /beside an action/],
        ['it states no measurement', () => stage(action(ID, 'Slow.', { measure: '' })), ID, /states its measurement/],
        ['an AI-worded title is not labelled', () => stage(action(ID, AI, { source: 'ai' })), ID, /is labelled/],
        ['a rule title is labelled as AI', () => stage(action(ID, 'Slow.', { labelled: true })), ID, /is labelled/],
        ['it is bound to another take', () => stage(action(OTHER)), ID, /saved action is this take's/],
        ['the take is unknown', () => stage(action()), null, /bound to is known/],
        ['two saved actions are shown', () => stage(action(), action()), ID, /exactly one saved next action/],
        ['its title is empty', () => stage(action(ID, '')), ID, /names its step/],
        ['the AI step appears elsewhere on the page', () => stage(action(), { testId: 'coach-note', text: AI }), ID, /nowhere on the page/],
    ] as const)('a saved action is refused when %s', async (_label, make, sessionId, message) => {
        await expect(run(make(), sessionId)).rejects.toThrow(message);
    });
    it('nothing shown is refused', async () => {
        await expect(run(stage())).rejects.toThrow(/a next step is shown/);
    });
});

describe('nextStepLocator and persistedSessionId', () => {
    afterEach(() => document.documentElement.removeAttribute('data-session-persisted-id'));
    it('the visible next step is the saved action\'s title, or else the sentence', () => {
        const text = (s: ReturnType<typeof stage>) => (nextStepLocator(s.scope as never) as unknown as FakeLocator).nodes().map((n) => n.text);
        expect(text(stage(action()))).toEqual(['Slow toward 150 words per minute.']);
        expect(text(stage(none()))).toEqual([NO_MEASURED_STEP]);
        expect(text(stage(ai()))).toEqual([]);
        expect(text(stage())).toEqual([]);
    });
    it('reads the persisted id the Session page sets, and null before it is set', async () => {
        const { page } = stage();
        await expect(persistedSessionId(page as never)).resolves.toBeNull();
        document.documentElement.setAttribute('data-session-persisted-id', ID);
        await expect(persistedSessionId(page as never)).resolves.toBe(ID);
    });
});
