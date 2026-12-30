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

    it('takes a lease for gone only on the server\'s own empty answer, however late, and never asks for a full nightly', async () => {
        const reader = (...answers: Array<{ data: unknown; error: unknown } | Error>) => {
            const asked: string[] = [];
            const client = { from: () => ({ select: () => ({ eq: async (_column: 'user_id', value: string) => {
                asked.push(value);
                const answer = answers[Math.min(asked.length, answers.length) - 1];
                if (answer instanceof Error) throw answer;
                return answer;
            } }) }) };
            return { asked, gone: (boundMs: number, raw: string | undefined = LIST, owner = 'owner-1') => leaseGoneForCheckpoint(client, owner, boundMs, 5, raw) };
        };
        const none = { data: [], error: null }, held = { data: [{ lease_id: 'l' }], error: null };
        expect(await reader(none).gone(5_000)).toBe(true);
        const late = reader(held, new Error('network'), { data: null, error: { message: 'x' } }, none);
        expect([await late.gone(5_000), late.asked]).toEqual([true, ['owner-1', 'owner-1', 'owner-1', 'owner-1']]);
        for (const never of [held, new Error('network'), { data: null, error: null }, { data: [], error: { message: 'x' } }]) expect(await reader(never).gone(30)).toBe(false);
        for (const [raw, owner] of [['', 'owner-1'], [LIST, '']]) {
            const unasked = reader(none);
            expect([await unasked.gone(5_000, raw, owner), unasked.asked]).toEqual([false, []]);
        }
        expect(await leaseGoneForCheckpoint(null, 'owner-1', 30, 5, LIST)).toBe(false);
    });

    it('asks for J5.b\'s lease release last, only with the left take saved and nothing resumed, and never in a full nightly', async () => {
        const ask = async (rows: Array<{ step: string; verdict: string }>, noResume: boolean, released: boolean, raw: string) => {
            let asked = 0;
            return [await leftTakeSettledForCheckpoint({ rows }, noResume, async () => { asked += 1; return released; }, raw), asked];
        };
        const saved = [{ step: 'leaving saved the left take', verdict: 'PASS' }];
        expect(await ask(saved, true, true, LIST)).toEqual([true, 1]);
        expect(await ask(saved, true, false, LIST)).toEqual([false, 1]);
        for (const [rows, noResume, raw] of [[saved, true, ''], [saved, false, LIST], [[], true, LIST], [[{ ...saved[0], verdict: 'HOLD' }], true, LIST]] as const)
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
