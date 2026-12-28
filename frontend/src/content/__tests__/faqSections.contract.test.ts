import { describe, it, expect } from 'vitest';
import { FAQ_SECTIONS } from '../faqSections';
import { PRIV_STT } from '@/services/transcription/sttConstants';
import { DASHBOARD_PAGINATION_LIMIT } from '@/config/env';
import { FILLER_RATE_ZERO_QUALITY, PACE_IDEAL, SILENCE_IDEAL } from '@/utils/aggregateProgress';
import { TRANSCRIPT_PARTS } from '@/contracts/transcriptPoints';
import { calculateSessionImprovement, SCORE_POINTS } from '@/services/progress/sessionImprovement';
import { sessionImprovementChangeLabel } from '@/services/progress/sessionImprovementCopy';

/**
 * The FAQ is a set of product claims. These casualties bind each claim to the contract it describes, so
 * a stale answer fails CI instead of reaching a user. The 2026-09-18 audit found every Progress answer
 * repeating a four-signal model (filler rate, clarity, pace, pause rhythm) that never shipped, plus an
 * unlimited-length promise and absolute audio wording.
 */
const text = FAQ_SECTIONS.flatMap((s) => s.items.flatMap((i) => [i.question, ...i.answer])).join('\n');
const answerOf = (id: string) =>
    FAQ_SECTIONS.flatMap((s) => s.items).find((i) => i.id === id)?.answer.join(' ') ?? '';

