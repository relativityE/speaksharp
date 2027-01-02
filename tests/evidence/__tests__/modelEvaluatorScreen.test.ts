// One line per model, the shared adapter, and the fixed screen rules. No model and no network.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createAdapter, createGeneralAdapter, piecesOf, recognizerConfig, withoutMarks, type GeneralRuntime } from '../../../scripts/model-evaluator/adapters/general';
import type { AdapterContext } from '../../../scripts/model-evaluator/adapter';
import { startMemoryMeter, treeBytes } from '../../../scripts/model-evaluator/memory';
import { checkEntry, filesFor, GENERAL_RUNTIME, listedModels, manifestFor, parseAddress, resolveModel, type GeneralOptions, type HubListing } from '../../../scripts/model-evaluator/models';
import { ensureModelFiles, type OwnedFile } from '../../../scripts/model-evaluator/preflight';
import { measureArm, reasonsAgainst, screenTable, sentenceErrors, type ScreenReport } from '../../../scripts/model-evaluator/screen';

const SHA = 'c'.repeat(40), SR = 16_000;
const listing = (...names: string[]): HubListing => ({ sha: SHA, siblings: names.map((rfilename) => ({ rfilename, size: 10, ...(rfilename.endsWith('.onnx') ? { blobId: 'x', lfs: { sha256: 'a'.repeat(64) } } : { blobId: 'b'.repeat(40) }) })) });
const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

const entry = (more: Record<string, unknown> = {}) => ({ address: `a/b@${SHA}`, type: 'transducer', streaming: false, decoding: 'greedy_search', ...more });
const without = (key: string) => Object.fromEntries(Object.entries(entry()).filter(([name]) => name !== key));
const TRANSDUCER = ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'];

