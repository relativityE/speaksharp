import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';

const DEFAULT_CONFIG = Object.freeze({
    targetVersion: '20260812002000',
    targetFile: '20260812002000_webhook_lifecycle_completeness_1282.sql',
    targetSha256: 'e2e77217547100158d4324c29feafaa2d6ecd3462b96add3b0e9002b0d923a13',
    heldVersion: '20260811143000',
    heldFile: '20260811143000_harden_exposed_security_definer_acl.sql',
});

const APPLIED_WEBHOOK_PREREQUISITE = '20260812002000';

// Reviewed absence prerequisite, NOT an apply target. Retirement ships without
// the independently held completion-billing successor; never hide an applied row.
const RETIREMENT_WITHHELD_BILLING = Object.freeze({
    version: '20261027192550',
    file: '20261027192550_account_completion_billing_settlement.sql',
    sha256: '398aa50b8db168acc0cee68a11a433b40bd3101af03e3051dcdc2c87b2bef45d',
    mustRemainPending: true,
});

// Reviewed absence prerequisite for every earlier target: the #1829 refund follow-up ships after all of them
// (STRIPE_REFUND_FOLLOWUPS_MIGRATION below is its own apply target), so applying any of them must leave it pending.
const ABANDONMENT_WITHHELD_REFUND = Object.freeze({
    version: '20261112130000',
    file: '20261112130000_stripe_refund_followups.sql',
    sha256: '47fce28446a1e8f56c27dd10a6bb92e803a5907db0fd9d7fa67cbf11f9701fe8',
    mustRemainPending: true,
});

// Reviewed absence prerequisite for the coaching-chain targets, NOT an apply target: the #1643 single-use completion
// qualification (#2005) depends on the withheld completion-billing settlement (129), so exact coaching application must
// leave it pending. A changed file or an applied row refuses.
const COMPLETION_QUALIFICATION_WITHHELD = Object.freeze({
    version: '20261128220000',
    file: '20261128220000_account_completion_qualification_single_use.sql',
    sha256: 'bdedf4d20fa526c5c9db9b2887f0b29b7df37746d855d309a669d7764fbf0ebc',
    mustRemainPending: true,
});

export const ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION = Object.freeze({
    version: COMPLETION_QUALIFICATION_WITHHELD.version,
    file: COMPLETION_QUALIFICATION_WITHHELD.file,
    sha256: COMPLETION_QUALIFICATION_WITHHELD.sha256,
    classification: 'staged',
});

export const ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION = Object.freeze({
    version: '20261129233000',
    file: '20261129233000_account_closure_terminal_email_minimization.sql',
    sha256: 'cf795d22b37683b089d58a78269aab532d9d534fb2775d079ed6e4934e87c2dd',
    classification: 'staged',
});

export const COACHING_READINESS_MIGRATION = Object.freeze({
    version: '20261126005433',
    file: '20261126005433_coaching_model_readiness.sql',
    sha256: 'fa07703cef9764d346621e6a2a2543606a1e3eb5b24fa1e1265bd0f24e243079',
    classification: 'staged',
});

export const COACHING_CHECKS_MIGRATION = Object.freeze({
    version: '20261127144500', file: '20261127144500_coaching_model_selection_checks.sql',
    sha256: '8698f1aee329f0c64b7342f8b72dd0cf5cb0514684ab90f96f634a0f3e43320d', classification: 'staged',
});

// Focus Points partial coverage: additive and independent of billing and coaching (one optional column + the unguarded
// finalize body). Like the coaching migrations, it never requires or hides the withheld billing/refund migrations.
export const FOCUS_PARTIAL_MIGRATION = Object.freeze({
    version: '20261127210000', file: '20261127210000_objective_evidence_partial_coverage.sql',
    sha256: 'ebd84ec68178edc8ece0e91cd5040411c10fe91f5de504e371b4891ae077f33c', classification: 'staged',
});

// PO 2026-11-29 (Claude path): the synthetic-run review evidence table (#2015) and the Claude provider / run-scoped pin /
// one-time grant (#2018). Both additive and service-role-scoped, independent of billing, after Focus partial coverage on the
// production ledger in this order.
export const REVIEW_EVIDENCE_MIGRATION = Object.freeze({
    version: '20261129190000', file: '20261129190000_coaching_review_evidence.sql',
    sha256: '1f213b62440c9124e9a5a99b703bf77b9cd4ed47a16874678a6327029ed3e0c7', classification: 'staged',
});
export const CLAUDE_PROVIDER_MIGRATION = Object.freeze({
    version: '20261129230000', file: '20261129230000_claude_provider.sql',
    sha256: '2b74870c09a38bbc9235f4da37b1612d5da081815fb5ade813da47bb29a30f49', classification: 'staged',
});
// PO 2026-12-04 (coaching fallback, Auto mode only): the Gemini -> Claude coaching fallback's override, ranking, monthly
// Claude cap and spend ledger. Additive and service-role-scoped, independent of billing and of the account/privacy rollout;
// it requires the Claude provider (and so the whole chain) and leaves the qualification and retention entries in whatever
// state the ledger holds, so either order with the privacy rollout stays applicable.
export const COACHING_FALLBACK_MIGRATION = Object.freeze({
    version: '20261204120000', file: '20261204120000_coaching_fallback.sql',
    sha256: 'ce0b43dd37b1da0e0ea303f9ffd581239ecdb70d76f2d97aa8e71c5c011dc7ed', classification: 'staged',
});
// #1900 / J1.e (PO 2026-12-05): the one take admitted while the trial was live finishes and saves after expiry, and coaching
// persistence checks product access at the wall clock inside its own transaction. Replaces update_user_usage,
// complete_session_v2 (re-pinning its retention pin) and the #1835 coaching persist wrapper, and adds two owner-only helpers.
// Allowlisted after the coaching fallback, in Production-ledger order: it requires the whole coaching chain before it (Production
// holds it) and, like the fallback, leaves billing 129 and the privacy entries in whatever state the ledger holds.
export const TAKE_CROSSES_EXPIRY_MIGRATION = Object.freeze({
    version: '20261205030000', file: '20261205030000_take_crosses_trial_expiry_1900.sql',
    sha256: '33d633d56cf1372dea7b0626ecfd5872e656c84994f22bcaffcc5b54e286b75a', classification: 'staged',
});
// #2079 (follows #1900): Stop's at-cap save keeps the take's lease, so the one take admitted in trial still saves after expiry
// when its first save is the at-cap create. Replaces only create_session_and_update_usage (re-pinning its retention pin).
// Allowlisted directly after #1900, which it requires: the admission it relies on is #1900's.
export const AT_CAP_LEASE_MIGRATION = Object.freeze({
    version: '20261205160000', file: '20261205160000_at_cap_save_keeps_take_lease_2079.sql',
    sha256: '10496d376cbdd3fd6308235486eaebea45f058749a28aeaae226d1d28f5909c3', classification: 'staged',
});
// #2090 (follows #2079): an at-cap take's own completed 600 s save completes its row once, so Stop reports the save and Retry
// Save stays idempotent. Replaces only complete_session_v2 (re-pinning its retention pin). Allowlisted directly after #2079,
// which it requires, on the same terms as #2079 and #1900.
export const AT_CAP_FIRST_COMPLETION_MIGRATION = Object.freeze({
    version: '20261207140000', file: '20261207140000_at_cap_first_completion_2090.sql',
    sha256: '422014738271e9663329d1b55374ebf30c0e2f373153b8bea1048a67a116089e', classification: 'staged',
});
// The independent coaching chain, in production-ledger order: each requires its predecessors, never billing.
export const COACHING_CHAIN = Object.freeze([COACHING_READINESS_MIGRATION, COACHING_CHECKS_MIGRATION, FOCUS_PARTIAL_MIGRATION,
    REVIEW_EVIDENCE_MIGRATION, CLAUDE_PROVIDER_MIGRATION, COACHING_FALLBACK_MIGRATION]);

export const STRICT_APP_INSTANCE_MIGRATION = Object.freeze({
    version: '20261203180000',
    file: '20261203180000_strict_app_instance.sql',
    sha256: 'df952050eb596337568fea8876516696a9286b11c1cd4148e31da6d7eabe1f55',
    classification: 'staged',
});

// J5.c (Sam, Dec 8; PO Dec 7 22:59Z): a take whose tab closed mid-recording is recovered once, from a content-free
// checkpoint, into History as interrupted; its checkpoint expires through an owner-only Supabase Cron job even if the person
// never returns. Additive: three sessions columns, two client RPCs, private helpers, three triggers and one cron job. It requires
// the one-instance fence (#2062, its recovery rule under enforcement ON), #1900, #2079 and #2090 (complete_session_v2, which
// saves the take) and the coaching chain before them, all as Production holds them, and leaves billing 129 and the privacy
// entries in whatever state the ledger holds. pg_cron must be installed first: without it the expiry job is not registered.
export const CLOSED_TAB_CHECKPOINT_MIGRATION = Object.freeze({
    version: '20261208010000',
    file: '20261208010000_closed_tab_take_checkpoint_j5c.sql',
    sha256: '05f4964835afa6b76d36fd5a5a8b00d59396cf718fc42f3b0f7dc0ce59d2937b',
    classification: 'staged',
});

// Read-only observer of the existing runtime prerequisites; it is never itself a prerequisite.
export const CANARY_READINESS_OBSERVER_MIGRATION = Object.freeze({
    version: '20261209023000',
    file: '20261209023000_canary_runtime_readiness_v1.sql',
    sha256: '95454759b7533d81f58eb0eee38e280b0d193996d8b75a4b0536450910f84965',
    classification: 'staged',
    runtimeReadinessObserver: true,
});

// J6 (nightly 49570277411): the pagehide release and the atomic same-tab handoff for the strict one-instance slot. Additive:
// one nullable column and two client RPCs. Like J5.c it requires the one-instance fence (#2062) and everything J5.c requires,
// and J5.c itself, plus the canary observer allowlisted before it (Production holds all of them); it leaves billing 129 and the
// privacy entries as the ledger holds them. It postdates the observer's fixed contract, so the observer never requires it.
export const APP_INSTANCE_RELOAD_HANDOFF_MIGRATION = Object.freeze({
    version: '20261215170000',
    file: '20261215170000_app_instance_reload_grace_j6.sql',
    sha256: '7e92565cf58bd57195e2edfb932b0749c3d7bb05f22e5828c2c9425989b123a9',
    classification: 'staged',
    afterRuntimeReadinessContract: true,
});

// J7.c recovery (nightly 49809044924): open_rwt_feedback_fence_v1 takes FOR KEY SHARE on its exact Auth owner row before it
// inserts, so a fence can no longer be committed for an account deleted concurrently (rwt_feedback_fences has no FK to Auth).
// One CREATE OR REPLACE of an existing service-role-only function; grants unchanged. Placed and gated exactly like J6.
export const FEEDBACK_FENCE_OPEN_LOCK_MIGRATION = Object.freeze({
    version: '20261216190000',
    file: '20261216190000_feedback_fence_open_owner_lock.sql',
    sha256: 'f4f49cbc039a339cae5767b8169a5eb953eab2c1b2bf915be95b158a77ed7567',
    classification: 'staged',
    afterRuntimeReadinessContract: true,
});

// J7.c recovery (nightly 49809044924): one pinned run-owned target fenced and removed in one transaction under the product's
// locks, with a durable receipt; service-role-only functions and one RLS-closed table. Placed and gated exactly like J6.
export const RUN_OWNED_START_RECOVERY_MIGRATION = Object.freeze({
    version: '20261217013000',
    file: '20261217013000_run_owned_interrupted_start_recovery.sql',
    sha256: '01b78ee4b3618bc4f486ba88f8a49553ba899de1e7d8610b198e6366b43cd071',
    classification: 'staged',
    afterRuntimeReadinessContract: true,
});

