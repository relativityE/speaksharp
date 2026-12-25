import { readFile } from 'fs/promises';
import type { Page } from '@playwright/test';

/**
 * Nightly 51690450753 (J3.a switching-downloads-no-model-again): the fixture used to reach the page through `page.route`, and
 * Playwright turns the browser's HTTP cache off for a routed page and its workers, unseen by the model witness. The ORT runtime,
 * which relies on that cache, then downloaded again after each product switch. The fixture's exact bytes now travel inside the
 * init script (and the swap's evaluate) as base64, decoded in the page; no route is registered, so the cache stays as the
 * browser has it.
 */
const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');

export interface FixturePlaybackState {
  phase: 'waiting-for-capture' | 'ready' | 'playing' | 'ended' | 'disposed';
  generation: number;
  startedAtMs: number | null;
  endedAtMs: number | null;
  durationSeconds: number | null;
  activeStreams: number;
  /** Cued mode only: browser-clock interval bounding the first rendered sample at fixture position zero. */
  onsetEarliestMs?: number | null;
  onsetLatestMs?: number | null;
}

export interface FixtureAudioOptions {
  /** Default preserves legacy looping. Cue-loop warms with non-speech PCM, then loops from position zero on demand. */
  playback?: 'legacy-loop' | 'controlled-once' | 'cue-loop' | 'cue-once-first';
  /** Negative control: no warm-up PCM even when the cue loop is configured. */
  zeroPreroll?: boolean;
}

/**
 * Deterministic, position-0-aligned fake-audio injection for live STT specs (#960).
 *
 * WHY: `playwright.deployed-live.config.ts` feeds the fixture via Chrome
 * `--use-file-for-fake-audio-capture=<wav>`, a BROWSER-PROCESS-GLOBAL free-running device. When two
 * engines record in one run (Cloud first, Private later), the second samples the fixture mid-stream.
 *
 * P1 (review): the app does NOT necessarily reacquire the mic per recording — `stopTranscription()`
 * leaves `this.mic` set and `ensureMicReadyForStart()` reuses it — so overriding `getUserMedia` alone
 * does NOT guarantee Private restarts at fixture position 0 (it may reuse Cloud's already-advanced
 * stream). To make the harness DETERMINISTIC regardless of mic reuse we expose an explicit reset that
 * restarts the fixture at position 0 on the live MediaStreamDestination(s); the spec calls it right
 * before each recording. We also count getUserMedia calls so the run self-reports reuse vs reacquire.
 */
