/** The early stop of a selected nightly's journey: when it stops, what it never hides, and that a full nightly is untouched. */
import { describe, expect, it } from 'vitest';
import { atCheckpoint, checkpointSteps, CheckpointReached, endAtCheckpoint, leaseGoneForCheckpoint, leftTakeSettledForCheckpoint, stopAtCheckpoint } from '../live/helpers/rwtCheckpointStop';

const receiptOf = (...steps: string[]) => ({ rows: steps.map((step) => ({ step })), meta: {} as Record<string, string | number | boolean | null> });
const LIST = JSON.stringify(['sign-in', 'session PDF']);

describe('the early stop of a selected nightly', () => {
    it('does nothing when no steps were named, which is every full nightly', () => {
        for (const raw of [undefined, '']) {
            const receipt = receiptOf('sign-in', 'session PDF');
            expect(() => stopAtCheckpoint(receipt, 'next', raw)).not.toThrow();
            expect(receipt.meta).toEqual({});
        }
    });

    it('goes on until every named step is recorded, then stops and says where', () => {
        const early = receiptOf('sign-in');
        expect(() => stopAtCheckpoint(early, 'next', LIST)).not.toThrow();
        expect(early.meta).toEqual({});
        const done = receiptOf('sign-in', 'other', 'session PDF');
        expect(() => stopAtCheckpoint(done, 'row 7', LIST)).toThrow(CheckpointReached);
        expect(done.meta).toEqual({ checkpointStoppedBefore: 'row 7' });
    });

    it('refuses a list it cannot read instead of running on or stopping at once', () => {
        for (const raw of ['{', '[]', '{}', '"sign-in"', '["a","a"]', '[1]', '[""]', 'null']) {
            expect(() => checkpointSteps(raw)).toThrow(/^HOLD checkpoint:/);
            expect(() => stopAtCheckpoint(receiptOf('a'), 'next', raw)).toThrow(/^HOLD checkpoint:/);
        }
    });

    describe('the owner\'s recording lease before a stop', () => {
        type Answer = { data: unknown; error: unknown } | Error | 'never' | { afterMs: number };
        const none = { data: [], error: null }, held = { data: [{ lease_id: 'l' }], error: null };
        const reader = (...answers: Answer[]) => {
            const asked: string[] = [], ended: boolean[] = [];
            const client = { from: () => ({ select: () => ({ eq: (_column: 'user_id', value: string) => ({ abortSignal: (signal: AbortSignal) => {
                asked.push(value);
                const n = asked.length - 1, answer = answers[Math.min(n, answers.length - 1)];
                ended[n] = false;
                signal.addEventListener('abort', () => { ended[n] = true; });
                if (answer instanceof Error) return Promise.reject(answer);
                if (answer === 'never') return new Promise<never>(() => undefined);
                if ('afterMs' in answer) return new Promise<typeof none>((resolve) => { setTimeout(() => resolve(none), answer.afterMs); });
                return Promise.resolve(answer);
            } }) }) }) };
            return { asked, ended, gone: async (boundMs: number, o: { raw?: string; owner?: string; readMs?: number } = {}) => {
                const from = Date.now(), gone = await leaseGoneForCheckpoint(client, o.owner ?? 'owner-1', boundMs, o.raw ?? LIST, { stepMs: 5, readMs: o.readMs ?? 5_000 });
                return { gone, inTime: Date.now() - from < 2_000 };
            } };
        };

        it('is gone only on the server\'s own empty answer, asked again until then', async () => {
            expect((await reader(none).gone(5_000)).gone).toBe(true);
            const later = reader(held, new Error('network'), { data: null, error: { message: 'x' } }, none);
            expect([(await later.gone(5_000)).gone, later.asked]).toEqual([true, ['owner-1', 'owner-1', 'owner-1', 'owner-1']]);
            for (const never of [held, new Error('network'), { data: null, error: null }, { data: [], error: { message: 'x' } }]) expect((await reader(never).gone(30)).gone).toBe(false);
        });

        it('ends a read that never answers, and takes no answer that comes too late', async () => {
            for (const slow of ['never', { afterMs: 80 }] as const) for (const boundMs of [0, 30]) {
                const r = reader(slow);
                expect(await r.gone(boundMs, { readMs: 30 })).toEqual({ gone: false, inTime: true });
                expect([r.ended.length > 0, r.ended.every(Boolean)]).toEqual([true, true]);
            }
            // One hung read does not use up the whole wait.
            const hung = reader('never', none);
            expect([await hung.gone(5_000, { readMs: 20 }), hung.ended]).toEqual([{ gone: true, inTime: true }, [true, false]]);
        });

        it('asks exactly once with no wait allowed, and never in a full nightly or with no owner', async () => {
            const once = reader(held, none);
            expect([(await once.gone(0)).gone, once.asked.length]).toEqual([false, 1]);
            expect((await reader(none).gone(0)).gone).toBe(true);
            for (const o of [{ raw: '' }, { owner: '' }]) for (const boundMs of [0, 5_000]) {
                const unasked = reader(none);
                expect([(await unasked.gone(boundMs, o)).gone, unasked.asked]).toEqual([false, []]);
            }
            expect(await leaseGoneForCheckpoint(null, 'owner-1', 30, LIST)).toBe(false);
        });
    });

    it('asks for J5.b\'s lease release last, only with the left take saved and nothing resumed, and never in a full nightly', async () => {
        const ask = async (rows: Array<{ step: string; verdict: string }>, noResume: boolean, released: boolean, raw: string) => {
            let asked = 0;
            return [await leftTakeSettledForCheckpoint({ rows }, noResume, async () => { asked += 1; return released; }, raw), asked];
        };
        const saved = [{ step: 'leaving saved the left take', verdict: 'PASS' }];
        expect(await ask(saved, true, true, LIST)).toEqual([true, 1]);
        expect(await ask(saved, true, false, LIST)).toEqual([false, 1]);
        for (const [rows, noResume, raw] of [[saved, true, ''], [saved, false, LIST], [[], true, LIST], [[{ ...saved[0], verdict: 'HOLD' }], true, LIST],
            [[saved[0], saved[0]], true, LIST], [[saved[0], { ...saved[0], verdict: 'FAIL' }], true, LIST], [[{ ...saved[0], verdict: 'FAIL' }, saved[0]], true, LIST]] as const)
            expect(await ask([...rows], noResume, true, raw)).toEqual([false, 0]);
    });

    it('ends the body quietly only for the stop itself, and still finalizes', async () => {
        const journey = async (error: Error) => {
            let finalized = 0;
            try { throw error; } catch (e) { endAtCheckpoint(e); } finally { finalized += 1; }
            return finalized;
        };
        expect(await journey(new CheckpointReached('next'))).toBe(1);
        await expect(journey(new Error('the app broke'))).rejects.toThrow('the app broke');
    });

    it('holds an end row for events of steps never reached, and keeps the failure of a step that ran', () => {
        const events = (menu: boolean, pdf: boolean) => [{ step: 'menu', seen: menu }, { step: 'pdf', seen: pdf }];
        const stopped = (...steps: string[]) => ({ ...receiptOf(...steps), meta: { checkpointStoppedBefore: 'next' } });
        expect(atCheckpoint(stopped('menu'), 'FAIL', events(true, false))).toBe('HOLD');
        expect(atCheckpoint(stopped('menu'), 'FAIL', events(false, false))).toBe('FAIL');
        expect(atCheckpoint(stopped('menu', 'pdf'), 'FAIL', events(true, false))).toBe('FAIL');
        expect(atCheckpoint(receiptOf('menu'), 'FAIL', events(true, false))).toBe('FAIL');
        for (const verdict of ['PASS', 'HOLD'] as const) expect(atCheckpoint(stopped(), verdict, events(false, false))).toBe(verdict);
    });
});
