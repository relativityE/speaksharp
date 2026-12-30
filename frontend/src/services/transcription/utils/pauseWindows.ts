import { PRIV_CLOUD_AUDIO } from '../sttConstants';

/**
 * How a finished take is cut for the speech model, which hears at most one window (30 s) at a time.
 *
 * Overlapping windows had to be joined by guessing which words they share. That guess repeated phrases, dropped others and could
 * lose a quiet ending. Here every sample is decoded once: each window ends at the quietest moment near its limit, so no word is
 * cut in two and nothing has to be joined.
 */
const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
/** How far before a window's limit to look for the pause to cut at. */
export const PAUSE_SEARCH_SECONDS = 8;
/** The length of quiet a cut is centred on. */
const PAUSE_SECONDS = 0.3;
const STEP = Math.round(SR * 0.01);
const FRAME = Math.round(SR * 0.02);
/** A frame this far below the take's loud speech holds no speech, even soft speech. */
export const SILENCE_RATIO = 0.02;
/** A take whose loudest speech is below this (-66 dB) is silence: a very soft microphone is still well above it. */
const NO_SOUND_LEVEL = 0.0005;
/** Kept after the last sound, so a soft final consonant is not lost. */
const KEEP_AFTER_SPEECH_SECONDS = 0.3;

function frameLevels(audio: Float32Array): Float32Array {
    const levels = new Float32Array(Math.floor(audio.length / FRAME));
    for (let i = 0; i < levels.length; i++) {
        let squared = 0;
        for (let k = i * FRAME; k < (i + 1) * FRAME; k++) squared += audio[k] ** 2;
        levels[i] = Math.sqrt(squared / FRAME);
    }
    return levels;
}

/** The end of the last frame with sound in it, plus a short tail. */
function endOfSound(levels: Float32Array, silence: number, samples: number): number {
    let last = levels.length - 1;
    while (last >= 0 && levels[last] <= silence) last -= 1;
    return Math.min(samples, (last + 1) * FRAME + Math.round(SR * KEEP_AFTER_SPEECH_SECONDS));
}

function quietestCut(audio: Float32Array, from: number, limit: number): number {
    const width = Math.round(SR * PAUSE_SECONDS);
    let best = Infinity;
    let cut = limit;
    let energy = 0;
    const first = limit - Math.round(SR * PAUSE_SEARCH_SECONDS);
    if (first <= from) return limit;
    for (let k = first; k < first + width; k++) energy += audio[k] ** 2;
    for (let start = first; start + width <= limit; start += STEP) {
        // The latest of equally quiet places, so each window holds as much speech as it can.
        if (energy <= best) { best = energy; cut = start + (width >> 1); }
        for (let k = start; k < start + STEP && k + width < audio.length; k++) energy += audio[k + width] ** 2 - audio[k] ** 2;
        if (energy < 0) energy = 0;
    }
    return cut;
}

/**
 * The windows to decode, in order, as views on `audio`. The silence after the last sound is left out, and so is a window with no
 * sound in it: the model writes words of its own over silence. Null for a take that is silent throughout, so the
 * caller decodes it the ordinary way.
 */
export function pauseWindows(audio: Float32Array, windowSeconds: number): Float32Array[] | null {
    const levels = frameLevels(audio);
    const loud = Float32Array.from(levels).sort()[Math.floor(levels.length * 0.98)] ?? 0;
    if (loud < NO_SOUND_LEVEL) return null;
    const silence = loud * SILENCE_RATIO;
    const end = endOfSound(levels, silence, audio.length);
    const size = Math.round(SR * windowSeconds);
    const windows: Float32Array[] = [];
    let from = 0;
    while (end - from > size) {
        const cut = quietestCut(audio, from, from + size);
        windows.push(audio.subarray(from, cut));
        from = cut;
    }
    windows.push(audio.subarray(from, end));
    return windows.filter((part) => frameLevels(part).some((level) => level > silence));
}

/** The text of each window. No overlap to join, and no timestamps: with them on, the model could end a window before its last sentence. */
export async function decodePauseWindows(
    windows: readonly Float32Array[], options: Record<string, unknown>, decode: (audio: Float32Array, options: Record<string, unknown>) => Promise<string>,
): Promise<string[]> {
    const texts: string[] = [];
    for (const window of windows) texts.push((await decode(window, { ...options, stride_length_s: 0, return_timestamps: false })).trim());
    return texts;
}

export const joinWindows = (texts: readonly string[]): string => texts.filter(Boolean).join(' ');