describe('one entry adds a model', () => {
  it('needs an exact address', () => {
    expect(parseAddress(`a/b/c/d@${SHA}`)).toEqual({ repo: 'a/b', folder: 'c/d', revision: SHA });
    for (const bad of ['a', 'a/b', 'a/b@main', `a/b/../c@${SHA}`, `https://x.y/a/b@${SHA}`, `a/b?x=1@${SHA}`, `a/..@${SHA}`]) expect(() => parseAddress(bad)).toThrow('MODEL_ADDRESS_INVALID');
  });
  it('accepts what is fully declared', () => {
    expect(checkEntry('m', entry())).toEqual(entry());
    expect(checkEntry('m', entry({ streaming: true, decoding: 'modified_beam_search', maxActivePaths: 4 }))).toMatchObject({ maxActivePaths: 4 });
  });
  it.each(['address', 'type', 'streaming', 'decoding'])('refuses an entry that does not state its %s', (key) => {
    expect(() => checkEntry('m', without(key))).toThrow(new RegExp(`must state: ${key}`));
  });
  it.each([
    ['an unknown setting', entry({ speed: 'fast' }), 'unknown settings: speed'],
    ['an unknown type', entry({ type: 'tdnn2' }), 'does not support'],
    ['a type named like a built-in', entry({ type: 'constructor' }), 'does not support'],
    ['streaming as text', entry({ streaming: 'yes' }), 'true or false'],
    ['a type that cannot stream', entry({ type: 'whisper', streaming: true }), 'cannot stream'],
    ['an unknown decoding', entry({ decoding: 'best' }), 'needs decoding'],
    ['beam search on another type', entry({ type: 'whisper', decoding: 'modified_beam_search', maxActivePaths: 4 }), 'only for transducer'],
    ['beam search with no width', entry({ decoding: 'modified_beam_search' }), 'maxActivePaths'],
    ['a width nothing uses', entry({ maxActivePaths: 4 }), 'maxActivePaths'],
    ['a bare address', `a/b@${SHA}`, 'must be a manifest path'],
  ])('refuses %s', (_what, value, why) => { expect(() => checkEntry('m', value)).toThrow(why); });

  it.each([
    ['a transducer', 'transducer', ['encoder-1.int8.onnx', 'encoder-1.onnx', 'decoder-1.onnx', 'joiner-1.onnx', 'tokens.txt'], 'encoder-1.int8.onnx'],
    ['a whisper', 'whisper', ['x-encoder.int8.onnx', 'x-decoder.int8.onnx', 'x-tokens.txt'], 'x-encoder.int8.onnx'],
    ['a two-file moonshine', 'moonshine', ['encoder_model.ort', 'decoder_model_merged.ort', 'tokens.txt'], 'encoder_model.ort'],
    ['a four-file moonshine', 'moonshine', ['preprocess.onnx', 'encode.int8.onnx', 'uncached_decode.int8.onnx', 'cached_decode.int8.onnx', 'tokens.txt'], 'encode.int8.onnx'],
  ])('finds the files %s needs', (_what, type, names, encoder) => { expect(filesFor({ address: 'a/b', type }, names).encoder).toBe(encoder); });
  it('takes every file from the same cut of a model', () => {
    const names = ['left-128', 'left-64'].flatMap((cut) => [`decoder-${cut}.int8.onnx`, `joiner-${cut}.int8.onnx`]).concat('encoder-left-64.int8.onnx', 'tokens.txt');
    expect(filesFor({ address: 'a/b', type: 'transducer' }, names)).toEqual({ encoder: 'encoder-left-64.int8.onnx', decoder: 'decoder-left-64.int8.onnx', joiner: 'joiner-left-64.int8.onnx', tokens: 'tokens.txt' });
  });
  it('fails clearly when the files do not fit the declared type, whatever the page is called', () => {
    expect(() => filesFor({ address: 'a/whisper', type: 'whisper' }, TRANSDUCER)).toThrow(/MODEL_FILES_DO_NOT_FIT: a\/whisper is declared as whisper/);
    expect(() => filesFor({ address: 'a/b', type: 'transducer' }, ['model.safetensors'])).toThrow(/encoder \+ decoder \+ joiner \+ tokens.*model\.safetensors/);
  });
  it('the name never decides anything: only the declaration does', () => {
    const page = listing(...TRANSDUCER), run = (name: string, streaming: boolean) => manifestFor(name, checkEntry(name, entry({ address: `a/whisper-streaming@${SHA}`, streaming })), page).adapterOptions;
    expect([run('streaming-x', false).streaming, run('x', true).streaming, run('whisper', false).type]).toEqual([false, true, 'transducer']);
  });
  it('resolves to the pinned revision, the runtime, the declared settings, and every file with its size and hash', () => {
    const page = listing('config.json', 'big/encoder.onnx', ...TRANSDUCER.map((name) => `small/${name}`));
    const manifest = manifestFor('m', checkEntry('m', entry({ address: `a/b/small@${SHA}`, decoding: 'modified_beam_search', maxActivePaths: 4 })), page);
    expect(manifest.identity).toMatchObject({ modelId: 'a/b/small', revision: SHA, runtime: GENERAL_RUNTIME });
    expect(manifest.adapterOptions).toMatchObject({ type: 'transducer', streaming: false, decoding: 'modified_beam_search', maxActivePaths: 4 });
    expect(manifest.adapterOptions.files.map((f) => [f.path, f.url, f.bytes, f.gitSha1 ?? f.sha256])).toEqual(TRANSDUCER.map((name) =>
      [name, `https://huggingface.co/a/b/resolve/${SHA}/small/${name}`, 10, name.endsWith('.onnx') ? 'a'.repeat(64) : 'b'.repeat(40)]));
  });
  it('refuses an unknown name, a missing page and a page that answers with another version, and uses no network for a bad entry', async () => {
    const run = (name: string, fetcher: typeof fetch, value: unknown = entry()) => resolveModel(process.cwd(), name, { fetcher, log: () => {}, listed: { m: value } });
    const never = vi.fn();
    await expect(run('nope', never as unknown as typeof fetch)).rejects.toThrow(/NO_SUCH_MODEL.*models\.json/);
    await expect(run('m', never as unknown as typeof fetch, without('type'))).rejects.toThrow('must state: type');
    expect(never).not.toHaveBeenCalled();
    await expect(run('m', answer({}, 404))).rejects.toThrow('MODEL_NOT_FOUND');
    await expect(run('m', answer({ ...listing(...TRANSDUCER), sha: 'd'.repeat(40) }))).rejects.toThrow('MODEL_REVISION_DIFFERS');
  });
  it('every model in the list is fully declared, or names a manifest that exists', () => {
    const wrong = Object.entries(listedModels(process.cwd())).filter(([name, value]) => (typeof value === 'string' ? !existsSync(value) : !checkEntry(name, value)));
    expect(wrong).toEqual([]);
  });
  it('offers each declared transducer with one guess and with 4 paths, from the same exact files', () => {
    const list = JSON.parse(readFileSync('scripts/model-evaluator/models.json', 'utf8')) as Record<string, Record<string, unknown>>;
    for (const [one, four] of [['parakeet-110m', 'parakeet-110m-4-paths'], ['streaming-zipformer', 'streaming-zipformer-4-paths'], ['peel-listen-71mb-one-guess', 'peel-listen-71mb']]) {
      expect(list[one].decoding).toBe('greedy_search');
      expect(list[four]).toEqual({ ...list[one], decoding: 'modified_beam_search', maxActivePaths: 4 });
    }
  });
  it('knows which manifests run in the app page', async () => {
    const where = async (name: string) => (await resolveModel(process.cwd(), name, { listed: { [name]: `tests/evidence/fixtures/model-evaluator/candidate-${name}.json` } })).browser;
    expect([await where('granite-turboctc'), await where('parakeet-tdt-110m-int8')]).toEqual([true, false]);
  });
  it('checks a small text file by the hash its page gives', async () => {
    const root = mkdtempSync(join(tmpdir(), 'git-hash-')), text = 'a 0\n', owned: OwnedFile[] = [];
    const file = { path: 'tokens.txt', url: 'https://x.invalid/tokens.txt', bytes: 4, sha256: '', gitSha1: createHash('sha1').update(`blob 4\0${text}`).digest('hex') };
    const options = { download: true, floor: { minFreeBytes: 1, freeBytes: async () => 1e12 }, owned, log: () => {}, fetcher: (async () => new Response(text)) as unknown as typeof fetch };
    try {
      await ensureModelFiles(root, { assetDirectory: '.cache/m', files: [file] }, options);
      expect(readFileSync(join(root, '.cache/m/tokens.txt'), 'utf8')).toBe(text);
      await expect(ensureModelFiles(root, { assetDirectory: '.cache/n', files: [{ ...file, gitSha1: 'f'.repeat(40) }] }, options)).rejects.toThrow('PREFLIGHT_DOWNLOAD_MISMATCH');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

const tone = (seconds: number, level = 0.3) => Float32Array.from({ length: seconds * SR }, (_, i) => level * Math.sin(i / 5));
const options = (more: Partial<GeneralOptions> = {}): GeneralOptions => ({ assetDirectory: '.cache/m', files: [], type: 'transducer', streaming: false, decoding: 'greedy_search', roles: { encoder: 'e.onnx', decoder: 'd.onnx', joiner: 'j.onnx', tokens: 't.txt' }, ...more });
const context = (more: Partial<GeneralOptions> = {}, root = '/r'): AdapterContext => ({ baseUrl: '', expected: { engine: 'sherpa-onnx', modelId: 'm', revision: SHA, assetDigest: 'd', runtime: GENERAL_RUNTIME, backend: 'wasm' }, repositoryRoot: root,
  options: options(more) as unknown as Record<string, unknown>, headless: true, expectedGpuVendor: null });

describe('the shared adapter', () => {
  const fake = (says?: string) => {
    const heard: number[] = [], freed: string[] = [];
    const recognizer = (kind: string) => () => { let waiting = 0; return {
      createStream: () => ({ acceptWaveform: (_rate: number, samples: Float32Array) => { heard.push(samples.length); waiting = 1; }, inputFinished: () => { waiting = 1; }, free: () => { freed.push('stream'); } }),
      isReady: () => waiting > 0, decode: () => { waiting = 0; }, getResult: () => ({ text: says ?? ` ${kind} ` }), free: () => { freed.push('model'); } }; };
    return { heard, freed, load: () => ({ version: GENERAL_RUNTIME.split('@')[1], runtime: { createOfflineRecognizer: recognizer('whole'), createOnlineRecognizer: recognizer('live') } as GeneralRuntime }) };
  };
  it('hands the runtime each file by its job and every setting as declared', () => {
    const pathOf = (file: string) => `/m/${file}`;
    expect(recognizerConfig(options(), pathOf)).toMatchObject({ decodingMethod: 'greedy_search', modelConfig: { transducer: { encoder: '/m/e.onnx', decoder: '/m/d.onnx', joiner: '/m/j.onnx' }, tokens: '/m/t.txt', numThreads: 1 } });
    expect(recognizerConfig(options({ decoding: 'modified_beam_search', maxActivePaths: 6 }), pathOf)).toMatchObject({ decodingMethod: 'modified_beam_search', maxActivePaths: 6 });
    expect(recognizerConfig(options({ type: 'zipformerCtc', streaming: true, roles: { model: 'm.onnx', tokens: 't.txt' } }), pathOf)).toMatchObject({ enableEndpoint: 0, modelConfig: { zipformer2Ctc: { model: '/m/m.onnx' } } });
  });
  it('decodes a whole take, gives short sound a full second, and frees everything', async () => {
    const { heard, freed, load } = fake(), adapter = createGeneralAdapter(load)(context());
    await expect(adapter.initialize()).resolves.toMatchObject({ modelId: 'm' });
    const pcm = tone(0.5);
    await adapter.decode(pcm);
    expect(await adapter.finalize()).toEqual({ transcript: 'whole', rawTranscript: ' whole ', inputSha256: createHash('sha256').update(Buffer.from(pcm.buffer)).digest('hex') });
    await expect(adapter.finalize()).rejects.toThrow('nothing was decoded');
    await adapter.dispose();
    expect([heard, freed]).toEqual([[SR], ['stream', 'model']]);
  });
  it('hands over the raw text beside the text it read, and drops no phrase from either', async () => {
    const said = 'hey <cap> peel <,> [thank you] <hello>', adapter = createGeneralAdapter(fake(said).load)(context());
    await adapter.initialize();
    await adapter.decode(tone(1));
    expect(await adapter.finalize()).toMatchObject({ transcript: 'hey peel, [thank you] <hello>', rawTranscript: said });
  });
  it('feeds a streaming model as if it were live, and times what is left after the last sound', async () => {
    const { heard, load } = fake(), adapter = createGeneralAdapter(load)(context({ streaming: true }));
    await adapter.initialize(); await adapter.decode(tone(1));
    expect((await adapter.finalize()).transcript).toBe('live');
    expect(heard).toEqual(Array(5).fill(SR / 5));
    expect(await adapter.executionEvidence!()).toMatchObject({ streaming: true, decodes: 1, afterLastSoundMs: [expect.any(Number)] });
  });
  it('leaves out the marks some models write, and keeps every word, fillers included', () => {
    expect(withoutMarks('um <cap> <,> hey <cap> peel <,> it <upp> works<.> <unk>')).toBe('um, hey peel, it works.');
    expect(withoutMarks(' So, uh, ten < twenty ')).toBe('So, uh, ten < twenty');
    // Only the marks the model's own code names are read: a word in angle brackets is not made to disappear.
    expect(withoutMarks('hey <thanks> <cap> peel')).toBe('hey <thanks> peel');
  });
  it('refuses another runtime version', async () => {
    const { load } = fake();
    await expect(createGeneralAdapter(() => ({ ...load(), version: '1.0.0' }))(context()).initialize()).rejects.toThrow('PREREQUISITE_RUNTIME_VERSION_MISMATCH');
  });
  it('the installed runtime is the pinned one, and missing files are an error with a name', async () => {
    // From the top of the disk: a temporary folder can sit inside a checkout, where the installed package would still be found.
    await expect(createAdapter(context({}, parse(process.cwd()).root)).initialize()).rejects.toThrow('PREREQUISITE_RUNTIME_MISSING');
    await expect(createAdapter(context({}, process.cwd())).initialize()).rejects.toThrow('Failed to create OfflineRecognizer');
  });
  it('cuts at pauses, and speech without one at its quietest moment, losing and repeating nothing', () => {
    const paused = tone(50); paused.fill(0, 24 * SR, 25 * SR);
    expect(piecesOf(paused)).toMatchObject({ cutInSpeech: false, pieces: { length: 2 } });
    const steady = tone(50); for (let i = 20 * SR; i < 20.2 * SR; i += 1) steady[i] *= 0.6;
    const { pieces, cutInSpeech } = piecesOf(steady);
    expect([cutInSpeech, pieces[0].length / SR]).toEqual([true, expect.closeTo(20.1, 1)]);
    expect(pieces.reduce((sum, piece) => sum + piece.length, 0)).toBe(steady.length);
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThanOrEqual(25 * SR);
  });
});

describe('memory', () => {
  it('counts a process and everything it started, and nothing else', () => {
    expect(treeBytes('  1 0 5\n 10 1 100\n 11 10 200\n 12 11 300\n 20 1 999\n', 10)).toBe(600 * 1024);
  });
  it('reports the most that was added, and nothing when it cannot be read', async () => {
    const readings = [100, 400, 250];
    const meter = await startMemoryMeter(async () => readings.shift()!, 60_000);
    await meter.sample();
    expect(await meter.stop()).toEqual({ beforeBytes: 100, peakBytes: 400, addedBytes: 300, readings: 2 });
    expect(await (await startMemoryMeter(async () => { throw new Error('no ps'); }, 60_000)).stop()).toBeNull();
  });
});

describe('the screen', () => {
  const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
  const clips: ScreenReport['corpus']['clips'] = [
    { id: 'person', sha256: 'a', reference: `um ${long}`, voice: 'real' }, { id: 'voice', sha256: 'b', reference: `uh ${long}`, voice: 'computer' },
    { id: 'joined', sha256: 'c', reference: long, voice: 'computer', slices: ['no_pauses'] }, { id: 'quiet', sha256: 'd', reference: 'silence', voice: 'computer', control: { kind: 'mute' } }];
  const arm = (modelId: string, texts: Record<string, string | null> = {}, ms = 1_000) => ({ manifest: { modelId, backend: 'wasm' },
    results: clips.map(({ id, reference }) => ({ clipId: id, trial: 0, transcript: id in texts ? texts[id] : id === 'quiet' ? '' : reference, finalLatencyMs: ms, audioDurationMs: 10_000 })) });
  const report = (candidate: ReturnType<typeof arm>, baseline = arm('app')): ScreenReport => ({ corpus: { trials: 1, clips }, baseline, candidate, adapterExecutionEvidence: { baseline: { browser: {} }, candidate: { browser: {} } } });
  const against = (texts: Record<string, string | null>) => { const r = report(arm('new', texts)); return reasonsAgainst(measureArm(r, 'candidate'), measureArm(r, 'baseline')); };

  it('passes a model that is as good, and fails each agreed rule on its own', () => {
    expect(against({})).toEqual([]);
    expect(against({ voice: `uh ${long.replace('word3 ', '')}` })).toEqual(['computer voices: 2.5 points more word errors']);
    expect(against({ joined: long.replace('word3 ', '') })).toEqual(['no pauses: 2.5 points more word errors']);
    expect(against({ person: long })).toEqual(['real voice: 1 fewer fillers found', 'real voice: 1 fewer fillers named']);
    expect(against({ person: `uh ${long}` })).toEqual(['real voice: 1 fewer fillers named']);
    expect(against({ person: `um ${long} uh` })).toEqual(['real voice: 1 fillers added']);
    expect(against({ voice: null })).toContain('no result for 1 recordings');
  });
  it('flags words written on silence as a release blocker without changing the result, and does not count a no-speech marker', () => {
    const invented = screenTable([report(arm('new', { quiet: 'Il.' }))]);
    expect(against({ quiet: 'Il.' })).toEqual([]);
    expect(invented).toContain('| **Words written on silence** | 0 of 1 | 1 of 1, **RELEASE BLOCKER** |');
    expect(screenTable([report(arm('new', { quiet: null }))])).toContain('| **Words written on silence** | 0 of 1 | 0 of 1, no response to 1 |');
    expect(invented).toContain('- RELEASE BLOCKER, new:');
    expect(screenTable([report(arm('new', { quiet: ' [BLANK_AUDIO]' }))])).not.toContain('RELEASE BLOCKER');
  });
  it('shows one model run with two settings as two columns, so a setting that writes on silence is never left out', () => {
    const run = (decoding: string, texts = {}) => ({ ...report(arm('new', texts)), configuration: { baseline: null, candidate: { adapterOptions: { type: 'transducer', decoding } } } });
    const table = screenTable([run('greedy_search'), run('modified_beam_search', { quiet: 'and I am' }), run('greedy_search')]);
    expect(table.split('\n')[0].split('|').slice(1, -1).map((cell) => cell.trim())).toEqual(['', "Today's app: app", expect.stringContaining('greedy_search'), expect.stringContaining('modified_beam_search')]);
    expect(table).toMatch(/- RELEASE BLOCKER, new \(.*modified_beam_search\):/);
  });
  it('says how many different fillers there are when recordings are run more than once', () => {
    const twice = (a: ReturnType<typeof arm>) => ({ ...a, results: [0, 1].flatMap((trial) => a.results.map((row) => ({ ...row, trial }))) });
    const table = screenTable([{ ...report(twice(arm('new')), twice(arm('app'))), corpus: { trials: 2, clips } }]);
    expect(table).toContain('| Real voices: fillers found / named / added | 2 of 2 (1 fillers, 2 passes) / 2 / 0 |');
    expect(table).toContain('Repeats show whether a model is steady; they are not extra examples.');
    expect(table).toContain('Live streaming in the browser is the deciding test.');
  });
  it('reports a computer-voice filler loss without failing on it', () => {
    expect(against({ voice: long })).toEqual([]);
    expect(screenTable([report(arm('new', { voice: long }))])).toContain('| Computer voices: fillers found / named / added | 1 of 1 / 1 / 0 | 0 of 1 / 0 / 0 |');
  });
  it('finds a sentence left out and one written twice, and not words that really were said twice', () => {
    expect(sentenceErrors('one two three four five six seven eight', 'one two eight')).toEqual({ lost: 1, repeated: 0 });
    expect(sentenceErrors('one two three four five six', 'one two three four five six one two three four five six')).toEqual({ lost: 0, repeated: 1 });
    expect(sentenceErrors('go on then my friend go on then my friend', 'go on then my friend go on then my friend')).toEqual({ lost: 0, repeated: 0 });
    expect(sentenceErrors('one two three four five', 'one two four five')).toEqual({ lost: 0, repeated: 0 });
  });

  it('does not call a phrase repeated when it was said that often and misheard the same way each time', () => {
    const said = 'the box was thrown beside the parked truck today', heard = 'the box was thrown beside the park truck today';
    expect(sentenceErrors(`${said} then ${said}`, `${heard} then ${heard}`)).toEqual({ lost: 0, repeated: 0 });
    expect(sentenceErrors('we will highlight work due soon again we will highlight work due soon', 'we will high light work due soon again we will high light work due soon')).toEqual({ lost: 0, repeated: 0 });
  });

  it('still counts a misheard phrase written more often than it was said', () => {
    const said = 'the box was thrown beside the parked truck today', heard = 'the box was thrown beside the park truck today';
    expect(sentenceErrors(said, `${heard} ${heard}`).repeated).toBe(1);
    expect(sentenceErrors(`${said} then ${said}`, `${heard} then ${heard} ${heard}`).repeated).toBe(1);
    expect(sentenceErrors('one two three four five six then seven eight nine ten eleven twelve', 'one two three four five six then one two three four five six').repeated).toBe(1);
  });
  it('shows every model once, with nothing left blank', () => {
    const table = screenTable([{ ...report(arm('a', {}, 400)), streams: { baseline: false, candidate: true }, downloadBytes: { baseline: 81e6, candidate: 73e6 }, configuration: { baseline: null, candidate: { adapterOptions: { type: 'transducer', decoding: 'modified_beam_search', maxActivePaths: 4 } } } }, report(arm('b', { joined: null }), arm('app')), report(arm('c'), arm('d'))]);
    const rows = table.split('\n').filter((line) => line.startsWith('|'));
    expect(rows[0]).toBe("|  | Today's app: app | a | b | d | c |");
    expect(new Set(rows.map((row) => row.split('|').length))).toEqual(new Set([8]));
    expect(rows.slice(2).every((row) => row.split('|').slice(1, -1).every((cell) => cell.trim()))).toBe(true);
    expect(table).toContain('| Writes words while you talk | NOT SUPPORTED | yes | NOT MEASURED |');
    expect(table).toContain('| Runtime, type and decoding | NOT MEASURED | transducer, modified_beam_search, 4 paths | NOT MEASURED |');
    expect(table).toContain('| – | yes, 2.5× |');
    // It skipped a recording, so its speed is not given.
    expect(rows.find((row) => row.includes('Seconds of work'))!.split('|')[4].trim()).toBe('NOT MEASURED');
  });
  it('shows speeds from Chrome and from outside Chrome in separate rows, and never calls one faster than the other', () => {
    const cells = (candidate: unknown, label: string) => screenTable([{ ...report(arm('new', {}, 100)), adapterExecutionEvidence: { baseline: { browser: {} }, candidate } }]).split('\n').find((line) => line.startsWith(`| ${label}`))!.split('|').slice(2, -1).map((cell) => cell.trim());
    for (const execution of ['node-wasm', 'node-cpu']) {
      expect(cells({ execution }, 'Ran in')).toEqual(['Chrome, processor', 'outside Chrome, processor']);
      expect(cells({ execution }, 'Seconds of work per second of speech, in Chrome')).toEqual(['0.100', 'ran outside Chrome']);
      expect(cells({ execution }, 'Seconds of work per second of speech, outside Chrome')).toEqual(['ran in Chrome', '0.010']);
      expect(cells({ execution }, 'At least')).toEqual(['–', 'NOT COMPARABLE']);
    }
    expect(cells({ browser: {} }, 'At least')).toEqual(['–', 'yes, 10.0×']);
    expect([cells(null, 'Ran in')[1], cells(null, 'Seconds of work per second of speech, in Chrome')[1], cells(null, 'At least')[1]]).toEqual(['NOT MEASURED', 'NOT MEASURED', 'NOT MEASURED']);
  });
  it('refuses a model that was not given every recording, and keeps one that gave no answer', () => {
    const short = arm('new'); short.results.pop();
    expect(() => screenTable([report(short)])).toThrow('TABLE_TRIALS_INCOMPLETE: report 1, candidate: 1 of 4 trials missing');
    expect(() => screenTable([report(arm('a')), { ...report(arm('b')), corpus: { trials: 2, clips } }])).toThrow('TABLE_TRIALS_DIFFER');
    expect(screenTable([report(arm('new', { voice: null }))])).toContain('- new: no result for 1 recordings');
  });
  it('refuses reports that put the same recordings in other groups', () => {
    const moved = clips.map((clip) => ({ ...clip, slices: clip.id === 'voice' ? ['no_pauses'] : [] }));
    expect(() => screenTable([report(arm('a')), { ...report(arm('b')), corpus: { trials: 1, clips: moved } }])).toThrow('TABLE_TRIALS_DIFFER: report 2 used other recordings, grouped them another way');
    // The same groups, listed in another order or with marks that do not decide a group, are the same.
    const same = [...clips].reverse().map((clip) => ({ ...clip, slices: ['clear', ...clip.slices ?? []] }));
    expect(screenTable([report(arm('a')), { ...report(arm('b')), corpus: { trials: 1, clips: same } }]).split('\n')[0]).toBe("|  | Today's app: app | a | b |");
  });
  it('scores every voice in the no-pauses group, and every real filler with or without pauses', () => {
    const mixed: typeof clips = [...clips, { id: 'joined person', sha256: 'e', reference: `um ${long}`, voice: 'real', slices: ['no_pauses'] }];
    const full = (modelId: string, texts: Record<string, string> = {}) => ({ ...arm(modelId), results: mixed.map(({ id, reference }) => ({ clipId: id, trial: 0, transcript: texts[id] ?? (id === 'quiet' ? '' : reference), finalLatencyMs: 1, audioDurationMs: 10_000 })) });
    const judge = (texts: Record<string, string>) => { const r = { ...report(full('new', texts), full('app')), corpus: { trials: 1, clips: mixed } }; return { table: screenTable([r]), model: measureArm(r, 'candidate') }; };
    // One of 80 words, in the second recording of the group: more than the one point allowed.
    for (const id of ['joined', 'joined person']) {
      const { table, model } = judge({ [id]: `${id === 'joined' ? '' : 'um '}${long.replace(' word20', '')}` });
      expect(model.groups.noPauses?.words.errorRate).toBeCloseTo(1 / 80);
      expect(table).toContain('- new: no pauses: 1.3 points more word errors');
      expect(table).toContain('| **Accuracy screen** | the bar | **FAIL** |');
    }
    const lost = judge({ 'joined person': long }).table;
    expect(lost).toContain('- new: real voice: 1 fewer fillers found; real voice: 1 fewer fillers named');
    expect(lost).toContain('| No pauses: fillers found / named / added | 1 of 1 / 1 / 0 | 0 of 1 / 0 / 0 |');
  });
  it('judges another version, chip or setting of the app\'s own model, and leaves out only an exact repeat of it', () => {
    const as = (more: object, texts: Record<string, string | null> = {}) => { const a = arm('app', texts); return { ...a, manifest: { ...a.manifest, ...more } }; };
    const header = (table: string) => table.split('\n')[0].split('|').slice(2, -1).map((cell) => cell.trim());
    const revised = screenTable([report(as({ revision: 'second-one' }, { quiet: 'and I am' }), as({ revision: 'first-one' }))]);
    expect(header(revised)).toEqual(["Today's app: app", 'app (second-on)']);
    expect(revised).toContain('| **Accuracy screen** | the bar | **PASS** |');
    expect(revised).toContain('- RELEASE BLOCKER, app (second-on): it wrote words on silence.');
    expect(header(screenTable([report(as({ backend: 'webgpu' }))]))).toEqual(["Today's app: app", 'app (graphics chip)']);
    const set = (baseline: object, candidate: object) => ({ ...report(arm('app')), configuration: { baseline: { adapterOptions: baseline }, candidate: { adapterOptions: candidate } } });
    expect(header(screenTable([set({ beams: 1 }, { beams: 2 })]))).toEqual(["Today's app: app", 'app (setting 2)']);
    expect(header(screenTable([set({ beams: 1, assetDirectory: 'a', consentToDownload: true }, { assetDirectory: 'b', beams: 1 })]))).toEqual(["Today's app: app"]);
  });
  it('gives no verdict when today\'s app was not fully measured', () => {
    const verdict = (candidate: ReturnType<typeof arm>, baseline?: ReturnType<typeof arm>) => screenTable([report(candidate, baseline)]).split('\n').filter((line) => /Accuracy screen|^- /.test(line));
    const every = (text: string | null) => Object.fromEntries(clips.map(({ id }) => [id, text]));
    // Every recording planned, none answered, and a model that got every word wrong: this once passed.
    const wrong = arm('new', { ...every(Array.from({ length: 40 }, (_, i) => `other${i}`).join(' ')), quiet: '' });
    expect(reasonsAgainst(measureArm(report(wrong, arm('app', every(null))), 'candidate'), measureArm(report(wrong, arm('app', every(null))), 'baseline'))).toEqual([]);
    const lines = verdict(wrong, arm('app', every(null)));
    expect(lines).toEqual(['| **Accuracy screen** | **NOT MEASURED** | **NOT MEASURED** |', expect.stringContaining(`No model is judged: today's app was not fully measured (no result for ${clips.length} recordings`)]);
    // One missing answer is enough, also for a model with nothing against it.
    expect(verdict(arm('new'), arm('app', { voice: null }))[0]).toBe('| **Accuracy screen** | **NOT MEASURED** | **NOT MEASURED** |');
    // A complete one still decides both ways.
    expect(verdict(arm('new'))[0]).toBe('| **Accuracy screen** | the bar | **PASS** |');
    expect(verdict(wrong)[0]).toBe('| **Accuracy screen** | the bar | **FAIL** |');
  });
  it('needs both kinds of voice', () => {
    const only = report(arm('new')); only.corpus = { trials: 1, clips: clips.map((clip) => ({ ...clip, voice: 'computer' as const })) };
    expect(() => screenTable([only])).toThrow('SCREEN_NEEDS_BOTH_VOICES');
  });
});
