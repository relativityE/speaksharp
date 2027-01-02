import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAIN_PROFILES, MAIN_MIGRATION_SNAPSHOT, buildMainU1ReplayPlan, parseMainProofArguments,
  observeC1ReleaseCatalog, QUALIFICATION_T2_CHANGES, assertQualificationDrift, NATIVE_PROOF_PORTS, nativeProofConfig,
  assertPortsOutsideEphemeralRange, assertProofPortsFree } from './account-closure-full-chain.mjs';
import net from 'node:net';
import { T2_VERSIONS, t2ReleaseContract } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { c1CatalogQuery } from '../../scripts/lib/c1MigrationPostflight.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => readFileSync(join(root, path), 'utf8');

// Protocol controls only. The workflow must separately produce actual native
// post127/128 receipts; these fakes never count as database evidence.
for (const stage of [127, 128]) test(`post${stage} observer requires real validator results and separate restored negative controls`, () => {
  const ledger = [...T2_VERSIONS, '20261024083000', ...(stage === 128 ? ['20261025021046'] : [])];
  const contract = t2ReleaseContract(root, ledger);
  const production = t2ReleaseContract(root, ledger, { catalogContext: 'retained-production' });
  const rows = [JSON.stringify(ledger), JSON.stringify(contract.expected),
    JSON.stringify({ billing_disabled: true, completion_disabled: true }), 'true',
    JSON.stringify({ checks: c1CatalogQuery(contract.c1).names.map(name => ({ name, ok: true })),
      activation: [{ policy_version: 'newest_one_v1', activated_at: null }] }), 'true'];
  const changed = { ...contract.expected,
    'function:public.persist_ai_suggestion_with_authority_v1(uuid, uuid, jsonb, text, text, text, date, integer, integer)': '0'.repeat(32) };
  const queries = [], receipts = [];
  const sql = query => {
    queries.push(query);
    if (query.includes('ROLLBACK') && (query.includes('REVOKE EXECUTE ON FUNCTION public.record_progress_evaluation')
      || query.includes('REVOKE EXECUTE ON FUNCTION public.sessions_set_transcript_state'))) {
      const catalog = { ...contract.expected };
      for (const [name, signature] of [['record_progress_evaluation', 'uuid'], ['sessions_set_transcript_state', '']]) {
        const key = `function:public.${name}(${signature})`;
        if (query.includes(`REVOKE EXECUTE ON FUNCTION public.${name}`)) catalog[key] = production.expected[key];
      }
      if (query.includes('TO anon;') || query.includes('WITH GRANT OPTION')) {
        catalog['function:public.record_progress_evaluation(uuid)'] = '0'.repeat(32);
      }
      const altered = [...rows]; altered[1] = JSON.stringify(catalog); return altered.join('\n');
    }
    if (query.includes('ROLLBACK') && query.includes('CREATE FUNCTION public.settle_account_completion_billing_v1')) {
      const partial = [...rows]; partial[5] = 'false'; return partial.join('\n');
    }
    if (query.includes('ROLLBACK')) return JSON.stringify(changed);
    if (!query.includes('objects AS')) return JSON.stringify(ledger);
    if (!query.includes('checks AS')) return JSON.stringify(contract.expected);
    return rows.join('\n');
  };
  const result = observeC1ReleaseCatalog({ sql, root, stage, retain: value => receipts.push(value) });
  assert.equal(result.result.passed, true);
  assert.equal(result.restored, true);
  assert.equal(result.legacy126Rejected, true);
  assert.deepEqual(result.negatives.map(row => row.name), ['restored-service-execute', 'changed-delete-guard-body']);
  assert.equal(receipts.at(-1).status, 'PASS');
  assert.equal(receipts[0].status, 'INCOMPLETE');
  assert.equal(queries.filter(query => query.includes('ROLLBACK')).length, stage === 128 ? 9 : 4);
  assert.equal(queries.filter(query => query.includes('checks AS')).length, stage === 128 ? 9 : 4);
  assert.deepEqual(result.inheritedAclContexts.map(row => [row.name, row.accepted]), stage === 128 ? [
    ['retained-production-pair', true], ['mixed-progress-only', false], ['mixed-state-only', false],
    ['retained-extra-role', false], ['retained-grantable', false],
  ] : []);
  assert.deepEqual(result.absenceNegatives.map(row => row.name), ['actual129-without-ledger', 'known129-family-overload']);
  const broken = [...rows]; broken[3] = 'false';
  const failed = [];
  assert.throws(() => observeC1ReleaseCatalog({ root, stage, retain: value => failed.push(value),
    sql: query => query.includes('objects AS') ? broken.join('\n') : JSON.stringify(ledger) }), /admission prerequisite/);
  assert.equal(failed.at(-1).status, 'FAIL');
  assert.deepEqual(failed.at(-1).rows, broken);
  assert.ok(failed.every(value => value.status !== 'PASS'));
});

test('post-C1 native readbacks precede billing129 and do not relabel the historical seven-state observer', () => {
  const driver = read('tests/db/account-closure-full-chain.mjs');
  const historicalFinish = driver.indexOf('nativeT2Catalog.finish()');
  const fence = driver.indexOf('stage: 127,');
  const retention = driver.indexOf('stage: 128,');
  const billing = driver.indexOf('const billing=MAIN_COMPLETION_BILLING_MIGRATION;');
  assert.ok(historicalFinish < fence && fence < retention && retention < billing);
  assert.ok(driver.includes("'t2-release-post127.json'"));
  assert.ok(driver.includes("'t2-release-post128.json'"));
});

test('edited-take behavior uses the real post128 chain and cannot PASS before owned teardown', () => {
  const driver = read('tests/db/account-closure-full-chain.mjs');
  const hook = driver.indexOf('runRequiredEditedTakeProof({');
  assert.ok(hook > driver.indexOf('stage: 128,'));
  assert.ok(hook < driver.indexOf('const billing=MAIN_COMPLETION_BILLING_MIGRATION;'));
  const finalize = driver.lastIndexOf('const observed = finalizeEditedTakeProof(');
  assert.ok(finalize > driver.lastIndexOf('cleanupOwned({ id, stage, networkName, subnet })'));
  assert.ok(driver.includes("assert.equal(existsSync(editedTakeReceipt), false, 'stale edited-take receipt refused')"));
  assert.ok(driver.includes('parentPassed: !primaryError && !cleanupError'));
  assert.ok(driver.includes("assert.equal(observed.status, 'PASS'"));
  assert.ok(driver.includes('editedTakeReached = true;'));
  assert.ok(driver.includes('if (editedTakeReached) {'));
  assert.ok(!driver.includes('if (retentionT2 && existsSync(editedTakeReceipt))'));
});
// Independent pins reviewed from99585/e772, not values read back from the planner.
const U1 = Object.freeze({ name: '20261019010000_heartbeat_session_cap_keeps_take_open_1593.sql',
  version: '20261019010000', sha256: 'df02b867f5a4f29ee207a8b4359a82bb3b27abefd9eabe2eb5cd9960b4f0fb45' });
const ANALYTICS=Object.freeze({name:'20261018090000_analytics_summary_observed_filler_rate_1472.sql',
  version:'20261018090000',sha256:'72299dacc4bf2986b7d7e37299608de64fada0e4e70ba22aba4cee6d058d519f'});
const ACCOUNT = [
  {name:'20261018170000_account_closure_pending_checkout.sql',version:'20261018170000',sha256:'68eab9724083189f28eb7c048f259a80cedb9b3280801ee5f7b762c972f8dd19'},
  {name:'20261019055102_account_pending_recording_admission_1643.sql',version:'20261019055102',sha256:'e1f0534de3ca9b8ce9af291903064a6cf7c9c220db3354ab851a21eb31bd8ac4'},
  {name:'20261019202856_account_coaching_admission_1643.sql',version:'20261019202856',sha256:'f4acb882ce9a5d259b02b349461667c0d6c7a1b6b2d6548f59599e44e53b812e'},
  {name:'20261020230653_account_pending_completion_journal_1643.sql',version:'20261020230653',sha256:'76bffe1f7dc15efe487cd33faffbfd8d1b6c654a7b09508d427e53b4b88d83cf'},
];
// #1643 fence: pinned here independently of the planner's own constant.
const FENCE=Object.freeze({name:'20261024083000_account_coaching_unknown_fence_1643.sql',version:'20261024083000',
  sha256:'29548e27a0b33a303ff093569097367b1227251faff7e7df77af392cfa4b0d14'});
// Accepted retention SQL is pinned independently; extending the proof never changes its bytes.
const RETENTION=Object.freeze({name:'20261025021046_content_free_retention_evidence.sql',version:'20261025021046',
  sha256:'37af792f8abeeb0e073e229ec25cd294a20050058632f793c4635ba3af37f47d'});
// Corrected final SQL independently passed Sam's source review before this pin was added.
const BILLING=Object.freeze({name:'20261027192550_account_completion_billing_settlement.sql',version:'20261027192550',
  sha256:'398aa50b8db168acc0cee68a11a433b40bd3101af03e3051dcdc2c87b2bef45d'});
const baseTuplesSha256 = '601403209858cc31dba0f9125b1feebd535827d7e4bed469e2458e6ff7cda2b0';
const drain = '20261016180000_account_closure_drain_enforcement.sql';
const recovery = '20261017200000_checkout_rejection_recovery.sql';
const WITHHELD=Object.freeze({name:'20261110173548_account_coaching_local_retirement.sql',version:'20261110173548',
  sha256:'cc3ee4369dec74d2926557128a06265fb3019077b018cdc5dc848f055a6f8e04'});
const J6_RELOAD_GRACE=Object.freeze({name:'20261215170000_app_instance_reload_grace_j6.sql',version:'20261215170000',sha256:'7e92565cf58bd57195e2edfb932b0749c3d7bb05f22e5828c2c9425989b123a9'});
const FEEDBACK_FENCE_OPEN_LOCK=Object.freeze({name:'20261216190000_feedback_fence_open_owner_lock.sql',version:'20261216190000',sha256:'f4f49cbc039a339cae5767b8169a5eb953eab2c1b2bf915be95b158a77ed7567'});
const RUN_OWNED_START_RECOVERY=Object.freeze({name:'20261217013000_run_owned_interrupted_start_recovery.sql',version:'20261217013000',sha256:'01b78ee4b3618bc4f486ba88f8a49553ba899de1e7d8610b198e6366b43cd071'});
// The one J7.c recovery-pin repair: digest-pinned inventory only, like the recovery it repairs.
const RUN_OWNED_START_RECOVERY_REPIN=Object.freeze({name:'20261217140000_repin_run_owned_start_recovery_j7c.sql',
  version:'20261217140000',sha256:'f0ab32bb50726e3a2b38af3722cac729f226cd515c5afd9377795da6cb6eed7c'});
const RUN_OWNED_START_RECOVERY_REPIN_TYPED=Object.freeze({name:'20261217180000_repin_j7c_typed_window_constants.sql',
  version:'20261217180000',sha256:'045c63ca154b66a0197e46b9a4007286a1ac8283f50e0cb2707d8ef211ffb360'});