describe('FAQ claims match the shipped contracts', () => {
    it('PO 2026-12-23: Clear delivery, focus and goals answers match the shipped Progress page', async () => {
        const { ANALYTICS_THRESHOLDS } = await import('@/utils/sessionAnalysis');
        const clarity = answerOf('clear-delivery');
        expect(clarity).toMatch(/not a fluency assessment/);
        // The pace band in the answer is the scorer's real band.
        expect(clarity).toContain(`below ${ANALYTICS_THRESHOLDS.VERY_SLOW_WPM} or above ${ANALYTICS_THRESHOLDS.FAST_WPM} words per minute`);
        expect(clarity).toMatch(/only for takes whose fillers were measured/);
        // the full derivation — the transcript error-marker penalty — and what it does NOT use.
        expect(ANALYTICS_THRESHOLDS.ERROR_MARKER_CLARITY_PENALTY).toBeGreaterThan(0);
        expect(clarity).toMatch(/transcript error markers/);
        expect(clarity).toMatch(/does not use your measured pauses or what you meant/);
        expect(clarity).toMatch(/only knows the fillers that were detected/);
        // the average of up to four earlier sessions, never including the newest.
        for (const id of ['progress-goals', 'how-progress-measured']) {
            expect(answerOf(id)).toMatch(/earlier matching sessions \(up to four\)/);
            expect(answerOf(id)).toMatch(/score out of 100/);
        }
        const focus = answerOf('progress-focus');
        expect(focus).toContain('Focus changes which cards and trends you see. It doesn’t change your goals.');
        expect(focus).toMatch(/Speak Clearly, the default/);
        expect(focus).toMatch(/Reset to default/);
        // NEGATIVE CONTROLS: the removed focus and the removed goal never reappear in the FAQ.
        expect(text).not.toMatch(/Sound Confident/);
        expect(answerOf('progress-goals')).toMatch(/pauses, filler words, pace or the latest AI feedback/);
        expect(answerOf('progress-goals')).not.toMatch(/week/i);
        expect(answerOf('progress-goals')).not.toMatch(/clarity|Clear delivery/i);
        for (const id of ['progress-goals', 'why-not-counted']) {
            expect(answerOf(id)).toContain(`latest scored session among your most recent ${DASHBOARD_PAGINATION_LIMIT} sessions`);
        }
    });

    it('CASUALTY (#1254): Focus Points vocabulary is the UI\'s "Detected", never "Covered"', () => {
        expect(answerOf('focus-points-detect')).toMatch(/“Detected” means something you said was close in meaning/);
        expect(answerOf('open-floor-vs-focus-points')).toMatch(/whether it was detected in your transcript/);
        expect(text).not.toMatch(/“Covered”|evidence you covered/);
    });

    it('explains the score and its points with the numbers the app itself shows, and never a percentage', () => {
        const a = answerOf('how-progress-measured');
        expect(a).toMatch(/fillers per minute.*pace.*pause rhythm/i);
        // PO 2026-12-27: the points in the answer are the scorer's own.
        expect(a).toContain(`filler words ${SCORE_POINTS.filler}, pauses ${SCORE_POINTS.pause}, pace ${SCORE_POINTS.pace} and your transcript ${SCORE_POINTS.content}`);
        expect(a).toContain(`your main idea ${TRANSCRIPT_PARTS.main_idea}, the support for it ${TRANSCRIPT_PARTS.support} and your ending ${TRANSCRIPT_PARTS.ending}`);
        expect(a).toContain(`out of ${100 - SCORE_POINTS.content}`);
        expect(a).toContain(`${PACE_IDEAL[0]} to ${PACE_IDEAL[1]} words a minute`);
        expect(a).toContain(`none left at ${FILLER_RATE_ZERO_QUALITY} a minute`);
        expect(SILENCE_IDEAL).toEqual([5, 20]);
        const score = (n: number) => ({ filler: n, pace: n, pause: n, content: n });
        for (const scores of [[40, 55], [40, 55, 50]]) {
            expect(a).toContain(`“${sessionImprovementChangeLabel(calculateSessionImprovement(scores.map(score)))}”`);
        }
        expect(FAQ_SECTIONS.find((s) => s.id === 'progress')!.items.flatMap((i) => i.answer).join(' ')).not.toMatch(/%|percent/i);
        expect(a).not.toMatch(/clarity score/i);
    });

    it('the first session is the baseline, in the words the app shows', () => {
        // The FAQ QUOTES the product's first-session line, so the quote must be the product's real text. It said
        // "baseline set" — a string the Progress panel never showed — and shipped that way in #1504.
        const quoted = /“([^”]+)”/.exec(answerOf('first-session-baseline'))?.[1];
        expect(quoted).toBe(sessionImprovementChangeLabel({ status: 'baseline', score: 40, outOf: 100, firstSession: true, current: { filler: 40, pace: 40, pause: 40 } }));
    });

    it('CASUALTY: eligibility is never reduced to duration alone', () => {
        const a = answerOf('why-not-counted');
        expect(a).toMatch(/30 seconds/);
        expect(a).toMatch(/75 words/);
        expect(a).toMatch(/transcript/i);
        expect(a).toMatch(/verified record/i);
        expect(text).not.toMatch(/qualifies once it is long enough/i);
    });

    it('CASUALTY: states the PRODUCT recording cap, never the memory backstop or "unlimited"', () => {
        expect(text).not.toMatch(/as long as you like|unlimited|no time limit/i);
        // The binding cap is MAX_PRIVATE_RECORDING_SECONDS. MAX_UTTERANCE_SECONDS is a memory backstop set
        // deliberately ABOVE it (a normal take never reaches it) — quoting it told users 15 min instead of 10.
        const capMinutes = PRIV_STT.MAX_PRIVATE_RECORDING_SECONDS / 60;
        expect(PRIV_STT.MAX_UTTERANCE_SECONDS).toBeGreaterThan(PRIV_STT.MAX_PRIVATE_RECORDING_SECONDS);
        expect(answerOf('open-floor-vs-focus-points')).toMatch(new RegExp(`up to ${capMinutes} minutes per recording`));
        expect(text).not.toMatch(new RegExp(`${PRIV_STT.MAX_UTTERANCE_SECONDS / 60} minutes`));
    });

    it('CASUALTY: Focus Points is described as detector evidence, not proof of what was meant', () => {
        expect(text).not.toMatch(/actually hit/i);
        expect(answerOf('focus-points-detect')).toMatch(/compares the meaning of what you said/i);
        expect(answerOf('focus-points-detect')).not.toMatch(/matching words/i);
        expect(answerOf('focus-points-detect')).toMatch(/not that you made the point well/i);
    });

    it('the filler answer names exactly the words the app counts', async () => {
        const { COUNTED_FILLER_KEYS } = await import('@/contracts/fillerCounts');
        const named = [...answerOf('filler-words').matchAll(/"([^"]+)"/g)].map((m) => m[1].replace(' ', '_'));
        expect(named).toEqual([...COUNTED_FILLER_KEYS]);
    });

    it('the privacy choice and the empty Progress page name pace, pauses and fillers, never "clarity"', async () => {
        const { readFileSync } = await import('node:fs');
        const { PRIVACY_PROMPT_COPY } = await import('@/components/privacy/privacyCopy');
        expect(PRIVACY_PROMPT_COPY.saveHelp).toBe('Your measurements (pace, pauses and fillers) are saved either way.');
        const empty = /description="(Save a practice session to see[^"]*)"/.exec(readFileSync('frontend/src/components/AnalyticsDashboard.tsx', 'utf8'))?.[1];
        expect(empty).toMatch(/pace, pauses, fillers/);
        expect(empty).not.toMatch(/clarity/i);
    });

    it('a delayed review names the button the card really shows, and promises no automatic retry', () => {
        expect(answerOf('review-status')).toMatch(/“Check for review”/);
        expect(answerOf('review-status')).not.toMatch(/automatic/i);
    });

    it('audio: processed in memory, never uploaded or saved — not an absolute "not recorded"', () => {
        expect(answerOf('audio-private')).toMatch(/processed in memory/i);
        expect(answerOf('audio-private')).toMatch(/never uploaded or saved/i);
        expect(text).not.toMatch(/audio is not recorded/i);
    });

    it('what is saved: separate transcript saving and AI coaching choices, with generic disclosure', () => {
        expect(answerOf('what-is-saved')).toMatch(/stored in your account/i);
        expect(answerOf('what-is-saved')).toMatch(/sent to an AI service/i);
        expect(answerOf('what-is-saved')).toMatch(/when you choose AI coaching/i);
        expect(answerOf('what-is-saved')).toMatch(/detected fillers per minute, words per minute and measured pause rhythm/i);
        expect(answerOf('what-is-saved')).toMatch(/saved point evidence/i);
        expect(answerOf('what-is-saved')).toMatch(/Privacy Policy explains what is shared with the AI service/i);
        expect(answerOf('what-is-saved')).toMatch(/only if you opt in to saving it/i);
        expect(answerOf('what-is-saved')).toMatch(/separate choice and requires a saved transcript/i);
        expect(answerOf('what-is-saved')).toMatch(/most recent saved transcript/i);
        // PO Dec 11, reaffirmed Dec 28: public copy and Privacy Policy say AI service without provider names.
        expect(answerOf('what-is-saved')).not.toMatch(/Gemini/i);
    });

    it('CASUALTY: claims no unverified time-based retention schedule', () => {
        expect(text).not.toMatch(/newest[- ](one|two)|deleted after|kept for \d+|automatically deleted/i);
    });

    it('the model cache is described as usual, not guaranteed', () => {
        expect(answerOf('model-download')).toMatch(/still preparing, wait for it to unlock/i);
        expect(answerOf('model-download')).toMatch(/if the press starts a model download, recording starts when setup succeeds/i);
        expect(answerOf('model-download')).toMatch(/normally keeps it/i);
        expect(answerOf('model-download')).toMatch(/can download again/i);
    });
});
