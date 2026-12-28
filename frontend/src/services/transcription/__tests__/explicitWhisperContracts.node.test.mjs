import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { importIsolated } from '../../../../../scripts/lib/importIsolated.mjs';

test('runtime resolver requires explicit variant and never infers a tier from a flag', async () => {
  const source = stripTypeScriptTypes(await readFile(new URL('../utils/privateRuntimePath.ts', import.meta.url), 'utf8'));
  const dependencies = {
    './webgpuSupport': { detectWebGPUSupport: async () => ({ supported: true }) },
    './wasmThreads': { computeWasmThreadCount: () => 1, getHardwareThreads: () => 1, isCrossOriginIsolated: () => false },
  };
  const resolve = (await importIsolated(source, { imports: dependencies })).resolvePrivateRuntimePath;
  const options = { webgpuPromotionAllowed: false, turboModelCached: false,
    capabilities: { webgpuAvailable: true } };
  await assert.rejects(resolve({ ...options, v4: { enabled: true, distilEnabled: true } }), /Explicit Whisper variant/);
  for (const variant of ['base_q4', 'distil_q4']) {
    const result = await resolve({ ...options, v4: { enabled: true, variant } });
    assert.equal(result.v4Variant, variant);
    assert.equal(result.provider, 'transformers-js-v4');
  }
  assert.equal((await resolve(options)).provider, 'transformers-js');
});