const currentRepositoryPhysical = readdirSync(join(root, 'backend/supabase/migrations')).filter(name => name.endsWith('.sql')).sort().map(name => ({
  name, version: name.match(/^(\d{8}|\d{14})_.+\.sql$/)?.[1] ?? null,
  sha256: hash(readFileSync(join(root, 'backend/supabase/migrations', name))),
}));
// Preserve historical fixture counts exactly. The separate current-inventory test verifies the new unrelated grant
// against every applicable profile, including an altered-byte refusal.
const GOAL_SYNC=Object.freeze({name:'20261224025117_goal_sync_weekly_column_grant_29.sql',version:'20261224025117',sha256:'d26ec1a88663819b563188a098ce0d3b1ac5e5124f492357bf2acd1a7a90b290'});
const TRIAL_RETRY_SAVE=Object.freeze({name:'20261224154000_trial_retry_save_same_admission_2079.sql',version:'20261224154000',sha256:'600eed6af17c8336860079a987c13de43f92c61b8cc39e6b4dc62682d0f1d725'});
const ONE_COACHING_GENERATION=Object.freeze({name:'20261224230000_one_coaching_generation_per_take.sql',version:'20261224230000',sha256:'a1aced43e977b83ca4bc0643b11b65cfc47bc0b2c8de2ea62227bd1253f9f406'});
const COACHING_CHARGED_DAY=Object.freeze({name:'20261225100000_coaching_quota_charged_day.sql',version:'20261225100000',sha256:'0feb78e884c99bf49f822e474d6d37d0bde15659409e84584b517b203d4eaf96'});
const FOCUS_DECIDED_BY=Object.freeze({name:'20261225140000_focus_point_decided_by.sql',version:'20261225140000',sha256:'c5d4e537d144fc98f863b2fd8ac246855f029f70c464a615af716b1a3bd56ac5'});
const TRANSCRIPT_POINTS=Object.freeze({name:'20261227180000_transcript_points.sql',version:'20261227180000',sha256:'92bcc97fcdf7f6b853de67d52947c4fefbec21d551d69be65f03bc4a9ed99b9d'});
// The feedback reply address and paying-customer deletion are digest-pinned inventory only; their own tests prove them separately.
const FEEDBACK_REPLY_EMAIL=Object.freeze({name:'20261227181000_feedback_reply_email.sql',version:'20261227181000',sha256:'194a1eccdad7bbb0ddd53d7ee9c925ea4e73635e3172aa89965df0b3956fa89d'});
const PAID_ACCOUNT_DELETION=Object.freeze({name:'20261227190000_account_deletion_for_paying_customers.sql',version:'20261227190000',sha256:'b60febd88c5d0444f9022db1e81e6d9ab32c5e3f935e4729bcfe92f29292fc6a'});
// The service-only grants are digest-pinned inventory only; the fresh-stack replay test proves them separately.
const SERVICE_ONLY_GRANTS=Object.freeze({name:'20261229210000_service_only_rpc_grants.sql',version:'20261229210000',sha256:'92354449dbf302324438a789f46e1918f7b140ef59c4b59d71d4c30316100f5c'});
const FINISHED_ZERO_FILLER=Object.freeze({name:'20261231140000_finished_zero_filler_count_is_evidence_1472.sql',version:'20261231140000',sha256:'6f99d68eab4db567b35ce1bb21ba1cbd4a08b0c651eb963f6554248b33305f7f'});
const COACHING_CHARGE_ONCE=Object.freeze({name:'20261231213500_coaching_charge_once_per_operation.sql',version:'20261231213500',sha256:'56e82ef407f1623e6e69a7e7399ec03fca4ea63bc1955010ef8480d4cebec977'});
const ONE_PACE_METHOD=Object.freeze({name:'20270102140000_analytics_summary_one_pace_method.sql',version:'20270102140000',sha256:'ad868fbde1fb4a669c68c879577c62ca72546e3b3fccd79cc8e252045cc17789'});
const REMOVE_SAVED_TRANSCRIPT=Object.freeze({name:'20270102150000_remove_saved_transcript.sql',version:'20270102150000',sha256:'3e25faf5b7a6741a26da7752f0c07f9ffa551f1684abd16470652f4d05230dd9'});
const repositoryPhysical=currentRepositoryPhysical.filter(row=>row.name!==GOAL_SYNC.name && row.name!==TRIAL_RETRY_SAVE.name && row.name!==ONE_COACHING_GENERATION.name && row.name!==COACHING_CHARGED_DAY.name
  && row.name!==FOCUS_DECIDED_BY.name && row.name!==TRANSCRIPT_POINTS.name
  && row.name!==FEEDBACK_REPLY_EMAIL.name && row.name!==PAID_ACCOUNT_DELETION.name
  && row.name!==SERVICE_ONLY_GRANTS.name && row.name!==FINISHED_ZERO_FILLER.name && row.name!==COACHING_CHARGE_ONCE.name && row.name!==ONE_PACE_METHOD.name && row.name!==REMOVE_SAVED_TRANSCRIPT.name);
const START_ABANDONMENT=Object.freeze({name:'20261112133000_recording_start_abandonment_1643.sql',
  version:'20261112133000',sha256:'37bbfd561ef825cae92fa6787adc87f786a97a6c219fc1941572a6dd714e158e'});
// #1829's refund follow-up table: outside the account-closure chain, pinned here independently of the planner.
const REFUND=Object.freeze({name:'20261112130000_stripe_refund_followups.sql',version:'20261112130000',
  sha256:'47fce28446a1e8f56c27dd10a6bb92e803a5907db0fd9d7fa67cbf11f9701fe8'});
// #1811 feedback fence: repository inventory only for every profile before main-feedback-fence-131.
const FEEDBACK_FENCE=Object.freeze({name:'20261114100000_rwt_feedback_fence_1811.sql',
  version:'20261114100000',sha256:'9aa48a5642765beb1c36f305ed62482bca67928d97bd5c1efeb1296e0c79176c'});
// #1863 payment wall: repository inventory only for every profile until its own ledger-12 stage exists.
const PAYMENT_WALL=Object.freeze({name:'20261114170000_payment_wall_product_access_1863.sql',
  version:'20261114170000',sha256:'407a49072c928ed52015d5d696791e4506a25468f9a71098db418b1f18cf3f59'});
// Reviewed #1835 bytes are physical inventory, not part of any historical replay profile.
const PRACTICE_PRIVACY=Object.freeze({name:'20261117105700_practice_privacy_choices_1835.sql',
  version:'20261117105700',sha256:'8e21fe2237c70c75fcaeee8cb74e17b679ab187f6936b9ccd5c311c51dedf9b7'});
// #1827 D2 repeat tip: pinned repository inventory, withheld by every profile until its reviewed stage exists.
const REPEAT_TIP=Object.freeze({name:'20261119120000_repeat_practised_tip.sql',
  version:'20261119120000',sha256:'199f8593445e477cf84397e47cb9234cf3063c0a22a6b812ef9a7e8fb053f3f4'});
// #1643 follow-up: deleted proof-account save-journal cleanup. Repository inventory that no historical profile replays.
const SAVE_JOURNAL_CLEANUP=Object.freeze({name:'20261119200000_deleted_account_save_journal_cleanup_1643.sql',
  version:'20261119200000',sha256:'48088287571cca34007a42018a67df6ccd702bddcda1579ec85f208daaef834c'});
const COACHING_READINESS=Object.freeze({name:'20261126005433_coaching_model_readiness.sql',version:'20261126005433',
  sha256:'fa07703cef9764d346621e6a2a2543606a1e3eb5b24fa1e1265bd0f24e243079'});
// #1643 completion qualification (single use): account-deletion authority, so withheld (never REVIEWED_UNRELATED) from every
// historical profile; main-completion-qualification-137 stages it after 129.
const COMPLETION_QUALIFICATION=Object.freeze({name:'20261128220000_account_completion_qualification_single_use.sql',version:'20261128220000',
  sha256:'bdedf4d20fa526c5c9db9b2887f0b29b7df37746d855d309a669d7764fbf0ebc'});
const COACHING_CHECKS=Object.freeze({name:'20261127144500_coaching_model_selection_checks.sql',version:'20261127144500',sha256:'8698f1aee329f0c64b7342f8b72dd0cf5cb0514684ab90f96f634a0f3e43320d'});
const FOCUS_PARTIAL=Object.freeze({name:'20261127210000_objective_evidence_partial_coverage.sql',version:'20261127210000',sha256:'ebd84ec68178edc8ece0e91cd5040411c10fe91f5de504e371b4891ae077f33c'});
// PR 2 (PO 2026-11-29): service-role-only synthetic review evidence (ON DELETE CASCADE only): reviewed-unrelated inventory.
const REVIEW_EVIDENCE=Object.freeze({name:'20261129190000_coaching_review_evidence.sql',version:'20261129190000',sha256:'1f213b62440c9124e9a5a99b703bf77b9cd4ed47a16874678a6327029ed3e0c7'});
// Claude adapter (PO 2026-11-29): receipt provider widened + service-role pin/grant/spend tables: reviewed-unrelated inventory.
const CLAUDE_PROVIDER=Object.freeze({name:'20261129230000_claude_provider.sql',version:'20261129230000',sha256:'2b74870c09a38bbc9235f4da37b1612d5da081815fb5ade813da47bb29a30f49'});
// Coaching fallback (PO 2026-12-04): service-role-only override/ranking/month/spend tables + RPCs: reviewed-unrelated inventory.
const COACHING_FALLBACK=Object.freeze({name:'20261204120000_coaching_fallback.sql',version:'20261204120000',sha256:'ce0b43dd37b1da0e0ea303f9ffd581239ecdb70d76f2d97aa8e71c5c011dc7ed'});
const TERMINAL_EMAIL_MINIMIZATION=Object.freeze({name:'20261129233000_account_closure_terminal_email_minimization.sql',
  version:'20261129233000',sha256:'cf795d22b37683b089d58a78269aab532d9d534fb2775d079ed6e4934e87c2dd'});
// #1900 / J1.e take crosses trial expiry: save/admission behavior, withheld by every profile but main-take-crosses-expiry-138.
const TAKE_CROSSES_EXPIRY=Object.freeze({name:'20261205030000_take_crosses_trial_expiry_1900.sql',version:'20261205030000',sha256:'33d633d56cf1372dea7b0626ecfd5872e656c84994f22bcaffcc5b54e286b75a'});
// #2079 at-cap save keeps the take lease: withheld by every profile but main-at-cap-lease-139.
const AT_CAP_LEASE=Object.freeze({name:'20261205160000_at_cap_save_keeps_take_lease_2079.sql',version:'20261205160000',sha256:'10496d376cbdd3fd6308235486eaebea45f058749a28aeaae226d1d28f5909c3'});
// #2090 at-cap first completion: withheld by every profile but main-at-cap-first-completion-140.
const AT_CAP_FIRST_COMPLETION=Object.freeze({name:'20261207140000_at_cap_first_completion_2090.sql',version:'20261207140000',sha256:'422014738271e9663329d1b55374ebf30c0e2f373153b8bea1048a67a116089e'});
// J5.c closed-tab take checkpoint (local candidate): repository inventory that no profile replays.
const CLOSED_TAB_CHECKPOINT=Object.freeze({name:'20261208010000_closed_tab_take_checkpoint_j5c.sql',version:'20261208010000',sha256:'05f4964835afa6b76d36fd5a5a8b00d59396cf718fc42f3b0f7dc0ce59d2937b'});
const CANARY_READINESS_OBSERVER=Object.freeze({name:'20261209023000_canary_runtime_readiness_v1.sql',version:'20261209023000',sha256:'95454759b7533d81f58eb0eee38e280b0d193996d8b75a4b0536450910f84965'});
const CANARY_READINESS_REFRESH=Object.freeze({name:'20261219020000_refresh_canary_runtime_readiness.sql',version:'20261219020000',sha256:'c3fa6352e66aa6927677ec8a19ae488c85fc338ef4830c828af9cbb6dc4aabb0'});
const J1E_RECOVERY=Object.freeze({name:'20261219210000_recover_j1e_completed_take.sql',version:'20261219210000',sha256:'9ececcf794217003265bf1391567c3fe97ed42a31eb107351ebc8c16971abacb'});
const REFUSED_SAVE=Object.freeze({name:'20261219235500_refused_save_leaves_no_obligation.sql',version:'20261219235500',sha256:'d322abc9f07ce00bb4c31a397125a585b774a80b8c02e563af447ddd75b9814c'});
const NEVER_BILLED_DELETION=Object.freeze({name:'20261222160000_account_completion_never_billed_activation.sql',version:'20261222160000',sha256:'bc2aa9a41f61fc8e0a040256607bca0e5b1f0c4ed472a8bcc29f991853993222'});
const DELETION_ADMISSION=Object.freeze({name:'20261223020000_account_closure_admission_requires_live_completion.sql',version:'20261223020000',sha256:'d3bef31edabbffd5f16ff72cbd1b2132236a7372283f7735442db72005023dfb'});
const STRICT_APP_INSTANCE=Object.freeze({name:'20261203180000_strict_app_instance.sql',
  version:'20261203180000',sha256:'df952050eb596337568fea8876516696a9286b11c1cd4148e31da6d7eabe1f55'});
