// J1.f / J7.d on the DISPOSABLE billing local stack only: the deletion grant for this run, built once so the database seed and
// the functions' runtime bindings can never disagree. Never production: the target is the Supabase CLI stack's own gateway
// (http://kong:8000, which `supabase functions serve` sets as the function's SUPABASE_URL), the environment is `disposable`,
// and every validator refuses that combination on a hosted project (_shared/accountClosureLocalTarget.ts).
//
// Deletion is switched on here the way it is everywhere else, never by a direct data write:
//   1. `prepare` (this file) writes the env-file lines (closure + completion runtime bindings for one run-generated worker id),
//      a one-time activation challenge (its own 0600 file; only its sha256 reaches SQL), the scope file and the seed SQL, which
//      in ONE transaction records an OFFLINE_VALID drain attestation for this run (deletion still off) and has the stack's owner
//      role PROPOSE the activation for exactly this worker's scope. The seed calls those two reviewed RPCs and nothing else; a
//      refused proposal raises, so the whole transaction rolls back and nothing is left behind.
//   2. the functions are served with PAYMENTS_ENABLED=false (payments off on this server);
//   3. `confirm` (this file) has the SERVED worker confirm the proposal through its own /account-closure/completion-activation
//      route, which re-derives the scope from its runtime identity, requires payments off before and after, and lets SQL re-check
//      every refusal. Only that confirmation enables completion. Coverage is never written here: the never-billed path writes it
//      when the page acknowledges its status request.
//
// The grant is RUN-OWNED: its stack project must be `billing-local-stack-<release ref>` (the job's own run id and attempt), its
// worker id is fresh per run, and the served worker must answer with exactly that scope.
// NO checkout-drain flag is written. The never-billed pending path (begin_account_closure_pending, then the
// account_pending_completion stages) never reads account_billing_coordination; only the legacy `*_with_drain` claim does, and the
// served worker always takes the pending path, so on this stack that legacy authority stays refused (native control).
// The attestation's validity window is the RPC's maximum (15 minutes) and the proposal's is 10, so `prepare` runs immediately
// before the functions are served and `confirm` right after.
// Every refusal is reported as a fixed code only (REFUSAL): never a server body, a command line, a stderr line or a value.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';

/** _shared/accountClosureRuntimeBinding.ts ACCOUNT_CLOSURE_RUNTIME_SCHEMA_SHA256 (a unit control keeps them equal). */
export const CLOSURE_SCHEMA_SHA256 = 'af9b30892558978c4adab16d5867ff0a5dd9afa4a377c66eb12f6ca25c88eeff';
/** _shared/accountClosureCompletionRuntimeBinding.ts ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 (a unit control keeps them equal). */
export const COMPLETION_SCHEMA_SHA256 = 'dc21c7b3cdb1184ca945e75989bbc845b6e3aebc974292d14ac99bc767069781';
/** The only target this grant is for: the CLI stack's gateway, as the served function sees it. */
export const LOCAL_TARGET = 'http://kong:8000';
/** Below the attestation RPC's 15-minute maximum. */
export const GRANT_WINDOW_MS = 14 * 60_000;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const PROJECT = /^[a-z0-9-]{1,63}$/;
const COMMIT = /^[a-f0-9]{40}$/;
/** propose_account_completion_activation_v1's release reference: `<run id>-<attempt>`. */
const RELEASE_REF = /^[0-9]{1,20}-[0-9]{1,3}$/;
const HEX64 = /^[a-f0-9]{64}$/;
/** The label this fixture attestation carries in its own record (record_account_closure_drain_attestation keeps the operator id). */
export const DRAIN_OPERATOR = 'disposable-billing-local-stack-fixture-attestation';
/** Every refusal reason SQL or the activation route can name (20261222160000); anything else is reported as `unexpected`. */
const KNOWN_REASONS = new Set(['activation_open', 'challenge_invalid', 'checkout_unsettled', 'completion_not_disabled', 'coverage_active',
    'drain_authority_unavailable', 'grant_active', 'invalid', 'not_confirmable', 'release_ref_invalid', 'scope_invalid']);
