/**
 * @file PrivateWhisper.cold-start-live.test.ts
 * @description Focus Point 1 on a cold start (Sam/PO 2026-11-16). On a first-run account the mic opens
 * before the Private model has downloaded and loaded (TranscriptionService.init creates the mic stream
 * first, then initializes the engine, ~9 s cold in run 43715342978). The mic replays up to 15 s of the
 * audio it captured meanwhile to the late listener (issue 960), so the speech spoken while the model was
 * loading reaches PrivateWhisper in one burst when streaming starts.
 *
 * The contract: that opening speech must reach a LIVE decode (and so the live transcript, where Focus
 * marks a point as covered), not only the Stop-time whole-utterance decode. This drives the real
 * PrivateWhisper with no prewarm: the engine is only "ready" when start() subscribes, after the
 * opening was already spoken. It fails while the live path decodes only the newest window of a
 * cold-start backlog, which drops the opening (Point 1) from live transcription.
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.unmock('../PrivateWhisper');

import PrivateWhisper from '../PrivateWhisper';
import { Result } from '../types';
import { MicStream } from '../../utils/types';
import { PRIV_CLOUD_AUDIO, PRIV_STT, SESSION_PAUSE } from '../../sttConstants';

vi.mock('@xenova/transformers', () => ({}));
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
  TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
  TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  checkAvailability: vi.fn(),
  transcribe: vi.fn(),
  engineStart: vi.fn(),
  engineStop: vi.fn(),
  isMeaningfullySilent: vi.fn().mockReturnValue(false),
  processAudioFrame: vi.fn(),
}));

vi.mock('../../audio/pauseDetector', () => ({
  PauseDetector: vi.fn().mockImplementation(() => ({
    isMeaningfullySilent: mocks.isMeaningfullySilent,
    processAudioFrame: mocks.processAudioFrame,
    getCurrentSilenceDurationSeconds: vi.fn().mockReturnValue(0),
  })),
}));

vi.mock('../../engines/PrivateSTT', () => {
  const MockPrivateSTT = vi.fn().mockImplementation(() => ({
    init: mocks.init,
    checkAvailability: mocks.checkAvailability,
    transcribe: mocks.transcribe,
    start: mocks.engineStart,
    stop: mocks.engineStop,
    getMetadata: vi.fn().mockReturnValue({ candidateId: 'v2:base.en', engineVersion: 'private_v2', modelName: 'base.en', deviceType: 'browser' }),
    getEngineType: vi.fn().mockReturnValue('transformers-js'),
  }));
  return { PrivateSTT: MockPrivateSTT, createPrivateSTT: vi.fn(() => new MockPrivateSTT()) };
});

const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
const FRAME = Math.round(SR * 0.1); // 100 ms mic frames
// Each spoken point is a distinct amplitude, so the fake decoder can say which point it heard.
const POINT_1 = 0.3;
const POINT_2 = 0.5;
// Point 1 spoken quietly (a soft-spoken opening), for the speech-energy case.
const POINT_1_QUIET = 0.08;
const POINT_1_WORDS = 'my main point is planning';
const POINT_2_WORDS = 'the second point is timing';

function frames(seconds: number, value: number): Float32Array[] {
  return Array.from({ length: Math.round(seconds * 10) }, () => new Float32Array(FRAME).fill(value));
}

/** Whether the window holds enough of a point to transcribe it: at least 1.5 s of it, so a window that cut
 *  most of the point away does not count as hearing it. */
function contains(buf: Float32Array, mark: number): boolean {
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (Math.abs(buf[i] - mark) <= 0.01) n++;
  return n >= SR * 1.5;
}

/** The PO script's opening, as the mic captured it while the model was still loading: quiet lead-in,
 *  Point 1 at ~2.9-6.2 s, a pause, then Point 2 from ~7 s. About 10 s in all, inside the 15 s replay. */
function coldStartBacklog(): Float32Array[] {
  return [...frames(2.9, 0), ...frames(3.3, POINT_1), ...frames(0.8, 0), ...frames(3.0, POINT_2)];
}