// The one J7.c recovery-pin repair: one service-role-only function that replaces the wrong pin of that target once, by checked
// compare-and-set (the selected account and its original claim in the J7.c job window). Placed and gated exactly like J6.
export const RUN_OWNED_START_RECOVERY_REPIN_MIGRATION = Object.freeze({
    version: '20261217140000',
    file: '20261217140000_repin_run_owned_start_recovery_j7c.sql',
    sha256: 'f0ab32bb50726e3a2b38af3722cac729f226cd515c5afd9377795da6cb6eed7c',
    classification: 'staged',
    afterRuntimeReadinessContract: true,
});

// The J7.c repair's lint forward fix: the same function, byte-identical except an explicit ::timestamptz on its two window
// literals (20261217140000 applied and passed its postflight but failed the lint gate on two 42804 warnings). Same terms.
export const RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION = Object.freeze({
    version: '20261217180000',
    file: '20261217180000_repin_j7c_typed_window_constants.sql',
    sha256: '045c63ca154b66a0197e46b9a4007286a1ac8283f50e0cb2707d8ef211ffb360',
    classification: 'staged',
    afterRuntimeReadinessContract: true,
});

// Observer refresh after the five product migrations. The observer is not a product prerequisite.
export const CANARY_READINESS_REFRESH_MIGRATION = Object.freeze({
    version: '20261219020000',
    file: '20261219020000_refresh_canary_runtime_readiness.sql',
    sha256: 'c3fa6352e66aa6927677ec8a19ae488c85fc338ef4830c828af9cbb6dc4aabb0',
    classification: 'staged',
    runtimeReadinessObserver: true,
    afterRuntimeReadinessContract: true,
});

