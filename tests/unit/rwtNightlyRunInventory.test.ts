// @vitest-environment node
// The read-only, run-wide inventory of the pinned 12-12 nightly occurrence (PO 12-15): CLEARED only when every source was read
// completely and counted zero and no surface is left unreadable. Residue is counted, never touched; unknown is never zero.
import fs, { readFileSync } from 'node:fs';
import os from 'node:os';
import path, { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildClaimReceipt } from '../../tools/cloud-test/nightly/nightly-run-inventory-claim.cjs';
import { NIGHTLY_RUN_INVENTORY_TARGET as T, buildPreservedInventoryRecord, buildRunInventoryRecord, runInventoryClears, targetKey } from '../../tools/cloud-test/nightly/nightly-run-inventory-record.cjs';
import { PRESERVED_UNATTRIBUTED_PIN, digestPreservedIds, preservedPinState } from '../../tools/cloud-test/nightly/preserved-unattributed-feedback.cjs';
import {
    RUN_INVENTORY_REQUIRED, RUN_INVENTORY_SOURCES, RUN_INVENTORY_SURFACES, countRunAccounts, runInventoryCoverageGaps, inventoryNightlyRun, readRunInventoryClaim, runInventoryTokenVerdict, runInventoryCredentialVerdict,
    runInventoryReportLine, runInventoryStatus, runInventoryVerdict, spendRunKey, type CountQuery, type RunInventoryAdmin,
} from '../live/helpers/rwtNightlyRunInventory';

