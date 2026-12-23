// @vitest-environment node
/**
 * J1.f / J7.d disposable deletion grant (tests/billing/user-journey/accountDeletionLocalStack.mjs): the grant the billing local stack
 * seeds is accepted by the REAL runtime bindings on the CLI stack target, refused anywhere else, and its seed matches the
 * attestation RPC's closed shape and the bindings' scope. The seed only PROPOSES (never writes the completion configuration or
 * coverage); the served worker's own activation route confirms. The SQL itself runs on the real chain in
 * tests/unit/accountDeletionCoverage.test.ts (PGlite) and tests/db/account-closure-admission-realpg.test.mjs (native PG17).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CLOSURE_SCHEMA_SHA256, COMPLETION_SCHEMA_SHA256, DRAIN_EVIDENCE, DRAIN_OPERATOR, GRANT_WINDOW_MS, LOCAL_TARGET, activationUrl, buildDeletionGrant,
    closurePhaseSql, confirmActivation, envFileLines, liveCompletionSql, localDbUrl, proposedActivationId, retainedDataSql }
    from '../billing/user-journey/accountDeletionLocalStack.mjs';
import { createHash } from 'node:crypto';
import { ACCOUNT_CLOSURE_RUNTIME_SCHEMA_SHA256, verifyAccountClosureRuntimeBinding }
    from '../../backend/supabase/functions/_shared/accountClosureRuntimeBinding';
import { ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, readAccountClosureCompletionRuntimeBinding }
    from '../../backend/supabase/functions/_shared/accountClosureCompletionRuntimeBinding';

const PROJECT = 'billing-local-stack-45355779902-1';
const COMMIT = 'f'.repeat(40);
const NOW = Date.parse('2026-11-24T08:00:00Z');
const REF = '45355779902-1';
const CHALLENGE = '9'.repeat(64);
const grant = () => buildDeletionGrant({ projectId: PROJECT, candidateSha: COMMIT, releaseRef: REF, now: NOW,
    ids: { attestationId: '11111111-2222-4333-8444-555555555555', worker: 'w1', challenge: CHALLENGE } });
const envFor = (g: ReturnType<typeof grant>, target = LOCAL_TARGET) => (k: string) => (k === 'SUPABASE_URL' ? target : g.env[k as keyof typeof g.env]);
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('disposable deletion grant for the billing local stack', () => {
    it('pins the same schema digests as the two runtime bindings', () => {
        expect(CLOSURE_SCHEMA_SHA256).toBe(ACCOUNT_CLOSURE_RUNTIME_SCHEMA_SHA256);
        expect(COMPLETION_SCHEMA_SHA256).toBe(ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256);
    });
    it('the closure binding accepts it on http://kong:8000, as disposable, for exactly this attestation', () => {
        const g = grant();
        const bound = verifyAccountClosureRuntimeBinding(g.env.ACCOUNT_CLOSURE_RUNTIME_BINDING, LOCAL_TARGET, g.env.DENO_DEPLOYMENT_ID);
        expect(bound.target).toEqual({ projectId: PROJECT, environment: 'disposable', url: LOCAL_TARGET });
        expect(bound.scope).toMatchObject({ attestationId: g.attestationId, generation: '0', bindingDigest: g.record.bindingDigest,
            context: { candidateSha: COMMIT, configDigest: g.record.configDigest, migrationDigest: g.record.migrationDigest, projectId: PROJECT, environment: 'disposable' } });
    });
    it('the completion binding accepts it on http://kong:8000 with the scope digest the seed proposes', async () => {
        const g = grant();
        expect(await readAccountClosureCompletionRuntimeBinding(envFor(g))).toEqual({ projectId: PROJECT, environment: 'disposable',
            url: LOCAL_TARGET, scopeDigest: g.completionScopeDigest });
        expect(g.seedSql).toContain(`propose_account_completion_activation_v1('${REF}', '${g.completionScopeDigest}', '${g.challengeHash}'`);
    });
    it('neither binding accepts it on the real hosted project, another local port, or under another worker', async () => {
        const g = grant();
        // The real project's hosted URL (its ref is never the disposable stack's name), another port, and loopback it was not built for.
        for (const target of ['https://abcdefghijklmnopqrst.supabase.co', 'http://kong:8001']) {
            expect(() => verifyAccountClosureRuntimeBinding(g.env.ACCOUNT_CLOSURE_RUNTIME_BINDING, target, g.env.DENO_DEPLOYMENT_ID)).toThrow();
        }
        for (const target of ['https://abcdefghijklmnopqrst.supabase.co', `https://${PROJECT}.supabase.co`, 'http://kong:8001', 'http://127.0.0.1:54321']) {
            await expect(readAccountClosureCompletionRuntimeBinding(envFor(g, target))).rejects.toThrow();
        }
        expect(() => verifyAccountClosureRuntimeBinding(g.env.ACCOUNT_CLOSURE_RUNTIME_BINDING, LOCAL_TARGET, `${PROJECT}_other`)).toThrow();
    });
    it('the seed matches the attestation RPC: 15-key record, 6-key OFFLINE_VALID validation, payments off, within its 15-minute window', () => {
        const g = grant();
        const rpc = readFileSync('backend/supabase/migrations/20261016090000_account_closure_drain_persistence.sql', 'utf8');
        const recordKeys = /p_record \?& ARRAY\[([^\]]+)\]/.exec(rpc)![1].replace(/\s+/g, '').split(',').map((k) => k.replace(/'/g, '')).sort();
        expect(Object.keys(g.record).sort()).toEqual(recordKeys);
        const validationKeys = /p_validation \?& ARRAY\[([^\]]+)\]/.exec(rpc)![1].replace(/\s+/g, '').split(',').map((k) => k.replace(/'/g, '')).sort();
        expect(Object.keys(g.validation).sort()).toEqual(validationKeys);
        expect(g.validation).toMatchObject({ validation: 'OFFLINE_VALID', activationAuthorized: false, bindingDigest: g.record.bindingDigest,
            evidenceDigest: g.record.evidenceDigest });
        expect(g.record.payments).toEqual({ frontendEnabled: false, backendEnabled: false });
        expect(Date.parse(g.record.expiresAt) - Date.parse(g.record.createdAt)).toBeLessThan(15 * 60_000);
        expect(Date.parse(g.record.expiresAt)).toBe(NOW + GRANT_WINDOW_MS);
    });
    it('the seed records, then marks the SIMULATED drain against, then PROPOSES exactly this grant, in one transaction', () => {
        const g = grant(); const sql = g.seedSql;
        const order = ['BEGIN;', `record_account_closure_drain_attestation('${g.attestationId}'::uuid, 0,`, `-- ${DRAIN_EVIDENCE}`,
            `evidence_reference='${g.attestationId}'::uuid`, `propose_account_completion_activation_v1('${REF}'`, "IS DISTINCT FROM 'proposed' THEN RAISE EXCEPTION",
            'COMMIT;'].map((s) => sql.indexOf(s));
        expect(order.every((i) => i >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(sql.startsWith('\\set ON_ERROR_STOP on')).toBe(true);
        // The proposal binds the attestation's own generation, binding digest and closure context.
        expect(sql).toContain(`'${g.attestationId}'::uuid, 0, '${g.record.bindingDigest}', $grant$${JSON.stringify(g.closureManifest.scope.context)}$grant$::jsonb);`);
    });
    it('the seed never enables completion or writes coverage: the only data write is the one labelled simulated-drain flag', () => {
        const sql = grant().seedSql;
        expect(sql).not.toMatch(/account_completion_configuration/i);
        expect(sql).not.toMatch(/account_completion_coverage/i);
        expect(sql).not.toMatch(/confirm_account_completion_activation_v1/i);
        expect(sql).not.toMatch(/\b(INSERT|DELETE|TRUNCATE|DROP|ALTER|GRANT)\b/);
        expect(sql.match(/\bUPDATE\b/g)).toHaveLength(1);
        expect(sql).toMatch(/\nUPDATE public\.account_billing_coordination SET checkout_workers_drained=true, evidence_reference='[0-9a-f-]{36}'::uuid WHERE singleton;\n/);
        expect(sql).toContain(`\n-- ${DRAIN_EVIDENCE}\nUPDATE public.account_billing_coordination`);
    });
    it('the simulated drain is labelled as such in the attestation itself, never as a real drain or production evidence', () => {
        const g = grant();
        expect(g.record.operatorId).toBe(DRAIN_OPERATOR);
        expect(DRAIN_OPERATOR).toMatch(/simulated/);
        expect(DRAIN_EVIDENCE).toMatch(/^SIMULATED drain: disposable local stack fixture .*not a real drain, not production evidence$/);
        expect(g.record.target).toEqual({ projectId: PROJECT, environment: 'disposable' });
    });
    it('only the challenge hash reaches SQL; the challenge itself is not in the seed, the env lines or the bindings', () => {
        const g = grant();
        expect(g.challengeHash).toBe(createHash('sha256').update(CHALLENGE).digest('hex'));
        expect(g.seedSql).not.toContain(CHALLENGE);
        expect(envFileLines(g.env).join('\n')).not.toContain(CHALLENGE);
        const fresh = buildDeletionGrant({ projectId: PROJECT, candidateSha: COMMIT, releaseRef: REF });
        expect(fresh.challenge).toMatch(/^[a-f0-9]{64}$/);
        expect(fresh.challenge).not.toBe(buildDeletionGrant({ projectId: PROJECT, candidateSha: COMMIT, releaseRef: REF }).challenge);
    });
    it('env-file lines carry the two bindings and the worker id, single-line, and nothing the CLI reserves', () => {
        const lines = envFileLines(grant().env);
        expect(lines.map((l) => l.split('=')[0])).toEqual(['ACCOUNT_CLOSURE_RUNTIME_BINDING', 'ACCOUNT_COMPLETION_RUNTIME_BINDING', 'DENO_DEPLOYMENT_ID']);
        expect(lines.some((l) => l.startsWith('SUPABASE_'))).toBe(false);
    });
    it('refuses a malformed project, commit, release reference or challenge', () => {
        expect(() => buildDeletionGrant({ projectId: 'Prod_Project', candidateSha: COMMIT, releaseRef: REF })).toThrow();
        expect(() => buildDeletionGrant({ projectId: PROJECT, candidateSha: 'abc', releaseRef: REF })).toThrow();
        for (const releaseRef of [undefined, 'run-1', "1-1'; --", '1-1234']) {
            expect(() => buildDeletionGrant({ projectId: PROJECT, candidateSha: COMMIT, releaseRef })).toThrow('release reference');
        }
        expect(() => buildDeletionGrant({ projectId: PROJECT, candidateSha: COMMIT, releaseRef: REF, ids: { challenge: 'A'.repeat(64) } })).toThrow('challenge');
    });
    it('reads exactly one proposed activation id from the seed output, and refuses none, two or a malformed one', () => {
        const id = '0f0f0f0f-1111-4222-8333-444444444444';
        expect(proposedActivationId(`${'1'.repeat(36)}\nactivation=${id}\n`)).toBe(id);
        for (const out of ['', 'nothing proposed', `activation=${id}\nactivation=${id}`, 'activation=not-a-uuid', `activation=${id.toUpperCase()}`]) {
            expect(() => proposedActivationId(out)).toThrow('exactly one proposed activation');
        }
    });
    it('the live-completion read asks the admission predicate for exactly one 64-hex scope, read-only, over a loopback database only', () => {
        const scope = 'a'.repeat(64);
        expect(liveCompletionSql(scope)).toBe(`SELECT CASE WHEN public._account_completion_general_live_v1('${scope}') THEN 'live' ELSE 'not_live' END;`);
        expect(() => liveCompletionSql("x' OR true --")).toThrow('64-hex');
        expect(localDbUrl('postgresql://postgres:postgres@127.0.0.1:54322/postgres')).toContain('127.0.0.1:54322');
        expect(() => localDbUrl('postgresql://postgres:postgres@db.example.supabase.co:5432/postgres')).toThrow('loopback');
    });
    it('the retained-data read validates its inputs (a uuid user, the run\'s own address shape) and is one rolled-back READ ONLY transaction', () => {
        expect(() => retainedDataSql("x' OR true --", 'a@example.invalid')).toThrow('uuid');
        expect(() => retainedDataSql('d0110000-0000-4000-8000-000000000001', "a'@example.invalid")).toThrow('address');
        const sql = retainedDataSql('d0110000-0000-4000-8000-000000000001', 'A@Example.invalid');
        expect(sql).toContain('BEGIN TRANSACTION READ ONLY;');
        expect(sql.trimEnd().endsWith('ROLLBACK;')).toBe(true);
        expect(sql).toContain("WHERE email = 'a@example.invalid'");
        expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|GRANT)\b/);
    });
    it('the closure-phase read is one uuid user\'s attempt over the stack database, and the journey never reads it as service_role', () => {
        expect(closurePhaseSql('d0110000-0000-4000-8000-000000000001'))
            .toBe("SELECT phase FROM public.account_closure_attempts WHERE user_id='d0110000-0000-4000-8000-000000000001'::uuid;");
        expect(() => closurePhaseSql("x' OR true --")).toThrow('uuid');
        const spec = readFileSync('tests/billing/user-journey/account-deletion.billing.spec.ts', 'utf8');
        // Run 45407419238: service_role has no grant on account_closure_attempts, so this read returned `unread`.
        expect(spec).not.toMatch(/admin\.from\('account_closure_attempts'\)/);
        expect(spec).toContain('facts.closurePhase = readClosurePhase(account.uid);');
    });
});

describe('the served worker confirms the proposal (accountDeletionLocalStack.mjs confirmActivation)', () => {
    const ID = '0f0f0f0f-1111-4222-8333-444444444444';
    const SCOPE = 'c'.repeat(64);
    const KEY = 'local-stack-service-credential-0123456789';
    const answer = (status: number, body: unknown) => vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status }));
    const confirm = (fetchImpl: ReturnType<typeof answer>, over: Record<string, unknown> = {}) => confirmActivation({ api: 'http://127.0.0.1:54321',
        credential: KEY, activationId: ID, challenge: CHALLENGE, scopeDigest: SCOPE, fetchImpl, ...over });

    it('POSTs exactly {activationId, challenge} with the stack credential to the stack\'s own activation route, no query', async () => {
        const f = answer(200, { outcome: 'activated', scopeDigest: SCOPE });
        expect(await confirm(f)).toEqual({ outcome: 'activated' });
        const [url, init] = f.mock.calls[0];
        const headers = init.headers as Record<string, string>;
        expect(url).toBe('http://127.0.0.1:54321/functions/v1/account-closure/completion-activation');
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ activationId: ID, challenge: CHALLENGE });
        expect(headers.authorization).toBe(`Bearer ${KEY}`);
        expect(Number(headers['content-length'])).toBe(Buffer.byteLength(String(init.body)));
        expect(Number(headers['content-length'])).toBeLessThanOrEqual(512);
    });
    it('a refusal, an unavailable worker (payments on), or activation for another scope fails, naming only the outcome', async () => {
        const cases: Array<[number, Record<string, unknown>, string]> = [[409, { outcome: 'refused' }, 'HTTP 409 refused'],
            [503, { outcome: 'unavailable' }, 'HTTP 503 unavailable'], [401, { outcome: 'unauthorized' }, 'HTTP 401 unauthorized'],
            [200, { outcome: 'activated', scopeDigest: 'd'.repeat(64) }, 'HTTP 200 activated'], [200, { outcome: 'proposed' }, 'HTTP 200 proposed']];
        for (const [status, body, want] of cases) {
            const error = await confirm(answer(status, body)).then(() => '', (e: Error) => e.message);
            expect(error).toContain(want);
            expect(error).not.toContain(CHALLENGE);
            expect(error).not.toContain(KEY);
        }
    });
    it('never sends to a non-loopback API, and refuses a malformed id, challenge, scope or a missing credential before any request', async () => {
        const f = answer(200, { outcome: 'activated', scopeDigest: SCOPE });
        for (const api of ['https://abcdefghijklmnopqrst.supabase.co', 'http://127.0.0.1:54321/x', 'http://127.0.0.1:54321/?a=1', 'nonsense']) {
            await expect(confirm(f, { api })).rejects.toThrow();
        }
        for (const over of [{ activationId: 'x' }, { challenge: 'A'.repeat(64) }, { scopeDigest: 'short' }, { credential: undefined }, { credential: '' }]) {
            await expect(confirm(f, over)).rejects.toThrow();
        }
        expect(f).not.toHaveBeenCalled();
        expect(activationUrl('http://localhost:54321')).toBe('http://localhost:54321/functions/v1/account-closure/completion-activation');
    });
});
