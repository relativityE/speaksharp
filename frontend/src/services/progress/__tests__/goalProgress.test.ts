import { describe, expect, it } from 'vitest';
import { goalProgress, type GoalTake } from '../goalProgress';

const take = (over: Partial<GoalTake> = {}): GoalTake => ({ product: 'open_mic', wpm: 120, pausesPerMin: 10, silencePercent: 20, fillersPerMin: 3, measurements: null, ...over });
describe('where a goal stands now and before (PO 2026-12-27)', () => {
    it('now is the newest take, before is the average of up to four earlier ones of the same product', () => {
        const takes = [take({ wpm: 118 }), take({ wpm: 100 }), take({ wpm: 500, product: 'focus_points' }), take({ wpm: 110 }), take({ wpm: 90 }), take({ wpm: 104 }), take({ wpm: 999 })];
        expect(goalProgress('pace', takes)).toMatchObject({ now: '118 words a minute', before: '101 words a minute', earlier: 4 });
        expect(goalProgress('pauses', [take({ pausesPerMin: 13.3, silencePercent: 18.4 }), take()])).toMatchObject({ now: '18% silence, 13.3 pauses a minute', before: '20% silence, 10.0 pauses a minute', earlier: 1 });
    });
    it('no fillers says so as best effort, never as a measured zero', () => {
        expect(goalProgress('fillers', [take({ fillersPerMin: 0 }), take()])).toMatchObject({ now: '0 detected, best effort', before: '3.0 a minute' });
    });
    it('NC: an unmeasured take is skipped, and with none measured there is no number', () => {
        expect(goalProgress('fillers', [take({ fillersPerMin: null }), take({ fillersPerMin: 2 })])).toMatchObject({ now: '2.0 a minute', before: null, earlier: 0 });
        expect(goalProgress('pauses', [take({ silencePercent: null })])).toBeNull();
        expect(goalProgress('pace', [])).toBeNull();
    });
});
