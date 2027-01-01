/** A take's evaluation is written just after its save, and a Focus Points take's points may land after that, so an early "unavailable" or "partial", or a read that failed, is read again before it is said. */
export const REREAD_MS = 2_000;
export const MAX_READS = 6;

/** Reads until `settled` says the answer is final, or the reads run out: then the last answer stands, and a last failed read rejects. */
export async function readUntilSettled<T>(read: () => Promise<T>, settled: (value: T) => boolean, signal: AbortSignal): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
        let result: { value: T } | null = null;
        try {
            result = { value: await read() };
        } catch (cause) {
            if (attempt >= MAX_READS || signal.aborted) throw cause;
        }
        if (result && (settled(result.value) || attempt >= MAX_READS)) return result.value;
        await new Promise((resolve) => { setTimeout(resolve, REREAD_MS); });
        // Another take or owner is on screen, or the user left: nobody reads this answer.
        if (signal.aborted) {
            if (result) return result.value;
            throw new Error('READ_ABANDONED');
        }
    }
}
