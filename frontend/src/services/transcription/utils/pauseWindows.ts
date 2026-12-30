import { PRIV_CLOUD_AUDIO } from '../sttConstants';

/**
 * How a finished take is cut for the speech model, which hears at most one window (30 s) at a time.
 *
 * Overlapping windows had to be joined by guessing which words they share. That guess repeated phrases, dropped others and could
 * lose a quiet ending. Here every sample is decoded once: each window ends at the last real pause before its limit, so no word is
 * cut in two and nothing has to be joined. A take that goes on too long without a pause is not cut here (see `finishedTake`).
 */
const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
/** The pause to cut at is looked for this close to a window's limit first, then further back, but never in its first half. */
export const PAUSE_SEARCH_SECONDS = 8;
/** The length of quiet a cut is centred on. */
const PAUSE_SECONDS = 0.3;
/**
 * A pause is this far (20 dB) below the speech on both sides of it. In recordings of people the quietest moment in eight seconds is
 * 22 dB or more below; in speech joined with no pause it is 7 to 16 dB below, inside a word.
 */
const PAUSE_RATIO = 0.1;
/** The speech on each side is looked for this close: a phrase that goes on softly after loud speech is speech, not a pause. */
const PAUSE_SIDE_SECONDS = 1;
const STEP = Math.round(SR * 0.01);
const FRAME = Math.round(SR * 0.02);
/** A frame this far (-46 dB) below the take's loud speech holds no speech, even a phrase said under the breath. */
export const SILENCE_RATIO = 0.005;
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

const hasSound = (part: Float32Array, silence: number) => frameLevels(part).some((level) => level > silence);

/** The end of the last frame with sound in it, plus a short tail. */
function endOfSound(levels: Float32Array, silence: number, samples: number): number {
    let last = levels.length - 1;
    while (last >= 0 && levels[last] <= silence) last -= 1;
    return Math.min(samples, (last + 1) * FRAME + Math.round(SR * KEEP_AFTER_SPEECH_SECONDS));
}

/** Soft speech is raised to this share of the take's loud level, by at most `MAX_GAIN` (20 dB). */
const LEVEL_SHARE = 0.5;
const MAX_GAIN = 10;
/** Loudness is judged over this many frames (0.4 s) to each side, so a word keeps its shape. */
const LEVEL_FRAMES = 20;

/**
 * The take with its soft speech raised. The model treats soft words after loud ones as the end of the speech and drops them; at an
 * even volume it writes them down. Loud speech and silence are left as they are.
 */
function evenVolume(audio: Float32Array, levels: Float32Array, loud: number, silence: number): Float32Array {
    const power = new Float64Array(levels.length + 1);
    for (let i = 0; i < levels.length; i++) power[i + 1] = power[i] + levels[i] ** 2;
    const gains = levels.map((_, i) => {
        const from = Math.max(0, i - LEVEL_FRAMES);
        const to = Math.min(levels.length, i + LEVEL_FRAMES + 1);
        const around = Math.sqrt((power[to] - power[from]) / (to - from));
        return around <= silence ? 1 : Math.min(MAX_GAIN, Math.max(1, (LEVEL_SHARE * loud) / around));
    });
    const even = new Float32Array(audio.length);
    for (let k = 0; k < audio.length; k++) {
        // Between the middles of two frames the gain changes smoothly, so no step is heard.
        const at = Math.min(levels.length - 1, Math.max(0, k / FRAME - 0.5));
        const i = Math.floor(at);
        const next = gains[Math.min(levels.length - 1, i + 1)];
        even[k] = Math.max(-1, Math.min(1, audio[k] * (gains[i] + (next - gains[i]) * (at - i))));
    }
    return even;
}

