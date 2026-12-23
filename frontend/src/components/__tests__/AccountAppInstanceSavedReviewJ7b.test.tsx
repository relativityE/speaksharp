import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountAppInstance } from '../AccountAppInstance';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { APP_INSTANCE_OCCUPIED_MESSAGE } from '@/services/appInstance';

vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: vi.fn() }));
const NOTE = 'speaksharp:abandoned-signin-open';
const PREDECESSOR = 'a1b2c3d4-0000-4000-8000-000000000001';
const OTHER = 'a1b2c3d4-0000-4000-8000-000000000002';
// These are synthetic fixture strings, never real bearer credentials. The model recognizes only the two known same-login tokens.
const LOGIN_ID = 'c1000000-0000-4000-8000-000000000001';
const AUTH_REFRESH = 'TOKEN_REFRESHED';
function fixtureToken(sessionId: string, revision: number, owner = 'owner') {
    return `fixture.${btoa(JSON.stringify({ sub: owner, session_id: sessionId, revision })).replace(/=/g, '')}.fixture`;
}
const OWNER = { user: { id: 'owner' }, access_token: fixtureToken(LOGIN_ID, 1) };
const REFRESHED = { ...OWNER, access_token: fixtureToken(LOGIN_ID, 2) };

type Args = { p_instance_id?: string; p_from_instance_id?: string; p_to_instance_id?: string };
type Answer = { data: boolean | null; error: { code: string } | null };

/** In-memory model of the deployed 90 s exact instance, 15 s recording freshness and release + atomic handoff. */
const model = ({ settled = false, instance = PREDECESSOR, noteOwner = OWNER.user.id, releaseError, onReleased, handoffReplyDelay = 0 }: {
    settled?: boolean; instance?: string | null; noteOwner?: string; releaseError?: () => Answer['error']; onReleased?: () => void; handoffReplyDelay?: number;
} = {}) => {
    let current = OWNER;
    const sameModelLogin = () => current.user.id === OWNER.user.id && [OWNER.access_token, REFRESHED.access_token].includes(current.access_token);
    let authChange: ((event: string, session: typeof OWNER) => void) | undefined;
    let recordingHeartbeatAt = Date.now() - (settled ? 15_000 : 0);
    const liveRecording = () => recordingHeartbeatAt > Date.now() - 15_000;
    let appDeadline = Date.now() + 90_000;
    let holder = PREDECESSOR;
    let released = false;
    if (instance) sessionStorage.setItem(NOTE, JSON.stringify({ owner: noteOwner, instance, expires: Date.now() + 10_000 }));

    const open = (instanceId: string) => {
        if (instanceId !== holder && (Date.now() < appDeadline || liveRecording())) return false;
        holder = instanceId;
        appDeadline = Date.now() + 90_000;
        released = false;
        return true;
    };
    const rpc = vi.fn(async (op: string, args: Args): Promise<Answer> => {
        if (op === 'open_app_instance') return { data: open(args.p_instance_id!), error: null };
        if (op === 'renew_app_instance') return { data: holder === args.p_instance_id && !released, error: null };
        if (op === 'release_app_instance') {
            const error = releaseError?.();
            if (error) return { data: null, error };
            if (!sameModelLogin() || args.p_instance_id !== holder || liveRecording())
                return { data: false, error: null };
            appDeadline = Math.min(appDeadline, Date.now() + 10_000);
            released = true;
            onReleased?.();
            return { data: true, error: null };
        }
        if (op === 'close_app_instance' && sameModelLogin() && args.p_instance_id === holder && !liveRecording()) {
            holder = '';
            appDeadline = 0;
            released = false;
            return { data: true, error: null };
        }
        if (op === 'handoff_app_instance' && sameModelLogin()
            && args.p_from_instance_id === holder && args.p_to_instance_id !== holder && released && !liveRecording()) {
            holder = args.p_to_instance_id!;
            appDeadline = Date.now() + 90_000;
            released = false;
            if (handoffReplyDelay) await new Promise<void>(resolve => setTimeout(resolve, handoffReplyDelay));
            return { data: true, error: null };
        }
        return { data: false, error: null };
    });
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ name: window.location.origin + '/analytics' }] as PerformanceEntry[]);
    vi.mocked(getSupabaseClient).mockReturnValue({ rpc, auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: OWNER }, error: null }),
        onAuthStateChange: vi.fn((cb: typeof authChange) => {
            authChange = cb;
            return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
    } } as unknown as ReturnType<typeof getSupabaseClient>);
    return {
        rpc, holder: () => holder, liveRecording, heartbeat: () => { recordingHeartbeatAt = Date.now(); },
        otherDeviceOpen: () => open(OTHER), ops: () => rpc.mock.calls.map(([op]) => op),
        authChanged: (session: typeof OWNER, event = 'SIGNED_IN') => { current = session; authChange?.(event, session); },
    };
};

afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    sessionStorage.removeItem(NOTE);
});

it.each([0, 2_000])('same-tab saved review recovers without waiting 90 s (final recording heartbeat +%s ms)', async (lateHeartbeat) => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(APP_INSTANCE_OCCUPIED_MESSAGE)).toBeTruthy();
    expect(s.ops()).toEqual(['open_app_instance', 'release_app_instance']);
    // Do not leave a replayable note in storage; only this already-bound instance can defer.
    expect(sessionStorage.getItem(NOTE)).toBeNull();
    expect(s.liveRecording()).toBe(true);
    expect(s.otherDeviceOpen()).toBe(false);
    if (lateHeartbeat) setTimeout(s.heartbeat, lateHeartbeat);
    await act(() => vi.advanceTimersByTimeAsync(14_000));
    expect(screen.queryByText('saved review')).toBeNull();
    expect(s.otherDeviceOpen()).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(s.liveRecording()).toBe(lateHeartbeat > 0);
    expect(screen.queryByText('saved review') !== null).toBe(lateHeartbeat === 0);
    if (lateHeartbeat) await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(s.liveRecording()).toBe(false);
    expect(screen.getByText('saved review')).toBeTruthy();
    expect(s.holder()).not.toBe(PREDECESSOR);
    expect(s.ops().slice(-3)).toEqual(['open_app_instance', 'release_app_instance', 'handoff_app_instance']);
    expect(s.ops()).not.toContain('close_app_instance');
    expect(s.otherDeviceOpen()).toBe(false);
});

it('Try again during a deferred saved-review recovery preserves the same bounded attempt', async () => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(APP_INSTANCE_OCCUPIED_MESSAGE)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    fireEvent.click(screen.getByText('Try again'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByText('saved review')).toBeNull();
    expect(s.otherDeviceOpen()).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(screen.getByText('saved review')).toBeTruthy();
    expect(s.otherDeviceOpen()).toBe(false);
    expect(sessionStorage.getItem(NOTE)).toBeNull();
});

it('verified same-login refresh preserves bounded saved-review recovery', async () => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => s.authChanged(REFRESHED, AUTH_REFRESH));
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.getByText('saved review')).toBeTruthy();
    expect(s.ops()).toContain('handoff_app_instance');
    expect(s.ops()).not.toContain('close_app_instance');
    expect(s.otherDeviceOpen()).toBe(false);
});

it.each([
    ['other login', { ...OWNER, access_token: fixtureToken('c1000000-0000-4000-8000-000000000002', 2) }],
    ['unreadable identity', { ...OWNER, access_token: 'malformed-fixture' }],
    ['other owner', { ...REFRESHED, user: { id: 'other-owner' } }],
] as const)('refresh with %s does not preserve prior recovery', async (_label, auth) => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => { s.authChanged(auth, AUTH_REFRESH); s.authChanged(OWNER); });
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});

it('Try again cannot extend the deferred recovery deadline', async () => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const continuing = setInterval(s.heartbeat, 5_000);
    for (const wait of [8_000, 8_000, 15_000]) {
        await act(() => vi.advanceTimersByTimeAsync(wait));
        fireEvent.click(screen.getByText('Try again'));
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(screen.queryByText('saved review')).toBeNull();
    }
    clearInterval(continuing);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    fireEvent.click(screen.getByText('Try again'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    const releases = s.ops().filter(op => op === 'release_app_instance').length;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(s.ops().filter(op => op === 'release_app_instance')).toHaveLength(releases);
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});

it('Try again after a login change cannot resume the prior recovery', async () => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => { s.authChanged({ ...OWNER, access_token: 'different-login' }); s.authChanged(OWNER); });
    fireEvent.click(screen.getByText('Try again'));
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(s.ops().filter(op => op === 'release_app_instance')).toHaveLength(1);
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});

