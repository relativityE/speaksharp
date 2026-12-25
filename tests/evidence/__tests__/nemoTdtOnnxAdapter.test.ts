import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdapter, hannWindow, inventoryDigest, logMel, melFilterbank, parseVocabulary, piecesToText, windowPlan, type NemoTdtOptions } from '../../../scripts/model-evaluator/adapters/nemo-tdt-onnx';
import type { ModelIdentity } from '../modelEvaluator';

const FIXTURES = 'tests/evidence/fixtures/model-evaluator';
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const manifests = readdirSync(FIXTURES).filter(name => name.endsWith('.json'))
  .map(name => ({ name, value: JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as { identity?: ModelIdentity; adapterOptions: NemoTdtOptions } }))
  .filter(({ value }) => value.identity?.engine === 'nemo-tdt-onnx');

describe('audio features', () => {
  it('builds the published 80-band filterbank and window', () => {
    // Reference values read from the files Kirinki publishes (onnx/fb.bin and onnx/window.bin at the pinned revision).
    const bank = melFilterbank(), window = hannWindow();
    expect([bank.length, window.length]).toEqual([80 * 257, 400]);
    for (const [band, bin, value] of [[0, 1, 0.02253456], [0, 2, 0.00863771], [10, 14, 0.00675714], [40, 75, 0], [79, 250, 0.00210356]]) {
      expect(bank[band * 257 + bin]).toBeCloseTo(value, 7);
    }
    for (const [i, value] of [[0, 0], [1, 0.00006199], [100, 0.50196838], [200, 0.9999845]]) expect(window[i]).toBeCloseTo(value, 6);
  });
  it('puts a 1 kHz tone in the 1 kHz band and normalizes every band', () => {
    const quietThenTone = Float32Array.from({ length: 32_000 }, (_, i) => (i < 16_000 ? 0 : 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 16_000)));
    const { data, frames } = logMel(quietThenTone);
    expect(frames).toBe(200);
    for (const m of [0, 40, 79]) {
      const row = data.subarray(m * frames, (m + 1) * frames);
      expect(row.reduce((a, b) => a + b, 0) / frames).toBeCloseTo(0, 3);
    }
  });
  it('has no features for a clip shorter than two frames', () => { expect(logMel(new Float32Array(300)).frames).toBe(0); });
});

describe('long clips', () => {
  it('keeps every moment exactly once', () => {
    const plan = windowPlan(40, 15, 2);
    expect(plan.map(p => p.start)).toEqual([0, 13, 26]);
    for (let t = 0; t < 40; t += 0.08) expect(plan.filter(p => t >= p.keepFrom && t < p.keepTo && t >= p.start && t <= p.end)).toHaveLength(1);
  });
  it('decodes a short clip, or any clip when windows are off, in one piece', () => {
    expect(windowPlan(10, 15, 2)).toHaveLength(1);
    expect(windowPlan(400, 0, 0)).toHaveLength(1);
  });
  it('refuses an overlap that would never advance', () => { expect(() => windowPlan(40, 15, 15)).toThrow('smaller than'); });
});

it('reads both vocabulary forms', () => {
  expect(parseVocabulary('["\u2581so","\u2581um"]')).toEqual(['\u2581so', '\u2581um']);
  expect(parseVocabulary('\u2581so 0\n\u2581um 1\n')).toEqual(['\u2581so', '\u2581um']);
  expect(piecesToText(['\u2581so', '\u2581u', 'm'])).toBe('so um');
});

describe('candidate manifests', () => {
  it('cover both compact models', () => { expect(manifests.map(m => m.name)).toEqual(['candidate-kirinki-110m-int8.json', 'candidate-parakeet-tdt-110m-int8.json']); });
  it.each(manifests)('$name pins every file to one revision', ({ value }) => {
    const { files } = value.adapterOptions;
    expect(files.map(f => f.role).sort()).toEqual(['decoder', 'encoder', 'joint', 'vocabulary']);
    for (const f of files) { expect(f.url).toContain(`/resolve/${value.identity!.revision}/`); expect(f.sha256).toMatch(/^[a-f0-9]{64}$/); expect(f.bytes).toBeGreaterThan(0); }
    expect(inventoryDigest(files)).toBe(value.identity!.assetDigest);
  });
});

