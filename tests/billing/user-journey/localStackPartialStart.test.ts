// Nightly run 51690450753: `supabase start` stopped part-way (a migration refused), the identity was never captured,
// destruction could not be proven, and the deletion leg's next_safe=false held J2, J9.a and J6. Review, 25 Dec: "verify
// destruction of the exact owned stack even on partial startup; absence of an identity alone is not proof."
// Offline: Docker is a fake; nothing runs.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { test } from 'vitest';
import { finaliseDeletionReceipt } from './deletionReceipt.mjs';
import { destructionDefects, finaliseLocalStackReceipt } from './localStackReceipt.mjs';
import { REQUIRED_STEPS } from './journeySteps.mjs';
import { createHash } from 'node:crypto';
import { capturePartialStackIdentity, captureStackIdentity, verifyStackDestroyed, type DockerAnswer, type PartialStackDestroyed } from './localStackResources.mjs';

const { legProof } = createRequire(import.meta.url)('../../../tools/cloud-test/nightly/leg-proof.cjs');
const RUN = '51690450753';
const PROJECT = `billing-local-stack-${RUN}-1`;
const RELEASE = '9'.repeat(40);
const ok = (stdout = ''): DockerAnswer => ({ code: 0, stdout, stderr: '' });
const missing = (kind: string): DockerAnswer => ({ code: 1, stdout: '', stderr: `Error: No such ${kind}: x` });
type Kind = 'container' | 'volume' | 'network';

/** This run's stack after a start that stopped part-way: containers exist, the database does not answer its identity. */
function partialDaemon(alive: boolean, held: Partial<Record<Kind, string[]>> = {}) {
  const resources: Record<Kind, string[]> = {
    container: alive ? ['c_db'] : [], volume: alive ? [`supabase_db_${PROJECT}`] : [], network: alive ? ['n_net'] : [], ...held };
  return (args: string[]): DockerAnswer => {
    const listed = (kind: Kind) => ok(resources[kind].map(r => `${r}\n`).join(''));
    if (args[0] === 'ps') return listed('container');
    if (args[0] === 'volume' && args[1] === 'ls') return listed('volume');
    if (args[0] === 'network' && args[1] === 'ls') return listed('network');
    if (args[0] === 'container' && args[1] === 'inspect' && args[2] === '--format') {
      if (args[4] === `supabase_db_${PROJECT}`) return resources.container.includes('c_db') ? ok(`c_db /supabase_db_${PROJECT} ${PROJECT}\n`) : missing('container');
      return resources.container.includes(args[4]) ? ok(`${PROJECT}\n`) : missing('container');
    }
    if (args[0] === 'exec') return { code: 1, stdout: '', stderr: 'database system is starting up' };
    if (args[1] === 'inspect') return resources[args[0] as Kind].includes(args[2]) ? ok('[{}]') : missing(args[0]);
    throw new Error(`unexpected docker call: ${args.join(' ')}`);
  };
}

const partial = () => capturePartialStackIdentity(PROJECT, partialDaemon(true));
const combined = (identity: unknown, destruction: unknown, stackDestroyed: string) => finaliseDeletionReceipt(null,
  { journeys: 'skipped', stackStopped: 'success', stackDestroyed, stripeClean: 'success' },
  { release: RELEASE, stackRun: PROJECT, destruction, identity });
const nextSafe = (d: unknown) => legProof({ kind: 'sandbox-deletion', binding: { runId: RUN, attempt: 1, orchestrationSha: RELEASE },
  testStep: 'failure', bytes: Buffer.from(JSON.stringify(d)) });

test('before: on that partial stack the full capture fails, so nothing was recorded and teardown is unproven', () => {
  assert.throws(() => captureStackIdentity(PROJECT, partialDaemon(true)), /LOCAL_STACK:database_identity_unreadable/);
  assert.throws(() => verifyStackDestroyed(null, PROJECT, partialDaemon(false)), /LOCAL_STACK:identity_missing/);
  const d = combined(null, null, 'failure');
  assert.equal(d.stackDestroyed, 'NOT_PROVEN');
  assert.deepEqual(nextSafe(d), { nextSafe: false, reason: 'sandbox-teardown-unverified' });
});

test('after: a partial start is recorded before stop and proven destroyed after it; the deletion legs still fail', () => {
  const identity = partial();
  assert.deepEqual({ ...identity }, { schema: 'billing-local-stack-identity/partial-v1', project: PROJECT, startup: 'partial',
    database: { container: 'c_db', volume: `supabase_db_${PROJECT}`, systemIdentifier: null },
    containers: ['c_db'], volumes: [`supabase_db_${PROJECT}`], networks: ['n_net'] });
  const destruction = verifyStackDestroyed(identity, PROJECT, partialDaemon(false)) as unknown as PartialStackDestroyed;
  assert.equal(destruction.startup, 'partial');
  assert.equal(destruction.databaseSystemIdentifier, null);
  assert.deepEqual(destructionDefects(destruction, PROJECT, identity), []);
  const d = combined(identity, destruction, 'success');
  assert.equal(d.stackDestroyed, 'PASSED');
  assert.deepEqual(d.legs, { 'J1.f': 'NOT_PROVEN', 'J7.d': 'NOT_PROVEN' });
  assert.equal(d.result, 'NOT_PROVEN');
  assert.deepEqual(nextSafe(d), { nextSafe: true, reason: 'sandbox-teardown-verified' });
});