export async function injectAlignedFixtureAudio(
  page: Page, fixturePath: string, options: FixtureAudioOptions = {},
): Promise<void> {
  const wav = await readFile(fixturePath);

  await page.addInitScript(({ fixtureBase64, mode, zeroPreroll }) => {
    // The fixture's exact bytes, decoded from base64 here (no network, no route, no page global needed). A fresh ArrayBuffer per
    // call: decodeAudioData takes ownership of the one it is given.
    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const lookup = new Int16Array(128).fill(-1);
    for (let i = 0; i < B64.length; i += 1) lookup[B64.charCodeAt(i)] = i;
    const fromBase64 = (text: string): ArrayBuffer => {
      const body = text.replace(/=+$/, '');
      const out = new Uint8Array(Math.floor((body.length * 3) / 4));
      let value = 0, bits = 0, at = 0;
      for (let i = 0; i < body.length; i += 1) {
        const code = body.charCodeAt(i);
        const digit = code < 128 ? lookup[code] : -1;
        if (digit < 0) throw new Error('Fixture audio bytes are not base64');
        value = ((value << 6) | digit) & 0xffffff;
        bits += 6;
        if (bits >= 8) { bits -= 8; out[at] = (value >> bits) & 0xff; at += 1; }
      }
      return out.buffer;
    };
    const firstOnly = mode === 'cue-once-first';
    const cueLoop = mode === 'cue-loop';
    const firstFinished = '__ss_fixture_first_cue_finished__';
    let cueBound = cueLoop || (firstOnly && sessionStorage.getItem(firstFinished) !== '1');
    let controlled = mode === 'controlled-once' || cueBound;
    const md = navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function') return;

    const realGetUserMedia = md.getUserMedia.bind(md);
    const AudioCtx: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    interface FixtureEntry {
      dest: MediaStreamAudioDestinationNode;
      source: AudioBufferSourceNode | null;
      preroll?: AudioBufferSourceNode;
      witness?: ConstantSourceNode;
    }
    const w = window as unknown as {
      __ss_fixtureEntries__?: FixtureEntry[];
      __ss_fixtureGumCalls__?: number;
      __ss_resetFixtureAudio__?: () => void;
      __ss_playFixtureOnce__?: () => Promise<FixturePlaybackState>;
      __ss_fixturePlaybackState__?: () => FixturePlaybackState;
      __ss_disposeFixtureAudio__?: () => Promise<void>;
      __ss_finishFirstFixtureCue__?: () => void;
      __ss_swapFixtureAudio__?: (fixtureBase64: string) => Promise<number>;
    };
    w.__ss_fixtureEntries__ = w.__ss_fixtureEntries__ ?? [];
    w.__ss_fixtureGumCalls__ = w.__ss_fixtureGumCalls__ ?? 0;

    let ctx: AudioContext | null = null;
    let decoded: AudioBuffer | null = null;
    let phase: FixturePlaybackState['phase'] = 'waiting-for-capture';
    let generation = 0;
    let startedAtMs: number | null = null;
    let endedAtMs: number | null = null;
    let onsetEarliestMs: number | null = null;
    let onsetLatestMs: number | null = null;
    const pageEpochNow = () => Date.now();
    const activeEntries = () => (w.__ss_fixtureEntries__ ?? [])
      .filter((entry) => entry.dest.stream.getAudioTracks().some((track) => track.readyState === 'live'));
    const snapshot = (): FixturePlaybackState => ({
      phase, generation, startedAtMs, endedAtMs,
      durationSeconds: decoded?.duration ?? null,
      activeStreams: activeEntries().length,
      ...(cueBound ? { onsetEarliestMs, onsetLatestMs } : {}),
    });
    const stopSources = () => {
      for (const entry of w.__ss_fixtureEntries__ ?? []) {
        if (entry.preroll) {
          try { entry.preroll.stop(); } catch { /* already stopped */ }
          entry.preroll.disconnect();
          entry.preroll = undefined;
        }
        if (entry.witness) {
          entry.witness.onended = null;
          try { entry.witness.stop(); } catch { /* already stopped */ }
          entry.witness.disconnect();
          entry.witness = undefined;
        }
        if (entry.source) {
          entry.source.onended = null;
          try { entry.source.stop(); } catch { /* already stopped */ }
          entry.source.disconnect();
          entry.source = null;
        }
      }
    };

    // Nonzero quiet PCM lets the real mic readiness gate settle without giving it speech.
    // Peak 0.001 is below both the 0.003 speech floor and the leading-trim anchor.
    const warm = (entry: FixtureEntry) => {
      if (!cueBound || zeroPreroll || !ctx) return;
      const preroll = ctx.createBufferSource();
      const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = 0.001 * Math.sin(2 * Math.PI * 110 * i / ctx.sampleRate);
      preroll.buffer = buffer;
      preroll.loop = true;
      preroll.connect(entry.dest);
      preroll.start(0);
      entry.preroll = preroll;
    };

    const startAtZero = (entry: FixtureEntry, when = 0) => {
      if (!ctx || !decoded) return;
      try { entry.source?.stop(); } catch { /* already stopped */ }
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.loop = !controlled || cueLoop;
      src.connect(entry.dest);
      src.start(when, 0); // fixture position 0
      entry.source = src;
    };

    // Restart every live fixture stream at position 0. The spec calls this immediately before each
    // recording, so the engine that records (even one reusing a warm mic) samples from the opening.
    w.__ss_resetFixtureAudio__ = () => {
      if (controlled) {
        if (phase === 'disposed') throw new Error('Fixture audio was disposed');
        stopSources();
        generation += 1;
        startedAtMs = endedAtMs = onsetEarliestMs = onsetLatestMs = null;
        activeEntries().forEach(warm);
        phase = activeEntries().length ? 'ready' : 'waiting-for-capture';
        return;
      }
      for (const entry of w.__ss_fixtureEntries__ ?? []) startAtZero(entry);
    };

    // J3.b Practice-again take: replace the decoded fixture between takes (cue-loop only, never while a take plays). The
    // next armed take then plays the new recording from position 0 through the same capture stream.
    // Hosted run 46964120028: the Practice-again take opens Analytics as a new document, so this script starts again with no
    // AudioContext and no capture yet, and the swap runs before the Start that acquires the mic. The swap therefore creates
    // the context itself (a context made before a gesture starts suspended; decoding works there and getUserMedia resumes
    // it), and the first capture on this document then plays the swapped recording, never the page's default fixture.
    w.__ss_swapFixtureAudio__ = async (swapBase64: string) => {
      if (!cueLoop) throw new Error('Fixture swap needs the cue-loop playback');
      if (phase === 'playing' || phase === 'disposed') throw new Error('Fixture swap needs an idle fixture');
      const swapGeneration = generation;
      ctx = ctx ?? new AudioCtx();
      const buffer = await ctx.decodeAudioData(fromBase64(swapBase64));
      // phase can change while the decode awaits; re-read it (TS narrows it from the check above).
      const after = phase as FixturePlaybackState['phase'];
      if (after === 'playing' || after === 'disposed') throw new Error('Fixture take started during the swap');
      // A reset or a capture that changed the take while the decode awaited makes this swap obsolete.
      if (generation !== swapGeneration) throw new Error('Fixture capture changed during the swap');
      stopSources();
      decoded = buffer;
      generation += 1;
      startedAtMs = endedAtMs = onsetEarliestMs = onsetLatestMs = null;
      activeEntries().forEach(warm);
      phase = activeEntries().length ? 'ready' : 'waiting-for-capture';
      return buffer.duration;
    };

    w.__ss_finishFirstFixtureCue__ = () => {
      if (!firstOnly || !cueBound || (phase !== 'playing' && phase !== 'ended')) throw new Error('First fixture cue was not played');
      stopSources();
      generation += 1;
      sessionStorage.setItem(firstFinished, '1');
      cueBound = controlled = false;
      // Restore exactly the legacy source for any later capture that reuses this stream.
      activeEntries().forEach((entry) => startAtZero(entry));
    };
    w.__ss_fixturePlaybackState__ = snapshot;
    w.__ss_playFixtureOnce__ = async () => {
      if (!controlled) throw new Error('Fixture was not installed in controlled-once mode');
      if (!ctx || !decoded || activeEntries().length !== 1 || phase !== 'ready') {
        throw new Error('Fixture playback requires one live capture stream and an armed ready take');
      }
      const armedGeneration = generation;
      await ctx.resume();
      if (ctx.state !== 'running') throw new Error('Fixture AudioContext did not resume');
      // Recheck after the await: reset/disposal must not start an obsolete take.
      if (generation !== armedGeneration || phase !== 'ready' || activeEntries().length !== 1) {
        throw new Error('Fixture capture changed before playback');
      }
      const entry = activeEntries()[0];
      const take = generation;
      phase = 'playing';
      startedAtMs = performance.now();
      if (cueBound) {
        // Both sources share the audio render clock and destination. A zero-valued
        // one-quantum witness does not modify the recorded WAV. Its end bounds
        // the render start from above; the scheduling call bounds it below.
        const when = ctx.currentTime + 0.02;
        const witness = ctx.createConstantSource();
        witness.offset.value = 0;
        witness.connect(entry.dest);
        entry.witness = witness;
        onsetEarliestMs = pageEpochNow();
        witness.onended = () => {
          if (generation === take && phase === 'playing') onsetLatestMs = pageEpochNow();
          witness.disconnect();
        };
        entry.preroll?.stop(when);
        startAtZero(entry, when);
        witness.start(when);
        witness.stop(when + 128 / ctx.sampleRate);
      } else startAtZero(entry);
      entry.source!.onended = () => {
        if (generation !== take || phase !== 'playing') return;
        phase = 'ended';
        endedAtMs = performance.now();
        entry.source?.disconnect();
        entry.source = null;
      };
      return snapshot();
    };
    w.__ss_disposeFixtureAudio__ = async () => {
      generation += 1;
      phase = 'disposed';
      stopSources();
      for (const entry of w.__ss_fixtureEntries__ ?? []) {
        for (const track of entry.dest.stream.getTracks()) track.stop();
      }
      w.__ss_fixtureEntries__ = [];
      await ctx?.close();
      decoded = null;
    };

    md.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      if (!constraints || !constraints.audio) return realGetUserMedia(constraints);
      if (phase === 'disposed') throw new Error('Fixture audio was disposed');
      const acquisitionGeneration = generation;
      const assertCurrentAcquisition = () => {
        if (phase === 'disposed' || generation !== acquisitionGeneration) {
          throw new Error('Fixture capture changed during microphone acquisition');
        }
      };
      w.__ss_fixtureGumCalls__ = (w.__ss_fixtureGumCalls__ ?? 0) + 1;
      console.log(`LIVE_FIXTURE_GETUSERMEDIA_CALL ${JSON.stringify({ call: w.__ss_fixtureGumCalls__ })}`);

      ctx = ctx ?? new AudioCtx();
      if (ctx.state === 'suspended') {
        try { await ctx.resume(); } catch { /* automated browser usually allows it */ }
      }
      assertCurrentAcquisition();
      if (!decoded) {
        const buffer = await ctx.decodeAudioData(fromBase64(fixtureBase64));
        assertCurrentAcquisition();
        decoded = buffer;
      }

      assertCurrentAcquisition();
      const entry: FixtureEntry = { dest: ctx.createMediaStreamDestination(), source: null };
      try {
        if (!controlled) startAtZero(entry);
        else warm(entry);
        (w.__ss_fixtureEntries__ ?? []).push(entry);
        if (controlled && phase !== 'playing' && phase !== 'ended') phase = 'ready';
        return entry.dest.stream;
      } catch (error) {
        try { entry.source?.stop(); } catch { /* already stopped */ }
        entry.source?.disconnect();
        for (const track of entry.dest.stream.getTracks()) track.stop();
        throw error;
      }
    };
  }, { fixtureBase64: toBase64(wav), mode: options.playback, zeroPreroll: options.zeroPreroll === true });
}

