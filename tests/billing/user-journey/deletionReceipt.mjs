// Combined receipt for J1.f and J7.d on the disposable billing stack. No network, no secrets, no account ids.
//
// The billing finalizer (localStackReceipt.mjs) counts a test account as gone because the whole stack was destroyed.
// That can never count as deletion: a run that never deleted anyone would still end with an empty, destroyed stack.
// So deletion is scored here, per leg, from what the spec read BEFORE teardown, and each leg also needs the same
// checked teardown, destruction proof and Stripe residue check the billing journeys need. Anything missing, unknown,
// shared between the two accounts or failed is NOT_PROVEN.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { destructionDefects } from './localStackReceipt.mjs';
import { PROJECT_PATTERN } from './localStackResources.mjs';

export const DELETION_RECEIPT_SCHEMA = 'account-deletion-local/v4';
/** Each leg is its own account, reached from its own entry route. */
export const DELETION_LEGS = Object.freeze({ 'J1.f': 'trial_wall', 'J7.d': 'account_page' });
/**
 * The legs one run was asked for: both, unless a selected nightly launched exactly one of them. Each leg is its own test on its own account, so
 * one can run without the other on the same kind of disposable stack. Anything but the two leg names, 'both' or nothing is an error.
 */
export function deletionLegsFor(raw) {
  if (raw === undefined || raw === '' || raw === 'both') return Object.keys(DELETION_LEGS);
  if (!Object.hasOwn(DELETION_LEGS, `${raw}`)) throw new Error('unknown deletion leg');
  return [`${raw}`];
}
export const DELETION_RECEIPT_KEYS = Object.freeze(['accounts', 'schema', 'stackRun', 'stripeMode', 'testedRelease']);
/**
 * One account's evidence, read from the stack before teardown:
 * - accountRef: sha256 of the run's user id (never the id itself), so the two legs can be told apart;
 * - closurePhase: the closure attempt's phase, which must be terminal ('completed');
 * - authUserAbsent: the Auth user row is gone;
 * - residueVerified: the shipped `verify_account_closure_residue` answered true for that user;
 * - fallbackCleanup: 'NOT_RUN'. If the run's own cleanup helper touched this account, the zero is the helper's, not the
 *   product's, so the leg can never pass (Sam: fallback cleanup never earns a PASS).
 * And what the BROWSER observed for that account (Sam on a718da25: backend deletion alone is not the journey):
 * - entryReached: the leg's own entry (wall or Account page) opened /account/delete;
 * - verificationObserved: the one deletion link arrived in Mailpit for this address, was opened, and the final delete was pressed;
 * - terminalUi: the page's own final message; only 'deleted' passes.
 * - ownerBound: the signed-in browser session was this same account (accountRef's), read before the deletion was asked for;
 * - pagesClosed: every page the leg opened has closed.
 * And both sides of the retention promise, read before any fallback (accountDeletionJourney.ts RETENTION_POLICY):
 * - signInRefused: a real password sign-in with the account's own credentials was refused by Auth after deletion;
 * - retainedData: 'PASS' only when every record type still tied to the user is one the policy allows ('GAP' names a type the
 *   policy does not, 'FAIL' a broken promise, 'UNREAD' an unreadable count); retainedGaps lists the GAP types by name.
 * And, for J7.d only, the re-signup check (accountDeletionJourney.ts reuseVerdict), scored here and not only in the spec:
 * - resignup: 'PASS' is required ('FAIL' a broken promise, 'HOLD'/'NOT_RUN' unproven); resignupReasons are its fixed words;
 * - resignupPath: how the second account was made. 'admin_create' proves what the signup trigger writes, not the person's
 *   own signup form, and the combined receipt says which one this run proved (resignupProof).
 * J1.f must carry 'NOT_RUN', 'none' and no reasons.
 * authUserAbsent, residueVerified, signInRefused, ownerBound and pagesClosed are true, false (read, and wrong) or null (never read).
 */
export const DELETION_ACCOUNT_KEYS = Object.freeze(['accountRef', 'authUserAbsent', 'closurePhase', 'entryReached', 'fallbackCleanup', 'leg',
  'ownerBound', 'pagesClosed', 'residueVerified', 'resignup', 'resignupPath', 'resignupReasons', 'retainedData', 'retainedGaps', 'route', 'signInRefused', 'terminalUi',
  'verificationObserved']);
/** The leg that must re-sign-up the deleted address (Sam's re-signup check); every other leg must not have run it. */
export const RESIGNUP_LEG = 'J7.d';
export const RESIGNUP_PATHS = Object.freeze(['admin_create', 'user_signup']);
const RETAINED_DEFECT = Object.freeze({ GAP: 'retained_data_gap', FAIL: 'retained_data_violation' });
const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sameKeys = (value, keys) => isObject(value) && Object.keys(value).sort().join(',') === keys.join(',');

