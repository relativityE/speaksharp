/** The early stop of a selected nightly's journey: when it stops, what it never hides, and that a full nightly is untouched. */
import { describe, expect, it } from 'vitest';
import { atCheckpoint, checkpointSteps, CheckpointReached, endAtCheckpoint, stopAtCheckpoint } from '../live/helpers/rwtCheckpointStop';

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