const KNOWN_OUTCOMES = new Set(['activated', 'refused', 'unavailable', 'unauthorized', 'invalid']);
/** The fixed, content-free refusal codes this helper ever prints. */
export const REFUSAL = Object.freeze({
    grant: 'grant_input_invalid', database: 'database_not_loopback', api: 'api_not_loopback', credential: 'stack_credential_missing',
    proposal: 'proposal_refused', proposalOutput: 'proposal_output_invalid', confirmation: 'confirmation_refused',
    notLive: 'completion_not_live', usage: 'usage',
});
const closed = (code, detail) => Object.assign(new Error(detail ? `${code}:${detail}` : code), { refusal: code });

/**
 * Pure: the whole grant for one disposable run. `ids` and `now` are injectable for the unit controls; a real run takes fresh ones.
 */
export function buildDeletionGrant({ projectId, candidateSha, releaseRef, now = Date.now(), ids = {} }) {
    if (!PROJECT.test(String(projectId))) throw new Error('deletion grant: the stack project must be a plain lowercase id');
    if (!COMMIT.test(String(candidateSha))) throw new Error('deletion grant: the commit must be a full 40-character SHA');
    if (!RELEASE_REF.test(String(releaseRef))) throw new Error('deletion grant: the release reference must be <run id>-<attempt>');
    if (projectId !== `billing-local-stack-${releaseRef}`) throw new Error('deletion grant: the stack project must be this run\'s own (billing-local-stack-<release ref>)');
    const challenge = ids.challenge ?? randomBytes(32).toString('hex');
    if (!HEX64.test(challenge)) throw new Error('deletion grant: malformed challenge');
    const attestationId = ids.attestationId ?? randomUUID();
    const deploymentId = `${projectId}_account-closure_${ids.worker ?? randomUUID().replace(/-/g, '')}`;
    const configDigest = sha256(`disposable-billing-local-stack:${projectId}:${candidateSha}`);
    const bindingDigest = ids.bindingDigest ?? sha256(`binding:${attestationId}`);
    const evidenceDigest = ids.evidenceDigest ?? sha256(`evidence:${attestationId}`);
    const closureContext = { candidateSha, configDigest, migrationDigest: CLOSURE_SCHEMA_SHA256, projectId, environment: 'disposable' };
    const closureManifest = { version: 1, deploymentId,
        scope: { attestationId, generation: '0', bindingDigest, context: closureContext } };
    const completionContext = { candidateSha, configDigest, migrationDigest: COMPLETION_SCHEMA_SHA256, projectId, environment: 'disposable' };
    // The completion binding's canonical tuple (accountClosureCompletionRuntimeBinding.ts), including the worker and target.
    const completionScopeDigest = sha256(JSON.stringify([1, deploymentId, candidateSha, configDigest, COMPLETION_SCHEMA_SHA256,
        projectId, 'disposable', LOCAL_TARGET]));
    const completionManifest = { version: 1, deploymentId, context: completionContext, scopeDigest: completionScopeDigest };
    const createdAt = new Date(now - 1_000).toISOString();
    const expiresAt = new Date(now + GRANT_WINDOW_MS).toISOString();
    // record_account_closure_drain_attestation's closed 15-key record and 6-key validation (20261016090000).
    const record = { version: 1, candidateSha, mainSha: candidateSha, migrationDigest: CLOSURE_SCHEMA_SHA256,
        target: { projectId, environment: 'disposable' }, deployments: [], configDigest,
        payments: { frontendEnabled: false, backendEnabled: false }, operatorId: DRAIN_OPERATOR,
        createdAt, expiresAt, evidenceDigest, bindingDigest, legacyWriters: [], inventory: {} };
    const validation = { version: 1, validation: 'OFFLINE_VALID', activationAuthorized: false, bindingDigest, evidenceDigest, quarantined: [] };
    const env = {
        ACCOUNT_CLOSURE_RUNTIME_BINDING: JSON.stringify(closureManifest),
        ACCOUNT_COMPLETION_RUNTIME_BINDING: JSON.stringify(completionManifest),
        DENO_DEPLOYMENT_ID: deploymentId,
    };
    const challengeHash = sha256(challenge);
    return { projectId, deploymentId, attestationId, completionScopeDigest, closureManifest, completionManifest, record, validation, env,
        expiresAt, releaseRef, challenge, challengeHash,
        seedSql: seedSql({ attestationId, record, validation, completionScopeDigest, releaseRef, challengeHash, bindingDigest, closureContext }) };
}

