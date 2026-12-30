/**
 * #1818: the fillers `mergeHintedFillers` can't place, because the prompted decode heard other words beside them.
 *
 * The finished words are fixed. Walking through them with the filler prompt in front, the speech model itself says how likely a
 * filler is at each gap. One is added only where the model rates a filler likelier than the word that follows. No ordinary word is
 * added, changed or removed, and there is no cutoff to tune.
 */
const SPOKEN = { um: [' um', ' Um', 'Um', ' umm', ' Umm'], uh: [' uh', ' Uh', 'Uh'], ah: [' ah', ' Ah', 'Ah'] } as const;
type Filler = keyof typeof SPOKEN;
const FILLER_NEXT = /^[^\p{L}\p{N}]*(?:um+|uhm|uh+|ah+)(?![\p{L}\p{N}])/iu;
const FILLER_BEFORE = /(?:^|[^\p{L}\p{N}])(?:um+|uhm|uh+|ah+)[^\p{L}\p{N}]*$/iu;
/** Far above any 30-second window; it only ends a pass that would not end by itself. */
const MAX_ADDED = 40;

export interface FillerModel {
    encode(text: string): number[];
    decode(ids: number[]): string;
    /** The model's scores (logits) for the token AFTER each of `ids`, row by row. */
    scores(ids: number[]): Promise<{ data: ArrayLike<number>; vocabulary: number }>;
}

export async function addPreferredFillers(model: FillerModel, prompt: readonly number[], text: string): Promise<{ text: string; added: number }> {
    const words = text.trim();
    // "[silence]" and other tags are not speech: with no spoken word there is no gap for a filler.
    if (!/[\p{L}\p{N}]/u.test(words.replace(/\[[^\]]*\]|\([^)]*\)/g, ''))) return { text, added: 0 };
    const kinds = (Object.keys(SPOKEN) as Filler[]).map((name) => ({
        name, ids: SPOKEN[name].map((form) => model.encode(form)).filter((ids) => ids.length === 1).map(([id]) => id),
    }));
    let ids = [...prompt, ...model.encode(` ${words}`)];
    let from = prompt.length - 1;
    let added = 0;
    while (added < MAX_ADDED) {
        const { data, vocabulary } = await model.scores(ids);
        let place: { at: number; name: Filler } | null = null;
        for (let at = from; at < ids.length - 1 && !place; at++) {
            const next = ids[at + 1];
            // Only before a whole word, and never beside a filler that is already written.
            if (!/^\s+[\p{L}\p{N}]/u.test(model.decode([next]))) continue;
            if (at >= prompt.length && FILLER_BEFORE.test(model.decode(ids.slice(Math.max(prompt.length, at - 4), at + 1)))) continue;
            if (FILLER_NEXT.test(model.decode(ids.slice(at + 1, at + 5)))) continue;
            const row = at * vocabulary;
            const top = data[row + next];
            // Relative to the next word's own score, so the whole vocabulary need not be summed.
            const likelier = kinds.map((kind) => ({ name: kind.name, odds: kind.ids.reduce((sum, id) => sum + Math.exp(data[row + id] - top), 0) }));
            if (likelier.reduce((sum, kind) => sum + kind.odds, 0) > 1) {
                place = { at, name: likelier.reduce((best, kind) => (kind.odds > best.odds ? kind : best)).name };
            }
        }
        if (!place) break;
        const filler = model.encode(` ${place.name},`);
        ids = [...ids.slice(0, place.at + 1), ...filler, ...ids.slice(place.at + 1)];
        from = place.at + filler.length;
        added += 1;
    }
    return added > 0 ? { text: model.decode(ids.slice(prompt.length)).trim(), added } : { text, added: 0 };
}
