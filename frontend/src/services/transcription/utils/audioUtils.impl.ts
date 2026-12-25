import logger from '../../../lib/logger';
import { MicStream, MicStreamOptions } from './types';
import { ENV } from '../../../config/TestFlags';
import { PRIV_CLOUD_AUDIO } from '../sttConstants';
import { FrameReplayBuffer } from './frameReplayBuffer';
import { beginPcmBoundaryCapture, inheritPcmSlice } from '../pcmBoundaryReceipt';
import { markMicAcquisitionError } from '../../../lib/micAccessErrors';

// This file contains the actual implementation for creating a microphone stream
// and is dynamically imported by the 'safe' wrapper file (audioUtils.ts).

// #960: how much recent mic audio to retain for replay to a late onFrame subscriber. Sized well
// beyond the worst observed subscribe latency (~6-9s on a loaded CI runner) so the opening is never
// dropped, while staying bounded (~15s of 16kHz mono Float32 ≈ 0.96 MB).
const REPLAY_BUFFER_SECONDS = 15;

// Return worklet URL from public/ directory
// AudioWorklets MUST be loaded from real HTTP URLs, not bundled data URLs
// This is a platform constraint - Vite's ?url inlining breaks AudioWorklet.addModule()
const getWorkletUrl = (audioContext: AudioContext): Promise<string | null> => {
  // Check if we're in a browser environment with audio worklet support
  if (typeof window !== 'undefined' && audioContext && audioContext.audioWorklet) {
    // Return path to static worklet in public/ directory
    return Promise.resolve('/audio/audio-processor.worklet.js');
  } else {
    // Node.js/test environment - return rejected promise
    return Promise.reject(new Error('Audio worklets not supported in this environment'));
  }
};

interface WindowWithwebkitAudioContext extends Window {
  webkitAudioContext: typeof AudioContext;
  micStream?: MicStream;
  __E2E_BRIDGE_MIC__?: boolean;
  __PRIVATE_MIC_CONSTRAINTS_DEBUG__?: {
    mode: 'raw' | 'default';
    requestedConstraints: boolean | MediaTrackConstraints;
    actualTrackSettings: Partial<MediaTrackSettings>;
    capturedAt: string;
  };
}

// Product default: raw constraints (DSP off) so the local Whisper decode receives
// unprocessed audio, matching the drop-in comparator.
export const RAW_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 1,
};

/**
 * TEST-ONLY mic-constraint selector for isolating the Private app-vs-drop-in
 * boundary (see Private STT report h1_6 A/B). Default behavior is unchanged:
 * `raw` is returned unless a test explicitly opts into `default` (browser-default
 * DSP: echoCancellation/noiseSuppression/autoGainControl ON) via
 * `?privateMicConstraints=default` or localStorage `speaksharp.test.micConstraints`.
 * No product surface depends on this; it exists only so STT testing can A/B the
 * effect of DSP without a code change.
 */
export function resolveAudioConstraints(): { mode: 'raw' | 'default'; constraints: boolean | MediaTrackConstraints } {
  if (typeof window === 'undefined') return { mode: 'raw', constraints: RAW_AUDIO_CONSTRAINTS };
  let requested: string | null = null;
  try {
    requested = new URLSearchParams(window.location.search).get('privateMicConstraints')
      ?? window.localStorage.getItem('speaksharp.test.micConstraints');
  } catch {
    requested = null;
  }
  if (requested === 'default') {
    // Browser-default DSP (echoCancellation/noiseSuppression/autoGainControl on).
    return { mode: 'default', constraints: true };
  }
  return { mode: 'raw', constraints: RAW_AUDIO_CONSTRAINTS };
}