/** Every reason one leg's account did not reach terminal deletion with zero residue. Empty = proven. */
function accountDefects(account, leg) {
  if (!sameKeys(account, DELETION_ACCOUNT_KEYS)) return ['account_shape'];
  const defects = [];
  if (account.route !== DELETION_LEGS[leg]) defects.push('route_mismatch');
  if (!SHA256.test(`${account.accountRef ?? ''}`)) defects.push('account_ref');
  if (account.closurePhase !== 'completed') defects.push('deletion_not_terminal');
  if (account.authUserAbsent !== true) defects.push(account.authUserAbsent === false ? 'auth_user_present' : 'auth_user_unread');
  if (account.residueVerified !== true) defects.push(account.residueVerified === false ? 'residue_not_zero' : 'residue_unread');
  if (account.fallbackCleanup !== 'NOT_RUN') defects.push('fallback_cleanup_ran');
  if (account.ownerBound !== true) defects.push(account.ownerBound === false ? 'owner_not_this_account' : 'owner_unread');
  if (account.pagesClosed !== true) defects.push(account.pagesClosed === false ? 'pages_left_open' : 'pages_unread');
  if (account.entryReached !== true) defects.push('entry_not_reached');
  if (account.verificationObserved !== true) defects.push('verification_not_observed');
  if (account.terminalUi !== 'deleted') defects.push(account.terminalUi === 'none' ? 'terminal_ui_none_seen' : 'terminal_ui_not_deleted');
  if (account.signInRefused !== true) defects.push(account.signInRefused === false ? 'sign_in_not_refused' : 'sign_in_unread');
  if (account.retainedData !== 'PASS') defects.push(Object.hasOwn(RETAINED_DEFECT, `${account.retainedData}`) ? RETAINED_DEFECT[account.retainedData] : 'retained_data_unread');
  // A GAP must name its types and a PASS names none (a FAIL may also carry gaps); each is a schema.table.column name only.
  if (!Array.isArray(account.retainedGaps) || !account.retainedGaps.every((t) => /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(`${t}`))
    || (account.retainedData === 'GAP' && account.retainedGaps.length === 0)
    || (account.retainedData === 'PASS' && account.retainedGaps.length > 0)) defects.push('retained_gaps_shape');
  const reasons = account.resignupReasons;
  const reasonsOk = Array.isArray(reasons) && reasons.every((r) => /^[a-z][a-z_]*$/.test(`${r}`));
  if (leg === RESIGNUP_LEG) {
    if (!reasonsOk || !['PASS', 'FAIL', 'HOLD', 'NOT_RUN'].includes(account.resignup)
      || (account.resignup === 'PASS' && reasons.length > 0) || ((account.resignup === 'FAIL' || account.resignup === 'HOLD') && reasons.length === 0)) defects.push('resignup_shape');
    // reuseVerdict lists product failures before its own second account's cleanup: cleanup first means nothing else failed.
    else if (account.resignup === 'FAIL') defects.push(reasons[0] === 'resignup_cleanup_unverified' ? 'resignup_cleanup_unverified' : 'resignup_failed');
    else if (account.resignup !== 'PASS') defects.push('resignup_not_proven');
    // A PASS must say how the second account was made; an unnamed path proves neither the trigger nor the signup form.
    if (account.resignup === 'PASS' && !RESIGNUP_PATHS.includes(account.resignupPath)) defects.push('resignup_path_unrecorded');
  } else if (account.resignup !== 'NOT_RUN' || account.resignupPath !== 'none' || !reasonsOk || reasons.length > 0) defects.push('resignup_unexpected');
  return defects;
}

/**
 * @param {unknown} receipt the spec's deletion receipt (written before teardown)
 * @param {{ journeys?: string, stackStopped?: string, stackDestroyed?: string, stripeClean?: string }} checks GitHub step outcomes;
 *   `journeys` is the Playwright step's own outcome, which must be 'success' (a failed browser assertion is never a pass)
 * @param {{ release?: string, stackRun?: string, destruction?: unknown, identity?: unknown, legs?: string }} expected `legs`: the one leg
 *   this run was asked for (deletionLegsFor). The combined receipt then names it as `onlyLeg` and scores nothing for the other.
 */
