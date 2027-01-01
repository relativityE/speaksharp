// SELECT-only exact T2 pre/postflight. Does not apply or repair migration history.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import console from 'node:console';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXACT_MIGRATION_ALLOWLIST } from './lib/exactMigrationGate.mjs';
import { T2_VERSIONS, T2_INVENTORY, assertT2Sources, t2CatalogQuery,
  t2ExpectedCatalog, assertT2Catalog, t2DisabledQuery, assertT2Disabled, t2LedgerQuery, t2AdmissionQuery,
  t2ReleaseLedgerQuery, t2ReleaseContract, t2EdgeReleaseContract, t2ReleaseSnapshotQuery, assertT2ReleaseSnapshot,
  t2BeforeDeletionOffQuery, assertT2BeforeDeletionOff } from './lib/t2MigrationPostflight.mjs';

try {
  const [mode, version] = process.argv.slice(2);
  const args = process.env.DB_URL ? [process.env.DB_URL] : [];
  const read = query => execFileSync('psql', [...args, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', query], {
    encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PGOPTIONS: `${process.env.PGOPTIONS || ''} -c default_transaction_read_only=on` },
  }).trim().split('\n');
  if (mode === 'verify' && ['release', 'edge-release', 'account-closure-release', 'coaching-checks-release', 'focus-partial-release',
    'review-evidence-release', 'claude-provider-release', 'coaching-fallback-release', 'take-crosses-expiry-release',
    'at-cap-lease-release', 'at-cap-first-completion-release', 'closed-tab-checkpoint-release', 'before-deletion-off'].includes(version)) {
    const candidate = read(`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; ${t2ReleaseLedgerQuery()} COMMIT;`);
    if (candidate.length !== 1) throw new Error('incomplete T2 release ledger');
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const contract = version === 'release' ? t2ReleaseContract(root, candidate[0], { catalogContext: 'retained-production' })
      : t2EdgeReleaseContract(root, candidate[0]);
    if ((version === 'coaching-checks-release' || version === 'before-deletion-off' || (version === 'edge-release' && process.env.REQUIRE_COACHING_CHECKS === '1'))
      && !contract.coachingChecks) {
      throw new Error('T2 coaching checks migration must be installed before this release');
    }
    if (version === 'focus-partial-release' && !contract.focusPartial) {
      throw new Error('T2 Focus Points partial coverage migration must be installed for this verification');
    }
    if (version === 'review-evidence-release' && !contract.reviewEvidence) {
      throw new Error('T2 review evidence migration must be installed for this verification');
    }
    if (version === 'claude-provider-release' && !contract.claudeProvider) {
      throw new Error('T2 Claude provider migration must be installed for this verification');
    }
    if (version === 'coaching-fallback-release' && !contract.coachingFallback) {
      throw new Error('T2 coaching fallback migration must be installed for this verification');
    }
    // #1900 / J1.e: the take-crosses-expiry postflight proves the release ledger with 20261205030000 as its last row.
    if (version === 'take-crosses-expiry-release' && !contract.takeCrossesExpiry) {
      throw new Error('T2 take-crosses-expiry migration must be installed for this verification');
    }
    // #2079: the at-cap lease postflight proves the release ledger with 20261205160000 as its last row, directly after #1900's.
    if (version === 'at-cap-lease-release' && !contract.atCapLease) {
      throw new Error('T2 at-cap lease migration must be installed for this verification');
    }
    // #2090: the at-cap first-completion postflight proves the release ledger with 20261207140000 as its last row, directly after #2079's.
    if (version === 'at-cap-first-completion-release' && !contract.atCapFirstCompletion) {
      throw new Error('T2 at-cap first-completion migration must be installed for this verification');
    }
    // J5.c: the closed-tab checkpoint postflight proves the release ledger with 20261208010000 as its last row, directly after #2090's.
    if (version === 'closed-tab-checkpoint-release' && !contract.closedTabCheckpoint) {
      throw new Error('T2 closed-tab checkpoint migration must be installed for this verification');
    }
    // The account-closure-only route (deletion rollout step 5) is admitted ONLY on the post-129 ledger, whose snapshot
    // also proves the settlement function exact and completion OFF and unbound. Any other ledger fails closed here.
    if (version === 'account-closure-release' && contract.profile !== 'post-129-completion-settlement') {
      throw new Error('T2 account-closure release requires the post-129 completion settlement ledger');
    }
    // An Edge release that switches account deletion off itself reads this first, so a problem is found while deletion is still on.
    // It proves everything `edge-release` proves except that deletion is off; `edge-release` proves that too, after the switch-off.
    const evidence = version === 'before-deletion-off' ? assertT2BeforeDeletionOff(contract, read(t2BeforeDeletionOffQuery(contract)))
      : assertT2ReleaseSnapshot(contract, read(t2ReleaseSnapshotQuery(contract)));
    console.log(JSON.stringify({ mode, version, ...evidence, sourcePins: contract.pins,
      scope: 'read-only installed release catalog; no activation or customer-flow proof' }));
  } else {
  const expected = t2ExpectedCatalog(mode, version);
  const sources = Object.fromEntries(T2_VERSIONS.map(target => {
    const entry = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === target);
    return [target, readFileSync(new URL(`../backend/supabase/migrations/${entry.file}`, import.meta.url), 'utf8')];
  }));
  assertT2Sources(sources);
  const completionPresent = version === 'release' || (version === T2_VERSIONS.at(-1) && mode === 'after');
  const admissionEnforced = version === 'release' || T2_VERSIONS.indexOf(version) > 3
    || (T2_VERSIONS.indexOf(version) === 3 && mode === 'after');
  const result = read(
    `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=public,pg_temp;\n${t2CatalogQuery(T2_INVENTORY)}\n${t2DisabledQuery(completionPresent)}\n${t2LedgerQuery(mode, version)}\n${t2AdmissionQuery(admissionEnforced)}\nCOMMIT;`);
  if (result.length !== 4) throw new Error('incomplete T2 catalog evidence');
  const catalog = assertT2Catalog(result[0], expected);
  const disabled = assertT2Disabled(result[1], completionPresent);
  if (result[2] !== 'true') throw new Error('T2 migration ledger prerequisite failed');
  if (result[3] !== 'true') throw new Error('T2 recording admission prerequisite failed');
  console.log(JSON.stringify({ mode, version, catalog, disabled, passed: true }));
  }
} catch (error) {
  // Errors name only catalog objects, never database output or connection data.
  const reason = error instanceof Error && /^(T2 |invalid T2|incomplete T2)/.test(error.message)
    ? error.message : 'T2 catalog verification could not execute';
  console.error(reason + '; application/release remains held');
  process.exitCode = 1;
}
