// Product replays use bare Postgres, without Supabase's migration ledger.
// Keep operational migrations in their own PostgreSQL and permission proofs.
export const OPERATIONS_READINESS_OBSERVER = '20261209023000_canary_runtime_readiness_v1.sql';
const OPERATIONS_J1E_RECOVERY = '20261219210000_recover_j1e_completed_take.sql';
const OPERATIONS_READINESS_REFRESH = '20261219020000_refresh_canary_runtime_readiness.sql';

/** @param {string} filename */
export function isProductReplayMigration(filename) {
    return /^\d{8,14}_.+\.sql$/.test(filename) && filename !== OPERATIONS_READINESS_OBSERVER
        && filename !== OPERATIONS_READINESS_REFRESH && filename !== OPERATIONS_J1E_RECOVERY;
}
