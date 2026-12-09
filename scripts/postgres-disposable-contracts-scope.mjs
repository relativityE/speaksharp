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
    ]
};
export const SHARED_PATHS = [
    ".github/workflows/postgres-disposable-contracts.yml",
    "scripts/postgres-disposable-contracts-scope.mjs"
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