export async function createMicStreamImpl(
  {
    sampleRate = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ,
    frameSize = PRIV_CLOUD_AUDIO.DEFAULT_FRAME_SIZE_SAMPLES,
  }: MicStreamOptions = {}
): Promise<MicStream> {
  // In test mode, return a mock stream to avoid hardware errors in CI.
  // CRITICAL: Bypass mock if we are explicitly running driver-dependent tests.
  if (ENV.isTest && ENV.engineType !== 'real') {
    logger.info('Mocking microphone stream for TEST_ENVIRONMENT');
    const mockStream: MicStream = {
      state: 'ready',
      sampleRate,
      onFrame: () => () => { },
      offFrame: () => { },
      stop: () => { },
      close: () => { },
      _mediaStream: typeof MediaStream !== 'undefined' ? new MediaStream() : null,
    };

    // Expose for E2E synchronization
    if (ENV.DEBUG_ENABLED && typeof window !== 'undefined') {
      (window as unknown as WindowWithwebkitAudioContext).micStream = mockStream;
    }

    return mockStream;
  }

  // Early environment check
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
    throw new Error('Media devices not available in this environment');
  }

  const audioCtx = new (window.AudioContext || (window as unknown as WindowWithwebkitAudioContext).webkitAudioContext)({
    sampleRate: PRIV_CLOUD_AUDIO.MIC_CONTEXT_SAMPLE_RATE_HZ,
  });

  let mediaStream: MediaStream;

  // [Option 2: Software Bridge Mic]
  // In headless environments, real getUserMedia() throws NotSupportedError.
  // We use a synthetic oscillator-based MediaStream if the bridge flag is set.
  if (typeof window !== 'undefined' && (window as unknown as WindowWithwebkitAudioContext).__E2E_BRIDGE_MIC__) {
    logger.info('[MicStream] 🛡️ [System Integrity] Using Software Bridge Mic (Oscillator)');
    const oscillator = audioCtx.createOscillator();
    const dst = audioCtx.createMediaStreamDestination();
    oscillator.connect(dst);
    oscillator.start();
    mediaStream = dst.stream;
  } else {
    const { mode, constraints } = resolveAudioConstraints();
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    } catch (error) {
      // A denied, missing or busy microphone. Mark it as getUserMedia's own failure so the start copy can name
      // the issue (micAccessErrors), and close the context opened above: each retry would otherwise leak one.
      void Promise.resolve().then(() => audioCtx.close()).catch(() => undefined);
      throw markMicAcquisitionError(error);
    }
    // Surface both the REQUESTED constraints and the ACTUAL track settings Chrome
    // returned, so STT testing can confirm what the browser actually applied (the
    // two can differ). Diagnostic only; no behavior depends on this log.
    try {
      const track = mediaStream.getAudioTracks()[0];
      const settings = track?.getSettings?.() ?? {};
      const actualTrackSettings = {
        echoCancellation: (settings as MediaTrackSettings).echoCancellation,
        noiseSuppression: (settings as MediaTrackSettings).noiseSuppression,
        autoGainControl: (settings as MediaTrackSettings).autoGainControl,
        channelCount: (settings as MediaTrackSettings).channelCount,
        sampleRate: (settings as MediaTrackSettings).sampleRate,
      };
      (window as unknown as WindowWithwebkitAudioContext).__PRIVATE_MIC_CONSTRAINTS_DEBUG__ = {
        mode,
        requestedConstraints: constraints,
        actualTrackSettings,
        capturedAt: new Date().toISOString(),
      };
      logger.info({
        micConstraintsMode: mode,
        requestedConstraints: constraints,
        actualTrackSettings,
      }, '[MicStream] getUserMedia constraints applied');
    } catch {
      // Non-fatal: settings introspection is best-effort diagnostics.
    }
  }

  // Load worklet URL dynamically, passing the audio context instance for the check.
  const workletUrl = await getWorkletUrl(audioCtx);
  if (!workletUrl) {
    throw new Error('Audio worklet failed to load');
  }

  // Ensure context is running (required in many browsers)
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  await audioCtx.audioWorklet.addModule(workletUrl);

  const source = audioCtx.createMediaStreamSource(mediaStream);
  const pcmReceipt = beginPcmBoundaryCapture(sampleRate);
  const node = new AudioWorkletNode(audioCtx, 'pcm-downsampler', {
    processorOptions: { targetSampleRate: sampleRate, frameSize, ...(pcmReceipt ? { pcmReceipt: true } : {}) }
  });

  const listeners = new Set<(frame: Float32Array) => void>();
  // #960: bounded replay ring so a LATE onFrame subscriber (Private's saved-utterance listener attaches
  // only after PrivateWhisper.onStart's setup) still receives the frames emitted since mic-create.
  // Without it, worklet frames produced before the late subscribe are dropped → capture loss of the
  // opening on slow-startup environments (measured 28.3s buffer on a 34.5s fixture, no trim). Bounded to
  // REPLAY_BUFFER_SECONDS so long sessions never grow unbounded; well beyond the observed ~6-9s gap.
  const replayBuffer = new FrameReplayBuffer(Math.round(sampleRate * REPLAY_BUFFER_SECONDS));
  let receiptStopRequested = false, receiptCloseTimer: ReturnType<typeof setTimeout> | undefined;
  const closeContext = () => audioCtx.close().catch(err => {
    logger.debug({ err }, '[audioUtils] Best-effort context close failed');
  });
  node.port.onmessage = (e: MessageEvent<unknown>) => {
    const message = e.data !== null && typeof e.data === 'object' ? e.data as Record<string, unknown> : undefined;
    if (pcmReceipt && message?.kind === 'speaksharp-pcm-closed-v1') {
      if (!receiptStopRequested) { pcmReceipt.incomplete('worklet-metadata'); return; }
      clearTimeout(receiptCloseTimer);
      pcmReceipt.closeWorklet(typeof message.frames === 'number' ? message.frames : undefined, typeof message.samples === 'number' ? message.samples : undefined);
      void closeContext(); return;
    }
    const frame = e.data instanceof Float32Array ? e.data : message?.pcm;
    if (!(frame instanceof Float32Array)) { pcmReceipt?.incomplete('worklet-metadata'); return; }
    if (pcmReceipt) {
      if (message?.kind === 'speaksharp-pcm-frame-v1' && typeof message.sequence === 'number' && typeof message.sourceStart === 'number') {
        pcmReceipt.worklet(frame, message.sequence, message.sourceStart);
      } else pcmReceipt.incomplete('worklet-metadata');
    }
    // Store a copy so a listener that transfers/mutates the live frame cannot corrupt the replay ring.
    replayBuffer.push(inheritPcmSlice(frame, frame.slice(0), 0, 'replay'));
    for (const cb of listeners) cb(frame);
  };

  const gainNode = audioCtx.createGain();
  gainNode.gain.value = 0; // Mute the output to prevent feedback
  source.connect(node).connect(gainNode).connect(audioCtx.destination); // destination keeps graph alive

  const stopAndClose = () => {
    if (pcmReceipt && receiptStopRequested) return;
    // The tracks first, each on its own: nothing that fails while the audio graph closes may leave the microphone on.
    for (const track of mediaStream.getTracks()) {
      try { track.stop(); } catch (err) { logger.warn({ err }, '[audioUtils] Microphone track stop failed'); }
    }
    if (pcmReceipt) {
      receiptStopRequested = true;
      // Only diagnostic mode keeps the silent context briefly alive for the
      // worklet's final sequence watermark. Tracks/disconnections stop immediately.
      receiptCloseTimer = setTimeout(() => { pcmReceipt.closeWorklet(); void closeContext(); }, 1000);
      try { node.port.postMessage({ kind: 'speaksharp-pcm-finish-v1' }); }
      catch { clearTimeout(receiptCloseTimer); pcmReceipt.closeWorklet(); void closeContext(); }
    }
    replayBuffer.clear(); // #960: release retained frames on teardown
    try {
      source.disconnect();
      node.disconnect();
    } catch (err) {
      logger.debug({ err }, '[audioUtils] Best-effort disconnect failed');
    }
    if (!pcmReceipt) void closeContext();
  };

  const stream: MicStream = {
    state: 'ready',
    sampleRate,
    onFrame: (cb: (frame: Float32Array) => void) => {
      // #960: replay frames buffered since mic-create (bounded) so a late subscriber does not miss the
      // opening, THEN attach for live frames. Replay is synchronous, so no live frame interleaves.
      replayBuffer.replayTo(cb);
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    offFrame: (cb: (frame: Float32Array) => void) => listeners.delete(cb),
    stop: stopAndClose,
    close: stopAndClose,
    _mediaStream: mediaStream,
  };

  // Expose for E2E synchronization
  if (ENV.DEBUG_ENABLED && typeof window !== 'undefined') {
    (window as unknown as WindowWithwebkitAudioContext).micStream = stream;
    logger.info('[MicStream] 🎤 Ready and exposed to window.micStream');
  }

  return stream;
}
