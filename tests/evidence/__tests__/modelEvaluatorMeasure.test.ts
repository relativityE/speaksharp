import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { groupTotals, measureFillers, measureStages, measureWords, placeFillers, speechFingerprint, validateLabels, type MeasuredClip } from '../../../scripts/model-evaluator/measure';
import { serveFiles } from '../../../scripts/model-evaluator/file-server';
import { causeOf, heardIn, judgeItem, meaningFingerprint, runMeaningArms, summarizeMeaning, validateMeaningCorpus, type MeaningCorpus } from '../../../scripts/model-evaluator/meaning';
import { isPlain, mayGoOn, pairs, standardRuns } from '../../../scripts/model-evaluator/standard';
import { meaningTable, speechTable, type MeaningReport, type SpeechReport } from '../../../scripts/model-evaluator/table';

const clip = (reference: string, more: Partial<MeasuredClip> = {}): MeasuredClip => ({ id: 'c', sha256: 'a', reference, ...more });
const score = (reference: string, transcript: string) => {
  const { score: s, unplaced } = measureFillers(clip(reference), transcript, 60_000);
  if (s.status === 'NOT_MEASURED') throw new Error(s.reason);
  return { found: s.positioned, missed: s.missed, invented: s.invented, right: s.exactLabel, unplaced };
};

describe('fillers by position', () => {
  it('counts a filler only where it was said', () => {
    expect(score('Um, we start now. Then uh we stop.', 'Um, we start now. Then uh we stop.')).toMatchObject({ found: 2, missed: 0, invented: 0, right: 2 });
    // The same total in the wrong place is one missed and one invented. Totals alone called this perfect.
    expect(score('Um, we start now and then we stop.', 'We start now and then um we stop.')).toMatchObject({ found: 0, missed: 1, invented: 1 });
  });
  it('keeps found apart from named: an "uh" written "ah" is found under the wrong name', () => {
    expect(score('Uh, I propose a board.', 'Ah, I propose a board.')).toMatchObject({ found: 1, missed: 0, invented: 0, right: 0 });
  });
  it('still places a filler when a word beside it is misheard, dropped or added', () => {
    expect(score('we will um pilot it', 'we shall um pilot it')).toMatchObject({ found: 1, invented: 0 });
    expect(score('we will um pilot it', 'we um pilot it')).toMatchObject({ found: 1, invented: 0 });
    expect(score('we will um pilot it', 'we will now um pilot it')).toMatchObject({ found: 1, invented: 0 });
  });
  it('does not guess when too many words around the filler are missing', () => {
    expect(placeFillers('one two three um four five six seven', 'one um seven')).toMatchObject({ detected: [], unplaced: 1 });
  });
  it('reads anything written over silence as invented', () => {
    const { score: s } = measureFillers(clip('Um hello', { control: { kind: 'mute' } }), 'uh', 60_000);
    expect(s).toMatchObject({ reference: 0, invented: 1 });
  });
  it('uses sound times only when a listener marked them', () => {
    const labels = { labelledBy: ['listener-1'], fillers: [{ type: 'um' as const, startMs: 1000, endMs: 1400 }] };
    expect(measureFillers(clip('um hi', { labels }), 'hi', 60_000, [{ type: 'um', atMs: 1250 }]).score).toMatchObject({ positioned: 1, invented: 0 });
    expect(measureFillers(clip('um hi'), 'hi', 60_000, [{ type: 'um', atMs: 1250 }]).score.status).toBe('NOT_MEASURED');
  });
  it('refuses labels that no listener made or that disagree with the written words', () => {
    const fillers = [{ type: 'uh' as const, startMs: 1, endMs: 2 }];
    expect(() => validateLabels(clip('um hi', { labels: { labelledBy: [], fillers } }))).toThrow('labels_need_a_listener');
    expect(() => validateLabels(clip('um hi', { labels: { labelledBy: ['l'], fillers } }))).toThrow('labels_and_reference_differ');
  });
});

