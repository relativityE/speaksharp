import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@supabase/supabase-js';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';
import type { RepeatOriginView } from '@/services/progress/loadRepeatOrigin';
import type { RepeatTakeComparison } from '@/services/progress/repeatTakeComparison';
import { MAX_READS, REREAD_MS } from '@/services/progress/settledRead';

const push = vi.hoisted(() => vi.fn());
const loadRepeatOrigin = vi.hoisted(() => vi.fn<(sessionId: string, ownerId: string) => Promise<RepeatOriginView>>());
const loadRepeatTakeComparison = vi.hoisted(() => vi.fn<(takes: object) => Promise<RepeatTakeComparison>>());
vi.mock('../AnalyticsBuffer', () => ({ analyticsBuffer: { push } }));
vi.mock('@/services/progress/loadRepeatOrigin', () => ({ loadRepeatOrigin }));
vi.mock('@/services/progress/repeatTakeComparison', () => ({ loadRepeatTakeComparison }));

import {
    __resetConversionOutcomeForTests, isTestAccount, noteAccount, noteCoachingShown, noteScoreShown, takeKey, TEST_ACCOUNT_CLAIMS, TEST_ADDRESS,
} from '../conversionOutcome';
import { __resetAcquisitionForTests, captureAcquisition } from '../acquisition';
import { __resetSavedTakesForTests, noteSavedTake } from '../telemetry/savedTakeTarget';
import { projectEventProps } from '../telemetryAllowlist';
import { billingAccount } from '../../../../backend/supabase/functions/_shared/billingAccount';

const user = (over: Partial<User> = {}): User => ({
    id: 'user-a', aud: 'authenticated', email: 'person@mail.com', created_at: '2027-01-10T11:00:00Z', email_confirmed_at: '2027-01-10T11:30:00Z',
    confirmation_sent_at: '2027-01-10T11:00:00Z', app_metadata: {}, user_metadata: {}, ...over,
});
const hundred = (over: object = {}) => ({ status: 'comparison', score: 70, outOf: 100, average: 60, points: 10, earlierTakes: 1, skipped: 0, firstSession: true, ...over }) as unknown as SessionImprovement;
const sent = (name: string) => push.mock.calls.filter(([event]) => event === name).map(([, props]) => props as Record<string, unknown>);
const save = (session: string) => noteSavedTake(session, { subject_attempt_id: `attempt-${session}` } as Parameters<typeof noteSavedTake>[1]);
async function realPause(ms: number): Promise<void> {
    for (const end = performance.now() + ms; performance.now() < end;) await new Promise((resolve) => { setImmediate(resolve); });
}
/** The lazy import and the digests take real time; only the waits between link reads are faked. So: retry on the real clock. */
async function until(check: () => void, fakedStep = REREAD_MS): Promise<void> {
    for (const end = Date.now() + 4_000; ;) {
        try { check(); return; } catch (error) { if (Date.now() > end) throw error; }
        await realPause(5);
        if (fakedStep) await vi.advanceTimersByTimeAsync(fakedStep);
    }
}
/** For "nothing was sent": every wait is over and the real work has had time. */
async function settle(): Promise<void> {
    for (let step = 0; step < MAX_READS; step += 1) { await realPause(15); await vi.advanceTimersByTimeAsync(REREAD_MS); }
}
// The shapes `loadRepeatOrigin` and `loadRepeatTakeComparison` really return; their own types check them.
const none: RepeatOriginView = { status: 'none', sessionId: 's2' };
const readFailed: RepeatOriginView = { status: 'error', sessionId: 's2' };
const linked = (over: Partial<Extract<RepeatOriginView, { status: 'repeat' }>> = {}): RepeatOriginView => ({
    status: 'repeat', sessionId: 's2', originalSessionId: 's1', originalCreatedAt: null, outcome: 'moved', tip: { status: 'not_saved' }, lifecycle: 'completed',
    target: { metric: 'pace', direction: 'decrease', targetValue: 150, units: 'wpm' }, repeatResult: { status: 'unavailable' }, ...over,
});
const paired = (over: Parameters<typeof linked>[0] = {}) => linked({ comparisons: { pace: { before: 170, after: 150 }, countedFillers: null, extendedPausesPerMinute: null }, ...over });
const samePoints: RepeatTakeComparison = { score: null, points: { status: 'compared', before: 1, after: 2, total: 3, changes: [] } };
const governed = (name: string) => { for (const props of sent(name)) expect(projectEventProps(name as 'assessed_take', props).dropped).toEqual([]); };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    push.mockReset();
    loadRepeatOrigin.mockReset().mockResolvedValue(none);
    loadRepeatTakeComparison.mockReset().mockResolvedValue({ score: null, points: null });
    window.location.search = '';
    __resetAcquisitionForTests();
    __resetConversionOutcomeForTests();
    __resetSavedTakesForTests();
});
afterEach(() => { vi.useRealTimers(); window.location.search = ''; __resetAcquisitionForTests(); });

