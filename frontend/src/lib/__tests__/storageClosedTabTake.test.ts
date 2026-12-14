/**
 * J5.c: the three client calls behind a closed tab's take. The checkpoint and the settle fail cleanly offline (never a
 * throw into the take or the page), and History reads interrupted takes only: failed rows the server saved from a
 * checkpoint, numbers only, never a transcript column, newest two.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { checkpointSession, exportData, getInterruptedTakes, settleClosedTabTakes } from '../storage';
import { getSupabaseClient } from '../supabaseClient';
import logger from '../logger';

vi.mock('../supabaseClient');

const CKPT = { duration_seconds: 30, total_words: 40, wpm: 80, clarity_score: 90, filler_counts: { um: 1 }, pause_metrics: {} };

/** A query builder that records every call in order and answers with `result`. */
function query(result: unknown) {
    const calls: [string, unknown[]][] = [];
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'not', 'order', 'limit', 'or', 'range']) {
        builder[m] = (...a: unknown[]) => { calls.push([m, a]); return builder; };
    }
    builder.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
    return { builder, calls };
}

const supabase = { rpc: vi.fn(), from: vi.fn() };
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSupabaseClient).mockReturnValue(supabase as unknown as SupabaseClient);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('J5.c client calls', () => {
    it('checkpoint: numbers go to the server; an offline or failed call answers, never throws', async () => {
        supabase.rpc.mockResolvedValueOnce({ data: { success: true }, error: null });
        await expect(checkpointSession('take-1', CKPT)).resolves.toEqual({ success: true });
        expect(supabase.rpc).toHaveBeenCalledWith('checkpoint_session', { p_session_id: 'take-1', p_checkpoint: CKPT });
        supabase.rpc.mockResolvedValueOnce({ data: { success: false, error: 'saving_not_opted_in' }, error: null });
        await expect(checkpointSession('take-1', CKPT)).resolves.toEqual({ success: false, error: 'saving_not_opted_in' });
        supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'x' } });
        await expect(checkpointSession('take-1', CKPT)).resolves.toEqual({ success: false, error: '42501' });
        supabase.rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await expect(checkpointSession('take-1', CKPT)).resolves.toEqual({ success: false, error: 'transport' });
    });

    it('settle: an offline, refused or unknown answer is null (nothing claimed), never a throw', async () => {
        supabase.rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await expect(settleClosedTabTakes()).resolves.toBeNull();
        supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'x' } });
        await expect(settleClosedTabTakes()).resolves.toBeNull();
        // A page the server has not admitted claims nothing (Sam, Dec 8: never displace a still-live tab).
        supabase.rpc.mockResolvedValueOnce({ data: { success: false, error: 'app_instance_not_admitted' }, error: null });
        await expect(settleClosedTabTakes()).resolves.toBeNull();
        supabase.rpc.mockResolvedValueOnce({ data: { success: true, saved: [{ session_id: 's', duration_seconds: 30 }] }, error: null });
        await expect(settleClosedTabTakes(['mine'])).resolves.toEqual({ saved: [{ session_id: 's', duration_seconds: 30 }], pending: [], unsaved: [] });
        expect(supabase.rpc).toHaveBeenLastCalledWith('settle_closed_tab_takes', { p_except: ['mine'] });
        // Why a take waits is passed on as the server said it: the page asks again only about a still-recording one.
        const pending = [{ session_id: 'live', reason: 'recording', retry_after_ms: 9_000 },
            { session_id: 'offline', reason: 'may_resume', retry_after_ms: 3_600_000 }];
        supabase.rpc.mockResolvedValueOnce({ data: { success: true, pending }, error: null });
        await expect(settleClosedTabTakes()).resolves.toEqual({ saved: [], pending, unsaved: [] });
    });

    it('export carries completed takes only: an interrupted take (ended, saved from a checkpoint) never leaves', async () => {
        const q = query({ data: [{ id: 'done' }], error: null });
        supabase.from.mockReturnValueOnce(q.builder);
        await expect(exportData('owner-A')).resolves.toEqual({ sessions: [{ id: 'done' }] });
        expect(supabase.from).toHaveBeenCalledWith('sessions');
        expect(q.calls.filter(([m]) => m === 'eq' || m === 'or')).toEqual([
            ['eq', ['user_id', 'owner-A']],
            ['or', ['status.is.null,status.eq.completed']],
        ]);
        const select = String(q.calls.find(([m]) => m === 'select')?.[1][0] ?? '');
        expect(select).not.toMatch(/interrupted_metrics|take_checkpoint|transcript\b/);
    });

    it('History reads interrupted takes only: never-completed rows the server recovered from a checkpoint, numbers only, newest two', async () => {
        const q = query({ data: [
            { id: 'b', created_at: '2026-12-07T22:00:00Z', interrupted_metrics: CKPT },
            { id: 'a', created_at: '2026-12-07T21:00:00Z', interrupted_metrics: null },
        ], error: null });
        supabase.from.mockReturnValueOnce(q.builder);
        await expect(getInterruptedTakes('owner-A')).resolves.toEqual([{ id: 'b', created_at: '2026-12-07T22:00:00Z', metrics: CKPT }]);
        expect(supabase.from).toHaveBeenCalledWith('sessions');
        expect(q.calls).toEqual([
            ['select', ['id, created_at, interrupted_metrics']],
            ['eq', ['user_id', 'owner-A']],
            ['in', ['status', ['active', 'failed']]],
            ['not', ['interrupted_metrics', 'is', null]],
            ['order', ['created_at', { ascending: false }]],
            ['limit', [2]],
        ]);
    });

    it('History: no owner reads as none; a failed read throws, never an empty list that reads as "no interrupted takes"', async () => {
        await expect(getInterruptedTakes('')).resolves.toEqual([]);
        expect(supabase.from).not.toHaveBeenCalled();
        supabase.from.mockReturnValueOnce(query({ data: null, error: { code: '42703', message: 'column does not exist' } }).builder);
        await expect(getInterruptedTakes('owner-A')).rejects.toThrow('Interrupted takes could not be read');
        supabase.from.mockImplementationOnce(() => { throw new TypeError('Failed to fetch'); });
        await expect(getInterruptedTakes('owner-A')).rejects.toThrow('Failed to fetch');
    });
});