const physical=repositoryPhysical.filter(row=>![WITHHELD.name,START_ABANDONMENT.name,REFUND.name,FEEDBACK_FENCE.name,PAYMENT_WALL.name,PRACTICE_PRIVACY.name,REPEAT_TIP.name,SAVE_JOURNAL_CLEANUP.name,COACHING_READINESS.name,COACHING_CHECKS.name,FOCUS_PARTIAL.name,COMPLETION_QUALIFICATION.name,REVIEW_EVIDENCE.name,CLAUDE_PROVIDER.name,TERMINAL_EMAIL_MINIMIZATION.name,STRICT_APP_INSTANCE.name,COACHING_FALLBACK.name,TAKE_CROSSES_EXPIRY.name,AT_CAP_LEASE.name,AT_CAP_FIRST_COMPLETION.name,CLOSED_TAB_CHECKPOINT.name,CANARY_READINESS_OBSERVER.name,J6_RELOAD_GRACE.name,FEEDBACK_FENCE_OPEN_LOCK.name,RUN_OWNED_START_RECOVERY.name,RUN_OWNED_START_RECOVERY_REPIN.name,RUN_OWNED_START_RECOVERY_REPIN_TYPED.name,CANARY_READINESS_REFRESH.name,J1E_RECOVERY.name,REFUSED_SAVE.name,NEVER_BILLED_DELETION.name,DELETION_ADMISSION.name].includes(row.name));
const main = physical.filter(row => ![U1.name, ANALYTICS.name, ...ACCOUNT.map(row=>row.name), FENCE.name, RETENTION.name, BILLING.name].includes(row.name));
const receiving = [...main, U1].sort((a, b) => a.name.localeCompare(b.name, 'en'));
const analyticsReceiving=[...receiving,ANALYTICS].sort((a,b)=>a.name.localeCompare(b.name,'en'));
const fullReceiving=[...analyticsReceiving,...ACCOUNT].sort((a,b)=>a.name.localeCompare(b.name,'en'));
const fenceReceiving=[...fullReceiving,FENCE].sort((a,b)=>a.name.localeCompare(b.name,'en'));
const retentionReceiving=[...fenceReceiving,RETENTION].sort((a,b)=>a.name.localeCompare(b.name,'en'));
const billingReceiving=[...retentionReceiving,BILLING].sort((a,b)=>a.name.localeCompare(b.name,'en'));
test('reviewed withheld retirement is repository inventory, never historical replay authority',()=>{
  assert.deepEqual(repositoryPhysical.find(row=>row.name===WITHHELD.name),WITHHELD);
  for(const [profile,rows] of [['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving],
    ['main-completion-billing-129',billingReceiving]]) {
    const prior=buildMainU1ReplayPlan(rows,profile),withheld=buildMainU1ReplayPlan([...rows,WITHHELD],profile);
    assert.deepEqual(withheld.stages,prior.stages);
    assert.deepEqual(withheld.replayFiles,prior.replayFiles);
    assert.equal(withheld.migrations,prior.migrations);
    assert.equal(withheld.repositoryMigrations,prior.migrations+1);
    assert.deepEqual(withheld.withheld,[{...WITHHELD,status:'NOT REPLAYED'}]);
    assert.ok(withheld.stages.every(stage=>!stage.versions.includes(WITHHELD.version)));
    assert.ok(!withheld.replayFiles.includes(WITHHELD.name));
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...WITHHELD,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,WITHHELD,WITHHELD],profile),/duplicate migration name/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,WITHHELD,{...WITHHELD,name:WITHHELD.version+'_alias.sql'}],profile),/duplicate migration version/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...WITHHELD,name:WITHHELD.version+'_alias.sql'}],profile),/unreviewed migration/);
  }
  // Adding the exact withheld pin does not let an old profile accept later applied members.
  assert.throws(()=>buildMainU1ReplayPlan(repositoryPhysical,'main-t2-retention-128'),/unreviewed migration/);
  const plan=buildMainU1ReplayPlan(repositoryPhysical,'main-completion-billing-129');
  assert.equal(plan.migrations,129);assert.equal(plan.repositoryMigrations,161);
  assert.deepEqual(plan.withheld.map(row=>row.name),[WITHHELD.name,REFUND.name,START_ABANDONMENT.name,FEEDBACK_FENCE.name,PAYMENT_WALL.name,PRACTICE_PRIVACY.name,REPEAT_TIP.name,SAVE_JOURNAL_CLEANUP.name,COACHING_READINESS.name,COACHING_CHECKS.name,FOCUS_PARTIAL.name,COMPLETION_QUALIFICATION.name,REVIEW_EVIDENCE.name,CLAUDE_PROVIDER.name,TERMINAL_EMAIL_MINIMIZATION.name,STRICT_APP_INSTANCE.name,COACHING_FALLBACK.name,TAKE_CROSSES_EXPIRY.name,AT_CAP_LEASE.name,AT_CAP_FIRST_COMPLETION.name,CLOSED_TAB_CHECKPOINT.name,CANARY_READINESS_OBSERVER.name,J6_RELOAD_GRACE.name,FEEDBACK_FENCE_OPEN_LOCK.name,RUN_OWNED_START_RECOVERY.name,RUN_OWNED_START_RECOVERY_REPIN.name,RUN_OWNED_START_RECOVERY_REPIN_TYPED.name,CANARY_READINESS_REFRESH.name,J1E_RECOVERY.name,REFUSED_SAVE.name,NEVER_BILLED_DELETION.name,DELETION_ADMISSION.name]);
});
// Repository registration is NOT an installed-schema or release attestation.
test('the feedback fence is pinned and excluded from every profile before main-feedback-fence-131',()=>{
  assert.deepEqual(repositoryPhysical.find(row=>row.name===FEEDBACK_FENCE.name),FEEDBACK_FENCE);
  for(const [profile,rows] of [['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving],
    ['main-completion-billing-129',billingReceiving]]) {
    const before=buildMainU1ReplayPlan(rows,profile);
    const plan=buildMainU1ReplayPlan([...rows,FEEDBACK_FENCE],profile);
    assert.deepEqual(plan.stages,before.stages);
    assert.deepEqual(plan.replayFiles,before.replayFiles);
    assert.equal(plan.migrations,before.migrations);
    assert.equal(plan.repositoryMigrations,before.repositoryMigrations+1);
    assert.deepEqual(plan.withheld.find(row=>row.name===FEEDBACK_FENCE.name),{...FEEDBACK_FENCE,status:'NOT REPLAYED'});
    assert.ok(plan.stages.every(stage=>!stage.versions.includes(FEEDBACK_FENCE.version)));
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...FEEDBACK_FENCE,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...FEEDBACK_FENCE,name:FEEDBACK_FENCE.version+'_alias.sql'}],profile),/unreviewed migration/);
  }
  for(const profile of ['main-coaching-retirement-129','main-start-abandonment-130']) {
    const plan=buildMainU1ReplayPlan(repositoryPhysical,profile);
    assert.deepEqual(plan.withheld.find(row=>row.name===FEEDBACK_FENCE.name),{...FEEDBACK_FENCE,status:'NOT REPLAYED'},profile);
    assert.ok(plan.stages.every(stage=>!stage.versions.includes(FEEDBACK_FENCE.version)),profile);
  }
});
test('the payment wall is pinned and excluded from every profile (no ledger-12 stage yet)',()=>{
  assert.deepEqual(repositoryPhysical.find(row=>row.name===PAYMENT_WALL.name),PAYMENT_WALL);
  for(const [profile,rows] of [['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving],
    ['main-completion-billing-129',billingReceiving]]) {
    const before=buildMainU1ReplayPlan(rows,profile);
    const plan=buildMainU1ReplayPlan([...rows,PAYMENT_WALL],profile);
    assert.deepEqual(plan.stages,before.stages);
    assert.deepEqual(plan.replayFiles,before.replayFiles);
    assert.equal(plan.migrations,before.migrations);
    assert.equal(plan.repositoryMigrations,before.repositoryMigrations+1);
    assert.deepEqual(plan.withheld.find(row=>row.name===PAYMENT_WALL.name),{...PAYMENT_WALL,status:'NOT REPLAYED'});
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...PAYMENT_WALL,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...PAYMENT_WALL,name:PAYMENT_WALL.version+'_alias.sql'}],profile),/unreviewed migration/);
  }
  for(const profile of ['main-coaching-retirement-129','main-start-abandonment-130','main-feedback-fence-131']) {
    const plan=buildMainU1ReplayPlan(repositoryPhysical,profile);
    assert.deepEqual(plan.withheld.find(row=>row.name===PAYMENT_WALL.name),{...PAYMENT_WALL,status:'NOT REPLAYED'},profile);
    assert.ok(plan.stages.every(stage=>!stage.versions.includes(PAYMENT_WALL.version)),profile);
    assert.ok(!plan.replayFiles.includes(PAYMENT_WALL.name),profile);
  }
});
test('practice privacy is digest-pinned, never staged or recorded by any historical profile',()=>{
  const observed=repositoryPhysical.find(row=>row.name===PRACTICE_PRIVACY.name);
  assert.deepEqual(observed,PRACTICE_PRIVACY);
  const full=repositoryPhysical.filter(row=>row.name!==PRACTICE_PRIVACY.name);
  for(const [profile,rows,installed] of [
    ['main-120',main,120],['main-u1-121',receiving,121],['main-analytics-u1-122',analyticsReceiving,122],
    ['main-t2-account-126',fullReceiving,126],['main-t2-fence-127',fenceReceiving,127],
    ['main-t2-retention-128',retentionReceiving,128],['main-completion-billing-129',full,129],
    ['main-coaching-retirement-129',full,129],['main-start-abandonment-130',full,130],
    ['main-feedback-fence-131',full,131],
  ]) {
    const before=buildMainU1ReplayPlan(rows,profile);
    const plan=buildMainU1ReplayPlan([...rows,observed],profile);
    assert.equal(plan.migrations,installed,profile);
    assert.equal(plan.repositoryMigrations,before.repositoryMigrations+1,profile);
    assert.deepEqual(plan.stages,before.stages,profile);
    assert.deepEqual(plan.replayFiles,before.replayFiles,profile);
    assert.deepEqual(plan.withheld.find(row=>row.name===PRACTICE_PRIVACY.name),{...PRACTICE_PRIVACY,status:'NOT REPLAYED'},profile);
    assert.ok(plan.stages.every(stage=>!stage.versions.includes(PRACTICE_PRIVACY.version)),profile);
    assert.ok(!plan.replayFiles.includes(PRACTICE_PRIVACY.name),profile);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...observed,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...observed,name:observed.version+'_alias.sql'}],profile),/unreviewed migration/);
  }
});
test('the refund follow-up migration is pinned inventory that no profile replays',()=>{
  assert.deepEqual(repositoryPhysical.find(row=>row.name===REFUND.name),REFUND);
  const retirement=[...billingReceiving.filter(row=>row.name!==BILLING.name),WITHHELD,BILLING];
  for(const [profile,rows] of [['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving],
    ['main-completion-billing-129',billingReceiving],['main-coaching-retirement-129',retirement]]) {
    const prior=buildMainU1ReplayPlan(rows,profile),withheld=buildMainU1ReplayPlan([...rows,REFUND],profile);
    assert.deepEqual(withheld.stages,prior.stages,profile);
    assert.deepEqual(withheld.replayFiles,prior.replayFiles,profile);
    assert.equal(withheld.migrations,prior.migrations,profile);
    assert.equal(withheld.repositoryMigrations,prior.repositoryMigrations+1,profile);
    assert.deepEqual(withheld.withheld.filter(row=>row.name===REFUND.name),[{...REFUND,status:'NOT REPLAYED'}],profile);
    assert.ok(withheld.stages.every(stage=>!stage.versions.includes(REFUND.version)),profile);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...REFUND,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
  const plan=buildMainU1ReplayPlan(repositoryPhysical,'main-coaching-retirement-129');
  assert.equal(plan.migrations,129);assert.equal(plan.repositoryMigrations,161);
  assert.deepEqual(plan.withheld.map(row=>row.name),[BILLING.name,REFUND.name,START_ABANDONMENT.name,FEEDBACK_FENCE.name,PAYMENT_WALL.name,PRACTICE_PRIVACY.name,REPEAT_TIP.name,SAVE_JOURNAL_CLEANUP.name,COACHING_READINESS.name,COACHING_CHECKS.name,FOCUS_PARTIAL.name,COMPLETION_QUALIFICATION.name,REVIEW_EVIDENCE.name,CLAUDE_PROVIDER.name,TERMINAL_EMAIL_MINIMIZATION.name,STRICT_APP_INSTANCE.name,COACHING_FALLBACK.name,TAKE_CROSSES_EXPIRY.name,AT_CAP_LEASE.name,AT_CAP_FIRST_COMPLETION.name,CLOSED_TAB_CHECKPOINT.name,CANARY_READINESS_OBSERVER.name,J6_RELOAD_GRACE.name,FEEDBACK_FENCE_OPEN_LOCK.name,RUN_OWNED_START_RECOVERY.name,RUN_OWNED_START_RECOVERY_REPIN.name,RUN_OWNED_START_RECOVERY_REPIN_TYPED.name,CANARY_READINESS_REFRESH.name,J1E_RECOVERY.name,REFUSED_SAVE.name,NEVER_BILLED_DELETION.name,DELETION_ADMISSION.name]);
});
test('the deleted-account save-journal cleanup is digest-pinned inventory that no profile replays',()=>{
  const observed=repositoryPhysical.find(row=>row.name===SAVE_JOURNAL_CLEANUP.name);
  assert.deepEqual(observed,SAVE_JOURNAL_CLEANUP);
  const full=repositoryPhysical.filter(row=>row.name!==SAVE_JOURNAL_CLEANUP.name);
  for(const [profile,rows] of [
    ['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving],
    ['main-completion-billing-129',full],['main-coaching-retirement-129',full],['main-start-abandonment-130',full],
    ['main-feedback-fence-131',full],['main-payment-wall-132',full],['main-practice-privacy-133',full],
    ['main-repeat-tip-134',full],
  ]) {
    const before=buildMainU1ReplayPlan(rows,profile);
    const plan=buildMainU1ReplayPlan([...rows,observed],profile);
    assert.equal(plan.migrations,before.migrations,profile);
    assert.equal(plan.repositoryMigrations,before.repositoryMigrations+1,profile);
    assert.deepEqual(plan.stages,before.stages,profile);
    assert.deepEqual(plan.replayFiles,before.replayFiles,profile);
    assert.deepEqual(plan.withheld.find(row=>row.name===SAVE_JOURNAL_CLEANUP.name),{...SAVE_JOURNAL_CLEANUP,status:'NOT REPLAYED'},profile);
    assert.ok(plan.stages.every(stage=>!stage.versions.includes(SAVE_JOURNAL_CLEANUP.version)),profile);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...observed,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...observed,name:observed.version+'_alias.sql'}],profile),/unreviewed migration/);
  }
});
test('runtime stages only replay members and checks withheld ledger/catalog absence',()=>{
  const driver=read('tests/db/account-closure-full-chain.mjs');
  assert.ok(driver.includes('for (const file of plan.replayFiles.filter('));
  assert.ok(driver.includes("'withheld migration was staged'"));
  assert.ok(driver.includes("'historical final ledger differs from replay profile'"));
  assert.ok(driver.includes("'withheld retirement catalog must remain absent'"));
  assert.ok(driver.includes('repositoryMigrations:plan.repositoryMigrations,withheld:plan.withheld'));
  const workflow=read('.github/workflows/db-contract-matrix.yml');
  assert.ok(workflow.includes('node tests/db/account-coaching-local-fence.realpg.mjs'));
  assert.ok(workflow.includes('artifacts/account-coaching-local-fence/receipts.json'));
  assert.ok(workflow.includes('[ "$actual_head" = "$PROOF_HEAD_SHA" ]'));
});
const versionsWithout = names => receiving.filter(row => row.version !== null && !names.includes(row.name)).map(row => row.version);