/** Call only after the product has acknowledged capture readiness. This never presses Start or injects a transcript. */
export async function playFixtureAudioOnce(page: Page): Promise<FixturePlaybackState> {
  return page.evaluate(async () => {
    const play = (window as unknown as { __ss_playFixtureOnce__?: () => Promise<FixturePlaybackState> }).__ss_playFixtureOnce__;
    if (!play) throw new Error('Controlled fixture audio is not installed');
    return play();
  });
}

export async function readFixturePlaybackState(page: Page): Promise<FixturePlaybackState> {
  return page.evaluate(() => {
    const read = (window as unknown as { __ss_fixturePlaybackState__?: () => FixturePlaybackState }).__ss_fixturePlaybackState__;
    if (!read) throw new Error('Fixture audio is not installed');
    return read();
  });
}

export async function disposeFixtureAudio(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (window as unknown as { __ss_disposeFixtureAudio__?: () => Promise<void> }).__ss_disposeFixtureAudio__?.();
  });
}

/** Source completion only. Product-side received-frame coverage must be asserted separately. */
export async function waitForFixtureAudioEnd(page: Page, timeoutMs = 120_000): Promise<FixturePlaybackState> {
  const initial = await readFixturePlaybackState(page);
  if (initial.phase === 'ended') return initial;
  if (initial.phase !== 'playing') throw new Error('Fixture source is not playing');
  await page.waitForFunction((generation) => {
    const read = (window as unknown as { __ss_fixturePlaybackState__?: () => FixturePlaybackState }).__ss_fixturePlaybackState__;
    const state = read?.();
    return state && (state.phase === 'ended' || state.phase === 'disposed' || state.generation !== generation);
  }, initial.generation, { timeout: timeoutMs });
  const result = await readFixturePlaybackState(page);
  if (result.phase !== 'ended' || result.generation !== initial.generation) {
    throw new Error('Fixture take was reset or disposed before source completion');
  }
  return result;
}

