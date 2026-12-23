#!/usr/bin/env node
/**
 * Operator step for general (never-billed) account deletion.
 *
 *   node scripts/account-completion-activation.mjs enable|disable
 *
 * NOT PRODUCTION-READY: `enable` refuses today because the drain evidence it requires cannot be produced yet (see
 * ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS). `disable` is the emergency path and does not depend on the candidate being green.
 *
 * Environment (the protected job supplies these; nothing is read from arguments or printed):
 *   RELEASE_REF                 <run id>-<attempt>
 *   EXPECTED_HEAD_SHA           exact main SHA (enable)
 *   SUPABASE_URL, SUPABASE_PROJECT_ID
 *   PG* connection variables    for psql
 *   SUPABASE_SERVICE_ROLE_KEY   enable only, used for the single confirm request
 * Output: one JSON line { operation, outcome, reason } plus non-secret ids. Exit 0 success, 3 held, 1 otherwise.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { disableAccountDeletion, enableAccountDeletion, exitCodeFor } from './lib/accountCompletionActivation.mjs';
import { ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS, createAccountCompletionActivationPorts } from './lib/accountCompletionActivationPorts.mjs';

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
    if (operation === 'enable' && result.outcome !== 'activated') line.activationBlockers = ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS;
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
      // No collector is configured here: it needs protected artifact pins and a provider credential that this job must not
      // hold. Enable therefore refuses at the worker-scope step, before any registration, proposal or confirmation.
      readFacts: dependencies.readFacts,
      authorize: dependencies.authorize ?? (() => {
        const result = spawnSync(process.execPath, ['scripts/production-release-policy.mjs', 'authorize'], { env, stdio: 'ignore', timeout: 60_000 });
        if (result.error || result.status !== 0) throw new Error('ACCOUNT_COMPLETION_NOT_AUTHORIZED');
      }),
      target: { url: env.SUPABASE_URL, projectId: env.SUPABASE_PROJECT_ID },
      candidateSha: env.EXPECTED_HEAD_SHA,
      serviceKey: operation === 'enable' ? env.SUPABASE_SERVICE_ROLE_KEY : undefined,
    });
  } catch { return report(operation, { outcome: 'refused', reason: 'configuration_invalid' }); }
  const run = operation === 'enable' ? enableAccountDeletion : disableAccountDeletion;
  return report(operation, await run(ports, { releaseRef: env.RELEASE_REF }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runAccountCompletionActivationCommand(process.argv.slice(2));
}
