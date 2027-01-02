import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareModelArms, type CorpusClip, type ModelArm, type ModelIdentity } from '../modelEvaluator';
import { cleanedText, hiddenPhrases, KNOWN_MARKERS } from '../modelText';
import { silenceOutcome, type SilenceOutcome } from '../silenceOutcome';
import { measureStages } from '../../../scripts/model-evaluator/measure';
import { measureArm, type ScreenReport } from '../../../scripts/model-evaluator/screen';

const CASES: Array<[string, string | null, SilenceOutcome]> = [
  ['empty output', '', 'clean'], ['only spaces', '  \n', 'clean'],
  ['a known marker', ' [BLANK_AUDIO]', 'clean'], ['another marker', '(applause) [MUSIC] *cough*', 'clean'], ['punctuation alone', ' . ', 'clean'],
  ['invented words', 'thank you', 'invented_words'], ['one invented filler', 'um', 'invented_words'], ['a number', '500', 'invented_words'], ['words in another script', '謝謝', 'invented_words'],
  ['a marker plus words', '[BLANK_AUDIO] thank you', 'invented_words'], ['a tag the app would show', '[thanks, bye!]', 'invented_words'],
  ['a phrase the app hides in square brackets', '[thank you]', 'invented_words'], ['a phrase the app hides in round brackets', '(thanks for watching)', 'invented_words'],
  ['a phrase the app hides in asterisks', '*see you soon*', 'invented_words'], ['a known marker beside a hidden phrase', '[BLANK_AUDIO] [thank you]', 'invented_words'],
  ['a word in angle brackets', '<hello>', 'invented_words'], ['a marker in two brackets', '([ Blank_Audio ])', 'clean'],
  ['no response', null, 'no_response'],
];
const identity: ModelIdentity = { engine: 'e', modelId: 'm', revision: null, assetDigest: 'a'.repeat(64), runtime: 'r', backend: 'wasm' };
const clips: Array<CorpusClip & { voice: 'computer' }> = [
  { id: 'speech', clusterId: 's', sha256: '1'.repeat(64), reference: 'one two three', slices: ['all'], voice: 'computer' },
  { id: 'quiet', clusterId: 'q', sha256: '2'.repeat(64), reference: 'one two three', slices: ['all'], voice: 'computer', control: { kind: 'mute' } }];
const arm = (onSilence: string | null): ModelArm => ({ manifest: identity, observed: identity, results: clips.map((clip) => ({
  clipId: clip.id, trial: 0, inputSha256: clip.sha256, finalLatencyMs: 5, audioDurationMs: 1_000, transcript: clip.id === 'quiet' ? onSilence : clip.reference })) });

describe('one rule for silence', () => {
  it.each(CASES)('%s', (_name, transcript, expected) => { expect(silenceOutcome(transcript)).toBe(expected); });

  it.each(CASES)('the comparison, the silence group and the screen all agree about %s', (_name, transcript, expected) => {
    const candidate = arm(transcript), words = expected === 'invented_words', none = expected === 'no_response';
    const { silence, reasons } = compareModelArms(clips, arm(''), candidate, null);
    expect(silence.candidate.withText).toBe(words ? 1 : 0);
    expect([reasons.includes('candidate_text_on_silence:quiet:0'), reasons.includes('candidate_no_answer_on_silence:quiet:0')]).toEqual([words, none]);
    const group = measureStages(clips, candidate.results.map((row) => ({ clipId: row.clipId, transcript: row.transcript, latencyMs: 5, audioMs: 1_000 }))).as_used.groups.silence;
    expect([group.words.added + group.fillers.wrong > 0, group.unanswered === 1]).toEqual([words, none]);
    const report = { corpus: { clips }, baseline: arm(''), candidate } as unknown as ScreenReport;
    expect(measureArm(report, 'candidate').silent).toEqual({ withWords: words ? 1 : 0, noResponse: none ? 1 : 0, of: 1 });
  });
  it('nothing else decides what silence is', () => {
    for (const file of ['tests/evidence/modelEvaluator.ts', 'scripts/model-evaluator/run.mts', 'scripts/model-evaluator/screen.ts', 'scripts/model-evaluator/measure.ts']) {
      const source = readFileSync(file, 'utf8');
      expect(source).toMatch(/silenceOutcome\(|wordsOnSilence\(/);
      expect(source).toMatch(/textToScore\(|textForWordErrors\(/);
      expect(source).not.toContain('sanitizeTranscriptText');
    }
  });
});

describe('words in brackets on ordinary speech', () => {
  const said = 'so we open on monday', speech = [{ ...clips[0], reference: said }];
  const measure = (transcript: string) => {
    const arm = (text: string): ModelArm => ({ manifest: identity, observed: identity, results: [{ clipId: 'speech', trial: 0, inputSha256: speech[0].sha256, finalLatencyMs: 5, audioDurationMs: 1_000, transcript: text }] });
    const compared = compareModelArms(speech, arm(said), arm(transcript), null).candidate.wer;
    const { words, fillers } = measureStages(speech, [{ clipId: 'speech', transcript, latencyMs: 5, audioMs: 1_000 }]).as_used.groups['voice:computer'];
    return { compared, added: words.added, lost: words.lost, wrongFillers: fillers.wrong };
  };
  it('a hidden phrase costs the same as the phrase written openly', () => {
    const open = measure(`${said} thank you`);
    expect(open).toMatchObject({ compared: 2 / 5, added: 2 });
    for (const hidden of ['[thank you]', '(thank you)', '*thank you*', '<thank you>']) expect(measure(`${said} ${hidden}`)).toEqual(open);
    expect(measure(`${said} (um)`).wrongFillers).toBe(1);
  });
  it('a known marker costs nothing, and does not stand in for the words that were said', () => {
    expect(measure(`[MUSIC] ${said} (applause)`)).toMatchObject({ compared: 0, added: 0, lost: 0 });
    expect(measure('[BLANK_AUDIO]')).toMatchObject({ compared: 1, added: 0, lost: 5 });
  });
  it('words that were said still count when a model puts them in brackets', () => { expect(measure('so we (open) on monday')).toMatchObject({ compared: 0, lost: 0 }); });
  it('lists what the app would hide, and only that', () => {
    expect(hiddenPhrases('[BLANK_AUDIO] so [thank you] we *see you soon* open (applause)')).toEqual(['[thank you]', '*see you soon*']);
    expect(hiddenPhrases('[thanks, bye!] >> hello')).toEqual([]);
  });
  it('the app hides every known marker, so none of them could reach a person', () => {
    for (const marker of KNOWN_MARKERS) expect(cleanedText(`[${marker}](${marker})`)).toBe('');
  });
});
