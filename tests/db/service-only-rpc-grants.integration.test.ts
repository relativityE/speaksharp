// @vitest-environment node
//
// Service-only grants: the exact migration and its read-only check run in PGlite over the shipped chain, on a database that grants
// new functions to the API roles by default, as a fresh Supabase stack does. No live database; no routine is called.
// The native PostgreSQL replay, with the full allow-list, is tests/db/goal-sync-fresh-stack-replay-realpg.test.mjs.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const STACK_DEFAULTS = 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role';
const MIGRATION = 'backend/supabase/migrations/20261229210000_service_only_rpc_grants.sql';
const VERIFY = 'scripts/service-only-rpc-grants-db-verify.sql';
const ROUTINES = [
    'attest_session_engine_v1(uuid,jsonb)',
    'bind_attribution_intent_v1(uuid,text)',
    'issue_attribution_intent_v1(uuid,text,text,text,integer)',
    'process_stripe_webhook_event(text,text,text,uuid,text)',
    'process_stripe_webhook_event(text,text,text,uuid,text,text)',
    'resolve_session_unattributed_v1(uuid,text)',
    'transcript_retention_preflight(text,uuid,text)',
];
const REFUSED = /service-only routine privilege verification failed/;
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
/** The exact SQL bytes this file executed (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS witness). */
const consumed = new Map<string, { file: string; sha256: string; beforeSha256: string; afterSha256: string }>();

describe('service-only routine grants', () => {
    let db: PGlite;

    async function execute(file: string) {
        const bytes = readFileSync(resolve(process.cwd(), file));
        const results = await db.exec(bytes.toString('utf8'));
        const beforeSha256 = sha256(bytes), afterSha256 = sha256(readFileSync(resolve(process.cwd(), file)));
        if (afterSha256 !== beforeSha256) throw new Error(`${file} changed while it was being executed`);
        consumed.set(file, { file, sha256: beforeSha256, beforeSha256, afterSha256 });
        return results;
    }
    /** The check leaves its own read-only transaction open when it refuses. */
    const refusedCheck = async () => {
        await expect(execute(VERIFY)).rejects.toThrow(REFUSED);
        await db.exec('ROLLBACK');
    };
    const passedCheck = async () => {
        const rows = (await execute(VERIFY)).flatMap((result) => result.rows.flatMap((row) => Object.values(row as object)));
        expect(rows).toEqual(['service-only-routine-grants=pass']);
    };
    const callable = async (role: string) => (await db.query<{ routine: string }>(
        `SELECT r AS routine FROM unnest($1::text[]) r WHERE has_function_privilege($2, ('public.' || r)::regprocedure, 'EXECUTE') ORDER BY r COLLATE "C"`,
        [ROUTINES, role])).rows.map((row) => row.routine);
    const definitions = async () => (await db.query(
        `SELECT p.oid::regprocedure::text AS routine, md5(pg_get_functiondef(p.oid)) AS body FROM pg_proc p
         WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' ORDER BY 1`)).rows;

    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        await db.exec(STACK_DEFAULTS);
        const files = readdirSync(DIR).filter(isProductReplayMigration).sort();
        const target = files.indexOf(MIGRATION.split('/').at(-1)!);
        if (target < 1) throw new Error('the service-only grants migration is not in the shipped chain');
        for (const file of files.slice(0, target)) await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
    }, 120_000);
    afterAll(async () => {
        await db?.close();
        const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
        if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
            phaseId: binding.phaseId, bindingSha256: sha256(JSON.stringify(binding)),
            consumer: 'tests/db/service-only-rpc-grants.integration.test.ts',
            consumed: [MIGRATION, VERIFY].flatMap((file) => consumed.get(file) ?? []) }));
    });

    it('takes the seven routines from the API roles, keeps them for the service role, and changes no function', async () => {
        // The gap itself: without the migration both API roles hold all seven, and the check refuses.
        expect(await callable('anon')).toEqual(ROUTINES);
        expect(await callable('authenticated')).toEqual(ROUTINES);
        await refusedCheck();
        const before = await definitions();

        await execute(MIGRATION);
        expect(await callable('anon')).toEqual([]);
        expect(await callable('authenticated')).toEqual([]);
        expect(await callable('service_role')).toEqual(ROUTINES);
        expect(await definitions()).toEqual(before);
        await passedCheck();

        // Applying it again changes nothing.
        await execute(MIGRATION);
        await passedCheck();
    });

    it.each(ROUTINES)('the check refuses when %s is opened to an API role or lost to the service role', async (routine) => {
        for (const [drift, repair] of [
            [`GRANT EXECUTE ON FUNCTION public.${routine} TO anon`, `REVOKE EXECUTE ON FUNCTION public.${routine} FROM anon`],
            [`GRANT EXECUTE ON FUNCTION public.${routine} TO authenticated`, `REVOKE EXECUTE ON FUNCTION public.${routine} FROM authenticated`],
            [`REVOKE EXECUTE ON FUNCTION public.${routine} FROM service_role`, `GRANT EXECUTE ON FUNCTION public.${routine} TO service_role`],
        ]) {
            await db.exec(drift);
            await refusedCheck();
            await db.exec(repair);
            await passedCheck();
        }
        expect([await callable('anon'), await callable('authenticated'), await callable('service_role')]).toEqual([[], [], ROUTINES]);
    });
});
