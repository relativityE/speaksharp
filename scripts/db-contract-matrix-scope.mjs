import { appendFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { posix } from 'node:path';

export const SUITE_PATHS = {
    "analytics": [
        "backend/supabase/migrations/20260729130000_analytics_summary_evidence_validity.sql",
        "tests/db/analytics-summary-bootstrap.sql",
        "tests/db/analytics-summary-security-matrix.sql"
    ],
    "contention": [
        "backend/supabase/migrations/20260819120000_complete_session_v2_atomic_retention_1314.sql",
        "backend/supabase/migrations/20260816223606_metrics_only_additive_1306.sql",
        "tests/db/atomic-completion-concurrency-realpg.sql",
        "scripts/run-atomic-completion-concurrency.sh",
        "scripts/run-migration-partial-apply-proof.sh",
        "scripts/test-retention-failure-realpg.sh"
    ],
    "progress_mode": [
        "backend/supabase/migrations/20260812030000_progress_cohort_mode_separation_1265.sql",
        "tests/db/progress-mode-*.sql",
        "tests/db/progress-mode-separation.integration.test.ts",
        "frontend/src/services/SpeechRuntimeController.ts",
        "frontend/src/services/__tests__/SpeechRuntimeController.progressRetryGate.test.ts",
        "frontend/src/services/progress/loadSessionProgress.ts",
        "frontend/src/services/progress/__tests__/loadSessionProgress.test.ts"
    ],
    "security_acl": [
        "backend/supabase/migrations/20260811143000_harden_exposed_security_definer_acl.sql",
        "backend/supabase/rollbacks/20260811143000_harden_exposed_security_definer_acl.rollback.sql",
        "tests/db/security-definer-acl-bootstrap.sql",
        "tests/db/security-definer-acl-fresh-chain-matrix.sql",
        "tests/db/security-definer-acl-fresh-chain-rollback-matrix.sql",
        "tests/db/security-definer-acl-matrix.sql",
        "tests/db/security-definer-acl-rollback-matrix.sql",
        "tests/config/security-definer-acl-contract.test.ts"
    ],
    "commercial_trial": [
        "backend/supabase/migrations/2026081204*_1282.sql",
        "tests/db/trial-*"
    ],
    "webhook_snapshot": [
        "backend/supabase/migrations/20260812002000_webhook_lifecycle_completeness_1282.sql",
        "backend/supabase/migrations/20260812039500_webhook_duplicate_snapshot_convergence_1282.sql",
        "backend/supabase/migrations/20260812041500_flawless_launch_runtime_convergence_1290.sql",
        "tests/db/webhook-lifecycle-bootstrap.sql",
        "tests/db/webhook-lifecycle.integration.test.ts",
        "tests/db/webhook-snapshot-preflight.sql",
        "tests/db/webhook-snapshot-matrix.sql",
        "tests/db/runtime-cap-matrix.sql",
        "tests/db/runtime-cap.integration.test.ts"
    ],
    "account_closure": [
        "backend/supabase/migrations/**",
        "tests/db/account-closure-full-chain*",
        "tests/db/retention-edited-take-full-chain.mjs",
        "tests/db/retention-edited-take-full-chain.test.mjs",
        "tests/db/t2-native-catalog-proof.mjs",
        "tests/db/t2-native-catalog-proof.test.mjs",
        "tests/db/t2-native-catalog-expanded.test.mjs",
        "scripts/lib/t2MigrationPostflight.mjs",
        "scripts/lib/saveJournalCleanupMigrationPostflight.mjs",
        "scripts/lib/completionSettlementMigrationPostflight.mjs",
        "scripts/lib/retirementCatalogPins.mjs",
        "scripts/lib/abandonmentCatalogPins.mjs",
        "scripts/lib/feedbackFenceCatalogPins.mjs",
        "scripts/lib/paymentWallPrivacyT2CatalogPins.mjs",
        "scripts/lib/retirementMigrationPostflight.mjs",
        "scripts/retirement-migration-postflight.mjs",
        "scripts/t2-migration-postflight.mjs",
        "scripts/lib/exactMigrationGate.mjs",
        "tests/db/recording-start-abandonment-realpg.test.mjs",
        "tests/db/recording-start-abandonment.integration.test.ts",
        "tests/db/rwt-feedback-fence-realpg.test.mjs",
        "tests/db/feedback-fence-postflight-realpg.test.mjs",
        "tests/db/feedback-fence-open-owner-lock-realpg.test.mjs",
        "tests/db/feedback-fence-teardown-realpg.test.mjs",
        "scripts/feedback-fence-open-lock-db-postflight.sql",
        "scripts/feedback-fence-open-lock-db-preflight.sql",
        "tests/db/run-owned-interrupted-start-recovery-realpg.test.mjs",
        "scripts/run-owned-start-recovery-db-postflight.sql",
        "scripts/lib/runOwnedStartRecoveryReport.mjs",
        "tests/db/run-owned-start-recovery-auth.localstack.mjs",
        "tests/db/run-owned-start-recovery-auth-localstack-plan.test.mjs",
        "scripts/lib/feedbackFenceMigrationPostflight.mjs",
        "scripts/feedback-fence-migration-postflight.mjs",
        "tests/db/account-closure-concurrency-realpg.mjs",
        "tests/db/account-closure-attestation-realpg.mjs",
        "tests/db/account-closure-pending-realpg.mjs",
        "tests/db/account-closure-schema-realpg.mjs",
        "tests/db/account-coaching-admission-realpg.mjs",
        "tests/db/account-completion-realpg.test.mjs",
        "tests/db/account-recording-admission-realpg.mjs",
        "tests/db/deleted-account-save-journal-cleanup-realpg.test.mjs",
        "tests/db/save-journal-restart-runner.mjs",
        "tests/live/helpers/runOwnedCleanup.ts",
        "tests/live/helpers/rwtInterruptedRunRecovery.ts",
        "tests/db/account-closure-tokens.integration.test.ts",
        "tests/db/account-closure-enforcement-full-chain.sql",
        "tests/db/account-closure-denial-control.sql",
        "tests/db/checkout-rejection-recovery.sql",
        "tests/db/checkoutRejectionRecovery.integration.test.ts",
        "tests/db/analytics-observed-rate-full-chain.sql",
        "tests/db/analytics-observed-rate-full-chain.integration.test.ts",
        "tests/db/account-closure-pending-invariants.sql",
        "tests/db/account-recording-admission-invariants.sql",
        "tests/db/account-coaching-admission-invariants.sql",
        "tests/db/account-completion-full-chain-invariants.sql",
        "tests/db/account-completion-billing-full-chain-invariants.sql",
        "tests/db/account-completion-qualification-full-chain-invariants.sql",
        "tests/db/account-completion-qualification-realpg.test.mjs",
        "tests/db/account-completion-never-billed-realpg.test.mjs",
        "tests/db/account-closure-admission-realpg.test.mjs",
        "scripts/deletion-admission-db-postflight.sql",
        "tests/db/claude-spend-realpg.test.mjs",
        "tests/db/coaching-fallback-realpg.test.mjs",
        "scripts/lib/takeCrossesExpiryMigrationPostflight.mjs",
        "scripts/take-crosses-expiry-migration-postflight.mjs",
        "tests/db/coaching-persist-product-access-1900-realpg.test.mjs",
        "scripts/lib/atCapLeaseMigrationPostflight.mjs",
        "scripts/at-cap-lease-migration-postflight.mjs",
        "scripts/lib/atCapFirstCompletionMigrationPostflight.mjs",
        "scripts/at-cap-first-completion-migration-postflight.mjs",
        "tests/db/account-coaching-fence.realpg.mjs",
        "tests/db/account-coaching-local-fence.realpg.mjs",
        "tests/db/account-coaching-expiry-proposal.integration.test.ts",
        "tests/db/account-coaching-fence.integration.test.ts",
        "tests/db/account-completion-fixture.mjs",
        "tests/db/account-closure-pending-fixture.mjs",
        "backend/supabase/functions/get-ai-suggestions/contract.json",
        "backend/supabase/functions/_shared/accountClosureCompletionStatus.ts",
        "backend/supabase/functions/_shared/accountClosureCompletionAdapter.ts",
        "scripts/lib/accountClosure*",
        "scripts/lib/checkoutRejectionGate.mjs",
        "scripts/checkout-rejection-gate.mjs",
        "scripts/account-closure-*-gate.mjs",
        "scripts/goal-sync-test-baseline.sql",
        "tests/db/goal-sync-fresh-stack-replay-realpg.test.mjs",
        "scripts/ci/local-stack-start.sh",
        "tests/billing/user-journey/localStackResources.mjs",
        "tests/db/transcript-points-race-realpg.test.mjs"
    ],
    "partial_apply": [
        "backend/supabase/migrations/20260819120000_complete_session_v2_atomic_retention_1314.sql",
        "scripts/run-db-push-partial-apply-proof.sh",
        "scripts/postflight-gate-1314.sh",
        "scripts/mutation-test-postflight-gate.sh"
    ],
    "feedback_postgrest": [
        "frontend/src/services/issueReportService.ts",
        "backend/supabase/migrations/*user_issue_reports*.sql",
        "backend/supabase/migrations/20260721130000_report_session_ownership_guard.sql",
        "backend/supabase/migrations/20260903140000_feedback_kind_severity_contract.sql",
        "backend/supabase/migrations/20260904150000_share_feedback_redesign.sql",
        "scripts/feedback-postgrest-bootstrap.sh",
        "scripts/goal-sync-postgrest-bootstrap.py",
        "scripts/goal-sync-postgrest-proof.mjs",
        "scripts/goal-sync-db-preflight.sql",
        "scripts/goal-sync-db-postflight.sql",
        "backend/supabase/migrations/*goal_sync_weekly_column_grant_29.sql",
        "backend/supabase/rollbacks/*goal_sync_weekly_column_grant_29.rollback.sql",
        "tests/http/**"
    ],
    "practice_streak": [
        "backend/supabase/migrations/20260730000000_practice_streak.sql",
        "tests/db/practice-streak-bootstrap.sql",
        "tests/db/practice-streak-matrix.sql"
    ],
    "progress": [
        "backend/supabase/migrations/20260731120000_session_progress_evaluations.sql",
        "backend/supabase/migrations/20260731130000_progress_recommendations.sql",
        "tests/db/progress-evaluations-bootstrap.sql",
        "tests/db/progress-evaluations-matrix.sql"
    ],
    "postgrest": [
        "backend/supabase/migrations/20260819120000_complete_session_v2_atomic_retention_1314.sql",
        "backend/supabase/migrations/20260816223606_metrics_only_additive_1306.sql",
        "scripts/run-postgrest-contract-proof.sh",
        "tests/db/atomic-completion-concurrency-realpg.sql"
    ],
    "retention_current": [
        "backend/supabase/migrations/**",
        "backend/supabase/functions/get-ai-suggestions/contract.json",
        "tests/db/**",
        "scripts/lib/**",
        "tests/unit/retentionCurrentContractMatrix.test.js",
        "tests/fixtures/**",
        "package.json",
        "pnpm-lock.yaml"
    ],
    "retention_lint": [
        "backend/supabase/migrations/20261013120000_retention_expiry_without_superuser_1258.sql",
        "backend/supabase/migrations/20261013140000_retention_expiry_typed_empty_array_1258.sql",
        "tests/db/run-retention-expiry-lint-proof.sh",
        "tests/db/retention-expiry-no-superuser-1258.integration.test.ts"
    ],
    "session_policy": [
        "backend/supabase/migrations/20250811062708_initial_schema.sql",
        "backend/supabase/migrations/20250812032300_update_usage_tracking.sql",
        "backend/supabase/migrations/20250819072116_add_accuracy_to_sessions.sql",
        "backend/supabase/migrations/20250825065500_fix_rls_performance_issue.sql",
        "tests/db/session-policy-replay-realpg.mjs"
    ],
    "session_acl": [
        "backend/supabase/migrations/20260819120000_complete_session_v2_atomic_retention_1314.sql",
        "backend/supabase/migrations/20260829120000_retire_complete_session_v1_1306.sql",
        "tests/db/transcript-retention-converge-bootstrap.sql",
        "backend/supabase/migrations/20260801000000_sessions_transcript_state.sql",
        "backend/supabase/migrations/20260803000000_transcript_retention_newest_two.sql",
        "backend/supabase/migrations/20260804000000_transcript_retention_converge_on_save.sql",
        "backend/supabase/migrations/20260816223606_metrics_only_additive_1306.sql",
        "tests/db/stage-b-retire-complete-session-v1.integration.test.ts",
        "tests/db/session-v2-acl-replay-realpg.mjs"
    ],
    "retention_identity": [
        "backend/supabase/migrations/20260801000000_sessions_transcript_state.sql",
        "backend/supabase/migrations/20260803000000_transcript_retention_newest_two.sql",
        "backend/supabase/migrations/20260804000000_transcript_retention_converge_on_save.sql",
        "backend/supabase/migrations/20260805000000_transcript_retention_preflight.sql",
        "backend/supabase/migrations/20260908120000_transcript_retention_newest_one.sql",
        "tests/db/transcript-retention-converge-bootstrap.sql"
    ]
};
export const SHARED_PATHS = [
    ".github/workflows/db-contract-matrix.yml",
    "scripts/db-contract-matrix-scope.mjs"
];
const SHA = /^[a-f0-9]{40}$/u;
const ALL = Object.freeze(Object.fromEntries(Object.keys(SUITE_PATHS).map((id) => [id, true])));
const matches = (path, pattern) => posix.matchesGlob(path, pattern);

export function selectSuites(paths) {
    if (paths.some((path) => SHARED_PATHS.includes(path))) return ALL;
    const selection = Object.fromEntries(Object.entries(SUITE_PATHS)
        .map(([id, patterns]) => [id, paths.some((path) => patterns.some((pattern) => matches(path, pattern)))]));
    return Object.values(selection).some(Boolean) ? selection : ALL;
}

export function selectedSuites({ BASE_SHA, HEAD_SHA }, diff = (args) =>
    execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) {
    if (!SHA.test(BASE_SHA ?? '') || !SHA.test(HEAD_SHA ?? '')) return ALL;
    try {
        return selectSuites(diff(['diff', '--name-only', '-z', '--no-renames', `${BASE_SHA}...${HEAD_SHA}`, '--'])
            .split('\0').filter(Boolean));
    } catch {
        // No verified diff is not permission to skip proof.
        return ALL;
    }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const rows = Object.entries(selectedSuites(process.env)).map(([id, enabled]) => `${id}=${enabled}\n`);
    appendFileSync(process.env.GITHUB_OUTPUT, rows.join(''));
}
