// @vitest-environment node
/**
 * The three Focus Points recordings must prove MEANING, not wording (PO 2026-12-27): no first/second/third, no point read out as
 * written, points in another order, and one point each partly made, never mentioned and contradicted. If a script drifts back to the
 * points' own words, the keyword matcher starts crediting it and this fails here, not in the nightly.
 * The transcripts are offline whisper-base.en (transformers.js 2.17.2, self-hosted model) on the committed WAVs, 2026-12-27.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveFocusCoverage } from '../../frontend/src/utils/focusCoverage';
import { detectedCountExpected } from '../live/helpers/rwtOracles';

interface Entry { points: string[]; pointSentences: (string | null)[]; topic: string; expectedFinal: string[]; speechSeconds: number; spokenText?: string;
    pointAudioWindows: ([number, number] | null)[]; localV2Baseline: { words: number } }
const FIXTURES = resolve(__dirname, '../fixtures/rwt');
const { fixtures } = JSON.parse(readFileSync(resolve(FIXTURES, 'rwt-fixtures.manifest.json'), 'utf8')) as { fixtures: Record<string, Entry> };
const [full, partial, repeat] = ['focus_points_tts', 'focus_points_partial_tts', 'focus_points_partial_repeat_tts'].map((key) => fixtures[key]);
const generator = readFileSync(resolve(FIXTURES, 'generate-rwt-tts-fixtures.sh'), 'utf8');
const script = (name: string) => new RegExp(`^${name}="([^"]+)"$`, 'm').exec(generator)?.[1] ?? '';
const HEARD = {
    full: 'Here is our plan for a better weekly handoff. One team will try the shared board for two weeks before anyone else uses it. We need it because updates are spread over too many tools and keep getting lost. People cannot tell which changes matter, and we sometimes find out about a deadline too late. On the board, every task has an owner and a due date. Daily reminders show what is coming up, and team mates know who to ask for help, to see if it works. We will track how many deadlines we miss and how much time goes into asking for status. A Friday review will compare those numbers with earlier weeks. If they improve and the team finds the board useful, we will invite another team',
    partial: 'Here is our plan for a better weekly handoff. On one shared board, every task will have an owner and a deadline, so teammates know who to ask for help. We need it because updates are spread over too many tools and keep getting lost. One team will try the board before anyone else uses it. Thanks for listening.',
    repeat: 'Here is our plan for a better weekly handoff. On one shared board, every task will have an owner and a deadline, so teammates know who to ask for help. We need it because updates are spread over too many tools and keep getting lost. One team will try the board for two weeks before anyone else uses it. We are not going to measure missed deadlines or time spent on status requests. Thanks for listening.',
};
const TAKES: [string, Entry, string, string][] = [['full', full, script('FOCUS_POINTS'), HEARD.full], ['partial', partial, script('FOCUS_POINTS_PARTIAL'), HEARD.partial],
    ['repeat', repeat, repeat.spokenText ?? '', HEARD.repeat]];
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const CUES = /\b(first|second|third|fourth|firstly|secondly|thirdly|next|finally|lastly)\b/i;

describe('the Focus Points recordings prove meaning, not wording', () => {
    it.each(TAKES)('%s: no counting words, no point as written, and keywords alone never give the expected result', (_name, entry, spoken, heard) => {
        for (const text of [spoken, heard]) {
            expect(text).not.toBe('');
            expect(text).not.toMatch(CUES);
            for (const point of entry.points) expect(text.toLowerCase()).not.toContain(point.replace(/[.]$/, '').toLowerCase());
            expect(deriveFocusCoverage(entry.points, text, entry.speechSeconds).rows.map((r) => r.status)).not.toEqual(entry.expectedFinal);
        }
        expect(words(heard)).toBe(entry.localV2Baseline.words);
    });
    it('CONTROL: the counting-word check would have refused the old scripts', () => {
        expect('First, updates get lost across scattered tools. Second, a shared board assigns an owner.').toMatch(CUES);
    });
    it.each(TAKES)('%s: each point\'s sentence is really spoken, inside its own window, and not in point order', (_name, entry, spoken) => {
        const at = entry.pointSentences.map((s) => (s === null ? null : spoken.indexOf(s)));
        expect(at).not.toContain(-1);
        expect(at.map((x) => x === null)).toEqual(entry.pointAudioWindows.map((w) => w === null));
        const said = at.flatMap((x, i) => (x === null ? [] : [{ x, start: entry.pointAudioWindows[i]![0], end: entry.pointAudioWindows[i]![1] }]));
        const bySpeech = [...said].sort((a, b) => a.x - b.x);
        expect(bySpeech).toEqual([...said].sort((a, b) => a.start - b.start));
        expect(bySpeech).not.toEqual(said);
        for (const w of said) expect(w.start < w.end && w.end <= entry.speechSeconds).toBe(true);
    });
    it('the full take makes all four; the partial take makes two, one partly and one never; the board sentence stays as spoken', () => {
        expect([full.expectedFinal, partial.expectedFinal]).toEqual([['covered', 'covered', 'covered', 'covered'], ['covered', 'covered', 'partial', 'missing']]);
        expect(detectedCountExpected(partial.expectedFinal)).toBe(3);
        expect(script('FOCUS_POINTS')).toContain('On the board, every task has an owner and a due date.');
        expect(script('FOCUS_POINTS_PARTIAL')).not.toMatch(/measur|track|status|two weeks/i);
    });
    it('the repeat finishes point 3 and contradicts point 4, which still counts as missing', () => {
        expect(repeat.points).toEqual(partial.points);
        expect(repeat.topic).toBe(partial.topic);
        expect(repeat.expectedFinal).toEqual(['covered', 'covered', 'covered', 'missing']);
        expect(repeat.spokenText).toBe(script('FOCUS_POINTS_PARTIAL').replace('try the board before', 'try the board for two weeks before')
            .replace('Thanks for listening.', 'We are not going to measure missed deadlines or time spent on status requests. Thanks for listening.'));
        expect(words(HEARD.repeat)).toBeGreaterThan(words(HEARD.partial));
    });
});
