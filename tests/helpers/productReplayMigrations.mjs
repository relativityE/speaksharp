// Product replays use bare Postgres, without Supabase's migration ledger.
// Keep the operations-only observer in its dedicated PostgreSQL and permission proof.
export const OPERATIONS_READINESS_OBSERVER = '20261209023000_canary_runtime_readiness_v1.sql';

/** @param {string} filename */
export function isProductReplayMigration(filename) {
    return /^\d{8,14}_.+\.sql$/.test(filename) && filename !== OPERATIONS_READINESS_OBSERVER;
}