describe('ordinary words', () => {
  it('never counts um, uh or ah as a word error', () => {
    expect(measureWords('Um, we start uh now', 'we start now')).toMatchObject({ reference: 3, changed: 0, lost: 0, added: 0 });
  });
  it('names changed, lost, repeated and cut-off words', () => {
    expect(measureWords('we start the pilot now', 'we start a pilot now')).toMatchObject({ changed: 1 });
    expect(measureWords('we start the pilot now', 'we start')).toMatchObject({ lost: 3, lostAtEnd: 3 });
    expect(measureWords('we start now', 'we start we start now')).toMatchObject({ added: 2, repeated: 2 });
  });
});

describe('steps and groups', () => {
  const clips = [clip('um hi there', { id: 'a', product: 'open_mic', voice: 'real' }), clip('hi there', { id: 'b', product: 'focus_points', voice: 'computer' })];
  it('scores each step from one decode and keeps the text before a step that did not finish', () => {
    const steps = measureStages(clips, [
      { clipId: 'a', transcript: 'um hi there', latencyMs: 900, audioMs: 1000, stages: [{ name: 'pause_cuts', text: 'hi there', ms: 300 }, { name: 'second_listen', text: 'um hi there', ms: 400 }, { name: 'gap_check', text: null, ms: 200 }] },
    ]);
    const real = (name: string) => steps[name].groups['voice:real'];
    expect(real('pause_cuts').fillers.found).toBe(0);
    expect(real('second_listen').fillers.found).toBe(1);
    expect(steps.gap_check).toMatchObject({ ranOn: 0, of: 1 });
    expect(real('gap_check').fillers.found).toBe(1);
    expect(real('second_listen').secondsPerSecond).toBeCloseTo(0.7);
  });
  it('never pools the two products or the two kinds of voice', () => {
    const row = (clipId: string) => ({ clipId, fillers: null, words: null, latencyMs: null, audioMs: 1000 });
    expect(Object.keys(groupTotals(clips, [row('a'), row('b')]))).toEqual(['product:focus_points', 'product:open_mic', 'voice:computer', 'voice:real']);
    expect(Object.keys(groupTotals([clip('hi')], [row('c')]))).toEqual(['product:not_assigned', 'voice:not_stated']);
  });
  it('changes the speech hash when a word, a label or a recording changes, not when the order does', () => {
    expect(speechFingerprint(clips)).toBe(speechFingerprint([...clips].reverse()));
    expect(speechFingerprint(clips)).not.toBe(speechFingerprint([clips[0], { ...clips[1], reference: 'hi you' }]));
    expect(speechFingerprint(clips)).not.toBe(speechFingerprint([clips[0], { ...clips[1], sha256: 'b' }]));
  });
});