test('frozen independent main identity and exact physical source count', () => {
  assert.equal(main.length, 122);
  assert.equal(main.filter(row => row.version !== null).length, 120);
  assert.equal(receiving.length, 123);
  assert.equal(receiving.filter(row => row.version !== null).length, 121);
  const tuples = rows => rows.map(row => [row.name, row.version, row.sha256]);
  assert.equal(hash(JSON.stringify(tuples(main))), baseTuplesSha256);
  assert.equal(hash(JSON.stringify(tuples(MAIN_MIGRATION_SNAPSHOT))), baseTuplesSha256);
  assert.deepEqual(MAIN_MIGRATION_SNAPSHOT, main);
  // On the combined receiving branch the real U1 bytes must match, not merely the virtual planning row.
  const actualU1 = physical.find(row => row.name === U1.name);
  if (actualU1) assert.deepEqual(actualU1, U1);
});

test('main120 is the default and retains all three original ordered stages', () => {
  const plan = buildMainU1ReplayPlan(main);
  assert.equal(plan.profile, 'main-120');
  assert.equal(plan.migrations, 120);
  assert.equal(plan.executed, false);
  assert.deepEqual(plan.stages.map(row => [row.name, row.versions.length]), [
    ['baseline-before-drain', 118], ['drain-enforcement', 119], ['checkout-rejection-recovery', 120],
  ]);
  assert.deepEqual(plan.stages[0].versions, versionsWithout([drain, recovery, U1.name]));
  assert.deepEqual(plan.stages[1].versions, versionsWithout([recovery, U1.name]));
  assert.deepEqual(plan.stages[2].versions, versionsWithout([U1.name]));
});

test('explicit main-u1 keeps original118/119/120 byte identities and adds only U1 last121', () => {
  const base = buildMainU1ReplayPlan(main);
  const plan = buildMainU1ReplayPlan(receiving, 'main-u1-121');
  assert.equal(plan.migrations, 121);
  assert.equal(plan.executed, false);
  assert.deepEqual(plan.stages.slice(0, 3), base.stages);
  assert.deepEqual(plan.stages[3], { name: 'heartbeat-u1', versions: versionsWithout([]) });
  assert.equal(plan.stages[3].versions.at(-1), U1.version);
  assert.equal(plan.unversioned.length, 2);
});

test('default rejects extra U1; explicit U1 refuses a missing dependency', () => {
  assert.throws(() => buildMainU1ReplayPlan(receiving), /unreviewed migration/);
  assert.throws(() => buildMainU1ReplayPlan(main, 'main-u1-121'), /reviewed migration missing/);
});

test('Analytics explicit122 orders original118/119/120 then Analytics121 then U1122',()=>{
  const plan=buildMainU1ReplayPlan(analyticsReceiving,'main-analytics-u1-122');
  assert.equal(plan.migrations,122);
  assert.deepEqual(plan.stages.slice(0,3),buildMainU1ReplayPlan(main).stages);
  assert.deepEqual(plan.stages.slice(3).map(s=>[s.name,s.versions.length]),[
    ['analytics-observed-rate',121],['heartbeat-u1',122],
  ]);
  assert.equal(plan.stages[3].versions.at(-1),ANALYTICS.version);
  assert.equal(plan.stages[4].versions.at(-1),U1.version);
  assert.deepEqual(plan.stages.at(-1).versions,analyticsReceiving.filter(r=>r.version!==null).map(r=>r.version));
});
test('Analytics bytes are independently pinned and legacy120/U1121 profiles refuse them',()=>{
  assert.equal(parseMainProofArguments(['--profile=main-analytics-u1-122']).profile,'main-analytics-u1-122');
  assert.equal(hash(readFileSync(join(root,'backend/supabase/migrations',ANALYTICS.name))),ANALYTICS.sha256);
  assert.throws(()=>buildMainU1ReplayPlan(analyticsReceiving),/unreviewed migration/);
  assert.throws(()=>buildMainU1ReplayPlan(analyticsReceiving,'main-u1-121'),/unreviewed migration/);
  assert.throws(()=>buildMainU1ReplayPlan(receiving,'main-analytics-u1-122'),/reviewed migration missing/);
});
test('Analytics runtime staging and same SQL oracle run before AND after U1',()=>{
  const driver=read('tests/db/account-closure-full-chain.mjs');
  const analytics=driver.indexOf('if(hasAnalytics) {');
  const u1=driver.indexOf("if (args.profile !== 'main-120')");
  assert.ok(analytics>driver.indexOf("console.log('CHECKOUT REJECTION RECOVERY INVARIANTS PASSED')"));
  assert.ok(u1>analytics);
  assert.ok(driver.slice(analytics,u1).includes('verifyAnalytics()'));
  assert.ok(driver.slice(u1).includes('if(hasAnalytics) verifyAnalytics()'));
});
test('complete126 pins actual source and orders pending before U1, completion last',()=>{
  assert.deepEqual(physical.filter(r=>![FENCE.name,RETENTION.name,BILLING.name].includes(r.name)),fullReceiving);
  const plan=buildMainU1ReplayPlan(fullReceiving,'main-t2-account-126');
  assert.equal(plan.migrations,126);
  assert.equal(plan.executed,false);
  assert.deepEqual(plan.stages.slice(0,3),buildMainU1ReplayPlan(main).stages);
  assert.deepEqual(plan.stages.slice(3).map(s=>[s.name,s.versions.length,s.versions.at(-1)]),[
    ['analytics-observed-rate',121,ANALYTICS.version],
    ['account-pending',122,ACCOUNT[0].version],
    ['heartbeat-u1',123,U1.version],
    ['recording-admission',124,ACCOUNT[1].version],
    ['coaching-admission',125,ACCOUNT[2].version],
    ['account-completion',126,ACCOUNT[3].version],
  ]);
  for(let i=1;i<plan.stages.length;i++) {
    const before=plan.stages[i-1].versions, after=plan.stages[i].versions;
    assert.deepEqual(after.slice(0,-1),before,'each checkpoint adds exactly its next chronological migration');
  }
  assert.equal(parseMainProofArguments(['--profile=main-t2-account-126']).profile,'main-t2-account-126');
  for(const profile of ['main-120','main-u1-121','main-analytics-u1-122'])
    assert.throws(()=>buildMainU1ReplayPlan(fullReceiving,profile),/unreviewed migration/);
});
for(const member of fullReceiving) {
  test('complete126 refuses missing reviewed member: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(fullReceiving.filter(r=>r.name!==member.name),'main-t2-account-126'),/reviewed migration missing/);
  });
  test('complete126 refuses changed reviewed digest: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(fullReceiving.map(r=>r.name===member.name?{...r,sha256:'0'.repeat(64)}:r),'main-t2-account-126'),/reviewed migration digest changed/);
  });
}
test('fence127 pins actual source and adds only the fence after completion',()=>{
  assert.deepEqual(physical.filter(r=>![RETENTION.name,BILLING.name].includes(r.name)),fenceReceiving);
  assert.equal(hash(readFileSync(join(root,'backend/supabase/migrations',FENCE.name))),FENCE.sha256);
  const complete=buildMainU1ReplayPlan(fullReceiving,'main-t2-account-126');
  const plan=buildMainU1ReplayPlan(fenceReceiving,'main-t2-fence-127');
  assert.equal(plan.migrations,127);
  assert.equal(plan.executed,false);
  assert.deepEqual(plan.stages.slice(0,-1),complete.stages,'every 126 checkpoint is unchanged');
  assert.deepEqual(plan.stages.at(-1),{name:'coaching-unknown-fence',versions:[...complete.stages.at(-1).versions,FENCE.version]});
  assert.equal(parseMainProofArguments(['--profile=main-t2-fence-127']).profile,'main-t2-fence-127');
  for(const profile of ['main-120','main-u1-121','main-analytics-u1-122','main-t2-account-126'])
    assert.throws(()=>buildMainU1ReplayPlan(fenceReceiving,profile),/unreviewed migration/);
  assert.throws(()=>buildMainU1ReplayPlan(fullReceiving,'main-t2-fence-127'),/reviewed migration missing/);
  assert.throws(()=>buildMainU1ReplayPlan([...fenceReceiving,{name:'20261025000000_unreviewed.sql',version:'20261025000000',sha256:'a'.repeat(64)}],
    'main-t2-fence-127'),/unreviewed migration/);
});
test('retention128 remains the exact predecessor after every unchanged fence127 checkpoint',()=>{
  assert.deepEqual(physical.filter(r=>r.name!==BILLING.name),retentionReceiving);
  assert.equal(hash(readFileSync(join(root,'backend/supabase/migrations',RETENTION.name))),RETENTION.sha256);
  const fence=buildMainU1ReplayPlan(fenceReceiving,'main-t2-fence-127');
  const plan=buildMainU1ReplayPlan(retentionReceiving,'main-t2-retention-128');
  assert.equal(plan.migrations,128);
  assert.equal(plan.executed,false);
  assert.deepEqual(plan.stages.slice(0,-1),fence.stages);
  assert.deepEqual(plan.stages.at(-1),{name:'content-free-retention',versions:[...fence.stages.at(-1).versions,RETENTION.version]});
  assert.deepEqual(parseMainProofArguments(['--plan','--profile=main-t2-retention-128']),
    {profile:'main-t2-retention-128',plan:true,cleanup:false});
  for(const profile of ['main-120','main-u1-121','main-analytics-u1-122','main-t2-account-126','main-t2-fence-127'])
    assert.throws(()=>buildMainU1ReplayPlan(retentionReceiving,profile),/unreviewed migration/);
});
test('retention128 refuses missing, changed, aliased and extra migration bytes',()=>{
  for(const member of retentionReceiving) {
    assert.throws(()=>buildMainU1ReplayPlan(retentionReceiving.filter(r=>r.name!==member.name),'main-t2-retention-128'),/reviewed migration missing/);
    assert.throws(()=>buildMainU1ReplayPlan(retentionReceiving.map(r=>r.name===member.name?{...r,sha256:'0'.repeat(64)}:r),
      'main-t2-retention-128'),/reviewed migration digest changed/);
  }
  assert.throws(()=>buildMainU1ReplayPlan([...retentionReceiving,RETENTION],'main-t2-retention-128'),/duplicate migration name/);
  assert.throws(()=>buildMainU1ReplayPlan([...retentionReceiving,{...RETENTION,name:RETENTION.version+'_alias.sql'}],
    'main-t2-retention-128'),/duplicate migration version/);
  assert.throws(()=>buildMainU1ReplayPlan([...retentionReceiving,{name:'20261026000000_extra.sql',version:'20261026000000',sha256:'a'.repeat(64)}],
    'main-t2-retention-128'),/unreviewed migration/);
});
test('retention128 is staged after the fence with catalog and non-activation evidence',()=>{
  const driver=read('tests/db/account-closure-full-chain.mjs');
  const fence=driver.indexOf('if(fenceT2) {');
  const retention=driver.indexOf('if(retentionT2) {');
  assert.ok(retention>fence&&fence>driver.indexOf('nativeT2Catalog.finish();'));
  const tail=driver.slice(retention,driver.indexOf('} catch (error)',retention));
  for(const token of ['MAIN_T2_RETENTION_MIGRATION',"cli(['migration','up','--local'])",'retention history is incomplete',
    'retention_content_free_compatible()', 'retention-catalog.json', 'retention catalog/ACL',
    'completion must remain disabled after retention', 'CONTENT-FREE RETENTION FULL-CHAIN CATALOG PASSED'])
    assert.ok(tail.includes(token),token);
  assert.ok(driver.includes('MAIN_T2_FENCE_MIGRATION.name,MAIN_T2_RETENTION_MIGRATION.name,MAIN_COMPLETION_BILLING_MIGRATION.name,RETIREMENT_MIGRATION.name,START_ABANDONMENT_MIGRATION.name,FEEDBACK_FENCE_MIGRATION.name,PAYMENT_WALL_MIGRATION.name,PRACTICE_PRIVACY_MIGRATION.name,REPEAT_TIP_MIGRATION.name,SAVE_JOURNAL_CLEANUP_MIGRATION.name,TAKE_CROSSES_EXPIRY_MIGRATION.name,AT_CAP_LEASE_MIGRATION.name,AT_CAP_FIRST_COMPLETION_MIGRATION.name].includes(name)'));
});
test('fence127 runtime applies the fence only after the completion proof and native catalog finish',()=>{
  const driver=read('tests/db/account-closure-full-chain.mjs');
  const finish=driver.indexOf('nativeT2Catalog.finish();');
  const fence=driver.indexOf('if(fenceT2) {');
  assert.ok(finish>0&&fence>finish,'fence stage must follow the completed 126 proof');
  for(const proof of ["'fence catalog/ACL'","account-coaching-admission-invariants.sql","'completion proof after the fence'",
    "'the migration fences nothing'","ACCOUNT COACHING UNKNOWN FENCE FULL-CHAIN INVARIANTS PASSED"])
    assert.ok(driver.slice(fence).includes(proof),'fence stage proof missing: '+proof);
});
for(const member of fenceReceiving) {
  test('fence127 refuses missing reviewed member: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(fenceReceiving.filter(r=>r.name!==member.name),'main-t2-fence-127'),/reviewed migration missing/);
  });
  test('fence127 refuses changed reviewed digest: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(fenceReceiving.map(r=>r.name===member.name?{...r,sha256:'0'.repeat(64)}:r),'main-t2-fence-127'),/reviewed migration digest changed/);
  });
}
test('complete126 refuses aliases, duplicate rows and unrelated additions',()=>{
  const profile='main-t2-account-126';
  assert.throws(()=>buildMainU1ReplayPlan([...fullReceiving,ACCOUNT[0]],profile),/duplicate migration name/);
  assert.throws(()=>buildMainU1ReplayPlan([...fullReceiving,{...ACCOUNT[0],name:ACCOUNT[0].version+'_alias.sql'}],profile),/duplicate migration version/);
  assert.throws(()=>buildMainU1ReplayPlan([...fullReceiving,{name:'20261022000000_unreviewed.sql',version:'20261022000000',sha256:'a'.repeat(64)}],profile),/unreviewed migration/);
});
for(const member of analyticsReceiving) {
  test('Analytics122 refuses missing reviewed member: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(analyticsReceiving.filter(r=>r.name!==member.name),'main-analytics-u1-122'),/reviewed migration missing/);
  });
  test('Analytics122 refuses changed reviewed digest: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(analyticsReceiving.map(r=>r.name===member.name?{...r,sha256:'0'.repeat(64)}:r),'main-analytics-u1-122'),/reviewed migration digest changed/);
  });
}