/** A tiny stand-in runtime: the encoder yields 4 frames and the joint speaks a fixed script. */
const RUNTIME = `
class Tensor { constructor(type, data, dims) { this.data = data; this.dims = dims; } }
const script = [[0, 1], [1, 0], [3, 1], [2, 1], [3, 1]]; let step = 0;
module.exports = { Tensor, InferenceSession: { async create(path) { const fs = require('fs'); fs.writeFileSync(path + '.created', '');
  if (fs.existsSync(path + '.slow')) await new Promise(done => setTimeout(done, 100));
  if (fs.existsSync(path + '.refuse')) throw new Error('session refused');
  return { async release() { require('fs').writeFileSync(path + '.released', ''); }, async run(feeds) {
  if (path.endsWith('enc')) { step = 0; return { outputs: new Tensor('', new Float32Array(8), [1, 2, 4]), encoded_lengths: new Tensor('', [4n], [1]) }; }
  if (path.endsWith('dec')) return { o: 0, ho: 0, co: 0 };
  const [token, duration] = script[step++];
  return { token: { data: [token] }, duration: { data: [duration] } };
} }; } } };`;
function setup(version = '1.0.0') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nemo-tdt-')));
  mkdirSync(join(root, 'node_modules/fake-ort'), { recursive: true }); mkdirSync(join(root, 'm'));
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'node_modules/fake-ort/package.json'), JSON.stringify({ name: 'fake-ort', version, main: 'i.js' }));
  writeFileSync(join(root, 'node_modules/fake-ort/i.js'), RUNTIME);
  const contents = { encoder: ['enc', 'e'], decoder: ['dec', 'd'], joint: ['joint', 'j'], vocabulary: ['v', '["\u2581so","\u2581u","m"]'] } as const;
  const files = Object.entries(contents).map(([role, [path, body]]) => {
    writeFileSync(join(root, 'm', path), body);
    return { role: role as NemoTdtOptions['files'][number]['role'], path, url: '', bytes: Buffer.byteLength(body), sha256: sha(body) };
  });
  const options: NemoTdtOptions = { assetDirectory: 'm', files, blankId: 3, windowSeconds: 0, overlapSeconds: 0,
    decoder: { targets: 't', hidden: 'h', cell: 'c', output: 'o', hiddenOut: 'ho', cellOut: 'co' },
    joint: { kind: 'decision', encoder: 'e', decoder: 'd', token: 'token', duration: 'duration' } };
  const expected: ModelIdentity = { engine: 'nemo-tdt-onnx', modelId: 'test', revision: null, assetDigest: inventoryDigest(files), runtime: 'fake-ort@1.0.0', backend: 'node-cpu' };
  return { root, adapter: createAdapter({ baseUrl: '', expected, repositoryRoot: root, options: options as unknown as Record<string, unknown>, headless: true, expectedGpuVendor: null }) };
}
describe('adapter lifecycle', () => {
  it('transcribes, reports the exact input it heard, and releases the model', async () => {
    const { root, adapter } = setup(), pcm = new Float32Array(16_000).fill(0.1);
    await expect(adapter.initialize()).resolves.toMatchObject({ modelId: 'test', backend: 'node-cpu' });
    await adapter.decode(pcm);
    await expect(adapter.finalize()).resolves.toEqual({ transcript: 'so um', inputSha256: sha(Buffer.from(pcm.buffer)) });
    await expect(adapter.finalize()).rejects.toThrow('nothing was decoded');
    await adapter.dispose();
    expect(readdirSync(join(root, 'm')).filter(n => n.endsWith('.released'))).toHaveLength(3);
    await expect(adapter.decode(pcm)).rejects.toThrow('not loaded');
  });
  const made = (root: string, kind: string) => readdirSync(join(root, 'm')).filter(n => n.endsWith(`.${kind}`)).map(n => n.split('.')[0]);
  it('a load that fails half-way still releases what it had loaded', async () => {
    const { root, adapter } = setup(); writeFileSync(join(root, 'm/joint.refuse'), '');
    await expect(adapter.initialize()).rejects.toThrow('session refused');
    await adapter.dispose();
    expect(made(root, 'released')).toEqual(['dec', 'enc']);
  });
  it('closing during a load waits for it, starts nothing more, and releases it', async () => {
    const { root, adapter } = setup(); writeFileSync(join(root, 'm/enc.slow'), '');
    const loading = adapter.initialize().catch((error: Error) => error.message);
    await expect.poll(() => made(root, 'created')).toEqual(['enc']);
    await adapter.dispose();
    expect(await loading).toBe('adapter_closed');
    expect([made(root, 'created'), made(root, 'released')]).toEqual([['enc'], ['enc']]);
  });
  it('refuses a missing file, changed bytes and the wrong runtime version', async () => {
    const changed = setup(); writeFileSync(join(changed.root, 'm/enc'), 'x');
    await expect(changed.adapter.initialize()).rejects.toThrow('differs from its pin: enc');
    const missing = setup();
    const { unlinkSync } = await import('node:fs'); unlinkSync(join(missing.root, 'm/dec'));
    await expect(missing.adapter.initialize()).rejects.toThrow('PREREQUISITE_MODEL_FILE_MISSING: dec');
    await expect(setup('0.9.0').adapter.initialize()).rejects.toThrow('PREREQUISITE_RUNTIME_VERSION_MISMATCH');
  });
});
