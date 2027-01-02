import { describe, expect, it, vi } from 'vitest';
import { MAX_KEPT_WINDOWS, reuseEncoder } from '../encoderReuse';

const sound = (...data: number[]) => ({ input_features: { type: 'float32', data: Float32Array.from(data), dims: [1, data.length] } });
const setUp = () => {
    const answers: object[] = [];
    const encode = vi.fn(async (_feeds: unknown) => { const last_hidden_state = { answer: answers.length }; answers.push(last_hidden_state); return { last_hidden_state }; });
    const session = { run: encode as (feeds: Record<string, { type: string; data: Float32Array; dims: readonly number[] }>) => Promise<Record<string, unknown>> };
    return { encode, session, reuse: reuseEncoder(session) };
};

describe('reuseEncoder', () => {
    it('encodes each window once and gives its own answer again', async () => {
        const { encode, session, reuse } = setUp();
        reuse.keep();
        const first = await session.run(sound(1, 2));
        const second = await session.run(sound(3, 4));
        expect((await session.run(sound(1, 2))).last_hidden_state).toBe(first.last_hidden_state);
        expect((await session.run(sound(3, 4))).last_hidden_state).toBe(second.last_hidden_state);
        expect(encode).toHaveBeenCalledTimes(2);
    });

    it('never answers for a sound that differs in one number, or in shape, type or name', async () => {
        const { encode, session, reuse } = setUp();
        reuse.keep();
        await session.run(sound(1, 2));
        await session.run(sound(1, 2.0000002));
        const { input_features } = sound(1, 2);
        await session.run({ input_features: { ...input_features, dims: [2, 1] } });
        await session.run({ input_features: { ...input_features, type: 'float16' } });
        await session.run({ another_name: input_features });
        expect(encode).toHaveBeenCalledTimes(5);
    });

    it('compares with the sound as it was encoded, not with a buffer written over since', async () => {
        const { encode, session, reuse } = setUp();
        reuse.keep();
        const feeds = sound(1, 2);
        const first = await session.run(feeds);
        feeds.input_features.data[0] = 9;
        expect((await session.run(feeds)).last_hidden_state, 'the same buffer, another sound').not.toBe(first.last_hidden_state);
        expect((await session.run(sound(1, 2))).last_hidden_state, 'the first sound, another buffer').toBe(first.last_hidden_state);
        expect(encode).toHaveBeenCalledTimes(2);
    });

    it('compares with the sound it was given even when the buffer is written over while it is being encoded', async () => {
        const { encode, session, reuse } = setUp();
        reuse.keep();
        const feeds = sound(1, 2);
        const running = session.run(feeds);
        feeds.input_features.data[0] = 9;
        await running;
        await session.run(sound(9, 2));
        expect(encode).toHaveBeenCalledTimes(2);
    });

    it('keeps its answer whole when the library changes the one it was given', async () => {
        const { session, reuse } = setUp();
        reuse.keep();
        const first = await session.run(sound(1));
        const answer = first.last_hidden_state;
        first.last_hidden_state = 'wrapped by the library';
        const again = await session.run(sound(1));
        expect(again.last_hidden_state).toBe(answer);
        again.last_hidden_state = 'wrapped again';
        expect((await session.run(sound(1))).last_hidden_state).toBe(answer);
    });

    it('keeps nothing before it is asked to, and nothing after it is cleared', async () => {
        const { encode, session, reuse } = setUp();
        await session.run(sound(1));
        await session.run(sound(1));
        expect(encode).toHaveBeenCalledTimes(2);
        reuse.keep();
        await session.run(sound(1));
        reuse.clear();
        await session.run(sound(1));
        expect(encode).toHaveBeenCalledTimes(4);
    });

    it('does not keep an answer that arrives after it was cleared for another take', async () => {
        const { encode, session, reuse } = setUp();
        let finish = () => {};
        encode.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ last_hidden_state: { answer: -1 } }); }));
        reuse.keep();
        const late = session.run(sound(1));
        reuse.keep();
        finish();
        await late;
        expect((await session.run(sound(1))).last_hidden_state).not.toEqual({ answer: -1 });
        expect(encode).toHaveBeenCalledTimes(2);
    });

    it('holds a limited number of windows and encodes the rest as before', async () => {
        const { encode, session, reuse } = setUp();
        reuse.keep();
        for (let i = 0; i <= MAX_KEPT_WINDOWS; i += 1) await session.run(sound(i));
        await session.run(sound(0));
        expect(encode).toHaveBeenCalledTimes(MAX_KEPT_WINDOWS + 1);
        await session.run(sound(MAX_KEPT_WINDOWS));
        expect(encode).toHaveBeenCalledTimes(MAX_KEPT_WINDOWS + 2);
    });

    it('passes a failure on and keeps nothing from it', async () => {
        const { encode, session, reuse } = setUp();
        encode.mockRejectedValueOnce(new Error('out of memory'));
        reuse.keep();
        await expect(session.run(sound(1))).rejects.toThrow('out of memory');
        await session.run(sound(1));
        expect(encode).toHaveBeenCalledTimes(2);
    });

    it('leaves an encoder with several inputs, or no encoder at all, as it is', async () => {
        const { encode, session, reuse } = setUp();
        reuse.keep();
        const two = { ...sound(1), ...{ mask: sound(1).input_features } };
        await session.run(two);
        await session.run(two);
        expect(encode).toHaveBeenCalledTimes(2);
        const none = reuseEncoder(undefined);
        expect(() => { none.keep(); none.clear(); }).not.toThrow();
    });
});