describe('cause of a wrong point', () => {
  const judged = (status: 'covered' | 'partial' | 'missing', accepted: boolean, whole: number) => ({ status, modelOnClauses: { accepted, score: accepted ? 0.9 : 0.1 }, whole, questions: 1, ms: 1 });
  it('names the part that failed', () => {
    expect(causeOf('covered', judged('covered', true, 0.9), null)).toBeNull();
    expect(causeOf('covered', judged('missing', false, 0.1), judged('covered', true, 0.9))).toBe('transcript');
    expect(causeOf('covered', judged('partial', true, 0.9), null)).toBe('rules');
    expect(causeOf('covered', judged('missing', false, 0.9), null)).toBe('splitting');
    expect(causeOf('covered', judged('missing', false, 0.1), null)).toBe('model');
    expect(causeOf('missing', judged('covered', true, 0.9), null)).toBe('model');
  });
  it('keeps a recording in the score when nothing was heard in it, and never lets a failed one help', async () => {
    const clips = ['said', 'empty', 'failed', 'dropped'].map((id) => ({ id }));
    const heard = heardIn({ corpus: { clips }, baseline: { results: [{ clipId: 'said', trial: 0, transcript: 'the words' }, { clipId: 'said', trial: 1, transcript: 'later' }, { clipId: 'empty', trial: 0, transcript: '' }, { clipId: 'failed', trial: 0, transcript: null }] } });
    expect([...heard]).toEqual([['said', 'the words'], ['empty', ''], ['failed', null], ['dropped', null]]);
    const asked: string[] = [];
    const judge = async (_point: string, text: string) => { asked.push(text); return { status: text ? 'covered' as const : 'missing' as const, modelOnClauses: { accepted: Boolean(text), score: text ? 1 : 0 }, whole: text ? 1 : 0, questions: text ? 1 : 0, ms: 1 }; };
    const rowsFor = async (clip: string | undefined, want: 'covered' | 'missing') => (await judgeItem({ id: 'x', point: 'p', text: 'script', want, kind: 'k', clip }, 0, heard, judge)).filter((row) => row.read === 'transcript').map(({ right, cause }) => ({ right, cause }));
    expect(await rowsFor('said', 'covered')).toEqual([{ right: true, cause: null }]);
    expect(await rowsFor('empty', 'covered')).toEqual([{ right: false, cause: 'transcript' }]);
    expect(asked).toContain('');
    // Nothing was heard, so "missing" would look right by accident.
    for (const clip of ['failed', 'dropped']) for (const want of ['covered', 'missing'] as const) expect(await rowsFor(clip, want)).toEqual([{ right: false, cause: 'no_speech_result' }]);
    // Not one of the recordings this speech report covers, and no recording at all.
    expect([await rowsFor('elsewhere', 'covered'), await rowsFor(undefined, 'covered')]).toEqual([[], []]);
    const all = (await Promise.all(['said', 'empty', 'failed'].map((clip) => judgeItem({ id: clip, point: 'p', text: 'script', want: 'covered', kind: 'k', clip }, 0, heard, judge)))).flat();
    expect(summarizeMeaning(all).groups['k:transcript']).toMatchObject({ items: 3, right: 1, causes: { transcript: 1, no_speech_result: 1 } });
  });
  it('fetches each model before it runs and removes its files before the next, also when it fails', async () => {
    const steps: string[] = [];
    const files = { fetch: async (i: number) => { steps.push(`fetch ${i}`); }, remove: async (i: number) => { steps.push(`remove ${i}`); } };
    expect(await runMeaningArms(files, async (i) => { steps.push(`run ${i}`); return i; })).toEqual([0, 1]);
    expect(steps).toEqual(['fetch 0', 'run 0', 'remove 0', 'fetch 1', 'run 1', 'remove 1']);
    steps.length = 0;
    await expect(runMeaningArms(files, async () => { throw new Error('stopped'); })).rejects.toThrow('stopped');
    expect(steps).toEqual(['fetch 0', 'remove 0']);
    expect(await runMeaningArms(null, async (i) => i)).toEqual([0, 1]);
  });
  it('refuses a frozen set that changed', () => {
    const corpus: MeaningCorpus = { version: 1, kind: 'meaning', trials: 2, items: [{ id: 'x', point: 'p', text: 't', want: 'covered', kind: 'said' }] };
    expect(() => validateMeaningCorpus({ ...corpus, frozenSha256: meaningFingerprint(corpus.items) })).not.toThrow();
    expect(() => validateMeaningCorpus({ ...corpus, frozenSha256: 'f'.repeat(64) })).toThrow('frozen_corpus_changed');
  });
});

