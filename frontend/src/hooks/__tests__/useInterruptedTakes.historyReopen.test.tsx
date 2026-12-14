import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StrictMode, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getInterruptedTakes, getSessionHistory, settleClosedTabTakes,
    type ClosedTabSettlement, type InterruptedTake,
} from '@/lib/storage';
import type { PracticeSession } from '@/types/session';
import { setMeasuringTake } from '@/utils/takeCheckpoint';
import { useInterruptedTakes } from '../useInterruptedTakes';
import { usePracticeHistory } from '../usePracticeHistory';

/**
 * J5.c, Sam (Dec 13): does History show an outdated Interrupted label, or miss the left take, when it was already
 * open before the replacement take saved?
 *
 * Only one tab per browser may run the app (SingleBrowserInstance), so "already open" means History was visited in
 * this tab earlier and its lists are still in the query cache when the user comes back after saving. The server
 * answers below are the ones the PGlite proof (tests/db/fast-repeat-history-j5c) shows for these paths: a left take
 * is recovered as interrupted by the NEXT take's lease takeover, so the History settle that follows finds nothing to
 * recover; and an exact save of a recovered take clears its interrupted numbers.
 */

const auth = vi.hoisted(() => ({ owner: 'owner-A' as string | null }));
const server = vi.hoisted(() => ({
    completed: [] as Array<{ id: string }>,
    interrupted: [] as Array<{ id: string }>,
    settle: [] as unknown[],
}));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: auth.owner ? { id: auth.owner } : null }) }));
vi.mock('@/lib/storage', () => ({
    getInterruptedTakes: vi.fn(),
    getSessionHistory: vi.fn(),
    settleClosedTabTakes: vi.fn(),
}));

const empty = { saved: [], pending: [], unsaved: [] } satisfies ClosedTabSettlement;
const LEFT = { id: 'take-left' };
const NEXT = { id: 'take-next' };

/** The app's own query defaults (main.tsx). History's lists are cached for five minutes unless refreshed. */
const APP_DEFAULTS = { queries: { staleTime: 5 * 60 * 1000, retry: 2 } };
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

type Lists = { interrupted: string[]; completed: string[] | undefined };
/** Every render History produced, so a wrong state that shows only for a moment is still caught. */
const renders: Lists[] = [];

/** What History renders: the saved list and the Interrupted list, both through the app's own hooks. */
function useHistoryLists(): Lists {
    const interrupted = useInterruptedTakes().takes;
    const { data: completed } = usePracticeHistory();
    const lists = { interrupted: interrupted.map((take) => take.id), completed: completed?.map((take) => take.id) };
    renders.push(lists);
    return lists;
}

function tab() {
    const client = new QueryClient({ defaultOptions: APP_DEFAULTS });
    const wrapper = ({ children }: { children: ReactNode }) => (
        <StrictMode><QueryClientProvider client={client}>{children}</QueryClientProvider></StrictMode>
    );
    return {
        client,
        /** Open the History overview in this tab. */
        openHistory: () => renderHook(useHistoryLists, { wrapper }),
        /**
         * The user records on the Session page (real takes last seconds; a take under 5 s is discarded), then the save
         * lands and the app refreshes the saved list exactly as its Stop path does. Far less than five minutes passes.
         */
        saveLands: () => act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            await client.invalidateQueries({ queryKey: ['sessionHistory'] });
        }),
    };
}

/** History as the user reads it once both lists have answered. */
async function shown(view: ReturnType<ReturnType<typeof tab>['openHistory']>, expected: { completed: string[]; interrupted: string[] }) {
    await waitFor(() => expect(view.result.current.completed).toBeDefined());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(view.result.current).toEqual(expected);
}

/** Every take on the server shows exactly once across History, and a saved take is never labelled Interrupted. */
function onceEach(view: ReturnType<ReturnType<typeof tab>['openHistory']>) {
    const { completed = [], interrupted } = view.result.current;
    const all = [...completed, ...interrupted];
    return {
        duplicated: all.filter((id, i) => all.indexOf(id) !== i),
        savedButInterrupted: interrupted.filter((id) => server.completed.some((take) => take.id === id)),
        missing: [...server.completed, ...server.interrupted].map((take) => take.id).filter((id) => !all.includes(id)),
    };
}