it('same-tab control with settled recording release still uses the immediate handoff', async () => {
    vi.useFakeTimers();
    const s = model({ settled: true });
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(s.ops()).toEqual(['open_app_instance', 'release_app_instance', 'handoff_app_instance']);
    expect(screen.getByText('saved review')).toBeTruthy();
});

it('a recording kept fresh across the fixed retry window never moves the slot, even if it settles later', async () => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const continuing = setInterval(s.heartbeat, 5_000);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    clearInterval(continuing);
    const releasesBeforeBound = s.ops().filter(op => op === 'release_app_instance').length;
    expect(releasesBeforeBound).toBeLessThanOrEqual(3);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(s.liveRecording()).toBe(false);
    expect(s.ops().filter(op => op === 'release_app_instance')).toHaveLength(releasesBeforeBound);
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.ops()).not.toContain('close_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});

it.each([
    ['no note', { instance: null }],
    ['a wrong predecessor', { instance: OTHER }],
    ['a different owner note', { noteOwner: 'other-owner' }],
] as const)('another device stays refused with %s', async (_label, options) => {
    vi.useFakeTimers();
    const s = model(options);
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.ops()).not.toContain('close_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});

it.each([
    ['changed login', { ...OWNER, access_token: 'changed-login' }],
    ['different owner', { ...OWNER, user: { id: 'other-owner' } }],
] as const)('an auth change (%s) invalidates the prior departure for the rest of this document', async (_label, auth) => {
    vi.useFakeTimers();
    const s = model();
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => { s.authChanged(auth); s.authChanged(OWNER); });
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(s.ops().filter(op => op === 'release_app_instance')).toHaveLength(1);
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});

it.each(['PGRST202', 'PGRST301'])('a deferred release error (%s) cannot close or hand off the predecessor', async (code) => {
    vi.useFakeTimers();
    let error: Answer['error'] = null;
    const s = model({ releaseError: () => error });
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    error = { code };
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.ops()).not.toContain('close_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});

it('an auth switch away and back while release replies never starts a stale handoff', async () => {
    vi.useFakeTimers();
    const s = model({ onReleased: () => {
        s.authChanged({ ...OWNER, access_token: 'different-login' });
        s.authChanged(OWNER);
    } });
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(s.ops().filter(op => op === 'release_app_instance')).toHaveLength(2);
    expect(s.ops()).not.toContain('handoff_app_instance');
    expect(s.holder()).toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
});


it.each([
    ['before request timeout', 500, 10],
    ['after request timeout', 2_500, 2_100],
] as const)('retired recovery cleans its confirmed successor %s without admitting the document', async (_label, replyDelay, retireAt) => {
    vi.useFakeTimers();
    const s = model({ settled: true, handoffReplyDelay: replyDelay });
    const view = render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(s.ops()).toContain('handoff_app_instance');
    const successor = s.holder();
    expect(successor).not.toBe(PREDECESSOR);
    expect(screen.queryByText('saved review')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(retireAt));
    view.unmount();
    await act(() => vi.advanceTimersByTimeAsync(replyDelay - retireAt + 1));
    expect(s.rpc.mock.calls.filter(([op]) => op === 'close_app_instance')).toEqual([['close_app_instance', { p_instance_id: successor }]]);
    expect(s.holder()).toBe('');
    expect(screen.queryByText('saved review')).toBeNull();
});

it('a timed-out successful reply does not admit or close a still-current retrying instance', async () => {
    vi.useFakeTimers();
    const s = model({ settled: true, handoffReplyDelay: 2_500 });
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(2_501));
    expect(screen.queryByText('saved review')).toBeNull();
    expect(s.ops()).not.toContain('close_app_instance');
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText('saved review')).toBeTruthy();
    expect(s.ops()).not.toContain('close_app_instance');
});

it('a reply after a changed login does not grant review access or close another login', async () => {
    vi.useFakeTimers();
    const s = model({ settled: true, handoffReplyDelay: 500 });
    render(<AccountAppInstance><span>saved review</span></AccountAppInstance>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => s.authChanged({ ...OWNER, access_token: 'different-login' }));
    await act(() => vi.advanceTimersByTimeAsync(501));
    expect(screen.queryByText('saved review')).toBeNull();
    expect(s.ops()).not.toContain('close_app_instance');
});
