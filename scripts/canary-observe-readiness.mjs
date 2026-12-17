#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { REQUIRED_APPLIED_MIGRATIONS } from './lib/canaryMigrationReadiness.mjs';

// Same encoding as the deployed view contract: canonical, sorted required migration IDs.
export function readinessContractDigest(required) {
    return createHash('sha256').update(JSON.stringify([...required].sort())).digest('hex');
}
export const READINESS_CONTRACT_SHA256 = readinessContractDigest(REQUIRED_APPLIED_MIGRATIONS);
const PROD_DB = 'https://yxlapjuovrsvjswkwnrk.supabase.co';
const SHA = /^[0-9a-f]{40}$/;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/;
const WINDOW_MS = 30_000;
const FUTURE_SKEW_MS = 5_000;
const READINESS_HEADERS = ['contract_sha256', 'observed_at', 'ready'];

function roleFromLegacyKey(key) {
    try {
        const parts = key.split('.');
        if (parts.length !== 3) return null;
        return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
        return null;
    }
}

export async function observeReadiness({ releaseSha, supabaseUrl, anonKey, read = fetch, clock = Date.now }) {
    const hold = (state) => ({ ready: false, state });
    if (!SHA.test(releaseSha ?? '')) return hold('release_unbound');
    if (supabaseUrl !== PROD_DB && supabaseUrl !== PROD_DB + '/') return hold('readiness_configuration_invalid');
    if (typeof anonKey !== 'string' || anonKey.length < 20 || anonKey.length > 2048) return hold('readiness_configuration_invalid');
    const claims = roleFromLegacyKey(anonKey);
    const anon = claims?.role === 'anon' && claims?.ref === 'yxlapjuovrsvjswkwnrk';
    if (!anon && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(anonKey)) return hold('readiness_configuration_invalid');
    try {
        const started = clock();
        const endpoint = new URL('/rest/v1/canary_runtime_readiness_v1', PROD_DB);
        endpoint.searchParams.set('select', READINESS_HEADERS.join(','));
        endpoint.searchParams.set('limit', '2');
        const response = await read(endpoint, {
            method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
            headers: { apikey: anonKey, 'cache-control': 'no-cache, no-store', accept: 'application/json' },
        });
        if (response.status !== 200 || !response.body) return hold('readiness_unavailable');
        const reader = response.body.getReader();
        let size = 0;
        const packets = [];
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > 4096) return hold('readiness_response_invalid');
                packets.push(value);
            }
        } finally {
            void reader.cancel().catch(() => {});
        }
        const rows = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(packets)));
        const row = rows?.[0];
        if (!Array.isArray(rows) || rows.length !== 1 || !row
            || Object.keys(row).sort().join(',') !== READINESS_HEADERS.join(',')
            || typeof row.ready !== 'boolean') return hold('readiness_response_invalid');
        if (row.contract_sha256 !== READINESS_CONTRACT_SHA256) return hold('readiness_contract_mismatch');
        const observed = typeof row.observed_at === 'string' && TIMESTAMP.test(row.observed_at)
            ? Date.parse(row.observed_at) : NaN;
        const now = clock();
        if (!Number.isFinite(observed) || observed < started - FUTURE_SKEW_MS
            || observed < now - WINDOW_MS || observed > now + FUTURE_SKEW_MS) return hold('readiness_observation_stale');
        return row.ready ? { ready: true, state: 'ready' } : hold('prerequisites_missing');
    } catch {
        // Never emit a body, header, provider error, hostname configuration or API key.
        return hold('readiness_unavailable');
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { BOUND_RELEASE_SHA, CANARY_PUBLIC_SUPABASE_URL, CANARY_PUBLIC_SUPABASE_ANON_KEY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
    const result = await observeReadiness({
        releaseSha: BOUND_RELEASE_SHA, supabaseUrl: CANARY_PUBLIC_SUPABASE_URL, anonKey: CANARY_PUBLIC_SUPABASE_ANON_KEY,
    });
    appendFileSync(GITHUB_OUTPUT, `ready=${result.ready}\nstate=${result.state}\n`);
    appendFileSync(GITHUB_STEP_SUMMARY, `### Canary runtime readiness\n\n- Public read-only observation: \`${result.state}\`\n`);
}