for (const member of receiving) {
  test('explicit U1 refuses missing reviewed member: ' + member.name, () => {
    assert.throws(() => buildMainU1ReplayPlan(receiving.filter(row => row.name !== member.name), 'main-u1-121'), /reviewed migration missing/);
  });
  test('explicit U1 refuses changed bytes: ' + member.name, () => {
    const changed = receiving.map(row => row.name === member.name ? { ...row, sha256: '0'.repeat(64) } : row);
    assert.throws(() => buildMainU1ReplayPlan(changed, 'main-u1-121'), /reviewed migration digest changed/);
  });
}

test('duplicate names and same-version aliases cannot enter the plan', () => {
  assert.throws(() => buildMainU1ReplayPlan([...receiving, U1], 'main-u1-121'), /duplicate migration name/);
  assert.throws(() => buildMainU1ReplayPlan([...receiving, { ...U1, name: U1.version + '_alias.sql' }], 'main-u1-121'), /duplicate migration version/);
});

test('a different late migration is not approved by count, filename order or valid digest shape', () => {
  assert.throws(() => buildMainU1ReplayPlan([...receiving, {
    name: '20261022000000_unreviewed.sql', version: '20261022000000', sha256: 'a'.repeat(64),
  }], 'main-u1-121'), /unreviewed migration/);
});

test('malformed rows and mismatched versions fail closed', () => {
  assert.throws(() => buildMainU1ReplayPlan(null), /manifest must be an array/);
  assert.throws(() => buildMainU1ReplayPlan([null]), /row must be an object/);
  assert.throws(() => buildMainU1ReplayPlan([{ ...main[0], sha256: '' }]), /migration digest missing/);
  assert.throws(() => buildMainU1ReplayPlan([{ ...main[0], version: '20260101000000' }]), /version does not match/);
});

test('profile parsing is explicit and refuses unknown or repeated selectors', () => {
  assert.deepEqual(parseMainProofArguments([]), { profile: 'main-120', plan: false, cleanup: false });
  assert.deepEqual(parseMainProofArguments(['--plan', '--profile=main-u1-121']), { profile: 'main-u1-121', plan: true, cleanup: false });
  assert.deepEqual(parseMainProofArguments(['--cleanup', '--profile=main-u1-121']), { profile: 'main-u1-121', plan: false, cleanup: true });
  assert.throws(() => parseMainProofArguments(['--profile=main-120', '--profile=main-u1-121']), /exactly one/);
  assert.throws(() => parseMainProofArguments(['--profile=main-120', '--profile=main-120']), /exactly one/);
  for (const profile of ['', 'completion-n3-u1', 'main-u1', 'unknown']) {
    assert.throws(() => parseMainProofArguments(['--profile=' + profile]), /unknown reviewed/);
    assert.throws(() => buildMainU1ReplayPlan(receiving, profile), /unknown reviewed/);
  }
  assert.throws(() => parseMainProofArguments(['--skip-invariants']), /unknown proof argument/);
});

const unchangedProofs = [
  {
    "path": "tests/db/account-closure-full-chain.sql",
    "sha256": "26b7fcfa8391224903e23b339e0ae06f1b32c6ed2573e9332d79b12d96cf0368",
    "action": "UNCHANGED"
  },
  {
    "path": "tests/db/account-closure-enforcement-full-chain.sql",
    "sha256": "ab579be545147a2c494dbc8686c7931f188c73793c4e3ef7f1e9bd03f10069fe",
    "action": "UNCHANGED"
  },
  {
    "path": "tests/db/account-closure-denial-control.sql",
    "sha256": "dccbf47df8ee43ca64add790a731d444d6a9fa5985cf28d9d4560304607e2ee5",
    "action": "UNCHANGED"
  },
  {
    "path": "tests/db/checkout-rejection-recovery.sql",
    "sha256": "d1d32577cf750d84d1a1670653c7fdde0b4e954f92a0aeb7e3a2cf5326a905f7",
    "action": "UNCHANGED"
  },
  {
    "path": "tests/db/account-closure-concurrency-realpg.mjs",
    "sha256": "517dd04048e52ceeb0042ec8263ce91465878293d89270d9c3d508856444ed7a",
    "action": "UNCHANGED"
  },
  {
    "path": "tests/db/account-closure-attestation-realpg.mjs",
    "sha256": "c0297c1fd5deadce70d23336d15cfe5d5cb64103040360bd1772cba4cdaac4e3",
    "action": "UNCHANGED"
  },
  {
    "path": "tests/db/account-closure-full-chain-diagnostics.mjs",
    "sha256": "323a5b274605b8125cf861e64a87742bd034132f8c334bb80f600ae90a76e287",
    "action": "UNCHANGED"
  }
];
for (const { path, sha256 } of unchangedProofs) test('original proof/helper unchanged: ' + path, () => {
  assert.equal(hash(readFileSync(join(root, path))), sha256);
});

test('U1 is excluded from initial staging and all four final proof layers remain explicit', () => {
  const driver = read('tests/db/account-closure-full-chain.mjs');
  const replay = driver.indexOf("if (args.profile !== 'main-120')");
  assert.ok(driver.includes('![candidate,recovery,MAIN_U1_MIGRATION.name,MAIN_ANALYTICS_MIGRATION.name,...MAIN_T2_ACCOUNT_MIGRATIONS.map(row=>row.name),MAIN_T2_FENCE_MIGRATION.name,MAIN_T2_RETENTION_MIGRATION.name,MAIN_COMPLETION_BILLING_MIGRATION.name,RETIREMENT_MIGRATION.name,START_ABANDONMENT_MIGRATION.name,FEEDBACK_FENCE_MIGRATION.name,PAYMENT_WALL_MIGRATION.name,PRACTICE_PRIVACY_MIGRATION.name,REPEAT_TIP_MIGRATION.name,SAVE_JOURNAL_CLEANUP_MIGRATION.name,TAKE_CROSSES_EXPIRY_MIGRATION.name,AT_CAP_LEASE_MIGRATION.name,AT_CAP_FIRST_COMPLETION_MIGRATION.name].includes(name)'));
  const final = driver.slice(replay, driver.indexOf('} catch (error)', replay));
  assert.ok(replay > driver.indexOf("console.log('CHECKOUT REJECTION RECOVERY INVARIANTS PASSED')"));
  for (const token of [
    "assertCheckoutRejection(sql(checkoutRejectionQuery('after'",
    "verifyEnforcement('after')",
    "readFileSync('tests/db/account-closure-enforcement-full-chain.sql'",
    "readFileSync('tests/db/checkout-rejection-recovery.sql'",
    'ACCOUNT CLOSURE ENFORCEMENT FULL-CHAIN INVARIANTS PASSED',
    'CHECKOUT REJECTION RECOVERY INVARIANTS PASSED',
    'U1 owned fixture Auth residue', 'U1 owned fixture journal residue',
    'U1 proof must restore disabled rollout gate', 'U1 rejection fixture residue',
  ]) assert.ok(final.includes(token), token);
  assert.ok(driver.lastIndexOf('captureOwnedDatabaseDiagnostics(') < driver.lastIndexOf('cleanupOwned({ id, stage, networkName, subnet })'));
  assert.ok(driver.includes("status: primaryError || cleanupError ? 'FAIL' : 'PASS'"));
  assert.ok(driver.includes('if (primaryError || cleanupError) throw primaryError ?? cleanupError'));
});