/** Dollar-quoted JSON (no tag inside the values: they are digests, ids, timestamps and fixed words). */
function jsonLiteral(value) {
    const text = JSON.stringify(value);
    if (text.includes('$grant$')) throw new Error('deletion grant: unexpected quoting tag in a value');
    return `$grant$${text}$grant$::jsonb`;
}

/**
 * The disposable proposal, in one transaction: the drain attestation (as service_role, the RPC's grantee), then the owner role's
 * proposal for exactly this worker's scope. Two reviewed RPC calls and no direct data write; completion stays disabled. A refused
 * proposal raises, so all of it rolls back. The proposed activation id is the one output line tagged `activation=`.
 */
export function seedSql({ attestationId, record, validation, completionScopeDigest, releaseRef, challengeHash, bindingDigest, closureContext }) {
    if (!/^[a-f0-9-]{36}$/.test(attestationId) || !HEX64.test(completionScopeDigest) || !HEX64.test(challengeHash) || !HEX64.test(bindingDigest)
        || !RELEASE_REF.test(String(releaseRef))) throw new Error('deletion grant: malformed id');
    return [
        '\\set ON_ERROR_STOP on',
        'BEGIN;',
        'SET LOCAL ROLE service_role;',
        `SELECT public.record_account_closure_drain_attestation('${attestationId}'::uuid, 0, ${jsonLiteral(record)}, ${jsonLiteral(validation)});`,
        'RESET ROLE;',
        'DO $propose$ DECLARE r jsonb; BEGIN',
        `  r := public.propose_account_completion_activation_v1('${releaseRef}', '${completionScopeDigest}', '${challengeHash}', '${attestationId}'::uuid, 0, '${bindingDigest}', ${jsonLiteral(closureContext)});`,
        "  IF r->>'outcome' IS DISTINCT FROM 'proposed' THEN RAISE EXCEPTION 'disposable activation proposal refused: %', coalesce(r->>'reason', 'unknown'); END IF;",
        'END $propose$;',
        `SELECT 'activation=' || activation_id FROM public.account_completion_activations WHERE deactivated_at IS NULL AND confirmed_at IS NULL AND scope_digest='${completionScopeDigest}';`,
        'COMMIT;',
        '',
    ].join('\n');
}

/** The proposed activation id from the seed's psql output: exactly one `activation=<uuid>` line, or a refusal. */
export function proposedActivationId(output) {
    const ids = String(output).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('activation=')).map((l) => l.slice('activation='.length));
    if (ids.length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ids[0])) {
        throw closed(REFUSAL.proposalOutput);
    }
    return ids[0];
}

/** A refused seed's reason, from its own RAISE line only, and only if it is a known reason; never the stderr itself. */
export function proposalRefusal(stderr) {
    const reason = /disposable activation proposal refused: ([a-z_]{1,40})\b/.exec(String(stderr))?.[1];
    return closed(REFUSAL.proposal, reason && KNOWN_REASONS.has(reason) ? reason : 'unexpected');
}

/**
 * READ-ONLY: whether general completion is live for exactly this scope, the way admission decides it
 * (_account_completion_general_live_v1): enabled for the scope, one confirmed live activation, no open qualification grant.
 */
