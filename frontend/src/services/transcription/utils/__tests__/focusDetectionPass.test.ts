import { describe, it, expect } from 'vitest';
import { earliestNextLiveDecodeMs, joinContinuedPieces, planFocusDetection, tailIsVoiced } from '../focusDetectionPass';
import { PRIV_STT } from '../../sttConstants';

const SR = 16000;
const tone = (seconds: number, amp: number) => Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => amp * Math.sin(i / 5));

describe('J3.b overlap marker pass: when it may run', () => {
  it('a cut is voiced only when its last 0.12 s is at or above the live quiet threshold', () => {
    expect(tailIsVoiced(tone(1, 0.2))).toBe(true);
    expect(tailIsVoiced(tone(1, 0.001))).toBe(false);
    const speechThenQuiet = new Float32Array(SR); speechThenQuiet.set(tone(0.8, 0.2));
    expect(tailIsVoiced(speechThenQuiet)).toBe(false);
    expect(tailIsVoiced(new Float32Array(0))).toBe(false);
  });

  it('the next live decode can start no sooner than the 1 s minimum fill or the 600 ms paint grace', () => {
    expect(PRIV_STT.MIN_TRANSCRIPTION_SECONDS).toBe(1.0);
    expect(PRIV_STT.POST_TRANSCRIPT_PAINT_GRACE_MS).toBe(600);
    expect(earliestNextLiveDecodeMs(100)).toBe(900);
    expect(earliestNextLiveDecodeMs(400)).toBe(600);
    expect(earliestNextLiveDecodeMs(1500)).toBe(600);
  });

  it('runs only after a voiced cut', () => {
    expect(planFocusDetection({ previousSamples: null, previousVoiced: true, pieceSamples: 36000, mainDecodeMs: 300 })).toEqual({ run: false, reason: 'no_previous_piece' });
    expect(planFocusDetection({ previousSamples: 40000, previousVoiced: false, pieceSamples: 36000, mainDecodeMs: 300 })).toEqual({ run: false, reason: 'previous_cut_quiet' });
  });

  it('runs when its predicted cost ends before the next live decode could start', () => {
    const plan = planFocusDetection({ previousSamples: 36000, previousVoiced: true, pieceSamples: 36000, mainDecodeMs: 400 });
    expect(plan).toMatchObject({ run: true, budgetMs: 600 });
    expect((plan as { predictedMs: number }).predictedMs).toBeCloseTo(400 * Math.SQRT2, 6);
  });

  it('yields (skips, never delays) when it could still be running when the next live decode is due', () => {
    // Slow device: a 1.5 s live decode predicts ~2.1 s for the pass, past the earliest next start (600 ms).
    const slow = planFocusDetection({ previousSamples: 36000, previousVoiced: true, pieceSamples: 36000, mainDecodeMs: 1500 });
    expect(slow).toMatchObject({ run: false, reason: 'would_delay_live_decode', budgetMs: 600 });
    // A short current piece after a long previous one raises the ratio and can tip an otherwise fast decode into a skip.
    expect(planFocusDetection({ previousSamples: 40000, previousVoiced: true, pieceSamples: 16000, mainDecodeMs: 400 }).run).toBe(false);
    // The safety factor only ever makes it skip more.
    expect(planFocusDetection({ previousSamples: 36000, previousVoiced: true, pieceSamples: 36000, mainDecodeMs: 400, safety: 1.25 }).run).toBe(false);
  });
});

describe('J3.b continued-piece join (live Focus check only)', () => {
  it('joins the sentence across a cut when the next piece starts in lower case', () => {
    expect(joinContinuedPieces('So teammates know. After that we will pilot the board.', 'with one team before anyone else uses it. Thanks for listening.'))
      .toBe('After that we will pilot the board with one team before anyone else uses it.');
    expect(joinContinuedPieces('pilot the board."', '"with one team')).toBe('pilot the board "with one team'); // the matcher ignores quotes
  });

  it('never joins a real sentence break, a question, an exclamation or an ellipsis', () => {
    expect(joinContinuedPieces('an owner and deadline to every task.', 'So teammates know who to contact.')).toBeNull();
    expect(joinContinuedPieces('Is it ready?', 'then we start.')).toBeNull();
    expect(joinContinuedPieces('We did it!', 'and then some.')).toBeNull();
    expect(joinContinuedPieces('so teammates know who to...', 'for help')).toBeNull();
    expect(joinContinuedPieces('We\'ll call Dr.', 'Smith tomorrow.')).toBeNull();
    expect(joinContinuedPieces('pilot the board with', 'one team')).toBeNull(); // no mark: the transcript already reads on
    expect(joinContinuedPieces('', 'with one team')).toBeNull();
    expect(joinContinuedPieces('pilot the board.', '')).toBeNull();
  });
});
