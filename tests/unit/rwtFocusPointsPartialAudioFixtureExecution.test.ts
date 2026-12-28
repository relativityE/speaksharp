// @vitest-environment node
// PO 2026-12-27: the partial Focus Points recording (points partly made, left out and contradicted, no counting words) is a pinned binary test input. This consumer drives it through
// both actual readers (the checksum-verified loader and the audio swap that serves it to the page), proves the bytes
// served are the pinned bytes, and proves a changed recording is refused by the loader's fixture gate.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const fixtureFile = 'tests/fixtures/rwt/focus_points_partial_tts.wav';
const fixturePath = path.resolve(fixtureFile);
const bytes = readFileSync(fixturePath);
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const assertion = 'partial Focus Points recording drives both actual readers, serves its pinned bytes and rejects changed audio';

async function consume(replacement?: Buffer) {
  const reads: string[] = [];
  const record = (file: unknown) => path.resolve(String(file)) === fixturePath;
  vi.resetModules();
  vi.doMock('node:fs', async (original) => {
    const fs = await original<typeof import('node:fs')>();
    return { ...fs, readFileSync: (...args: Parameters<typeof readFileSync>) => {
      if (record(args[0])) {
        reads.push(fixtureFile);
        if (replacement !== undefined) return replacement;
      }
      return Reflect.apply(fs.readFileSync, fs, args);
    } };
  });
  vi.doMock('fs/promises', async (original) => {
    const fsp = await original<typeof import('fs/promises')>();
    return { ...fsp, readFile: async (...args: Parameters<typeof fsp.readFile>) => {
      if (record(args[0])) {
        reads.push(fixtureFile);
        if (replacement !== undefined) return replacement;
      }
      return Reflect.apply(fsp.readFile, fsp, args);
    } };
  });
  try {
    const journey = await import('../live/helpers/rwtJourney');
    const stream = await import('../live/helpers/fixtureAudioStream');
    const loaded = journey.loadRwtFixture('focus_points_partial_tts');
    // Nightly 51690450753: the swap serves its bytes as base64 in the page evaluate, never through a route (no route method here).
    let served: Buffer | undefined;
    const page = {
      evaluate: async (_fn: unknown, fixtureBase64: string) => { served = Buffer.from(fixtureBase64, 'base64'); return 1; },
    };
    await stream.swapFixtureAudio(page as never, loaded.path);
    return {
      reads,
      key: loaded.key,
      manifestSha256: loaded.entry.sha256,
      servedSha256: served ? sha(served) : null,
    };
  } finally {
    vi.doUnmock('node:fs');
    vi.doUnmock('fs/promises');
    vi.resetModules();
  }
}

it('partial Focus Points recording drives both actual readers, serves its pinned bytes and rejects changed audio', async () => {
  const positive = await consume();
  expect(positive.reads).toEqual([fixtureFile, fixtureFile]);
  expect(positive.key).toBe('focus_points_partial_tts');
  expect(positive.manifestSha256).toBe(sha(bytes));
  expect(positive.servedSha256).toBe(sha(bytes));

  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 0xff;
  await expect(consume(changed)).rejects.toThrow(/FIXTURE GATE: focus_points_partial_tts\.wav sha256/);

  const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING || 'null');
  if (binding?.fixture?.fixtureFile === fixtureFile) {
    writeFileSync(binding.fixture.witnessFile, JSON.stringify({
      schemaVersion: 4, phaseId: binding.phaseId, bindingSha256: sha(JSON.stringify(binding)),
      fixtureFile, fixtureSha256: sha(bytes), assertion,
      positive, changedRejected: true,
    }));
  }
});