describe('link 1: landing and verified signup', () => {
    it('a signed-out visit is one landing, with its closed channel; a tab that held an account is not a new visit', () => {
        window.location.search = '?utm_source=linkedin';
        captureAcquisition();
        noteAccount(null); noteAccount(null);
        expect(sent('acquisition_landed')).toEqual([{ acquisition_channel: 'linkedin', test_visit: false }]);
        governed('acquisition_landed');
        __resetConversionOutcomeForTests();
        push.mockReset();
        noteAccount(user()); noteAccount(null);
        expect(sent('acquisition_landed')).toEqual([]);
    });

    it('counts a confirmed account once, with its own times and the channel it carried from another device', () => {
        const account = user({ user_metadata: { acquisition_channel: 'email' } });
        noteAccount(account); noteAccount(null); noteAccount(account);
        expect(sent('signup_verified')).toEqual([{
            acquisition_channel: 'email', confirmation: 'email_link', signed_up_at: '2027-01-10T11:00:00.000Z', confirmed_at: '2027-01-10T11:30:00.000Z',
            test_account: false, test_visit: false,
        }]);
        governed('signup_verified');
    });

    it('a first sign-in months later keeps the real signup day, so it cannot move into a newer cohort', () => {
        noteAccount(user({ created_at: '2026-06-01T08:00:00Z', email_confirmed_at: '2026-06-02T08:00:00Z' }));
        expect(sent('signup_verified')[0]).toMatchObject({ signed_up_at: '2026-06-01T08:00:00.000Z', confirmed_at: '2026-06-02T08:00:00.000Z' });
    });

    it('an unknown channel is unknown, and an address nobody opened is not called verified by link', () => {
        noteAccount(user({ confirmation_sent_at: undefined, user_metadata: { acquisition_channel: 'jane_doe' } }));
        expect(sent('signup_verified')[0]).toMatchObject({ acquisition_channel: 'unknown', confirmation: 'automatic' });
    });

    it.each([['not confirmed', { email_confirmed_at: undefined }], ['unreadable', { email_confirmed_at: 'soon' }], ['without a signup time', { created_at: '' }]])(
        'NEGATIVE CONTROL: %s is not a verified signup', (_name, over) => {
            noteAccount(user(over));
            expect(push).not.toHaveBeenCalled();
        });

    it('uses the same test rules as the billing server, for every claim and reserved address', () => {
        const cases = [...TEST_ACCOUNT_CLAIMS.map((claim) => user({ app_metadata: { [claim]: true } })),
            ...['rwt-journey-9@mail.com', 'soak-test3@test.com', 'a@example.com', 'a@x.test', 'a@localhost'].map((email) => user({ email }))];
        for (const account of cases) {
            expect([account.email, account.app_metadata, isTestAccount(account), billingAccount(account)]).toEqual([account.email, account.app_metadata, true, 'test']);
        }
        expect(isTestAccount(user())).toBe(false);
        expect(billingAccount(user())).not.toBe('test');
        expect(TEST_ADDRESS.test('person@contest.com')).toBe(false);
    });

    it('NEGATIVE CONTROL: a real person who opens a forwarded test link is a test visit, never a test account', () => {
        window.location.search = '?utm_source=ss_test';
        captureAcquisition();
        noteAccount(user());
        expect(sent('signup_verified')[0]).toMatchObject({ test_account: false, test_visit: true });
    });
});

