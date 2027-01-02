/**
 * After Stop, the filler steps listen to each window of the take again. The costly half of that, the encoder, gets the very same sound every
 * time and gives the very same answer, so its first answer is kept and given again.
 *
 * Nothing is matched by position or by take: an answer is given again only for an input with the same name, type and shape, and equal number
 * for number to a copy of the first one made before it was encoded. Any other input runs the encoder as before.
 */
type EncoderTensor = { type: string; data: Float32Array; dims: readonly number[] };
type EncoderFeeds = Record<string, EncoderTensor>;
type EncoderOutput = Record<string, unknown>;
export interface EncoderSession { run: (feeds: EncoderFeeds, ...rest: unknown[]) => Promise<EncoderOutput> }

/** About 4 MB a window: 64 MB at most, for a take of some seven minutes. Windows after that are encoded again, as before. */
export const MAX_KEPT_WINDOWS = 16;

export interface EncoderReuse {
    /** From here on, until `clear`, answers are kept and given again. */
    keep(): void;
    /** Lets go of every answer. */
    clear(): void;
}

const NOTHING_KEPT: EncoderReuse = { keep: () => undefined, clear: () => undefined };

const sameNumbers = (a: ArrayLike<number>, b: ArrayLike<number>) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
};

/** Only an encoder with one input is handled: with more, an equal sound would not promise an equal answer. */
const onlyInput = (feeds: EncoderFeeds): (EncoderTensor & { name: string }) | null => {
    const names = Object.keys(feeds);
    const input = names.length === 1 ? feeds[names[0]] : undefined;
    return input?.data instanceof Float32Array && input.dims ? { name: names[0], type: input.type, data: input.data, dims: input.dims } : null;
};

export function reuseEncoder(session: EncoderSession | undefined): EncoderReuse {
    if (typeof session?.run !== 'function') return NOTHING_KEPT;
    const encode = session.run.bind(session);
    const kept: (EncoderTensor & { name: string; output: EncoderOutput })[] = [];
    let keeping = false;
    let era = 0;
    const reset = (next: boolean) => { kept.length = 0; era += 1; keeping = next; };
    session.run = async (feeds, ...rest) => {
        const input = keeping ? onlyInput(feeds) : null;
        if (!input) return encode(feeds, ...rest);
        const known = kept.find((one) => one.name === input.name && one.type === input.type && sameNumbers(one.dims, input.dims) && sameNumbers(one.data, input.data));
        // A new holder each time: the library puts its own tensors in the one it is given.
        if (known) return { ...known.output };
        if (kept.length >= MAX_KEPT_WINDOWS) return encode(feeds, ...rest);
        const started = era;
        // Copied before it is encoded: whoever owns the sound may write over it at any time after this.
        const heard = { name: input.name, type: input.type, data: input.data.slice(), dims: [...input.dims] };
        const output = await encode(feeds, ...rest);
        if (keeping && started === era && kept.length < MAX_KEPT_WINDOWS) kept.push({ ...heard, output: { ...output } });
        return output;
    };
    return { keep: () => reset(true), clear: () => reset(false) };
}
