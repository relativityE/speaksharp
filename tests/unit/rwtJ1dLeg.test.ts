// @vitest-environment node
/**
 * J1.d browser leg (runJ1dLeg), driven offline with a page that shows nothing and answers nothing: the leg must fail closed
 * (every J1.d row HOLD, never PASS or FAIL from absent evidence), never throw, and always remove its context listeners.
 */
import { describe, expect, it } from 'vitest';
import { digestOf, historyPreservedVerdict, j1dVerdicts, J1D_ROWS } from '../live/helpers/rwtJ1dJourney';

const v_history = (obs: Parameters<typeof historyPreservedVerdict>[0]) => historyPreservedVerdict(obs).status;
import { compareRecentRows, rankedGoals, isLinkedRepeat, REPEAT_RESOLVE_WAIT_MS, runJ1dLeg, settledRepeatSaved } from '../live/helpers/rwtJ1dLeg';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareMeasuresVerdict, goalsVerdict } from '../live/helpers/rwtProgressPageChecks';

function silentPage() {
    const listeners = new Map<string, unknown>();
    const removed: string[] = [];
    const context = {
        on: (event: string, fn: unknown) => { listeners.set(event, fn); },
        off: (event: string, fn: unknown) => { if (listeners.get(event) === fn) { listeners.delete(event); removed.push(event); } },
    };
    const fail = async () => { throw new Error('not shown'); };
    const locator: Record<string, unknown> = {};
    Object.assign(locator, {
        first: () => locator, or: () => locator, waitFor: fail, click: fail,
        isVisible: async () => false, count: async () => 0, getAttribute: async () => null,
    });
    const page = {
        context: () => context, goto: async () => null, evaluate: fail, locator: () => locator, getByTestId: () => locator,
        waitForURL: fail, waitForRequest: fail, waitForTimeout: async () => undefined, url: () => 'https://app.example/progress',
    };
    return { page, listeners, removed };
}

/**
 * The product's history read before the transcript_state migration (storage.ts getSessionHistory): the full select is rejected,
 * then the legacy select answers. Both are the owner's history read; the leg must keep observing to the successful answer.
 */
function pageWithHistoryAnswers(answers: ReadonlyArray<{ status: number; body: unknown }>) {
    const base = silentPage();
    const url = 'https://proj.supabase.co/rest/v1/sessions?select=id&user_id=eq.owner-1&or=(status.is.null,status.eq.completed)&order=created_at.desc&offset=0&limit=50';
    const responses = answers.map(({ status, body }) => ({
        request: () => ({ method: () => 'GET' }), url: () => url, status: () => status, ok: () => status >= 200 && status < 300,
        json: async () => body,
    }));
    const page = {
        ...base.page,
        waitForResponse: async (predicate: (res: unknown) => boolean) => {
            for (const res of responses) if (predicate(res)) return res;
            throw new Error('timed out');
        },
    };
    return { ...base, page };
}

describe('runJ1dLeg observes the history read through the legacy-select retry', () => {
    it('a rejected first select followed by the successful legacy answer yields that answer\'s takes, not "not observed"', async () => {
        const { page } = pageWithHistoryAnswers([
            { status: 400, body: { code: '42703', message: 'column sessions.transcript_state does not exist' } },
            { status: 200, body: [{ id: 'take-b' }, { id: 'take-a' }] },
        ]);
        const obs = await runJ1dLeg({
            page: page as never, backendOrigin: 'https://proj.supabase.co', ownerUid: 'owner-1', takeIds: [],
            signInOnShownForm: async () => undefined,
        });
        expect(obs.historyResponse).toEqual(['take-b', 'take-a'].map(digestOf));
    });
    it('negative control: a history read that only ever fails stays not observed (HOLD), never an empty list', async () => {
        const { page } = pageWithHistoryAnswers([{ status: 400, body: { code: '42703' } }, { status: 500, body: null }]);
        const obs = await runJ1dLeg({
            page: page as never, backendOrigin: 'https://proj.supabase.co', ownerUid: 'owner-1', takeIds: [],
            signInOnShownForm: async () => undefined,
        });
        expect(obs.historyResponse).toBeNull();
        expect(v_history(obs)).toBe('HOLD');
    });
});

