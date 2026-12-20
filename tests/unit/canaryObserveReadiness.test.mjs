import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { observeReadiness, readinessContractDigest, READINESS_CONTRACT_SHA256 } from '../../scripts/canary-observe-readiness.mjs';

import { REQUIRED_APPLIED_MIGRATIONS } from '../../scripts/lib/canaryMigrationReadiness.mjs';

const now = Date.parse('2026-12-09T05:00:00Z');
const db = 'https://yxlapjuovrsvjswkwnrk.supabase.co';
const auth = 'sb_publishable_test_synthetic_only';
const args = { releaseSha: 'a'.repeat(40), supabaseUrl: db, anonKey: auth, clock: () => now };
const observerSql = readFileSync(new URL('../../backend/supabase/migrations/20261219020000_refresh_canary_runtime_readiness.sql', import.meta.url), 'utf8');
const sqlDigest = observerSql.match(/select '([0-9a-f]{64})'::text as contract_sha256/)?.[1];
const sqlSet = [...(observerSql.match(/unnest\(array\[([^\]]+)\]/)?.[1] ?? '').matchAll(/'(\d{14})'/g)].map((match) => match[1]);
const row = { contract_sha256: sqlDigest, observed_at: new Date(now).toISOString(), ready: true };
const reply = (value, status = 200) => new globalThis.Response(JSON.stringify(value), { status });

test('readiness digest is order-independent and an added prerequisite invalidates an older view', () => {
    const current = [...REQUIRED_APPLIED_MIGRATIONS];
    assert.deepEqual([...sqlSet].sort(), [...current].sort());
    assert.equal(sqlDigest, readinessContractDigest(sqlSet));
    assert.equal(READINESS_CONTRACT_SHA256, readinessContractDigest(current));
    assert.equal(readinessContractDigest(current.toReversed()), READINESS_CONTRACT_SHA256);
    const extra = '99999999999999';
    assert.ok(!current.includes(extra));
    assert.notEqual(readinessContractDigest([...current, extra]), READINESS_CONTRACT_SHA256);
});

test('fresh public readiness aligns qualified served SHA with a single bounded GET', async () => {
    let called = 0;
    const result = await observeReadiness({ ...args, read: async (url, init) => {
        called++;
        assert.equal(url.origin, db);
        assert.equal(url.pathname, '/rest/v1/canary_runtime_readiness_v1');
        assert.equal(url.searchParams.get('select'), 'contract_sha256,observed_at,ready');
        assert.equal(url.searchParams.get('limit'), '2');
        assert.equal(init.method, 'GET');
        assert.equal(init.redirect, 'error');
        assert.equal(init.cache, 'no-store');
        assert.equal(init.headers.apikey, auth);
        assert.equal(init.headers.Authorization, undefined);
        return reply([row]);
    } });
    assert.deepEqual(result, { ready: true, state: 'ready' });
    assert.equal(called, 1);
});

for (const [label, changes, state] of [
    ['unbound release', { releaseSha: '' }, 'release_unbound'],
    ['wrong provider project', { supabaseUrl: 'https://fake.supabase.co' }, 'readiness_configuration_invalid'],
    ['privileged key type', { anonKey: 'sb_secret_test_synthetic_only' }, 'readiness_configuration_invalid'],
    ['service-role JWT', { anonKey: 'a.' + Buffer.from(JSON.stringify({ role: 'service_role', ref: 'yxlapjuovrsvjswkwnrk' })).toString('base64url') + '.b' }, 'readiness_configuration_invalid'],
]) {
    test(`public observer refuses ${label} without any provider call`, async () => {
        let called = 0;
        const result = await observeReadiness({ ...args, ...changes, read: async () => { called++; return reply([row]); } });
        assert.deepEqual(result, { ready: false, state });
        assert.equal(called, 0);
    });
}

for (const [label, value, state] of [
    ['missing prerequisites', [{ ...row, ready: false }], 'prerequisites_missing'],
    ['drifted readiness contract', [{ ...row, contract_sha256: '0'.repeat(64) }], 'readiness_contract_mismatch'],
    ['stale readiness timestamp', [{ ...row, observed_at: new Date(now - 60_000).toISOString() }], 'readiness_observation_stale'],
    ['future readiness timestamp', [{ ...row, observed_at: new Date(now + 60_000).toISOString() }], 'readiness_observation_stale'],
    ['invalid readiness timestamp', [{ ...row, observed_at: 'now' }], 'readiness_observation_stale'],
    ['duplicate rows', [row, row], 'readiness_response_invalid'],
    ['extra provider fields', [{ ...row, unexpected: 'not-for-output' }], 'readiness_response_invalid'],
    ['oversize provider body', [{ ...row, unexpected: 'a'.repeat(5000) }], 'readiness_response_invalid'],
]) {
    test(`public observer holds on ${label}`, async () => {
        assert.deepEqual(await observeReadiness({ ...args, read: async () => reply(value) }), { ready: false, state });
    });
}

test('public observer does not report provider error details or give a green if the view is missing', async () => {
    assert.deepEqual(await observeReadiness({ ...args, read: async () => reply({ message: 'never report provider payload' }, 404) }),
        { ready: false, state: 'readiness_unavailable' });
    assert.deepEqual(await observeReadiness({ ...args, read: async () => { throw new Error('never report provider error'); } }),
        { ready: false, state: 'readiness_unavailable' });
});
