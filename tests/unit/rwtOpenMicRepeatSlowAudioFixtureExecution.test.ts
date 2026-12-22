// @vitest-environment node
// J1.b pace proof (PO 2026-12-22): the repeat take C's slower in-band recording is a pinned binary test input. This consumer drives
// it through both actual readers (the checksum-verified loader and the repeat mic source that serves it to the page), proves
// the bytes served are the pinned bytes, and proves a changed recording is refused by the loader's fixture gate.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const fixtureFile = 'tests/fixtures/rwt/open_mic_repeat_slow_tts.wav';
const fixturePath = path.resolve(fixtureFile);
const bytes = readFileSync(fixturePath);
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const assertion = 'open-mic slower repeat recording drives both actual readers, serves its pinned bytes and rejects changed audio';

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
  vi.doMock('node:fs/promises', async (original) => {
    const fsp = await original<typeof import('node:fs/promises')>();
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
    const source = await import('../live/helpers/rwtRepeatMicSource');
    const loaded = journey.loadRwtFixture('open_mic_repeat_slow_tts');
    let handler: ((route: { fulfill: (o: { body: Buffer }) => void }) => unknown) | undefined;
    let served: Buffer | undefined;
    const page = {
      route: async (_glob: string, h: typeof handler) => { handler = h; },
      evaluate: async () => 1,
    };
    await source.armRepeatMicSource(page as never, loaded.path);
    await handler?.({ fulfill: ({ body }) => { served = body; } });
    return {
      reads,
      key: loaded.key,
      manifestSha256: loaded.entry.sha256,
      servedSha256: served ? sha(served) : null,
    };
  } finally {
    vi.doUnmock('node:fs');
    vi.doUnmock('node:fs/promises');
    vi.resetModules();
  }
}

it('open-mic slower repeat recording drives both actual readers, serves its pinned bytes and rejects changed audio', async () => {
  const positive = await consume();
  expect(positive.reads).toEqual([fixtureFile, fixtureFile]);
  expect(positive.key).toBe('open_mic_repeat_slow_tts');
  expect(positive.manifestSha256).toBe(sha(bytes));
  expect(positive.servedSha256).toBe(sha(bytes));

  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 0xff;
  await expect(consume(changed)).rejects.toThrow(/FIXTURE GATE: open_mic_repeat_slow_tts\.wav sha256/);

  const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING || 'null');
  if (binding?.fixture?.fixtureFile === fixtureFile) {
    writeFileSync(binding.fixture.witnessFile, JSON.stringify({
      schemaVersion: 4, phaseId: binding.phaseId, bindingSha256: sha(JSON.stringify(binding)),
      fixtureFile, fixtureSha256: sha(bytes), assertion,
      positive, changedRejected: true,
    }));
  }
});
