#!/usr/bin/env node
/**
 * Operator step for account deletion.
 *
 *   node scripts/account-completion-activation.mjs enable|disable
 *
 * `enable` needs a complete Edge release of the current main commit. It gives the deletion worker the manifest naming itself, waits
 * until all four workers have been unchanged for 15 minutes, and lets that worker confirm. `disable` is the emergency path and needs none of that.
 *
 * Environment (the protected job supplies these; nothing is read from arguments or printed):
 *   RELEASE_REF                 <run id>-<attempt>
 *   EXPECTED_HEAD_SHA           exact main SHA (enable)
 *   SUPABASE_URL, SUPABASE_PROJECT_ID
 *   PG* connection variables    for psql
 *   SUPABASE_SERVICE_ROLE_KEY   enable only, sent to the deletion worker alone
 *   SUPABASE_ACCESS_TOKEN       enable only, sent to the provider's management API alone
 *   EDGE_RECONCILIATION_FILE    enable only, the version record kept by that commit's Edge release
 *   EDGE_RELEASE_RUN            enable only, <run id>-<attempt> of the release that record was kept by
 *   APPROVED_PRICE_SHA256       enable only, SHA-256 of the approved LIVE price id
 * Output: one JSON line { operation, outcome, reason } plus non-secret ids. Exit 0 success, 3 held, 1 otherwise.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { disableAccountDeletion, enableAccountDeletion, exitCodeFor } from './lib/accountCompletionActivation.mjs';
import { createAccountCompletionActivationPorts } from './lib/accountCompletionActivationPorts.mjs';

/** psql with values passed only as variables. Read-only statements run in a read-only transaction mode. */
export function createPsql(environment, spawn = spawnSync) {
  return (text, { readOnly, vars = {} } = {}) => {
    const args = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
    for (const [name, value] of Object.entries(vars)) {
      if (!/^[a-z_]{1,32}$/.test(name) || typeof value !== 'string') throw new Error('ACCOUNT_COMPLETION_SQL_VARIABLE');
      args.push('-v', `${name}=${value}`);
    }
    const env = { ...environment };
    if (readOnly === false) delete env.PGOPTIONS; else env.PGOPTIONS = '-c default_transaction_read_only=on';
    const result = spawn('psql', [...args, '-f', '-'], { input: text, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024 });
    // psql's own messages can carry statement text; they are never forwarded.
    if (result.error || result.status !== 0) throw new Error('ACCOUNT_COMPLETION_SQL_FAILED');
    return result.stdout;
  };
}

export async function runAccountCompletionActivationCommand(args, dependencies = {}) {
  const env = dependencies.environment ?? process.env;
  const stdout = dependencies.stdout ?? (text => process.stdout.write(text));
  const report = (operation, result) => {
    const line = { operation, outcome: result.outcome, reason: result.reason };
    for (const key of ['activationId', 'scopeDigest', 'refusal']) if (typeof result[key] === 'string') line[key] = result[key];
    stdout(`${JSON.stringify(line)}\n`);
    return exitCodeFor(result);
  };
  const operation = args.length === 1 && ['enable', 'disable'].includes(args[0]) ? args[0] : null;
  if (operation === null) return report('invalid', { outcome: 'refused', reason: 'arguments_invalid' });
  let ports;
  try {
    ports = createAccountCompletionActivationPorts({
      sql: dependencies.sql ?? createPsql(env),
      fetcher: dependencies.fetcher ?? fetch,
      releaseRun: env.EDGE_RELEASE_RUN,
      approvedPrice: env.APPROVED_PRICE_SHA256,
      now: dependencies.now,
      pause: dependencies.pause,
      receipt: operation === 'enable' ? dependencies.receipt ?? JSON.parse(readFileSync(String(env.EDGE_RECONCILIATION_FILE), 'utf8')) : undefined,
      authorize: dependencies.authorize ?? (() => {
        const result = spawnSync(process.execPath, ['scripts/production-release-policy.mjs', 'authorize'], { env, stdio: 'ignore', timeout: 60_000 });
        if (result.error || result.status !== 0) throw new Error('ACCOUNT_COMPLETION_NOT_AUTHORIZED');
      }),
      target: { url: env.SUPABASE_URL, projectId: env.SUPABASE_PROJECT_ID },
      candidateSha: env.EXPECTED_HEAD_SHA,
      serviceKey: operation === 'enable' ? env.SUPABASE_SERVICE_ROLE_KEY : undefined,
      accessToken: operation === 'enable' ? env.SUPABASE_ACCESS_TOKEN : undefined,
    });
  } catch { return report(operation, { outcome: 'refused', reason: 'configuration_invalid' }); }
  const run = operation === 'enable' ? enableAccountDeletion : disableAccountDeletion;
  return report(operation, await run(ports, { releaseRef: env.RELEASE_REF }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runAccountCompletionActivationCommand(process.argv.slice(2));
}