describe('table', () => {
  const report = (more: Partial<SpeechReport> = {}): SpeechReport => {
    const stages = measureStages([clip('um hi', { product: 'open_mic', voice: 'real' })], [{ clipId: 'c', transcript: 'um hi', latencyMs: 500, audioMs: 1000 }]);
    const arm = { manifest: { modelId: 'm', backend: 'wasm' }, measured: { stages }, results: [{ clipId: 'c', trial: 0 }] };
    return { mode: 'raw-decode', measurementVersion: 'v', speechSha256: 's'.repeat(64), source: { head: 'h'.repeat(40), worktreeSha256: 'w' }, device: { label: 'd' }, corpus: { trials: 1, clips: [{ id: 'c', sha256: 'a' }] },
      adapterExecutionEvidence: { baseline: { browser: {} }, candidate: { browser: {} } }, baseline: arm, candidate: { ...arm }, ...more };
  };
  it('prints each measured row once', () => {
    const lines = speechTable([{ name: 'a', report: report() }, { name: 'b', report: report() }]).split('\n').filter((l) => l.includes('| voice:real |'));
    // The same model in both places is a repeat of the run, and says so.
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('| m (wasm) |');
    expect(lines[0]).toContain('1 of 1');
    expect(lines[1]).toContain('| m (wasm, repeat) |');
    // Another version under the same name is not a repeat, and equal scores do not hide it.
    const one = report(), named = { ...one, candidate: { ...one.candidate, manifest: { ...one.candidate.manifest, revision: 'second-one' } } };
    const other = speechTable([{ name: 'a', report: named }]).split('\n').filter((l) => l.includes('| voice:real |'));
    expect(other.map((l) => l.split('|')[1].trim())).toEqual(['m (wasm, setting 1)', 'm (wasm, setting 2: second-on)']);
  });
  it('refuses reports made on other speech, rules, code or devices, and old reports', () => {
    const table = (other: Partial<SpeechReport>) => () => speechTable([{ name: 'a', report: report() }, { name: 'b', report: report(other) }]);
    expect(table({ speechSha256: 'x' })).toThrow('TABLE_SPEECH_DIFFERS');
    expect(table({ measurementVersion: 'x' })).toThrow('TABLE_RULES_DIFFER');
    expect(table({ source: { head: 'h', worktreeSha256: 'x' } })).toThrow('TABLE_CODE_DIFFERS');
    expect(table({ device: { label: 'x' } })).toThrow('TABLE_DEVICE_DIFFERS');
    expect(table({ measurementVersion: undefined })).toThrow('TABLE_REPORT_TOO_OLD');
  });
  it('refuses models that were not all given every pass of the same recordings', () => {
    const with_ = (other: Partial<SpeechReport>) => () => speechTable([{ name: 'a', report: report() }, { name: 'b', report: report(other) }]);
    const rows = (...results: SpeechReport['candidate']['results'][number][]) => ({ candidate: { ...report().candidate, results } });
    expect(with_({})).not.toThrow();
    expect(with_({ corpus: { trials: 2, clips: report().corpus.clips } })).toThrow('TABLE_TRIALS_DIFFER');
    expect(with_({ corpus: { trials: 1, clips: [{ id: 'c', sha256: 'b' }] } })).toThrow('TABLE_TRIALS_DIFFER');
    expect(with_(rows())).toThrow('TABLE_TRIALS_INCOMPLETE: b, candidate: 1 of 1 trials missing');
    expect(with_(rows({ clipId: 'c', trial: 0 }, { clipId: 'c', trial: 0 }))).toThrow('TABLE_TRIALS_INCOMPLETE');
    expect(with_(rows({ clipId: 'c', trial: 0 }, { clipId: 'x', trial: 0 }))).toThrow('TABLE_TRIALS_INCOMPLETE');
    expect(with_(rows({ clipId: 'c', trial: 0, inputSha256: 'b' }))).toThrow('TABLE_AUDIO_DIFFERS');
  });
  it('never puts a speed from outside Chrome in the same column as one from Chrome', () => {
    const cells = (candidate: unknown) => speechTable([{ name: 'a', report: report({ adapterExecutionEvidence: { baseline: { browser: {} }, candidate } }) }])
      .split('\n').filter((l) => l.includes('| voice:real |')).map((l) => l.split(' | ').slice(9, 11));
    expect(cells({ execution: 'node-wasm' })).toEqual([['0.50', '–'], ['–', '0.50']]);
    expect(cells({ execution: 'node-cpu' })).toEqual([['0.50', '–'], ['–', '0.50']]);
    expect(cells(null)).toEqual([['0.50', '–'], ['not measured', 'not measured']]);
  });
  it('refuses a Focus Points table unless every model was given every sentence in every pass', () => {
    const arm = (...rows: MeaningReport['baseline']['rows'][number][]) => ({ identity: { modelId: 'm' }, loadMs: 1, downloadBytes: 1, rows, summary: { groups: {}, changedBetweenTrials: 0, medianMsPerQuestion: null, slowestCheckMs: null } });
    const passes = [0, 1].map((trial) => ({ itemId: 'x', read: 'script' as const, trial }));
    const table = (candidate: MeaningReport['candidate'], baseline = arm(...passes), speechReport: MeaningReport['speechReport'] = null) => () => meaningTable([{ name: 'a', report: { mode: 'meaning', measurementVersion: 'v', corpusSha256: 's', corpus: { trials: 2, items: [{ id: 'x', clip: 'c' }] },
      source: { head: 'h', worktreeSha256: 'w' }, device: { label: 'd' }, speechReport, baseline, candidate } }]);
    expect(table(arm(...passes))).not.toThrow();
    expect(table(arm(passes[0]))).toThrow('TABLE_TRIALS_INCOMPLETE');
    expect(table(arm(...passes, passes[0]))).toThrow('TABLE_TRIALS_INCOMPLETE');
    expect(table(arm(passes[0]), arm(passes[0]))).toThrow('TABLE_TRIALS_INCOMPLETE');
    expect(table(arm(...passes, { itemId: 'x', read: 'transcript', trial: 0 }))).toThrow('TABLE_TRIALS_INCOMPLETE');
    // The speech model was given this recording, so leaving its rows out of both models is not "complete".
    const both = arm(...passes, ...passes.map((row) => ({ ...row, read: 'transcript' as const })));
    expect(table(arm(...passes), arm(...passes), { sha256: 's', clips: ['c'] })).toThrow('TABLE_TRIALS_INCOMPLETE');
    expect(table(both, both, { sha256: 's', clips: ['c'] })).not.toThrow();
    expect(table(both, both, { sha256: 's' } as MeaningReport['speechReport'])).toThrow('TABLE_REPORT_TOO_OLD');
  });
});

