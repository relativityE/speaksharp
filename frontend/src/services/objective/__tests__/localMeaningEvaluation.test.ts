import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authEpoch, setCurrentLogin } from '@/services/loginSessionLog';
import {
    clearLocalMeaning, localMeaningGeneration, localMeaningSnapshot, publishLocalMeaning, selectLocalMeaning,
    subscribeToLocalMeaning, transcriptIdentity,
} from '../localMeaningEvaluation';

const WORDS = 'We cut costs by ten percent. Next we hire two people.';
const POINTS = [{ id: 'p1', label: 'Costs fell' }, { id: 'p2', label: 'Hiring plan' }];
const base = () => ({
    startedAtGeneration: localMeaningGeneration(), sessionId: 's1', ownerId: 'owner-1', epoch: authEpoch(), judged: WORDS,
    engine: 'nli' as const, fallbackReason: undefined,
    points: [{ ...POINTS[0], status: 'covered' }, { ...POINTS[1], status: 'missing' }],
});
const view = { sessionId: 's1', ownerId: 'owner-1', points: POINTS, transcript: WORDS };
const read = (over: Partial<Parameters<typeof selectLocalMeaning>[1]> = {}) => selectLocalMeaning(localMeaningSnapshot(), { ...view, ...over });

describe('localMeaningEvaluation — one on-device result, bound to one exact take', () => {
    beforeEach(() => { setCurrentLogin('owner-1', 1); clearLocalMeaning(); });

    it('a finished meaning check of this take is readable for exactly this take', () => {
        expect(publishLocalMeaning(base())).toBe(true);
        expect(read()?.points.map((p) => p.status)).toEqual(['covered', 'missing']);
        expect(read({ transcript: WORDS.replace('. ', '.\n\n') }), 'line breaks are not words').not.toBeNull();
    });

    it.each([
        ['a keyword verdict', { engine: 'keyword' as const }],
        ['a fallback from the model', { fallbackReason: 'timeout' as const }],
        ['an unknown engine', { engine: undefined }],
        ['no words to check', { judged: '  ' }],
        ['no points', { points: [] }],
        ['a status the model never gives', { points: [{ ...POINTS[0], status: 'unavailable' }] }],
        ['another person', { ownerId: 'owner-2' }],
        ['nobody signed in', { ownerId: null }],
        ['an earlier login', { epoch: -1 }],
    ])('NC: %s is never published as verified', (_label, over) => {
        expect(publishLocalMeaning({ ...base(), ...over })).toBe(false);
        expect(localMeaningSnapshot()).toBeNull();
    });

    it.each([
        ['another take', { sessionId: 's2' }],
        ['another person', { ownerId: 'owner-2' }],
        ['reordered points', { points: [...POINTS].reverse() }],
        ['a reworded point', { points: [{ ...POINTS[0], label: 'Costs rose' }, POINTS[1]] }],
        ['a shorter set', { points: POINTS.slice(0, 1) }],
        ['one changed word', { transcript: WORDS.replace('ten', 'two') }],
        ['words that expired or were not kept', { transcript: null }],
        ['no take on screen', { sessionId: null }],
    ])('NC: not readable for %s', (_label, over) => {
        publishLocalMeaning(base());
        expect(read(over)).toBeNull();
    });

    it('signing out and back in clears it, even for the same person', () => {
        publishLocalMeaning(base());
        setCurrentLogin(null, null);
        expect(localMeaningSnapshot()).toBeNull();
        setCurrentLogin('owner-1', 2);
        expect(read()).toBeNull();
    });

    it('a check that finishes after a new take began cannot publish, before or after the successor has its own result', () => {
        const stale = base();
        clearLocalMeaning(); // the next take started
        expect(publishLocalMeaning(stale)).toBe(false);
        expect(publishLocalMeaning({ ...base(), sessionId: 's2' })).toBe(true);
        expect(publishLocalMeaning(stale)).toBe(false);
        expect(localMeaningSnapshot()?.sessionId).toBe('s2');
    });

    it('keeps no words: only an identity that cannot recreate them', () => {
        publishLocalMeaning(base());
        expect(JSON.stringify(localMeaningSnapshot())).not.toMatch(/percent|hire/);
        expect(transcriptIdentity('a b')).not.toBe(transcriptIdentity('b a'));
        expect(transcriptIdentity('')).toBeNull();
    });

    it('tells subscribers when it appears and when it goes', () => {
        const seen = vi.fn();
        const stop = subscribeToLocalMeaning(seen);
        publishLocalMeaning(base());
        clearLocalMeaning();
        clearLocalMeaning(); // nothing left to clear
        expect(seen).toHaveBeenCalledTimes(2);
        stop();
    });
});

describe('transcriptIdentity — the clauses the meaning check itself reads', () => {
    const SAVED = 'We cut costs by ten percent. Don’t wait, launch in March.';
    it('a recording in sentence pieces and the same text saved as one string are read the same way', () => {
        expect(transcriptIdentity([{ text: 'We cut costs by ten percent.', startSec: 0 }, { text: ' Don’t wait, launch in March. ', startSec: 5 }]))
            .toBe(transcriptIdentity(SAVED));
        expect(transcriptIdentity(SAVED.replace('. ', '.\n\n'))).toBe(transcriptIdentity(SAVED));
    });
    it.each([
        ['a dropped word', SAVED.replace(' in', '')], ['an added word', `Um, ${SAVED}`], ['a changed word', SAVED.replace('ten', 'two')],
        ['another order', 'Don’t wait, launch in March. We cut costs by ten percent.'],
        ['a moved full stop', 'We cut costs by ten percent don’t wait. Launch in March.'],
        ['a dropped apostrophe', SAVED.replace('’', '')], ['an added hyphen', SAVED.replace('ten percent', 'ten-percent')],
        ['a question instead of a statement', SAVED.replace('percent.', 'percent?')], ['other capitals', SAVED.replace('March', 'march')],
    ])('NC: %s is a different text', (_label, other) => expect(transcriptIdentity(other)).not.toBe(transcriptIdentity(SAVED)));
    it('NC: no words, no identity', () => { for (const empty of [null, undefined, '', '  ', []]) expect(transcriptIdentity(empty)).toBeNull(); });
});
