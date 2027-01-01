import { describe, expect, it } from 'vitest';
import { compareModelArms, type CorpusClip, type EvaluatorPolicy, type ModelArm, type ModelIdentity } from '../modelEvaluator';

const identity: ModelIdentity = {
  engine: 'private-v4', modelId: 'onnx-community/whisper-base.en', revision: 'pinned-v4',
  assetDigest: 'a'.repeat(64), runtime: '@huggingface/transformers@4.2.0', backend: 'wasm',
};
const clips: CorpusClip[] = [
  { id: 'clear', clusterId: 'speaker-1', sha256: '1'.repeat(64), reference: 'one two three four', slices: ['clear'] },
  { id: 'noisy', clusterId: 'speaker-2', sha256: '2'.repeat(64), reference: 'one two three four', slices: ['noisy'] },
  { id: 'filler', clusterId: 'speaker-3', sha256: '3'.repeat(64), reference: 'um one two three', slices: ['filler'] },
];
const policy: EvaluatorPolicy = {
  version: 1, minTrials: 2, minClusters: 3, maxPooledWerIncrease: 0.1,
  maxSliceWerIncrease: 0.1, maxFinalLatencyIncreaseMs: 100, maxFinalLatencyMs: 500,
};

function arm(textFor: (id: string) => string | null, latency = 50): ModelArm {
  return {
    manifest: identity, observed: identity,
    results: clips.flatMap((clip) => [0, 1].map((trial) => ({
      clipId: clip.id, trial, transcript: textFor(clip.id), finalLatencyMs: latency,
      inputSha256: clip.sha256,
    }))),
  };
}