describe('runJ1dLeg fails closed with no evidence', () => {
    it('a failed sign-in on the shown form reaches the spec (which writes every row HOLD) and still removes all four listeners', async () => {
        const { page, listeners, removed } = silentPage();
        let signIns = 0;
        await expect(runJ1dLeg({
            page: page as never, backendOrigin: 'https://proj.supabase.co', ownerUid: 'owner-1', takeIds: ['take-a', 'take-b'],
            signInOnShownForm: async () => { signIns += 1; throw new Error('no form'); },
        })).rejects.toThrow('no form');
        expect(signIns).toBe(1);
        expect(listeners.size).toBe(0);
        expect(removed.sort()).toEqual(['request', 'requestfailed', 'requestfinished', 'response']);
    });
    it('with no saved take it never opens a deep link or signs in, and holds every row', async () => {
        const { page, listeners } = silentPage();
        let signIns = 0;
        const obs = await runJ1dLeg({
            page: page as never, backendOrigin: 'https://proj.supabase.co', ownerUid: 'owner-1', takeIds: [],
            signInOnShownForm: async () => { signIns += 1; },
        });
        expect(signIns).toBe(0);
        expect(obs.deepLink).toBeNull();
        // The page has no history read to observe (no waitForResponse at all): history is not observed, never an empty list.
        expect(obs.historyResponse).toBeNull();
        expect(obs.listedAfterReturn).toBeNull();
        expect(v_history(obs)).toBe('HOLD');
        const v = j1dVerdicts(obs);
        for (const row of J1D_ROWS) expect([row, v[row].status]).not.toEqual([row, 'PASS']);
        // An unreadable mic counter is unknown, not zero: the write row cannot PASS on absent evidence.
        expect(obs.writes).toBeNull();
        expect(listeners.size).toBe(0);
    });
});

/** The Progress page's Goals card and dialog, as the app behaves; `dead` makes one test id unclickable. */
function goalsPage(o: { dead?: string; keepsOrder?: 'listed' } = {}) {
    const listed = ['pauses', 'fillers', 'pace', 'ai_feedback'];
    const s = { open: false, picked: [] as string[], saved: [] as string[], saves: 0 };
    const need = (ok: boolean) => { if (!ok) throw new Error('not there'); };
    const at = (id: string) => ({
        click: async () => {
            need(id !== o.dead);
            if (id === 'edit-goals-button') { need(!s.open); s.open = true; s.picked = [...s.saved]; return; }
            need(s.open);
            if (id === 'save-goals-button') {
                s.saves += 1; s.open = false;
                s.saved = o.keepsOrder ? listed.filter((g) => s.picked.includes(g)) : [...s.picked];
                return;
            }
            const goal = id.replace('goal-option-', '');
            s.picked = s.picked.includes(goal) ? s.picked.filter((g) => g !== goal) : [...s.picked, goal];
        },
        waitFor: async ({ state }: { state: string }) => need(state === 'hidden' ? !s.open : s.open),
        getByRole: (role: string) => role === 'heading' ? { first: () => ({ textContent: async () => ' What do you want to improve? ' }) } : {
            evaluateAll: async (fn: (all: unknown[]) => unknown) => fn(listed.map((g) => ({ getAttribute: (name: string) => name === 'data-testid' ? `goal-option-${g}`
                : s.picked.includes(g) ? `${g}, priority ${s.picked.indexOf(g) + 1}` : g }))),
        },
    });
    const page = {
        getByTestId: at, keyboard: { press: async () => { s.open = false; } },
        evaluate: async () => ({ ranked: s.saved, empty: s.saved.length === 0, pace: s.saved.includes('pace') ? '118 words a minute' : null, weekly: false,
            kept: s.saved.length ? JSON.stringify(s.saved) : null }),
    };
    return { page: page as never, s };
}

