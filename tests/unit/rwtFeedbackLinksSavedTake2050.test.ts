// #2050 made "No session" the Share Feedback default. The J1 (Open Mic) and Focus Points journeys still prove a
// "feedback diagnostic chain": the stored report must resolve to the exact coaching request of the saved take. Without an
// explicit pick, the report has no session and that chain FAILs (association_mismatch, session_mismatch,
// request_link_missing), as on rehearsal run 47440480848 (7f5c307d). These guards keep the explicit pick wired.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(path.resolve(__dirname, '..', '..', rel), 'utf8');
const helper = () => {
    const journey = read('tests/live/helpers/rwtJourney.ts');
    return journey.slice(journey.indexOf('export async function shareFeedbackRows'), journey.indexOf('export async function feedbackRetentionAfterDeletionRow'));
};

describe('Share Feedback links the saved take the diagnostic chain expects (#2050 No-session default)', () => {
    it('the helper selects the exact take by option value before choosing the kind and submitting', () => {
        const share = helper();
        const pick = share.indexOf('selector.selectOption(linkSessionId)');
        expect(pick, 'the take is selected by its exact option value').toBeGreaterThan(-1);
        expect(share.indexOf("option[value=\"${linkSessionId}\"]"), 'the exact option must exist before it is picked').toBeGreaterThan(-1);
        expect(pick).toBeGreaterThan(share.indexOf("toBeVisible({ timeout: 20_000 })"));
        expect(pick).toBeLessThan(share.indexOf("getByTestId('feedback-type-praise').click()"));
        expect(pick).toBeLessThan(share.indexOf("getByTestId('issue-report-submit').click()"));
    });

    it('no take passed keeps the product default (No session): the pick is conditional', () => {
        const share = helper();
        expect(share).toMatch(/if \(linkSessionId\) \{[\s\S]*selector\.selectOption\(linkSessionId\)/);
        expect(share).toMatch(/linkSessionId\?: string \| null/);
    });

    it('the feedback row reports whether the take was linked as a boolean only (no id leaves the receipt)', () => {
        const share = helper();
        expect(share).toMatch(/sessionLinked === null \? \{\} : \{ sessionLinked \}/);
    });

    it('both chain callers pass the saved take they later resolve the report against', () => {
        const openMic = read('tests/live/rwt-open-mic-first-session.live.spec.ts');
        expect(openMic).toContain('shareFeedbackRows(page, receipt, admin as never, capturedUid, tap, persistedId)');
        expect(openMic).toMatch(/feedbackDiagnosticChainRow\(\{[\s\S]*?currentSessionId: persistedId/);
        const focus = read('tests/live/helpers/rwtFocusPointsJourney.ts');
        expect(focus).toContain('shareFeedbackRows(page, receipt, admin as never, owner.uid, tap, persistedId)');
        expect(focus).toMatch(/feedbackDiagnosticChainRow\(\{[\s\S]*?currentSessionId: persistedId/);
    });
});
