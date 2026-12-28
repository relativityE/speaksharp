/**
 * The connection drops in the middle of a take. The recording must keep going, words spoken while offline must be kept, Stop
 * must offer Retry Save instead of losing the take, and once the connection is back Retry Save must store all of it, once.
 * "Stored" means the row in the test client's own session store; the real database's side is proven by the database tests.
 *
 * The e2e app talks to the test-injected client on `window.supabase`, not the network, so `setOffline` alone proves nothing here.
 * This drops every call on that client while the connection is down, and also sends the browser its real offline/online events.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { navigateToRoute, programmaticLoginWithRoutes, simulateTranscription, startRecording, stopRecording } from './helpers';
import { TEST_IDS } from '../constants';

/** What the app logs, on purpose, when a save is dropped. Only these, and only once the connection has been cut. */
const OUTAGE_ERRORS = [/Session completion RPC failed/, /SaveConfirmationUncertainError: SESSION_COMPLETION_FAILED/, /net::ERR_INTERNET_DISCONNECTED/];
const SESSION_STORE = '__SS_E2E_SESSION_DB__';

interface Connection { down: boolean; dropped: Record<string, number>; savedTranscripts: string[] }
type ConnectionWindow = { __connection__: Connection };

async function controlConnection(page: Page) {
    await page.waitForFunction(() => Boolean((window as unknown as { supabase?: unknown }).supabase));
    await page.evaluate(() => {
        type Call = (name: string, args?: Record<string, unknown>) => unknown;
        const w = window as unknown as ConnectionWindow & { supabase: { rpc: Call; from: Call; functions: { invoke: Call } } };
        const state: Connection = { down: false, dropped: {}, savedTranscripts: [] };
        w.__connection__ = state;
        const lost = { data: null, count: null, status: 0, error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' } };
        /** Any query chain on a dropped connection resolves to the same lost answer. */
        const lostChain = (): unknown => new Proxy(() => undefined, {
            get: (_t, key) => (key === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve(lost).then(ok) : lostChain()),
            apply: () => lostChain(),
        });
        const cut = (owner: Record<string, Call>, method: string, answer: () => unknown) => {
            const real = owner[method]!.bind(owner);
            owner[method] = (name, args) => {
                if (state.down) {
                    state.dropped[name] = (state.dropped[name] ?? 0) + 1;
                    return answer();
                }
                if (name === 'complete_session_v2') state.savedTranscripts.push(String(args?.p_final_transcript));
                return real(name, args);
            };
        };
        cut(w.supabase as never, 'rpc', () => Promise.resolve(lost));
        cut(w.supabase as never, 'from', lostChain);
        cut(w.supabase.functions as never, 'invoke', () => Promise.resolve(lost));
    });
    const set = async (down: boolean) => {
        await page.evaluate((d) => { (window as unknown as ConnectionWindow).__connection__.down = d; }, down);
        await page.context().setOffline(down);
    };
    return {
        drop: () => set(true),
        restore: () => set(false),
        dropped: (name: string) => page.evaluate((n) => (window as unknown as ConnectionWindow).__connection__.dropped[n] ?? 0, name),
        savedTranscripts: () => page.evaluate(() => [...(window as unknown as ConnectionWindow).__connection__.savedTranscripts]),
    };
}

test('the connection drops mid-recording: the take keeps going, Stop offers Retry Save, and Retry saves all of it', async ({ page }) => {
    test.setTimeout(120_000);
    // The shared fixture fails on any logged error. Here the outage's own errors are expected, so this replaces that one rule
    // with a narrower one: every other logged error still fails, and uncaught page errors still fail through the fixture.
    let cut = false;
    const unexpected: string[] = [];
    page.removeAllListeners('console');
    page.on('console', (msg) => {
        if (msg.type() === 'error' && !(cut && OUTAGE_ERRORS.some((known) => known.test(msg.text())))) unexpected.push(msg.text());
    });
    await programmaticLoginWithRoutes(page, { userType: 'pro', practicePrivacy: { transcriptSave: true, aiCoaching: false } });
    await navigateToRoute(page, '/session');
    const connection = await controlConnection(page);
    const shell = page.getByTestId('session-shell');
    const recovery = page.getByTestId('session-unresolved-recovery');

    await startRecording(page);
    await simulateTranscription(page, 'we agreed the budget in March', true);
    await expect(page.getByTestId(TEST_IDS.LIVE_TRANSCRIPT)).toContainText('budget', { timeout: 15_000 });

    cut = true;
    await connection.drop();
    // Two missed check-ins (every 5 s): a lost connection is not another device taking over, so nothing stops the take.
    await expect.poll(() => connection.dropped('heartbeat_recording_lease'), { message: 'the take is still checking in, so it was not stopped', timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    await expect(shell, 'still recording while offline').toHaveAttribute('data-session-state', 'during');
    await simulateTranscription(page, 'and hired two engineers', true);
    await expect(page.getByTestId(TEST_IDS.LIVE_TRANSCRIPT), 'words spoken offline are kept').toContainText('engineers');

    await stopRecording(page);
    await expect(recovery, 'the unsaved take is offered back, not lost').toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('session-retry-save')).toBeVisible();
    await expect(page.getByTestId('verdict-practice-again'), 'an unsaved take shows no review').toHaveCount(0);
    expect(await connection.dropped('complete_session_v2'), 'the save was tried and dropped').toBeGreaterThanOrEqual(1);
    expect(await connection.savedTranscripts(), 'nothing was saved while offline').toEqual([]);

    await connection.restore();
    await page.getByTestId('session-retry-save').click();
    await expect(recovery, 'the recovery resolves').toHaveCount(0, { timeout: 30_000 });
    await expect(shell).toHaveAttribute('data-session-state', 'after', { timeout: 15_000 });
    await expect(page.getByTestId('verdict-practice-again')).toBeEnabled({ timeout: 15_000 });
    expect(await connection.savedTranscripts(), 'one save reached the store').toHaveLength(1);
    const stored = await page.evaluate((key) => (JSON.parse(sessionStorage.getItem(key) ?? '{}').sessions ?? [])
        .filter((row: { transcript?: string | null }) => /budget|engineers/.test(row.transcript ?? ''))
        .map((row: { status?: string; transcript: string }) => ({ status: row.status, transcript: row.transcript })), SESSION_STORE) as { status: string; transcript: string }[];
    expect(stored, 'the take is stored once').toHaveLength(1);
    expect(stored[0]!.status).toBe('completed');
    expect(stored[0]!.transcript.match(/budget/g), 'words from before the drop, once').toHaveLength(1);
    expect(stored[0]!.transcript.match(/engineers/g), 'and words from during it, once').toHaveLength(1);
    expect(unexpected, 'no logged error besides the outage itself').toEqual([]);
});