test('existing workflow collects Node tests and explicitly selects the exact129 and ledger-10 to ledger-13 profiles on replay AND cleanup', () => {
  const workflow = read('.github/workflows/db-contract-matrix.yml');
  const collection = workflow.indexOf('run: node --test tests/db/account-closure-full-chain-main-u1-plan.test.mjs');
  assert.ok(collection > workflow.indexOf('actions/setup-node@v6'));
  assert.ok(collection < workflow.indexOf('- name: Install pinned Supabase CLI (bounded, verified)'));
  assert.ok(workflow.includes('profile: [main-completion-billing-129, main-coaching-retirement-129, main-start-abandonment-130, main-feedback-fence-131, main-payment-wall-132, main-practice-privacy-133, main-repeat-tip-134, main-save-journal-cleanup-135, main-completion-settlement-136, main-completion-qualification-137, main-take-crosses-expiry-138, main-at-cap-lease-139, main-at-cap-first-completion-140]'));
  assert.ok(workflow.includes('run: node tests/db/account-closure-full-chain.mjs --profile=${{ matrix.profile }}'));
  // #1900 / J1.e: its native two-session expiry race runs on the exact head, and its pre/post verifier triggers the proof.
  assert.ok(workflow.indexOf('node --test tests/db/coaching-persist-product-access-1900-realpg.test.mjs') > workflow.indexOf('[ "$actual_head" = "$PROOF_HEAD_SHA" ]'));
  for (const file of ['scripts/lib/takeCrossesExpiryMigrationPostflight.mjs', 'scripts/take-crosses-expiry-migration-postflight.mjs',
    'tests/db/coaching-persist-product-access-1900-realpg.test.mjs'])
    assert.ok(workflow.includes("- '" + file + "'"), 'missing #1900 proof trigger: ' + file);
  // #2079: its pre/post verifier triggers the proof (its native catalog check runs in main-at-cap-lease-139).
  for (const file of ['scripts/lib/atCapLeaseMigrationPostflight.mjs', 'scripts/at-cap-lease-migration-postflight.mjs'])
    assert.ok(workflow.includes("- '" + file + "'"), 'missing #2079 proof trigger: ' + file);
  // #2090: its pre/post verifier triggers the proof (its native catalog check runs in main-at-cap-first-completion-140).
  for (const file of ['scripts/lib/atCapFirstCompletionMigrationPostflight.mjs', 'scripts/at-cap-first-completion-migration-postflight.mjs'])
    assert.ok(workflow.includes("- '" + file + "'"), 'missing #2090 proof trigger: ' + file);
  assert.ok(workflow.includes('run: node tests/db/account-closure-full-chain.mjs --cleanup --profile=${{ matrix.profile }}'));
  assert.ok(!workflow.includes('--profile=main-t2-retention-128'),'the billing file makes retention128 refuse the real tree');
  assert.ok(workflow.includes("- 'tests/db/account-completion-billing-full-chain-invariants.sql'"));
  assert.ok(!workflow.includes('--profile=main-t2-fence-127'), 'the retention file makes fence127 refuse the real tree');
  assert.ok(!workflow.includes('--profile=main-t2-account-126'), 'the fence file makes complete126 refuse the real tree');
  assert.ok(workflow.includes('node tests/db/account-closure-concurrency-realpg.mjs'));
  assert.ok(workflow.includes('node tests/db/account-closure-attestation-realpg.mjs'));
  // #1643 fence: native proof runs on the exact head, a test-only change triggers it, and failures keep its receipts.
  assert.ok(workflow.indexOf('node tests/db/account-coaching-fence.realpg.mjs') > workflow.indexOf('[ "$actual_head" = "$PROOF_HEAD_SHA" ]'));
  for (const file of ['tests/db/account-coaching-fence.realpg.mjs', 'tests/db/account-coaching-fence.integration.test.ts',
    'tests/db/account-completion-fixture.mjs', 'tests/db/account-closure-pending-fixture.mjs',
    'backend/supabase/functions/get-ai-suggestions/contract.json'])
    assert.ok(workflow.includes("- '" + file + "'"), 'missing fence proof trigger: ' + file);
  assert.ok(workflow.includes('artifacts/account-coaching-fence/*.json'));
  assert.ok(workflow.includes('if: always()'));
  assert.ok(workflow.includes('retention-days: 1'));
});
const accountProofs=[
  ['account-closure-pending-invariants.sql','e5224ecfb1009f244becac340486fe5ffeb545c21d2478df9f4c9f5f4040435f'],
  ['account-recording-admission-invariants.sql','5f919425355e10b6c06470ff78538e6929b5fc733f34ee72eae7b53fde2cda14'],
  ['account-coaching-admission-invariants.sql','b12464b760b6f6206f6f4449bc8cb5b0991ee59ee6771c6ca09b16c1d84f88e9'],
  // Hosted126 run39653894287 rejected the old synthetic-control next action.
  // Preserve that casualty as a negative control; use a valid structured action
  // for the positive save. Migration bytes and all other oracle pins are unchanged.
  // Native126 run39667772634 reached the real Storage direct-delete guard.
  // Preserve its denial; exact synthetic cleanup temporarily uses Storage's local opt-in.
  ['account-completion-full-chain-invariants.sql','29f01cf2178fdf8ceafd512bbb5622ebcaa37b75ded65ae740373c76701c29b9'],
];
for(const [file,sha] of accountProofs) test('pins exact reviewed account oracle or bounded fixture successor: '+file,()=>{
  assert.equal(hash(readFileSync(join(root,'tests/db',file))),sha);
  assert.ok(read('.github/workflows/db-contract-matrix.yml').includes("'tests/db/"+file+"'"));
});
test('complete126 reuses existing substantive account proofs and verifies disabled rollout/residue',()=>{
  const driver=read('tests/db/account-closure-full-chain.mjs');
  const pending=driver.indexOf("applyAccountStage(MAIN_T2_ACCOUNT_MIGRATIONS[0]");
  const u1=driver.indexOf("if (args.profile !== 'main-120')");
  const recording=driver.indexOf("applyAccountStage(MAIN_T2_ACCOUNT_MIGRATIONS[1]");
  const coaching=driver.indexOf("applyAccountStage(MAIN_T2_ACCOUNT_MIGRATIONS[2]");
  const completion=driver.indexOf('const completion=MAIN_T2_ACCOUNT_MIGRATIONS[3]');
  assert.ok(pending<u1 && u1<recording && recording<coaching && coaching<completion);
  for(const [file] of accountProofs) assert.ok(driver.includes("'tests/db/"+file+"'"));
  assert.ok(driver.includes("'-v', 'ON_ERROR_STOP=1'"));
  for(const token of ['completion leaked into an earlier account checkpoint',
    'completion proof must restore disabled configuration','synthetic coverage escaped rollback',
    'completion fixture Auth residue','completion fixture storage residue','completion fixture table escaped rollback'])
    assert.ok(driver.includes(token),token);
});

test('real Storage guard readback is retained with image and SQL identity before completion execution',()=>{
  const driver=read('tests/db/account-closure-full-chain.mjs');
  const receipt=driver.indexOf("writeFileSync(join(evidence,'storage-delete-guard.json')");
  const execution=driver.indexOf('const completionProof=sql(');
  assert.ok(receipt>driver.indexOf("'functionDefinition',pg_get_functiondef(p.oid)"));
  assert.ok(receipt<execution);
  const binding=driver.slice(receipt,execution);
  for(const token of ["'database-image.json'",'completionSqlSha256','trigger.enabled',"trigger.type===10"])
    assert.ok(binding.includes(token),token);
});

test('billing129 independently pins corrected SQL and appends exactly one stage after unchanged128',()=>{
  assert.deepEqual(physical,billingReceiving);
  assert.equal(hash(readFileSync(join(root,'backend/supabase/migrations',BILLING.name))),BILLING.sha256);
  const before=buildMainU1ReplayPlan(retentionReceiving,'main-t2-retention-128');
  const plan=buildMainU1ReplayPlan(physical,'main-completion-billing-129');
  assert.equal(plan.migrations,129); assert.equal(plan.executed,false);
  assert.deepEqual(plan.stages.slice(0,-1),before.stages);
  assert.deepEqual(plan.stages.at(-1),{name:'completion-billing',versions:[...before.stages.at(-1).versions,BILLING.version]});
  assert.deepEqual(parseMainProofArguments(['--plan','--profile=main-completion-billing-129']),
    {profile:'main-completion-billing-129',plan:true,cleanup:false});
  for(const profile of ['main-120','main-u1-121','main-analytics-u1-122','main-t2-account-126','main-t2-fence-127','main-t2-retention-128'])
    assert.throws(()=>buildMainU1ReplayPlan(physical,profile),/unreviewed migration/);
});
for(const member of billingReceiving) {
  test('billing129 refuses missing reviewed member: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(billingReceiving.filter(row=>row.name!==member.name),'main-completion-billing-129'),/reviewed migration missing/);
  });
  test('billing129 refuses changed reviewed bytes: '+member.name,()=>{
    assert.throws(()=>buildMainU1ReplayPlan(billingReceiving.map(row=>row.name===member.name?{...row,sha256:'0'.repeat(64)}:row),
      'main-completion-billing-129'),/reviewed migration digest changed/);
  });
}
test('billing129 refuses aliases, duplicates, and unknown extensions rather than accepting by count',()=>{
  const profile='main-completion-billing-129';
  assert.throws(()=>buildMainU1ReplayPlan([...billingReceiving,BILLING],profile),/duplicate migration name/);
  assert.throws(()=>buildMainU1ReplayPlan([...billingReceiving,{...BILLING,name:BILLING.version+'_alias.sql'}],profile),/duplicate migration version/);
  assert.throws(()=>buildMainU1ReplayPlan([...billingReceiving,{name:'20261028000000_unknown.sql',version:'20261028000000',sha256:'a'.repeat(64)}],profile),/unreviewed migration/);
});
test('billing129 runtime applies last and executes the real oracle with ACL, rollback and nonactivation evidence',()=>{
  const driver=read('tests/db/account-closure-full-chain.mjs');
  const billing=driver.indexOf('if(billingT2) {');
  assert.ok(billing>driver.indexOf("console.log('CONTENT-FREE RETENTION FULL-CHAIN CATALOG PASSED')"));
  const tail=driver.slice(billing,driver.indexOf('} catch (error)',billing));
  for(const token of ['MAIN_COMPLETION_BILLING_MIGRATION',"cli(['migration','up','--local'])",'billing history is incomplete',
    "readFileSync('tests/db/account-completion-billing-full-chain-invariants.sql'",'settlement must preserve existing table and base-RPC ACLs',
    'settlement proof must restore disabled unbound configuration','completion-billing-catalog.json']) assert.ok(tail.includes(token),token);
});

// Repository registration is NOT an installed-schema or release attestation.
test('missing-Start is pinned and excluded from every historical replay, including retirement',()=>{
  assert.deepEqual(repositoryPhysical.find(row=>row.name===START_ABANDONMENT.name),START_ABANDONMENT);
  for(const [profile,rows] of [['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving],
    ['main-completion-billing-129',billingReceiving],
    ['main-coaching-retirement-129',repositoryPhysical.filter(row=>row.name!==START_ABANDONMENT.name)]]) {
    const before=buildMainU1ReplayPlan(rows,profile);
    const plan=buildMainU1ReplayPlan([...rows,START_ABANDONMENT],profile);
    assert.deepEqual(plan.stages,before.stages);
    assert.deepEqual(plan.replayFiles,before.replayFiles);
    assert.equal(plan.migrations,before.migrations);
    assert.equal(plan.repositoryMigrations,before.repositoryMigrations+1);
    assert.deepEqual(plan.withheld.find(row=>row.name===START_ABANDONMENT.name),{...START_ABANDONMENT,status:'NOT REPLAYED'});
    assert.ok(plan.stages.every(stage=>!stage.versions.includes(START_ABANDONMENT.version)));
    assert.ok(!plan.replayFiles.includes(START_ABANDONMENT.name));
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...START_ABANDONMENT,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,START_ABANDONMENT,START_ABANDONMENT],profile),/duplicate migration name/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,START_ABANDONMENT,{...START_ABANDONMENT,name:START_ABANDONMENT.version+'_alias.sql'}],profile),/duplicate migration version/);
    assert.throws(()=>buildMainU1ReplayPlan([...rows,{...START_ABANDONMENT,name:START_ABANDONMENT.version+'_alias.sql'}],profile),/unreviewed migration/);
  }
});
test('missing-Start native proof runs on the exact head and retains its separate receipts',()=>{
  const workflow=read('.github/workflows/db-contract-matrix.yml');
  for(const file of ['recording-start-abandonment-realpg.test.mjs','recording-start-abandonment.integration.test.ts'])
    assert.ok(workflow.includes("- 'tests/db/"+file+"'"));
  assert.ok(workflow.indexOf('node tests/db/recording-start-abandonment-realpg.test.mjs')>workflow.indexOf('[ "$actual_head" = "$PROOF_HEAD_SHA" ]'));
  assert.ok(workflow.includes('artifacts/recording-start-abandonment/receipts.json'));
});

test('coaching readiness is pinned physical inventory but never added to a historical account replay', () => {
  assert.deepEqual(repositoryPhysical.find(row => row.name === COACHING_READINESS.name), COACHING_READINESS);
  const profile = 'main-completion-billing-129';
  const plan = buildMainU1ReplayPlan(repositoryPhysical, profile);
  assert.deepEqual(plan.withheld.find(row => row.name === COACHING_READINESS.name), {...COACHING_READINESS, status:'NOT REPLAYED'});
  assert.ok(!plan.replayFiles.includes(COACHING_READINESS.name));
  assert.ok(plan.stages.every(stage => !stage.versions.includes(COACHING_READINESS.version)));
  assert.throws(() => buildMainU1ReplayPlan(repositoryPhysical.map(row => row.name === COACHING_READINESS.name
    ? {...row, sha256:'0'.repeat(64)} : row), profile), /withheld migration digest changed/);
});

test('completion qualification is pinned withheld inventory: no historical profile replays, stages or records it', () => {
  assert.deepEqual(repositoryPhysical.find(row => row.name === COMPLETION_QUALIFICATION.name), COMPLETION_QUALIFICATION);
  for (const profile of ['main-completion-billing-129', 'main-coaching-retirement-129', 'main-save-journal-cleanup-135', 'main-completion-settlement-136']) {
    const plan = buildMainU1ReplayPlan(repositoryPhysical, profile);
    assert.deepEqual(plan.withheld.find(row => row.name === COMPLETION_QUALIFICATION.name), {...COMPLETION_QUALIFICATION, status:'NOT REPLAYED'}, profile);
    assert.ok(!plan.replayFiles.includes(COMPLETION_QUALIFICATION.name), profile);
    assert.ok(plan.stages.every(stage => !stage.versions.includes(COMPLETION_QUALIFICATION.version)), profile);
    assert.throws(() => buildMainU1ReplayPlan(repositoryPhysical.map(row => row.name === COMPLETION_QUALIFICATION.name
      ? {...row, sha256:'0'.repeat(64)} : row), profile), /withheld migration digest changed/, profile);
  }
});

