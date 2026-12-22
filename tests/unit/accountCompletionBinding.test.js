// Binding prerequisite: the prepared manifest is exactly what the deployed worker verifies, and anything short of
// independently agreeing identity evidence prepares nothing. Synthetic values only.
import { describe, expect, it } from 'vitest';
import { createWorkerScopePort, prepareAccountCompletionBinding } from '../../scripts/lib/accountCompletionBinding.mjs';
import { ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, readAccountClosureCompletionRuntimeBinding }
  from '../../backend/supabase/functions/_shared/accountClosureCompletionRuntimeBinding.ts';

const projectId = 'abcdefghijklmnopqrst';
const context = { candidateSha: 'a'.repeat(40), configDigest: 'b'.repeat(64), migrationDigest: ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256,
  projectId, targetUrl: `https://${projectId}.supabase.co` };
const evidence = (over = {}) => ({
  pin: { function: 'account-closure', id: '0f8f6b1e-1111-4222-8333-444455556666', version: 41, candidateSha: context.candidateSha, ...over.pin },
  observed: { function: 'account-closure', projectId, deploymentId: `${projectId}_0f8f6b1e-1111-4222-8333-444455556666_41`, ...over.observed },
});
const workerEnv = (prepared, over = {}) => name => ({ ACCOUNT_COMPLETION_RUNTIME_BINDING: prepared.manifestJson,
  SUPABASE_URL: context.targetUrl, DENO_DEPLOYMENT_ID: prepared.deploymentId, ...over })[name];

describe('account completion binding prerequisite', () => {
  it('prepares exactly the manifest the deployed worker accepts, and the same scope the worker computes', async () => {
    const prepared = prepareAccountCompletionBinding({ evidence: evidence(), ...context });
    const binding = await readAccountClosureCompletionRuntimeBinding(workerEnv(prepared));
    expect(binding).toEqual({ projectId, environment: 'production', url: context.targetUrl, scopeDigest: prepared.scopeDigest });
    expect(Object.keys(prepared).sort()).toEqual(['deploymentId', 'manifestJson', 'scopeDigest']);
  });

  it('a manifest prepared for one worker is refused by any other worker (stale after a redeploy)', async () => {
    const prepared = prepareAccountCompletionBinding({ evidence: evidence(), ...context });
    await expect(readAccountClosureCompletionRuntimeBinding(workerEnv(prepared,
      { DENO_DEPLOYMENT_ID: `${projectId}_0f8f6b1e-1111-4222-8333-444455556666_42` }))).rejects.toThrow('account_completion_runtime_unavailable');
    await expect(readAccountClosureCompletionRuntimeBinding(workerEnv(prepared,
      { ACCOUNT_COMPLETION_RUNTIME_BINDING: undefined }))).rejects.toThrow('account_completion_runtime_unavailable');
  });

  it.each([
    ['no evidence', undefined],
    ['no worker report', { pin: evidence().pin }],
    ['no pin', { observed: evidence().observed }],
    ['another function pinned', evidence({ pin: { function: 'stripe-webhook' } })],
    ['another function reporting', evidence({ observed: { function: 'stripe-webhook' } })],
    ['another project reporting', evidence({ observed: { projectId: 'zzzzzzzzzzzzzzzzzzzz' } })],
    ['pin and report disagree on version', evidence({ pin: { version: 42 } })],
    ['report is not this project\'s worker', evidence({ observed: { deploymentId: 'other_0f8f6b1e-1111-4222-8333-444455556666_41' } })],
    ['guessed identity with no version', evidence({ pin: { version: undefined } })],
  ])('prepares nothing when identity is unverified: %s', (_label, ev) => {
    expect(() => prepareAccountCompletionBinding({ evidence: ev, ...context })).toThrow('ACCOUNT_COMPLETION_BINDING_IDENTITY_UNVERIFIED');
  });

  it('prepares nothing for another release, a malformed context or a non-production target', () => {
    expect(() => prepareAccountCompletionBinding({ evidence: evidence({ pin: { candidateSha: 'c'.repeat(40) } }), ...context }))
      .toThrow('ACCOUNT_COMPLETION_BINDING_WRONG_RELEASE');
    for (const over of [{ candidateSha: 'main' }, { configDigest: 'x' }, { migrationDigest: '' }, { projectId: 'Bad_Project' }]) {
      expect(() => prepareAccountCompletionBinding({ evidence: evidence(), ...context, ...over })).toThrow('ACCOUNT_COMPLETION_BINDING_CONTEXT_INVALID');
    }
    for (const targetUrl of ['http://abcdefghijklmnopqrst.supabase.co', 'https://other.supabase.co', `https://${projectId}.supabase.co/x`,
      `https://${projectId}.supabase.co:8443`, `https://u:p@${projectId}.supabase.co`, 'http://127.0.0.1:54321', 'not a url']) {
      expect(() => prepareAccountCompletionBinding({ evidence: evidence(), ...context, targetUrl })).toThrow('ACCOUNT_COMPLETION_BINDING_TARGET_INVALID');
    }
  });

  it('every input is bound: changing any one changes the scope', () => {
    const base = prepareAccountCompletionBinding({ evidence: evidence(), ...context }).scopeDigest;
    const v42 = { pin: { version: 42 }, observed: { deploymentId: `${projectId}_0f8f6b1e-1111-4222-8333-444455556666_42` } };
    expect(prepareAccountCompletionBinding({ evidence: evidence(v42), ...context }).scopeDigest).not.toBe(base);
    expect(prepareAccountCompletionBinding({ evidence: evidence(), ...context, configDigest: 'd'.repeat(64) }).scopeDigest).not.toBe(base);
    expect(prepareAccountCompletionBinding({ evidence: evidence(), ...context, migrationDigest: 'e'.repeat(64) }).scopeDigest).not.toBe(base);
  });

  it('the scope port takes fresh evidence each time and refuses a scope that went stale', async () => {
    let current = evidence(); let reads = 0;
    const expected = prepareAccountCompletionBinding({ evidence: current, ...context }).scopeDigest;
    const port = createWorkerScopePort({ acquireEvidence: async () => { reads += 1; return current; }, context, expectedScopeDigest: expected });
    expect(await port()).toBe(expected);
    current = evidence({ pin: { version: 42 }, observed: { deploymentId: `${projectId}_0f8f6b1e-1111-4222-8333-444455556666_42` } });
    await expect(port()).rejects.toThrow('ACCOUNT_COMPLETION_BINDING_STALE');
    expect(reads).toBe(2);
    const failing = createWorkerScopePort({ acquireEvidence: async () => { throw new Error('READ_REFUSED'); }, context });
    await expect(failing()).rejects.toThrow('READ_REFUSED');
  });
});
