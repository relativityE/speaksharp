/**
 * The one rule for what a model did with a silent recording. The report's own score, the paired comparison, the measured silence group and the
 * screening table all ask here, so one result can never get two verdicts.
 */
import { textToScore } from './modelText';

/** `clean`: no words. `invented_words`: words nobody said, even if the app would hide them. `no_response`: no answer, which is not the same as answering "nothing was said". */
export type SilenceOutcome = 'clean' | 'invented_words' | 'no_response';

/** A known marker such as [BLANK_AUDIO] is not words, and neither is punctuation alone. Any other letter or digit is, in brackets or not. */
export function silenceOutcome(transcript: string | null | undefined): SilenceOutcome {
  if (transcript === null || transcript === undefined) return 'no_response';
  return wordsOnSilence(transcript) ? 'invented_words' : 'clean';
}

/** The invented words themselves, for counting; empty when there are none. */
export function wordsOnSilence(transcript: string): string {
  const text = textToScore(transcript);
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}
