// @vitest-environment node
/**
 * J1.d browser leg (runJ1dLeg), driven offline with a page that shows nothing and answers nothing: the leg must fail closed
 * (every J1.d row HOLD, never PASS or FAIL from absent evidence), never throw, and always remove its context listeners.
 */
import { describe, expect, it } from 'vitest';
import { digestOf, historyPreservedVerdict, j1dVerdicts, J1D_ROWS } from '../live/helpers/rwtJ1dJourney';

const v_history = (obs: Parameters<typeof historyPreservedVerdict>[0]) => historyPreservedVerdict(obs).status;
import { compareRecentRows, goalRoundTrip, isLinkedRepeat, REPEAT_RESOLVE_WAIT_MS, runJ1dLeg, settledRepeatSaved } from '../live/helpers/rwtJ1dLeg';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareMeasuresVerdict } from '../live/helpers/rwtProgressPageChecks';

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

const OWNER_UID = '11111111-1111-4111-8111-111111111111', OTHER_UID = '22222222-2222-4222-8222-222222222222';
/** The Progress page's goal dialog over one account row: `uid` is who is signed in, `account` is the saved goal. */
function goalPage(o: { uid?: () => string | null; refuse?: number; before?: number | 'none' | null; barThrows?: boolean; late?: number } = {}) {
    let lag = o.late ?? 0;
    const s = { open: false, typed: 5, account: (o.before === undefined ? 'none' : o.before) as number | 'none' | null, filled: 0, shown: 5, said: false, saves: [] as number[] };
    const need = (ok: boolean) => { if (!ok) throw new Error('not there'); };
    const at = (id: string) => ({
        click: async () => {
            if (id === 'edit-goals-button') { need(!s.open); s.open = true; s.said = false; }
            if (id === 'save-goals-button') {
                need(s.open); s.saves.push(s.typed);
                if (o.refuse !== s.typed) { s.account = s.typed; s.shown = s.typed; s.said = true; }
            }
        },
        fill: async (v: string) => { need(s.open); s.typed = Number(v); s.filled += 1; },
        waitFor: async ({ state }: { state: string }) => {
            if (id === 'goals-save-success') { await Promise.resolve(); await Promise.resolve(); need(s.said); return; }
            if (state === 'hidden' && s.said) s.open = false;   // the dialog closes itself after a save
            need(state === 'hidden' ? !s.open : s.open);
        },
    });
    const page = {
        getByTestId: at, keyboard: { press: async () => { s.open = false; } }, waitForTimeout: async () => undefined,
        evaluate: async (fn: { name?: string; toString(): string }) => {
            const src = fn.toString();
            if (src.includes('user_goals')) return s.saves.length > 0 && lag-- > 0 ? null : s.account;
            if (src.includes('weekly-sessions-value') && o.barThrows) throw new Error('page gone');
            if (src.includes('weekly-sessions-value')) return { value: `4 / ${s.shown}`, width: `${Math.min(100, 400 / s.shown)}%`, tick: false, tickExplained: false, fillColor: 'rgb(1, 2, 3)', renderedFraction: Math.min(1, 4 / s.shown) };
            const uid = (o.uid ?? (() => OWNER_UID))();
            return uid === null ? [] : [{ key: 'sb-proj-auth-token', value: JSON.stringify({ access_token: 'x', user: { id: uid } }) }];
        },
    };
    return { page: page as never, s };
}
const AT = { origin: 'https://proj.supabase.co', anonKey: 'anon', ownerUid: OWNER_UID };