/**
 * Cue-loop only: replace the recording the next take plays (J3.b's Practice-again take plays its own repeat recording).
 * Call between takes, after `resetFixtureAudioToStart`. Returns the new recording's duration in seconds.
 */
export async function swapFixtureAudio(page: Page, fixturePath: string): Promise<number> {
  const wav = await readFile(fixturePath);
  // No route (see the top of this file): the swap's exact bytes go to the page as base64 in this evaluate.
  return page.evaluate(async (fixtureBase64) => {
    const swap = (window as unknown as { __ss_finishFirstFixtureCue__?: () => void;
      __ss_swapFixtureAudio__?: (b: string) => Promise<number> }).__ss_swapFixtureAudio__;
    if (!swap) throw new Error('Fixture audio is not installed');
    return swap(fixtureBase64);
  }, toBase64(wav));
}

/** Restart the injected fixture at position 0 (call right before a recording starts). No-op if unset. */
export async function resetFixtureAudioToStart(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __ss_resetFixtureAudio__?: () => void }).__ss_resetFixtureAudio__?.();
  });
}

/** How many times the app called getUserMedia — 1 = mic reused across engines, 2+ = reacquired. */
export async function getFixtureGetUserMediaCalls(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __ss_fixtureGumCalls__?: number }).__ss_fixtureGumCalls__ ?? 0,
  );
}

/** After the product's first exact persisted save, restore legacy playback for all later J3.a takes. */
export async function finishFirstFixtureCue(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __ss_finishFirstFixtureCue__: () => void }).__ss_finishFirstFixtureCue__();
  });
}