export function liveCompletionSql(scopeDigest) {
    if (!HEX64.test(String(scopeDigest))) throw new Error('live completion: the scope must be a 64-hex digest');
    return `SELECT CASE WHEN public._account_completion_general_live_v1('${scopeDigest}') THEN 'live' ELSE 'not_live' END;`;
}

/** The served worker's activation route on the stack's own published API, and only on a loopback host. */
export function activationUrl(rawApi) {
    let url; try { url = new URL(String(rawApi)); } catch { throw closed(REFUSAL.api); }
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== '/' || url.search || url.hash
        || url.username || url.password) {
        throw closed(REFUSAL.api);
    }
    return new URL('/functions/v1/account-closure/completion-activation', url).toString();
}

/**
 * The served worker confirms the proposal for its own scope. `fetchImpl` is injectable for the unit controls. Succeeds only on
 * 200 `activated` for exactly this run's scope (only a worker serving this run's own bindings can answer with it); every other
 * answer is a refusal, reported by a closed code: HTTP status, a known outcome or `unexpected`, and a known reason or nothing.
 */
export async function confirmActivation({ api, credential, activationId, challenge, scopeDigest, fetchImpl = fetch }) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(String(activationId))
        || !HEX64.test(String(challenge)) || !HEX64.test(String(scopeDigest))) throw closed(REFUSAL.grant);
    if (typeof credential !== 'string' || credential.length < 20 || /\s/.test(credential)) throw closed(REFUSAL.credential);
    const url = activationUrl(api);
    const body = JSON.stringify({ activationId, challenge });
    const response = await fetchImpl(url, { method: 'POST', body,
        headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } });
    let data = null; try { data = await response.json(); } catch { /* reported below */ }
    if (response.status === 200 && data?.outcome === 'activated' && data?.scopeDigest === scopeDigest) return { outcome: 'activated' };
    const status = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : 0;
    const outcome = KNOWN_OUTCOMES.has(data?.outcome) ? (data.outcome === 'activated' ? 'activated_other_scope' : data.outcome) : 'unexpected';
    const reason = KNOWN_REASONS.has(data?.reason) ? `/${data.reason}` : '';
    throw closed(REFUSAL.confirmation, `${status}/${outcome}${reason}`);
}

/**
 * READ-ONLY: the closure attempt's phase for one run-owned user. `account_closure_attempts` grants nothing to service_role
 * (20261013180000: REVOKE ALL ... FROM service_role), so the stack's admin client cannot read it; the stack's own loopback
 * database can (run 45407419238 read `unread` for a completed deletion that way).
 */
export function closurePhaseSql(userId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(userId))) throw new Error('closure phase: the user id must be a uuid');
    return `SELECT phase FROM public.account_closure_attempts WHERE user_id='${userId}'::uuid;`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The run's own disposable address shape (smokeIdentity): no quote, backslash or whitespace can reach the SQL. */
const SAFE_EMAIL = /^[a-z0-9._+-]{1,64}@[a-z0-9.-]{1,190}$/i;
/** User-keyed column names counted even without a foreign key to auth.users (deletion journals deliberately outlive Auth). */
export const USER_KEY_COLUMNS = Object.freeze(['user_id', 'owner_id', 'owner_uid', 'member_id']);

/**
 * READ-ONLY, the stack's own loopback database, inside one READ ONLY transaction that is rolled back: every record type still
 * tied to one deleted user, counted, so the spec can prove both sides of the deletion promise (what must be gone, and that only
 * what the policy allows remains). The record types come from the live catalog, so a future table is counted, never missed:
 *   - every single-column foreign key to auth.users(id), in any schema;
 *   - every public uuid column named in USER_KEY_COLUMNS, with or without a foreign key;
 *   - the Auth user itself, and the account's owned storage (list_account_closure_storage);
 *   - the retained trial-email record for the address, and how many of those rows are no longer linked to any user.
 * Each output line is `type|count|withEmail`: a schema.table.column name, a row count and how many of those rows carry at least
 * one non-null column whose name contains "email" (each row counted once, however many such columns it has). The trial-email
 * rows are keyed by the address, so each carries it. No value from any row is ever selected or printed.
 */
