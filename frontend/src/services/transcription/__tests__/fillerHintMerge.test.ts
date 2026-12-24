import { describe, expect, it } from 'vitest';
import { mergeHintedFillers } from '../fillerHintMerge';
import { COUNTED_FILLER_KEYS } from '@/contracts/fillerCounts';
import { fillerBreakdownModel } from '@/components/analytics/fillerBreakdown';
import { getPdfFillerTableData } from '@/lib/pdfGenerator';
import type { PracticeSession } from '@/types/session';
import { countFillerWords } from '@/utils/fillerWordUtils';
import { countedFillerTotal } from '@/utils/fillerTiers';
import { buildTakeCheckpoint } from '@/utils/takeCheckpoint';

const words = (s: string) => s.toLowerCase().match(/[a-z0-9']+/g) ?? [];
const withoutFillers = (s: string) => words(s).filter((w) => !['um', 'uh', 'ah'].includes(w));

describe('#1818 mergeHintedFillers: the ordinary transcript is kept, agreed fillers are added', () => {
    it('adds each filler where the words around it agree', () => {
        const kept = ' So today I want to talk about our plan for next quarter. The first thing is hiring.';
        const hinted = 'Um, so today I want to talk about, uh, our plan for next quarter. Uh, the first thing is, um, hiring.';
        expect(mergeHintedFillers(kept, hinted)).toEqual({
            text: ' Um, So today I want to talk about uh, our plan for next quarter. Uh, The first thing is um, hiring.', added: 4,
        });
    });

    it('never drops, changes or adds an ordinary word, even when the hinted decode loses or repeats some', () => {
        const kept = 'We will pilot it with one team for two weeks. Each morning the board will highlight work due soon.';
        for (const hinted of ['Um, we will. Um, um, um, um.', 'We will pilot it, uh, with one team. We will pilot it, uh, with one team. Each, um, morning', 'You', '', 'Um.']) {
            const { text } = mergeHintedFillers(kept, hinted);
            expect(withoutFillers(text)).toEqual(withoutFillers(kept));
        }
    });

    it('refuses a filler when the words beside it do not agree', () => {
        expect(mergeHintedFillers('Ask the board for money today.', 'Ask the bored, um, form honey today.').added).toBe(0);
        // One agreeing word is not enough.
        expect(mergeHintedFillers('Send the report on Friday please.', 'Bring a report, uh, on Monday now.').added).toBe(0);
    });

    it('refuses a filler when a phrase was said twice and the hinted decode has it once: it could be either one', () => {
        const twice = 'We need two more engineers. We need two more engineers.';
        expect(mergeHintedFillers(twice, 'We need, uh, two more engineers.')).toEqual({ text: twice, added: 0 });
        const almost = 'We need two more engineers. We need two more people.';
        expect(mergeHintedFillers(almost, 'We need, uh, two more people.')).toEqual({ text: almost, added: 0 });
        // Both are there in the hinted text, so each filler has one place.
        expect(mergeHintedFillers(twice, 'We need two more engineers. We need, uh, two more engineers.'))
            .toEqual({ text: 'We need two more engineers. We need uh, two more engineers.', added: 1 });
        expect(mergeHintedFillers(twice, 'We need, um, two more engineers. We need, uh, two more engineers.').added).toBe(2);
    });
    it('keeps a filler the ordinary decode already wrote, once, with its own label', () => {
        const kept = 'We will start. Ah, I propose a shared board.';
        expect(mergeHintedFillers(kept, 'We will start. Uh, I propose a shared board.')).toEqual({ text: kept, added: 0 });
    });

    it('adds at most one filler in one gap', () => {
        expect(mergeHintedFillers('We need two more engineers.', 'We need, uh, uh, um, two more engineers.')).toEqual({ text: 'We need uh, two more engineers.', added: 1 });
    });

    it('adds a filler at the very end after the final punctuation, before a tag', () => {
        expect(mergeHintedFillers('Any questions today? [BLANK_AUDIO]', 'Any questions today? Um.').text).toBe('Any questions today? Um. [BLANK_AUDIO]');
    });

    it('adds nothing to silence, a blank tag or an empty transcript', () => {
        for (const kept of ['', ' ', '[BLANK_AUDIO]']) expect(mergeHintedFillers(kept, 'Um, uh, um.')).toEqual({ text: kept, added: 0 });
    });

    it('keeps numbers, curly apostrophes and opening quotes with their words', () => {
        expect(mergeHintedFillers('The budget is 500. “Let’s keep it simple.”', "The budget is, uh, 500. Um, let's keep it simple.").text)
            .toBe('The budget is uh, 500. Um, “Let’s keep it simple.”');
    });

    it('the saved counts, a reopened session, Progress and the PDF all count the same fillers the finished transcript shows', () => {
        const { text, added } = mergeHintedFillers('We should start the project on Monday. You know, it is ready and we can open it early.',
            'We should, um, start the project on Monday. Uh, you know, it is ready and, uh, we can open it early.');
        expect(added).toBe(3);
        const saved = buildTakeCheckpoint({ transcript: text, durationSeconds: 60, userWords: [], pauseMetrics: null })!.filler_counts;
        expect(COUNTED_FILLER_KEYS.map((key) => saved[key] ?? 0)).toEqual([1, 2, 0, 1]);
        const reopened = { id: 's', created_at: '2026-12-24T00:00:00.000Z', duration: 60, filler_counts: JSON.parse(JSON.stringify(saved)) } as unknown as PracticeSession;
        const progress = fillerBreakdownModel([reopened]);
        expect(countedFillerTotal(countFillerWords(text))).toBe(4);
        expect(progress.latest?.count).toBe(4);
        expect(progress.rows.map(({ key, latest }) => [key.replace('_', ' '), latest]).sort()).toEqual(getPdfFillerTableData(reopened).sort());
    });
});
