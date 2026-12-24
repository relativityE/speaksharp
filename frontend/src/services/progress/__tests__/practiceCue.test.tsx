import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authEpoch, setCurrentLogin } from '@/services/loginSessionLog';
import { clearLocalMeaning, localMeaningGeneration, localMeaningSnapshot, publishLocalMeaning } from '@/services/objective/localMeaningEvaluation';
import { CoachingCard } from '@/components/session/CoachingCard';
import { acceptPracticeCue, armPracticeCue, clearPracticeCue, dropUnusedPracticeCue, practiceCueSnapshot, usePracticeCue } from '../practiceCue';

const BRIEF = { projectId: 'proj', briefId: 'brief', points: ['Costs fell', 'Hiring plan'] };
const CUE = 'Make this point next run: “Hiring plan”.';
const check = (statuses = ['covered', 'missing'], labels = BRIEF.points) => {
    publishLocalMeaning({ startedAtGeneration: localMeaningGeneration(), sessionId: 'take-1', ownerId: 'owner-1', epoch: authEpoch(),
        judged: 'We cut costs.', engine: 'nli', fallbackReason: undefined, points: labels.map((label, i) => ({ id: `p${i}`, label, status: statuses[i] })) });
    return localMeaningSnapshot();
};
/** Practice again, pressed on a review that names a missed point. */
const pressed = (): string => {
    const token = armPracticeCue(check(), BRIEF);
    if (token === null) throw new Error('the press armed no cue');
    return token;
};
const cueShown = (over: { owner?: string | null; brief?: typeof BRIEF | null; listening?: boolean } = {}) =>
    renderHook(() => usePracticeCue(over.owner === undefined ? 'owner-1' : over.owner, over.brief === undefined ? BRIEF : over.brief, over.listening ?? true)).result.current;

beforeEach(() => { setCurrentLogin('owner-1', 1); clearLocalMeaning(); clearPracticeCue(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); clearPracticeCue(); clearLocalMeaning(); setCurrentLogin(null, null); vi.restoreAllMocks(); });