export function finaliseDeletionReceipt(receipt, checks, expected = {}) {
  const asked = deletionLegsFor(expected.legs);
  const one = asked.length === 1;
  const outcome = (value) => (value === 'success' ? 'PASSED' : 'NOT_PROVEN');
  const teardown = {
    stackStopped: outcome(checks?.stackStopped),
    stackDestroyed: outcome(checks?.stackDestroyed),
    stripeFixturesRemoved: outcome(checks?.stripeClean),
  };
  const destruction = destructionDefects(expected.destruction, expected.stackRun, expected.identity);
  if (destruction.length) teardown.stackDestroyed = 'NOT_PROVEN';

  const run = [];
  // A partial start proves teardown only: no leg can pass on it, whatever the receipt or the step outcomes say.
  if (expected.identity?.startup === 'partial' || expected.destruction?.startup === 'partial') run.push('partial_start_teardown_only');
  if (checks?.journeys !== 'success') run.push('journey_step_failed');
  if (!sameKeys(receipt, DELETION_RECEIPT_KEYS)) run.push('receipt_shape');
  if (receipt?.schema !== DELETION_RECEIPT_SCHEMA) run.push('receipt_schema');
  if (receipt?.stripeMode !== 'test') run.push('stripe_mode');
  if (!SHA.test(`${expected.release ?? ''}`) || receipt?.testedRelease !== expected.release) run.push('release_mismatch');
  if (!PROJECT_PATTERN.test(`${expected.stackRun ?? ''}`) || receipt?.stackRun !== expected.stackRun) run.push('stack_run_mismatch');

  const accounts = Array.isArray(receipt?.accounts) ? receipt.accounts : [];
  if (accounts.length !== asked.length) run.push('account_count');
  const refs = accounts.map((a) => (isObject(a) ? a.accountRef : undefined));
  if (new Set(refs).size !== refs.length) run.push('accounts_not_distinct');

  const torn = Object.values(teardown).every((value) => value === 'PASSED');
  const legs = {};
  const legDefects = {};
  for (const leg of asked) {
    const mine = accounts.filter((a) => isObject(a) && a.leg === leg);
    legDefects[leg] = mine.length === 1 ? accountDefects(mine[0], leg) : ['leg_account_count'];
    legs[leg] = run.length === 0 && torn && legDefects[leg].length === 0 ? 'PASSED' : 'NOT_PROVEN';
  }
  return {
    schema: 'account-deletion-combined/v1',
    release: SHA.test(`${expected.release ?? ''}`) ? expected.release : null,
    stackRun: PROJECT_PATTERN.test(`${expected.stackRun ?? ''}`) ? expected.stackRun : null,
    ...teardown,
    ...(one ? { onlyLeg: asked[0] } : {}),
    legs,
    // Stack destruction is cleanup of the run, never evidence that either account was deleted.
    accountRemoval: 'SCORED_FROM_PRE_TEARDOWN_DELETION_ONLY',
    // What the re-signup check proved, in its own words: the signup TRIGGER (service-key createUser) or the person's own
    // signup form. Never upgraded: a trigger proof is not a signup-flow proof.
    resignupProof: (() => {
      if (!asked.includes(RESIGNUP_LEG)) return 'NOT_SELECTED';
      const mine = accounts.filter((a) => isObject(a) && a.leg === RESIGNUP_LEG);
      if (mine.length !== 1 || mine[0].resignup !== 'PASS') return 'NOT_PROVEN';
      return mine[0].resignupPath === 'user_signup' ? 'USER_SIGNUP_FLOW' : mine[0].resignupPath === 'admin_create' ? 'SIGNUP_TRIGGER_ONLY' : 'NOT_PROVEN';
    })(),
    defects: { run: [...run, ...destruction], ...legDefects },
    result: Object.values(legs).every((value) => value === 'PASSED') ? 'PASSED' : 'NOT_PROVEN',
  };
}

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

// CLI: node deletionReceipt.mjs --receipt <f> --destruction <f> --identity <f> --release <sha> --run <project>
//        --journeys <outcome> --stack-stopped <outcome> --stack-destroyed <outcome> --stripe-clean <outcome> [--legs <J1.f|J7.d|both>]
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const names = ['receipt', 'destruction', 'identity', 'release', 'run', 'journeys', 'stack-stopped', 'stack-destroyed', 'stripe-clean', 'legs'];
  let values = {};
  try {
    ({ values } = parseArgs({ options: Object.fromEntries(names.map(n => [n, { type: 'string' }])), strict: true }));
  } catch { values = {}; }
  const combined = finaliseDeletionReceipt(readJson(values.receipt ?? ''),
    { journeys: values.journeys, stackStopped: values['stack-stopped'], stackDestroyed: values['stack-destroyed'], stripeClean: values['stripe-clean'] },
    { release: values.release, stackRun: values.run, destruction: readJson(values.destruction ?? ''),
      identity: readJson(values.identity ?? ''), legs: values.legs });
  process.stdout.write(`${JSON.stringify(combined, null, 2)}\n`);
  process.exitCode = combined.result === 'PASSED' ? 0 : 1;
}