describe('Focus Point 1 on a cold start: speech spoken while the model loads reaches live transcription', () => {
  let pw: PrivateWhisper;
  let liveTexts: string[];
  let committedTexts: string[];
  let stopped: boolean;

  beforeEach(async () => {
    vi.useFakeTimers();
    Object.values(mocks).forEach((m) => 'mockReset' in m && m.mockReset());
    mocks.init.mockResolvedValue(Result.ok('transformers-js'));
    mocks.checkAvailability.mockResolvedValue({ isAvailable: true, reason: 'CACHE_HIT', message: 'ready' });
    mocks.isMeaningfullySilent.mockReturnValue(false);
    // A fake decoder: it "hears" each point whose audio is in the window it was handed.
    mocks.transcribe.mockImplementation(async (audio: Float32Array) => {
      const point1 = contains(audio, POINT_1) || contains(audio, POINT_1_QUIET);
      const words = [point1 ? POINT_1_WORDS : '', contains(audio, POINT_2) ? POINT_2_WORDS : '']
        .filter(Boolean).join(' ');
      return Result.ok(words);
    });

    liveTexts = [];
    committedTexts = [];
    stopped = false;
    const onTranscriptUpdate = vi.fn((update: { transcript: { partial?: string; final?: string } }) => {
      if (stopped) return;
      const text = update.transcript.partial ?? update.transcript.final ?? '';
      if (text) liveTexts.push(text);
      if (update.transcript.final) committedTexts.push(update.transcript.final);
    });
    pw = new PrivateWhisper({ onTranscriptUpdate, onModelLoadProgress: vi.fn(), onReady: vi.fn(), onStatusChange: vi.fn() });
    await pw.init();
    pw.setFocusDetection(true); // these are Focus Points takes; an Open Mic take waits for a pause instead (openMicCut)
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Starts streaming as a cold start does: the engine is ready only now, and the mic replays the opening. */
  async function coldStartTake(backlog: Float32Array[] = coldStartBacklog(), settleMs = 0, liveValue = POINT_2, liveSeconds = 4, spokenFirstSeconds = 0): Promise<{ liveTranscript: string; committedTranscript: string; liveDecodes: Float32Array[] }> {
    let frameCb: ((f: Float32Array) => void) | undefined;
    // The real mic (audioUtils.impl.ts) replays its buffered frames synchronously to a late subscriber.
    const mic: MicStream = {
      state: 'ready',
      sampleRate: SR,
      onFrame: vi.fn((cb: (f: Float32Array) => void) => {
        frameCb = cb;
        for (const f of backlog) cb(f);
        return () => {};
      }),
      offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream(),
    };
    await pw.start(mic);

    // The speaker keeps talking (Point 2 continues) while live processing runs, as it would in the seconds
    // after the model is ready. The first transcript needs more than one decode to be committed, so this
    // also proves the opening survives that hold rather than only flashing as a provisional partial.
    for (let i = 0; i < liveSeconds * 10; i++) {
      frameCb!(new Float32Array(FRAME).fill(i < spokenFirstSeconds * 10 ? 0.045 : liveValue));
      await vi.advanceTimersByTimeAsync(100);
    }
    // Let a decode still in flight finish before Stop (only the slow-decoder test needs this).
    if (settleMs > 0) await vi.advanceTimersByTimeAsync(settleMs);

    const liveDecodes = mocks.transcribe.mock.calls
      .filter((c) => (c[1] as { final?: boolean } | undefined)?.final !== true)
      .map((c) => c[0] as Float32Array);
    const result = { liveTranscript: liveTexts.join(' '), committedTranscript: committedTexts.join(' '), liveDecodes };
    console.log('[COLD-START-DIAG]', JSON.stringify({
      backlogSeconds: backlog.length / 10,
      liveDecodeSeconds: liveDecodes.map((a) => Number((a.length / SR).toFixed(2))),
      liveDecodesWithPoint1: liveDecodes.filter((a) => contains(a, POINT_1)).length,
      liveTranscript: result.liveTranscript,
      committedTranscript: result.committedTranscript,
    }));
    stopped = true;
    // Stop waits for a decode still in flight; keep the clock moving so a slow decoder can finish.
    const stopping = pw.stop();
    await vi.advanceTimersByTimeAsync(20000);
    await stopping;
    return result;
  }

  it('decodes Point 1 live when it was spoken before the model finished loading (no prewarm)', async () => {
    const { liveTranscript, committedTranscript, liveDecodes } = await coldStartTake();

    expect(liveDecodes.length, 'sanity: live decoding ran once the model was ready').toBeGreaterThan(0);
    expect(liveTranscript, 'sanity: the newest speech (Point 2) is transcribed live').toContain(POINT_2_WORDS);
    // THE CONTRACT: Point 1, spoken while the model was loading, is in the live transcript before Stop.
    expect(liveTranscript, 'Point 1 must be transcribed live, not only at Stop').toContain(POINT_1_WORDS);
    expect(committedTranscript, 'Point 1 must be in the committed live transcript, not only a provisional partial').toContain(POINT_1_WORDS);
  });

  it('keeps Point 1 when the first live decode is held as too thin to show', async () => {
    // The first decode comes back too thin to commit (under FIRST_TRANSCRIPT_MIN_WORDS), so PrivateWhisper holds
    // it and retries with the retained audio. The retry must still reach Point 1, not only the newest window.
    const decode = mocks.transcribe.getMockImplementation()!;
    mocks.transcribe.mockImplementationOnce(async () => Result.ok('my'));
    mocks.transcribe.mockImplementation(decode);

    const { committedTranscript } = await coldStartTake();

    expect(mocks.transcribe.mock.calls.length, 'sanity: the held decode was retried').toBeGreaterThan(1);
    expect(committedTranscript, 'Point 1 must survive a held first decode').toContain(POINT_1_WORDS);
  });

  it('keeps Point 1 through a held first decode when the backlog fills the whole 15 s replay', async () => {
    // A slow cold start: Point 1 right at the start of a full 15 s replay, so the retry audio must hold more
    // than the ordinary 12 s retry tail or the opening is cut before the first transcript commits.
    const decode = mocks.transcribe.getMockImplementation()!;
    mocks.transcribe.mockImplementationOnce(async () => Result.ok('my'));
    mocks.transcribe.mockImplementation(decode);

    const { committedTranscript } = await coldStartTake([...frames(0.5, 0), ...frames(2.0, POINT_1), ...frames(12.5, POINT_2)]);

    expect(committedTranscript, 'Point 1 must survive a held first decode of a 15 s backlog').toContain(POINT_1_WORDS);
  });

  it('commits a quiet Point 1 from a backlog that is mostly pause', async () => {
    // 2 s of soft speech in a 15 s replay: averaged over the whole backlog its RMS falls under the
    // first-transcript gate, so the gates must judge the speech, not the pauses around it.
    const backlog = [...frames(0.5, 0), ...frames(2.0, POINT_1_QUIET), ...frames(12.5, 0)];

    const { committedTranscript } = await coldStartTake(backlog, 0, 0);

    expect(committedTranscript, 'a quiet Point 1 in a long backlog must still commit').toContain(POINT_1_WORDS);
  });

  it('commits Point 1 on a slow device whose decodes run slower than real time', async () => {
    // A slow cold start: each live decode of the backlog takes 16 s, so more than 15 s of new audio arrives
    // before the second round. The window must last for the rounds a first transcript needs, not for a fixed time.
    const decode = mocks.transcribe.getMockImplementation()!;
    mocks.transcribe.mockImplementation(async (audio: Float32Array, opts?: { final?: boolean }) => {
      if (opts?.final !== true) await new Promise((r) => setTimeout(r, 16000));
      return decode(audio, opts);
    });

    const { committedTranscript } = await coldStartTake([...frames(0.5, 0), ...frames(2.0, POINT_1), ...frames(12.5, POINT_2)], 0, POINT_2, 40);

    expect(committedTranscript, 'Point 1 must commit on a slow device').toContain(POINT_1_WORDS);
  }, 120_000);

  it('does not commit a hallucination from a silent backlog with one click in it', async () => {
    // Noise, not speech: 14 s of silence and one 200 ms click. The speech-energy gate must not treat the click
    // as speech, so a hallucinated phrase stays held as it would on the whole buffer's energy.
    mocks.transcribe.mockImplementation(async () => Result.ok('please like and share'));
    const backlog = [...frames(7, 0), ...frames(0.2, 0.15), ...frames(6.8, 0)];

    const { committedTranscript } = await coldStartTake(backlog, 0, 0);

    expect(committedTranscript, 'a click in silence must not commit a phrase').toBe('');
  });

  it('a warm take decodes all audio piled up between slow passes, bounded by the catch-up cap (no replayed backlog)', async () => {
    // A warm take: the model was ready before the mic opened, so nothing is replayed. Slow decodes let audio pile up
    // between passes. J3.b (live run 45144884602): each live decode now keeps all of that pile-up, bounded by the
    // catch-up cap, instead of cutting it to the 3 s window and skipping the older part live.
    const decode = mocks.transcribe.getMockImplementation()!;
    mocks.transcribe.mockImplementation(async (audio: Float32Array, opts?: { final?: boolean }) => {
      if (opts?.final !== true) await new Promise((r) => setTimeout(r, 1500));
      return decode(audio, opts);
    });

    const { liveDecodes } = await coldStartTake([], 2000);

    const maxWarmSeconds = Math.max(PRIV_STT.LIVE_DECODE_CATCHUP_MAX_SECONDS, PRIV_STT.FIRST_TRANSCRIPT_MIN_DURATION_SECONDS);
    expect(liveDecodes.length, 'sanity: live decoding ran').toBeGreaterThan(1);
    // The pile-up between 1.5 s decodes exceeds the old 3 s window, and is decoded rather than dropped.
    expect(Math.max(...liveDecodes.map((a) => a.length / SR)), 'pile-up beyond the old window is decoded').toBeGreaterThan(PRIV_STT.LIVE_DECODE_WINDOW_SECONDS);
    for (const audio of liveDecodes) expect(audio.length / SR).toBeLessThanOrEqual(maxWarmSeconds + 1e-9);
  });

  it.each([
    ['its opening words keep changing as the live window slides', 0.5],
    ['the voice is too quiet to pass the first-words loudness bar', 0.035],
  ])('a warm take confirms its live words before Stop when %s', async (_why, loudness) => {
    // PO human test 2026-12-27: two real takes ran to Stop with every live word still a draft.
    let decodes = 0;
    mocks.transcribe.mockImplementation(async () => {
      decodes += 1;
      return Result.ok(`${['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'][decodes % 6]} we share the weekly plan ${decodes}`);
    });

    const { committedTranscript } = await coldStartTake([], 0, loudness, 20);

    expect(committedTranscript).toContain('we share the weekly plan');
  });

  const WORDS = 'amber birch cedar dune ember fjord grove harbor island jetty kelp lagoon meadow nectar orchid pebble quartz river summit tundra'.split(' ');
  it.each([
    // [what is heard, seconds of real speech first, loudness after it, the decoder's words on decode n]
    ['the same words again and again over room noise', 0, SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 0.7, () => 'invented words over noise'],
    ['the same words over room noise, after real speech put a draft on screen', 1.5, SESSION_PAUSE.SILENCE_RMS_THRESHOLD * 0.7, () => 'invented words over noise'],
    ['one phrase again and again over sustained noise at speech level', 0, 0.035, () => 'invented words over noise'],
    ['one phrase in a growing loop over sustained noise at speech level', 0, 0.035, (n: number) => Array(1 + (n % 5)).fill('invented words over noise').join(' ')],
    ['different words every time over louder noise', 0, 0.035, (n: number) => [0, 7, 14, 1, 9].map((step) => WORDS[(n * 3 + step) % WORDS.length]).join(' ')],
  ])('never confirms invented words: %s', async (_why, spokenSeconds, loudness, invent) => {
    let decodes = 0;
    mocks.transcribe.mockImplementation(async () => Result.ok(invent(decodes += 1)));

    // The opening is live speech here, not a replayed backlog.
    const { committedTranscript, liveDecodes } = await coldStartTake([], 0, loudness, 25, spokenSeconds);

    expect(liveDecodes.length, 'sanity: decoded more often than the hold allows').toBeGreaterThan(PRIV_STT.FIRST_TRANSCRIPT_MAX_HELD_DECODES + 1);
    expect(committedTranscript).toBe('');
  });
});