describe('#49: two goals are picked, saved in the clicked order, shown again and cleared (PO Dec 27)', () => {
    it('PASSes on a page that keeps the order, and leaves nothing chosen', async () => {
        const { page, s } = goalsPage();
        expect(goalsVerdict(await rankedGoals(page))).toMatchObject({ status: 'PASS', reason: 'goals_ranked' });
        expect([s.saves, s.saved, s.open]).toEqual([2, [], false]);
    });
    it('NC: a page that saves them in its own order FAILs', async () => {
        expect(goalsVerdict(await rankedGoals(goalsPage({ keepsOrder: 'listed' }).page))).toMatchObject({ status: 'FAIL', reason: 'goal_rank_differs' });
    });
    it.each([['edit-goals-button', 'goal_dialog_not_opened'], ['goal-option-pace', 'goal_not_savable'], ['save-goals-button', 'goal_not_savable']])('NC: %s that can\'t be pressed FAILs', async (dead, reason) => {
        const { page, s } = goalsPage({ dead });
        expect(goalsVerdict(await rankedGoals(page))).toMatchObject({ status: 'FAIL', reason });
        expect(s.open).toBe(false);
    });
});

/** Finding 45 (Compare): two Recent rows, the one button, and the dialog older take first; `newer-first` is a build that swaps them. */
function comparePage(build: 'older-first' | 'newer-first' | 'no-button') {
    const shown: Record<string, { pace: string; pauses: string; fillers: string }> = {
        'take-new': { pace: '150', pauses: '4', fillers: '2.5' }, 'take-old': { pace: '120', pauses: '6', fillers: '3.5' } };
    const pressed: string[] = [];
    const visible = { first: () => visible, waitFor: async () => undefined };
    const page = {
        getByRole: (_role: string, { name }: { name: string }) => ({
            waitFor: async () => { if (build === 'no-button') throw new Error('not there'); }, click: async () => { pressed.push(name); } }),
        locator: () => visible,
        keyboard: { press: async () => undefined },
        evaluate: async () => {
            const values: Record<string, string> = {};
            (build === 'newer-first' ? ['take-new', 'take-old'] : ['take-old', 'take-new'])
                .forEach((id, i) => { for (const k of ['pace', 'pauses', 'fillers'] as const) values[`${k}-${i + 1}`] = shown[id][k]; });
            return { dialogs: 1, clarity: false, pausesNamed: true, fillerRateNamed: true, values };
        },
    };
    const row = (id: string) => Object.fromEntries((['pace', 'pauses', 'fillers'] as const).map((k) =>
        [k, { state: 'measured', value: shown[id][k], reason: null, text: shown[id][k] }]));
    return { page: page as never, pressed, rows: [row('take-old'), row('take-new')] as never as Parameters<typeof compareMeasuresVerdict>[1] };
}

describe('finding 45: Compare is one press and reads from the older take to the newer one', () => {
    it('each session\'s three measures equal its own Progress row', async () => {
        const { page, pressed, rows } = comparePage('older-first');
        const obs = await compareRecentRows(page, ['take-new', 'take-old']);
        expect(pressed).toEqual(['Compare sessions']);
        expect(obs).toMatchObject({ kind: 'read', takes: [digestOf('take-old'), digestOf('take-new')] });
        expect(compareMeasuresVerdict(obs, rows).status).toBe('PASS');
    });
    it.each([['newer-first', 'pace_differs_from_progress'], ['no-button', 'compare_not_offered']] as const)('NC: %s FAILs', async (build, reason) => {
        const { page, rows } = comparePage(build);
        expect(compareMeasuresVerdict(await compareRecentRows(page, ['take-new', 'take-old']), rows)).toMatchObject({ status: 'FAIL', reason });
    });
});

