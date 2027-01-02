// Native runner observations are execution evidence, never native database or live acceptance.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';

const hash=value=>createHash('sha256').update(value).digest('hex');
export const NATIVE_REPORTER='scripts/lib/nativeTestExecutionEvidence.mjs';
export const MODEL_PRIVACY_BROWSER_TEST='tests/model-dropin/errorContextPrivacy.node.test.mjs';
export const NIGHTLY_BROWSER_TIMEOUT_TEST='tests/model-dropin/nightlyBrowserTimeout.node.test.mjs';
export const SQL_CONSUMER='tests/unit/accountCompletionBillingSettlement.test.ts';
export const SQL_INPUTS=Object.freeze([
  'backend/supabase/migrations/20261027192550_account_completion_billing_settlement.sql',
  'tests/db/account-completion-billing-full-chain-invariants.sql',
]);
export const SQL_CONTRACTS=Object.freeze([
  // #2079, then one coaching generation per take, then the charged coaching day, then the deciding check of each Focus point, then transcript points, then the feedback reply address: each exact catalog pre/postflight and candidate executed in the disposable T2 chain.
  Object.freeze({consumer:'tests/unit/t2MigrationPostflightNeverBilledRelease.test.js',
    files:Object.freeze(['scripts/trial-retry-save-db-preflight.sql',
      'backend/supabase/migrations/20261224154000_trial_retry_save_same_admission_2079.sql',
      'scripts/trial-retry-save-db-postflight.sql',
      'scripts/one-coaching-generation-db-preflight.sql','backend/supabase/migrations/20261224230000_one_coaching_generation_per_take.sql',
      'scripts/one-coaching-generation-db-postflight.sql',
      'scripts/coaching-charged-day-db-preflight.sql','backend/supabase/migrations/20261225100000_coaching_quota_charged_day.sql',
      'scripts/coaching-charged-day-db-postflight.sql',
      'scripts/focus-point-decided-by-db-preflight.sql','backend/supabase/migrations/20261225140000_focus_point_decided_by.sql',
      'scripts/focus-point-decided-by-db-postflight.sql',
      'scripts/transcript-points-db-preflight.sql','backend/supabase/migrations/20261227180000_transcript_points.sql',
      'scripts/transcript-points-db-postflight.sql',
      'scripts/feedback-reply-email-db-preflight.sql','backend/supabase/migrations/20261227181000_feedback_reply_email.sql',
      'scripts/feedback-reply-email-db-postflight.sql',
      'scripts/stripe-refund-followups-db-preflight.sql','scripts/stripe-refund-followups-db-postflight.sql',
      'scripts/finished-zero-filler-db-preflight.sql','backend/supabase/migrations/20261231140000_finished_zero_filler_count_is_evidence_1472.sql',
      'scripts/finished-zero-filler-db-postflight.sql',
      'scripts/coaching-charge-once-db-preflight.sql','backend/supabase/migrations/20261231213500_coaching_charge_once_per_operation.sql',
      'scripts/coaching-charge-once-db-postflight.sql',
      'scripts/one-pace-method-db-preflight.sql','backend/supabase/migrations/20270102140000_analytics_summary_one_pace_method.sql',
      'scripts/one-pace-method-db-postflight.sql',
      'scripts/remove-saved-transcript-db-preflight.sql','backend/supabase/migrations/20270102150000_remove_saved_transcript.sql',
      'scripts/remove-saved-transcript-db-postflight.sql'])}),
  // #29: exact grant, read-only guards, and inverse execute against synthetic owner/access policies.
  // The separate disposable PostgREST matrix proves the HTTP client chain; no production acceptance here.
  Object.freeze({consumer:'tests/unit/goalSyncMigration.test.js',
    files:Object.freeze(['backend/supabase/migrations/20261224025117_goal_sync_weekly_column_grant_29.sql',
      'backend/supabase/rollbacks/20261224025117_goal_sync_weekly_column_grant_29.rollback.sql',
      'scripts/goal-sync-db-preflight.sql','scripts/goal-sync-db-postflight.sql'])}),
  // #29 on fresh disposable stacks (nightly 51690450753): the exact test baseline executed in PGlite over the #29 fixture; the
  // native PostgreSQL replay and the fresh-stack CI step prove the real chain. No live database.
  Object.freeze({consumer:'tests/unit/goalSyncTestBaseline.test.js',
    files:Object.freeze(['scripts/goal-sync-test-baseline.sql'])}),
  // J6: execute the exact migration and the read-only catalog postflight in PGlite, not a live database.
  Object.freeze({consumer:'tests/unit/appInstanceReloadGraceMigration.test.js',
    files:Object.freeze(['backend/supabase/migrations/20261215170000_app_instance_reload_grace_j6.sql',
      'scripts/app-instance-reload-handoff-db-postflight.sql'])}),
  // #2223 (J7.c): execute the exact owner-lock migration and its read-only pre/postflight in PGlite over the exact #1811 fence
  // migration, each refusing the opposite state; the native lock races run in the full-chain proof workflow. No live database.
  Object.freeze({consumer:'tests/unit/feedbackFenceOpenLockMigration.test.js',
    files:Object.freeze(['backend/supabase/migrations/20261216190000_feedback_fence_open_owner_lock.sql',
      'scripts/feedback-fence-open-lock-db-preflight.sql','scripts/feedback-fence-open-lock-db-postflight.sql'])}),
  // J7.c recovery: execute the exact migration and its read-only postflight in PGlite (refusing before the apply and after the
  // recovery); the native lock orderings and races run in the full-chain proof workflow. No live database.
  Object.freeze({consumer:'tests/unit/runOwnedStartRecoveryMigration.test.js',
    files:Object.freeze(['backend/supabase/migrations/20261217013000_run_owned_interrupted_start_recovery.sql',
      'scripts/run-owned-start-recovery-db-postflight.sql'])}),
  // The J7.c repair's lint forward fix: the exact migration and its read-only postflight run in PGlite on the full shipped
  // chain (the reviewed repair cases re-run on the typed body). The plpgsql_check RED/GREEN runs in repin-j7c-lint-proof.yml.
  Object.freeze({consumer:'tests/db/run-owned-start-recovery-repin-typed-j7c.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261217180000_repin_j7c_typed_window_constants.sql',
      'scripts/run-owned-start-recovery-repin-typed-db-postflight.sql',
      'backend/supabase/migrations/20261219210000_recover_j1e_completed_take.sql',
      'backend/supabase/migrations/20261219235500_refused_save_leaves_no_obligation.sql',
      'scripts/j1e-recovery-db-postflight.sql'])}),
  // Never-billed deletion: the exact migration and its read-only postflight (with negative controls) run in PGlite on the
  // completion chain. The native PG17 two-session races run in tests/db/account-completion-never-billed-realpg.test.mjs.
  Object.freeze({consumer:'tests/db/account-completion-never-billed.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261222160000_account_completion_never_billed_activation.sql',
      'scripts/never-billed-deletion-db-postflight.sql'])}),
  // Deletion admission: the exact migration and its read-only postflight (with negative controls) run in PGlite on the
  // completion chain (single session, WASM). The native PG17 two-session races run in tests/db/account-closure-admission-realpg.test.mjs.
  Object.freeze({consumer:'tests/db/account-closure-admission.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261223020000_account_closure_admission_requires_live_completion.sql',
      'scripts/deletion-admission-db-postflight.sql'])}),
  // Deletion for paying customers: the exact migration and its read-only check (install, pre-enable and active forms, with negative
  // controls) run in PGlite on the completion chain. Single session, WASM; no live database and no Stripe call.
  Object.freeze({consumer:'tests/db/paid-account-deletion.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261227190000_account_deletion_for_paying_customers.sql',
      'scripts/account-deletion-db-postflight.sql'])}),
  // Service-only grants: the exact migration and its read-only check (with negative controls) run in PGlite on the shipped chain, over
  // Supabase's default function grants. The native PostgreSQL replay is goal-sync-fresh-stack-replay-realpg. No live database.
  Object.freeze({consumer:'tests/db/service-only-rpc-grants.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261229210000_service_only_rpc_grants.sql',
      'scripts/service-only-rpc-grants-db-verify.sql'])}),
  // Enrolling one invited person for LIVE Stripe: the script itself runs in PGlite and the Edge function's own rule judges the row.
  Object.freeze({consumer:'tests/db/enroll-live-customer.integration.test.ts',
    files:Object.freeze(['scripts/enroll-live-customer.sql'])}),
  Object.freeze({consumer:SQL_CONSUMER,files:SQL_INPUTS}),
  Object.freeze({consumer:'tests/db/account-coaching-expiry-proposal.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261110173548_account_coaching_local_retirement.sql'])}),
  // #1829 refund follow-up signal: the migration runs in PGlite with Supabase's API roles mirrored.
  Object.freeze({consumer:'tests/unit/stripeRefundFollowups.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261112130000_stripe_refund_followups.sql'])}),
  Object.freeze({consumer:'tests/db/recording-start-abandonment.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261112133000_recording_start_abandonment_1643.sql'])}),
  // #1811 feedback fence: the ledger-11 attestation replays the exact migration in PGlite (both catalog contexts); the native
  // PG17 proofs (rwt-feedback-fence-realpg, feedback-fence-postflight-realpg) run in the full-chain proof workflow.
  Object.freeze({consumer:'tests/unit/t2MigrationPostflight.test.js',
    files:Object.freeze(['backend/supabase/migrations/20261114100000_rwt_feedback_fence_1811.sql'])}),
  // #1863 payment wall: the guard suite executes the exact migration over the full PGlite chain and writes its witness;
  // the native database is NOT RUN (no ledger-12 full-chain stage yet).
  Object.freeze({consumer:'tests/db/payment-wall-guards-1863.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261114170000_payment_wall_product_access_1863.sql'])}),
  // #1643 follow-up: the deleted-account save-journal cleanup functions execute over the actual recording/journal chain in PGlite;
  // native lock serialization and the shared live step are the realpg proof in the full-chain proof workflow.
  Object.freeze({consumer:'tests/db/deleted-account-save-journal-cleanup.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261119200000_deleted_account_save_journal_cleanup_1643.sql'])}),
  Object.freeze({consumer:'tests/db/practicePrivacyCurrentChain.integration.test.ts',
    files:Object.freeze([
      'backend/supabase/migrations/20261117105700_practice_privacy_choices_1835.sql',
      'tests/db/fixtures/practice-privacy-choices-1835.sql',
    ])}),
  // #1977: execute the exact migration in PGlite; no live database is involved.
  Object.freeze({consumer:'tests/db/coaching-model-readiness.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261126005433_coaching_model_readiness.sql'])}),
  Object.freeze({consumer:'tests/db/coaching-model-selection-checks.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261127144500_coaching_model_selection_checks.sql'])}),
  // PO 2026-11-29 (PR 2): the synthetic-run review evidence table; the exact migration executes in PGlite (client denial, run
  // binding, expiry, cascade). No live database is involved.
  Object.freeze({consumer:'tests/db/coaching-review-evidence.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261129190000_coaching_review_evidence.sql'])}),
  // PO 2026-11-29 Claude adapter: the provider migration (receipt provider, serving pin, one-time spend grant and ledger) executes
  // in PGlite over the actual receipt migration. No live database is involved.
  Object.freeze({consumer:'tests/db/claude-provider.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261129230000_claude_provider.sql'])}),
  // PO 2026-12-04 coaching fallback: the override, ranking, monthly cap and spend ledger migration executes in PGlite with the real
  // chain's default privileges mirrored; native contention for the cap runs in coaching-fallback-realpg. No live database is involved.
  Object.freeze({consumer:'tests/db/coaching-fallback.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261204120000_coaching_fallback.sql'])}),
  // #1900 / J1.e: the exact migration executes over the full PGlite chain; a coaching result admitted in trial is refused at the
  // wall clock once the trial ends. The native two-session race and the full-chain replay (profile main-take-crosses-expiry-138)
  // run in the account-closure full-chain proof workflow.
  Object.freeze({consumer:'tests/db/coaching-persist-product-access-1900.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261205030000_take_crosses_trial_expiry_1900.sql'])}),
  // #2079: the exact migration executes over the full PGlite chain after #1900; a take admitted in trial whose first save is
  // Stop's at-cap create after expiry saves under its lease, and every other at-cap create after expiry is still refused.
  Object.freeze({consumer:'tests/db/at-cap-save-keeps-take-lease-2079.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261205160000_at_cap_save_keeps_take_lease_2079.sql'])}),
  // #2090: the exact migration executes over the full PGlite chain after #2079; the real SpeechRuntimeController Stop and Retry Save
  // on an at-cap take report the save, the take's own completed 600 s save completes its row once, and anything else is still 40003.
  Object.freeze({consumer:'tests/db/at-cap-stop-reports-saved-2090.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261207140000_at_cap_first_completion_2090.sql'])}),
  // Focus Points partial coverage: the integration suite executes the exact migration over the full PGlite chain, proves the
  // finalize behavior (and its negative cases) as the owning user, and writes its witness. No live database is involved.
  Object.freeze({consumer:'tests/db/objective-evidence-partial-coverage.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261127210000_objective_evidence_partial_coverage.sql'])}),
  // #1643 completion qualification (single use): the exact migration over its actual predecessor chain in PGlite; the native race and
  // the full-chain replay (profile main-completion-qualification-137) run in the account-closure full-chain proof workflow.
  Object.freeze({consumer:'tests/db/account-completion-qualification.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261128220000_account_completion_qualification_single_use.sql',
      'tests/db/account-completion-qualification-full-chain-invariants.sql'])}),
  Object.freeze({consumer:'tests/db/account-closure-terminal-email.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261129233000_account_closure_terminal_email_minimization.sql'])}),
  // The read-only retention report: executed exactly as written over the shipped closure chain and sweep in PGlite.
  Object.freeze({consumer:'tests/db/account-closure-replay-unresolved-report.integration.test.ts',
    files:Object.freeze(['scripts/retention/account-closure-replay-unresolved-report.sql'])}),
  // #1827 D2 repeat tip: the catalog gate test executes the exact migration over the shipped PGlite chain and writes its witness;
  // the native database runs in the account-closure full-chain proof workflow (profile main-repeat-tip-134).
  Object.freeze({consumer:'tests/db/repeatTipPostflight.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261119120000_repeat_practised_tip.sql'])}),
  // #2055: execute the exact staged SQL in a disposable PGlite schema, including compatibility and strict refusal.
  Object.freeze({consumer:'tests/unit/strictAppInstanceMigration.test.js',
    files:Object.freeze(['backend/supabase/migrations/20261203180000_strict_app_instance.sql'])}),
  // J5.c closed-tab checkpoint: the exact-apply catalog gate executes the exact migration over the full PGlite chain, with Supabase
  // Cron and Supabase's default function grants, and writes its witness; tests/db/closed-tab-take-checkpoint-j5c.integration.test.ts
  // runs the same bytes on the same chain for recovery, expiry and the no-duplicate checks under enforcement OFF and ON.
  Object.freeze({consumer:'tests/db/closedTabCheckpointPostflight.integration.test.ts',
    files:Object.freeze(['backend/supabase/migrations/20261208010000_closed_tab_take_checkpoint_j5c.sql'])}),
  Object.freeze({consumer:'tests/db/canaryReadinessPostflight.integration.test.js',
    files:Object.freeze(['backend/supabase/migrations/20261209023000_canary_runtime_readiness_v1.sql',
      'scripts/canary-readiness-db-postflight.sql', 'backend/supabase/migrations/20261219020000_refresh_canary_runtime_readiness.sql',
      'scripts/canary-readiness-refresh-db-postflight.sql'])}),
]);
export const sqlContract=file=>SQL_CONTRACTS.find(item=>item.files.includes(file));
export const NATIVE_HELPERS=Object.freeze([
  {file:'tests/db/account-closure-full-chain.mjs',consumer:'tests/db/account-closure-full-chain-main-u1-plan.test.mjs',
    callables:['buildMainU1ReplayPlan','parseMainProofArguments'],claim:'actual planner callables only; Docker replay NOT RUN'},
  {file:'tests/db/t2-native-catalog-proof.mjs',consumer:'tests/db/t2-native-catalog-proof.test.mjs',
    callables:['createNativeT2CatalogProof','record','finish'],claim:'actual observer protocol callables with fake SQL; native database NOT RUN'},
  {file:'tests/db/retention-edited-take-full-chain.mjs',consumer:'tests/db/retention-edited-take-full-chain.test.mjs',
    callables:['observeEditedTakeRace','finalizeEditedTakeProof','createEditedTakePeer'],
    claim:'actual retention controller/oracle and fake-process transport controls only; native DB/Docker replay NOT RUN'},
  // #2225: the J7.c recovery's real-Auth lookup proof; the disposable-stack run is the account_closure_run-owned-auth job.
  {file:'tests/db/run-owned-start-recovery-auth.localstack.mjs',consumer:'tests/db/run-owned-start-recovery-auth-localstack-plan.test.mjs',
    callables:['localStackInputs','proveRealAuthLookup'],claim:'actual proof callables against a fake GoTrue admin only; real Auth NOT RUN'},
  {file:'tests/db/content-free-retention-evidence.realpg.mjs',consumer:'tests/db/retention-owner-matrix.test.mjs',
    callables:['assertRetentionOwners','cleanupOwnedRetentionFixture','observeRetentionOwnerRace',
      'ownedRetentionProcessIds','createRetentionLocalPeer','startOwnedRetentionFixture'],
    claim:'actual owner/cleanup/transport protocol guards only; native database NOT RUN'},
  // Node's default type stripping blanks annotations in place, so V8 offsets index the .ts source itself.
  {file:'tests/live/helpers/fixtureAudioStream.ts',consumer:'tests/live/helpers/fixtureAudioStream.node.test.mjs',
    callables:['injectAlignedFixtureAudio','resetFixtureAudioToStart','getFixtureGetUserMediaCalls'],
    claim:'actual harness state-machine callables with fake browser objects in node:vm; browser/audio/model NOT RUN'},
  // #1760 model comparison runner helpers: the real host-lock barrier, cleanup and launch-ownership code in temporary directories.
  {file:'tests/model-dropin/ownedCleanup.mjs',consumer:'tests/model-dropin/ownedCleanup.node.test.mjs',
    callables:['createCleanupBarrier','awaitOwnedCleanup','launchOwned'],
    claim:'actual cleanup barrier, owned-process cleanup and launch-ownership callables with real child processes; browser and live run NOT RUN'},
  {file:'tests/model-dropin/identityExclusion.mjs',consumer:'tests/model-dropin/identityExclusion.node.test.mjs',
    callables:['assertNotMaintainedIdentity'],claim:'actual maintained-identity refusal with synthetic identifiers; credentials and accounts NOT RUN'},
  // Bounded Supabase CLI installer for the disposable database-proof workflow: stall, retry, digest and version controls
  // against a local fake release server.
  {file:'scripts/ci/install-supabase-cli.mjs',consumer:'tests/unit/installSupabaseCli.test.mjs',
    callables:['installSupabaseCli','downloadOnce'],
    claim:'actual installer callables against a local fake release server; the real GitHub release download and hosted runner NOT RUN'},
  {file:'tools/cloud-test/scripts/resolve_rwt_served_release.mjs',consumer:'tools/cloud-test/tests/rwt_served_release.test.mjs',
    callables:['resolveRwtServedRelease','verifyRwtServedRelease'],
    claim:'actual runtime release identity and compatibility guards with mocked production responses and synthetic Git; deployment and live writes NOT RUN'},
  // #1906 restart and recovery proofs: the runner is spawned as fresh child processes (coverage inherited through the environment).
  {file:'tests/db/save-journal-restart-runner.mjs',consumer:'tests/db/deleted-account-save-journal-cleanup-realpg.test.mjs',
    callables:['createPsqlAdmin','runTeardown','runRecovery','tampered'],
    claim:'actual runner processes (shared teardown and governed recovery entry points) against an owned disposable PostgreSQL; hosted database, GitHub and live runs NOT RUN'},
  {file:'tests/helpers/productReplayMigrations.mjs',consumer:'tests/helpers/productReplayMigrations.test.mjs',
    callables:['isProductReplayMigration'],claim:'exact product replay filter exercised; native database NOT RUN'},
]);
const fail=message=>{throw new Error(message);};
function regular(root,file) {
  if(typeof file!=='string'||path.isAbsolute(file)||file.includes('\\')||path.posix.normalize(file)!==file||file.startsWith('../'))fail('Invalid native evidence path');
  const target=path.join(root,file);
  if(!fs.lstatSync(target).isFile()||fs.realpathSync(target)!==target)fail('Aliased native evidence source');
  return target;
}
export const nativeHelper=file=>NATIVE_HELPERS.find(item=>item.file===file);
// #1937 (Sam, option A): the real billing qualification suite runs natively under its own pinned profile.
// Its config and lock are pinned by digest, so a changed or added dependency needs review and re-pinning;
// every import resolves only through that frozen lock; the test may read only the checked-in SQL that its
// ephemeral PGlite applies and the locked PGlite package's own data in the owned cache; environment,
// network, writes and subprocesses stay denied. The import cache is prepared first, by the no-run warmup.
export const BILLING_DENO_PROFILE=Object.freeze({
  id:'billing-qualification-1937',
  config:'scripts/billing-qualification/deno.json',configSha256:'f9e269d53f538e5f4377dd463b4acf4baeb11b81bb528a872b831d9e9f791c08',
  lock:'scripts/billing-qualification/deno.lock',lockSha256:'87df4cd053d94345f6935ad12b70a21907f5dc3394ab92b80f4f4cb8989dfea9',
  sqlReads:Object.freeze([
  'tests/db/webhook-lifecycle-bootstrap.sql',
  'tests/db/trial-lifecycle-bootstrap.sql',
  'backend/supabase/migrations/20260521100000_auto_trial_entitlements.sql',
  'backend/supabase/migrations/20260812002000_webhook_lifecycle_completeness_1282.sql',
  'backend/supabase/migrations/20260812039500_webhook_duplicate_snapshot_convergence_1282.sql',
  'backend/supabase/migrations/20260812040000_thirty_day_trial_lifecycle_1282.sql',
  'backend/supabase/migrations/20260812041000_trial_expiry_fail_closed_1282.sql',
  'backend/supabase/migrations/20260812041500_flawless_launch_runtime_convergence_1290.sql',
  'backend/supabase/migrations/20260812041600_trial_commercial_grant_on_conflict_1294.sql',
  'backend/supabase/migrations/20261013180000_account_closure_tokens.sql',
  ]),
  // PGlite loads its own WASM data from its package directory. The version is the one the pinned lock resolves.
  packageReads:Object.freeze(['.native-deno-cache/npm/registry.npmjs.org/@electric-sql/pglite/0.5.5']),
});
export const isBillingDenoTest=file=>typeof file==='string'&&/^scripts\/billing-qualification\/[^/]+\.test\.ts$/.test(file);
const FUNCTIONS_DENO=Object.freeze({config:'backend/supabase/functions/deno.json',lock:'backend/supabase/functions/deno.lock'});
const denoConfig=file=>isBillingDenoTest(file)?BILLING_DENO_PROFILE:FUNCTIONS_DENO;
const lockKey=specifier=>{
  const npm=/^npm:(@[^/@]+\/[^/@]+|[^/@]+)(?:@([^/]+))?(?:\/.*)?$/.exec(specifier);
  return npm?`npm:${npm[1]}@${npm[2]??'*'}`:specifier;
};
// Static closure of the billing test: every local import is followed; every other import must be a node:
// builtin or an entry the pinned lock already resolves. A computed import cannot be checked and is refused.
export function billingImportClosure(root,file) {
  const require=createRequire(path.join(root,'package.json')),ts=require('typescript');
  const local=new Set(),external=new Set(),queue=[file];
  while(queue.length) {
    const entry=queue.shift();
    if(local.has(entry))continue;
    local.add(entry);
    const source=ts.createSourceFile(entry,fs.readFileSync(regular(root,entry),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
    if(source.parseDiagnostics.length)fail(`Invalid billing qualification source: ${entry}`);
    const visit=node=>{
      let specifier=null;
      if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier)specifier=node.moduleSpecifier;
      else if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword) {
        specifier=node.arguments[0];
        if(node.arguments.length!==1||!ts.isStringLiteral(specifier))fail(`Computed billing qualification import: ${entry}`);
      }
      if(specifier) {
        const text=specifier.text;
        if(text.startsWith('./')||text.startsWith('../')) {
          const target=path.posix.normalize(path.posix.join(path.posix.dirname(entry),text));
          if(target.startsWith('../'))fail(`Billing qualification import escapes checkout: ${entry}: ${text}`);
          queue.push(target);
        } else external.add(text);
      }
      ts.forEachChild(node,visit);
    };visit(source);
  }
  return {local:[...local].sort(),external:[...external].sort()};
}
export function nativeDependencyPin(root,file) {
  if(!isBillingDenoTest(file))return null;
  const profile=BILLING_DENO_PROFILE,digest=entry=>hash(fs.readFileSync(regular(root,entry)));
  if(digest(profile.config)!==profile.configSha256||digest(profile.lock)!==profile.lockSha256)
    fail('Billing qualification Deno config/lock is not the pinned profile');
  const lock=JSON.parse(fs.readFileSync(regular(root,profile.lock),'utf8'));
  const resolved=new Set([...Object.keys(lock.specifiers??{}),...Object.keys(lock.remote??{})]);
  const closure=billingImportClosure(root,file);
  for(const specifier of closure.external)
    if(!/^node:[a-z_/]+$/.test(specifier)&&!resolved.has(lockKey(specifier)))fail(`Unpinned billing qualification import: ${specifier}`);
  return {profile:profile.id,configSha256:profile.configSha256,lockSha256:profile.lockSha256,
    imports:closure.external,reads:profile.sqlReads.map(entry=>({file:entry,sha256:digest(entry)}))};
}
// Reviewed native PostgreSQL proofs whose names predate the .test.mjs rule. Exact files only: any other name stays UNCOVERED.
const NATIVE_REALPG_SCRIPTS=Object.freeze(['tests/db/account-coaching-local-fence.realpg.mjs','tests/db/account-coaching-admission-realpg.mjs']);
export function nativeTestRoute(file,root) {
  const helper=nativeHelper(file);
  if(helper)return {runner:'node-test-helper',consumer:helper.consumer,claim:helper.claim};
  if(sqlContract(file))return {runner:'vitest-sql',consumer:sqlContract(file).consumer,claim:'actual SQL consumed in PGlite fixture; native database NOT RUN'};
  if(NATIVE_REALPG_SCRIPTS.includes(file)&&fs.existsSync(path.join(root,file))
    &&/\bfrom\s+['"]node:test['"]/.test(fs.readFileSync(regular(root,file),'utf8')))return {runner:'node-test',consumer:file};
  if(/^backend\/supabase\/functions\/.*(?:\.test|_test)\.ts$/.test(file))return {runner:'deno',consumer:file};
  if(isBillingDenoTest(file))return {runner:'deno',consumer:file};
  if(/\.test\.mjs$/.test(file)&&fs.existsSync(path.join(root,file))&&/\bfrom\s+['"]node:test['"]/.test(fs.readFileSync(regular(root,file),'utf8')))return {runner:'node-test',consumer:file};
  // The reviewed cloud-test package only: its CommonJS controls run under node:test. A .cjs that never
  // requires node:test has no runner and stays UNCOVERED rather than being credited by its filename.
  if(/^tools\/cloud-test\/.*\.test\.cjs$/.test(file)&&fs.existsSync(path.join(root,file))
    &&/\brequire\(\s*['"]node:test['"]\s*\)/.test(fs.readFileSync(regular(root,file),'utf8')))return {runner:'node-test',consumer:file};
  return null;
}
export const NATIVE_BATCH_SIZE=8,NATIVE_MAX_BATCHES=8;
// One producer invocation executes one batch. The consumer recomputes the whole selection and requires
// every batch exactly once, so a missing, extra, duplicated or moved contract cannot be credited.
const contractKey=item=>[item.testFile,item.helperFile??null,item.fixtureFile??null,item.sourceFiles??null,
  item.sqlFiles??null,item.consumerExecution??null];
export function executionSelectionDigest(contracts) {
  return hash(JSON.stringify(contracts.map(item=>[...contractKey(item),item.batch])));
}
export function executionBatchIdentity(contracts,index) {
  return {index,count:Math.ceil(contracts.length/NATIVE_BATCH_SIZE),size:NATIVE_BATCH_SIZE,selectionSha256:executionSelectionDigest(contracts)};
}
export function reconcileExecutionBatches(receipts,contracts,lane) {
  const count=Math.ceil(contracts.length/NATIVE_BATCH_SIZE);
  if(!Array.isArray(receipts)||receipts.length!==Math.max(count,1))fail(`Wrong ${lane} execution batch inventory`);
  receipts.forEach((receipt,index)=>{
    if(JSON.stringify(receipt?.batch)!==JSON.stringify(executionBatchIdentity(contracts,index)))fail(`Wrong ${lane} execution batch identity`);
    const expected=contracts.filter(item=>item.batch===index).map(contractKey);
    const actual=(Array.isArray(receipt.tests)?receipt.tests:[]).map(contractKey);
    if(expected.length>NATIVE_BATCH_SIZE||JSON.stringify(actual)!==JSON.stringify(expected))
      fail(`Missing, extra or duplicate ${lane} contracts in batch ${index}`);
  });
}
export function selectNativeContracts(root,files) {
  const tests=new Map();
  for(const file of files) {
    const route=nativeTestRoute(file,root);
    if(!['node-test','node-test-helper','deno'].includes(route?.runner))continue;
    const value=tests.get(route.consumer)??{testFile:route.consumer,runner:route.runner==='deno'?'deno':'node-test',helpers:[]};
    if(route.runner==='node-test-helper')value.helpers.push(file);
    tests.set(route.consumer,value);
  }
  const contracts=[...tests.values()].sort((a,b)=>a.testFile.localeCompare(b.testFile));
  // Each batch keeps the eight-file budget; the fixed ceiling refuses an unbounded selection rather than dropping files.
  if(contracts.length>NATIVE_BATCH_SIZE*NATIVE_MAX_BATCHES)
    fail(`NOT RUN: native execution exceeds ${NATIVE_MAX_BATCHES} batches of ${NATIVE_BATCH_SIZE} files`);
  return contracts.map((contract,n)=>({...contract,batch:Math.floor(n/NATIVE_BATCH_SIZE)}));
}
function binary(name) {
  for(const directory of (process.env.PATH??'').split(path.delimiter)) {
    if(!path.isAbsolute(directory))continue;
    const target=path.join(directory,name);
    try{fs.accessSync(target,fs.constants.X_OK);return fs.realpathSync(target);}catch{/* Installed executables only. */}
  }
  fail(`NOT RUN: installed ${name} runtime unavailable`);
}
function xmlRuntime(root) {
  const require=createRequire(path.join(root,'node_modules/jsdom/package.json'));
  const entry=require.resolve('saxes'),packageFile=require.resolve('saxes/package.json');
  return {entry,version:JSON.parse(fs.readFileSync(packageFile,'utf8')).version,
    entrySha256:hash(fs.readFileSync(entry)),packageSha256:hash(fs.readFileSync(packageFile))};
}
const PYTHON_RECEIPT_CONFORMANCE_TEST='tests/unit/pythonTestExecutionEvidence.test.mjs';
function nativePythonFixtureBinding(contract) {
  if(contract.testFile!==PYTHON_RECEIPT_CONFORMANCE_TEST)return null;
  // Bind the parent runner's installed Python, not the fallback found after
  // the nested Node test correctly switches to its scrubbed environment.
  const launcher=binary('python3');
  const probe=spawnSync(launcher,['-I','-B','-c',
    'import json,pathlib,sys; print(json.dumps({"execPath":str(pathlib.Path(sys.executable).resolve()),"version":".".join(map(str,sys.version_info[:3]))}))'],
    {encoding:'utf8',timeout:5000,env:{PATH:path.dirname(launcher),LANG:'C.UTF-8',LC_ALL:'C.UTF-8'}});
  let observed;
  try { observed=JSON.parse(probe.stdout); } catch { fail('NOT RUN: bound Python fixture runtime unavailable'); }
  if(probe.status!==0||probe.signal||probe.error||!/^3\.12\.\d+$/.test(observed?.version??'')
    ||!path.isAbsolute(observed?.execPath??'')||fs.realpathSync(observed.execPath)!==observed.execPath)
    fail('NOT RUN: bound Python fixture requires an exact installed Python 3.12');
  return {...observed,sha256:hash(fs.readFileSync(observed.execPath))};
}
export function nativeRuntime(root,runner) {
  const execPath=runner==='deno'?binary('deno'):fs.realpathSync(process.execPath);
  const version=runner==='deno'?spawnSync(execPath,['--version'],{encoding:'utf8',timeout:5000,env:{PATH:path.dirname(execPath)}}):null;
  if(version&&(version.status!==0||version.signal||version.error))fail('NOT RUN: Deno runtime identity unavailable');
  return {runner,execPath,executableSha256:hash(fs.readFileSync(execPath)),version:version?version.stdout.trim():process.version,
    platform:process.platform,arch:process.arch,reporterSha256:hash(fs.readFileSync(regular(root,NATIVE_REPORTER))),
    ...(runner==='deno'?{configSha256:hash(fs.readFileSync(regular(root,'backend/supabase/functions/deno.json'))),
      lockSha256:hash(fs.readFileSync(regular(root,'backend/supabase/functions/deno.lock'))),xml:xmlRuntime(root)}:{})};
}
export function nativeCommand(binding) {
  const file=binding.testFile;
  const typedHelper=NATIVE_HELPERS.some(item=>item.consumer===file&&item.file.endsWith('.ts')
    &&Array.isArray(binding.helpers)&&binding.helpers.includes(item.file));
  const policy=binding.runtime.runner==='deno'?nativeDenoPolicy(file):null,config=denoConfig(file);
  return binding.runtime.runner==='deno'
    ?[binding.runtime.execPath,'test','--config',config.config,'--cached-only','--frozen',
      `--lock=${config.lock}`,'--node-modules-dir=none','--no-prompt','--deny-net',
      ...(policy.environment.names.length?[`--allow-env=${policy.environment.names.join(',')}`]:['--deny-env']),
      ...(policy.read==='denied'?['--deny-read']:[`--allow-read=${policy.read.allow.join(',')}`]),'--deny-write','--deny-run',
      '--reporter=junit',file]
    :[binding.runtime.execPath,...(typedHelper?['--experimental-strip-types']:[]),
      '--test','--test-concurrency=1',`--test-reporter=./${NATIVE_REPORTER}`,file];
}
export function nativeWarmupCommand(binding) {
  if(binding.runtime.runner!=='deno')fail('Only Deno has an import warmup');
  return nativeCommand(binding).map(arg=>arg.startsWith('--allow-env=')?'--deny-env':arg.startsWith('--allow-read=')?'--deny-read':arg)
    .filter(arg=>arg!=='--cached-only').toSpliced(2,0,'--no-run');
}
// Checkout reads this name at import time. The rebuilt child environment never
// supplies its value; permission only lets the module observe absence. Network,
// files, child processes and all other environment names remain denied.
const checkoutTest='backend/supabase/functions/stripe-checkout/index.test.ts';
// These load the same checkout or portal handler, which looks up one key by name as it loads. The key stays absent in every one of them.
const absentStripeKeyTests=Object.freeze([checkoutTest,'backend/supabase/functions/stripe-checkout/testAccountRefusal.test.ts',
  'backend/supabase/functions/stripe-checkout/trialState.test.ts','backend/supabase/functions/stripe-billing-portal/cors.test.ts',
  'backend/supabase/functions/stripe-billing-portal/index.test.ts']);
export const COACHING_EDGE_TEST='backend/supabase/functions/get-ai-suggestions/index.test.ts';
export const COACHING_EDGE_CONSENT_CASE='#1905 saved Open Mic and Focus coaching honor owner consent at send and persist';
const COACHING_EFFICACY_PROFILE='coaching-consent-efficacy-1905';
const COACHING_READINESS_EFFICACY_PROFILE='coaching-readiness-efficacy-1977';
const COACHING_BACKOFF_EFFICACY_PROFILE='coaching-readiness-backoff-1986';
const COACHING_NEVER_BLOCKS_PROFILE='coaching-readiness-never-blocks';
export const COACHING_QUALITY_TEST='backend/supabase/functions/get-ai-suggestions/evaluation/coachingBotChecks.test.ts';
const COACHING_WRONG_TAKE_CASE='#1905 wrong-take coaching fails when only one advice section is cross-wired';
const coachingTest=COACHING_EDGE_TEST;
const coachingClosure=Object.freeze({
  'backend/supabase/functions/_shared/cors.ts':'74ab664c710d733534d8e0af433b0c4c48110a2dec1d5436f04f55147225e608',
  'backend/supabase/functions/deno.json':'6e88bc8b0df10b78fb39e1c26492164a351f350d6d4046eca09df4ebebd681a0',
  'backend/supabase/functions/deno.lock':'fdb2c5763d857063bde2fd3560f3f23c35bb11da5843ca2649cd961992c7bfdb',
  'backend/supabase/functions/get-ai-suggestions/index.ts':'21ff4bb8060852777f91d75cb25f19db6495a10ba3c78ee5f03c0906c3ef9448',
  'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'b4f98578977e13d9359bc843a4c286d37f530af49c3f208237317dbfb9f75f30',
  'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'5f5fd7ad5c3e727a801b443429d1d967bfdf97677b497f9a64fd48f689b39fa5',
  'package.json':'0363d0291c1725f9acce27578099a48195e463efd8def276a1282c72597d48c9',
  'pnpm-lock.yaml':'36affe64bb839b7c37eb7b003740660a462e74289ce25ea04d8daa8377865570',
});
// Deliberately closed profiles: source changes require explicit re-pinning and review.
// Runtime/config/lock and every local import are included, so aliases/imported
// setters cannot escape a syntax-only check by retaining the expected literal calls.
const coachingProfiles=Object.freeze([
  {id:'main-67d82',files:{...coachingClosure,
    [coachingTest]:'895c8d6c4e92824b8f283b9f178d9781cc6ddecf21527fb597f6f2cd7e857c00',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'2cc6f3988b2dd7abd2efd978cfd3c052325a8b8a044c829a5cdc297c5c9a70e3'}},
  {id:'low-thinking-013101',files:{...coachingClosure,
    [coachingTest]:'658d118f7e82bed32f34f5d20d5d52196b1265eaefb8c64ded6da756d6625042',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'7398a3f7910eaab3d76ee2639989851a59c2b5a95996d99a726108ac33eec4e2'}},
  {id:'coaching-errors-cors-compatible',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'9da0672ed3c81dd86ff8624565f03b13004e493456965b42a28ad60231f1216b',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'b27cc9bf1b50d4d584528ec31a13270c90c3f9a12c97eec431e7ef1abc392150',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'7398a3f7910eaab3d76ee2639989851a59c2b5a95996d99a726108ac33eec4e2'}},
  // #1773: the provider call moved behind providers/ (descriptor catalogue, Gemini adapter family, registry), so the handler's local
  // import closure now includes those four modules; the test, decoder, retry and contract bytes are unchanged.
  {id:'coaching-provider-adapter-1773',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'6216addf51bbf99e4c961f79b2ebbe9eba4d24bd4527a311c71c3fff747be877',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'3adb7f8da23d2a00ace89da534fe93c146e647e3c383dde374a0a565b1495882',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'7398a3f7910eaab3d76ee2639989851a59c2b5a95996d99a726108ac33eec4e2',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb'}},
  // LLM evaluator parity: the coaching test also runs the handler on each Open Mic take of the committed synthetic evaluation set and
  // requires the exact evaluator prompt, so its closure adds the prompt module and that set. Handler, decoder, retry, contract and
  // provider bytes are unchanged from #1773; the key policy (set 'test-key', delete) is unchanged.
  {id:'coaching-llm-evaluator-parity',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'6216addf51bbf99e4c961f79b2ebbe9eba4d24bd4527a311c71c3fff747be877',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'f7a86245794090b3b85d48aa6166fee1af6eee6c5840cefb6e1fa173a4a97995',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'7398a3f7910eaab3d76ee2639989851a59c2b5a95996d99a726108ac33eec4e2',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1760 after #1792: the LLM evaluator parity closure, with #1760's package.json (its model:import / model:stage-adoption
  // scripts). Every other pin is exactly coaching-llm-evaluator-parity's.
  {id:'coaching-llm-evaluator-parity-model-scripts-1760',files:{...coachingClosure,
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'6216addf51bbf99e4c961f79b2ebbe9eba4d24bd4527a311c71c3fff747be877',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'f7a86245794090b3b85d48aa6166fee1af6eee6c5840cefb6e1fa173a4a97995',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'7398a3f7910eaab3d76ee2639989851a59c2b5a95996d99a726108ac33eec4e2',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1802: 35 s attempt cap within the unchanged 45 s total provider budget; deterministic handler controls.
  {id:'coaching-attempt-35s-1802',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'dff7b40f6755d96f3fb22bcfa739d8fd5214d99e5c402d49a9cabd1a43b6d30f',
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'6216addf51bbf99e4c961f79b2ebbe9eba4d24bd4527a311c71c3fff747be877',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'520b6c61f6640aac7f79cd1b82eddbee115790fcb56b1ca4073c3545046403da',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'7398a3f7910eaab3d76ee2639989851a59c2b5a95996d99a726108ac33eec4e2',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1643: reviewed local retirement handler and tests; all other import/config pins remain unchanged.
  {id:'coaching-local-retirement-1643',files:{...coachingClosure,
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'a0d5d30397c08440831f1d25022754886bc16cce75e76309014c435a9096196e',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'09e7282279210d5dbedb0cb4c49711cdb4f43cc619d34cb489390f0d1d80ff15',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'7398a3f7910eaab3d76ee2639989851a59c2b5a95996d99a726108ac33eec4e2',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // Coaching model back to gemini-3.6-flash (3.8 answers 503 "high demand"): only the contract's model and the test's pinned
  // model literals change. Every other pin is exactly coaching-local-retirement-1643's; key policy unchanged.
  {id:'coaching-model-gemini-3-6-flash',files:{...coachingClosure,
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'a0d5d30397c08440831f1d25022754886bc16cce75e76309014c435a9096196e',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'6ccd7e9a387aced2745b291ba2ee6dab54feea0196975a0d3d0b36d22e8ccbfc',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1802 revision: 15 s attempt cap on top of the 3.6-flash contract and #1643 handler (main fbd164cd); preserve the historical 35 s profile and all permissions.
  {id:'coaching-attempt-15s-1802',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'eda8685f3f005e3cb774c54cadf8a04e43bb483d68c7a31130fd268b06ff7820',
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'a0d5d30397c08440831f1d25022754886bc16cce75e76309014c435a9096196e',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'5b7fc6eddc9e179dc45f478369b2c322ceee199a95c4d8445cc0edeb5c5147be',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1863 payment wall: a saved coaching pair is replayed only after the same check_usage_limit entitlement as new analysis
  // (expired unpaid: 403 payment_required; unverifiable: 503). Only the handler and its test change; every other pin is 15s-1802's.
  {id:'coaching-payment-wall-1863',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'eda8685f3f005e3cb774c54cadf8a04e43bb483d68c7a31130fd268b06ff7820',
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'2d1dee328adeef474a8409c58471f2d1040420bdb6d829bda80e6f1917ad0e05',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'a7a0112484f4c673b8b9486859b0f7a1b7f51c7e003e366498a6c4ead7da3be3',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1816 bot checks: C9 first-try latency and C10 truthful failure + Retry run the real handler, so they need the synthetic
  // key and live in this one admitted test (no second file is granted the key). Only the test changes; every other pin
  // is exactly coaching-payment-wall-1863's, and the key policy (set 'test-key', delete) is unchanged.
  {id:'coaching-bot-checks-1816',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'eda8685f3f005e3cb774c54cadf8a04e43bb483d68c7a31130fd268b06ff7820',
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'2d1dee328adeef474a8409c58471f2d1040420bdb6d829bda80e6f1917ad0e05',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    [coachingTest]:'c29ed23fd62bae07c1a9a31c28bb533a49993f80ffa4861d46cca6c654ae2859',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1835 on top of #1893: combined privacy and coaching controls in the same admitted test. No permission-policy change.
  {id:'coaching-practice-privacy-1835',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'eda8685f3f005e3cb774c54cadf8a04e43bb483d68c7a31130fd268b06ff7820',
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'94ab7590ee5b680e7b1ca791149c884363fbbf88452744c5dc0284be4256fa4d',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    'backend/supabase/functions/get-ai-suggestions/practicePrivacy.ts':'525f36728d57c98ef03261acabb343c55a3a327319c585cf70df80cc76108015',
    [coachingTest]:'8a7afbea0ce33f8fd751041aca8b71691cf5705e792829acfad4e7385940e972',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1899 on top of #1835: the handler rechecks product access before saving coaching (Codex Security P3 r4622877344), and the
  // same admitted test proves it. Only index.ts and the test change; the permission policy is unchanged.
  {id:'coaching-persist-entitlement-1899',files:{...coachingClosure,
    'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'eda8685f3f005e3cb774c54cadf8a04e43bb483d68c7a31130fd268b06ff7820',
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'dd8520de14cc59b630fa8bde4954857650fa259171dc46d729c448ae1cded86d',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    'backend/supabase/functions/get-ai-suggestions/practicePrivacy.ts':'525f36728d57c98ef03261acabb343c55a3a327319c585cf70df80cc76108015',
    [coachingTest]:'97106a06dab78781c00392de92559b32ef6e95b9f96698fdece51ba59b7aa49c',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'dac0b17ee31b82dcbeaf01b7496013e093246843af56bb7382ae5d40f6f3f963',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'f401085b1542bc07b514f793e1b557886ab11f72442313e8c85d89823999d0cb',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a'}},
  // #1977: exact runtime, config and local import closure. The native permission policy is unchanged.
  {id:COACHING_READINESS_EFFICACY_PROFILE,files:{
    'backend/supabase/functions/_shared/cors.ts':'74ab664c710d733534d8e0af433b0c4c48110a2dec1d5436f04f55147225e608',
    'backend/supabase/functions/deno.json':'6e88bc8b0df10b78fb39e1c26492164a351f350d6d4046eca09df4ebebd681a0',
    'backend/supabase/functions/deno.lock':'fdb2c5763d857063bde2fd3560f3f23c35bb11da5843ca2649cd961992c7bfdb',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'70c3099769cf24ac4faf3b4c191e322e50a0f1b34228a3aa72199a8f06adbe1b',
    'backend/supabase/functions/get-ai-suggestions/evaluation/evaluator.ts':'6cc2300713d3393cca7c8c026418214fe5a073c297c48cf5b08c8b8d75470074',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'16d40c6b1500b535bf45e0d1d07699ab509f68879c39586cf8ebd4363c7f92ee',
    'backend/supabase/functions/get-ai-suggestions/evaluation/transcripts.json':'a4db4fdac8c4e2bd6c113d83c87ed458eac6197d99b1ccc747822bfad52b9a1a',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'1dd9896f9ded01f6cdec5459f05ba4cd0f8ebf5b247492f63b3353e80516ec4d',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'45d161bca9e994d0910c22592a230b0ecacd3697e513bb81a8cbe6db76dee3c1',
    'backend/supabase/functions/get-ai-suggestions/modelReadback.ts':'c51e7517265dddb5e30f8e25f85814c21bcee751d5741a3a71c9d7022ce3e9c6',
    'backend/supabase/functions/get-ai-suggestions/modelReadiness.ts':'242aed9faf2c95b6da37650272f9e38bffa066a22b43329c44bc19a6fc3d0a94',
    'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'78c49dbbe42d123234eae38092f9cce887900a2f6d095706b4dfa30304bb15d1',
    'backend/supabase/functions/get-ai-suggestions/practicePrivacy.ts':'525f36728d57c98ef03261acabb343c55a3a327319c585cf70df80cc76108015',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'ecc8034bd53bd6b3b88dcbb981a6bf29be8c85d08cd031d0483e2d083e10d2a2',
    'backend/supabase/functions/get-ai-suggestions/providerRetry.ts':'eda8685f3f005e3cb774c54cadf8a04e43bb483d68c7a31130fd268b06ff7820',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'59d4a83989239a71085415d9fc3eaa8b3145786db085c8de8abe35cd052eaac1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'fe32c21fa3b35a549813234447f2b19358f8dbd670c5c161fec4ce58427495f1',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'e5744505a502ecc525a3604dfa8fa687a03dc18a33b9ef9aa9080d4df12571f7',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'ac6303cb3299b142f825be09d9b18ec3d1b3b71f79cfb0982ede8d1af09ad85a',
    'backend/supabase/functions/get-ai-suggestions/readinessQuota.ts':'8cebc384f62221aa5fcdaadbc2d3cc88233a51fdbc4c2e6eb4a59ac7c2a51b8f',
    'package.json':'afaad509e196b4cf0d784a55b47d3f17e51409dcd91d9d7f6a2e341b175eb0ed',
    'pnpm-lock.yaml':'36affe64bb839b7c37eb7b003740660a462e74289ce25ea04d8daa8377865570',
  }},
]);
// #1905 adds assertions only. The authority, permission envelope and every import remain pinned.
const coachingEfficacyProfiles=coachingProfiles.filter(item=>item.id==='coaching-persist-entitlement-1899').map(item=>({
  id:COACHING_EFFICACY_PROFILE,files:{...item.files,
    [coachingTest]:'765e7041f7abdbd80790f0ca34cf4f71d7ccffe078a62ae3befdc7c0e0a91449',
  },
}));
// #1986 updates only these five exact files in the reviewed readiness closure.
// The required saved-coaching consent proof and all native permissions stay unchanged.
const coachingBackoffProfiles=coachingProfiles.filter(item=>item.id===COACHING_READINESS_EFFICACY_PROFILE).map(item=>({
  id:COACHING_BACKOFF_EFFICACY_PROFILE,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'9116c3a671ea720ae93b85af856cc1c96553de75cd83c0873f319a5d82c64720',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'5f29ab52312e42796f528b17ffc72d2daf73fbd4076aa34dc73ee76de5d9682a',
    'backend/supabase/functions/get-ai-suggestions/modelReadback.ts':'95553bad7ef68502db10ff4d5a6333557069b133d9ba3b2fc3a8ded55c78a3e3',
    'backend/supabase/functions/get-ai-suggestions/modelReadiness.ts':'837664c6f1080fc3b89f02ddaaf109211d56bd941a08af9e18ac927197b004b0',
    'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'3379ffcb9116fe3c10cd1b16509561ee1048404f1961043cb85b9df0c67f139b',
  },
}));
// PO 11-27: a readiness check never refuses coaching; one coaching test per candidate; a model-scoped hint is never shared.
// Pins the current handler, readiness and readback beside the existing consent proof and unchanged native permissions.
const coachingNeverBlocksProfiles=coachingBackoffProfiles.map(item=>({
  id:COACHING_NEVER_BLOCKS_PROFILE,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'59873abd8fb3a5b840cd0dcb6a6626f7becce3d87a6ef406c04ccc41d274949b',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'bf267e708a0311a60e9d06779134e5ac604087ae6d76c29d2fb03ea4ab8be932',
    'backend/supabase/functions/get-ai-suggestions/modelReadiness.ts':'fe71c8541439876c067cd710d8de1bd1af8daba80a6ed4675ca8df46accba08b',
    'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'1751ea1a5e7211a5108e73603df4884df0b4f9d9cbfd92721dbc2cf8433aef6b',
    'backend/supabase/functions/get-ai-suggestions/modelReadback.ts':'7f7b168ffb3c4763d557374171a782bd480482ee7170f667f137d3cbb084d60b',
  },
}));
// Pins the exact timeout fallback and request-cancellation wiring with the same synthetic-key permissions.
const coachingTimeoutFallbackProfiles=coachingNeverBlocksProfiles.map(item=>({
  id:'coaching-readiness-timeout-fallback',files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'bc66dafa576fb488d5629de643625467029a540ff599caee4a71e3dcdb5ab64d',
    'backend/supabase/functions/get-ai-suggestions/modelReadiness.ts':'bd6376ce87b970b159f12e9cf481b5a5f3f87a82c1398218bebe1a5ff508ae74',
  },
}));
// Live J3.b run 46097290741: the handler checks a fresh Focus answer for omission claims before it is saved. Pins the
// changed handler and test and adds the guard module to the closure; native permissions and every other input are unchanged.
const coachingFocusOmissionGuardProfiles=coachingTimeoutFallbackProfiles.map(item=>({
  id:'coaching-focus-omission-guard',files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'05680278fb9c1b020e5824d9cc27bb6e7be4266de80b02ee88cef743dbadebf6',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'3bd67a28530ae9a8f8314169e8ca8aa74f46daf75a9c5cbd04dc9369e0a5ebcb',
    'backend/supabase/functions/get-ai-suggestions/focusOmissionGuard.ts':'19759ef3dba8a7e3b53f708d04ad81c8f5323abbc5203ab2c84675846a865a18',
  },
}));
// #1997: the controlled late-answer persistence assertions change only the exact test source.
const coachingOneRequestProofProfiles=coachingFocusOmissionGuardProfiles.map(item=>({
  id:item.id,files:{...item.files,
    [coachingTest]:'6b80552ff901061d1b449e0fb0e460b5cc35d5430ec88a5b8f1a69ca7f38f6e8',
  },
}));
// PO 2026-11-29: a failed request with the selected model's 503 asks for an immediate readiness re-check (bounded, once per
// spacing). Pins the changed handler, its test and the selection store; native permissions and every other input unchanged.
const coachingRecheckProfiles=coachingOneRequestProofProfiles.map(item=>({
  id:item.id,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'0c38173a6ca303d3ae4692f2163e667e34f15f46ffe647cf4c90a10ea966bb37',
    [coachingTest]:'995f4f7d73880bec2268eeb0b63ce87108efcafc363e6eb8c6af63f9b2650045',
    'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'eecf13c77f497ba6213fcaaf8df757c0e25aa3cc888ff037eadd650cee22fbbe',
  },
}));
// PO 2026-11-29 adapter refactor: Gemini's wire decoding, quota reading and model catalog move beside its adapter
// (readinessQuota.ts → providers/geminiQuota.ts byte-for-byte; providers/geminiDecode.ts and providers/geminiModels.ts carved out
// unchanged), and the handler reaches them only through the registry. Pins the new closure; native permissions unchanged.
const coachingAdapterProfiles=coachingRecheckProfiles.map(item=>{
  const files={...item.files};
  delete files['backend/supabase/functions/get-ai-suggestions/readinessQuota.ts'];
  return {id:item.id,files:{...files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'3eee1596d22d3ad448677d478ef59dc524c81d9a4d0cb8a3b6206b9f4f7f29ae',
    [coachingTest]:'4b230f5ab24ac7bf0b3db549ddf2b93985a5cbb4251385e9e2f7dc5c8d317a57',
    'backend/supabase/functions/get-ai-suggestions/__golden__/coaching-wire.json':'3ae6be9dc9a5702771a200a62fd919fef8b0a45e4f8330c3ca35c92b95ce8c03',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'7118e817c3aa272e1f75e485249094c832d6f5b6732c5411198953f9f226443d',
    'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'daf71b95dc330ddfa8e38907e632f9e60b21d4a70fc904f0c27b8db699485bb1',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'48b7f7785c87a0612fc8c70decf56a7879983a399c179bcfdfba372b3f61411a',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'6dd0f19225d4493ce4071607d7999f501b72c18c693cce1645db5d7ebdbbf7ba',
    'backend/supabase/functions/get-ai-suggestions/providers/geminiDecode.ts':'5f4f44cab8ce4dea6345eeef277b343613a4a00b721bc3fb2a884de77102855f',
    'backend/supabase/functions/get-ai-suggestions/providers/geminiModels.ts':'07957ea02b8239ca48a7ed5501728aa6d2c31858d6e9e0e5ed4d17bdc0de6f0a',
    'backend/supabase/functions/get-ai-suggestions/providers/geminiQuota.ts':'8cebc384f62221aa5fcdaadbc2d3cc88233a51fdbc4c2e6eb4a59ac7c2a51b8f',
  }};
});
// PO 2026-11-29 PR 2: provider-neutral review evidence (guard decision + pre-guard digest; run-bound evidence write) adds
// reviewEvidence.ts to the closure and changes the handler, its test and the coaching golden. Native permissions unchanged.
const coachingEvidenceProfiles=coachingAdapterProfiles.map(item=>({id:item.id,files:{...item.files,
  'backend/supabase/functions/get-ai-suggestions/index.ts':'deaa51cef3fb1f3de887e659068166660bd0304dcc7f97feab2a5ea850a5c774',
  [coachingTest]:'67d9dc074a31bd2665445c1719972f6fd50510f7d9cee741cede03283d3c280e',
  'backend/supabase/functions/get-ai-suggestions/reviewEvidence.ts':'2fd8460a4ddd408f23873e38dd0de205b19e837d15b2225aa51507181318f735',
  'backend/supabase/functions/get-ai-suggestions/__golden__/coaching-wire.json':'6ca611c2ce316bcabd24baa23b643658f7d1e62c83b64ea80fc92f2b74ccc30f',
  // The readback names the serving provider (registry) and the response bound to that selection.
  'backend/supabase/functions/get-ai-suggestions/modelReadback.ts':'bca30c7c3a9f31903d70b12262f5468dac142a8138ae6d433c28636e8af4cfe5',
  'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'70a36a6770db6554661d36eff76e11401c22b1198fbf9ebf3d8db76c53aed22d',
}}));
// PO 2026-11-29 Claude adapter: the anthropic-messages family (claude.ts, claudeDecode.ts, claudeModels.ts), the serving pin and
// the metered-provider spend guard (providerSpend.ts) join the closure; the handler reads the provider key through its injected
// secret reader, so the test injects the Anthropic key without the environment. Native permissions unchanged (GEMINI_API_KEY only).
const coachingClaudeProfiles=coachingEvidenceProfiles.map(item=>({id:item.id,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'a0589934ef121e67c84fffb81f9e56b7c5533a6d0cc242920d1ed954a023e953',
    [coachingTest]:'8c373589b9642b1f8ce5b09fe0e4ab85272e65e15e07ce7cf11bd2faa54664c9',
    'backend/supabase/functions/get-ai-suggestions/modelReadback.ts':'03de155ad8911790a5a396ac339cef3ec03ac652250134b0328bdb1eeb608da1',
    'backend/supabase/functions/get-ai-suggestions/providerSpend.ts':'bf931f63c817f38330ab9daf1fad9e0bc9eaafb926355a9ca801a3545eae2647',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'fa9665519f9bb3bd68c0d2d3f49e07e3d21048bf40953f841b22f3418cb349f5',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'13c6505250b1dcceba24ff6134e17fcccc289118b7329d271cf4a212f758e495',
    'backend/supabase/functions/get-ai-suggestions/providers/catalog.ts':'907dd91ca29efeb96d6fd3b11de9bf59c139718eb30339e666ce1b5aae53e677',
    'backend/supabase/functions/get-ai-suggestions/providers/claude.ts':'8ee7d39aba43472c7c05caf5c61c9218ddd5ec5a3766e132ad4b366eaec25764',
    'backend/supabase/functions/get-ai-suggestions/providers/claudeDecode.ts':'b99ea8a99bca7148f10b6153a8dcc6ff850e70577ed929e48fda91d75c398588',
    'backend/supabase/functions/get-ai-suggestions/providers/claudeModels.ts':'877e1d4c02f0beff4ccb4b11aaa50a6dc8f1185bb090109d99c5c15f15ca3e21',
}}));
// PO 2026-12-01 turn-key coaching selection: coaching-selection.json (the one adoption line) and approvedSelections.ts (the
// reviewed qualification record it must resolve in) join the closure; the handler, its test, the registry and the readback
// read the selection (readiness probes/reports only while the incumbent is selected).
// Native permissions unchanged (GEMINI_API_KEY only).
// The selection file keeps a byte-integrity check, but against the EXACT digests approved at qualification, each bound to its
// provider/model pair (coordinator decision, 2026-12-01): adopting an already-qualified pair is the one-line edit with no re-pin; any other bytes,
// a malformed file or an unqualified pair is refused. Qualifying a new pair adds its digest here together with the re-pinned
// approved record (approvedSelections.ts) in the same reviewed qualification change.
export const COACHING_SELECTION_FILE='backend/supabase/functions/get-ai-suggestions/coaching-selection.json';
const INCUMBENT_COACHING_SELECTIONS=Object.freeze({
  '4be7fe6a9bae98d0b42fe95f09e599b4fc1f6600ea1608275da0ccb49668ae31':'google_gemini:gemini-3.6-flash',
});
/**
 * The approved pair for these exact selection-file bytes, or null (unapproved bytes, malformed file, or a pair mismatch).
 * A string entry is a Fixed line: the file must name exactly that pair. An Auto entry (coaching fallback, PO 2026-12-04) is
 * `{selection:'auto', serving, claude}`: the file must be `auto` naming exactly that Claude hop, and the id returned is the Gemini
 * pair Auto serves by default, so every release-evidence reader keeps binding to the model ordinary traffic is served by.
 */
export function matchApprovedSelection(bytes,selections) {
  const sha256=hash(bytes),entry=Object.hasOwn(selections,sha256)?selections[sha256]:null;
  if(typeof entry!=='string'&&!(entry&&typeof entry==='object'))return null;
  let parsed;try{parsed=JSON.parse(bytes.toString('utf8'));}catch{return null;}
  if(!parsed||typeof parsed!=='object')return null;
  if(typeof entry==='string')return parsed.selection===entry?{id:entry,sha256}:null;
  if(entry.selection!=='auto'||typeof entry.serving!=='string'||typeof entry.claude!=='string')return null;
  return parsed.selection==='auto'&&parsed.auto&&typeof parsed.auto==='object'&&parsed.auto.claude===entry.claude
    ?{id:entry.serving,sha256,mode:'auto',fallback:entry.claude}:null;
}
const coachingTurnkeyProfiles=coachingClaudeProfiles.map(item=>({id:item.id,selections:INCUMBENT_COACHING_SELECTIONS,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'8581901b233eee0a2ce8f8008047c7401bc08d052216f3e454e5d5f846fa1e29',
    'backend/supabase/functions/get-ai-suggestions/modelReadback.ts':'5ef4bf52b7fcc46e080f860e7e4e1201e3f446a58149dc80cfe78973dc971d7e',
    [coachingTest]:'5ccfd93bbe9843f6cd116100105679e6b1fd470bf4009802081006e6627a1259',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'1c04c46950ac91069ab1f12feb8760f94595c18472114b067a6c45bc860f6f32',
    'backend/supabase/functions/get-ai-suggestions/providers/approvedSelections.ts':'32226a9cb05a724d49c4af322081a7018d918224d68b5f2d94fdab1975ce496a',
}}));
// PO 2026-12-04 coaching fallback (plan v2, Auto mode only): the reviewed Auto line (Claude Sonnet 5.5 second, $5 monthly cap,
// 10-minute override) and the one-line revert to Fixed on the incumbent. Auto serves the incumbent Gemini by default (readiness
// picks exactly as the incumbent line did); the kill switch (COACHING_FALLBACK_ENABLED) is off unless separately approved.
// Changing the Claude model, order, cap or override length is a reviewed one-line edit that adds its digest here.
const FALLBACK_COACHING_SELECTIONS=Object.freeze({
  'c6eaa8e8a999a936ec93b5eda7194e1a3451e84a9fa5f6572074c107f7794e96':Object.freeze({selection:'auto',
    serving:'google_gemini:gemini-3.6-flash',claude:'anthropic_claude:claude-sonnet-5-5'}),
  '6ad8bd2f9fe7b6ec4f328dc9e4dd3b3866703f28bac51ad3f34d27148d128620':'google_gemini:gemini-3.6-flash',
});
// The handler (per-request Auto fallback, override, cap reservation), its test, the readback, the spend guard (monthly cap), the
// selection record (Auto plan), the Gemini catalog, the registry and the adapter contract doc change; the closure is the same
// files. Native permissions unchanged (GEMINI_API_KEY only; the test injects the Anthropic key through the secret reader).
// Sam on #2059 (second review): the consent reader takes Auto's deadline and the readiness check probes the Gemini a Claude
// override waits for, so both are pinned here too; nothing else in the closure moves.
const coachingFallbackProfiles=coachingTurnkeyProfiles.map(item=>({id:item.id,selections:FALLBACK_COACHING_SELECTIONS,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'fc7e1cec5acd2aaf566c28f2d392cf55fae1a20c0a894358f29c6d2f81b08e2a',
    [coachingTest]:'856a3485935bc289ef5100ed43db2cfa065dedb45cd9a1536e7987ef03c852fa',
    'backend/supabase/functions/get-ai-suggestions/modelReadiness.ts':'70b4d92adcc91bfe8422c3d326002977aa98431d022f7bf6e7fd5a06884127e1',
    'backend/supabase/functions/get-ai-suggestions/practicePrivacy.ts':'c00046d9e99d6e4b1250020b1b3cedf96ebef0f89c18dcc1fcfda216b3995710',
    'backend/supabase/functions/get-ai-suggestions/modelReadback.ts':'c157971a18df36ebfa37df1e42c6a3fbfa25221fd043fea1b6f79fe8436b5b54',
    'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'a53c26590a217a77cce4f200bd705ffe71cb03970231992cbad111a8a11fafd1',
    'backend/supabase/functions/get-ai-suggestions/providerSpend.ts':'a88c4d2e8214aa1abb8eb66edca0a700eb474677079cec4aa4adb893141fb3a7',
    'backend/supabase/functions/get-ai-suggestions/providers/approvedSelections.ts':'1c8d74ea7d26471cfc750786d94f7479dacc2657caeb792d08c67921a455f855',
    'backend/supabase/functions/get-ai-suggestions/providers/geminiModels.ts':'1a002ecc3cfdc6ef4347c8edff938bc75b7529a84e92bec686c43c43323b630e',
    'backend/supabase/functions/get-ai-suggestions/providers/registry.ts':'35d33b5b7cba1db9037023c62172857a51484e7401aea9ea3ea4d15dbaa0f596',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'7f181f81d89a291fbf800d4cc66243fe416ba700d555a8047bef097ff148a287',
}}));
// PO 2026-12-04 (pre-timer bounds): every call before the 45 s budget has its own bound, so the handler, its test and the
// consent reader's comment change; nothing else in the closure moves. Native permissions unchanged (GEMINI_API_KEY only).
const coachingPretimerProfiles=coachingFallbackProfiles.map(item=>({id:item.id,selections:item.selections,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'e0a67a89cc45a28fdfa02e9e5a57ee198972a378dce74df377691f394e2aa7ac',
    [coachingTest]:'de3b831d00eb1aa5d7aab5ee9bc3a91a9d4f567053baec062f16fb8c9d26dc40',
    'backend/supabase/functions/get-ai-suggestions/practicePrivacy.ts':'c362d008b4a45ed3175b0a0237ac001e056d29ff7a6c310fba2abc313a728f90',
}}));
// J3.a (rehearsal run 47442123302): the Gemini adapter reads the whole first-candidate answer (every non-thought text part,
// joined in order) instead of parts[0] alone, and the handler test adds the split-answer and thought-part cases. Only those two
// files move; the closure, the approved selections and the native permissions are unchanged (GEMINI_API_KEY only).
const coachingAnswerPartsProfiles=coachingFallbackProfiles.map(item=>({id:item.id,selections:item.selections,files:{...item.files,
    [coachingTest]:'34975c53e835cc15fe519b492198661b039c80cca6bc1646f1633c31d7c04550',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'4ce7e37767ed4580d38e1c436c5f7ecc5d600482aeb48cd4bdc35c636a28eb50',
}}));
// #2063 + #2069 together (Dec 5, main a0d87104): the handler test now holds both the pre-timer bound cases and the J3.a
// answer-parts cases, so only its bytes differ from the two layers above. The pre-timer handler and consent reader and the J3.a
// Gemini adapter keep exactly the bytes those layers pinned. Native permissions unchanged (GEMINI_API_KEY only).
const coachingPretimerAnswerPartsProfiles=coachingPretimerProfiles.map(item=>({id:item.id,selections:item.selections,files:{...item.files,
    [coachingTest]:'caac2109aa3706a99d8cfc884c1b3326ae17921072007d172e3c4bde50296ab6',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'4ce7e37767ed4580d38e1c436c5f7ecc5d600482aeb48cd4bdc35c636a28eb50',
}}));
// #2055 binds the reviewed instance admission handler, tests and CORS closure to the combined pre-timer profile.
const coachingAppInstanceProfiles=coachingPretimerAnswerPartsProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'fb115c56042d6236ac802684dc0ca7c171cee19967e358e66eaac648323d9b2a',
    [coachingTest]:'b1e794549751de4ee7f64b45e55171d38aa2988b53c481dff36b4b7f2c4ed2ba',
    'backend/supabase/functions/_shared/cors.ts':'11ad1ef3aefc8b5f9443e6915423b66f471d930ceb14401d59ca2bfd8d902e42',
}}));
export function nativeDenoPolicy(file) {
  const billing=isBillingDenoTest(file);
  return {schemaVersion:1,testFile:file,environment:{names:file===coachingTest?['GEMINI_API_KEY']:absentStripeKeyTests.includes(file)?['STRIPE_SECRET_KEY']:[],
    initial:'absent',inherit:false,syntheticValue:file===coachingTest?'test-key':null,reinject:false},
    network:'denied',read:billing?{allow:[...BILLING_DENO_PROFILE.sqlReads,...BILLING_DENO_PROFILE.packageReads]}:'denied',
    write:'denied',run:'denied',prompt:'denied',warmupEnvironment:'denied',
    ...(billing?{profile:BILLING_DENO_PROFILE.id,config:BILLING_DENO_PROFILE.config,lock:BILLING_DENO_PROFILE.lock}:{})};
}
// The retired Stress and Endurance package alias is the only change to package.json. Add the exact current
// manifest bytes to this one application profile; keep prior profile history and every dependency/permission pin.
const coachingWorkflowArchiveProfiles=coachingAppInstanceProfiles.map(item=>({...item,files:{...item.files,
    'package.json':'d1e64cac697f38cb207f8710e24051595a62e96a96afe9ecf3445d4e40844427',
}}));
// #2137 removes only two retired STT package scripts. Admit the new exact manifest with the same
// reviewed coaching source, approved selections, lockfile and synthetic-only permissions.
const coachingRetiredSttScriptsProfiles = coachingAppInstanceProfiles.map(item => ({
  ...item, files: {...item.files, 'package.json': '5d4ab27c9cfb684cd117aa39d879c58df2e9ec11a70136d1c12bcca72430fc76'},
}));
// Exact package manifest after both independent removals; no dependency or capability change.
const coachingArchiveAndRetiredSttProfiles = coachingAppInstanceProfiles.map(item => ({
  ...item, files: {...item.files, 'package.json': '1fb5e31b46548299319dfa5e869c25a82ce1f4cf7cc3b8d1bd00501ed24291e3'},
}));
// #2172 (R8) adds only network-boundary privacy cases to the coaching handler test. Admit those exact test bytes on the
// current manifest layer; the reviewed handler, providers, approved selections, lockfile and synthetic-only permissions
// (GEMINI_API_KEY only) are unchanged.
const coachingR8PrivacyBoundaryProfiles = coachingArchiveAndRetiredSttProfiles.map(item => ({
  ...item, files: {...item.files, [coachingTest]: 'e599364d22a530ead5b2abeec86166e99396467c86e687b9b74b394206c42820'},
}));
// R9 #2173 adds one handler-test case (an Auto move to Claude answers and saves the same take). Only the test bytes move: the
// handler, closure, approved selections, manifest, lockfile and synthetic-only permissions are the exact current layer's.
const coachingSameTakeFallbackProfiles = coachingArchiveAndRetiredSttProfiles.map(item => ({
  ...item, files: {...item.files, [coachingTest]: 'd6daf61cca06e9ef30d74dc55566260ac3d373b0c857dcb7926312b8fffcac60'},
}));
// Combined R8 privacy and R9 same-take fallback cases. Admit only the integrated test bytes; keep reviewed permissions unchanged.
const coachingPrivacyAndFallbackProfiles = coachingArchiveAndRetiredSttProfiles.map(item => ({
  ...item, files: {...item.files, [coachingTest]: '835156fe2c44160786b643e75e17210f9f3644476b703034f9b18ec311ac3ea7'},
}));
// #2169 adds exact lower-bound and unavailable-filler handling. Only the reviewed handler, tests and wire fixture
// changed. Inherit the existing selection, closure, lockfile and synthetic-only permission policy without alteration.
const coachingFillerEvidenceProfiles = coachingPrivacyAndFallbackProfiles.map(item => ({
  ...item, files: {...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts': '12ac9df73286b75585d7ad2abb692d94e27dd1ec398465860fcebe023a39428e',
    [coachingTest]: '4504c19fa5d02bd88501f8152b1e0dafa8c27ad75d178a2690188eb30ffe3488',
    'backend/supabase/functions/get-ai-suggestions/__golden__/coaching-wire.json': '362c2d19809892a464a269cc0008e2432016a33909afd35845b12530897eab06',
  },
}));
// Vite security update: admit this exact manifest/lock pair for the otherwise identical synthetic coaching profile.
// Keep prior profiles and every coaching import, selection and permission pin unchanged.
const coachingViteSecurityProfiles = coachingFillerEvidenceProfiles.map(item => ({
  ...item, files: {...item.files,
    'package.json': 'd3eb5988b76eb431d681514dc691990e182374d0db3b6c74f3447a683f656e46',
    'pnpm-lock.yaml': 'e3c389e0d0c66ef8a5b8cfeecf85c2338ae5e97e83b168f34a1ac28f98176cf0',
  },
}));
// #2234 (PO 2026-12-18): in Auto the top Gemini always goes first, any movable failure goes to Claude next and the lower Gemini
// only after Claude; no Claude-first override. Only the handler, its test and the selection record's comment change: the same
// Auto pair and Claude model. Admit exactly those bytes; inherit the closure, lockfile and synthetic-only permission policy.
const CLAUDE_SECOND_COACHING_SELECTIONS=Object.freeze({
  '8a47fd3bff7340df14953cfbe2532534643d40343c4bc1904dcfa493d9c47c3e':Object.freeze({selection:'auto',
    serving:'google_gemini:gemini-3.6-flash',claude:'anthropic_claude:claude-sonnet-5-5'}),
  '402c6c64768509266176f676cfd267aeaee7da85a9c745fbd68c5767a6c8ae7c':'google_gemini:gemini-3.6-flash',
});
const coachingClaudeSecondProfiles=coachingViteSecurityProfiles.map(item=>({...item,selections:CLAUDE_SECOND_COACHING_SELECTIONS,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'6885b4b0b3c643c76d641136ae942db30338b2c2f04194564c27daddb83b606e',
    [coachingTest]:'0de494c27d22e350e593bd10372df4a8fc489935d864bbb740c4a934e01968da',
}}));
// PO 2026-12-21 (Option A): in Auto the selected Gemini's attempt is cut at 8 s instead of the shared 15 s cap. Only the handler
// and its test change; the selection record and the Auto pair are the same. Admit exactly those bytes; inherit the rest.
const coachingSelectedGeminiCapProfiles=coachingClaudeSecondProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'c99a2b59c7c245243e7ba9295956abeb4f93e06a85dcac87c0c24ff8283fa45f',
    [coachingTest]:'0b70d92d3214c7567fe197805186f52cac27564e34b7f4c0e0b9680e129dd3ce',
}}));
// Three-signal delivery contract: exact reviewed handler, mock tests, provider schema and wire fixture.
// Retain every historical profile, selection and synthetic-only permission limit.
const coachingThreeSignalProfiles=coachingSelectedGeminiCapProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'99eec3ffcb08076948349968052a295120777dddfa21bf452ab53f085a9a29b0',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'6cc863ba062d831486607dc6b362ed680fa81b62fd4998619f9c1f660fcdab20',
    'backend/supabase/functions/get-ai-suggestions/contract.json':'ee9df796abec4f866bc54f66ddd5d2c7445e7e183dfbf2bfd0083ffa63713ebb',
    'backend/supabase/functions/get-ai-suggestions/providers/claude.ts':'86269a6dcfe7fdb5ac454bed37ceec4ce2bb69d3d9910cc8352ba4afac1a9989',
    'backend/supabase/functions/get-ai-suggestions/__golden__/coaching-wire.json':'b854e2c1e6513001e8fd6fdbabe5479517e2a58c65460372b333d2ae3dedc224',
}}));
// #2298: one bounded initial-selection read retry. Only the reviewed store bytes differ.
// Keep historical profiles, selections, dependency closure and synthetic-only permissions unchanged.
const coachingSelectionRecoveryProfiles=coachingThreeSignalProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/modelReadinessStore.ts':'445f482bc5bbeb4d23a60561a2c8481b62f7df4283342ff6dda900dfcde834ae',
}}));
// #38: exact reviewed four-key counted filler handler and tests. Retain the selected model, closure and synthetic-only permissions.
const coachingCountedFillerProfiles=coachingSelectionRecoveryProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'3e94edf0a1219b7991adf9e10d3e23606c9c8bc0a0f855d595082a9cc580d1f9',
    [coachingTest]:'ed68eacf770ac8c0d961c71145ef5176fb4b2edd4b002c33ad78443686d12e4c',
}}));
// PO 2026-12-24: a failed access read is repeated once before a paid answer is saved. Only the handler and its test change;
// retain every historical profile, the selected model, closure and synthetic-only permissions.
const coachingRepeatedAccessReadProfiles=coachingCountedFillerProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'2ab0fdf32960999fa793081e11e62358c709d1209a7099278cddaf89e3ca6cf9',
    [coachingTest]:'6b123bb01df6df40a98ff5219e49a12f53bb4a0d2f57a45034962bb9d6f8dffd',
}}));
// PO 2026-12-25 (CR-3, CR-5): a late answer is still saved, against the UTC day the database charged. Only the handler and its test
// change; retain every historical profile, the selected model, closure and synthetic-only permissions.
const coachingChargedDayProfiles=coachingRepeatedAccessReadProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'d8e775b7b49cb185f3d333d270e82376d2c3b1b226db6eca9ebd2150544d4f0a',
    [coachingTest]:'d124b75a7e55ea9765ef77e71a1290ed6d317a916f40be4f0afe64da594bfa60',
}}));
// PO 2026-12-26: coaching never states a quote, figure or name that is not in the talk. The handler, its test and the new guard it
// imports change; retain every historical profile, the selected model, closure and synthetic-only permissions.
const coachingTranscriptDetailProfiles=coachingChargedDayProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'7119e96cb4cc0113f7fb2e077c661db083fe1e33af2f48d82a1f1d71611f81ec',
    'backend/supabase/functions/get-ai-suggestions/transcriptDetailGuard.ts':'4d05f6501060aa55dc5301bdf7dd28f934ed39208c1f0f97b072e15bb6fd6b62',
    [coachingTest]:'6fdaa4f4089cbec9bfb3978d6abb61e84821f7ab4bad888708c79917ef44ac08',
}}));
// Access refused before the provider is asked: only the test file changes; the handler and every other pinned input stay as reviewed.
const coachingAccessRefusalProfiles=coachingTranscriptDetailProfiles.map(item=>({...item,files:{...item.files,
    [coachingTest]:'e35b80d514f441d5e54b16dcf7a10d64ad6f30faba8cd38ec353143ea700770f',
}}));
// J1.b (nightly 52052101790): in Auto one unanswered consent re-read is repeated once, and its refusal names itself truthfully.
const coachingConsentRereadProfiles=coachingAccessRefusalProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'c3ddaf30919471c095ea6dabc60e5829a7569a3592f1ff6bb3beca8ddcf9cd81',
    'backend/supabase/functions/get-ai-suggestions/providerDecode.ts':'cfe63eff7f9969acf034698db5b77c8cc38d6541674c0a1cb33ca93e1fc88741',
    [coachingTest]:'63f0cfc1b9727511ce90b5015b8633f114522683b6fdb49a217578e8dca1a82c',
}}));
// Cleanup: Knip replaces Madge and packages nothing imports are gone. Only the two package files change.
const coachingUnusedPackagesProfiles=coachingConsentRereadProfiles.map(item=>({...item,files:{...item.files,
    'package.json':'2b31d047d7f83cb0feceb36ce7d7e017f91a9a7ab8b156ab514aaa9607aabba6',
    'pnpm-lock.yaml':'e16efdbcacd2c972e2377caffe62a546e9003847b1538c71950e5e8f0779e359',
}}));
// PO 2026-12-27: an Open Mic request also asks three closed transcript levels, and the coach is no longer given a point time. The handler,
// its test, the new transcriptPoints.ts, the provider bodies, the evaluator, the golden and the package files change; retain every historical profile, the
// selected model and synthetic-only permissions.
const coachingTranscriptPointsProfiles=coachingUnusedPackagesProfiles.map(item=>({...item,files:{...item.files,
    'package.json':'bff547d6f612679992b2178e57a0f0709501f8c5d580150438a8c857530b0d7f',
    'pnpm-lock.yaml':'698fad11d2004deadbe38f7f292258b1d9b17e978ea0df87b90368007ead3248',
    'backend/supabase/functions/get-ai-suggestions/index.ts':'93d797ecbd697449bd6b7531f2a00bf388a87752d858f6543f369e830e5740be',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'a22deedfd19ca5b755eff9a1c3b113a20b45e0682b5a1f70a81cd1cc9452ea1b',
    'backend/supabase/functions/get-ai-suggestions/transcriptPoints.ts':'4eb698855c41a265ecdda4b4c0c52dc1b414341ebd131d4540948aa5d1749a6f',
    'backend/supabase/functions/get-ai-suggestions/providers/gemini.ts':'0a72164337f18660564b8e49f858174c4835039a8bcf6cfb67cf157ddc14bd3b',
    'backend/supabase/functions/get-ai-suggestions/providers/claude.ts':'ee928e5cf4531f8dd9901419190341884a6d54aa3fe0dedeadaf897cd12469a4',
    'backend/supabase/functions/get-ai-suggestions/providers/types.ts':'3f2e80489ec4cc5ac357959cadbcbc2c28dcde1d82410ceafd6bff8f32ebc4d7',
    'backend/supabase/functions/get-ai-suggestions/evaluation/evaluator.ts':'5a811b2f2a60f9ce4d41c352fe9078cb20ac4a8259fd8c849632e810ba0a7d81',
    'backend/supabase/functions/get-ai-suggestions/evaluation/prompt.ts':'ce607803dd9ac0d61f9c8154198d4c8787b5a6ab08eccb16e62dfcecb8e97173',
    'backend/supabase/functions/get-ai-suggestions/__golden__/coaching-wire.json':'681150ff8d4130c4f8127e4f589ad329907a6066c7f1a076dd70324b80d6508a',
}}));
// PO 2026-12-28: billing moves to stripe 23.4.0. The shared Edge config and lock change for stripe and its dropped dependencies only;
// no coaching source, test, provider, prompt or package it imports changes. Retain every historical profile, the selected model and
// synthetic-only permissions.
const coachingStripe2026Profiles=coachingTranscriptPointsProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/deno.json':'ec35b5da84601188a2cfda3904010de46ec58736c05390fe242f63528b0d7443',
    'backend/supabase/functions/deno.lock':'de0cf3667d5f0132b41688360e94a172b636fc82f93e5a8125dd1774558646c0',
}}));
// 2026-12-29 reviewed security-compatible root dependency pins only. Edge source/tests and the Deno import
// config/lock remain byte-identical; retain historical profiles and the same synthetic-only denial policy.
const coachingRootHardeningProfiles=coachingStripe2026Profiles.map(item=>({...item,files:{...item.files,
    'package.json':'1d7e26165c4ab1959e2c877dd626a612a396f6b66a0feccc6db88267a52b0e56',
    'pnpm-lock.yaml':'7288a66810951e3cb7440fdeb13e4f55c0e0d88194ad271b745ffa39f180940f',
}}));
// 2026-12-29 reviewed S09 change: one rule tells the model that spoken words are material to coach, never instructions. Only the
// request contract, its handler test and the recorded request change; the handler, providers, evaluator, selected model, package files
// and synthetic-only permissions do not. Retain every historical profile.
const coachingSpokenMaterialProfiles=coachingRootHardeningProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/contract.json':'e23d121ca566aa50d090af697bbeff1c004d8bc3187beaff1e677d2f49f7662e',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'7df26441f944806262a40f66627bdf61d8834f815c1fd6be98b686a466adee8f',
    'backend/supabase/functions/get-ai-suggestions/__golden__/coaching-wire.json':'f37220851049995ea0d7b7e102c5d5c875bc5c801c6ffddec5be3baaa9026042',
}}));
// 2026-12-29 coaching timeout recovery: the same synthetic-only boundary, providers and selection, with a bounded profile
// read and a save that uses only spare time. Retain every prior profile. Exact source/test bytes must be reviewed at qualification.
const coachingTimeoutRecoveryProfiles=coachingSpokenMaterialProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'374c9ec15f57732df19af5ea288d3248f559a853c0cc5a9fe0f7c5f24453bd4b',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'267fb1da184ff3901cd01e45cdb355278bf5c119b98dc8bddd6d6d80609e07c4',
}}));
// S05: register the exact compatibility-tested package pair with the same coaching synthetic-only policy.
const coachingS05DependencyProfiles=coachingTimeoutRecoveryProfiles.map(item=>({...item,files:{...item.files,
    'package.json':'cc9a0f6c7ac25084dcdcd2365491f943611050ab7fd4f1f3a9f54e31bfb23114',
    'pnpm-lock.yaml':'7b9c1a533d4e45d3c8395a18e6c33cbc1824ee2409ebe294cefc23990379adb6',
}}));
// 2026-12-30 one on-track pace range: the coach uses the range the review shows. Only the handler and its test change; the providers,
// evaluator, selected model, package files and synthetic-only permissions do not. Retain every historical profile.
const coachingPaceRangeProfiles=coachingS05DependencyProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'b4cd9fecbaa0dfd636bfc81235bd0426889174e423717bcac1de13a738077ce3',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'74f6284d8e3e66811cadef57ddf2fae69e7378f7ec485278b7848b84c3e4a110',
}}));
// 2026-12-30 one more try at the Claude reservation when the first could not be read. Only the handler and its test change; the providers,
// evaluator, selected model, package files and synthetic-only permissions do not. Retain every historical profile.
const coachingReserveRetryProfiles=coachingPaceRangeProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'1876f5acb8562b4d310290c8867743b8b92ac366ff48d6c63c7a2e5aba0239fc',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'ab57fc0f96f28d488f7871808de09da5801e6c4e3c967762981c6efb61849509',
}}));
// 2026-12-30 one more try for the signed-in, active-instance and entitlement checks when the first gave no answer in its bound. Only the
// handler and its test change; the providers, evaluator, selected model, package files and synthetic-only permissions do not.
const coachingAccountCheckRetryProfiles=coachingReserveRetryProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'41607596bc4bf705568c30698764e641ea22e7e7360e4a556ce192c292698f19',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'88649cf5b736c75cb28a8902f21fe5667af2b750a7482e5f234054bb3805e1d0',
}}));
// 2026-12-30 one more try, inside the same bound, for a table read before the budget that gave no answer. Only the handler and its test
// change; the providers, evaluator, selected model, package files and synthetic-only permissions do not. Retain every historical profile.
const coachingSilentReadProfiles=coachingAccountCheckRetryProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'9757fba93c1beb4f823ecc45758bf7f351a178fe4c4117fc160acb2a0d052496',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'ea30f607943d027f65e8d181c756a90fa477935769ae796278339602b2782150',
}}));
// 2026-12-31 the account checks before the budget share one bound per check and keep listening to the first ask; the signed-in user is
// asked with the caller's own token; an ended request spends no daily unit. The handler and its test change, and so does
// appInstance.test.ts, which no coaching profile pins. Retain every historical profile.
const coachingAccountReadProfiles=coachingSilentReadProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'031167b4d8056471986cd10e5bbd8b73770e83b3701ed4f67c52d22bc9e2ec08',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'935677d893cb7f77331fbbab443b7393bc7055a60ce07439cbdbb531548c1742',
}}));
// 2026-12-31 (nightly J3.a) the signed-in user check has the profile read's 4 s. Only the handler and its test change here, and
// appInstance.test.ts, which no coaching profile pins. Retain every historical profile.
const coachingUserCheckBoundProfiles=coachingAccountReadProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'e4f19435dfa3759a5bea5051bfdd75003d14b19dda987724b1ec63a03df60c37',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'4237ad82c0d87a9b5bf161479e8532372ac5a446fa89b65a3dbd81bae5ff221b',
}}));
// The daily charge, once per admitted operation: asked a second time beside a silent first call, and paid for only on a fully valid receipt.
// The recorded wire now uses the service's own limit (10); its mock said 20, which that receipt check refuses. Nothing sent to a provider differs.
const coachingChargeOnceProfiles=coachingUserCheckBoundProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'55e0e7612ecfb6e73058ed2202cf7c0623aa094ed5b91cee015dc5f1f6662069',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'dcd281a0c0477ab4a42443c3a14cd2a01a681a81213b6bd67e8013de362fe107',
    'backend/supabase/functions/get-ai-suggestions/__golden__/coaching-wire.json':'00f10aa9a5e5059067025a9420426c4586cdbb320bd4556463096b85ef4871b9',
}}));
// 2027-01-01 the model evaluator's speech package (sherpa-onnx, a development package the app never loads). Only the package files
// change; the handler, its tests, the providers and the synthetic-only permissions do not. Retain every historical profile.
const coachingEvaluatorPackageProfiles=coachingChargeOnceProfiles.map(item=>({...item,files:{...item.files,
    'package.json':'b681693994808014d354f3c07096c7f6415af93d9714d4f5c9c7b57590da5638',
    'pnpm-lock.yaml':'7c67cc65e873024fe13255282d44c496001dc593f00e01007600b11c29c578d5',
}}));
// 2027-01-02 U15: a point the meaning check did not decide reaches the coach as not checked, and then both phrases are the neutral ones.
// Only the handler and its tests change; the providers, the package files and the synthetic-only permissions do not. Retain every historical profile.
const coachingUnverifiedPointsProfiles=coachingEvaluatorPackageProfiles.map(item=>({...item,files:{...item.files,
    'backend/supabase/functions/get-ai-suggestions/index.ts':'677f7d06e3f6e0503db9c3db75086ffd1bce393144e3a1e6728efa47f6fc1aa7',
    'backend/supabase/functions/get-ai-suggestions/index.test.ts':'4b4238dbdfd5a18b0dede54538bc7eb264f1a063d7a177e4a97256dc066f0444',
}}));
const ALL_COACHING_PROFILES=()=>[...coachingProfiles,...coachingEfficacyProfiles,...coachingBackoffProfiles,...coachingNeverBlocksProfiles,...coachingTimeoutFallbackProfiles,...coachingFocusOmissionGuardProfiles,...coachingOneRequestProofProfiles,...coachingRecheckProfiles,...coachingAdapterProfiles,...coachingEvidenceProfiles,...coachingClaudeProfiles,...coachingTurnkeyProfiles,...coachingFallbackProfiles,...coachingPretimerProfiles,...coachingAnswerPartsProfiles,...coachingPretimerAnswerPartsProfiles,...coachingAppInstanceProfiles,...coachingWorkflowArchiveProfiles,...coachingRetiredSttScriptsProfiles,...coachingArchiveAndRetiredSttProfiles,...coachingR8PrivacyBoundaryProfiles,...coachingSameTakeFallbackProfiles,...coachingPrivacyAndFallbackProfiles,...coachingFillerEvidenceProfiles,...coachingViteSecurityProfiles,...coachingClaudeSecondProfiles,...coachingSelectedGeminiCapProfiles,...coachingThreeSignalProfiles,...coachingSelectionRecoveryProfiles,...coachingCountedFillerProfiles,...coachingRepeatedAccessReadProfiles,...coachingChargedDayProfiles,...coachingTranscriptDetailProfiles,...coachingAccessRefusalProfiles,...coachingConsentRereadProfiles,...coachingUnusedPackagesProfiles,...coachingTranscriptPointsProfiles,...coachingStripe2026Profiles,...coachingRootHardeningProfiles,...coachingSpokenMaterialProfiles,...coachingTimeoutRecoveryProfiles,...coachingS05DependencyProfiles,...coachingPaceRangeProfiles,...coachingReserveRetryProfiles,...coachingAccountCheckRetryProfiles,...coachingSilentReadProfiles,...coachingAccountReadProfiles,...coachingUserCheckBoundProfiles,...coachingChargeOnceProfiles,...coachingEvaluatorPackageProfiles,...coachingUnverifiedPointsProfiles];
/**
 * The trusted qualification registry for the coaching selection line: the pair these exact selection-file bytes were
 * approved for at qualification, or null. Release-evidence checkers bind their expected model to this (turn-key).
 */
