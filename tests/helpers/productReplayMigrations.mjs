// Product replays use bare Postgres, without Supabase's migration ledger.
// Keep the operations-only observer and refresh in their dedicated PostgreSQL and permission proof.
export const OPERATIONS_READINESS_OBSERVER = '20261209023000_canary_runtime_readiness_v1.sql';
const OPERATIONS_READINESS_REFRESH = '20261219020000_refresh_canary_runtime_readiness.sql';

/** @param {string} filename */
export function isProductReplayMigration(filename) {
    return /^\d{8,14}_.+\.sql$/.test(filename) && filename !== OPERATIONS_READINESS_OBSERVER
        && filename !== OPERATIONS_READINESS_REFRESH;
}
