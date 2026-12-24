/**
 * PO real-voice take 2026-12-23 (#36): the live transcript is rewritten while speaking, and the final decode may legitimately
 * correct it. What the person said must still be there after Stop: the immediate review and the reopened take render the
 * SAME saved text, and no known spoken segment is silently missing from either. The live buffer is never the source.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
import { screen } from '@testing-library/react';
import { render } from '../../../../tests/support/test-utils';
import type { PracticeSession } from '@/types/session';
import type { SttStatus } from '@/types/transcription';
import { grantPracticePrivacy } from '../../../../tests/test-utils/practicePrivacy';

vi.mock('@/components/analytics/SavedPracticeLoopReview', () => ({ SavedPracticeLoopReview: () => null }));
vi.mock('../AISuggestions', () => ({ default: () => null }));

const { SessionOverhaulView } = await import('../SessionOverhaulView');
const { SavedSessionReturn } = await import('../SavedSessionReturn');
const { resolveTranscriptView } = await import('@/lib/storage');

beforeEach(() => { grantPracticePrivacy(); });

const SEGMENTS = [
    'Good morning, today I want to explain a change to our schedule.',
    'Um, deadlines live in different places and updates are easy to miss.',
    'We will pilot the shared board with one team for two weeks.',
    'You know, everyone should see what comes next and who can help.',
];
const wordsOf = (text: string) => text.toLowerCase().match(/[a-z']+/g) ?? [];
/** The known spoken segments whose words do not appear, in order, in the shown text. */
const missingSegments = (shown: string) => {
    const haystack = ` ${wordsOf(shown).join(' ')} `;
    return SEGMENTS.filter((segment) => !haystack.includes(` ${wordsOf(segment).join(' ')} `));
};
const row = (transcript: string): PracticeSession => ({
    id: 'a1b2c3d4-0000-4000-8000-000000000001', user_id: 'user-1', created_at: '2026-12-23T18:12:00Z', duration: 60,
    total_words: wordsOf(transcript).length, wpm: 120, filler_counts: { um: 1 }, transcript_state: 'available', transcript,
} as PracticeSession);

function shownInReview(saved: PracticeSession, liveBuffer: string): string {
    const { unmount } = render(
        <SessionOverhaulView
            authUserId="user-1" isListening={false} sttStatus={{ type: 'idle' } as SttStatus} elapsedTime={0} micLevel={0}
            metricsFillerCount={0} onStartStop={vi.fn()} history={[]} showAnalyticsPrompt scoringElapsedSeconds={60}
            transcriptContent={liveBuffer} reviewTranscript={resolveTranscriptView(saved)}
        />,
    );
    const text = screen.getByTestId('transcript-content').textContent ?? '';
    unmount();
    return text;
}
function shownOnReopen(saved: PracticeSession): string {
    const { unmount } = render(<SavedSessionReturn session={saved} onSeeAllSessions={vi.fn()} />);
    const text = screen.getByTestId('review-transcript').textContent ?? '';
    unmount();
    return text;
}

describe('spoken words are kept after Stop (#36)', () => {
    it('the immediate review and the reopened take show the same saved words, with every known segment', () => {
        const saved = row(SEGMENTS.join(' '));
        const review = shownInReview(saved, 'an earlier live draft that was rewritten');
        const reopened = shownOnReopen(saved);
        expect(missingSegments(review)).toEqual([]);
        expect(missingSegments(reopened)).toEqual([]);
        expect(wordsOf(review)).toEqual(wordsOf(reopened));
        expect(review).not.toContain('an earlier live draft');
    });
    it('NC: a saved transcript that lost a known segment is reported on both surfaces, never masked by the live text', () => {
        const saved = row(SEGMENTS.filter((_, i) => i !== 2).join(' '));
        expect(missingSegments(shownInReview(saved, SEGMENTS.join(' ')))).toEqual([SEGMENTS[2]]);
        expect(missingSegments(shownOnReopen(saved))).toEqual([SEGMENTS[2]]);
    });
});