test('main-completion-qualification-137 replays the settlement rehearsal, keeps 20261128220000 out of the version-sorted stages, and runs its oracle and native race', () => {
  const plan = buildMainU1ReplayPlan(repositoryPhysical, 'main-completion-qualification-137');
  const settlement = buildMainU1ReplayPlan(repositoryPhysical, 'main-completion-settlement-136');
  assert.deepEqual(plan.stages, settlement.stages, 'the qualification profile replays exactly the settlement rehearsal stages');
  assert.deepEqual(plan.replayFiles, settlement.replayFiles);
  assert.ok(plan.withheld.some(row => row.name === COMPLETION_QUALIFICATION.name && row.status === 'NOT REPLAYED'));
  assert.ok(plan.stages.every(stage => !stage.versions.includes(COMPLETION_QUALIFICATION.version)));
  const source = read('tests/db/account-closure-full-chain.mjs');
  const step = source.slice(source.indexOf('if(qualificationT2) {'), source.indexOf("console.log('ACCOUNT COMPLETION QUALIFICATION FULL-CHAIN CATALOG PASSED');"));
  assert.ok(step.indexOf("cli(['migration','up','--local','--include-all'])") > 0);
  assert.ok(step.indexOf("readFileSync('tests/db/account-completion-qualification-full-chain-invariants.sql','utf8')") > step.indexOf("'qualification installed ledger differs'"));
  assert.ok(source.indexOf('if(qualificationT2) {') > source.indexOf('if(settlementT2) {'), 'qualification applies after 129');
  const workflow = read('.github/workflows/db-contract-matrix.yml');
  assert.ok(workflow.includes('node --test tests/db/account-completion-qualification-realpg.test.mjs'));
  assert.ok(workflow.indexOf('node --test tests/db/account-completion-qualification-realpg.test.mjs') > workflow.indexOf('[ "$actual_head" = "$PROOF_HEAD_SHA" ]'));
  for (const file of ['tests/db/account-completion-qualification-full-chain-invariants.sql', 'tests/db/account-completion-qualification-realpg.test.mjs'])
    assert.ok(workflow.includes("- '" + file + "'"), 'missing qualification proof trigger: ' + file);
});

test('profile 137 judges the post-129 inventory with an exact change map: pending fails, exact passes, any other drift fails', () => {
  const keys = Object.keys(QUALIFICATION_T2_CHANGES).sort();
  assert.deepEqual(keys, ['function:public._account_completion_lock_v1(uuid, uuid, uuid, text)',
    'function:public.claim_account_pending_completion_v1(uuid, uuid, text)',
    'function:public.complete_account_pending_completion_v1(uuid, uuid, uuid, text)',
    'function:public.read_account_completion_status_v1(uuid, text, text)', 'table:public.account_completion_coverage']);
  const previous = { ledger: ['20261027192550', '20261119200000'],
    expected: Object.fromEntries([...keys, 'function:public.get_analytics_summary(uuid)'].map((k, i) => [k, `old${i}`])) };
  // Proof run 46209603687: the admission checks of the two re-declared reviewed functions flip, and the settlement block's
  // ledger gains exactly 20261128220000. Nothing else outside the catalog may change.
  const flips = ['function:public.claim_account_pending_completion_v1(uuid,uuid,text)', 'function:public.read_account_completion_status_v1(uuid,text,text)'];
  const checks = ok => JSON.stringify({ checks: [...flips.map(name => ({ ok, name })), { ok: true, name: 'capture-column' }] });
  const settlement = ledger => JSON.stringify({ major: 17, ledger, functions: [['f', 'x']] });
  const tailBefore = ['true', 'true', checks(true), 'true', settlement(previous.ledger)];
  const tail = ['true', 'true', checks(false), 'true', settlement([...previous.ledger, '20261128220000'].sort())];
  const before = [JSON.stringify(previous.ledger), JSON.stringify(previous.expected), ...tailBefore];
  const observed = { ...previous.expected, ...Object.fromEntries(keys.map((k, i) => [k, `new${i}`])) };
  const after = [JSON.stringify([...previous.ledger, '20261128220000'].sort()), JSON.stringify(observed), ...tail];
  const exact = Object.fromEntries(keys.map((k, i) => [k, `new${i}`]));
  // A pending pin retains its observation and still fails.
  assert.throws(() => assertQualificationDrift(previous, before, after), /qualification catalog mismatch/);
  assert.deepEqual(assertQualificationDrift(previous, before, after, exact), exact);
  const drift = [after[0], JSON.stringify({ ...observed, 'function:public.get_analytics_summary(uuid)': 'drift' }), ...tail];
  assert.throws(() => assertQualificationDrift(previous, before, drift, exact), /drift outside the expected change map/);
  const unchangedFn = [after[0], JSON.stringify({ ...observed, [keys[0]]: previous.expected[keys[0]] }), ...tail];
  assert.throws(() => assertQualificationDrift(previous, before, unchangedFn, exact), /drift outside the expected change map/);
  assert.throws(() => assertQualificationDrift(previous, before, [after[0], after[1], 'false', ...tail.slice(1)], exact), /non-catalog evidence changed/);
  // Only the two named admission checks may flip, and only true -> false.
  const otherFlip = JSON.stringify({ checks: [...flips.map(name => ({ ok: false, name })), { ok: false, name: 'capture-column' }] });
  assert.throws(() => assertQualificationDrift(previous, before, [after[0], after[1], 'true', 'true', otherFlip, 'true', tail[4]], exact), /non-catalog evidence changed/);
  const oneFlip = JSON.stringify({ checks: [{ ok: false, name: flips[0] }, { ok: true, name: flips[1] }, { ok: true, name: 'capture-column' }] });
  assert.throws(() => assertQualificationDrift(previous, before, [after[0], after[1], 'true', 'true', oneFlip, 'true', tail[4]], exact), /non-catalog evidence changed/);
  // The settlement block's ledger gains exactly the qualification version; its functions must not change.
  assert.throws(() => assertQualificationDrift(previous, before, [...after.slice(0, 6), settlement(previous.ledger)], exact), /non-catalog evidence changed/);
  assert.throws(() => assertQualificationDrift(previous, before,
    [...after.slice(0, 6), JSON.stringify({ major: 17, ledger: [...previous.ledger, '20261128220000'].sort(), functions: [['f', 'drift']] })], exact), /non-catalog evidence changed/);
  assert.throws(() => assertQualificationDrift(previous, before, [JSON.stringify(previous.ledger), after[1], ...tail], exact), /ledger mismatch/);
  const source = read('tests/db/account-closure-full-chain.mjs');
  const step = source.slice(source.indexOf('if(qualificationT2) {'), source.indexOf("console.log('ACCOUNT COMPLETION QUALIFICATION FULL-CHAIN CATALOG PASSED');"));
  assert.ok(step.indexOf('observeQualificationReleaseCatalog({') >= 0 && step.indexOf('observeQualificationReleaseCatalog({') < step.indexOf("cli(['migration','up','--local','--include-all'])"));
});

test('strict app-instance migration is pinned repository inventory, not historical replay authority',()=>{
  assert.deepEqual(repositoryPhysical.find(row=>row.name===STRICT_APP_INSTANCE.name),STRICT_APP_INSTANCE);
  const prior=buildMainU1ReplayPlan(main,'main-120');
  const after=buildMainU1ReplayPlan([...main,STRICT_APP_INSTANCE],'main-120');
  assert.deepEqual(after.stages,prior.stages);
  assert.deepEqual(after.replayFiles,prior.replayFiles);
  assert.deepEqual(after.withheld,[{...STRICT_APP_INSTANCE,status:'NOT REPLAYED'}]);
  assert.throws(()=>buildMainU1ReplayPlan([...main,{...STRICT_APP_INSTANCE,sha256:'0'.repeat(64)}],'main-120'),/withheld migration digest changed/);
});

// Host-port collision controls (#2083 follow-up). A real bind probe, no Docker: the stack must publish only ports the
// kernel never hands to outgoing connections, and must stop before "supabase start" if one is already held.
const listen = (port = 0) => new Promise((done, fail) => { const server = net.createServer();
  server.once('error', fail).listen(port, '127.0.0.1', () => done(server)); });
const close = server => new Promise(done => server.close(done));
const freePort = async () => { const server = await listen(); const { port } = server.address(); await close(server); return port; };

test('native proof config publishes api and db below the ephemeral range and keeps the mail catcher off', () => {
  const config = nativeProofConfig('closure-proof-0123456789abcdef');
  assert.equal(config, 'project_id = "closure-proof-0123456789abcdef"\n[api]\nport = 24321\n[db]\nport = 24322\nshadow_port = 24320\n'
    + 'major_version = 17\n[db.seed]\nenabled = false\n[inbucket]\nenabled = false\n');
  assert.deepEqual(Object.values(NATIVE_PROOF_PORTS).filter(port => port >= 32768), []);
  assert.doesNotThrow(() => assertPortsOutsideEphemeralRange('32768\t60999\n'));
});

test('ephemeral-range guard refuses ports the kernel can hand to clients (negative controls)', () => {
  assert.throws(() => assertPortsOutsideEphemeralRange('32768\t60999', { api: 54321, db: 54322 }),
    /inside the ephemeral range 32768-60999: api 54321, db 54322/, 'the CLI defaults must be refused');
  assert.throws(() => assertPortsOutsideEphemeralRange('1024 65535'), /api 24321, db 24322/, 'a runner whose range covers the new ports must stop');
  assert.throws(() => assertPortsOutsideEphemeralRange(''), /unreadable ephemeral port range/);
  assert.throws(() => assertPortsOutsideEphemeralRange('60999 32768'), /unreadable ephemeral port range/);
});

test('port probe passes when every proof port is free', async () => {
  const ports = { api: await freePort(), db: await freePort() };
  assert.doesNotThrow(() => assertProofPortsFree(ports));
});

test('port probe stops when a service is listening on a proof port', async () => {
  const holder = await listen();
  const ports = { api: await freePort(), db: holder.address().port };
  try {
    assert.throws(() => assertProofPortsFree(ports), new RegExp(`already in use before supabase start \\(stopping, not retried\\): ${ports.db} \\(`));
  } finally { await close(holder); }
  assert.doesNotThrow(() => assertProofPortsFree(ports), 'the same port passes once released');
});

test('port probe stops when an ordinary outgoing connection holds a proof port', async () => {
  const server = await listen();
  const client = net.connect(server.address().port, '127.0.0.1');
  await new Promise(done => client.once('connect', done));
  try {
    assert.throws(() => assertProofPortsFree({ db: client.localPort }), new RegExp(`: ${client.localPort} \\(`));
  } finally { client.destroy(); await close(server); }
});