/** Renders since `from` that showed a take twice, or a saved take as Interrupted, even for a moment. */
function wrongAtAnyMoment(from: number) {
    return renders.slice(from).filter(({ completed = [], interrupted }) =>
        interrupted.some((id) => completed.includes(id))
        || interrupted.some((id) => server.completed.some((take) => take.id === id)));
}

beforeEach(() => {
    window.localStorage.clear();
    auth.owner = 'owner-A';
    setMeasuringTake(null);
    server.completed = [];
    server.interrupted = [];
    server.settle = [];
    renders.length = 0;
    vi.mocked(getInterruptedTakes).mockReset()
        .mockImplementation(async () => server.interrupted.map((take) => ({ ...take }) as InterruptedTake));
    vi.mocked(getSessionHistory).mockReset()
        .mockImplementation(async () => server.completed.map((take) => ({ ...take }) as PracticeSession));
    vi.mocked(settleClosedTabTakes).mockReset()
        .mockImplementation(async () => (server.settle.shift() as ClosedTabSettlement | undefined) ?? empty);
});

describe('J5.c History already open when the replacement take saves', () => {
    it('the app caches History lists for five minutes (the window these cases run in)', () => {
        const main = fs.readFileSync(path.join(SRC, 'main.tsx'), 'utf8');
        expect(main).toMatch(/staleTime:\s*5 \* 60 \* 1000/);
    });

    it.each([
        ['its own page may still save it (may_resume)', { reason: 'may_resume', retry_after_ms: 120_000 }],
        ['its lease had not lapsed yet (recording), user left History first', { reason: 'recording', retry_after_ms: 15_000 }],
    ] as const)('the left take is not missed: History visited while %s, next take saved, History reopened', async (_why, pending) => {
        const t = tab();
        // The tab with take A closed mid-recording. A new tab opens History first: A is not recoverable yet.
        server.settle.push({ ...empty, pending: [{ session_id: LEFT.id, ...pending }] });
        const before = t.openHistory();
        await shown(before, { completed: [], interrupted: [] });
        before.unmount();

        // The user records take B at once: B's lease takeover recovers A as interrupted on the server (no settle
        // saw it), and B saves.
        server.interrupted = [LEFT];
        server.completed = [NEXT];
        await t.saveLands();

        // History again, well inside five minutes. Its settle finds nothing left to recover.
        const from = renders.length;
        const after = t.openHistory();
        await shown(after, { completed: [NEXT.id], interrupted: [LEFT.id] });
        expect(onceEach(after)).toEqual({ duplicated: [], savedButInterrupted: [], missing: [] });
        expect(wrongAtAnyMoment(from)).toEqual([]);
        expect(vi.mocked(settleClosedTabTakes)).toHaveBeenCalledTimes(2);
    });

    it('no outdated Interrupted label: a take shown as Interrupted, then saved exactly, leaves the Interrupted list', async () => {
        const t = tab();
        // History shows A as interrupted (recovered from its checkpoint).
        server.interrupted = [LEFT];
        const before = t.openHistory();
        await shown(before, { completed: [], interrupted: [LEFT.id] });
        before.unmount();

        // A's late Retry Save lands exactly: the server completes A and clears its interrupted numbers.
        server.interrupted = [];
        server.completed = [LEFT];
        await t.saveLands();

        const from = renders.length;
        const after = t.openHistory();
        await shown(after, { completed: [LEFT.id], interrupted: [] });
        expect(onceEach(after)).toEqual({ duplicated: [], savedButInterrupted: [], missing: [] });
        // Not even for a moment while the saved list refreshes: no render shows A saved AND Interrupted.
        expect(wrongAtAnyMoment(from)).toEqual([]);
    });

    it('control: History visited only after the save shows both takes once (no earlier visit to go stale)', async () => {
        const t = tab();
        server.interrupted = [LEFT];
        server.completed = [NEXT];
        await t.saveLands();
        const view = t.openHistory();
        await shown(view, { completed: [NEXT.id], interrupted: [LEFT.id] });
        expect(onceEach(view)).toEqual({ duplicated: [], savedButInterrupted: [], missing: [] });
    });
});
