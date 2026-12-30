#!/usr/bin/env node
/** Local, read-only shadow assessment. The existing Gate 4 remains authoritative. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parseOsvJson } from './lib/sca-gate.mjs';
import { productionLockInventory, classifyProductionHigh } from './lib/sca-production-high.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
try {
  const [file, expectedLockSha, ...extra] = process.argv.slice(2);
  if (!file || !/^[0-9a-f]{64}$/.test(expectedLockSha ?? '') || extra.length) {
    throw new Error('Usage: node scripts/sca-production-high-report.mjs <OSV JSON from same lockfile> <recorded lock SHA-256>');
  }
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'));
  if (sha(lock) !== expectedLockSha) throw new Error('Lockfile does not match the recorded scanner lock SHA');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const run = args => execFileSync('pnpm', args, { cwd:root, encoding:'utf8', maxBuffer:32*1024*1024 });
  if (`pnpm@${run(['--version']).trim()}` !== manifest.packageManager) throw new Error('Pinned pnpm version required');
  const graph = JSON.parse(run(['list','--prod','--depth','Infinity','--json','--lockfile-only']));
  const raw = readFileSync(file,'utf8');
  const report = classifyProductionHigh(parseOsvJson(raw), productionLockInventory(graph, manifest));
  if (sha(readFileSync(join(root,'pnpm-lock.yaml'))) !== expectedLockSha) throw new Error('Lockfile changed during assessment');
  console.log(JSON.stringify({scope:'shadow classification of reported alerts only; zero alerts or packages do not establish coverage; no release verdict',inputProvenance:'UNVERIFIED: caller-attested lock hash; scan output not bound to lockfile by trusted producer',gateStatus:'NOT MEASURED',lockSha256:expectedLockSha,scannerOutputSha256:sha(raw),...report},null,2));
} catch (e) {
  console.error(`[sca-production-high] NOT MEASURED: ${e.message}`);
  process.exitCode = 2;
}