const claim = { schema: 'speaksharp-nightly-claim/v1', slot: T.slot, runId: T.runId, attempt: 1, sourceSha: T.sourceSha, servedSha: T.servedSha, policyDigest: 'd'.repeat(64) };
const binding = (runId: string = T.runId) => ({ repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main', runId, runAttempt: '1', role: 'rwt-journey' });
const user = (label: string, runId: string = T.runId, extra: Record<string, unknown> = {}) => ({ id: `id-${label}-${runId}`, email: `rwt-journey-${label}-1797000000000-${runId}@speaksharp.test`, ...extra });
const OTHER = '49170302021';
const ATTEMPTS = `provider_spend_attempts|run_id=${T.runId}-1`;

type Fake = { users?: unknown[][]; listError?: boolean; fences?: unknown; fencesError?: { code?: string }; journal?: unknown; journalError?: { code?: string };
    counts?: Record<string, number | null>; countError?: string[]; writes?: string[]; coaching?: unknown; coachingError?: { code?: string };
    snapshot?: { data: unknown; count: number | null; error: unknown } };
const emptyJournal = { claims: 0, live: 0, unbound: 0, runs: [] };
function fake(o: Fake = {}): RunInventoryAdmin & { calls: string[] } {
    const calls: string[] = [];
    const pages = o.users ?? [[]];
    return {
        calls,
        auth: { admin: { listUsers: async ({ page }: { page: number }) => {
            calls.push(`listUsers:${page}`);
            return o.listError ? { data: null, error: { code: 'boom' } } : { data: { users: (pages[page - 1] ?? []) as never }, error: null };
        } } },
        rpc: (async (fn: string) => {
            calls.push(`rpc:${fn}`);
            if (fn === 'list_unresolved_rwt_feedback_fences_v1') return o.fencesError ? { data: null, error: o.fencesError } : { data: o.fences ?? [], error: null };
            if (fn === 'list_unfinished_account_save_journal_cleanup_runs_v1') return o.journalError ? { data: null, error: o.journalError } : { data: o.journal ?? emptyJournal, error: null };
            throw new Error(`unexpected rpc ${fn}`);
        }) as never,
        from: (table: string) => ({ select: () => {
            // A chainable, awaitable count query. Counts are looked up by `table|filters`, then by table, then zero.
            const filters: string[] = [];
            let snapshot = false;
            const query = {
                eq: (c, v) => { filters.push(`${c}=${v}`); return query; },
                in: (c, v) => { filters.push(`${c}@${v.join(',')}`); return query; },
                like: (c, v) => { filters.push(`${c}~${v}`); return query; },
                is: (c, v) => { filters.push(`${c} is ${v}`); return query; },
                or: (f) => { filters.push(`or(${f})`); return query; },
                order: (c: string) => { filters.push(`order(${c})`); return query; },
                range: (a: number, b: number) => { snapshot = true; filters.push(`range(${a},${b})`); return query; },
                then: (resolve, reject) => {
                    if (snapshot) { calls.push(`snapshot:${table}|${filters.join('&')}`); return Promise.resolve(o.snapshot).then(resolve, reject); }
                    const key = `${table}|${filters.join('&')}`;
                    calls.push(`count:${key}`);
                    const counts = o.counts ?? {};
                    const answer = o.countError?.includes(table) ? { count: null, error: { message: 'x' } }
                        : { count: key in counts ? counts[key] : table in counts ? counts[table] : 0, error: null };
                    return Promise.resolve(answer).then(resolve, reject);
                },
            };
            return query as unknown as CountQuery;
        } }),
    };
}
const run = (o: Fake = {}, extra: Record<string, unknown> = {}) => inventoryNightlyRun({ admin: fake(o), claim, ...extra });

describe('run-wide nightly inventory', () => {
    it('CLEARED only when every source is read and zero; the report builds the bound record', async () => {
        const r = await run({ users: [[user('open-mic', OTHER), { id: 'real', email: 'person@example.org' }]] });
        expect(r.status).toBe('CLEARED');
        expect(r.scanned).toBe(2);
        expect(Object.keys(r.sources)).toEqual([...RUN_INVENTORY_SOURCES]);
        for (const key of RUN_INVENTORY_SOURCES) expect(r.sources[key]).toEqual({ state: 'read', count: 0 });
        const record = buildRunInventoryRecord({ claim, report: r, inventory: { runId: '49300000001', attempt: 1, sha: 'c'.repeat(40) } });
        expect(record).toMatchObject({ outcome: 'cleared', runId: T.runId, evidence: { accounts: 0, fences: 0, journal: 0, trial: 0, spend: 0, feedback: 0 } });
    });

    it('counts every account of the run, whatever its label or domain, by address mark or by server binding', () => {
        const users = [
            user('adverse-mic-model-mic-denied'), user('save-retry-recovery-request-lost'), user('one-instance'), user('feedback-boundary'),
            { id: 'a', email: `rwt-journey-open-mic-1797000000000-${T.runId}@example.com` },            // the fallback domain
            { id: 'b', email: `RWT-Journey-Two-Tab-1797000000000-${T.runId}@Other.Example` },             // case and any domain
            { id: 'c', email: `something-else-${T.runId}@speaksharp.test` },                             // marked, no label
            { id: 'd', email: 'renamed@speaksharp.test', app_metadata: { ct_run: binding() } },           // bound, address changed
            { id: 'e', email: 'half@speaksharp.test', app_metadata: { ct_run: { runId: T.runId } } },     // a partial binding still names the run
            user('open-mic', OTHER), { id: 'f', email: `rwt-journey-open-mic-1797000000000-${T.runId}9@speaksharp.test` },
            { id: 'g', email: `prefix-${T.runId}-suffix@speaksharp.test` }, { id: 'h' }, { id: 'i', email: 7 },
        ];
        const counted = countRunAccounts(users, T.runId);
        expect(counted.count).toBe(9);
        expect(counted.byLabel).toEqual({ 'adverse-mic-model-mic-denied': 1, 'save-retry-recovery-request-lost': 1, 'one-instance': 1,
            'feedback-boundary': 1, 'open-mic': 1, 'two-tab': 1, other: 3 });
    });

    it('RESIDUE names counts and labels only; nothing is written or deleted', async () => {
        const admin = fake({ users: [[user('adverse-mic-model-mic-denied'), user('open-mic', OTHER)]] });
        const r = await inventoryNightlyRun({ admin, claim });
        expect(r.status).toBe('RESIDUE');
        expect(r.sources.accounts).toEqual({ state: 'read', count: 1 });
        expect(r.accountsByLabel).toEqual({ 'adverse-mic-model-mic-denied': 1 });
        const line = runInventoryReportLine(r, { runId: '49500000001', attempt: '1', sha: 'c'.repeat(40) });
        expect(line).not.toMatch(/@|id-adverse|1797000000000/);
        expect(JSON.parse(line.slice('NIGHTLY_RUN_INVENTORY '.length))).toEqual({ schema: 'speaksharp-nightly-run-inventory-receipt/v1',
            spec: 'tests/live/nightly-run-inventory.live.spec.ts', inventory: { runId: '49500000001', attempt: '1', sha: 'c'.repeat(40) }, report: r });
        expect(admin.calls.every((c) => /^(listUsers|rpc:list_|count:)/.test(c))).toBe(true);
        expect(buildRunInventoryRecord({ claim, report: r, inventory: { runId: '49300000001', attempt: 1, sha: 'c'.repeat(40) } })).toBeNull();
    });

    it('negative: a missing account with run-bound residue is RESIDUE, not cleared (review 12-15)', async () => {
        for (const o of [
            { fences: [{ run_key: 'k', state: 'open', binding: binding(), opened_at: 'x' }] },
            { journal: { claims: 2, live: 0, unbound: 0, runs: [{ binding: binding(), claims: 2, recent: 0 }] } },
            { counts: { trial_entitlements: 1 } },
            // An open spend obligation: reserved or unsettled, stored under `<run id>-<attempt>`.
            { counts: { [`${ATTEMPTS}&state@reserved,unsettled`]: 2, [ATTEMPTS]: 2 } },
        ] as Fake[]) {
            const r = await run(o);
            expect(r.sources.accounts).toEqual({ state: 'read', count: 0 });
            expect(r.status).toBe('RESIDUE');
        }
        // Another run's fence, claim or live claim is not this run's residue.
        const r = await run({ fences: [{ run_key: 'k', state: 'open', binding: binding(OTHER), opened_at: 'x' }],
            journal: { claims: 3, live: 2, unbound: 0, runs: [{ binding: binding(OTHER), claims: 1, recent: 0 }] } });
        expect(r.status).toBe('CLEARED');
    });

    it('negative: an incomplete or failed listing is UNREADABLE, never zero (review 12-15)', async () => {
        const full = Array.from({ length: 2 }, (_, i) => ({ id: `u${i}`, email: `u${i}@example.org` }));
        const capped = await run({ users: [full, full] }, { perPage: 2, maxPages: 2 });
        expect(capped.status).toBe('UNREADABLE');
        expect(capped.sources.accounts).toEqual({ state: 'unreadable', reason: 'listing_incomplete' });
        expect((await run({ listError: true })).sources.accounts).toEqual({ state: 'unreadable', reason: 'listing_error' });
        expect((await run({ users: [[null]] })).sources.accounts).toEqual({ state: 'unreadable', reason: 'listing_error' });
        // The last page is short: complete.
        expect((await run({ users: [full, [full[0]]] }, { perPage: 2, maxPages: 2 })).status).toBe('CLEARED');
    });

    it('every other unreadable source is UNREADABLE with a literal reason, and all sources are still attempted', async () => {
        const cases: Array<[Fake, string, string]> = [
            [{ fencesError: { code: 'PGRST202' } }, 'fences', 'fences_absent'], [{ fencesError: { code: '42501' } }, 'fences', 'fences_error'],
            [{ fences: {} }, 'fences', 'fence_shape'], [{ fences: [{ binding: {} }] }, 'fences', 'fence_binding'],
            [{ fences: [{ binding: { ...binding(), extra: 'x' } }] }, 'fences', 'fence_binding'],
            [{ journalError: { code: 'PGRST202' } }, 'journal', 'journal_absent'], [{ journalError: { code: '54000' } }, 'journal', 'journal_incomplete'],
            [{ journalError: { code: 'XX000' } }, 'journal', 'journal_error'], [{ journal: { claims: 1, live: 0, unbound: 0, runs: [] } }, 'journal', 'journal_incomplete'],
            [{ journal: { claims: 1, live: 0, unbound: 0, runs: [{ binding: {}, claims: 1, recent: 0 }] } }, 'journal', 'journal_binding'],
            [{ journal: { claims: 1, live: 0, unbound: 1, runs: [] } }, 'journal', 'journal_unbound'],
            [{ countError: ['trial_entitlements'] }, 'trial', 'trial_error'], [{ counts: { trial_entitlements: null } }, 'trial', 'trial_error'],
            [{ counts: { trial_entitlements: -1 } }, 'trial', 'trial_error'],
            [{ countError: ['provider_spend_attempts'] }, 'spend', 'spend_error'], [{ countError: ['provider_spend_grant_runs'] }, 'spend', 'spend_error'],
            // An attempt in a state this reader does not know: open + settled no longer equals all, so it is not zero.
            [{ counts: { [ATTEMPTS]: 1 } }, 'spend', 'spend_error'],
            // An ownerless report carrying a synthetic journey text can no longer be tied to a run: unknown, never zero.
            [{ counts: { user_issue_reports: 1 } }, 'feedback', 'feedback_unattributed'], [{ countError: ['user_issue_reports'] }, 'feedback', 'feedback_error'],
            // The fallback ledger names no run: an open row there is unattributable, so spend is unreadable (review, 12-15).
            [{ counts: { coaching_fallback_attempts: 1 } }, 'spend', 'spend_unattributed_open'], [{ countError: ['coaching_fallback_attempts'] }, 'spend', 'spend_error'],
        ];
        for (const [o, source, reason] of cases) {
            const admin = fake(o);
            const r = await inventoryNightlyRun({ admin, claim });
            expect(r.status).toBe('UNREADABLE');
            expect(r.sources[source as 'fences']).toEqual({ state: 'unreadable', reason });
            expect(admin.calls.some((c) => c.startsWith('count:trial_entitlements'))).toBe(true);
            expect(buildRunInventoryRecord({ claim, report: r, inventory: { runId: '49300000001', attempt: 1, sha: 'c'.repeat(40) } })).toBeNull();
        }
        const noRpc = fake(); delete (noRpc as { rpc?: unknown }).rpc;
        expect((await inventoryNightlyRun({ admin: noRpc, claim })).status).toBe('UNREADABLE');
    });

    it('a surface with no read path that a leg could have written holds the result UNREADABLE; not-reachable does not', async () => {
        const held = await run({}, { surfaces: [...RUN_INVENTORY_SURFACES, { table: 'x_fences', class: 'unreadable', why: 'a leg could write it and nothing can count it' }] });
        expect(held.status).toBe('UNREADABLE');
        expect(held.unreadableSurfaces).toEqual(['x_fences']);
        const byClass = (c: string) => RUN_INVENTORY_SURFACES.filter((s) => s.class === c).map((s) => s.table);
        expect(byClass('intentional')).toEqual(['account_coaching_local_fences', 'account_coaching_fences', 'account_coaching_expiry_fences',
            'run_owned_start_recovery_targets']);
        expect(byClass('source')).toEqual(['rwt_feedback_fences', 'account_save_journal_cleanup_claims', 'trial_entitlements', 'provider_spend_attempts',
            'provider_spend_grant_runs', 'coaching_fallback_attempts', 'user_issue_reports']);
        expect(byClass('covered')).toEqual(['account_save_obligations']);
        // No role can read account_closure_attempts and no counted source does: it stands on its writer chain, never as covered.
        expect(byClass('not-reachable')).toContain('account_closure_attempts');
        // The superseded-completion history is written only by the owner recovery functions and the completion chain.
        expect(byClass('not-reachable')).toEqual(expect.arrayContaining(['account_completion_superseded_executions', 'account_completion_superseded_stages', 'account_completion_retired_coverage']));
        expect(byClass('not-reachable')).toHaveLength(20);
        // File storage sits outside the public schema: it is classified on its write path, not skipped.
        expect(byClass('not-reachable')).toContain('storage.objects');
        expect([byClass('cascade').length, byClass('global').length]).toEqual([36, 15]);
        expect(byClass('cascade')).toContain('trial_expiry_save_admissions');
        expect(runInventoryCoverageGaps(RUN_INVENTORY_SURFACES.filter((s) => s.table !== 'trial_expiry_save_admissions'))).toEqual(['trial_expiry_save_admissions']);
        expect(byClass('out-of-scope')).toEqual(['posthog']);
        expect(byClass('unreadable')).toEqual([]);
        expect(runInventoryCoverageGaps(RUN_INVENTORY_SURFACES)).toEqual([]);
        const r = await inventoryNightlyRun({ admin: fake(), claim });
        expect(r.status).toBe('CLEARED');
        expect(r.unreadableSurfaces).toEqual([]);
    });

    it('the recovery receipt ledger is classified, never read and never counted; wrong or missing registry evidence holds the result', async () => {
        const LEDGER = 'run_owned_start_recovery_targets';
        const entry = RUN_INVENTORY_SURFACES.find((s) => s.table === LEDGER);
        expect(entry?.class).toBe('intentional');
        const admin = fake();
        const r = await inventoryNightlyRun({ admin, claim });
        expect(r.status).toBe('CLEARED');
        // Never read: no query or function call names the ledger, and no source reports a count for it (not a zero).
        expect(admin.calls.filter((c) => c.includes(LEDGER) || c.includes('run_owned_start_recovery'))).toEqual([]);
        expect(JSON.stringify(r)).not.toContain(LEDGER);
        const without = RUN_INVENTORY_SURFACES.filter((s) => s.table !== LEDGER);
        const swap = (patch: Record<string, unknown>) => RUN_INVENTORY_SURFACES.map((s) => (s.table === LEDGER ? { ...s, ...patch } : s));
        for (const surfaces of [without, swap({ class: 'unreadable' }), swap({ class: 'receipt' }), swap({ class: 'cascade', why: undefined }),
            swap({ why: 'protected ledger' }), [...RUN_INVENTORY_SURFACES, entry]]) {
            const held = await inventoryNightlyRun({ admin: fake(), claim, surfaces });
            expect(held.status).toBe('UNREADABLE');
            expect(held.unreadableSurfaces).toEqual([LEDGER]);
            expect(runInventoryVerdict(held).ok).toBe(false);
        }
    });

    it('reads nothing unless the claim is exactly the pinned occurrence', async () => {
        for (const c of [null, { ...claim, runId: OTHER }, { ...claim, attempt: 2 }, { ...claim, sourceSha: 'a'.repeat(40) }, { ...claim, servedSha: 'b'.repeat(40) },
            { ...claim, slot: '2026-12-13T03:00:00Z' }]) {
            const admin = fake();
            const r = await inventoryNightlyRun({ admin, claim: c });
            expect(r.status).toBe('HOLD_CLAIM_MISMATCH');
            expect(admin.calls).toEqual([]);
        }
    });

    it('the status rule is total: a missing, negative or fractional count is never zero', () => {
        const zero = Object.fromEntries(RUN_INVENTORY_SOURCES.map((k) => [k, { state: 'read', count: 0 }])) as never;
        expect(runInventoryStatus(zero, [])).toBe('CLEARED');
        for (const key of RUN_INVENTORY_SOURCES) {
            for (const bad of [undefined, { state: 'read', count: -1 }, { state: 'read', count: 0.5 }, { state: 'read' }, { state: 'unreadable', reason: 'trial_error' }]) {
                expect(runInventoryStatus({ ...(zero as object), [key]: bad } as never, [])).toBe('UNREADABLE');
            }
            expect(runInventoryStatus({ ...(zero as object), [key]: { state: 'read', count: 2 } } as never, [])).toBe('RESIDUE');
        }
    });

    it('the run passes only on CLEARED; residue, unreadable, a hold or a forged status fail it', async () => {
        expect(runInventoryVerdict(await run()).ok).toBe(true);
        const residue = await run({ counts: { trial_entitlements: 1 } });
        expect(runInventoryVerdict(residue)).toEqual({ ok: false, message: expect.stringContaining('NOT CLEARED (RESIDUE)') });
        expect(runInventoryVerdict(await run({ listError: true })).message).toContain('NOT CLEARED (UNREADABLE)');
        expect(runInventoryVerdict(await inventoryNightlyRun({ admin: fake(), claim: null })).message).toContain('HOLD_CLAIM_MISMATCH');
        // A report that says CLEARED over non-zero or unreadable evidence is not cleared.
        expect(runInventoryVerdict({ ...residue, status: 'CLEARED' }).ok).toBe(false);
        expect(runInventoryVerdict({ ...(await run()), unreadableSurfaces: ['x'] }).ok).toBe(false);
        expect(runInventoryVerdict({ ...(await run()), unreadableSurfaces: undefined } as never).ok).toBe(false);
        expect(runInventoryVerdict({ status: 'PASS' } as never)).toEqual({ ok: false, message: expect.stringContaining('NOT CLEARED (UNREADABLE)') });
    });

    it('missing credentials fail the run; they never skip it', () => {
        expect(runInventoryCredentialVerdict({ hasUrl: true, hasServiceRole: true }).ok).toBe(true);
        for (const p of [{ hasUrl: false, hasServiceRole: true }, { hasUrl: true, hasServiceRole: false }, { hasUrl: 'yes', hasServiceRole: true }]) {
            expect(runInventoryCredentialVerdict(p as never)).toEqual({ ok: false, message: expect.stringContaining('NOT INVENTORIED') });
        }
    });

    it('the inventory process must hold no GitHub token: any of the four names set is a refusal, by name only', () => {
        expect(runInventoryTokenVerdict({ SUPABASE_URL: 'u', SUPABASE_SERVICE_ROLE_KEY: 'k', GITHUB_SHA: 'c'.repeat(40), GITHUB_TOKEN: '' })).toEqual({ ok: true });
        for (const name of ['GITHUB_TOKEN', 'GH_TOKEN', 'MODEL_COMPARISON_GITHUB_TOKEN', 'INVENTORY_CLAIM_GITHUB_TOKEN']) {
            const verdict = runInventoryTokenVerdict({ [name]: 'value-never-shown' });
            expect(verdict).toEqual({ ok: false, reason: 'github_token_present' });
            expect(JSON.stringify(verdict)).not.toContain('value-never-shown');
        }
    });

    it('the claim comes only from this run\'s own preflight receipt: another run, attempt or commit, a missing file or another occurrence is no claim', () => {
        const run = { runId: '49500000001', attempt: '1', sha: 'c'.repeat(40) };
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-claim-'));
        const file = path.join(dir, 'claim.json');
        fs.writeFileSync(file, JSON.stringify(buildClaimReceipt({ claim, run })));
        expect(readRunInventoryClaim(file, run)).toEqual({ ok: true, claim });
        expect(readRunInventoryClaim(file, { ...run, runId: '49500000002' })).toEqual({ ok: false, reason: 'claim_receipt_unbound' });
        expect(readRunInventoryClaim(file, { ...run, attempt: '2' })).toEqual({ ok: false, reason: 'claim_receipt_unbound' });
        expect(readRunInventoryClaim(file, { ...run, sha: 'd'.repeat(40) })).toEqual({ ok: false, reason: 'claim_receipt_unbound' });
        // No file, an unset path or a directory reads as missing, never as a claim and never a throw.
        for (const missing of ['', path.join(dir, 'absent.json'), dir]) expect(readRunInventoryClaim(missing, run)).toEqual({ ok: false, reason: 'claim_receipt_missing' });
        fs.writeFileSync(file, JSON.stringify({ schema: 'speaksharp-nightly-run-inventory-claim/v1', run, claim: { ...claim, runId: '1' } }));
        expect(readRunInventoryClaim(file, run)).toEqual({ ok: false, reason: 'claim_mismatch' });
        fs.writeFileSync(file, '{');
        expect(readRunInventoryClaim(file, run)).toEqual({ ok: false, reason: 'claim_receipt_shape' });
    });

    it('the entry point and helper can only read: no delete, repair, GitHub write or acknowledgement', () => {
        const spec = readFileSync(resolve(__dirname, '../live/nightly-run-inventory.live.spec.ts'), 'utf8');
        const helper = readFileSync(resolve(__dirname, '../live/helpers/rwtNightlyRunInventory.ts'), 'utf8');
        for (const source of [spec, helper]) {
            expect(source).not.toMatch(/deleteUser|cleanupRunOwnedAccount|\.delete\(|\.insert\(|\.update\(|\.upsert\(|writeRunInventoryRecord|GITHUB_TOKEN|GH_TOKEN|method: 'P(OST|ATCH|UT)'/);
            expect(source).not.toMatch(/RWT_WRITES_ACK|recoveryDeleteAck|test\.skip/);
        }
        expect(helper).not.toMatch(/process\.env/);
        // Only the two listing functions and head-only exact counts are called.
        expect([...helper.matchAll(/rpc\(([A-Z_]+|'[a-z_0-9]+')/g)].map((m) => m[1])).toEqual(['FENCES_FN']);
        // Five head-only counts, plus exactly one bounded id snapshot: the pinned preserved-feedback read (default off).
        expect([...helper.matchAll(/\.select\('[a-z_]+', (\{[^}]+\})\)/g)].map((m) => m[1]).sort())
            .toEqual([...Array(5).fill("{ count: 'exact', head: true }"), "{ count: 'exact' }"].sort());
        expect(helper).toContain(".select('id', { count: 'exact' }).is('user_id', null).or(marked)\n                .order('id', { ascending: true }).range(0, PRESERVED_SNAPSHOT_BOUND - 1)");
    });

    it('spend is read under the stored <run id>-<attempt> key; settled history is reported, never residue', async () => {
        expect(spendRunKey(T.runId, 1)).toBe(`${T.runId}-1`);
        const admin = fake({ counts: { [`${ATTEMPTS}&state=settled`]: 3, [ATTEMPTS]: 3, [`provider_spend_grant_runs|run_id=${T.runId}-1`]: 1 } });
        const r = await inventoryNightlyRun({ admin, claim });
        expect(r.status).toBe('CLEARED');
        expect(r.sources.spend).toEqual({ state: 'read', count: 0 });
        expect(r.history).toEqual({ spendSettled: 3, spendBindings: 1 });
        // Never the bare run id: the ledger's CHECK requires the attempt suffix, so that filter could only ever read zero.
        const spendCalls = admin.calls.filter((c) => c.startsWith('count:provider_spend'));
        expect(spendCalls).toHaveLength(4);
        expect(admin.calls).toContain('count:coaching_fallback_attempts|state@reserved,unsettled');
        expect(spendCalls.every((c) => c.includes(`run_id=${T.runId}-1`))).toBe(true);
        expect((await run({ countError: ['provider_spend_grant_runs'] })).history).toEqual({ spendSettled: null, spendBindings: null });
    });

    it('feedback counts only ownerless reports with a synthetic journey text; a real user\'s retained report is never read as residue', async () => {
        const admin = fake();
        expect((await inventoryNightlyRun({ admin, claim })).sources.feedback).toEqual({ state: 'read', count: 0 });
        expect(admin.calls).toContain('count:user_issue_reports|user_id is null&or(description.like.Automated RWT feedback*,description.like.RWT automated journey check*,description.like.Synthetic J8 review:*)');
    });

    it('negative: with every counted source at zero, a missing, repeated or unverified surface still holds the result UNREADABLE', async () => {
        const without = (t: string) => RUN_INVENTORY_SURFACES.filter((s) => s.table !== t);
        const swap = (t: string, patch: Record<string, unknown>) => RUN_INVENTORY_SURFACES.map((s) => (s.table === t ? { ...s, ...patch } : s));
        const cases: Array<[unknown, string[]]> = [
            [without('account_closure_attempts'), ['account_closure_attempts']],                     // omitted from the list
            [without('posthog'), ['posthog']],
            [without('storage.objects'), ['storage.objects']],                                       // outside the public schema
            [swap('account_closure_attempts', { class: 'unreadable' }), ['account_closure_attempts']],
            [swap('guided_waitlist', { class: 'zero' }), ['guided_waitlist']],                       // a class that is not one
            [swap('sessions', { why: 'trust me' }), ['sessions']],                                   // no evidence
            [swap('sessions', { why: undefined }), ['sessions']],
            [[...RUN_INVENTORY_SURFACES, RUN_INVENTORY_SURFACES[0]], [RUN_INVENTORY_SURFACES[0].table]], // listed twice
            [[...RUN_INVENTORY_SURFACES, null], ['invalid']],
        ];
        for (const [surfaces, gaps] of cases) {
            const r = await inventoryNightlyRun({ admin: fake(), claim, surfaces });
            expect(Object.values(r.sources).every((x) => x.state === 'read' && x.count === 0)).toBe(true);
            expect(r.status).toBe('UNREADABLE');
            expect(r.unreadableSurfaces).toEqual(gaps);
            expect(runInventoryVerdict(r).ok).toBe(false);
        }
        // No manifest at all, an empty one or a non-list is every required surface unverified, never CLEARED.
        for (const surfaces of [[], undefined, null, 'all', {}]) {
            const r = await inventoryNightlyRun({ admin: fake(), claim, surfaces });
            expect(r.status).toBe('UNREADABLE');
            expect(r.unreadableSurfaces).toHaveLength(RUN_INVENTORY_REQUIRED.length);
        }
    });

    it('the required surfaces are exactly the tables the migrations create (renames and drops applied), plus file storage and telemetry', () => {
        const dir = path.join(process.cwd(), 'backend/supabase/migrations');
        const name = String.raw`(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?(?:public\.)?"?([a-z_0-9]+)"?`;
        const tables = new Set<string>();
        for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
            const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
            const events: Array<[number, () => void]> = [];
            for (const m of sql.matchAll(new RegExp(String.raw`create\s+table\s+${name}`, 'gi'))) events.push([m.index, () => tables.add(m[1])]);
            for (const m of sql.matchAll(new RegExp(String.raw`drop\s+table\s+${name}`, 'gi'))) events.push([m.index, () => tables.delete(m[1])]);
            for (const m of sql.matchAll(new RegExp(String.raw`alter\s+table\s+${name}\s+rename\s+to\s+"?([a-z_0-9]+)"?`, 'gi')))
                events.push([m.index, () => { if (tables.delete(m[1])) tables.add(m[2]); }]);
            for (const [, apply] of events.sort((a, b) => a[0] - b[0])) apply();
        }
        expect(tables.size).toBeGreaterThan(70);
        expect([...RUN_INVENTORY_REQUIRED].sort()).toEqual([...tables, 'posthog', 'storage.objects'].sort());
    });

    describe('preserved-33 (Sam, 12-16): default off, exact set only, never zero, never cleared', () => {
        const ids = Array.from({ length: 33 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
        const pin = { slot: T.slot, runId: T.runId, attempt: 1, count: 33, digest: digestPreservedIds(ids) };
        const snapshot = (rows: string[], count = rows.length) => ({ data: rows.map((id) => ({ id })), count, error: null });
        const unattributed = { counts: { user_issue_reports: 33 } };

        it('the shipped pin is disabled: 33 ownerless synthetic reports stay unreadable, exactly as before', async () => {
            expect(preservedPinState(PRESERVED_UNATTRIBUTED_PIN)).toBe('disabled');
            const r = await run({ ...unattributed, snapshot: snapshot(ids) });
            expect(r.sources.feedback).toEqual({ state: 'unreadable', reason: 'feedback_unattributed' });
            expect(r.status).toBe('UNREADABLE');
        });

        it('an active pin for this run reads ONE bounded snapshot and reports PRESERVED_UNATTRIBUTED, which never passes', async () => {
            const admin = fake({ ...unattributed, snapshot: snapshot([...ids].reverse()) });
            const r = await inventoryNightlyRun({ admin, claim, preservedPin: pin });
            expect(r.sources.feedback).toEqual({ state: 'preserved', unresolved: 33, digest: pin.digest });
            expect(r.status).toBe('PRESERVED_UNATTRIBUTED');
            expect(admin.calls.filter((c) => c.startsWith('snapshot:'))).toEqual([expect.stringContaining('user_issue_reports|user_id is null&or(')]);
            expect(admin.calls.filter((c) => c.startsWith('snapshot:'))[0]).toContain('order(id)&range(0,199)');
            expect(runInventoryVerdict(r).ok).toBe(false);
            expect(buildRunInventoryRecord({ claim, report: r, inventory: { runId: '49300000001', attempt: 1, sha: 'c'.repeat(40) } })).toBeNull();
            const record = buildPreservedInventoryRecord({ claim, report: r, inventory: { runId: '49300000001', attempt: 1, sha: 'c'.repeat(40) }, pin });
            expect(record).toMatchObject({ outcome: 'preserved_unattributed', evidence: { feedback: { preserved: 33, digest: pin.digest } } });
            expect(runInventoryClears(record, claim, T.slot.slice(0, 10), T, targetKey(T))).toBe(false);
        });

        it('drift, error, a malformed pin or another source left behind never reports PRESERVED or zero', async () => {
            const cases: Array<[string, Fake, unknown, string]> = [
                ['34 rows', { snapshot: snapshot([...ids, '00000000-0000-4000-8000-999999999999']) }, pin, 'feedback_set_drift'],
                ['32 rows', { snapshot: snapshot(ids.slice(1)) }, pin, 'feedback_set_drift'],
                ['zero rows', { snapshot: snapshot([]) }, pin, 'feedback_set_drift'],
                ['count differs', { snapshot: snapshot(ids, 34) }, pin, 'feedback_read_drift'],
                ['read error', { snapshot: { data: null, count: null, error: { code: '42501' } } }, pin, 'feedback_error'],
                ['malformed pin', { snapshot: snapshot(ids) }, { ...pin, extra: 1 }, 'feedback_malformed'],
                // Review 12-16: a null digest on any tuple but the fixed one is malformed, not disabled.
                ['malformed null-digest pin', { ...unattributed, snapshot: snapshot(ids) }, { ...PRESERVED_UNATTRIBUTED_PIN, count: 34 }, 'feedback_malformed'],
                ['pin for another run, this target', { ...unattributed, snapshot: snapshot(ids) }, { ...pin, runId: OTHER }, 'feedback_malformed'],
            ];
            for (const [name, o, p, reason] of cases) {
                const r = await inventoryNightlyRun({ admin: fake(o), claim, preservedPin: p });
                expect({ name, feedback: r.sources.feedback, status: r.status })
                    .toEqual({ name, feedback: { state: 'unreadable', reason }, status: 'UNREADABLE' });
            }
            const residue = await inventoryNightlyRun({ admin: fake({ snapshot: snapshot(ids), users: [[user('open-mic')]] }), claim, preservedPin: pin });
            expect(residue.status).toBe('RESIDUE');
        });

        it('wrong-target replay: under another run the fixed active pin is not used, and the run-wide count applies', async () => {
            const target = { ...T, runId: OTHER };
            const admin = fake({ ...unattributed, snapshot: snapshot(ids) });
            const r = await inventoryNightlyRun({ admin, claim: { ...claim, runId: OTHER }, target, preservedPin: pin });
            expect(r.sources.feedback).toEqual({ state: 'unreadable', reason: 'feedback_unattributed' });
            expect(r.status).toBe('UNREADABLE');
            expect(admin.calls.filter((c) => c.startsWith('snapshot:'))).toEqual([]);
        });

        it('coordinated wrong-pin and wrong-target replay: a pin and a target moved to another run together are still refused', async () => {
            const target = { ...T, runId: OTHER };
            const moved = { ...pin, runId: OTHER };
            const admin = fake({ ...unattributed, snapshot: snapshot(ids) });
            const r = await inventoryNightlyRun({ admin, claim: { ...claim, runId: OTHER }, target, preservedPin: moved });
            expect(r.sources.feedback).toEqual({ state: 'unreadable', reason: 'feedback_malformed' });
            expect(r.status).toBe('UNREADABLE');
            expect(admin.calls.filter((c) => c.startsWith('snapshot:'))).toEqual([]);
            expect(buildPreservedInventoryRecord({ claim: { ...claim, runId: OTHER }, report: { ...r, status: 'PRESERVED_UNATTRIBUTED',
                sources: { ...r.sources, feedback: { state: 'preserved', unresolved: 33, digest: pin.digest } } },
                inventory: { runId: '49300000001', attempt: 1, sha: 'c'.repeat(40) }, target, pin: moved })).toBeNull();
        });
    });
});