describe('settledRepeatSaved: the journey\'s own repeat waits (bounded) for this page load\'s retry of its pending attempt', () => {
    const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };
    it('returns at once when the attempt has resolved', async () => {
        const c = clock(); let reads = 0;
        expect(await settledRepeatSaved(async () => { reads += 1; return 'resolved'; }, c.sleep, c.now)).toBe('resolved');
        expect([reads, c.now()]).toEqual([1, 0]);
    });
    it('re-reads every 500 ms until the attempt resolves', async () => {
        const c = clock(); const seq: Array<'none' | 'resolved'> = ['none', 'none', 'none', 'resolved'];
        expect(await settledRepeatSaved(async () => seq.shift() ?? 'resolved', c.sleep, c.now)).toBe('resolved');
        expect(c.now()).toBe(1_500);
    });
    it('stops at a failed read (null), never waiting it out', async () => {
        const c = clock(); const seq: Array<'none' | null> = ['none', null];
        expect(await settledRepeatSaved(async () => seq.shift() ?? null, c.sleep, c.now)).toBeNull();
        expect(c.now()).toBe(500);
    });
    it('NC: never past its bound; still `none` then', async () => {
        const c = clock(); let reads = 0;
        expect(await settledRepeatSaved(async () => { reads += 1; return 'none'; }, c.sleep, c.now)).toBe('none');
        expect(c.now()).toBe(REPEAT_RESOLVE_WAIT_MS);
        expect(reads).toBe(REPEAT_RESOLVE_WAIT_MS / 500 + 1);
    });
    // Run 51863138126: the row waited on take C, which the app never links, and HELD repeat_attempt_unresolved. The linked
    // repeat is B, started from the saved review's own practice action; C starts from the after-recording review's button.
    it('the linked repeat is take B, never the after-recording take C the improvement row reads', () => {
        const ctx = { linkedRepeatTakeId: 'take-b', improvementTakeId: 'take-c' };
        expect(['take-a', 'take-d', 'take-b', 'take-c'].filter((id) => isLinkedRepeat(ctx, id))).toEqual(['take-b']);
    });
    it('NC: with no named linked repeat, no take is one', () => {
        for (const linkedRepeatTakeId of [null, undefined]) expect(isLinkedRepeat({ linkedRepeatTakeId }, 'take-c')).toBe(false);
        expect(isLinkedRepeat({ linkedRepeatTakeId: '' }, '')).toBe(false);
    });
    it('the product links only the saved review\'s practice action, not the after-recording review\'s button', () => {
        const read = (p: string) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/src', p), 'utf8');
        expect(read('components/analytics/SavedPracticeLoopReview.tsx')).toContain('useLinkedRepeat(sessionId)');
        for (const p of ['pages/SessionPage.tsx', 'components/session/SessionOverhaulView.tsx', 'components/session/SessionVerdict.tsx']) {
            expect(read(p)).not.toMatch(/useLinkedRepeat|setPracticeAgainIntent/);
        }
    });
    it('only the journey\'s linked repeat (take B) waits; every other take is read at once', () => {
        const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../live/helpers/rwtJ1dLeg.ts'), 'utf8');
        expect(src).toContain('repeatObservationOf(page, backendOrigin, anonKey, id, ctx.savedTakes ?? null, isLinkedRepeat(ctx, id), ctx.linkedRepeatOriginalId ?? null)');
        const own = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../live/helpers/rwtJ1OwnAccount.ts'), 'utf8');
        expect(own).toContain('linkedRepeatTakeId: takeB, linkedRepeatOriginalId: takeA, improvementTakeId: takeC,');
        expect(src).toContain('expectedRepeat ? await settledRepeatSaved(readSaved, (ms) => page.waitForTimeout(ms)) : await readSaved()');
    });
});