describe('the practice cue: one on-device suggestion, for the one recording Practice again starts', () => {
    it('shows the review\'s own sentence while that recording runs, and is gone when it ends', () => {
        const press = pressed();
        expect(cueShown(), 'nothing before the recording is accepted').toBeNull();
        clearLocalMeaning(); // The accepted take retires the reviewed one's result.
        acceptPracticeCue('rec-2', BRIEF, press);
        const hook = renderHook(({ on }) => usePracticeCue('owner-1', BRIEF, on), { initialProps: { on: true } });
        expect(hook.result.current).toBe(CUE);
        hook.rerender({ on: false });
        expect(hook.result.current).toBeNull();
        expect(practiceCueSnapshot()).toBeNull();
        hook.rerender({ on: true });
        expect(hook.result.current, 'a later recording never gets it').toBeNull();
    });

    it('stores and sends nothing', () => {
        const write = vi.spyOn(Storage.prototype, 'setItem');
        const fetched = vi.spyOn(globalThis, 'fetch');
        acceptPracticeCue('rec-2', BRIEF, pressed());
        expect(cueShown()).toBe(CUE);
        expect(write).not.toHaveBeenCalled();
        expect(fetched).not.toHaveBeenCalled();
        expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
    });

    it.each<[string, () => string | null]>([
        ['every point was found', () => armPracticeCue(check(['covered', 'covered']), BRIEF)],
        ['the points were not checked by meaning', () => armPracticeCue(null, BRIEF)],
        ['there is no point set', () => armPracticeCue(check(), null)],
        ['the point set is another one', () => armPracticeCue(check(), { ...BRIEF, points: ['Costs fell', 'Launch date'] })],
        ['the points are in another order', () => armPracticeCue(check(), { ...BRIEF, points: [...BRIEF.points].reverse() })],
        ['the result on screen has since changed', () => { const old = check(); check(['missing', 'covered']); return armPracticeCue(old, BRIEF); }],
        ['the result was cleared', () => { const old = check(); clearLocalMeaning(); return armPracticeCue(old, BRIEF); }],
    ])('NC: no cue when %s', (_label, arm) => {
        const token = arm();
        expect(token).toBeNull();
        acceptPracticeCue('rec-2', BRIEF, token ?? undefined);
        expect(cueShown()).toBeNull();
    });

    it.each<[string, (press: string) => void]>([
        ['the start failed or was cancelled, and another recording followed', (press) => { dropUnusedPracticeCue(press); acceptPracticeCue('rec-3', BRIEF, press); }],
        // Sam's review of 3eb1fd52: the same person and point set are not enough; the start must be the one this press made.
        ['another start for the same points is accepted first', () => acceptPracticeCue('rec-2', BRIEF, undefined)],
        ['a start from another press is accepted first', (press) => acceptPracticeCue('rec-2', BRIEF, `${press}-other`)],
        ['another start took its place, then its own start arrives', (press) => { acceptPracticeCue('rec-2', BRIEF, undefined); acceptPracticeCue('rec-3', BRIEF, press); }],
        ['the recording is an Open Mic take', (press) => acceptPracticeCue('rec-2', null, press)],
        ['the recording uses another point set', (press) => acceptPracticeCue('rec-2', { ...BRIEF, briefId: 'other' }, press)],
        ['the same set now has other points', (press) => acceptPracticeCue('rec-2', { ...BRIEF, points: ['Costs fell', 'Launch date'] }, press)],
        ['another person signs in', (press) => { setCurrentLogin('owner-2', 2); acceptPracticeCue('rec-2', BRIEF, press); }],
        ['the same person signs in again', (press) => { setCurrentLogin('owner-1', 2); acceptPracticeCue('rec-2', BRIEF, press); }],
        ['a second recording is accepted', (press) => { acceptPracticeCue('rec-2', BRIEF, press); acceptPracticeCue('rec-3', BRIEF, press); }],
    ])('NC: the cue is dropped when %s', (_label, then) => {
        then(pressed());
        expect(cueShown()).toBeNull();
        expect(cueShown({ owner: 'owner-2' })).toBeNull();
        expect(practiceCueSnapshot()).toBeNull();
    });

    it('an earlier press that settles late never drops a newer press\'s cue', () => {
        const first = pressed();
        const second = pressed();
        expect(second).not.toBe(first);
        dropUnusedPracticeCue(first);
        acceptPracticeCue('rec-2', BRIEF, second);
        expect(cueShown()).toBe(CUE);
    });

    it('settling the press keeps the cue its recording already took; signing out mid-recording drops it', () => {
        const press = pressed();
        acceptPracticeCue('rec-2', BRIEF, press);
        dropUnusedPracticeCue(press);
        expect(cueShown()).toBe(CUE);
        expect(cueShown({ brief: { ...BRIEF, briefId: 'other' } }), 'another set on screen').toBeNull();
        act(() => setCurrentLogin(null, null));
        expect(cueShown({ owner: null })).toBeNull();
        expect(practiceCueSnapshot()).toBeNull();
    });
});

describe('what the recording page shows', () => {
    it('names it as an earlier suggestion that is not saved or measured, never as a saved target', () => {
        render(<CoachingCard sessionState="during" practiceCue={CUE} practiceTarget={{ kind: 'none' }} />);
        const cue = screen.getByTestId('practice-cue');
        expect(screen.getByTestId('practice-cue-text')).toHaveTextContent(CUE);
        expect(cue).toHaveTextContent('From your last take');
        expect(cue).toHaveTextContent('Suggested by the check on this device. It isn’t saved or measured.');
        expect(screen.queryByTestId('repeat-practice-target')).toBeNull();
        expect(cue.textContent).not.toMatch(/target/i);
    });
    it.each(['before', 'after'] as const)('NC: not shown %s a recording', (sessionState) => {
        render(<CoachingCard sessionState={sessionState} practiceCue={CUE} />);
        expect(screen.queryByTestId('practice-cue')).toBeNull();
    });
});