test('port probe stops when a closed connection still holds a proof port in TIME_WAIT', async () => {
  // The client closes first, so its port sits in TIME_WAIT: the same state that failed the mail catcher's bind.
  const peers = [];
  const server = net.createServer(socket => { peers.push(socket); socket.on('end', () => socket.end()); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const client = net.connect(server.address().port, '127.0.0.1');
  await new Promise(done => client.once('connect', done));
  const port = client.localPort;
  await new Promise(done => { client.once('close', done); client.end(); });
  try {
    assert.throws(() => assertProofPortsFree({ db: port }), new RegExp(`: ${port} \\(`));
  } finally { peers.forEach(socket => socket.destroy()); await close(server); }
});

test('a probe that cannot run stops the proof instead of passing', () => {
  assert.throws(() => assertProofPortsFree(NATIVE_PROOF_PORTS, () => ({ status: null, error: new Error('spawn python3 ENOENT'), stdout: '' })),
    /port probe did not run: spawn python3 ENOENT/);
  assert.throws(() => assertProofPortsFree(NATIVE_PROOF_PORTS, () => ({ status: 1, stderr: 'Traceback', stdout: '' })), /port probe did not run: Traceback/);
});

test('J6 reload grace is exact inventory, never staged by a historical account replay', () => {
  assert.deepEqual(repositoryPhysical.find(row=>row.name===J6_RELOAD_GRACE.name),J6_RELOAD_GRACE);
  const profilesOnEarlierSource=new Map([['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving]]);
  for(const profile of MAIN_PROFILES) {
    // Early proof profiles intentionally refuse later source migrations other than reviewed withheld inventory.
    // The later #2223 fence-lock inventory row is dropped too, so J6 is the last withheld row in this comparison.
    const base=profilesOnEarlierSource.get(profile) ?? repositoryPhysical.filter(row=>row.name!==J6_RELOAD_GRACE.name && row.name!==FEEDBACK_FENCE_OPEN_LOCK.name && row.name!==RUN_OWNED_START_RECOVERY.name && row.name!==RUN_OWNED_START_RECOVERY_REPIN.name && row.name!==RUN_OWNED_START_RECOVERY_REPIN_TYPED.name && row.name!==CANARY_READINESS_REFRESH.name && row.name!==J1E_RECOVERY.name && row.name!==REFUSED_SAVE.name && row.name!==NEVER_BILLED_DELETION.name && row.name!==DELETION_ADMISSION.name);
    const old=buildMainU1ReplayPlan(base,profile), next=buildMainU1ReplayPlan([...base,J6_RELOAD_GRACE],profile);
    assert.deepEqual(next.stages,old.stages,profile);
    assert.deepEqual(next.replayFiles,old.replayFiles,profile);
    assert.equal(next.repositoryMigrations,old.repositoryMigrations+1,profile);
    assert.deepEqual(next.withheld,[...old.withheld,{...J6_RELOAD_GRACE,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...base,{...J6_RELOAD_GRACE,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
});

test('the #2223 feedback fence open lock is exact inventory, never staged by a historical account replay', () => {
  assert.deepEqual(repositoryPhysical.find(row=>row.name===FEEDBACK_FENCE_OPEN_LOCK.name),FEEDBACK_FENCE_OPEN_LOCK);
  const profilesOnEarlierSource=new Map([['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving]]);
  for(const profile of MAIN_PROFILES) {
    // Early proof profiles intentionally refuse later source migrations other than reviewed withheld inventory.
    const base=profilesOnEarlierSource.get(profile) ?? repositoryPhysical.filter(row=>row.name!==FEEDBACK_FENCE_OPEN_LOCK.name && row.name!==RUN_OWNED_START_RECOVERY.name && row.name!==RUN_OWNED_START_RECOVERY_REPIN.name && row.name!==RUN_OWNED_START_RECOVERY_REPIN_TYPED.name && row.name!==CANARY_READINESS_REFRESH.name && row.name!==J1E_RECOVERY.name && row.name!==REFUSED_SAVE.name && row.name!==NEVER_BILLED_DELETION.name && row.name!==DELETION_ADMISSION.name);
    const old=buildMainU1ReplayPlan(base,profile), next=buildMainU1ReplayPlan([...base,FEEDBACK_FENCE_OPEN_LOCK],profile);
    assert.deepEqual(next.stages,old.stages,profile);
    assert.deepEqual(next.replayFiles,old.replayFiles,profile);
    assert.equal(next.repositoryMigrations,old.repositoryMigrations+1,profile);
    assert.deepEqual(next.withheld,[...old.withheld,{...FEEDBACK_FENCE_OPEN_LOCK,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...base,{...FEEDBACK_FENCE_OPEN_LOCK,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
});

test('the J7.c run-owned start recovery is exact inventory, never staged by a historical account replay', () => {
  assert.deepEqual(repositoryPhysical.find(row=>row.name===RUN_OWNED_START_RECOVERY.name),RUN_OWNED_START_RECOVERY);
  const profilesOnEarlierSource=new Map([['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving]]);
  for(const profile of MAIN_PROFILES) {
    // Early proof profiles intentionally refuse later source migrations other than reviewed withheld inventory.
    const base=profilesOnEarlierSource.get(profile) ?? repositoryPhysical.filter(row=>row.name!==RUN_OWNED_START_RECOVERY.name && row.name!==RUN_OWNED_START_RECOVERY_REPIN.name && row.name!==RUN_OWNED_START_RECOVERY_REPIN_TYPED.name && row.name!==CANARY_READINESS_REFRESH.name && row.name!==J1E_RECOVERY.name && row.name!==REFUSED_SAVE.name && row.name!==NEVER_BILLED_DELETION.name && row.name!==DELETION_ADMISSION.name);
    const old=buildMainU1ReplayPlan(base,profile), next=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY],profile);
    assert.deepEqual(next.stages,old.stages,profile);
    assert.deepEqual(next.replayFiles,old.replayFiles,profile);
    assert.equal(next.repositoryMigrations,old.repositoryMigrations+1,profile);
    assert.deepEqual(next.withheld,[...old.withheld,{...RUN_OWNED_START_RECOVERY,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...base,{...RUN_OWNED_START_RECOVERY,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
});

test('the J7.c recovery-pin repair is exact inventory, never staged by a historical account replay', () => {
  assert.deepEqual(repositoryPhysical.find(row=>row.name===RUN_OWNED_START_RECOVERY_REPIN.name),RUN_OWNED_START_RECOVERY_REPIN);
  const profilesOnEarlierSource=new Map([['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving]]);
  for(const profile of MAIN_PROFILES) {
    // Early proof profiles intentionally refuse later source migrations other than reviewed withheld inventory.
    const base=profilesOnEarlierSource.get(profile) ?? repositoryPhysical.filter(row=>row.name!==RUN_OWNED_START_RECOVERY_REPIN.name && row.name!==RUN_OWNED_START_RECOVERY_REPIN_TYPED.name && row.name!==CANARY_READINESS_REFRESH.name && row.name!==J1E_RECOVERY.name && row.name!==REFUSED_SAVE.name && row.name!==NEVER_BILLED_DELETION.name && row.name!==DELETION_ADMISSION.name);
    const old=buildMainU1ReplayPlan(base,profile), next=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN],profile);
    assert.deepEqual(next.stages,old.stages,profile);
    assert.deepEqual(next.replayFiles,old.replayFiles,profile);
    assert.equal(next.repositoryMigrations,old.repositoryMigrations+1,profile);
    assert.deepEqual(next.withheld,[...old.withheld,{...RUN_OWNED_START_RECOVERY_REPIN,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...base,{...RUN_OWNED_START_RECOVERY_REPIN,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
});

test('the J7.c repair lint forward fix is exact inventory, never staged by a historical account replay', () => {
  assert.deepEqual(repositoryPhysical.find(row=>row.name===RUN_OWNED_START_RECOVERY_REPIN_TYPED.name),RUN_OWNED_START_RECOVERY_REPIN_TYPED);
  assert.deepEqual(repositoryPhysical.find(row=>row.name===CANARY_READINESS_REFRESH.name),CANARY_READINESS_REFRESH);
  const profilesOnEarlierSource=new Map([['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving]]);
  for(const profile of MAIN_PROFILES) {
    // Early proof profiles intentionally refuse later source migrations other than reviewed withheld inventory.
    const base=profilesOnEarlierSource.get(profile) ?? repositoryPhysical.filter(row=>row.name!==RUN_OWNED_START_RECOVERY_REPIN_TYPED.name && row.name!==CANARY_READINESS_REFRESH.name && row.name!==J1E_RECOVERY.name && row.name!==REFUSED_SAVE.name && row.name!==NEVER_BILLED_DELETION.name && row.name!==DELETION_ADMISSION.name);
    const old=buildMainU1ReplayPlan(base,profile), next=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN_TYPED],profile);
    assert.deepEqual(next.stages,old.stages,profile);
    assert.deepEqual(next.replayFiles,old.replayFiles,profile);
    assert.equal(next.repositoryMigrations,old.repositoryMigrations+1,profile);
    assert.deepEqual(next.withheld,[...old.withheld,{...RUN_OWNED_START_RECOVERY_REPIN_TYPED,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...base,{...RUN_OWNED_START_RECOVERY_REPIN_TYPED,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
    const withRefresh=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN_TYPED,CANARY_READINESS_REFRESH],profile);
    const withRecovery=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN_TYPED,CANARY_READINESS_REFRESH,J1E_RECOVERY],profile);
    assert.deepEqual(withRecovery.stages,withRefresh.stages,profile);
    assert.deepEqual(withRecovery.replayFiles,withRefresh.replayFiles,profile);
    assert.deepEqual(withRecovery.withheld,[...withRefresh.withheld,{...J1E_RECOVERY,status:'NOT REPLAYED'}],profile);
    const withRefusedSave=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN_TYPED,CANARY_READINESS_REFRESH,J1E_RECOVERY,REFUSED_SAVE],profile);
    assert.deepEqual([withRefusedSave.stages,withRefusedSave.replayFiles],[withRecovery.stages,withRecovery.replayFiles],profile);
    assert.deepEqual(withRefusedSave.withheld,[...withRecovery.withheld,{...REFUSED_SAVE,status:'NOT REPLAYED'}],profile);
    // Never-billed deletion is pinned inventory, never replayed by a historical profile (its own suites prove it).
    const withNeverBilled=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN_TYPED,CANARY_READINESS_REFRESH,J1E_RECOVERY,REFUSED_SAVE,NEVER_BILLED_DELETION],profile);
    assert.deepEqual([withNeverBilled.stages,withNeverBilled.replayFiles],[withRefusedSave.stages,withRefusedSave.replayFiles],profile);
    assert.deepEqual(withNeverBilled.withheld,[...withRefusedSave.withheld,{...NEVER_BILLED_DELETION,status:'NOT REPLAYED'}],profile);
    // Deletion admission is pinned inventory too, never replayed by a historical profile (its own suite proves it).
    const withAdmission=buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN_TYPED,CANARY_READINESS_REFRESH,J1E_RECOVERY,REFUSED_SAVE,NEVER_BILLED_DELETION,DELETION_ADMISSION],profile);
    assert.deepEqual([withAdmission.stages,withAdmission.replayFiles],[withNeverBilled.stages,withNeverBilled.replayFiles],profile);
    assert.deepEqual(withAdmission.withheld,[...withNeverBilled.withheld,{...DELETION_ADMISSION,status:'NOT REPLAYED'}],profile);
    assert.deepEqual(withRefresh.stages,next.stages,profile);
    assert.deepEqual(withRefresh.replayFiles,next.replayFiles,profile);
    assert.equal(withRefresh.repositoryMigrations,next.repositoryMigrations+1,profile);
    assert.deepEqual(withRefresh.withheld,[...next.withheld,{...CANARY_READINESS_REFRESH,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...base,RUN_OWNED_START_RECOVERY_REPIN_TYPED,
      {...CANARY_READINESS_REFRESH,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
});

test('weekly-only goal grant is pinned inventory, not historical closure replay authority',()=>{
  assert.deepEqual(currentRepositoryPhysical.find(row=>row.name===GOAL_SYNC.name), GOAL_SYNC);
  const early=new Map([['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving]]);
  for(const profile of MAIN_PROFILES) {
    const original=early.get(profile) ?? repositoryPhysical;
    const before=buildMainU1ReplayPlan(original,profile);
    const after=buildMainU1ReplayPlan([...original,GOAL_SYNC],profile);
    assert.deepEqual(after.stages,before.stages,profile);
    assert.deepEqual(after.replayFiles,before.replayFiles,profile);
    assert.equal(after.repositoryMigrations,before.repositoryMigrations+1,profile);
    assert.deepEqual(after.withheld,[...before.withheld,{...GOAL_SYNC,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...original,{...GOAL_SYNC,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
});

// Retry Save, one coaching generation per take, the charged coaching day and the deciding check of each Focus point have their own tests; none is authority for a historical replay.
for(const LATER of [TRIAL_RETRY_SAVE,ONE_COACHING_GENERATION,COACHING_CHARGED_DAY,FOCUS_DECIDED_BY,TRANSCRIPT_POINTS,FEEDBACK_REPLY_EMAIL,PAID_ACCOUNT_DELETION,SERVICE_ONLY_GRANTS,FINISHED_ZERO_FILLER,COACHING_CHARGE_ONCE,ONE_PACE_METHOD,REMOVE_SAVED_TRANSCRIPT])test(`${LATER.name} is pinned inventory and cannot enter any historical replay`,()=>{
  assert.deepEqual(currentRepositoryPhysical.find(row=>row.name===LATER.name),LATER);
  const early=new Map([['main-120',main],['main-u1-121',receiving],['main-analytics-u1-122',analyticsReceiving],
    ['main-t2-account-126',fullReceiving],['main-t2-fence-127',fenceReceiving],['main-t2-retention-128',retentionReceiving]]);
  for(const profile of MAIN_PROFILES) {
    const original=early.get(profile) ?? repositoryPhysical;
    const before=buildMainU1ReplayPlan([...original,GOAL_SYNC],profile);
    const after=buildMainU1ReplayPlan([...original,GOAL_SYNC,LATER],profile);
    assert.deepEqual(after.stages,before.stages,profile);
    assert.deepEqual(after.replayFiles,before.replayFiles,profile);
    assert.equal(after.repositoryMigrations,before.repositoryMigrations+1,profile);
    assert.deepEqual(after.withheld,[...before.withheld,{...LATER,status:'NOT REPLAYED'}],profile);
    assert.throws(()=>buildMainU1ReplayPlan([...original,GOAL_SYNC,{...LATER,sha256:'0'.repeat(64)}],profile),/withheld migration digest changed/);
  }
});