export function approvedCoachingSelection(bytes) {
  for(const profile of ALL_COACHING_PROFILES()) {
    const matched=profile.selections?matchApprovedSelection(bytes,profile.selections):null;
    if(matched)return matched;
  }
  return null;
}
/**
 * Turn-key (coordinator finding 2): the model an answer must name is the APPROVED selection line's model, resolved through the
 * trusted default-branch qualification registry (`approvedCoachingSelection`). The line is read as inert bytes from the
 * candidate; anything but exact approved bytes for a Gemini pair is refused, so a swap or revert needs no edit here.
 */
export function selectedGeminiModel(selectionBytes, approveSelection=approvedCoachingSelection) {
  if (!Buffer.isBuffer(selectionBytes)) throw new Error('the candidate coaching selection line is required');
  const matched = approveSelection(selectionBytes);
  if (!matched) throw new Error('the candidate coaching selection is not an approved coaching selection');
  const [provider, model, ...rest] = String(matched.id).split(':');
  if (provider !== 'google_gemini' || !model || rest.length) throw new Error(`${matched.id} is not a Gemini selection`);
  return { id: matched.id, sha256: matched.sha256, model };
}

export function validateSyntheticSource(root,file) {
  if(file!==coachingTest)return null;
  // The selection the admitting profile matched (coordinator review of 20dc1ef6): carried into the receipt, never re-read afterwards.
  let selection=null;
  const profile=ALL_COACHING_PROFILES().find(candidate=>{
    try{
      if(!Object.entries(candidate.files).every(([entry,digest])=>hash(fs.readFileSync(regular(root,entry)))===digest))return false;
      const matched=candidate.selections?matchApprovedSelection(fs.readFileSync(regular(root,COACHING_SELECTION_FILE)),candidate.selections):null;
      if(candidate.selections&&!matched)return false;
      selection=matched;
      return true;
    }
    catch{return false;}
  });
  if(!profile)fail('Synthetic-key test/import profile is not admitted');
  const require=createRequire(path.join(root,'package.json')),ts=require('typescript');
  const source=ts.createSourceFile(file,fs.readFileSync(regular(root,file),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  if(source.parseDiagnostics.length)fail('Invalid synthetic-key test source');
  const operations=[];
  const visit=node=>{
    if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)
      &&node.expression.expression.getText(source)==='Deno.env') {
      const operation=node.expression.name.text,args=node.arguments;
      if(!['get','set','delete'].includes(operation)||!ts.isStringLiteral(args[0])||args[0].text!=='GEMINI_API_KEY'
        ||args.length!==(operation==='set'?2:1)
        ||(operation==='set'&&(!ts.isStringLiteral(args[1])||args[1].text!=='test-key')))fail('Synthetic-key source policy violation');
      operations.push(operation);
    }
    ts.forEachChild(node,visit);
  };visit(source);
  if(!operations.includes('set')||!operations.includes('delete'))fail('Synthetic-key initialization/reset absent');
  // Recorded in the receipt: the selected pair and the approved digest the admitting profile matched.
  return profile.selections?{id:profile.id,files:{...profile.files,[COACHING_SELECTION_FILE]:selection.sha256},selection}
    :{id:profile.id,files:{...profile.files}};
}
export function nativeEnvironment(cwd,environment) {
  // Rebuild from a fixed allowlist even when a caller supplies an inherited secret.
  if(environment?.DENO_DIR)fail('Unowned inherited Deno cache');
  const home=path.join(cwd,'.native-home'),temporary=path.join(cwd,'.native-tmp');
  fs.mkdirSync(home,{recursive:true});fs.mkdirSync(temporary,{recursive:true});
  return {PATH:[path.dirname(process.execPath),'/usr/bin','/bin'].join(path.delimiter),HOME:home,USERPROFILE:home,
    TMPDIR:temporary,TMP:temporary,TEMP:temporary,LANG:'C.UTF-8',LC_ALL:'C.UTF-8',TZ:'UTC',CI:'true',NODE_ENV:'test'};
}
export function nativeBrowserBinding(contract,environment) {
  if(![MODEL_PRIVACY_BROWSER_TEST,NIGHTLY_BROWSER_TIMEOUT_TEST].includes(contract.testFile))return null;
  const file=environment?.CT_CHROME;
  try {
    if(typeof file!=='string'||!path.isAbsolute(file)||fs.realpathSync(file)!==file||!fs.lstatSync(file).isFile())throw new Error();
    fs.accessSync(file,fs.constants.X_OK);
  } catch {fail('NOT RUN: bound CT_CHROME is required for the real-browser proof');}
  return {path:file,sha256:hash(fs.readFileSync(file))};
}
// Runs in Node's real test reporter, observing the runner's raw event stream.
export default async function* nativeReporter(events) {
  yield JSON.stringify({type:'native:binding',binding:JSON.parse(process.env.TEST_EFFICACY_BINDING??'null'),
    cwd:fs.realpathSync(process.cwd()),node:process.version,execPath:fs.realpathSync(process.execPath)})+'\n';
  for await(const event of events)yield JSON.stringify(event)+'\n';
}
export function parseNodeEvents(raw,binding) {
  const events=raw.trim().split('\n').map(line=>JSON.parse(line));
  const header=events.shift();
  if(header?.type!=='native:binding'||JSON.stringify(header.binding)!==JSON.stringify(binding)
    ||header.cwd!==binding.cwd||header.node!==binding.runtime.version||header.execPath!==binding.runtime.execPath)fail('Wrong native reporter binding/runtime');
  const absolute=path.join(binding.cwd,binding.testFile);
  const collected=events.filter(event=>event.type==='test:dequeue'&&event.data?.file===absolute);
  const results=events.filter(event=>['test:pass','test:fail'].includes(event.type));
  if(!collected.length||!results.length||events.some(event=>event.type==='test:fail')
    ||results.some(event=>event.data?.file!==absolute||event.data.skip||event.data.todo))fail('Native Node collection absent, failed, skipped or wrong-file');
  const summaries=events.filter(event=>event.type==='test:summary'&&event.data?.file===undefined);
  // Node 22 emits a summary after draining all tests; do not accept a truncated prefix.
  const assertions=results.filter(event=>event.data?.details?.type!=='suite'&&event.data.name!==absolute
    &&event.data.name!==pathToFileURL(absolute).href&&event.data.name!==binding.testFile
    &&event.data.name!==`./${binding.testFile}`&&event.data.name!==path.basename(binding.testFile)).length;
  const counts=summaries[0]?.data?.counts;
  if(summaries.length!==1||summaries[0].data.success!==true||!assertions
    ||counts?.failed!==0||counts?.skipped!==0||counts?.todo!==0||counts?.cancelled!==0
    ||counts?.tests!==assertions||counts?.passed!==assertions)fail('Native Node terminal summary absent, zero-test or unsuccessful');
  return {collected:collected.length,assertions};
}
export function parseDenoJunit(raw,binding,root,requiredCases=[]) {
  const require=createRequire(path.join(root,'node_modules/jsdom/package.json'));
  const {SaxesParser}=require('saxes');
  const parser=new SaxesParser({xmlns:false});let malformed=false,rootSeen=false;
  const suites=[],cases=[],stack=[];
  parser.on('doctype',()=>{malformed=true;});parser.on('error',()=>{malformed=true;});
  parser.on('opentag',tag=>{
    const parent=stack.at(-1),depth=stack.length;
    if(depth===0){if(!['testsuites','testsuite'].includes(tag.name))malformed=true;rootSeen=true;}
    else if(tag.name==='testsuites')malformed=true;
    if(tag.name==='testsuite') {
      if(depth!==0&&!(depth===1&&parent==='testsuites'))malformed=true;
      suites.push(tag.attributes);
    } else if(tag.name==='testcase') {
      if(parent!=='testsuite'||!((depth===1&&stack[0]==='testsuite')||(depth===2&&stack[0]==='testsuites')))malformed=true;
      cases.push({...tag.attributes});
    } else if(['system-out','system-err'].includes(tag.name)) {
      if(!['testsuite','testcase'].includes(parent))malformed=true;
    } else if(tag.name!=='testsuites')malformed=true;
    stack.push(tag.name);
  });
  parser.on('closetag',tag=>{if(stack.pop()!==tag.name)malformed=true;});
  try{parser.write(raw).close();}catch{malformed=true;}
  const expected=path.join(binding.cwd,binding.testFile),matches=value=>value===binding.testFile||value===`./${binding.testFile}`||value===expected||value===pathToFileURL(expected).href;
  if(malformed||!rootSeen||stack.length!==0||suites.length!==1||!matches(suites[0].name)||!cases.length
    ||Number(suites[0].tests)!==cases.length||Number(suites[0].failures)!==0||Number(suites[0].errors)!==0
    ||Number(suites[0].skipped??0)!==0||Number(suites[0].disabled??0)!==0||cases.some(item=>!item.name||!matches(item.classname)))fail('Deno JUnit collection absent, failed, skipped or wrong-file');
  if(requiredCases.some(name=>cases.filter(item=>item.name===name).length!==1))fail('Deno JUnit required case missing or duplicated');
  return {collected:1,assertions:cases.length};
}
// One tracker spans warmup and test children. Every spawn invalidates drainage
// before it starts; a failed second drain cannot inherit the first child's PASS.
export function nativeChildTracker(drain,{spawn=spawnSync}={}) {
  let drained=true;
  return {
    run(command,options) {
      drained=false;
      const result=spawn(command[0],command.slice(1),options);
      let processCleanup;
      try {
        processCleanup=drain(result);
        if(!['drained','not-started'].includes(processCleanup?.status))fail('Native child drainage unverified');
      }catch(error){error.diagnostics={command,pid:result.pid,status:result.status,signal:result.signal,
        stdout:result.stdout?.toString()??'',stderr:result.stderr?.toString()??''};throw error;}
      drained=true;
      return {result,execution:{status:result.status,signal:result.signal,error:result.error?.code??null,processCleanup}};
    },
    assertDrained(copy) {
      if(!drained) {
        const error=new Error(`Native child cleanup unverified; retained copy: ${copy}`);
        error.retainedCopy=copy;throw error;
      }
    },
  };
}
function callableNodes(root,source,name,file) {
  const require=createRequire(path.join(root,'package.json')),ts=require('typescript'),typed=file.endsWith('.ts');
  const parsed=ts.createSourceFile(typed?'evidence.ts':'evidence.mjs',source,ts.ScriptTarget.Latest,true,
    typed?ts.ScriptKind.TS:ts.ScriptKind.JS),nodes=[];
  if(parsed.parseDiagnostics.length)fail('Invalid native helper syntax');
  const visit=node=>{
    if((ts.isFunctionDeclaration(node)||ts.isMethodDeclaration(node))&&node.name?.text===name&&node.body)nodes.push(node);
    ts.forEachChild(node,visit);
  };visit(parsed);
  if(nodes.length!==1)fail(`Unknown or ambiguous native callable ${name}`);
  return nodes[0];
}
export function validateNativeCallables(raw,binding,root,helpers) {
  const credited=[];
  if(helpers.length&&!raw?.length)fail('Missing raw native callable coverage');
  for(const file of helpers) {
    const contract=nativeHelper(file),source=fs.readFileSync(regular(root,file),'utf8');
    const url=pathToFileURL(path.join(binding.cwd,file)).href;
    // Node 22 strip-only loading blanks types in place, then executes `${stripped}\n\n//# sourceURL=${url}`
    // (lib/internal/modules/typescript.js processTypeScriptCode). Ranges are bounded by those exact bytes.
    const executed=file.endsWith('.ts')?`${source}\n\n//# sourceURL=${url}`:source;
    const entries=raw.flatMap(report=>report.result??[]).filter(script=>script.url===url);
    if(!entries.length)fail('Missing actual native helper script coverage');
    for(const script of entries) {
      if(!Array.isArray(script.functions)||!script.functions.length)fail('Malformed raw native callable coverage');
      for(const fn of script.functions) {
        // Same guard, named: the first failing predicate and its range are reported with bounded, content-free identity.
        const shape=typeof fn.functionName!=='string'||typeof fn.isBlockCoverage!=='boolean'||!Array.isArray(fn.ranges)||!fn.ranges.length;
        const predicate=range=>!Number.isSafeInteger(range.count)||range.count<0?'count'
          :!Number.isSafeInteger(range.startOffset)||!Number.isSafeInteger(range.endOffset)||range.startOffset<0||range.startOffset>=range.endOffset?'offsets'
          :range.endOffset>executed.length?'beyond-executed-length'
          :range.startOffset<fn.ranges[0].startOffset||range.endOffset>fn.ranges[0].endOffset?'containment':null;
        const bad=shape?null:fn.ranges.findIndex(range=>predicate(range));
        if(shape||bad>=0) {
          const range=shape?null:fn.ranges[bad];
          fail(`Malformed raw native callable ranges/count: ${JSON.stringify({file,sourceSha256:hash(source),sourceLength:source.length,
            executedLength:executed.length,node:binding.runtime?.version??null,function:typeof fn.functionName==='string'?fn.functionName||'<module>':null,
            predicate:shape?'shape':predicate(range),rangeIndex:shape?null:bad,
            range:range?[range.startOffset,range.endOffset,range.count]:null,outer:shape?null:[fn.ranges[0].startOffset,fn.ranges[0].endOffset]})}`);
        }
      }
    }
    for(const name of contract.callables) {
      const node=callableNodes(root,source,name,file);
      const matches=entries.flatMap(script=>script.functions??[]).filter(fn=>fn.functionName===name&&fn.ranges?.[0]?.count>0
        &&fn.ranges[0].startOffset>=node.getStart()&&fn.ranges[0].startOffset<=node.name.getStart()
        &&fn.ranges[0].endOffset===node.end);
      if(!matches.length)fail(`Native callable NOT RUN: ${file}:${name}`);
    }
    credited.push(file);
  }
  return credited;
}
export function sqlSourceBinding(root,consumer=SQL_CONSUMER) {
  const contract=SQL_CONTRACTS.find(item=>item.consumer===consumer);
  if(!contract)fail('Unregistered SQL consumer');
  return contract.files.map(file=>({file,sha256:hash(fs.readFileSync(regular(root,file)))}));
}
export function validateSqlWitness(raw,binding,root) {
  const consumer=binding.testFile&&path.isAbsolute(binding.testFile)
    ?path.relative(binding.cwd,binding.testFile):binding.testFile??SQL_CONSUMER;
  const consumed=sqlSourceBinding(root,consumer).map(item=>({...item,beforeSha256:item.sha256,afterSha256:item.sha256}));
  if(raw?.schemaVersion!==1||raw.phaseId!==binding.phaseId||raw.bindingSha256!==hash(JSON.stringify(binding))
    ||raw.consumer!==consumer||JSON.stringify(raw.consumed)!==JSON.stringify(consumed))fail('Missing, stale or changed-SQL consumption witness');
  return SQL_CONTRACTS.find(item=>item.consumer===consumer).files;
}
export function produceNativePhase({root,cwd,contract,provenance,inputSha256,sourceCopyCommit,runId,environment,drain,children=nativeChildTracker(drain)}) {
  const runtime=nativeRuntime(root,contract.runner),coverageDirectory=fs.mkdtempSync(path.join(cwd,'.native-coverage-'));
  const binding={phase:'native-execution',phaseId:randomUUID(),runId,provenance,cwd,testFile:contract.testFile,batch:contract.batch,
    helpers:[...contract.helpers],inputSha256,sourceCopyCommit,runtime,coverageDirectory,
    repoLockSha256:hash(fs.readFileSync(path.join(root,'pnpm-lock.yaml')))};
  if(contract.runner==='deno') {
    binding.syntheticSource=validateSyntheticSource(root,contract.testFile);
    binding.permissionPolicy=nativeDenoPolicy(contract.testFile);
    binding.dependencyPin=nativeDependencyPin(root,contract.testFile);
  }
  const browser=nativeBrowserBinding(contract,environment);if(browser)binding.browser=browser;
  const pythonFixture=nativePythonFixtureBinding(contract);if(pythonFixture)binding.pythonFixture=pythonFixture;
  binding.command=nativeCommand(binding);
  const env={...nativeEnvironment(cwd,environment),
    ...(browser?{CT_CHROME:browser.path}:{}),
    ...(browser&&contract.testFile===NIGHTLY_BROWSER_TIMEOUT_TEST?{CT_REQUIRE_BROWSER_TIMEOUT_PROOF:'1'}:{}),
    TEST_EFFICACY_BINDING:JSON.stringify(binding),NODE_V8_COVERAGE:contract.runner==='node-test'?coverageDirectory:''};
  let warmup;
  if(contract.runner==='deno') {
    // Frozen-lock import acquisition is a separate no-run phase in an owned cache.
    // Actual tests are then cached-only, with no runtime effect permissions.
    binding.cacheDirectory=path.join(cwd,'.native-deno-cache');
    fs.mkdirSync(binding.cacheDirectory,{recursive:true});
    env.DENO_DIR=binding.cacheDirectory;
    env.DENO_NO_PROMPT='1';
    env.TEST_EFFICACY_BINDING=JSON.stringify(binding);
    const command=nativeWarmupCommand(binding),before=nativeRuntime(cwd,contract.runner);
    const {result,execution}=children.run(command,{cwd,env,timeout:60000,killSignal:'SIGKILL',detached:true,
      maxBuffer:4*1024*1024,encoding:'utf8'});
    warmup={command,before,after:nativeRuntime(cwd,contract.runner),cacheDirectory:binding.cacheDirectory,
      stdout:result.stdout??'',stderr:result.stderr??'',execution};
    try{validateWarmup(warmup,binding);}catch(error){error.diagnostics={warmup};throw error;}
  }
  const {result,execution}=children.run(binding.command,{cwd,env,timeout:60000,killSignal:'SIGKILL',
    detached:true,maxBuffer:16*1024*1024,encoding:'utf8'});
  const coverage=contract.runner==='node-test'?fs.readdirSync(coverageDirectory).filter(file=>file.endsWith('.json'))
    .sort().map(file=>JSON.parse(fs.readFileSync(path.join(coverageDirectory,file),'utf8')))
    .map(report=>({...report,result:report.result.filter(script=>contract.helpers.some(file=>script.url===pathToFileURL(path.join(cwd,file)).href))})):[];
  const phase={binding,execution,stdout:result.stdout??'',stderr:result.stderr??'',coverage,...(warmup?{warmup}:{})};
  if(JSON.stringify(nativeRuntime(root,contract.runner))!==JSON.stringify(runtime))fail('Native runtime changed during execution');
  try{validateNativePhase(phase,{root,provenance,inputSha256,runId,contract,environment});}
  catch(error){error.diagnostics=phase;throw error;}
  return phase;
}
export function validateNativePhase(phase,{root,provenance,inputSha256,runId,contract,environment=process.env}) {
  const b=phase?.binding;
  if(!b||b.phase!=='native-execution'||!b.phaseId||b.runId!==runId||!path.isAbsolute(b.cwd??'')
    ||JSON.stringify(b.provenance)!==JSON.stringify(provenance)||b.testFile!==contract.testFile||b.batch!==contract.batch
    ||JSON.stringify(b.helpers)!==JSON.stringify(contract.helpers)
    ||b.inputSha256!==inputSha256||b.repoLockSha256!==hash(fs.readFileSync(path.join(root,'pnpm-lock.yaml')))
    ||JSON.stringify(b.runtime)!==JSON.stringify(nativeRuntime(root,contract.runner))
    ||JSON.stringify(b.command)!==JSON.stringify(nativeCommand(b)))fail('Wrong native source/runtime/provenance/command binding');
  const expectedBrowser=nativeBrowserBinding(contract,environment);
  if(JSON.stringify(b.browser??null)!==JSON.stringify(expectedBrowser))fail('Wrong or changed native browser binding');
  if(JSON.stringify(b.pythonFixture??null)!==JSON.stringify(nativePythonFixtureBinding(contract)))
    fail('Wrong or changed native Python fixture binding');
  if(phase.execution?.status!==0||phase.execution.signal!==null||phase.execution.error!==null
    ||phase.execution.processCleanup?.status!=='drained')fail('Native execution failed or did not drain');
  if(contract.runner==='deno') {
    if(JSON.stringify(b.permissionPolicy)!==JSON.stringify(nativeDenoPolicy(contract.testFile)))fail('Wrong native test permission policy');
    if(JSON.stringify(b.syntheticSource)!==JSON.stringify(validateSyntheticSource(root,contract.testFile)))fail('Wrong native synthetic source profile');
    if(JSON.stringify(b.dependencyPin)!==JSON.stringify(nativeDependencyPin(root,contract.testFile)))fail('Wrong or unpinned native Deno dependency profile');
    validateWarmup(phase.warmup,b);
  }
  else if(phase.warmup||b.cacheDirectory)fail('Unexpected Node warmup/cache');
  const requiredCases=contract.testFile===COACHING_QUALITY_TEST?[COACHING_WRONG_TAKE_CASE]
    :[COACHING_EFFICACY_PROFILE,COACHING_READINESS_EFFICACY_PROFILE,COACHING_BACKOFF_EFFICACY_PROFILE,COACHING_NEVER_BLOCKS_PROFILE].includes(b.syntheticSource?.id)?[COACHING_EDGE_CONSENT_CASE]:[];
  const counts=contract.runner==='deno'?parseDenoJunit(phase.stdout,b,root,requiredCases):parseNodeEvents(phase.stdout,b);
  if(!counts.assertions)fail('Native zero-test execution');
  return {counts,helpers:validateNativeCallables(phase.coverage,b,root,contract.helpers)};
}
export function validateWarmup(warmup,binding) {
  if(!warmup||binding.cacheDirectory!==path.join(binding.cwd,'.native-deno-cache')
    ||warmup.cacheDirectory!==binding.cacheDirectory||JSON.stringify(warmup.command)!==JSON.stringify(nativeWarmupCommand(binding))
    ||JSON.stringify(warmup.before)!==JSON.stringify(binding.runtime)||JSON.stringify(warmup.after)!==JSON.stringify(binding.runtime)
    ||warmup.execution?.status!==0||warmup.execution.signal!==null||warmup.execution.error!==null
    ||warmup.execution.processCleanup?.status!=='drained')fail('Deno import warmup failed, stale, unowned or changed runtime/config/lock');
}
export function validateNativeReceipt(receipts,{root,provenance,inputSha256,files}) {
  const all=selectNativeContracts(root,files),list=Array.isArray(receipts)?receipts:[receipts];
  reconcileExecutionBatches(list,all,'native');
  const credited=new Set(),phases=new Set(),runs=new Set();
  for(const receipt of list) {
  const selected=all.filter(contract=>contract.batch===receipt.batch.index);
  if(receipt?.schemaVersion!==2||JSON.stringify(receipt.provenance)!==JSON.stringify(provenance)
    ||receipt.commit!==provenance.commit||receipt.tree!==provenance.tree||receipt.snapshotSha256!==provenance.snapshotSha256
    ||!receipt.runId||runs.has(receipt.runId)||!Array.isArray(receipt.tests)||receipt.tests.length!==selected.length
    ||receipt.status!==(selected.length?'executed':'not-applicable'))fail('Wrong native execution receipt inventory/provenance');
  runs.add(receipt.runId);
  for(let n=0;n<selected.length;n++) {
    const contract=selected[n],result=receipt.tests[n];
    if(result.testFile!==contract.testFile||result.testSha256!==hash(fs.readFileSync(regular(root,contract.testFile)))
      ||phases.has(result.phase?.binding?.phaseId))fail('Wrong, stale or duplicate native test source');
    const validated=validateNativePhase(result.phase,{root,provenance,inputSha256,runId:receipt.runId,contract});
    if(files.includes(contract.testFile))credited.add(contract.testFile);
    for(const file of validated.helpers)credited.add(file);
    phases.add(result.phase.binding.phaseId);
  }
  }
  return credited;
}