// Exact, owner-pinned J1.e recovery. Installing the function and target never performs the deletion.
export const J1E_COMPLETED_TAKE_RECOVERY_MIGRATION = Object.freeze({
    version: '20261219210000', file: '20261219210000_recover_j1e_completed_take.sql', sha256: '9ececcf794217003265bf1391567c3fe97ed42a31eb107351ebc8c16971abacb',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// A refused save leaves no obligation, and the J1.e recovery accepts the one it left. It corrects J1E_COMPLETED_TAKE_RECOVERY_MIGRATION, which is
// therefore never applied alone: one dispatch applies exactly that file and then this one.
export const REFUSED_SAVE_MIGRATION = Object.freeze({
    version: '20261219235500', file: '20261219235500_refused_save_leaves_no_obligation.sql', sha256: 'd322abc9f07ce00bb4c31a397125a585b774a80b8c02e563af447ddd75b9814c',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
    appliesAfterInSameDispatch: J1E_COMPLETED_TAKE_RECOVERY_MIGRATION,
});

// Never-billed account deletion (PO 12-22, build scope). Schema and functions only: applying it switches nothing on, and its own
// guard refuses unless completion is disabled with no live qualification grant. It replaces three account-completion functions
// installed by the qualification migration, so it requires that migration (and the retention entry allowlisted with it) applied.
export const NEVER_BILLED_DELETION_MIGRATION = Object.freeze({
    version: '20261222160000', file: '20261222160000_account_completion_never_billed_activation.sql', sha256: 'bc2aa9a41f61fc8e0a040256607bca0e5b1f0c4ed472a8bcc29f991853993222',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true, requiresPrivacyRollout: true,
});

// Deletion admission (PO 12-22, build scope): a new deletion request needs live general completion for the worker's own scope and a
// never-billed account. It replaces the two pending-request entry points installed by the pending-checkout migration and reads the
// never-billed migration's helpers, so it requires that migration applied, on the same terms. Applying it switches nothing on.
export const DELETION_ADMISSION_MIGRATION = Object.freeze({
    version: '20261223020000', file: '20261223020000_account_closure_admission_requires_live_completion.sql', sha256: 'd3bef31edabbffd5f16ff72cbd1b2132236a7372283f7735442db72005023dfb',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true, requiresPrivacyRollout: true,
});

// #29: independent weekly-only goal grant. The SQL itself verifies exact owner/access RLS and the prior ACL.
// It never depends on activation, deletion, coaching, or unrelated pending migrations.
export const GOAL_SYNC_MIGRATION = Object.freeze({
    version: '20261224025117', file: '20261224025117_goal_sync_weekly_column_grant_29.sql', sha256: 'd26ec1a88663819b563188a098ce0d3b1ac5e5124f492357bf2acd1a7a90b290',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// #2079: independent missing-row recovery, never applies an unrelated migration.
export const TRIAL_RETRY_SAVE_MIGRATION = Object.freeze({
    version: '20261224154000', file: '20261224154000_trial_retry_save_same_admission_2079.sql',
    sha256: '600eed6af17c8336860079a987c13de43f92c61b8cc39e6b4dc62682d0f1d725',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// Second review 12-24: one coaching generation per take. Replaces the coaching admission only, after checking its exact
// predecessor body, so it depends on that one migration and leaves every other known row in its ledger state.
export const ONE_COACHING_GENERATION_MIGRATION = Object.freeze({
    version: '20261224230000', file: '20261224230000_one_coaching_generation_per_take.sql',
    sha256: 'a1aced43e977b83ca4bc0643b11b65cfc47bc0b2c8de2ea62227bd1253f9f406',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// CR-3: the daily coaching allowance reports the UTC day it charged. Replaces only the counting function behind the product-access
// wrapper, after checking its exact predecessor body, so it depends on the migration that made that wrapper and nothing else.
export const COACHING_CHARGED_DAY_MIGRATION = Object.freeze({
    version: '20261225100000', file: '20261225100000_coaching_quota_charged_day.sql',
    sha256: '0feb78e884c99bf49f822e474d6d37d0bde15659409e84584b517b203d4eaf96',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// Focus Points: each saved point records which check decided it. Adds one optional field and replaces only the finalize body behind the
// product-access wrapper, after checking its exact predecessor, so it depends on the migration that wrote that body and nothing else.
export const FOCUS_DECIDED_BY_MIGRATION = Object.freeze({
    version: '20261225140000', file: '20261225140000_focus_point_decided_by.sql',
    sha256: 'c5d4e537d144fc98f863b2fd8ac246855f029f70c464a615af716b1a3bd56ac5',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// Open Mic transcript points: one new content-free sessions column with its write guard, and one service-only function that saves it. It
// replaces nothing. It reads the privacy choices, so it depends on the migration that made that table and nothing else.
export const TRANSCRIPT_POINTS_MIGRATION = Object.freeze({
    version: '20261227180000', file: '20261227180000_transcript_points.sql',
    sha256: '92bcc97fcdf7f6b853de67d52947c4fefbec21d551d69be65f03bc4a9ed99b9d',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// Share Feedback's optional reply address: one nullable, checked column, cleared by the report's own trigger when the account link goes. It
// replaces only that trigger's function, so it depends on the feedback fence, the last migration to touch that table, and nothing else.
export const FEEDBACK_REPLY_EMAIL_MIGRATION = Object.freeze({
    version: '20261227181000', file: '20261227181000_feedback_reply_email.sql',
    sha256: '194a1eccdad7bbb0ddd53d7ee9c925ea4e73635e3172aa89965df0b3956fa89d',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// Account deletion for paying customers (PO choice B, 12-27). It replaces the never-billed rule, the drain counters and the activation
// proposal those two migrations installed, so it requires both of them applied. Applying it switches nothing on.
export const PAID_ACCOUNT_DELETION_MIGRATION = Object.freeze({
    version: '20261227190000', file: '20261227190000_account_deletion_for_paying_customers.sql',
    sha256: 'b60febd88c5d0444f9022db1e81e6d9ab32c5e3f935e4729bcfe92f29292fc6a',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true, requiresPrivacyRollout: true,
});

// The refund follow-up signal (#1829), held until now. The webhook refuses to acknowledge an uncertain refund it cannot record here, so
// this is required before LIVE payments. It is the last of this release's updates: it requires the four before it, and every one of them
// still requires it pending, so the order holds from both sides. It creates one table and two functions and replaces nothing.
export const STRIPE_REFUND_FOLLOWUPS_MIGRATION = Object.freeze({
    version: ABANDONMENT_WITHHELD_REFUND.version, file: ABANDONMENT_WITHHELD_REFUND.file, sha256: ABANDONMENT_WITHHELD_REFUND.sha256,
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// Reconcile service-only ACLs on a fully qualified current baseline; no function bodies or data change.
export const SERVICE_ONLY_RPC_GRANTS_MIGRATION = Object.freeze({
    version: '20261229210000', file: '20261229210000_service_only_rpc_grants.sql',
    sha256: '92354449dbf302324438a789f46e1918f7b140ef59c4b59d71d4c30316100f5c',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// A finished zero filler count is Progress evidence (#1472): replaces only the evaluation function and its retention pin; stored evaluations
// stay as they are. It is the newest update, so it requires the whole reviewed baseline before it.
export const FINISHED_ZERO_FILLER_MIGRATION = Object.freeze({
    version: '20261231140000', file: '20261231140000_finished_zero_filler_count_is_evidence_1472.sql',
    sha256: '6f99d68eab4db567b35ce1bb21ba1cbd4a08b0c651eb963f6554248b33305f7f',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// The daily coaching charge belongs to the admitted operation (nightly J3.a, Dec 31): one new column and one new function; the existing charge
// is unchanged, so the older coaching service keeps working. It is the newest update, so it requires the whole reviewed baseline before it.
export const COACHING_CHARGE_ONCE_MIGRATION = Object.freeze({
    version: '20261231213500', file: '20261231213500_coaching_charge_once_per_operation.sql',
    sha256: '56e82ef407f1623e6e69a7e7399ec03fca4ea63bc1955010ef8480d4cebec977',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// The all-session average pace uses only saved paces measured one way (criterion 6): one existing function body, same arguments, same result
// plus one key, so an older app keeps working. It is the newest update, so it requires the whole reviewed baseline before it.
export const ONE_PACE_METHOD_MIGRATION = Object.freeze({
    version: '20270102140000', file: '20270102140000_analytics_summary_one_pace_method.sql',
    sha256: 'ad868fbde1fb4a669c68c879577c62ca72546e3b3fccd79cc8e252045cc17789',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

// One session's saved transcript can be removed by its owner (criterion 20): one new function, and no existing object changes, so an older app
// keeps working. It is the newest update, so it requires the whole reviewed baseline before it.
export const REMOVE_SAVED_TRANSCRIPT_MIGRATION = Object.freeze({
    version: '20270102150000', file: '20270102150000_remove_saved_transcript.sql',
    sha256: '3e25faf5b7a6741a26da7752f0c07f9ffa551f1684abd16470652f4d05230dd9',
    classification: 'staged', afterRuntimeReadinessContract: true, outsideCanaryPrerequisites: true,
});

export const EXACT_MIGRATION_ALLOWLIST = Object.freeze([
    Object.freeze({
        version: '20260811143000',
        file: '20260811143000_harden_exposed_security_definer_acl.sql',
        sha256: 'fd5eaa15dc27f66aa488da76a48bd00e3f1156a2759a3355609f1fa6eef79d2f',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20260812030000',
        file: '20260812030000_progress_cohort_mode_separation_1265.sql',
        sha256: 'deeb6845ff26a1bafbfdb3751727eea723625a00ff29d4829618e4b58106f5fa',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20260812039500',
        file: '20260812039500_webhook_duplicate_snapshot_convergence_1282.sql',
        sha256: '149bc20af04573c4ee48d1f9bf272a824e47b7d6b6c4d3582c10bfb2bedd7045',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20260812040000',
        file: '20260812040000_thirty_day_trial_lifecycle_1282.sql',
        sha256: '4377bcb2f899e106e977ed49baffc9eae77cec0bdec1e2167e003bad260c70ef',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20260812041000',
        file: '20260812041000_trial_expiry_fail_closed_1282.sql',
        sha256: '695a9384b33f564c4318360daceb5b7d06a6eb6da96d1e7feedb3256fc647753',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20260812041500',
        file: '20260812041500_flawless_launch_runtime_convergence_1290.sql',
        sha256: '0e717335be6cb59265754e513fc6b6934cfc1eabba6ff6d2127ec9564771122b',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20260812041600',
        file: '20260812041600_trial_commercial_grant_on_conflict_1294.sql',
        sha256: '76188035d2b050aa4bcd4cf4753fa86d1cc030a12f371f05c9c143378beff030',
        classification: 'staged',
    }),
    Object.freeze({
        // #1314 MVP remediation. Its version (20260819...) is chronologically LATER than the held
        // commercial-activation entry below, but it must apply OPERATIONALLY BEFORE activation. The array
        // encodes operational prerequisite order, not version chronology (see validateExactMigrationAllowlist).
        version: '20260819120000',
        file: '20260819120000_complete_session_v2_atomic_retention_1314.sql',
        // Replay-only ACL correction supersedes source SHA b70efd30a0ee0f5806ef9484f5c9eb3ca889d4122eaf4773d22f47486d9c7584.
        // The historical applied/approved identity is preserved above, not rewritten in a remote ledger.
        // A new source pin changes the exact authorization phrase; it never permits reapplication.
        sha256: 'da6392389dc74ab1d7cf06ca9326a089d565eff497745473ab61379d7dd5c41e',
        classification: 'staged',
    }),
    Object.freeze({
        // #1306 Stage B — retire the legacy complete_session (v1) overloads. Source merged at 8f770766.
        //
        // Placed BEFORE the held commercial-activation entry because that entry must remain last, and
        // because Stage B is an MVP prerequisite rather than an activation step. Its version
        // (20260829...) is chronologically later than the activation entry's (20260812...), which the
        // allowlist explicitly permits: the array encodes operational prerequisite order, not chronology.
        version: '20260829120000',
        file: '20260829120000_retire_complete_session_v1_1306.sql',
        sha256: 'db760dad491ea52330cf3e99dd7e9ea78d6277c1e4ef9d8b29d51d7168f23ee9',
        classification: 'staged',
    }),
    Object.freeze({
        // #1416 — Share Feedback storage contract. Placed BEFORE the held commercial-activation entry,
        // which must remain last. Like #1306 its version is chronologically later than that entry's
        // (20260812...), which the allowlist explicitly permits: this array encodes operational
        // prerequisite order, not chronology. The frontend Share Feedback change cannot merge or deploy
        // ahead of this schema, because the redesigned form's ON CONFLICT delivery has nowhere to land
        // without the unconditional unique index this migration creates.
        version: '20260904150000',
        file: '20260904150000_share_feedback_redesign.sql',
        sha256: '024a5424770e60000dd58a2bb05f1b0ab28901bb56f407230959eb961e6d49e6',
        classification: 'staged',
    }),
    Object.freeze({
        // #1432 — server-owned, content-free AI suggestion receipt. Merged (1b311f928) but PENDING in Production
        // (read-only preflight 35919387314, 2026-09-23). Allowlisted so it can be applied EXACTLY, in the ordered queue
        // #1432 → #1469 → #1476; allowlisting is not authorization — the PO dispatches it with its derived phrase.
        version: '20260910193000',
        file: '20260910193000_ai_suggestion_authority_receipt.sql',
        sha256: '85bbae6d2b3e69921b1b8419c8de9d6ce0d0f0dddfd7632bb9d04d30a3d49701',
        classification: 'staged',
    }),
    Object.freeze({
        // #1469 (RWT-05) — Focus Points eligibility reads the server-owned attribution authority. Merged (734d045ad),
        // PENDING in Production (same read). Second in the ordered queue; separately authorized.
        version: '20260914214307',
        file: '20260914214307_objective_eligibility_reads_attribution_authority.sql',
        sha256: 'bdef62768ac61a3c10cac141aa80bcd248cd5ad9f24b0d96cf573cc1b6321e7c',
        classification: 'staged',
    }),
    Object.freeze({
        // #1476 — one account, one authorized STT engine (account lease fence, permanent displacement, save-only
        // Retry Save, server Progress obligations, bounded old-client Progress guard). Third in the ordered queue
        // #1432 → #1469 → #1476, placed BEFORE the held commercial-activation entry, which must remain last; like #1306/#1416 its version is chronologically later,
        // which this array permits (it encodes operational prerequisite order). Allowlisting is implementation, not
        // authorization: applying it still needs the PO's exact dispatch with the derived phrase.
        version: '20260923120000',
        file: '20260923120000_one_active_engine_per_account_1476.sql',
        sha256: '94c92e280285816287de54e48e6ec393b16fe0fe54126b7ca5a3b964015b3e5f',
        classification: 'staged',
    }),
    Object.freeze({
        // #1471 / PR #1521 — Progress evaluation reads the current filler evidence and never writes NULL clarity evidence.
        // Applied AFTER #1476 (its evaluator settles the per-session obligations #1476 lists), still before the held
        // commercial-activation entry. Allowlisting is implementation, not authorization: applying it needs the PO's exact
        // dispatch with the derived phrase.
        version: '20260924150000',
        file: '20260924150000_progress_evaluation_filler_counts_authority_1471.sql',
        sha256: 'd080925041c90fd909ce926a76a2fb2c54dd93d037467b88aa43026205c4c921',
        classification: 'staged',
    }),
    Object.freeze({
        // #1258 — the durable session product marker (PO-authorized design, PM-accepted 2026-09-26). Applied AFTER #1471,
        // before the held commercial-activation entry, and BEFORE any client that reads `sessions.product` ships.
        // Allowlisting is implementation, not authorization: applying it needs the PO's exact dispatch with the phrase.
        version: '20260926190000',
        file: '20260926190000_session_product_marker_1258.sql',
        sha256: 'b576f0d888fde0217911f9022c2dad4710e2314a6cb963344c6cfa8e11da101f',
        classification: 'staged',
    }),
    Object.freeze({
        // Focus Points is included in the active 30-day trial (PO 2026-09-28; PM 5869975833). has_objective_capability()
        // gains the canonical #1282 active-trial branch. Applied AFTER #1258, before the held commercial-activation entry.
        // Its pre-apply gate refuses to replace any body other than the reviewed 20260809000000 definition; its postflight
        // proves the reviewed definition and ACL are deployed. Allowlisting is implementation, not authorization: applying
        // it needs the PO's exact dispatch with the derived phrase.
        version: '20260928120000',
        file: '20260928120000_focus_points_trial_capability.sql',
        sha256: 'c96f5a67027c184a904578f7e4e7d3166a26253faa70e149d7347939c6495350',
        classification: 'staged',
    }),
    Object.freeze({
        // #1258 P0 — returning users' later saves failed with 42501: the retention expiry set the superuser-only
        // `session_replication_role`. This replaces that with an owner-only, per-transaction grant the derivation trigger
        // honours. Applied AFTER the trial capability, before the held commercial-activation entry. Its pre-apply gate
        // refuses to replace any body other than the reviewed 20260908120000/20260801000000 pair; its postflight proves the
        // reviewed bodies, ACLs and the closed grants table. Allowlisting is implementation, not authorization: applying it
        // needs the PO's exact dispatch with the derived phrase.
        version: '20261013120000',
        file: '20261013120000_retention_expiry_without_superuser_1258.sql',
        sha256: 'a00a578f0d474bf319b05cf9dc6f64a205bb366959dbb8ee033db75880477adb',
        classification: 'staged',
    }),
    Object.freeze({
        // #1258 P0 follow-up — 20261013120000's apply (run 38428832342) deployed the reviewed definitions but failed the
        // lint-delta gate on one plpgsql_check 42804 warning (untyped empty-array literal). This types the two literals.
        // Applied AFTER 20261013120000, before the held commercial-activation entry. Its pre-apply gate refuses anything
        // but the deployed 20261013120000 bodies; its postflight proves the typed expiry and unchanged ACLs/grants table.
        // Allowlisting is implementation, not authorization: applying it needs the PO's exact dispatch with the phrase.
        version: '20261013140000',
        file: '20261013140000_retention_expiry_typed_empty_array_1258.sql',
        sha256: 'a0116bf92e81f0a87c7bbc2528f6cc60c78b2f32a55253fcf49bbadc5eb4c6b1',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20261013180000',
        // Disabled deletion schema only. Apply needs its exact PO phrase and
        // mandatory schema postflight; allowlisting never authorizes activation.
        file: '20261013180000_account_closure_tokens.sql',
        sha256: '8647483f6ed72d99246c84cb2d07571c34c7a5393268f8acd505edf267b03688',
        classification: 'staged',
    }),
    Object.freeze({
        // Persistence only. The already-applied closure schema is required;
        // neither registration nor this exact apply authorizes activation.
        version: '20261016090000',
        file: '20261016090000_account_closure_drain_persistence.sql',
        sha256: 'd8a5b1d153890167869b2e7d366fb1ae3dd1272a67cd26f3980e6d2cd5233145',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20261016180000',
        file: '20261016180000_account_closure_drain_enforcement.sql',
        sha256: '2613a3921d084d008d18e94834c59d0764c108b38385afbcb280cd01760bdce1',
        classification: 'staged',
    }),
    Object.freeze({
        // Checkout rejection recovery prerequisite; separately authorized exact
        // apply/postflight BEFORE the corrected checkout Edge release.
        version: '20261017200000',
        file: '20261017200000_checkout_rejection_recovery.sql',
        sha256: '3f53ad3408a35af5cea6baac456e3b34ba433c7bd37d2c238e345df53fc05f6c',
        classification: 'staged',
    }),
    Object.freeze({
        // T2 source pin only; exact dispatch and target catalog proof remain mandatory.
        version: '20261018090000',
        file: '20261018090000_analytics_summary_observed_filler_rate_1472.sql',
        sha256: '72299dacc4bf2986b7d7e37299608de64fada0e4e70ba22aba4cee6d058d519f',
        classification: 'staged',
    }),
    Object.freeze({
        // T2 source pin only; exact dispatch and target catalog proof remain mandatory.
        version: '20261018170000',
        file: '20261018170000_account_closure_pending_checkout.sql',
        sha256: '68eab9724083189f28eb7c048f259a80cedb9b3280801ee5f7b762c972f8dd19',
        classification: 'staged',
    }),
    Object.freeze({
        // T2 source pin only; exact dispatch and target catalog proof remain mandatory.
        version: '20261019010000',
        file: '20261019010000_heartbeat_session_cap_keeps_take_open_1593.sql',
        sha256: 'df02b867f5a4f29ee207a8b4359a82bb3b27abefd9eabe2eb5cd9960b4f0fb45',
        classification: 'staged',
    }),
    Object.freeze({
        // T2 source pin only; exact dispatch and target catalog proof remain mandatory.
        version: '20261019055102',
        file: '20261019055102_account_pending_recording_admission_1643.sql',
        sha256: 'e1f0534de3ca9b8ce9af291903064a6cf7c9c220db3354ab851a21eb31bd8ac4',
        classification: 'staged',
    }),
    Object.freeze({
        // T2 source pin only; exact dispatch and target catalog proof remain mandatory.
        version: '20261019202856',
        file: '20261019202856_account_coaching_admission_1643.sql',
        sha256: 'f4acb882ce9a5d259b02b349461667c0d6c7a1b6b2d6548f59599e44e53b812e',
        classification: 'staged',
    }),
    Object.freeze({
        // T2 source pin only; exact dispatch and target catalog proof remain mandatory.
        version: '20261020230653',
        file: '20261020230653_account_pending_completion_journal_1643.sql',
        sha256: '76bffe1f7dc15efe487cd33faffbfd8d1b6c654a7b09508d427e53b4b88d83cf',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20261024083000',
        file: '20261024083000_account_coaching_unknown_fence_1643.sql',
        sha256: '29548e27a0b33a303ff093569097367b1227251faff7e7df77af392cfa4b0d14',
        classification: 'staged',
    }),
    Object.freeze({
        version: '20261025021046',
        file: '20261025021046_content_free_retention_evidence.sql',
        sha256: '37af792f8abeeb0e073e229ec25cd294a20050058632f793c4635ba3af37f47d',
        classification: 'staged',
    }),
    Object.freeze({
        // Schema must precede the matching account-closure/coaching Edge release.
        // Source registration is not authorization; exact apply and catalog proof remain mandatory.
        version: '20261110173548',
        file: '20261110173548_account_coaching_local_retirement.sql',
        sha256: 'cc3ee4369dec74d2926557128a06265fb3019077b018cdc5dc848f055a6f8e04',
        classification: 'staged',
    }),
    Object.freeze({
        // #1831: settle a Start that never recorded. Must follow the local retirement; the completion-billing
        // successor and the #1829 refund follow-up stay pending. Exact apply and catalog proof remain mandatory.
        version: '20261112133000',
        file: '20261112133000_recording_start_abandonment_1643.sql',
        sha256: '37bbfd561ef825cae92fa6787adc87f786a97a6c219fc1941572a6dd714e158e',
        classification: 'staged',
    }),
    Object.freeze({
        // #1811: the AHT-02/07/08 transactional feedback fence on user_issue_reports. Must follow the start abandonment;
        // the completion-billing successor and the #1829 refund follow-up stay pending. Exact apply and catalog proof
        // remain mandatory. No application caller: only the service role reaches its RPCs.
        version: '20261114100000',
        file: '20261114100000_rwt_feedback_fence_1811.sql',
        sha256: '9aa48a5642765beb1c36f305ed62482bca67928d97bd5c1efeb1296e0c79176c',
        classification: 'staged',
    }),
    Object.freeze({
        // #1863: the unpaid-expiry payment wall (product access on reads and product RPCs). Release order v2 (Sam, 18 Nov): after the
        // new Edge, before #1835. The completion-billing successor and the #1829 refund follow-up stay pending. Exact apply and catalog
        // proof remain mandatory.
        version: '20261114170000',
        file: '20261114170000_payment_wall_product_access_1863.sql',
        sha256: '407a49072c928ed52015d5d696791e4506a25468f9a71098db418b1f18cf3f59',
        classification: 'staged',
    }),
    Object.freeze({
        // #1835: practice privacy choices (transcript save and AI coaching opt-in) and the consent-bound coaching persist. Must follow
        // the payment wall; the same two holds stay pending. Exact apply and catalog proof remain mandatory.
        version: '20261117105700',
        file: '20261117105700_practice_privacy_choices_1835.sql',
        sha256: '8e21fe2237c70c75fcaeee8cb74e17b679ab187f6936b9ccd5c311c51dedf9b7',
        classification: 'staged',
    }),
    Object.freeze({
        // #1827 outcome 4 D2: the original take's coaching tip kept with its repeat (attempt columns, private helpers, attempt
        // and session triggers), copied only while the owner's #1835 choice allows AI coaching. Must follow #1835; the same
        // two holds stay pending. Exact apply and catalog proof remain mandatory.
        version: '20261119120000',
        file: '20261119120000_repeat_practised_tip.sql',
        sha256: '199f8593445e477cf84397e47cb9234cf3063c0a22a6b812ef9a7e8fb053f3f4',
        classification: 'staged',
    }),
    Object.freeze({
        // #1906: the exact deleted-account save-journal cleanup, after repeat-tip and with both existing holds.
        version: '20261119200000',
        file: '20261119200000_deleted_account_save_journal_cleanup_1643.sql',
        sha256: '48088287571cca34007a42018a67df6ccd702bddcda1579ec85f208daaef834c',
        classification: 'staged',
    }),
    Object.freeze({
        // Migration 129 (#1740 completion billing settlement), after #1906 and with the #1829 refund hold. Its version
        // sorts BEFORE eight already-applied entries above, so it is pushed with --include-all from a workspace whose
        // only pending file is this one (OUT_OF_ORDER_TARGETS); the dry-run gate proves that. Schema-only: completion
        // stays OFF and unbound (its own guard and the completion-settlement postflight both require it).
        version: RETIREMENT_WITHHELD_BILLING.version,
        file: RETIREMENT_WITHHELD_BILLING.file,
        sha256: RETIREMENT_WITHHELD_BILLING.sha256,
        classification: 'staged',
    }),
    COACHING_READINESS_MIGRATION,
    COACHING_CHECKS_MIGRATION,
    FOCUS_PARTIAL_MIGRATION,
    REVIEW_EVIDENCE_MIGRATION,
    CLAUDE_PROVIDER_MIGRATION,
    ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION,
    ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION,
    // After the privacy entries so their required sets stay unchanged; the fallback requires none of them (see below).
    COACHING_FALLBACK_MIGRATION,
    // #1900: after the fallback, requiring the coaching chain and none of the privacy entries (see below).
    TAKE_CROSSES_EXPIRY_MIGRATION,
    // #2079: directly after #1900, requiring it and, like it, the coaching chain and none of the privacy entries.
    AT_CAP_LEASE_MIGRATION,
    // #2090: directly after #2079, requiring it and #1900 and, like them, the coaching chain and none of the privacy entries.
    AT_CAP_FIRST_COMPLETION_MIGRATION,
    // #2055/#2062: after #1900, #2079 and #2090 and independent of all three (neither side requires the other; each leaves the other as it is).
    STRICT_APP_INSTANCE_MIGRATION,
    // J5.c: after #2062, which it requires together with #1900, #2079, #2090 and the coaching chain.
    CLOSED_TAB_CHECKPOINT_MIGRATION,
    CANARY_READINESS_OBSERVER_MIGRATION,
    // J6: after J5.c and the observer; requires J5.c and everything J5.c requires (see resolveExactMigrationConfig).
    APP_INSTANCE_RELOAD_HANDOFF_MIGRATION,
    // J7.c: after J6, on J6's terms (requires J6 and everything J6 requires).
    FEEDBACK_FENCE_OPEN_LOCK_MIGRATION,
    // J7.c recovery: after the fence owner lock, on the same terms (requires it and everything it requires).
    RUN_OWNED_START_RECOVERY_MIGRATION,
    // The one J7.c recovery-pin repair: after the recovery, on the same terms.
    RUN_OWNED_START_RECOVERY_REPIN_MIGRATION,
    // Its lint forward fix: after the repair, on the same terms.
    RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION,
    CANARY_READINESS_REFRESH_MIGRATION,
    J1E_COMPLETED_TAKE_RECOVERY_MIGRATION,
    REFUSED_SAVE_MIGRATION,
    NEVER_BILLED_DELETION_MIGRATION,
    DELETION_ADMISSION_MIGRATION,
    GOAL_SYNC_MIGRATION,
    TRIAL_RETRY_SAVE_MIGRATION,
    ONE_COACHING_GENERATION_MIGRATION,
    COACHING_CHARGED_DAY_MIGRATION,
    FOCUS_DECIDED_BY_MIGRATION,
    TRANSCRIPT_POINTS_MIGRATION,
    FEEDBACK_REPLY_EMAIL_MIGRATION,
    PAID_ACCOUNT_DELETION_MIGRATION,
    STRIPE_REFUND_FOLLOWUPS_MIGRATION,
    SERVICE_ONLY_RPC_GRANTS_MIGRATION,
    FINISHED_ZERO_FILLER_MIGRATION,
    COACHING_CHARGE_ONCE_MIGRATION,
    ONE_PACE_METHOD_MIGRATION,
    REMOVE_SAVED_TRANSCRIPT_MIGRATION,
    Object.freeze({
        version: '20260812042000',
        file: '20260812042000_trial_activation_stamp_1282.sql',
        sha256: '41f10614d396769f49236cb355205e80122a969d1784f803d5b127ab8e5cb181',
        classification: 'commercial-activation',
    }),
]);

/** Targets a dispatch may select: a migration that another one applies first in its own dispatch is never selected alone. */
export const SELECTABLE_MIGRATION_TARGETS = Object.freeze(EXACT_MIGRATION_ALLOWLIST
    .filter(entry => !EXACT_MIGRATION_ALLOWLIST.some(({ appliesAfterInSameDispatch }) => appliesAfterInSameDispatch === entry)));

export function validateExactMigrationAllowlist(entries = EXACT_MIGRATION_ALLOWLIST) {
    if (!Array.isArray(entries) || entries.length === 0) throw new Error('exact migration allowlist is empty');
    const versions = new Set();
    const files = new Set();
    let activationCount = 0;
    entries.forEach((entry, index) => {
        if (!/^\d{14}$/.test(entry.version)) throw new Error('allowlisted migration version must be 14 digits');
        if (!entry.file.startsWith(`${entry.version}_`) || !entry.file.endsWith('.sql')) {
            throw new Error(`allowlisted migration filename/version mismatch: ${entry.file}`);
        }
        if (!/^[0-9a-f]{64}$/.test(entry.sha256)) throw new Error(`allowlisted migration hash is invalid: ${entry.file}`);
        if (!['staged', 'commercial-activation'].includes(entry.classification)) {
            throw new Error(`allowlisted migration classification is invalid: ${entry.file}`);
        }
        // NOTE: entries are ordered by OPERATIONAL PREREQUISITE, not version chronology. #1314 (a later
        // version) deliberately precedes the held commercial-activation entry (an earlier version) because the
        // MVP remediation must apply first. We therefore do NOT require strictly-ascending versions. Uniqueness
        // (below), commercial-activation-last (below), exact hash, exact target and the position-based
        // pending-set are the enforced invariants; version monotonicity is not one of them.
        if (versions.has(entry.version) || files.has(entry.file)) throw new Error('exact migration allowlist contains a duplicate');
        if (entry.classification === 'commercial-activation') {
            activationCount += 1;
            if (index !== entries.length - 1) throw new Error('commercial activation must be the final allowlisted migration');
        }
        versions.add(entry.version);
        files.add(entry.file);
    });
    if (activationCount !== 1) throw new Error('exact migration allowlist must contain one commercial activation target');
    return entries;
}

validateExactMigrationAllowlist();

function parseExcludedMigrations(env) {
    const versions = (env.EXCLUDED_VERSIONS || env.HELD_VERSION || DEFAULT_CONFIG.heldVersion)
        .trim().split(/\s+/).filter(Boolean);
    const files = (env.EXCLUDED_FILES || env.HELD_FILE || DEFAULT_CONFIG.heldFile)
        .trim().split(/\s+/).filter(Boolean);
    if (versions.length === 0 || versions.length !== files.length) {
        throw new Error('excluded migration versions/files must be non-empty, paired lists');
    }
    const migrations = versions.map((version, index) => ({ version, file: files[index] }));
    if (new Set(versions).size !== versions.length || new Set(files).size !== files.length) {
        throw new Error('excluded migration versions/files must be unique');
    }
    return migrations;
}

/** Resolve the workflow-pinned exact-migration contract, retaining the webhook gate as the default. */
// Allowlisted targets whose version sorts before already-applied migrations. `supabase db push` refuses such a file
// without --include-all; the isolated workspace leaves it the ONLY pending file, and the dry-run gate proves that.
// Retention joins them with the coaching fallback (PO 2026-12-04): once 20261204120000 is applied, 20261129233000 sorts before it.
// Deletion admission joins them too: it was held while four later updates (20261224025117 to 20261225140000) were applied. The refund
// follow-up signal sorts before nearly all of them.
export const OUT_OF_ORDER_TARGETS = Object.freeze([RETIREMENT_WITHHELD_BILLING.version, ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION.version,
    ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION.version, STRICT_APP_INSTANCE_MIGRATION.version, DELETION_ADMISSION_MIGRATION.version,
    STRIPE_REFUND_FOLLOWUPS_MIGRATION.version]);

// One exclusion per version: an allowlisted later entry and a reviewed hold can name the same migration (129 is both).
const uniqueExclusions = rows => {
    const seen = new Map();
    for (const row of rows) seen.set(row.version, seen.has(row.version) ? { ...seen.get(row.version), ...row } : row);
    return [...seen.values()];
};

export function resolveExactMigrationConfig(env = process.env) {
    if (env.SELECTED_TARGET_VERSION) {
        const targetIndex = EXACT_MIGRATION_ALLOWLIST.findIndex(({ version }) => version === env.SELECTED_TARGET_VERSION);
        if (targetIndex < 0) throw new Error('selected migration is not in the checked-in allowlist');
        const target = EXACT_MIGRATION_ALLOWLIST[targetIndex];
        const successor = EXACT_MIGRATION_ALLOWLIST.find(entry => entry.appliesAfterInSameDispatch === target);
        if (successor) throw new Error(`migration ${target.version} is retired as a standalone target; select ${successor.version}, which applies both`);
        if (target === GOAL_SYNC_MIGRATION || target === ONE_COACHING_GENERATION_MIGRATION || target === COACHING_CHARGED_DAY_MIGRATION
            || target === FOCUS_DECIDED_BY_MIGRATION || target === TRANSCRIPT_POINTS_MIGRATION
            || target === FEEDBACK_REPLY_EMAIL_MIGRATION) {
            // Exact goal grant depends only on the payment-wall migration that owns the verified goal policies, and the charged day
            // only on that same migration, which made its wrapper; one coaching generation per take depends only on the admission
            // it replaces, and the check that decided each Focus point only on the partial-coverage finalize body it replaces. Transcript
            // points depend only on the privacy choices they check, and the feedback reply address only on the feedback fence.
            // All other explicitly known ledger rows retain their applied/pending state; an unknown pending row still refuses.
            const requiredAppliedVersions = [APPLIED_WEBHOOK_PREREQUISITE,
                target === ONE_COACHING_GENERATION_MIGRATION ? '20261019202856'
                    : target === FOCUS_DECIDED_BY_MIGRATION ? FOCUS_PARTIAL_MIGRATION.version
                        : target === TRANSCRIPT_POINTS_MIGRATION ? '20261117105700'
                            : target === FEEDBACK_REPLY_EMAIL_MIGRATION ? '20261114100000' : '20261114170000'];
            return {
                targetVersion: target.version, targetFile: target.file, targetSha256: target.sha256,
                classification: target.classification, requiresIncludeAll: false, requiredAppliedVersions,
                excludedMigrations: uniqueExclusions([
                    ...EXACT_MIGRATION_ALLOWLIST.filter(m => m !== target && !requiredAppliedVersions.includes(m.version))
                        .map(({ version, file }) => ({ version, file })), ABANDONMENT_WITHHELD_REFUND,
                ]),
                allowlisted: true,
            };
        }
        if (target === TRIAL_RETRY_SAVE_MIGRATION) {
            // Require the exact latest save-function predecessor and its paired history, but leave
            // the independent closure/goal and billing migrations in their existing ledger state.
            const predecessor = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: REFUSED_SAVE_MIGRATION.version });
            const required = new Set([...predecessor.requiredAppliedVersions,
                J1E_COMPLETED_TAKE_RECOVERY_MIGRATION.version, REFUSED_SAVE_MIGRATION.version]);
            return {
                targetVersion: target.version, targetFile: target.file, targetSha256: target.sha256,
                classification: target.classification, requiresIncludeAll: false, allowlisted: true,
                requiredAppliedVersions: [APPLIED_WEBHOOK_PREREQUISITE,
                    ...EXACT_MIGRATION_ALLOWLIST.filter(m => required.has(m.version)).map(m => m.version)],
                excludedMigrations: predecessor.excludedMigrations.filter(m => m.version !== target.version),
            };
        }
        if (target === SERVICE_ONLY_RPC_GRANTS_MIGRATION || target === FINISHED_ZERO_FILLER_MIGRATION || target === COACHING_CHARGE_ONCE_MIGRATION
            || target === ONE_PACE_METHOD_MIGRATION
            || target === REMOVE_SAVED_TRANSCRIPT_MIGRATION) {
            // Apply only to the reviewed current full staged baseline; preserve unrelated ledger state.
            const requiredAppliedVersions = [APPLIED_WEBHOOK_PREREQUISITE, ...EXACT_MIGRATION_ALLOWLIST.slice(0, targetIndex)
                .filter(m => m.version !== APPLIED_WEBHOOK_PREREQUISITE).map(m => m.version)];
            return {
                targetVersion: target.version, targetFile: target.file, targetSha256: target.sha256,
                classification: target.classification, requiresIncludeAll: false, allowlisted: true, requiredAppliedVersions,
                excludedMigrations: EXACT_MIGRATION_ALLOWLIST.slice(targetIndex + 1).map(({ version, file }) => ({ version, file })),
            };
        }
        if (target === STRIPE_REFUND_FOLLOWUPS_MIGRATION) {
            // Last of this release: everything paying-customer deletion requires, that migration, transcript points and the reply address.
            const predecessor = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: PAID_ACCOUNT_DELETION_MIGRATION.version });
            const requiredAppliedVersions = [...predecessor.requiredAppliedVersions, TRANSCRIPT_POINTS_MIGRATION.version,
                FEEDBACK_REPLY_EMAIL_MIGRATION.version, PAID_ACCOUNT_DELETION_MIGRATION.version];
            return {
                targetVersion: target.version, targetFile: target.file, targetSha256: target.sha256,
                classification: target.classification, requiresIncludeAll: true, allowlisted: true, requiredAppliedVersions,
                excludedMigrations: predecessor.excludedMigrations.filter(m => m.version !== target.version && !requiredAppliedVersions.includes(m.version)),
            };
        }
        if (target === PAID_ACCOUNT_DELETION_MIGRATION) {
            // Exactly what the admission migration requires, plus that migration itself. Every independent later row keeps its state.
            const predecessor = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: DELETION_ADMISSION_MIGRATION.version });
            return {
                targetVersion: target.version, targetFile: target.file, targetSha256: target.sha256,
                classification: target.classification, requiresIncludeAll: false, allowlisted: true,
                requiredAppliedVersions: [...predecessor.requiredAppliedVersions, DELETION_ADMISSION_MIGRATION.version],
                excludedMigrations: predecessor.excludedMigrations.filter(m => m.version !== target.version),
            };
        }
        const first = target.appliesAfterInSameDispatch;
        // A coaching-chain target requires exactly the chain members before it; every other target requires none of them.
        const isCanaryObserver = target === CANARY_READINESS_OBSERVER_MIGRATION;
        const isCanaryRefresh = target === CANARY_READINESS_REFRESH_MIGRATION;
        const chainIndex = COACHING_CHAIN.indexOf(target);
        const inChain = chainIndex >= 0;
        const privacyVersions = new Set([ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION.version,
            ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION.version]);
        const inPrivacyRollout = privacyVersions.has(target.version);
        const inAppInstanceRollout = target === STRICT_APP_INSTANCE_MIGRATION;
        // J5.c requires everything #2062 requires plus #2062 itself and the #1900/#2079/#2090 trio, and leaves billing 129
        // and the privacy entries as they are.
        const afterAppInstance = target === CLOSED_TAB_CHECKPOINT_MIGRATION || target === APP_INSTANCE_RELOAD_HANDOFF_MIGRATION
            || target === FEEDBACK_FENCE_OPEN_LOCK_MIGRATION || target === RUN_OWNED_START_RECOVERY_MIGRATION
            || target === RUN_OWNED_START_RECOVERY_REPIN_MIGRATION || target === RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION
            || target === J1E_COMPLETED_TAKE_RECOVERY_MIGRATION || target === REFUSED_SAVE_MIGRATION
            || target === NEVER_BILLED_DELETION_MIGRATION || target === DELETION_ADMISSION_MIGRATION;
        const chainBefore = new Set(COACHING_CHAIN.slice(0, Math.max(chainIndex, 0)).map(({ version }) => version));
        const chainVersions = new Set(COACHING_CHAIN.map(({ version }) => version));
        // The fallback is allowlisted after the privacy entries but independent of them: it neither requires them nor
        // requires them pending (an applied qualification or retention row stays applied; a pending one stays pending).
        const isFallback = target === COACHING_FALLBACK_MIGRATION;
        // #1900 follows the whole coaching chain (required, as Production holds it) and is as independent of billing and of the
        // privacy entries as the fallback is.
        // #2079 sits directly after #1900 and requires it, on the same terms.
        // #2090 sits directly after #2079 and requires both, on the same terms.
        const afterChain = target === TAKE_CROSSES_EXPIRY_MIGRATION || target === AT_CAP_LEASE_MIGRATION
            || target === AT_CAP_FIRST_COMPLETION_MIGRATION;
        const independentOfPrivacy = isFallback || afterChain || afterAppInstance;
        // A target that is neither in the chain nor #1900 (commercial activation, allowlisted after both) requires neither and
        // leaves them as they are, exactly as its exclusions say.
        const coachingVersions = new Set([...chainVersions, TAKE_CROSSES_EXPIRY_MIGRATION.version, AT_CAP_LEASE_MIGRATION.version,
            AT_CAP_FIRST_COMPLETION_MIGRATION.version]);
        // Coaching is additive and independent of completion billing. Leave that migration
        // in its existing ledger state, and do not hide it if it is already applied.
        const independentBilling = { version: RETIREMENT_WITHHELD_BILLING.version, file: RETIREMENT_WITHHELD_BILLING.file, sha256: RETIREMENT_WITHHELD_BILLING.sha256 };

        return {
            targetVersion: target.version,
            targetFile: target.file,
            targetSha256: target.sha256,
            ...(first ? { appliedFirst: { version: first.version, file: first.file, sha256: first.sha256 } } : {}),
            classification: target.classification,
            requiresIncludeAll: targetIndex === 0 || OUT_OF_ORDER_TARGETS.includes(target.version),
            requiredAppliedVersions: isCanaryObserver
                ? [APPLIED_WEBHOOK_PREREQUISITE, ...EXACT_MIGRATION_ALLOWLIST
                    .filter(m => m.classification === 'staged' && !m.runtimeReadinessObserver && !m.afterRuntimeReadinessContract)
                    .map(m => m.version)]
                : isCanaryRefresh ? [APPLIED_WEBHOOK_PREREQUISITE, ...EXACT_MIGRATION_ALLOWLIST
                    .slice(0, targetIndex).filter(m => m.classification === 'staged').map(m => m.version)]
                : [
                APPLIED_WEBHOOK_PREREQUISITE,
                ...EXACT_MIGRATION_ALLOWLIST.slice(0, targetIndex).filter(entry => entry !== first).map(({ version }) => version)
                    // Only a migration allowlisted after the observer's fixed contract (J6) requires the observer itself.
                    .filter(version => (version !== CANARY_READINESS_OBSERVER_MIGRATION.version || target.afterRuntimeReadinessContract === true)
                        && (!(inChain || afterChain || inAppInstanceRollout || afterAppInstance) || version !== independentBilling.version)
                        // Each chain member sits after (and requires) its chain predecessors, matching the T2 ledger order.
                        && (!coachingVersions.has(version) || chainBefore.has(version) || inPrivacyRollout || afterChain || afterAppInstance
                            || (inAppInstanceRollout && chainVersions.has(version)))
                        && (!privacyVersions.has(version) || inPrivacyRollout || target.requiresPrivacyRollout === true)
                        && ((version !== STRICT_APP_INSTANCE_MIGRATION.version && version !== CLOSED_TAB_CHECKPOINT_MIGRATION.version
                            && version !== APP_INSTANCE_RELOAD_HANDOFF_MIGRATION.version && version !== FEEDBACK_FENCE_OPEN_LOCK_MIGRATION.version
                            && version !== RUN_OWNED_START_RECOVERY_MIGRATION.version
                            && version !== RUN_OWNED_START_RECOVERY_REPIN_MIGRATION.version
                            && version !== RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION.version
                            && version !== CANARY_READINESS_REFRESH_MIGRATION.version
                            && version !== J1E_COMPLETED_TAKE_RECOVERY_MIGRATION.version && version !== REFUSED_SAVE_MIGRATION.version
                            && version !== NEVER_BILLED_DELETION_MIGRATION.version && version !== DELETION_ADMISSION_MIGRATION.version
                            && version !== GOAL_SYNC_MIGRATION.version && version !== TRIAL_RETRY_SAVE_MIGRATION.version
                            && version !== ONE_COACHING_GENERATION_MIGRATION.version && version !== COACHING_CHARGED_DAY_MIGRATION.version
                            && version !== FOCUS_DECIDED_BY_MIGRATION.version && version !== TRANSCRIPT_POINTS_MIGRATION.version
                            && version !== FEEDBACK_REPLY_EMAIL_MIGRATION.version && version !== PAID_ACCOUNT_DELETION_MIGRATION.version
                            && version !== STRIPE_REFUND_FOLLOWUPS_MIGRATION.version && version !== SERVICE_ONLY_RPC_GRANTS_MIGRATION.version
                            && version !== FINISHED_ZERO_FILLER_MIGRATION.version && version !== COACHING_CHARGE_ONCE_MIGRATION.version
                            && version !== ONE_PACE_METHOD_MIGRATION.version
                            && version !== REMOVE_SAVED_TRANSCRIPT_MIGRATION.version)
                            || target.classification !== 'commercial-activation')),
            ],
            excludedMigrations: uniqueExclusions([
                ...EXACT_MIGRATION_ALLOWLIST.slice(targetIndex + 1)
                    .map(({ version, file }) => ({ version, file })),
                ...((isCanaryObserver || isCanaryRefresh) ? [ABANDONMENT_WITHHELD_REFUND] : []),
                ...(target.version === '20261110173548' ? [RETIREMENT_WITHHELD_BILLING] : []),
                ...(['20261112133000', '20261114100000', '20261114170000', '20261117105700', '20261119120000', '20261119200000'].includes(target.version) ? [RETIREMENT_WITHHELD_BILLING, ABANDONMENT_WITHHELD_REFUND] : []),
                ...(target.version === RETIREMENT_WITHHELD_BILLING.version ? [ABANDONMENT_WITHHELD_REFUND] : []),
                ...(inPrivacyRollout ? [ABANDONMENT_WITHHELD_REFUND, ...(target === ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION
                    ? [{ ...ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION, mustRemainPending: true }] : [])] : []),
                ...((inChain || afterChain || inAppInstanceRollout || afterAppInstance) ? [independentBilling, ...((independentOfPrivacy || inAppInstanceRollout)
                    // #2062 also leaves #1900, #2079 and #2090 as they are (allowlisted before it, not required): applied stays applied, pending stays pending.
                    // A target that requires the privacy entries (never-billed deletion) requires them applied instead.
                    ? [...(target.requiresPrivacyRollout === true ? [] : [ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION, ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION]),
                        ...(inAppInstanceRollout ? [TAKE_CROSSES_EXPIRY_MIGRATION, AT_CAP_LEASE_MIGRATION, AT_CAP_FIRST_COMPLETION_MIGRATION] : [])]
                        .map(({ version, file }) => ({ version, file }))
                    : []), ABANDONMENT_WITHHELD_REFUND, ...((independentOfPrivacy || inAppInstanceRollout) ? [] : [COMPLETION_QUALIFICATION_WITHHELD])] : []),
                ...(target.classification === 'commercial-activation'
                    ? [...COACHING_CHAIN, TAKE_CROSSES_EXPIRY_MIGRATION, AT_CAP_LEASE_MIGRATION, AT_CAP_FIRST_COMPLETION_MIGRATION, ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION, ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION, STRICT_APP_INSTANCE_MIGRATION, CLOSED_TAB_CHECKPOINT_MIGRATION, CANARY_READINESS_OBSERVER_MIGRATION,
                        APP_INSTANCE_RELOAD_HANDOFF_MIGRATION, FEEDBACK_FENCE_OPEN_LOCK_MIGRATION, RUN_OWNED_START_RECOVERY_MIGRATION,
                        RUN_OWNED_START_RECOVERY_REPIN_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION, CANARY_READINESS_REFRESH_MIGRATION, J1E_COMPLETED_TAKE_RECOVERY_MIGRATION, REFUSED_SAVE_MIGRATION,
                        NEVER_BILLED_DELETION_MIGRATION, DELETION_ADMISSION_MIGRATION, GOAL_SYNC_MIGRATION, TRIAL_RETRY_SAVE_MIGRATION, ONE_COACHING_GENERATION_MIGRATION, COACHING_CHARGED_DAY_MIGRATION, FOCUS_DECIDED_BY_MIGRATION, TRANSCRIPT_POINTS_MIGRATION,
                        FEEDBACK_REPLY_EMAIL_MIGRATION, PAID_ACCOUNT_DELETION_MIGRATION, STRIPE_REFUND_FOLLOWUPS_MIGRATION, SERVICE_ONLY_RPC_GRANTS_MIGRATION, FINISHED_ZERO_FILLER_MIGRATION, COACHING_CHARGE_ONCE_MIGRATION, ONE_PACE_METHOD_MIGRATION, REMOVE_SAVED_TRANSCRIPT_MIGRATION].map(({ version, file }) => ({ version, file })) : []),
            ]),
            allowlisted: true,
        };
    }
    const config = {
        targetVersion: env.TARGET_VERSION || DEFAULT_CONFIG.targetVersion,
        targetFile: env.TARGET_FILE || DEFAULT_CONFIG.targetFile,
        targetSha256: env.TARGET_SHA256 || DEFAULT_CONFIG.targetSha256,
        classification: 'legacy-webhook-prerequisite',
        requiresIncludeAll: false,
        requiredAppliedVersions: [],
        excludedMigrations: parseExcludedMigrations(env),
        allowlisted: false,
    };
    if (config.excludedMigrations.some(({ version, file }) => version === config.targetVersion || file === config.targetFile)) {
        throw new Error('target migration cannot also be excluded');
    }
    return config;
}

const CONFIG = resolveExactMigrationConfig();
export const TARGET_VERSION = CONFIG.targetVersion;
export const TARGET_FILE = CONFIG.targetFile;
export const TARGET_SHA256 = CONFIG.targetSha256;
export const EXCLUDED_MIGRATIONS = CONFIG.excludedMigrations;
// Backward-compatible names for the original webhook gate and its focused tests.
export const HELD_VERSION = EXCLUDED_MIGRATIONS[0]?.version ?? '';
export const HELD_FILE = EXCLUDED_MIGRATIONS[0]?.file ?? '';

const LIST_ROW = /^\s*(\d{8,14})?\s*\|\s*(\d{8,14})?\s*\|/;
const MIGRATION_FILE = /\b(\d{8,14}_[A-Za-z0-9_.-]+\.sql)\b/g;

/** What one dispatch applies, in order: the target, after the one migration it corrects when there is one. */
const applySet = (config) => [...(config.appliedFirst ? [config.appliedFirst] : []),
    { version: config.targetVersion, file: config.targetFile, sha256: config.targetSha256 }];

function assertRegularFile(path, label) {
    if (!existsSync(path) || !lstatSync(path).isFile()) {
        throw new Error(`${label} is missing`);
    }
}

function assertDirectory(path, label) {
    if (!existsSync(path) || !lstatSync(path).isDirectory()) {
        throw new Error(`${label} is missing`);
    }
}

function fileHash(path) {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function verifyMigrationSourceIdentity(sourceSupabaseDir, config = CONFIG) {
    const migrations = join(resolve(sourceSupabaseDir), 'migrations');
    const entries = config.allowlisted
        ? [...EXACT_MIGRATION_ALLOWLIST, ...config.excludedMigrations.filter(entry => entry.mustRemainPending)]
        : [{ version: config.targetVersion, file: config.targetFile, sha256: config.targetSha256 }];
    for (const { version, file, sha256 } of entries) {
        if (!file.startsWith(`${version}_`)) throw new Error(`migration filename/version mismatch: ${file}`);
        const path = join(migrations, file);
        assertRegularFile(path, `allowlisted migration ${file}`);
        if (fileHash(path) !== sha256) throw new Error(`migration hash differs from allowlist: ${file}`);
    }
    return {
        targetVersion: config.targetVersion,
        targetFile: config.targetFile,
        targetSha256: config.targetSha256,
        applySet: applySet(config),
        classification: config.classification,
        requiresIncludeAll: config.requiresIncludeAll,
        excludedVersions: config.excludedMigrations.map(({ version }) => version),
    };
}

export function expectedAuthorizationPhrase(expectedHeadSha, config = CONFIG) {
    if (!/^[0-9a-f]{40}$/.test(expectedHeadSha)) throw new Error('expected head SHA must be full lowercase hex');
    const prefix = config.classification === 'commercial-activation'
        ? 'ACTIVATE COMMERCIAL TRIAL WITH'
        : 'APPLY';
    const outOfOrderDisclosure = config.requiresIncludeAll ? ' USING ISOLATED --include-all' : '';
    const named = applySet(config).map(({ version, file, sha256 }) => `${version} ${file} SHA256 ${sha256}`).join(' THEN ');
    return `${prefix} ${named}${outOfOrderDisclosure} AT ${expectedHeadSha}`;
}

/** Return a stable relative-path and SHA-256 inventory, rejecting non-file tree entries. */
export function snapshotFileInventory(rootDir) {
    const root = resolve(rootDir);
    assertDirectory(root, 'Supabase source directory');
    const inventory = [];

    function visit(directory) {
        for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const path = join(directory, entry.name);
            if (entry.isSymbolicLink()) throw new Error('Supabase file inventory contains a symbolic link');
            if (entry.isDirectory()) {
                visit(path);
            } else if (entry.isFile()) {
                inventory.push({
                    path: relative(root, path).split(sep).join('/'),
                    sha256: fileHash(path),
                });
            } else {
                throw new Error('Supabase file inventory contains an unsupported entry');
            }
        }
    }

    visit(root);
    return inventory;
}

export function assertFileInventory(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`${label} inventory or bytes differ`);
    }
}

export function verifyExactMigrationWorkspace(sourceSupabaseDir, workdir, sourceInventory, config = CONFIG) {
    const source = resolve(sourceSupabaseDir);
    const isolatedWorkdir = resolve(workdir);
    if (basename(isolatedWorkdir) !== 'exact-backend') {
        throw new Error('isolated workdir must be named exact-backend');
    }

    const supabaseDir = join(isolatedWorkdir, 'supabase');
    const migrationsDir = join(supabaseDir, 'migrations');
    assertRegularFile(join(supabaseDir, 'config.toml'), 'isolated supabase/config.toml');
    assertDirectory(migrationsDir, 'isolated supabase/migrations directory');

    const excludedRelativePaths = new Set(config.excludedMigrations.map(({ file }) => `migrations/${file}`));
    const expectedInventory = sourceInventory.filter(({ path }) => !excludedRelativePaths.has(path));
    const isolatedInventory = snapshotFileInventory(supabaseDir);
    assertFileInventory(isolatedInventory, expectedInventory, 'isolated Supabase');

    const sourceAfter = snapshotFileInventory(source);
    assertFileInventory(sourceAfter, sourceInventory, 'source Supabase');
    return { isolatedInventory, sourceAfter };
}

/** Preserve the CLI-required layout while excluding every unselected pending migration. */
export function prepareExactMigrationWorkspace(sourceSupabaseDir, tempRoot, config = CONFIG) {
    const source = resolve(sourceSupabaseDir);
    const root = resolve(tempRoot);
    const workdir = join(root, 'exact-backend');
    const supabaseDir = join(workdir, 'supabase');
    const migrationsDir = join(supabaseDir, 'migrations');
    const heldDir = join(root, 'held-migrations');

    if (existsSync(workdir) || existsSync(heldDir)) {
        throw new Error('isolated migration workspace already exists');
    }

    assertRegularFile(join(source, 'config.toml'), 'source supabase/config.toml');
    assertDirectory(join(source, 'migrations'), 'source supabase/migrations directory');
    for (const { file } of applySet(config)) assertRegularFile(join(source, 'migrations', file), 'source target migration');
    for (const { file, sha256, mustRemainPending } of config.excludedMigrations) {
        assertRegularFile(join(source, 'migrations', file), `source excluded migration ${file}`);
        if (mustRemainPending && fileHash(join(source, 'migrations', file)) !== sha256) {
            throw new Error(`withheld migration hash mismatch: ${file}`);
        }
    }
    const sourceInventory = snapshotFileInventory(source);
    const excludedSourceEntries = new Map(config.excludedMigrations.map(({ file }) => {
        const relativePath = `migrations/${file}`;
        return [file, sourceInventory.find(({ path }) => path === relativePath)];
    }));

    mkdirSync(workdir);
    cpSync(source, supabaseDir, { recursive: true, errorOnExist: true, force: false });
    mkdirSync(heldDir);
    for (const { file } of config.excludedMigrations) {
        renameSync(join(migrationsDir, file), join(heldDir, file));
    }

    const verification = verifyExactMigrationWorkspace(source, workdir, sourceInventory, config);
    for (const { file } of config.excludedMigrations) {
        const sourceEntry = excludedSourceEntries.get(file);
        if (!sourceEntry || fileHash(join(heldDir, file)) !== sourceEntry.sha256) {
            throw new Error(`excluded migration bytes differ from source: ${file}`);
        }
    }

    return { workdir, supabaseDir, heldDir, sourceInventory, ...verification };
}

export function parseMigrationList(output) {
    const rows = [];
    for (const line of output.split(/\r?\n/)) {
        const match = line.match(LIST_ROW);
        if (!match) continue;
        const local = match[1] ?? null;
        const remote = match[2] ?? null;
        if (!local && !remote) continue;
        rows.push({ local, remote });
    }
    if (rows.length === 0) throw new Error('migration list contained no parseable rows');
    return rows;
}

function rowFor(rows, version) {
    const row = rows.find((candidate) => candidate.local === version || candidate.remote === version);
    if (!row) throw new Error(`migration ${version} is absent from migration list`);
    return row;
}

function historyMap(rows) {
    const history = new Map();
    for (const row of rows) {
        if (row.local && row.remote && row.local !== row.remote) {
            throw new Error('migration list contains a mismatched local/remote row');
        }
        const version = row.local ?? row.remote;
        if (history.has(version)) throw new Error(`migration list contains duplicate version ${version}`);
        history.set(version, row);
    }
    return history;
}

/**
 * THE REAL LEDGER DECIDES WHICH LATER ALLOWLIST ENTRIES ARE EXCLUDED. A later allowlist entry used to be excluded
 * unconditionally, and the pre-apply check then demanded it be PENDING. Since 2026-09-12 the commercial-activation
 * entry is RECORDED applied (without executing, #1282), so no real ledger could satisfy the gate for any target placed
 * before it — and the isolated workspace dropped an applied migration's file, leaving remote history the checked-out
 * source lacks. Now, for an allowlisted target:
 *  - a later entry still PENDING is excluded (it stays pending, exactly as before);
 *  - a later entry recorded APPLIED is kept in the workspace and must stay applied (the history-delta check);
 *  - a later entry the ledger does not list at all fails closed.
 * Nothing else changes: every OTHER pending migration is still refused, BY NAME — none is hidden automatically.
 */
export function ledgerAwareConfig(output, config = CONFIG) {
    if (!config.allowlisted) return config;
    const history = historyMap(parseMigrationList(output));
    const stillPending = [];
    for (const excluded of config.excludedMigrations) {
        const row = history.get(excluded.version);
        if (!row || row.local !== excluded.version) {
            throw new Error(`later allowlisted migration ${excluded.version} is absent from the migration list`);
        }
        if (excluded.mustRemainPending && row.remote !== null) {
            throw new Error(`withheld migration ${excluded.version} must remain pending`);
        }
        if (row.remote === null) stillPending.push(excluded);
        else if (row.remote !== excluded.version) throw new Error(`later allowlisted migration ${excluded.version} has a mismatched history row`);
    }
    return { ...config, excludedMigrations: stillPending };
}

export function assertBeforeApply(output, config = CONFIG) {
    config = ledgerAwareConfig(output, config);
    const rows = parseMigrationList(output);
    const pending = rows.filter((row) => row.local && !row.remote).map((row) => row.local);
    const expected = new Set([...config.excludedMigrations.map(({ version }) => version), ...applySet(config).map(({ version }) => version)]);
    if (pending.length !== expected.size || pending.some((version) => !expected.has(version))) {
        const unexpected = pending.filter((version) => !expected.has(version));
        const missing = [...expected].filter((version) => !pending.includes(version));
        throw new Error(`unexpected pending migration set: ${pending.join(',') || 'none'}`
            + (unexpected.length ? ` — refused, not selected: ${unexpected.join(',')}` : '')
            + (missing.length ? ` — expected pending but not: ${missing.join(',')}` : ''));
    }
    const remoteOnly = rows.filter((row) => !row.local && row.remote);
    if (remoteOnly.length > 0) throw new Error('remote migration history is missing from the checked-out source');
    const history = historyMap(rows);
    for (const version of config.requiredAppliedVersions) {
        const prerequisite = history.get(version);
        if (!prerequisite || prerequisite.local !== version || prerequisite.remote !== version) {
            throw new Error(`required prerequisite migration ${version} is not applied`);
        }
    }
    return { pending, excludedVersions: config.excludedMigrations.map(({ version }) => version) };
}

export function assertExactDryRun(output, config = CONFIG) {
    const files = [...output.matchAll(MIGRATION_FILE)].map((match) => match[1]);
    const unique = [...new Set(files)];
    if (!output.includes('Would push these migrations:')) {
        throw new Error('dry-run did not advertise a migration apply set');
    }
    if (JSON.stringify(unique) !== JSON.stringify(applySet(config).map(({ file }) => file))) {
        throw new Error(`dry-run was not target-only: ${unique.join(',') || 'none'}`);
    }
    return { files: unique };
}

export function assertAfterApply(beforeOutput, afterOutput, config = CONFIG) {
    config = ledgerAwareConfig(beforeOutput, config);
    const beforeRows = parseMigrationList(beforeOutput);
    const rows = parseMigrationList(afterOutput);
    const remoteOnly = rows.filter((row) => !row.local && row.remote);
    if (remoteOnly.length > 0) throw new Error('post-apply remote migration history is missing from the checked-out source');

    const before = historyMap(beforeRows);
    const after = historyMap(rows);
    const applying = new Set(applySet(config).map(({ version }) => version));
    // Each migration commits separately. Name exactly what landed; nothing is retried, and a pair that did not both land
    // fails here, so its postflight never passes.
    const landed = [...applying].filter((version) => after.get(version)?.remote === version);
    if (applying.size > 1 && landed.length !== applying.size) {
        throw new Error(`partial apply: landed ${landed.join(',') || 'none'}, not landed ${[...applying].filter((version) => !landed.includes(version)).join(',')}`);
    }
    if (before.size !== after.size || [...before.keys()].some((version) => !after.has(version))) {
        throw new Error('post-apply migration history contains added, removed, or replaced rows');
    }
    for (const [version, beforeRow] of before) {
        const afterRow = after.get(version);
        const expectedRemote = applying.has(version) ? version : beforeRow.remote;
        if (afterRow.local !== beforeRow.local || afterRow.remote !== expectedRemote) {
            throw new Error(`unexpected migration history delta at ${version}`);
        }
    }

    const target = rowFor(rows, config.targetVersion);
    if (target.local !== config.targetVersion || target.remote !== config.targetVersion) {
        throw new Error('target migration is not recorded as applied');
    }
    for (const { version } of config.excludedMigrations) {
        const excluded = rows.find((row) => row.local === version || row.remote === version);
        if (!excluded) throw new Error(`excluded migration ${version} is absent from migration list`);
        if (excluded.local !== version || excluded.remote !== null) {
            throw new Error(`excluded migration ${version} was unexpectedly applied or disappeared`);
        }
    }
    const pending = rows.filter((row) => row.local && !row.remote).map((row) => row.local);
    const expectedPending = new Set(config.excludedMigrations.map(({ version }) => version));
    if (pending.length !== expectedPending.size || pending.some((version) => !expectedPending.has(version))) {
        throw new Error(`unexpected post-apply pending set: ${pending.join(',') || 'none'}`);
    }
    return { pending, appliedDelta: [...applying].map((version) => `${version}:pending->applied`).join(',') };
}

const IGNORED_LINT_LINE = /^(Connecting to (?:remote|local) database|No schema errors found)/i;

function normalizedLintFindings(output) {
    return output.split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !IGNORED_LINT_LINE.test(line))
        .sort();
}

function findingCounts(findings) {
    const counts = new Map();
    for (const finding of findings) counts.set(finding, (counts.get(finding) ?? 0) + 1);
    return counts;
}

/** Whole-schema lint is baseline-relative: findings may disappear, but none may be added or increase. */
export function assertNoNewLint(beforeOutput, afterOutput) {
    const before = normalizedLintFindings(beforeOutput);
    const after = normalizedLintFindings(afterOutput);
    const baselineCounts = findingCounts(before);
    for (const [finding, count] of findingCounts(after)) {
        if (count > (baselineCounts.get(finding) ?? 0)) {
            throw new Error('post-apply production lint adds or increases a finding relative to the read-only baseline');
        }
    }
    return { baselineFindings: before.length, postFindings: after.length };
}

/** The irreversible operation is successful only when command, history delta, and lint proof all pass. */
/**
 * Target-specific postflight gates, keyed by the migration filename fragment they verify.
 *
 * This registry is what makes the terminal assertion APPLICABILITY-AWARE. Without it the gate can only ask
 * "did a postflight fail?", which silently passes when the postflight that MATTERS never ran at all.
 */
export const TARGET_POSTFLIGHT_GATES = Object.freeze([
    Object.freeze({ id: 'postflight_1314', targetFile: '20260819120000_complete_session_v2_atomic_retention_1314' }),
    Object.freeze({ id: 'postflight_1306', targetFile: '20260829120000_retire_complete_session_v1_1306' }),
    Object.freeze({ id: 'postflight_1416', targetFile: '20260904150000_share_feedback_redesign' }),
    // #1537: PostgREST reload + a no-row read of `sessions.product` through the client's REST API.
    Object.freeze({ id: 'postflight_20260926190000', targetFile: '20260926190000_session_product_marker_1258' }),
    // Focus Points trial capability: function identity (md5 of pg_get_functiondef) + authenticated-only ACL, read-only.
    Object.freeze({ id: 'postflight_20260928120000', targetFile: '20260928120000_focus_points_trial_capability' }),
    // #1258 P0 retention expiry: two-routine function identity + ACLs + the closed, empty grants table, read-only.
    Object.freeze({ id: 'postflight_20261013120000', targetFile: '20261013120000_retention_expiry_without_superuser_1258' }),
    // #1258 P0 follow-up: typed expiry identity + unchanged trigger/ACLs/grants table, read-only.
    Object.freeze({ id: 'postflight_20261013140000', targetFile: '20261013140000_retention_expiry_typed_empty_array_1258' }),
    Object.freeze({ id: 'postflight_20261013180000', targetFile: '20261013180000_account_closure_tokens' }),
    Object.freeze({ id: 'postflight_20261016090000', targetFile: '20261016090000_account_closure_drain_persistence' }),
    Object.freeze({ id: 'postflight_20261016180000', targetFile: '20261016180000_account_closure_drain_enforcement' }),
    Object.freeze({ id: 'postflight_20261017200000', targetFile: '20261017200000_checkout_rejection_recovery' }),
    Object.freeze({ id: 'postflight_20261018090000', targetFile: '20261018090000_analytics_summary_observed_filler_rate_1472' }),
    Object.freeze({ id: 'postflight_20261018170000', targetFile: '20261018170000_account_closure_pending_checkout' }),
    Object.freeze({ id: 'postflight_20261019010000', targetFile: '20261019010000_heartbeat_session_cap_keeps_take_open_1593' }),
    Object.freeze({ id: 'postflight_20261019055102', targetFile: '20261019055102_account_pending_recording_admission_1643' }),
    Object.freeze({ id: 'postflight_20261019202856', targetFile: '20261019202856_account_coaching_admission_1643' }),
    Object.freeze({ id: 'postflight_20261020230653', targetFile: '20261020230653_account_pending_completion_journal_1643' }),
    Object.freeze({ id: 'postflight_20261024083000', targetFile: '20261024083000_account_coaching_unknown_fence_1643' }),
    Object.freeze({ id: 'postflight_20261025021046', targetFile: '20261025021046_content_free_retention_evidence' }),
    Object.freeze({ id: 'postflight_20261110173548', targetFile: '20261110173548_account_coaching_local_retirement' }),
    Object.freeze({ id: 'postflight_20261112133000', targetFile: '20261112133000_recording_start_abandonment_1643' }),
    Object.freeze({ id: 'postflight_20261114100000', targetFile: '20261114100000_rwt_feedback_fence_1811' }),
    // #1863 payment wall: the whole touched catalog equals the reviewed, source-derived expectation (read-only).
    Object.freeze({ id: 'postflight_20261114170000', targetFile: '20261114170000_payment_wall_product_access_1863' }),
    // #1835 practice privacy: choice table, grants, policies, consent functions and triggers, exact (read-only).
    Object.freeze({ id: 'postflight_20261117105700', targetFile: '20261117105700_practice_privacy_choices_1835' }),
    // #1827 D2 repeat tip: attempt columns, private helpers and triggers exact; no API role can execute a helper (read-only).
    Object.freeze({ id: 'postflight_20261119120000', targetFile: '20261119120000_repeat_practised_tip' }),
    Object.freeze({ id: 'postflight_20261119200000', targetFile: '20261119200000_deleted_account_save_journal_cleanup_1643' }),
    Object.freeze({ id: 'postflight_20261027192550', targetFile: '20261027192550_account_completion_billing_settlement' }),
    Object.freeze({ id: 'postflight_20261127144500', targetFile: '20261127144500_coaching_model_selection_checks' }),
    Object.freeze({ id: 'postflight_20261127210000', targetFile: '20261127210000_objective_evidence_partial_coverage' }),
    Object.freeze({ id: 'postflight_20261129190000', targetFile: '20261129190000_coaching_review_evidence' }),
    Object.freeze({ id: 'postflight_20261129230000', targetFile: '20261129230000_claude_provider' }),
    Object.freeze({ id: 'postflight_20261128220000', targetFile: '20261128220000_account_completion_qualification_single_use' }),
    Object.freeze({ id: 'postflight_20261129233000', targetFile: '20261129233000_account_closure_terminal_email_minimization' }),
    // Coaching fallback: service-role read-only tables, forced RLS, closed RPC ACLs and the approved-pair override CHECK (read-only).
    Object.freeze({ id: 'postflight_20261204120000', targetFile: '20261204120000_coaching_fallback' }),
    // #1900: replaced bodies exact against their source, owner-only helpers, unchanged ACLs and the retention pins (read-only).
    Object.freeze({ id: 'postflight_20261205030000', targetFile: '20261205030000_take_crosses_trial_expiry_1900' }),
    // #2079: create_session_and_update_usage exact against its source, its ACL unchanged and the retention pins (read-only).
    Object.freeze({ id: 'postflight_20261205160000', targetFile: '20261205160000_at_cap_save_keeps_take_lease_2079' }),
    // #2090: complete_session_v2 exact against its source, its ACL unchanged and the retention pins (read-only).
    Object.freeze({ id: 'postflight_20261207140000', targetFile: '20261207140000_at_cap_first_completion_2090' }),
    Object.freeze({ id: 'postflight_20261203180000', targetFile: '20261203180000_strict_app_instance' }),
    // J5.c: the new functions exact against their source and their ACLs exact, the three columns and both CHECKs validated,
    // both triggers enabled, exactly one active expiry cron job, the retention pins and every other public function unchanged.
    Object.freeze({ id: 'postflight_20261209023000', targetFile: '20261209023000_canary_runtime_readiness_v1' }),
    Object.freeze({ id: 'postflight_20261208010000', targetFile: '20261208010000_closed_tab_take_checkpoint_j5c' }),
    // J6: the released-instance column and both functions' shape and signed-in-only EXECUTE (read-only).
    Object.freeze({ id: 'postflight_20261215170000', targetFile: '20261215170000_app_instance_reload_grace_j6' }),
    // J7.c: open_rwt_feedback_fence_v1 holds the owner lock, its shape and service-role-only EXECUTE (read-only).
    Object.freeze({ id: 'postflight_20261216190000', targetFile: '20261216190000_feedback_fence_open_owner_lock' }),
    Object.freeze({ id: 'postflight_20261217013000', targetFile: '20261217013000_run_owned_interrupted_start_recovery' }),
    // The one J7.c recovery-pin repair: its function exact and service-role-only, the target pinned and unrecovered (read-only).
    Object.freeze({ id: 'postflight_20261217140000', targetFile: '20261217140000_repin_run_owned_start_recovery_j7c' }),
    // Its lint forward fix: the function exact with the typed window literals, service-role-only, the target unchanged.
    Object.freeze({ id: 'postflight_20261217180000', targetFile: '20261217180000_repin_j7c_typed_window_constants' }),
    Object.freeze({ id: 'postflight_20261219020000', targetFile: '20261219020000_refresh_canary_runtime_readiness' }),
    Object.freeze({ id: 'postflight_20261219235500', targetFile: '20261219235500_refused_save_leaves_no_obligation' }),
    // Never-billed deletion: every new or replaced routine and its grants exact, deletion dormant (read-only).
    Object.freeze({ id: 'postflight_20261222160000', targetFile: '20261222160000_account_completion_never_billed_activation' }),
    // Deletion admission: the scope-carrying entry points and private helper exact, dropped signatures absent, dormant.
    Object.freeze({ id: 'postflight_20261223020000', targetFile: '20261223020000_account_closure_admission_requires_live_completion' }),
    Object.freeze({ id: 'postflight_20261224025117', targetFile: '20261224025117_goal_sync_weekly_column_grant_29' }),
    Object.freeze({ id: 'postflight_20261224154000', targetFile: '20261224154000_trial_retry_save_same_admission_2079' }),
    Object.freeze({ id: 'postflight_20261224230000', targetFile: '20261224230000_one_coaching_generation_per_take' }),
    Object.freeze({ id: 'postflight_20261225100000', targetFile: '20261225100000_coaching_quota_charged_day' }),
    Object.freeze({ id: 'postflight_20261225140000', targetFile: '20261225140000_focus_point_decided_by' }),
    Object.freeze({ id: 'postflight_20261227180000', targetFile: '20261227180000_transcript_points' }),
    Object.freeze({ id: 'postflight_20261227181000', targetFile: '20261227181000_feedback_reply_email' }),
    // Deletion for paying customers: every routine of the deletion path and its grants exact, deletion dormant (read-only).
    Object.freeze({ id: 'postflight_20261227190000', targetFile: '20261227190000_account_deletion_for_paying_customers' }),
    Object.freeze({ id: 'postflight_20261112130000', targetFile: '20261112130000_stripe_refund_followups' }),
    Object.freeze({ id: 'postflight_20261229210000', targetFile: '20261229210000_service_only_rpc_grants' }),
    Object.freeze({ id: 'postflight_20261231140000', targetFile: '20261231140000_finished_zero_filler_count_is_evidence_1472' }),
    Object.freeze({ id: 'postflight_20261231213500', targetFile: '20261231213500_coaching_charge_once_per_operation' }),
    Object.freeze({ id: 'postflight_20270102140000', targetFile: '20270102140000_analytics_summary_one_pace_method' }),
    Object.freeze({ id: 'postflight_20270102150000', targetFile: '20270102150000_remove_saved_transcript' }),
]);

/**
 * The TERMINAL authority for an exact allowlisted migration application.
 *
 * Named fields, not positional arguments, and deliberately so. The previous signature took the postflight
 * outcome as a trailing positional parameter, and the CLI passed only three arguments — so the workflow
 * handed it `postflight_1314` and the value was DISCARDED. The run then reported "exact-operation success"
 * with the reviewed operation unverified. `postflight_1306` was never passed at all. A silently dropped
 * argument is exactly the failure this shape prevents: an unknown key throws instead of being ignored.
 */
export function assertTerminalOutcome({ apply, verify, lint, targetFile, postflights } = {}) {
    if (apply !== 'success') throw new Error(`migration apply command outcome is ${apply || 'missing'}`);
    if (verify !== 'success') throw new Error(`post-apply history verification outcome is ${verify || 'missing'}`);
    if (lint !== 'success') throw new Error(`post-apply lint verification outcome is ${lint || 'missing'}`);

    // Applicability cannot be decided without the target. Defaulting to "nothing applies" would make every
    // postflight optional, which is the very hole being closed — so this fails closed.
    if (typeof targetFile !== 'string' || targetFile.trim() === '') {
        throw new Error('terminal gate requires the applied target filename to determine postflight applicability');
    }

    const outcomes = postflights ?? {};
    for (const key of Object.keys(outcomes)) {
        if (!TARGET_POSTFLIGHT_GATES.some((g) => g.id === key)) {
            throw new Error(`unknown postflight gate '${key}' reported to the terminal assertion`);
        }
    }

    const enforced = [];
    for (const gate of TARGET_POSTFLIGHT_GATES) {
        const outcome = outcomes[gate.id] ?? '';
        const applicable = targetFile.includes(gate.targetFile);
        if (applicable) {
            // SKIPPED IS A FAILURE HERE. The applicable postflight not running means the reviewed operation
            // was never verified, which must never read as success.
            if (outcome !== 'success') {
                throw new Error(`applicable postflight ${gate.id} outcome is ${outcome || 'missing'} (must be success)`);
            }
            enforced.push(gate.id);
        } else if (outcome !== '' && outcome !== 'skipped') {
            // A gate that executed for a target it does not verify means the workflow conditions drifted.
            throw new Error(`postflight ${gate.id} ran (${outcome}) for a target it does not verify`);
        }
    }
    // NO REGISTERED POSTFLIGHT IS NOT A FAILURE.
    //
    // This workflow applies ANY exact allowlisted migration, and most need no verification beyond
    // apply + history delta + lint. Requiring a bespoke postflight for every target made the gate
    // reject every allowlisted migration that was not #1314 or #1306 — a generic mechanism that only
    // ever worked for two hard-coded files.
    //
    // The property actually worth protecting is unchanged and enforced above: if a postflight IS
    // registered for this target it must have run and succeeded, and a gate that ran for a target it
    // does not verify is a drift error. Coverage is REPORTED rather than assumed, so a reviewer can
    // see at a glance whether the applied migration had target-specific verification or only the
    // generic proofs.
    return {
        terminal: 'success',
        enforcedPostflights: enforced,
        postflightCoverage: enforced.length > 0 ? 'target_specific' : 'generic_only',
    };
}