export function retainedDataSql(userId, email) {
    if (!UUID.test(String(userId))) throw new Error('retained data: the user id must be a uuid');
    if (!SAFE_EMAIL.test(String(email))) throw new Error('retained data: unexpected address shape');
    const address = String(email).toLowerCase();
    const cols = `'{${USER_KEY_COLUMNS.join(',')}}'::text[]`;
    return [
        '\\set ON_ERROR_STOP on',
        'BEGIN TRANSACTION READ ONLY;',
        // One count statement per user-keyed column, generated from the catalog and run by \gexec.
        'WITH keyed AS (',
        '  SELECT n.nspname AS s, t.relname AS r, a.attname AS c, t.oid AS rel',
        '    FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class t ON t.oid = k.conrelid',
        '    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace',
        '    JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.conkey[1]',
        "   WHERE k.contype = 'f' AND k.confrelid = 'auth.users'::regclass AND cardinality(k.conkey) = 1",
        '  UNION',
        '  SELECT n.nspname, t.relname, a.attname, t.oid',
        '    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class t ON t.oid = a.attrelid',
        '    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace',
        "   WHERE n.nspname = 'public' AND t.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped",
        `     AND a.atttypid = 'uuid'::regtype AND a.attname = ANY (${cols})`,
        ')',
        "SELECT format('SELECT %L || ''|'' || count(*) || ''|'' || count(*) FILTER (WHERE %s) FROM %I.%I WHERE %I = %L::uuid',",
        "    s || '.' || r || '.' || c,",
        "    coalesce((SELECT string_agg(format('%I IS NOT NULL', e.attname), ' OR ') FROM pg_catalog.pg_attribute e",
        "      WHERE e.attrelid = keyed.rel AND e.attnum > 0 AND NOT e.attisdropped AND e.attname ILIKE '%email%'), 'false'),",
        `    s, r, c, '${userId}')`,
        '  FROM keyed ORDER BY s, r, c \\gexec',
        `SELECT 'auth.users.id|' || count(*) || '|0' FROM auth.users WHERE id = '${userId}'::uuid;`,
        `SELECT 'storage.owned.objects|' || count(*) || '|0' FROM public.list_account_closure_storage('${userId}'::uuid);`,
        `SELECT 'public.trial_entitlements.email|' || count(*) || '|' || count(*) FROM public.trial_entitlements WHERE email = '${address}';`,
        `SELECT 'public.trial_entitlements.email_unlinked|' || count(*) || '|' || count(*) FROM public.trial_entitlements WHERE email = '${address}' AND user_id IS NULL;`,
        'ROLLBACK;',
        '',
    ].join('\n');
}

/** The stack's own database URL, and only on a loopback host (the CLI stack's published port). */
export function localDbUrl(raw) {
    let url; try { url = new URL(String(raw)); } catch { throw closed(REFUSAL.database, 'malformed'); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
        throw closed(REFUSAL.database, 'loopback_required');
    }
    return url.toString();
}

/** The env-file lines for `supabase functions serve --env-file` (none start with SUPABASE_, which the CLI reserves). */
export function envFileLines(env) {
    return Object.entries(env).map(([k, v]) => {
        if (/[\n\r]/.test(v)) throw new Error('deletion grant: env values are single-line');
        return `${k}=${v}`;
    });
}

