// SELECT-only exact pre/postflight for J5.c (20261208010000); the workflow independently verifies the production pooler.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertClosedTabCheckpointSnapshot, closedTabCheckpointContract, closedTabCheckpointSnapshotQuery, closedTabCronQuery }
  from './lib/closedTabTakeCheckpointMigrationPostflight.mjs';

const read = query => execFileSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', query], {
  encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  env: { ...process.env, PGOPTIONS: '-c default_transaction_read_only=on -c search_path=pg_catalog' },
});

try {
  const [mode, version, receipt, ...extra] = process.argv.slice(2);
  if (!isAbsolute(receipt || '') || extra.length) throw new Error('closed-tab checkpoint absolute receipt path required');
  const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
  const contract = closedTabCheckpointContract(root, mode, version);
  const endpoint = ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER'].map(key => process.env[key]);
  if (endpoint.some(value => !value) || process.env.DB_URL || process.env.PGSERVICE || process.env.PGHOSTADDR) {
    throw new Error('closed-tab checkpoint expected explicit pooler connection');
  }
  const endpointSha256 = createHash('sha256').update(JSON.stringify(endpoint)).digest('hex');
  const prior = mode === 'after' ? JSON.parse(readFileSync(receipt, 'utf8')) : undefined;
  if (mode === 'after') {
    if (prior?.version !== version || prior?.targetSha256 !== contract.targetSha256 || prior?.endpointSha256 !== endpointSha256) {
      throw new Error('closed-tab checkpoint before receipt missing or for another source/endpoint');
    }
    assertClosedTabCheckpointSnapshot({ ...contract, mode: 'before' }, prior.snapshot);
  }
  const snapshot = JSON.parse(read(closedTabCheckpointSnapshotQuery()));
  // cron.job exists only with pg_cron; without it the assertion refuses on the extension, not on a failed read.
  snapshot.cron.jobs = snapshot.cron?.extension && snapshot.cron?.jobTable ? JSON.parse(read(closedTabCronQuery())) : null;
  const result = assertClosedTabCheckpointSnapshot(contract, snapshot, prior?.snapshot);
  if (mode === 'before') writeFileSync(receipt, JSON.stringify({ version, targetSha256: contract.targetSha256, endpointSha256, snapshot }),
    { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ ...result, scope: 'installed catalog only; no checkpoint, settle, expiry, save or usage RPC invoked' }));
} catch (error) {
  const reason = /^closed-tab checkpoint /.test(error.message || '') ? error.message : 'closed-tab checkpoint verification could not execute';
  console.error(`${reason}; migration/release remains held`);
  process.exitCode = 1;
}