describe('#1565 paired model evaluator', () => {
  it('keeps pooled and slice decisions invariant when clip IDs have colon-delimited prefixes', () => {
    const compare = (names: string[], margin: number) => {
      const corpus = clips.map((clip, index) => ({
        ...clip, id: names[index], reference: 'alpha bravo charlie delta', slices: ['all'],
      }));
      const makeArm = (candidate: boolean): ModelArm => ({
        manifest: identity, observed: identity,
        results: corpus.flatMap((clip, index) => [0, 1].map((trial) => ({
          clipId: clip.id, trial, inputSha256: clip.sha256, finalLatencyMs: 50,
          transcript: candidate
            ? (index === 1 ? 'alpha bravo wrong wrong' : clip.reference)
            : (index !== 1 ? 'wrong wrong wrong wrong' : clip.reference),
        }))),
      });
      return compareModelArms(corpus, makeArm(false), makeArm(true), {
        ...policy, maxPooledWerIncrease: margin, maxSliceWerIncrease: margin,
      });
    };
    // Only identifiers change: same speakers, references, trials, hypotheses and paired errors.
    const control = compare(['first', 'second', 'third'], 0.0625);
    expect(control).toMatchObject({ verdict: 'PASS', reasons: [] });
    expect(compare(['a', 'a:b', 'third'], 0.0625)).toEqual(control);
  });

  it('passes an identical paired corpus when every required slice has enough independent clusters', () => {
    const comparable = clips.map((clip) => ({ ...clip, slices: ['all'] }));
    const baseline = arm((id) => clips.find((clip) => clip.id === id)!.reference);
    const candidate = arm((id) => clips.find((clip) => clip.id === id)!.reference);
    const report = compareModelArms(comparable, baseline, candidate, policy);
    expect(report.verdict).toBe('PASS');
    expect(report.reasons).toEqual([]);
  });

  it('holds when a slice has too few independent speakers, even if both arms match', () => {
    const report = compareModelArms(clips, arm((id) => clips.find((clip) => clip.id === id)!.reference),
      arm((id) => clips.find((clip) => clip.id === id)!.reference), policy);
    expect(report.verdict).toBe('HOLD');
    expect(report.reasons).toContain('insufficient_slice_clusters:noisy');
  });

  it('rejects a noisy-slice regression hidden by favorable aggregate performance', () => {
    const base = arm((id) => id === 'clear' ? 'one two wrong wrong' : clips.find((clip) => clip.id === id)!.reference);
    const next = arm((id) => id === 'noisy' ? 'one two wrong wrong' : clips.find((clip) => clip.id === id)!.reference);
    const report = compareModelArms(clips, base, next, policy);
    expect(report.verdict).toBe('FAIL');
    expect(report.reasons).toContain('slice_wer_regression:noisy');
  });

  it('rejects missing or duplicate clips and empty model output', () => {
    const next = arm((id) => id === 'noisy' ? null : clips.find((clip) => clip.id === id)!.reference);
    next.results.pop();
    next.results.push({ ...next.results[0] });
    const report = compareModelArms(clips, arm((id) => clips.find((clip) => clip.id === id)!.reference), next, policy);
    expect(report.verdict).toBe('FAIL');
    expect(report.reasons.some((reason) => reason.startsWith('candidate_unscoreable:'))).toBe(true);
    expect(report.reasons.some((reason) => reason.startsWith('candidate_unexpected_or_duplicate_result:'))).toBe(true);
  });

  it('rejects wrong observed identity, including a silent backend fallback', () => {
    const next = arm((id) => clips.find((clip) => clip.id === id)!.reference);
    next.observed = {
      engine: 'private-v2', modelId: 'Xenova/whisper-base.en', revision: null,
      assetDigest: 'b'.repeat(64), runtime: '@xenova/transformers@2.17.2', backend: 'wasm',
    };
    expect(compareModelArms(clips, arm((id) => clips.find((clip) => clip.id === id)!.reference), next, policy)
      .reasons).toContain('candidate_identity_mismatch_or_fallback');
  });

  it('rejects relative and absolute finalized latency regressions', () => {
    const report = compareModelArms(clips, arm((id) => clips.find((clip) => clip.id === id)!.reference, 50),
      arm((id) => clips.find((clip) => clip.id === id)!.reference, 600), policy);
    expect(report.reasons).toContain('final_latency_regression');
    expect(report.reasons).toContain('absolute_final_latency_budget');
  });

  it('holds without predeclared policy', () => {
    const report = compareModelArms(clips, arm((id) => clips.find((clip) => clip.id === id)!.reference),
      arm((id) => clips.find((clip) => clip.id === id)!.reference), null);
    expect(report.verdict).toBe('HOLD');
    expect(report.reasons).toContain('missing_or_invalid_predeclared_policy');
  });

  describe('a muted clip has no speech, so writing nothing is the right answer', () => {
    const speech = clips.map((clip) => ({ ...clip, slices: ['all'] }));
    const muted: CorpusClip = { id: 'muted', clusterId: 'speaker-1', sha256: '4'.repeat(64), reference: 'one two three four', slices: ['mute'], control: { kind: 'mute' } };
    const corpus = [...speech, muted];
    const run = (onMuted: string | null, error?: string): ModelArm => ({
      manifest: identity, observed: identity,
      results: corpus.flatMap((clip) => [0, 1].map((trial) => ({
        clipId: clip.id, trial, inputSha256: clip.sha256, finalLatencyMs: 50,
        transcript: clip.id === 'muted' ? onMuted : clip.reference, ...(clip.id === 'muted' && error ? { error } : {}),
      }))),
    });

    it('passes a model that writes nothing, and keeps the clip out of the word error rate', () => {
      const report = compareModelArms(corpus, run(''), run('  '), policy);
      expect(report).toMatchObject({ verdict: 'PASS', reasons: [], silence: { baseline: { results: 2, withText: 0 }, candidate: { results: 2, withText: 0 } } });
      expect(report.candidate).toEqual(compareModelArms(speech, arm((id) => clips.find((c) => c.id === id)!.reference), arm((id) => clips.find((c) => c.id === id)!.reference), policy).candidate);
      expect(Object.keys(report.slices)).toEqual(['all']);
    });

    it('does not take the model\'s own no-speech marker for words', () => {
      expect(compareModelArms(corpus, run(' [BLANK_AUDIO]'), run(' [BLANK_AUDIO]'), policy)).toMatchObject({ verdict: 'PASS', silence: { candidate: { results: 2, withText: 0 } } });
      expect(compareModelArms(corpus, run(''), run('[BLANK_AUDIO] thank you'), policy).verdict).toBe('FAIL');
    });

    it('fails a candidate that invents words, even the words the clip had before it was muted', () => {
      for (const invented of ['thank you', muted.reference]) {
        const report = compareModelArms(corpus, run(''), run(invented), policy);
        expect(report.verdict).toBe('FAIL');
        expect(report.reasons).toEqual(['candidate_text_on_silence:muted:0', 'candidate_text_on_silence:muted:1']);
      }
    });

    it("records invented words from today's model without failing the candidate for them", () => {
      const report = compareModelArms(corpus, run('thank you'), run(''), policy);
      expect(report).toMatchObject({ verdict: 'PASS', silence: { baseline: { withText: 2 }, candidate: { withText: 0 } } });
    });

    it('CONTROL: no answer at all, or an error, is not a clean silence', () => {
      expect(compareModelArms(corpus, run(''), run(null), policy).reasons).toContain('candidate_no_answer_on_silence:muted:0');
      expect(compareModelArms(corpus, run(''), run('', 'crashed'), policy)).toMatchObject({ verdict: 'FAIL' });
    });

    it('CONTROL: an empty answer to real speech, or a clip shortened to a prefix, still fails', () => {
      const blank = run(''); blank.results[0].transcript = '';
      expect(compareModelArms(corpus, run(''), blank, policy).reasons).toContain('candidate_unscoreable:incomplete_corpus');
      const shortened = corpus.map((clip) => clip.id === 'muted' ? { ...clip, control: { kind: 'prefix-250ms' } } : clip);
      expect(compareModelArms(shortened, run(''), run(''), policy).reasons).toContain('candidate_unscoreable:incomplete_corpus');
    });

    it('CONTROL: a corpus of only muted clips proves nothing about speech', () => {
      const only = (text: string): ModelArm => ({ ...run(text), results: run(text).results.filter((r) => r.clipId === 'muted') });
      expect(compareModelArms([muted], only(''), only(''), policy)).toMatchObject({ verdict: 'FAIL', reasons: expect.arrayContaining(['no_speech_clips']) });
    });
  });
});
