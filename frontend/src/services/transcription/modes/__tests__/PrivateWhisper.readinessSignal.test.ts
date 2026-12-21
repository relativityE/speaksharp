/**
 * @file PrivateWhisper.readinessSignal.test.ts
 * @description The Private readiness signal must not leave a test-named key on a production page.
 *
 * Both Private live proofs held on release a25fc8f6 (run 50709875135): cache at `warm-save` and longform at
 * `final-surface-mock-flag`. Once the Private model was ready, the production page carried
 * `window.__e2e_stt_engine_ready_fired__`, and the release-surface guards correctly treat any `__E2E` key
 * (case-insensitive) as an injected test surface. Nothing read that flag. The guard stays strict; the flag is gone in
 * every build, and the `stt-engine-ready` event (no page-visible key) and the onReady callback still fire.
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

vi.unmock('../PrivateWhisper');

const flags = vi.hoisted(() => ({ isE2E: false }));

vi.mock('../../../../config/TestFlags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../config/TestFlags')>();
  return { ...actual, ENV: new Proxy(actual.ENV, { get: (target, key) => (key === 'isE2E' ? flags.isE2E : Reflect.get(target, key)) }) };
});

vi.mock('@xenova/transformers', () => ({}));
// Decoder assets are not used here; keep Vite from resolving WASM in the isolated evidence copy (as PrivateWhisper.test.ts).
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
  TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
  TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

const mocks = vi.hoisted(() => ({ init: vi.fn(), checkAvailability: vi.fn() }));

vi.mock('../../engines/PrivateSTT', () => {
  const MockPrivateSTT = vi.fn().mockImplementation(() => ({
    init: mocks.init,
    checkAvailability: mocks.checkAvailability,
    transcribe: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    getMetadata: vi.fn().mockReturnValue({ candidateId: 'v2:base.en', engineVersion: 'private_v2', modelName: 'base.en', deviceType: 'browser' }),
    getEngineType: vi.fn().mockReturnValue('transformers-js'),
  }));
  return { PrivateSTT: MockPrivateSTT, createPrivateSTT: vi.fn(() => new MockPrivateSTT()) };
});

import PrivateWhisper from '../PrivateWhisper';
import { Result } from '../types';

/**
 * The release-surface guards' OWN patterns, read from their source rather than copied, so a guard change (or a future
 * marker under another name) cannot drift past this test: longformCredentials.ts `final-surface-mock-flag` and
 * rwtJourney.ts approvedSurfaceFailures `injected`. Fails closed if either pattern can no longer be found.
 */
const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
function guardPattern(file: string, shape: RegExp): RegExp {
  const found = shape.exec(readFileSync(path.join(REPO_ROOT, file), 'utf8'))?.[1];
  if (!found) throw new Error(`${file}: the release-surface guard pattern could not be read`);
  return new RegExp(found, 'i');
}
const FINAL_SURFACE_TEST_KEY = guardPattern('tests/helpers/longformCredentials.ts',
  /Object\.keys\(w\)\.some\(key => \/(\^\(\?:__E2E[^/]*)\/i\.test\(key\)\)\) return 'final-surface-mock-flag'/);
const RWT_SURFACE_TEST_KEY = guardPattern('tests/live/helpers/rwtJourney.ts',
  /injected: Object\.keys\(w\)\.some\(\(k\) => \/([^/]*__E2E[^/]*)\/i\.test\(k\)\)/);
const READY_FLAG = '__e2e_stt_engine_ready_fired__';

async function initReady(): Promise<{ events: number; onReadyCalls: number }> {
  let events = 0;
  const onEvent = () => { events += 1; };
  const onReady = vi.fn();
  window.addEventListener('stt-engine-ready', onEvent);
  try {
    const pw = new PrivateWhisper({ onTranscriptUpdate: vi.fn(), onModelLoadProgress: vi.fn(), onReady, onStatusChange: vi.fn() });
    await pw.init();
  } finally {
    window.removeEventListener('stt-engine-ready', onEvent);
  }
  return { events, onReadyCalls: onReady.mock.calls.length };
}

const guardedKeys = () => Object.keys(window).filter((key) => FINAL_SURFACE_TEST_KEY.test(key) || RWT_SURFACE_TEST_KEY.test(key));

describe('Private readiness signal on a production page', () => {
  beforeEach(() => {
    mocks.init.mockReset().mockResolvedValue(Result.ok('transformers-js'));
    mocks.checkAvailability.mockReset().mockResolvedValue({ isAvailable: true, reason: 'CACHE_HIT', message: 'ready' });
    delete (window as unknown as Record<string, unknown>)[READY_FLAG];
  });

  afterEach(() => {
    flags.isE2E = false;
    delete (window as unknown as Record<string, unknown>)[READY_FLAG];
  });

  it('production build: leaves no key the release-surface guards read as a test surface; event and onReady still fire', async () => {
    flags.isE2E = false;
    const { events, onReadyCalls } = await initReady();
    expect(events).toBe(1);
    expect(onReadyCalls).toBe(1);
    expect(guardedKeys()).toEqual([]);
  });

  it('E2E build: the readiness flag is gone there too; event and onReady still fire', async () => {
    flags.isE2E = true;
    const { events, onReadyCalls } = await initReady();
    expect(events).toBe(1);
    expect(onReadyCalls).toBe(1);
    expect(READY_FLAG in window).toBe(false);
  });

  it('control: the guards\' own source patterns read the former flag as a test surface (so the first test can fail)', () => {
    expect(FINAL_SURFACE_TEST_KEY.source).toContain('__E2E');
    expect(RWT_SURFACE_TEST_KEY.source).toContain('__E2E');
    expect(FINAL_SURFACE_TEST_KEY.test(READY_FLAG)).toBe(true);
    expect(RWT_SURFACE_TEST_KEY.test(READY_FLAG)).toBe(true);
  });
});