// CLI:
//   prepare --project P --commit SHA --release-ref RUN-ATTEMPT --env-out FILE(append) --sql-out FILE --challenge-out FILE --scope-out FILE
//   propose --sql-file FILE --activation-out FILE                                       (database: LOCAL_DB_URL, loopback only)
//   confirm --api URL --activation-file FILE --challenge-file FILE --scope-file FILE   (credential: LOCAL_SERVICE_ROLE_KEY)
//   live --scope-file FILE                                                             (database: LOCAL_DB_URL)
// Content-free output only: no challenge, credential, binding or id is ever printed.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
    const args = process.argv.slice(2);
    const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
    const need = (name) => { const v = flag(name); if (!v) throw closed(REFUSAL.usage); return v; };
    const readOne = (file) => readFileSync(file, 'utf8').trim();
    (async () => {
        if (args[0] === 'prepare') {
            let grant;
            try { grant = buildDeletionGrant({ projectId: flag('--project'), candidateSha: flag('--commit'), releaseRef: flag('--release-ref') }); }
            catch { throw closed(REFUSAL.grant); }
            const envOut = need('--env-out'); const sqlOut = need('--sql-out'); const challengeOut = need('--challenge-out'); const scopeOut = need('--scope-out');
            writeFileSync(envOut, `${envFileLines(grant.env).join('\n')}\n`, { flag: 'a', mode: 0o600 });
            writeFileSync(sqlOut, grant.seedSql, { mode: 0o600 });
            writeFileSync(challengeOut, `${grant.challenge}\n`, { mode: 0o600 });
            writeFileSync(scopeOut, `${grant.completionScopeDigest}\n`, { mode: 0o600 });
            console.log(`ACCOUNT_DELETION_LOCAL_GRANT prepared for this run's stack only; valid until ${grant.expiresAt}`);
        } else if (args[0] === 'propose') {
            const sqlFile = need('--sql-file');
            let result;
            try {
                const db = localDbUrl(process.env.LOCAL_DB_URL ?? '');
                result = spawnSync('psql', [db, '-X', '-q', '-tA', '-f', sqlFile], { encoding: 'utf8', timeout: 60_000 });
            } finally { rmSync(sqlFile, { force: true }); }
            if (result.status !== 0) throw proposalRefusal(result.stderr);
            writeFileSync(need('--activation-out'), `${proposedActivationId(result.stdout)}\n`, { mode: 0o600 });
            console.log('ACCOUNT_DELETION_LOCAL_ACTIVATION proposed by this stack\'s owner role; completion stays off until the served worker confirms');
        } else if (args[0] === 'confirm') {
            const challengeFile = need('--challenge-file');
            try {
                await confirmActivation({ api: need('--api'), credential: process.env.LOCAL_SERVICE_ROLE_KEY,
                    activationId: readOne(need('--activation-file')), challenge: readOne(challengeFile), scopeDigest: readOne(need('--scope-file')) });
            } finally { rmSync(challengeFile, { force: true }); }
            console.log('ACCOUNT_DELETION_LOCAL_ACTIVATION confirmed by this stack\'s served worker');
        } else if (args[0] === 'live') {
            const result = spawnSync('psql', [localDbUrl(process.env.LOCAL_DB_URL ?? ''), '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1',
                '-c', liveCompletionSql(readOne(need('--scope-file')))], { encoding: 'utf8', timeout: 30_000 });
            if (result.status !== 0 || result.stdout.trim() !== 'live') throw closed(REFUSAL.notLive);
            console.log('ACCOUNT_DELETION_LOCAL_COMPLETION live for this stack\'s scope');
        } else {
            throw closed(REFUSAL.usage);
        }
    })().catch((error) => {
        // Closed codes only: a raw error (a command line, a server body, a value) is never printed.
        const code = typeof error?.refusal === 'string' && Object.values(REFUSAL).includes(error.refusal) ? error.message : 'unexpected';
        console.error(`ACCOUNT_DELETION_LOCAL_GRANT refused: ${/^[a-z_]+(:[a-z0-9_/]+)?$/.test(code) ? code : 'unexpected'}`);
        process.exitCode = 1;
    });
}
