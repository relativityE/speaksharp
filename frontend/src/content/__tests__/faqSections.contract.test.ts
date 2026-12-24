import { describe, it, expect } from 'vitest';
import { FAQ_SECTIONS } from '../faqSections';
import { PRIV_STT } from '@/services/transcription/sttConstants';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The first-session line the Progress panel actually renders lives in progressPresentation.ts.
const PROGRESS_PRESENTATION_SOURCE = readFileSync(
    path.resolve(__dirname, '../../services/progress/progressPresentation.ts'), 'utf8');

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
        // the rolling up-to-four windows, not newest-vs-previous take.
        for (const id of ['progress-goals', 'how-progress-measured']) {
            expect(answerOf(id)).toMatch(/latest comparable sessions \(up to four\)/);
            expect(answerOf(id)).toMatch(/window ending one session earlier/);
        }
        const focus = answerOf('progress-focus');
        expect(focus).toContain('Focus changes which cards and trends you see. It doesn’t change your goals.');
        expect(focus).toMatch(/Speak Clearly, the default/);
        expect(focus).toMatch(/Reset to default/);
        // NEGATIVE CONTROLS: the removed focus and the removed goal never reappear in the FAQ.
        expect(text).not.toMatch(/Sound Confident/);
        expect(answerOf('progress-goals')).toMatch(/sessions per week/);
        expect(answerOf('progress-goals')).not.toMatch(/clarity|Clear delivery/i);
    });

    it('CASUALTY (#1254): Focus Points vocabulary is the UI\'s "Detected", never "Covered"', () => {
        expect(answerOf('focus-points-detect')).toMatch(/“Detected” means matching words were found/);
        expect(answerOf('open-floor-vs-focus-points')).toMatch(/whether it was detected in your transcript/);
        expect(text).not.toMatch(/“Covered”|evidence you covered/);
    });

    it('explains the rolling delivery assessment from saved evidence and relative change', () => {
        const a = answerOf('how-progress-measured');
        expect(a).toMatch(/delivery assessment/i);
        expect(a).toMatch(/fillers per minute.*pace.*pause rhythm/i);
        expect(a).toMatch(/up to four comparable takes/i);
        expect(a).toMatch(/4-point gain or a 5% improvement/);
        expect(a).not.toMatch(/clarity score|AI grade that/i);
    });

    it('compares against the previous qualifying session, with the first as the baseline', () => {
        expect(answerOf('how-progress-measured')).toMatch(/previous qualifying session/i);
        // The FAQ QUOTES the product's first-session line, so the quote must be the product's real text. It said
        // "baseline set" — a string the Progress panel never showed — and shipped that way in #1504.
        const quoted = /“([^”]+)”/.exec(answerOf('first-session-no-percent'))?.[1];
        expect(quoted).toBe('Baseline established');
        expect(PROGRESS_PRESENTATION_SOURCE).toContain(`text: "${quoted} —`);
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
        expect(answerOf('focus-points-detect')).toMatch(/matching words/i);
        expect(answerOf('focus-points-detect')).toMatch(/not that you made the point well/i);
    });

    it('audio: processed in memory, never uploaded or saved — not an absolute "not recorded"', () => {
        expect(answerOf('audio-private')).toMatch(/processed in memory/i);
        expect(answerOf('audio-private')).toMatch(/never uploaded or saved/i);
        expect(text).not.toMatch(/audio is not recorded/i);
    });

    it('what is saved: the transcript is stored in the account and sent to an AI service, named in the Privacy Policy', () => {
        expect(answerOf('what-is-saved')).toMatch(/stored in your account/i);
        expect(answerOf('what-is-saved')).toMatch(/sent to an AI service/i);
        expect(answerOf('what-is-saved')).toMatch(/when you choose AI coaching/i);
        expect(answerOf('what-is-saved')).toMatch(/detected fillers per minute, words per minute and measured pause rhythm/i);
        expect(answerOf('what-is-saved')).toMatch(/saved point evidence/i);
        expect(answerOf('what-is-saved')).toMatch(/Privacy Policy names the current provider/i);
        // Akin 2026-11-11: product copy says "AI service" so it survives a provider change; only the policy names it.
        expect(answerOf('what-is-saved')).not.toMatch(/Gemini/i);
    });

    it('CASUALTY: claims no retention schedule while newest-one retention is only installed, not activated', () => {
        expect(text).not.toMatch(/newest[- ](one|two)|deleted after|kept for \d+|automatically deleted/i);
    });

    it('the model cache is described as usual, not guaranteed', () => {
        expect(answerOf('model-download')).toMatch(/normally keeps it/i);
        expect(answerOf('model-download')).toMatch(/can download again/i);
    });
});
