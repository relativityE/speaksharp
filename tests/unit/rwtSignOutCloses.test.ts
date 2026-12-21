// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { watchSignOutCloses } from '../live/helpers/rwtJourney';

/**
 * J6 (run 50698025460 on d5399fd4): the harness's sign-out left the document the moment the login was cleared, so the app's own
 * two app-instance closes (direct and SDK) were never answered to the page and J6's strict G0 trace stayed incomplete. A person
 * reads the signed-out page before choosing Sign in. The watcher lets this document's closes finish first; it never fails and
 * never hides a close: one that does not finish in its bound is still unanswered in the journey's own strict trace.
 */
type Listener = (request: { url(): string }) => void;
function fakePage() {
    const listeners = new Map<string, Set<Listener>>();
    return {
        on(event: string, fn: Listener) { (listeners.get(event) ?? listeners.set(event, new Set()).get(event)!).add(fn); },
        off(event: string, fn: Listener) { listeners.get(event)?.delete(fn); },
        emit(event: string, request: { url(): string }) { for (const fn of [...(listeners.get(event) ?? [])]) fn(request); },
        count: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    };
}
const req = (path: string) => ({ url: () => `https://project.supabase.co${path}` });
const CLOSE = '/rest/v1/rpc/close_app_instance';
function clock(events: Array<[number, () => void]> = []) {
    let time = 0;
    const pending = [...events].sort((a, b) => a[0] - b[0]);
    return {
        now: () => time,
        pause: async (ms: number) => {
            time += ms;
            while (pending.length && pending[0][0] <= time) pending.shift()![1]();
        },
    };
}

describe('watchSignOutCloses', () => {
    it('waits for this document\'s in-flight closes, then a quiet second, and removes its listeners', async () => {
        const page = fakePage();
        const watch = watchSignOutCloses(page);
        const direct = req(CLOSE);
        const sdk = req(CLOSE);
        page.emit('request', direct);
        const c = clock([[200, () => page.emit('request', sdk)], [300, () => page.emit('requestfinished', direct)], [700, () => page.emit('requestfinished', sdk)]]);
        expect(await watch.settle({ now: c.now, pause: c.pause })).toEqual({ seen: 2, unfinished: 0, settled: true });
        expect(c.now()).toBeGreaterThanOrEqual(1_700);
        expect(c.now()).toBeLessThan(2_000);
        expect(page.count()).toBe(0);
    });

    it('a close that arrives during the quiet second restarts the wait (the SDK close follows the unmount)', async () => {
        const page = fakePage();
        const watch = watchSignOutCloses(page);
        const late = req(CLOSE);
        const c = clock([[600, () => page.emit('request', late)], [900, () => page.emit('requestfailed', late)]]);
        expect(await watch.settle({ now: c.now, pause: c.pause })).toEqual({ seen: 1, unfinished: 0, settled: true });
        expect(c.now()).toBeGreaterThanOrEqual(1_900);
    });

    it('negative control: a close that never finishes is bounded, reported unfinished, and never throws', async () => {
        const page = fakePage();
        const watch = watchSignOutCloses(page);
        page.emit('request', req(CLOSE));
        const c = clock();
        expect(await watch.settle({ now: c.now, pause: c.pause })).toEqual({ seen: 1, unfinished: 1, settled: false });
        expect(c.now()).toBeGreaterThanOrEqual(10_000);
        expect(c.now()).toBeLessThan(10_200);
        expect(page.count()).toBe(0);
    });

    it('negative control: other requests (open, renew, logout, any other path) are not waited for', async () => {
        const page = fakePage();
        const watch = watchSignOutCloses(page);
        for (const p of ['/rest/v1/rpc/open_app_instance', '/rest/v1/rpc/renew_app_instance', '/auth/v1/logout', '/rest/v1/rpc/close_app_instance_x']) page.emit('request', req(p));
        page.emit('request', { url: () => 'not a url' });
        const c = clock();
        expect(await watch.settle({ now: c.now, pause: c.pause })).toEqual({ seen: 0, unfinished: 0, settled: true });
        expect(c.now()).toBeLessThan(1_200);
    });

    it('dispose (the sign-out itself failed) removes every listener at once, without waiting', () => {
        const page = fakePage();
        const watch = watchSignOutCloses(page);
        page.emit('request', req(CLOSE));
        expect(page.count()).toBe(3);
        watch.dispose();
        expect(page.count()).toBe(0);
    });
});
