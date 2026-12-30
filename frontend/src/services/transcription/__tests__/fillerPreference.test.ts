import { describe, expect, it, vi } from 'vitest';
import { addPreferredFillers } from '../fillerPreference';

/** One token per word (with its leading space), so a test can say how likely a filler is before a given word. */
const model = (likely: Record<string, Partial<Record<'um' | 'uh' | 'ah', number>>>) => {
    const vocabulary = ['<p>', ' um', ' uh', ' ah', ','];
    const id = (word: string) => { if (!vocabulary.includes(word)) vocabulary.push(word); return vocabulary.indexOf(word); };
    const encode = (text: string) => (text.match(/ ?\[[^\]]*\]| ?[\p{L}']+|[^\s\p{L}]/gu) ?? []).map(id);
    const decode = (ids: number[]) => ids.map((i) => vocabulary[i]).join('');
    const scores = vi.fn(async (ids: number[]) => {
        const width = 64;
        const data = new Float32Array(ids.length * width).fill(-20);
        ids.forEach((_, at) => {
            if (at + 1 >= ids.length) return;
            data[at * width + ids[at + 1]] = 0;
            for (const [name, odds] of Object.entries(likely[vocabulary[ids[at + 1]].trim()] ?? {})) data[at * width + id(` ${name}`)] = Math.log(odds!);
        });
        return { data, vocabulary: width };
    });
    return { encode, decode, scores };
};
const PROMPT = [0];

describe('#1818: a filler goes where the model rates it likelier than the next word', () => {
    it('adds the likeliest one, and changes nothing else', async () => {
        expect(await addPreferredFillers(model({ our: { uh: 3, um: 1 } }), PROMPT, 'We need our plan'))
            .toEqual({ text: 'We need uh, our plan', added: 1 });
    });

    it('adds one at the start, and more than one in a take', async () => {
        expect(await addPreferredFillers(model({ We: { um: 5 }, plan: { ah: 2 } }), PROMPT, 'We need our plan'))
            .toEqual({ text: 'um, We need our ah, plan', added: 2 });
    });

    it('counts the three spellings together, because the choice is filler or no filler', async () => {
        expect((await addPreferredFillers(model({ our: { uh: 0.6, ah: 0.6 } }), PROMPT, 'We need our plan')).added).toBe(1);
    });

    it('adds nothing when the next word is likelier', async () => {
        expect(await addPreferredFillers(model({ our: { uh: 0.9 } }), PROMPT, 'We need our plan')).toEqual({ text: 'We need our plan', added: 0 });
    });

    it('keeps a real article: "a" stays when a filler goes before it', async () => {
        expect((await addPreferredFillers(model({ a: { uh: 2 } }), PROMPT, 'I propose a board')).text).toBe('I propose uh, a board');
    });

    it.each(['We need um, our plan', 'We need UM our plan', 'We need uh our plan'])('never puts one beside a filler already there: %s', async (text) => {
        const always = { uh: 9 };
        expect((await addPreferredFillers(model({ um: always, UM: always, uh: always, our: always }), PROMPT, text)).added).toBe(0);
    });

    it.each(['', '  ', '[silence]', '[BLANK_AUDIO]', '(sound of running)'])('never adds one where nobody spoke: "%s"', async (text) => {
        const m = model({ '[silence]': { uh: 9 }, '[BLANK_AUDIO]': { uh: 9 } });
        expect(await addPreferredFillers(m, PROMPT, text)).toEqual({ text, added: 0 });
        expect(m.scores).not.toHaveBeenCalled();
    });
});
