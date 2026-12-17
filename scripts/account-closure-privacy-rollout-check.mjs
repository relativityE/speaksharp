// Catalog-only, with no runtime activation, scheduling, or customer writes.
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const QUALIFICATION = '20261128220000';
const RETENTION = '20261129233000';
const JOB = 'account-closure-replay-retention-v1';
export function privacyRolloutCatalogQuery(phase, target) {
    if (!['before', 'after'].includes(phase) || ![QUALIFICATION, RETENTION].includes(target)) {
        throw new Error('Unknown account/privacy rollout check');
    }
    const qualificationInstalled = target === RETENTION || phase === 'after';
    const retentionInstalled = target === RETENTION && phase === 'after';
    const installed = (v) => `EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='${v}')`;
    const closedFunction = (signature) => `EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p
        WHERE p.oid=pg_catalog.to_regprocedure('${signature}')
           AND NOT EXISTS (
             SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) AS caller(role_name)
              WHERE pg_catalog.has_function_privilege(caller.role_name,p.oid,'EXECUTE')
           )
    )`;
    const qualificationCatalog = qualificationInstalled
        ? `EXISTS (SELECT 1 FROM pg_catalog.pg_class
             WHERE oid=pg_catalog.to_regclass('public.account_completion_qualification_grants') AND relrowsecurity)
           AND ${closedFunction('public.grant_account_completion_qualification_v1(text,uuid,uuid,text,text,text)')}
           AND ${closedFunction('public.revoke_account_completion_qualification_v1(text,uuid)')}`
        : `pg_catalog.to_regclass('public.account_completion_qualification_grants') IS NULL`;
    const retentionCatalog = retentionInstalled
        ? `${closedFunction('public.purge_expired_account_closure_replay_v1()')}
           AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
             WHERE tgrelid='public.account_closure_attempts'::regclass
               AND tgname='drop_terminal_account_completion_coverage_v1' AND tgenabled='O' AND NOT tgisinternal)`
        : `pg_catalog.to_regprocedure('public.purge_expired_account_closure_replay_v1()') IS NULL`;
    const cron = target === RETENTION
        ? `AND EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname='pg_cron')
           AND pg_catalog.to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL
           AND (SELECT count(*) FROM cron.job WHERE jobname='${JOB}') = ${retentionInstalled ? 1 : 0}
           ${retentionInstalled ? `AND EXISTS (SELECT 1 FROM cron.job WHERE jobname='${JOB}' AND active
             AND schedule='* * * * *' AND database=current_database() AND username=current_user
             AND command='SELECT public.purge_expired_account_closure_replay_v1()')` : ''}`
        : '';
    return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog,pg_temp;
SELECT (EXISTS (SELECT 1 FROM public.account_completion_configuration WHERE singleton AND NOT enabled AND scope_digest IS NULL)
        AND ${installed('20261027192550')}
        AND ${installed(QUALIFICATION)} = ${qualificationInstalled}
        AND ${installed(RETENTION)} = ${retentionInstalled}
        AND ${qualificationCatalog} AND ${retentionCatalog} ${cron}) IS TRUE;
COMMIT;`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try {
        const result = execFileSync('psql', [...(process.env.DB_URL ? [process.env.DB_URL] : []), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c',
            privacyRolloutCatalogQuery(process.argv[2], process.argv[3])], {
            encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'],
            env: { ...process.env, PGOPTIONS: `${process.env.PGOPTIONS || ''} -c default_transaction_read_only=on` },
        });
        if (result.trim() !== 't') throw new Error('Installed catalog does not meet the rollout contract');
        console.log('Account/privacy catalog check passed; completion remains disabled and unbound.');
    } catch {
        console.error('Account/privacy catalog check refused; verify exact ledger, disabled closure, ACLs and scheduler before proceeding.');
        process.exitCode = 1;
    }
}