describe('links 2 and 3: one saved take, coaching shown, a real score out of 100, and a proven repeat', () => {
    beforeEach(() => { noteAccount(user()); push.mockReset(); });

    it('counts the take once however often either part is drawn again', async () => {
        save('s1');
        noteScoreShown('s1', hundred({ status: 'baseline' }));
        noteCoachingShown('s1'); noteCoachingShown('s1');
        noteScoreShown('s1', hundred());
        await until(() => expect(sent('assessed_take')).toHaveLength(1));
        expect(sent('assessed_take')).toEqual([{
            take_key: await takeKey('s1'), comparison: 'baseline', change: 'none', repeat: 'none', repeats_take_key: null, test_account: false, test_visit: false,
        }]);
        expect(JSON.stringify(sent('assessed_take'))).not.toContain('"s1"');
        governed('assessed_take');
    });

    it.each([
        ['coaching never appeared', (s: string) => noteScoreShown(s, hundred())],
        ['no score appeared', (s: string) => noteCoachingShown(s)],
        ['a score out of 80', (s: string) => { noteCoachingShown(s); noteScoreShown(s, hundred({ outOf: 80 })); }],
        ['a score above its total', (s: string) => { noteCoachingShown(s); noteScoreShown(s, hundred({ score: 101 })); }],
        ['a partial result', (s: string) => { noteCoachingShown(s); noteScoreShown(s, { status: 'partial', trends: [] }); }],
        ['a failed read', (s: string) => { noteCoachingShown(s); noteScoreShown(s, { status: 'failed' }); }],
    ])('NEGATIVE CONTROL: %s', async (_name, act) => {
        save('s1');
        act('s1');
        await settle();
        expect(push).not.toHaveBeenCalled();
        expect(loadRepeatOrigin).not.toHaveBeenCalled();
    });

    it('NEGATIVE CONTROL: reopening an old session is a revisit, and one take never completes another', async () => {
        noteCoachingShown('old'); noteScoreShown('old', hundred());
        save('a'); save('b');
        noteCoachingShown('a'); noteScoreShown('b', hundred());
        await settle();
        expect(loadRepeatOrigin).not.toHaveBeenCalled();
        expect(push).not.toHaveBeenCalled();
    });

    it.each([[10, 'up'], [-4, 'down'], [0, 'same']])('a score against earlier takes says which way it moved: %i is %s', async (points, change) => {
        save('s1');
        noteScoreShown('s1', hundred({ outOf: 80 }));
        noteCoachingShown('s1'); noteScoreShown('s1', hundred({ points }));
        await until(() => expect(sent('assessed_take')).toHaveLength(1));
        expect(sent('assessed_take')[0]).toMatchObject({ comparison: 'earlier_takes', change, repeat: 'none' });
    });

    it('a proven repeat names the take it repeated, also when the link and then the scores land a moment later', async () => {
        save('s2');
        loadRepeatOrigin.mockResolvedValueOnce(none).mockResolvedValueOnce(readFailed).mockResolvedValueOnce(linked()).mockResolvedValue(paired());
        noteCoachingShown('s2'); noteScoreShown('s2', hundred());
        const [key, original] = [await takeKey('s2'), await takeKey('s1')];
        await until(() => expect(sent('assessed_take')).toHaveLength(2));
        expect(sent('assessed_take')).toMatchObject([
            { take_key: key, repeat: 'none', repeats_take_key: null }, { take_key: key, repeat: 'comparable', repeats_take_key: original },
        ]);
        await settle();
        expect(sent('assessed_take')).toHaveLength(2);
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(4);
        expect(loadRepeatTakeComparison).toHaveBeenCalledWith({ originalSessionId: 's1', sessionId: 's2', ownerId: 'user-a', compareDelivery: false });
        expect(original).not.toBe(key);
        governed('assessed_take');
    });

    it('a pair measured the same way is comparable even when its one target number could not be shown', async () => {
        save('s2');
        loadRepeatOrigin.mockResolvedValue(paired({ repeatResult: { status: 'unavailable' } }));
        noteCoachingShown('s2'); noteScoreShown('s2', hundred());
        await until(() => expect(sent('assessed_take')).toHaveLength(1));
        expect(sent('assessed_take')[0]).toMatchObject({ repeat: 'comparable' });
    });

    it('a Focus Points repeat waits until the same points were checked in both takes', async () => {
        save('s2');
        loadRepeatOrigin.mockResolvedValue(paired());
        loadRepeatTakeComparison.mockResolvedValueOnce({ score: null, points: { status: 'different_set' } }).mockRejectedValueOnce(new Error('REPEAT_TAKE_COMPARISON_READ_FAILED'))
            .mockResolvedValueOnce({ score: null, points: { status: 'not_checked' } }).mockResolvedValue(samePoints);
        noteCoachingShown('s2'); noteScoreShown('s2', hundred());
        await until(() => expect(sent('assessed_take')).toHaveLength(2));
        expect(sent('assessed_take').map(({ repeat }) => repeat)).toEqual(['unknown', 'comparable']);
    });

    it.each([
        ['linked and completed, but the two takes were never paired', linked(), undefined],
        ['the same, with a number that looks available', linked({ repeatResult: { status: 'available', metric: 'pace', direction: 'decrease', units: 'wpm', before: 170, after: 150 } }), undefined],
        ['every read failed', readFailed, undefined],
        ['other Focus Points', paired(), { score: null, points: { status: 'different_set' } } as RepeatTakeComparison],
        ['points that were never checked', paired(), { score: null, points: { status: 'not_checked' } } as RepeatTakeComparison],
    ])('NEGATIVE CONTROL: %s is unknown to the end, never comparable', async (_name, origin, points) => {
        save('s2');
        loadRepeatOrigin.mockResolvedValue(origin);
        if (points) loadRepeatTakeComparison.mockResolvedValue(points);
        noteCoachingShown('s2'); noteScoreShown('s2', hundred());
        await until(() => expect(loadRepeatOrigin).toHaveBeenCalledTimes(MAX_READS));
        await settle();
        expect(sent('assessed_take')).toHaveLength(1);
        expect(sent('assessed_take')[0]).toMatchObject({ repeat: 'unknown', repeats_take_key: null });
    });

    it('NEGATIVE CONTROL: the server\'s own "not comparable" is final', async () => {
        save('s2');
        loadRepeatOrigin.mockResolvedValue(linked({ lifecycle: 'not_comparable', repeatResult: null }));
        noteCoachingShown('s2'); noteScoreShown('s2', hundred());
        await until(() => expect(sent('assessed_take')).toHaveLength(1));
        await settle();
        expect(sent('assessed_take')).toHaveLength(1);
        expect(sent('assessed_take')[0]).toMatchObject({ repeat: 'not_comparable', repeats_take_key: null });
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(1);
    });

    it('does not wait for a link before it counts the take, so closing the tab early does not lose it', async () => {
        save('s1');
        noteCoachingShown('s1'); noteScoreShown('s1', hundred());
        await until(() => expect(sent('assessed_take')).toHaveLength(1), 0);
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(1);
    });

    it('drops a take whose owner signed out before it was sent', async () => {
        save('s1');
        noteCoachingShown('s1'); noteScoreShown('s1', hundred());
        noteAccount(user({ id: 'user-b' }));
        await until(() => expect(loadRepeatOrigin).toHaveBeenCalled());
        await settle();
        expect(sent('assessed_take')).toEqual([]);
    });
});