describe('the plain command', () => {
  const F = 'tests/evidence/fixtures/model-evaluator';
  const model = (name: string, browser: boolean, kind: 'speech' | 'meaning' = 'speech') => ({ name, manifest: `${name}.json`, kind, browser });
  const runs = (...models: Parameters<typeof standardRuns>[1][number][]) => standardRuns(process.cwd(), models, [], 'now');
  it('needs nothing typed: every filler step, then Focus Points on the same recordings', () => {
    const [speech, meaning, ...rest] = runs();
    expect([speech.kind, meaning.kind, rest.length]).toEqual(['speech', 'meaning', 0]);
    expect(speech.args).toContain('tests/evidence/fixtures/model-evaluator/filler-gap-check-only.json');
    expect(meaning.args[meaning.args.indexOf('--speech-report') + 1]).toBe(speech.out);
  });
  it('measures every named model once and the app once, never two of a kind in one run, and never downloads unless told to', () => {
    const shipped = `${F}/baseline-shared-v2.json`;
    expect(pairs([model('z', false), model('p', false), model('m', true), model('k', false), model('g', true)])).toEqual([[shipped, 'z.json'], ['m.json', 'p.json'], ['g.json', 'k.json']]);
    expect(pairs([model('z', false), model('p', false)])).toEqual([[shipped, 'z.json'], [shipped, 'p.json']]);
    expect(pairs([model('m', true), model('g', true)])).toEqual([[shipped, 'm.json'], [shipped, 'g.json']]);
    expect(pairs([model('z', false), model('m', true), model('g', true)])).toEqual([[shipped, 'z.json'], [shipped, 'm.json'], [shipped, 'g.json']]);
    expect(runs(model('z', false))[0].args).not.toContain('--download');
    expect(standardRuns(process.cwd(), [model('z', false)], ['--download'], 'now')[0].args).toContain('--download');
  });
  it('tests a Focus Points model on its own', () => {
    expect(runs(model('nli', true, 'meaning')).map((run) => run.kind)).toEqual(['meaning']);
    expect(() => runs(model('nli', true, 'meaning'), model('z', false))).toThrow('on its own');
  });
  it('goes on to Focus Points after a FAIL verdict, but not after Ctrl-C or without a report', () => {
    expect([mayGoOn(2, true), mayGoOn(1, true), mayGoOn(130, true), mayGoOn(1, false)]).toEqual([true, true, false, false]);
  });
  it('leaves every full command alone', () => {
    expect([[], ['--download'], ['granite-turboctc', 'peel-listen-71mb', '--download']].map(isPlain)).toEqual([true, true, true]);
    expect([['--table', 'a.json'], ['--mode', 'product-lifecycle'], ['--campaign', 'x'], ['--candidate', 'x']].map(isPlain)).toEqual([false, false, false, false]);
  });
});

it('streams a declared model file to this computer only, and serves nothing else', async () => {
  const server = await serveFiles(new Map([['/models/x/config.json', { file: 'package.json', bytes: readFileSync('package.json').length }]]));
  try {
    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${server.origin}/models/x/config.json`)).text()).toBe(readFileSync('package.json', 'utf8'));
    expect((await fetch(`${server.origin}/models/x/other.json`)).status).toBe(404);
  } finally { await server.close(); }
});