describe('#49: the run account\'s weekly goal is saved as 4 and put back to 5 (PO Dec 24)', () => {
    const NOT_PRESSED = { ownerIsRun: false, pressed: false, saidSaved: false, stored: null };
    it.each([['a fresh account with no goal row', 'none' as const], ['an account whose row says 5', 5]])('%s: saves exactly 4 then 5, reads both back, and sees the full bar in between', async (_n, before) => {
        const { page, s } = goalPage({ before });
        const t = await goalRoundTrip(page, AT);
        expect(s.saves).toEqual([4, 5]);
        expect(t).toMatchObject({ before, target: { ownerIsRun: true, pressed: true, saidSaved: true, stored: 4 }, bar: { value: '4 / 4', renderedFraction: 1 }, restored: { ownerIsRun: true, pressed: true, saidSaved: true, stored: 5 } });
        expect(s.account).toBe(5);
    });
    it.each([['could not be read', null], ['is another number', 3]])('nothing is opened, typed or saved when the account\'s goal %s', async (_n, before) => {
        const { page, s } = goalPage({ before });
        expect(await goalRoundTrip(page, AT)).toEqual({ before, target: null, bar: null, restored: null });
        expect([s.saves, s.filled]).toEqual([[], 0]);
    });
    it('another account signed in: nothing is typed or saved', async () => {
        const { page, s } = goalPage({ uid: () => OTHER_UID });
        expect(await goalRoundTrip(page, AT)).toEqual({ before: 'none', target: NOT_PRESSED, bar: null, restored: null });
        expect([s.saves, s.filled]).toEqual([[], 0]);
    });
    it.each([['is another account', OTHER_UID], ['can\'t be read', null]])('the owner %s once 4 is typed: Save is never pressed', async (_n, after) => {
        const box: { s?: { filled: number } } = {};
        const { page, s } = goalPage({ uid: () => (box.s!.filled === 0 ? OWNER_UID : after) });
        box.s = s;
        expect(await goalRoundTrip(page, AT)).toEqual({ before: 'none', target: NOT_PRESSED, bar: null, restored: null });
        expect([s.saves, s.filled]).toEqual([[], 1]);
    });
    it.each([['is another account', OTHER_UID], ['can\'t be read', null]])('the owner %s once 5 is typed: the restore is never pressed on it', async (_n, after) => {
        const box: { s?: { filled: number } } = {};
        const { page, s } = goalPage({ uid: () => (box.s!.filled < 2 ? OWNER_UID : after) });
        box.s = s;
        expect((await goalRoundTrip(page, AT)).restored).toEqual(NOT_PRESSED);
        expect([s.saves, s.filled]).toEqual([[4], 2]);
    });
    it('a refused first save still puts 5 back', async () => {
        const { page, s } = goalPage({ refuse: 4 });
        const t = await goalRoundTrip(page, AT);
        expect(t.target).toEqual({ ownerIsRun: true, pressed: true, saidSaved: false, stored: 'none' });
        expect(s.saves).toEqual([4, 5]);
    }, 20_000);
    it('an unreadable bar still puts 5 back', async () => {
        const { page, s } = goalPage({ barThrows: true });
        const t = await goalRoundTrip(page, AT);
        expect(t.bar).toBeNull();
        expect([s.saves, s.account]).toEqual([[4, 5], 5]);
    }, 20_000);
    it('the read-back is tried again for a moment, not for ever', async () => {
        expect((await goalRoundTrip(goalPage({ late: 2 }).page, AT)).target?.stored).toBe(4);
        expect((await goalRoundTrip(goalPage({ late: 1e9 }).page, AT)).target?.stored).toBeNull();
    });
});

/**
 * Finding 45 (Compare): a page that shows two Recent rows and a dialog laid out as one build lays it out. `tick-order` is today's
 * app (Session 1 = the row ticked first); `older-first` is the corrected app (Session 1 = the older take, whatever was ticked).
 */
function comparePage(build: 'tick-order' | 'older-first') {
    const created: Record<string, number> = { 'take-new': 2, 'take-old': 1 };
    const shown: Record<string, { pace: string; pauses: string; fillers: string }> = {
        'take-new': { pace: '150', pauses: '4', fillers: '2.5' }, 'take-old': { pace: '120', pauses: '6', fillers: '3.5' } };
    const ticks: string[] = [];
    const visible = { first: () => visible, waitFor: async () => undefined, click: async () => undefined };
    const page = {
        getByTestId: (id: string) => ({ getByRole: () => ({ count: async () => 1,
            click: async () => { ticks.push(id.replace('session-history-item-', '')); } }) }),
        getByRole: () => visible,
        locator: () => visible,
        keyboard: { press: async () => undefined },
        evaluate: async () => {
            const order = build === 'tick-order' ? [...ticks] : [...ticks].sort((a, b) => created[a] - created[b]);
            const values: Record<string, string> = {};
            order.forEach((id, i) => { for (const k of ['pace', 'pauses', 'fillers'] as const) values[`${k}-${i + 1}`] = shown[id][k]; });
            return { dialogs: 1, clarity: false, pausesNamed: true, fillerRateNamed: true, values };
        },
    };
    const row = (id: string) => Object.fromEntries((['pace', 'pauses', 'fillers'] as const).map((k) =>
        [k, { state: 'measured', value: shown[id][k], reason: null, text: shown[id][k] }]));
    return { page, ticks, rows: { [digestOf('take-new')]: row('take-new'), [digestOf('take-old')]: row('take-old') } };
}

describe('finding 45: Compare ticks the older Recent row first, so Session 1 is the older take on both builds', () => {
    for (const build of ['tick-order', 'older-first'] as const) {
        it(`${build}: each session's three measures equal its own Progress row`, async () => {
            const { page, ticks, rows } = comparePage(build);
            const obs = await compareRecentRows(page as never, ['take-new', 'take-old']);
            expect(ticks).toEqual(['take-old', 'take-new']);
            expect(obs).toMatchObject({ kind: 'read', takes: [digestOf('take-old'), digestOf('take-new')] });
            const takes = obs.kind === 'read' ? obs.takes : null;
            expect(compareMeasuresVerdict(obs, [rows[takes![0]] as never, rows[takes![1]] as never]).status).toBe('PASS');
        });
    }
    it('negative control: a dialog that swaps the two sessions\' measures still fails against the rows', async () => {
        const { page, rows } = comparePage('older-first');
        const obs = await compareRecentRows(page as never, ['take-new', 'take-old']);
        const takes = obs.kind === 'read' ? obs.takes : null;
        const verdict = compareMeasuresVerdict(obs, [rows[takes![1]] as never, rows[takes![0]] as never]);
        expect([verdict.status, verdict.reason]).toEqual(['FAIL', 'pace_differs_from_progress']);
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