test('negative controls: an unproven cleanup after a partial start still blocks the later legs', () => {
  const identity = partial();
  // A recorded resource still present after stop.
  assert.throws(() => verifyStackDestroyed(identity, PROJECT, partialDaemon(false, { volume: [`supabase_db_${PROJECT}`] })), /LOCAL_STACK:volume_remains/);
  // A start that left nothing findable records nothing: no file, no proof.
  assert.throws(() => capturePartialStackIdentity(PROJECT, partialDaemon(false)), /LOCAL_STACK:container_selector_matched_nothing/);
  const destruction = verifyStackDestroyed(identity, PROJECT, partialDaemon(false));
  for (const [label, id, proof] of [
    ['no identity', null, destruction],
    ['no proof', identity, null],
    ['partial proof against a full identity', { ...identity, schema: 'billing-local-stack-identity/v1', database: { ...identity.database, systemIdentifier: '7' } }, destruction],
    ['proof claims a database identifier', identity, { ...destruction, databaseSystemIdentifier: '7' }],
    ['full proof against a partial identity', identity, { ...destruction, startup: undefined }],
  ] as const) {
    const d = combined(id, proof, 'success');
    assert.equal(d.stackDestroyed, 'NOT_PROVEN', label);
    assert.deepEqual(nextSafe(d), { nextSafe: false, reason: 'sandbox-teardown-unverified' }, label);
  }
});


test('negative control: a partial start proves teardown only; even an all-passing receipt never passes a deletion or billing leg', () => {
  const identity = partial();
  const destruction = verifyStackDestroyed(identity, PROJECT, partialDaemon(false));
  const ref = (id: string) => createHash('sha256').update(id, 'utf8').digest('hex');
  const account = (leg: string, route: string, id: string) => ({ leg, route, accountRef: ref(id), closurePhase: 'completed', authUserAbsent: true,
    residueVerified: true, fallbackCleanup: 'NOT_RUN', entryReached: true, verificationObserved: true, terminalUi: 'deleted', signInRefused: true,
    retainedData: 'PASS', retainedGaps: [],
    ownerBound: true, pagesClosed: true, ...(leg === 'J7.d' ? { resignup: 'PASS', resignupPath: 'admin_create', resignupReasons: [] } : { resignup: 'NOT_RUN', resignupPath: 'none', resignupReasons: [] }) });
  const deletion = { schema: 'account-deletion-local/v4', testedRelease: RELEASE, stackRun: PROJECT, stripeMode: 'test',
    accounts: [account('J1.f', 'trial_wall', 'u1'), account('J7.d', 'account_page', 'u2')] };
  const clean = { journeys: 'success', stackStopped: 'success', stackDestroyed: 'success', stripeClean: 'success' };
  const d = finaliseDeletionReceipt(deletion, clean, { release: RELEASE, stackRun: PROJECT, destruction, identity });
  assert.equal(d.stackDestroyed, 'PASSED', 'teardown is still proven');
  assert.deepEqual(d.legs, { 'J1.f': 'NOT_PROVEN', 'J7.d': 'NOT_PROVEN' });
  assert.equal(d.result, 'NOT_PROVEN');
  assert.ok(d.defects.run.includes('partial_start_teardown_only'));
  const journey = { schema: 'billing-user-journey/v1', journey: 'conversion', stripeMode: 'test', result: 'PENDING_STACK_DESTRUCTION',
    steps: REQUIRED_STEPS.conversion.map(step => ({ step, result: 'PASSED' })), failureStage: null, reason: null,
    cleanup: 'PENDING_STACK_DESTRUCTION', billingRowResidue: 'NOT_READ_REQUIRES_STACK_DESTRUCTION_PROOF',
    accountRemoval: 'AUTH_DELETE_NOT_RUN_REQUIRES_STACK_DESTRUCTION', testedRelease: RELEASE, stackRun: PROJECT };
  const b = finaliseLocalStackReceipt([journey], { stackStopped: 'success', stackDestroyed: 'success', stripeClean: 'success' },
    { journey: 'conversion', release: RELEASE, stackRun: PROJECT, receiptSha256: 'f'.repeat(64), destruction, identity });
  assert.equal(b.stackDestroyed, 'PASSED');
  assert.equal(b.result, 'NOT_PROVEN');
  assert.ok(b.defects.includes('partial_start_teardown_only'));
});
