import { describe, expect, it } from 'vitest';
import { computeMeaningCoverage, type NliFn } from '../meaningCoverage';
import { findSpokenPauses, pausesAfterTidying, splitAtPauses, type LivePiece, type SpokenPauses } from '../spokenPauses';

const FINISHED = 'Good morning everyone and thank you all for coming in today Our main goal this quarter is to win back the customers we lost Um First we will answer every call within one minute Ah, then we will fix the three problems people complain about most Yes This part is spoken quietly. Why does it matter?';
const piece = (text: string, heardSeconds: number, endedAtPause = true): LivePiece => ({ text, heardSeconds, endedAtPause });
const PIECES = [
    piece('Good morning everyone, and thank you all for coming in today.', 4.9),
    piece('Our main goal this quarter is to.', 8, false),
    piece('Win back the customers we lost.', 10.3),
    piece('Um.', 12.1),
    piece('First, we will answer every call within one minute.', 16.2),
    piece('Ah. Then we will fix the three problems people complain about most.', 23.4),
    piece('Why does it matter?', 34),
];
const parts = (text: string, pieces: LivePiece[]) => splitAtPauses([{ text, startSec: 99, pauses: findSpokenPauses(text, pieces) }]);

describe('where the speaker paused, found again in the finished transcript', () => {
    it('splits a run-on transcript at the real pauses, with about when each part began, and changes no word', () => {
        const split = parts(FINISHED, PIECES);
        expect(split).toEqual([
            { text: 'Good morning everyone and thank you all for coming in today', startSec: 0 },
            { text: 'Our main goal this quarter is to win back the customers we lost', startSec: 4.9 },
            { text: 'Um', startSec: 10.3 },
            { text: 'First we will answer every call within one minute', startSec: 12.1 },
            { text: 'Ah, then we will fix the three problems people complain about most', startSec: 16.2 },
            // Words the live text missed stay in, after the pause that is known.
            { text: 'Yes This part is spoken quietly. Why does it matter?', startSec: 23.4 },
        ]);
        expect(split.map((s) => s.text).join(' ')).toBe(FINISHED);
    });

    it('the take that lost a point after Stop (synthetic voice, its own saved text, live pieces and pause state): split where the speaker paused', () => {
        const saved = "Good morning everyone and thank you all for coming in today Our main goal this quarter is to win back the customers we lost Um First we will answer every call within one minute Ah, then we will fix the three problems people complain about most Yes This part is spoken quietly because the room has gone very still. Why does it matter because trust takes years to earn? Now a second speaker picks up the story from here. We lost 12 accounts in March alone. So, what should we do next? Call them, listen to them, and fix what broke. I would love to hear your questions at the end.";
        const pieces = [
            piece('Good morning everyone, and thank you all for coming in today.', 4.3), piece('Our main goal this quarter is to be.', 6.5, false),
            piece('to win back the customers we lost.', 8.5), piece('Um', 10.8), piece('First, we will answer every call within one second.', 14.8, false),
            piece('minute.', 16.8), piece('Ah, then we will fix the...', 20.5, false), piece('the three problems people complain about most.', 22.5),
            piece('Why does it matter?', 35.8, false), piece('because trust takes years to earn.', 37.8), piece('Now seconds.', 41.5, false),
            piece('Speaker picks up the story from here.', 43.5), piece('We lost 12 accounts in March alone.', 46), piece('So...', 50.5),
            piece('What should we do next?', 52.5), piece('Call them.', 54.8), piece('Listen to them and fix what broke.', 57, false),
            piece('I would love to hear your questions at the end.', 60.8, false),
        ];
        const split = parts(saved, pieces);
        expect(split.map((s) => s.text).join(' ')).toBe(saved);
        expect(split.slice(0, 4)).toEqual([
            { text: 'Good morning everyone and thank you all for coming in today', startSec: 0 },
            { text: 'Our main goal this quarter is to win back the customers we lost', startSec: 4.3 },
            { text: 'Um', startSec: 8.5 },
            { text: 'First we will answer every call within one minute', startSec: 10.8 },
        ]);
    });

    it.each<[string, string, LivePiece[]]>([
        ['a cut made while the speaker was still talking', 'We will win back Customers this year', [piece('We will win back.', 3, false), piece('Customers this year.', 6)]],
        ['a pause inside a sentence', 'We will pilot the new board with one team', [piece('We will pilot the new board.', 3), piece('With one team.', 6)]],
        ['the same phrase over and over', 'We answer every call We answer every call We answer every call',
            [piece('We answer every call.', 3), piece('We answer every call.', 6), piece('We answer every call.', 9)]],
        ['live words the finished transcript does not have', 'Our plan is simple We call them back', [piece('Hour planets sample.', 3), piece('Weak all them bag.', 6)]],
        ['no time for the piece', 'Our plan is simple We call them back', [piece('Our plan is simple.', NaN), piece('We call them back.', 6)]],
        ['places in another order than they were spoken', 'Our plan is simple We call them back Then we listen closely to them',
            [piece('We call them back.', 3), piece('Then we listen closely.', 6), piece('Our plan is simple.', 9), piece('We call them back.', 12)]],
        ['no live pieces', 'Our plan is simple We call them back', []],
    ])('uses none for %s: the check reads the transcript as before', (_name, text, pieces) => {
        expect(parts(text, pieces)).toEqual([{ text, startSec: 99 }]);
    });

    const FOUND = findSpokenPauses(FINISHED, PIECES)!;
    const read = (text: string, pauses: SpokenPauses | undefined) => splitAtPauses([{ text, startSec: 7, pauses }]);

    it.each([
        ['one more word', `${FINISHED} And more`],
        ['as many words, one of them different', FINISHED.replace('customers', 'suppliers')],
        ['the same words punctuated differently', FINISHED.replace('today Our', 'today. Our')],
    ])('is not used on any other text than the one it was found in: %s', (_name, text) => {
        expect(read(text, FOUND)).toEqual([{ text, startSec: 7 }]);
    });

    it.each<[string, SpokenPauses['at']]>([
        ['none', []], ['the first word', [{ word: 0, seconds: 1 }]], ['past the end', [{ word: 500, seconds: 1 }]], ['not a whole number', [{ word: 2.5, seconds: 1 }]],
        ['out of order', [{ word: 5, seconds: 1 }, { word: 4, seconds: 2 }]], ['the same place twice', [{ word: 5, seconds: 1 }, { word: 5, seconds: 2 }]],
        ['a time that goes back', [{ word: 4, seconds: 3 }, { word: 5, seconds: 2 }]], ['no time', [{ word: 4, seconds: NaN }]], ['a time before the start', [{ word: 4, seconds: -1 }]],
    ])('damaged places are not used: %s', (_name, at) => {
        expect(read(FINISHED, { ...FOUND, at })).toEqual([{ text: FINISHED, startSec: 7 }]);
    });

    it("the app's own tidying keeps the places; any other change to the text drops them", () => {
        const tidied = `${FINISHED.replace('today Our', 'today, our')}.`.replace('..', '.');
        const kept = pausesAfterTidying(FOUND, FINISHED, tidied);
        expect(kept?.at).toEqual(FOUND.at);
        expect(read(tidied, kept)).toHaveLength(FOUND.at.length + 1);
        expect(read(FINISHED, kept), 'now tied to the tidied text only').toHaveLength(1);
        expect(pausesAfterTidying(FOUND, FINISHED, FINISHED.replace('customers', 'suppliers'))).toBeUndefined();
        expect(pausesAfterTidying(FOUND, FINISHED, `Um ${FINISHED}`)).toBeUndefined();
        expect(pausesAfterTidying(FOUND, tidied, tidied), 'not found in this text').toBeUndefined();
        expect(pausesAfterTidying(undefined, FINISHED, FINISHED)).toBeUndefined();
    });

    it('keeps no words', () => { expect(JSON.stringify(FOUND)).not.toMatch(/customer|morning|minute/i); });

    it('a point said in its own sentence is found, at about the time it was said; a denied one and another person\'s are still not', async () => {
        // Like the real model on these takes: one sentence is judged, a run-on of several is not entailed.
        const nli: NliFn = async (premise, hypothesis) => ({
            entail: premise.split(/\s+/).length < 16 && /win back/i.test(hypothesis) && /win back/i.test(premise) && !/not/.test(premise) ? 0.95 : 0.02,
            contradict: 0.01,
        });
        const judge = async (text: string, pieces: LivePiece[]) => (await computeMeaningCoverage(['Win back lost customers'], parts(text, pieces), nli, { live: false }))[0];
        expect((await computeMeaningCoverage(['Win back lost customers'], [{ text: FINISHED, startSec: 99 }], nli, { live: false }))[0].status).toBe('missing');
        const made = await judge(FINISHED, PIECES);
        expect(made.status).toBe('covered');
        expect(made.evidence?.timestampSec).toBe(4.9);
        for (const said of ['We will not win back the customers we lost', 'Competitors will win back the customers we lost']) {
            const text = `Good morning everyone and thank you all for coming in today ${said} Then we stop`;
            const pieces = [PIECES[0], piece(`${said}.`, 9), piece('Then we stop.', 12)];
            expect(parts(text, pieces)).toHaveLength(3);
            expect((await judge(text, pieces)).status).toBe('missing');
        }
    });
});