/** The middle of the last pause in the second half of a window, or null when the speech there never pauses. */
function lastPause(audio: Float32Array, levels: Float32Array, silence: number, from: number, limit: number): number | null {
    const width = Math.round(SR * PAUSE_SECONDS);
    const reach = Math.round(SR * PAUSE_SEARCH_SECONDS);
    const side = Math.round((SR * PAUSE_SIDE_SECONDS) / FRAME);
    const loudest = (first: number, last: number) => levels.subarray(Math.max(0, first), Math.max(0, last)).reduce((most, level) => Math.max(most, level), 0);
    const isPause = (start: number, level: number) => level <= silence || level <= PAUSE_RATIO * Math.min(
        loudest(Math.floor(start / FRAME) - side, Math.floor(start / FRAME)),
        loudest(Math.ceil((start + width) / FRAME), Math.ceil((start + width) / FRAME) + side));
    // Every window holds at least half of what the model can, so a take is never cut into many small ones.
    const earliest = from + ((limit - from) >> 1);
    for (let end = limit; end - width > earliest; end -= reach - width) {
        const first = Math.max(earliest, end - reach);
        let best = Infinity;
        let cut: number | null = null;
        let energy = 0;
        for (let k = first; k < first + width; k++) energy += audio[k] ** 2;
        for (let start = first; start + width <= end; start += STEP) {
            // The latest of equally quiet places, so each window holds as much speech as it can.
            if (energy <= best && isPause(start, Math.sqrt(energy / width))) { best = energy; cut = start + (width >> 1); }
            for (let k = start; k < start + STEP && k + width < audio.length; k++) energy += audio[k + width] ** 2 - audio[k] ** 2;
            if (energy < 0) energy = 0;
        }
        if (cut !== null) return cut;
    }
    return null;
}

/** `windows`: decode each once, in order. Null: decode `audio` whole, the ordinary way. */
export interface FinishedTake { windows: Float32Array[] | null; audio: Float32Array }

/**
 * A finished take made ready for the model: soft speech raised (`evenVolume`), the silence after the last sound left out, and cut into
 * windows at its pauses. A window with no sound in it is left out: the model writes words of its own over silence.
 * No windows for a take that is silent throughout (its audio is left as it is), or for one that somewhere goes on too long without a
 * pause: a cut there would split a word, so it is decoded whole with overlap, its soft speech raised all the same.
 */
export function finishedTake(audio: Float32Array, windowSeconds: number): FinishedTake {
    const levels = frameLevels(audio);
    const loud = Float32Array.from(levels).sort()[Math.floor(levels.length * 0.98)] ?? 0;
    if (loud < NO_SOUND_LEVEL) return { windows: null, audio };
    const silence = loud * SILENCE_RATIO;
    const end = endOfSound(levels, silence, audio.length);
    const even = evenVolume(audio, levels, loud, silence);
    const whole = even.subarray(0, end);
    const size = Math.round(SR * windowSeconds);
    const windows: Float32Array[] = [];
    let from = 0;
    while (end - from > size) {
        const cut = lastPause(audio, levels, silence, from, from + size);
        if (cut === null) return { windows: null, audio: whole };
        if (hasSound(audio.subarray(from, cut), silence)) windows.push(even.subarray(from, cut));
        from = cut;
    }
    if (hasSound(audio.subarray(from, end), silence)) windows.push(even.subarray(from, end));
    return { windows, audio: whole };
}

/** The windows of a finished take, or null when it has none to cut (`finishedTake`). */
export const pauseWindows = (audio: Float32Array, windowSeconds: number): Float32Array[] | null => finishedTake(audio, windowSeconds).windows;

/** The text of each window. No overlap to join, and no timestamps: with them on, the model could end a window before its last sentence. */
export async function decodePauseWindows(
    windows: readonly Float32Array[], options: Record<string, unknown>, decode: (audio: Float32Array, options: Record<string, unknown>) => Promise<string>,
): Promise<string[]> {
    const texts: string[] = [];
    for (const window of windows) texts.push((await decode(window, { ...options, stride_length_s: 0, return_timestamps: false })).trim());
    return texts;
}

export const joinWindows = (texts: readonly string[]): string => texts.filter(Boolean).join(' ');
