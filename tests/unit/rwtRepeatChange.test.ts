import { afterEach, describe, expect, it, vi } from 'vitest';
import { readRepeatChange, readRepeatChangeInPage, type RepeatChangeObservation, type RepeatChangeRead, repeatChangeVerdict } from '../live/helpers/rwtRepeatChange';

const A = 'take-a';
/** The app's own sentences, as the page showed them for a better and a worse Open Mic repeat. */
const better: RepeatChangeRead = {
    sections: 1, originalHref: `/progress/${A}`, comparisons: 1, heading: 'What changed', score: 'Score: 51 → 73 out of 80 (+22 pts)', points: null, said: null,
    parts: [{ part: 'filler', text: 'Filler words: 8 → 30 of 30 (+22 pts)' }, { part: 'pause', text: 'Pauses: 18 → 18 of 25 (no change)' }, { part: 'pace', text: 'Pace: 25 → 25 of 25 (no change)' }],
};
const worse: RepeatChangeRead = { ...better, score: 'Score: 73 → 51 out of 80 (−22 pts)', parts: [{ part: 'filler', text: 'Filler words: 30 → 8 of 30 (−22 pts)' }, ...better.parts.slice(1)] };
const seen = (read: RepeatChangeRead | null, over: Partial<RepeatChangeObservation> = {}): RepeatChangeObservation =>
    ({ name: 'repeat', read, originalId: A, before: '51 / 80', after: '73 / 80', ...over });
const reason = (...screens: RepeatChangeObservation[]) => { const v = repeatChangeVerdict(screens); return `${v.status} ${v.reason}`; };

describe('J1.d: a repeat shows what changed', () => {
    it('PASS: a better and a worse repeat, each screen with the two takes\' own scores', () => {
        expect(reason(seen(better), seen(worse, { before: '73 / 80', after: '51 / 80' }))).toBe('PASS change_matches_saved_takes');
    });
    it('PASS: out of 100 with the transcript part, one point, and a part that moved only by rounding', () => {
        expect(reason(seen({ ...better, score: 'Score: 70 → 71 out of 100 (+1 pt)', parts: [{ part: 'filler', text: 'Filler words: 30 → 30 of 30 (no change)' },
            { part: 'pause', text: 'Pauses: 18 → 19 of 25 (rounding)' }, { part: 'pace', text: 'Pace: 12 → 12 of 25 (no change)' }, { part: 'content', text: 'Transcript: 10 → 10 of 20 (no change)' }] },
        { before: '70 / 100', after: '71 / 100' }))).toBe('PASS change_matches_saved_takes');
    });
    it('PASS: two takes out of different totals are said not to be compared; comparing them FAILs', () => {
        const over = { before: '51 / 80', after: '73 / 100' };
        expect(reason(seen({ ...better, score: 'Score: not compared, because the two takes have different totals.', parts: [] }, over))).toBe('PASS change_matches_saved_takes');
        expect(reason(seen(better, over))).toBe('FAIL score_wrong');
    });
    it.each([
        ['the repeat is not linked', { ...better, sections: 0, comparisons: 0 }, {}, 'FAIL repeat_not_linked'],
        ['it links to another take', { ...better, originalHref: '/progress/take-z' }, {}, 'FAIL compared_with_another_take'],
        ['nothing is compared', { ...better, comparisons: 0, heading: null, score: null, parts: [] }, {}, 'FAIL comparison_missing'],
        ['it shows twice', { ...better, comparisons: 2 }, {}, 'FAIL comparison_shown_twice'],
        ['the score is another one', better, { after: '74 / 80' }, 'FAIL score_wrong'],
        ['the sign is wrong', { ...better, score: 'Score: 51 → 73 out of 80 (−22 pts)' }, {}, 'FAIL score_wrong'],
        ['a part is missing', { ...better, parts: better.parts.slice(1) }, {}, 'FAIL parts_wrong'],
        ['a part has the wrong change', { ...better, parts: [{ part: 'filler', text: 'Filler words: 8 → 30 of 30 (+2 pts)' }, ...better.parts.slice(1)] }, {}, 'FAIL parts_wrong'],
        ['the parts do not add up', { ...better, parts: [better.parts[0], { part: 'pause', text: 'Pauses: 17 → 17 of 25 (no change)' }, better.parts[2]] }, {}, 'FAIL parts_wrong'],
        ['a change is made up for an unscored take', better, { before: null }, 'FAIL score_without_evidence'],
        ['a take has no score', { ...better, score: 'Score: not available for both takes.', parts: [] }, { before: null }, 'HOLD take_not_scored'],
        ['the saved scores were not read', better, { before: 'unread' }, 'HOLD scores_unread'],
        ['the screen was not read', null, {}, 'HOLD comparison_unread'],
        ['the repeated take is unknown', better, { originalId: null }, 'HOLD repeat_take_unread'],
    ] as ReadonlyArray<[string, RepeatChangeRead | null, Partial<RepeatChangeObservation>, string]>)('%s', (_name, read, over, want) => {
        expect(reason(seen(read, over))).toBe(want);
    });
    it('one bad screen decides, and no screen at all HOLDs', () => {
        expect(reason(seen(better), seen(null), seen(better, { after: '74 / 80' }))).toBe('FAIL score_wrong');
        expect(reason(seen(better), seen(null))).toBe('HOLD comparison_unread');
        expect(repeatChangeVerdict(null)).toMatchObject({ status: 'HOLD', reason: 'comparison_unread' });
    });
});

describe('reading it from the page', () => {
    afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; });
    const show = () => {
        vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
        document.body.innerHTML = `<section data-testid="after-take-repeat"><a data-testid="repeat-origin-link" href="/progress/${A}">Repeat</a><div data-testid="repeat-take-comparison"><h3>What changed</h3>
            <p data-testid="repeat-score-comparison">${better.score}</p><ul>${better.parts.map((p) => `<li data-testid="repeat-score-part" data-part="${p.part}">${p.text}</li>`).join('')}</ul></div></section>`;
    };
    it('reads the sentences a person sees, from the named screen only', () => {
        show();
        expect(readRepeatChangeInPage('after-take-repeat')).toEqual(better);
        expect(readRepeatChangeInPage('repeat-origin')).toMatchObject({ sections: 0, comparisons: 0, score: null });
    });
    it('waits for the comparison, and gives back what is there when the wait ends', async () => {
        let t = 0;
        const page = { evaluate: async <A, R>(fn: (arg: A) => R, arg: A) => fn(arg), waitForTimeout: async (ms: number) => { t += ms; if (t === 2_000) show(); } };
        expect(await readRepeatChange(page, 'after-take-repeat', 30_000, () => t)).toEqual(better);
        expect(t).toBe(2_000);
        expect(await readRepeatChange(page, 'repeat-origin', 1_000, () => t)).toMatchObject({ sections: 0 });
    });
});
