// @vitest-environment node
// #2050 made "No session" the Share Feedback default. The J1 (Open Mic) and Focus Points journeys still prove a
// "feedback diagnostic chain": the stored report must resolve to the exact coaching request of the saved take. Without an
// explicit pick, the report has no session and that chain FAILs (association_mismatch, session_mismatch,
// request_link_missing), as on rehearsal run 47440480848 (7f5c307d). These guards keep the explicit pick wired.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { selectFeedbackTake } from '../live/helpers/rwtJourney';

const read = (rel: string) => readFileSync(path.resolve(__dirname, '..', '..', rel), 'utf8');
const helper = () => {
    const journey = read('tests/live/helpers/rwtJourney.ts');
    return journey.slice(journey.indexOf('export async function shareFeedbackRows'), journey.indexOf('export async function feedbackRetentionAfterDeletionRow'));
};

describe('Share Feedback links the saved take the diagnostic chain expects (#2050 No-session default)', () => {
    it('the helper selects the take after the dialog opens and before choosing the kind and submitting; a missing take returns early', () => {
        const share = helper();
        const pick = share.indexOf('selectFeedbackTake(page, receipt, linkSessionId)');
        expect(pick, 'the take is selected through the exact-option helper').toBeGreaterThan(-1);
        expect(pick).toBeGreaterThan(share.indexOf("toBeVisible({ timeout: 20_000 })"));
        expect(pick).toBeLessThan(share.indexOf("getByTestId('feedback-type-praise').click()"));
        expect(pick).toBeLessThan(share.indexOf("getByTestId('issue-report-submit').click()"));
        const early = share.indexOf('if (!sessionSelected) return null;');
        expect(early, 'a take that is not offered stops the step before anything is submitted').toBeGreaterThan(pick);
        expect(early).toBeLessThan(share.indexOf("getByTestId('feedback-type-praise').click()"));
    });

    it('no take passed keeps the product default (No session): the pick is conditional', () => {
        const share = helper();
        expect(share).toMatch(/if \(linkSessionId\) \{[\s\S]*selectFeedbackTake\(page, receipt, linkSessionId\)/);
        expect(share).toMatch(/linkSessionId\?: string \| null/);
    });

    it('the feedback row reports only whether the option was selected, as a boolean (no id leaves the receipt)', () => {
        const share = helper();
        expect(share).toMatch(/sessionSelected === null \? \{\} : \{ sessionSelected \}/);
        expect(share).not.toMatch(/sessionLinked/);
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

describe('selectFeedbackTake behaviour (Sam review of #2071 at 9c0fd08b)', () => {
    const fake = (offered: boolean) => {
        const waitFor = vi.fn(async () => { if (!offered) throw new Error('Timeout 10ms exceeded'); });
        const locator = vi.fn(() => ({ waitFor }));
        const selectOption = vi.fn(async () => []);
        const getByTestId = vi.fn(() => ({ locator, selectOption }));
        const press = vi.fn(async () => undefined);
        const rows: Array<{ step: string; verdict: string; detail: string; evidence?: Record<string, unknown> }> = [];
        const receipt = { row: (step: string, verdict: string, detail: string, evidence?: Record<string, unknown>) => { rows.push({ step, verdict, detail, evidence }); } };
        return { page: { getByTestId, keyboard: { press } } as never, receipt: receipt as never, rows, getByTestId, locator, waitFor, selectOption, press };
    };

    it('an offered take is selected by its exact option value, with no row written', async () => {
        const f = fake(true);
        await expect(selectFeedbackTake(f.page, f.receipt, 'take-123', 10)).resolves.toBe(true);
        expect(f.getByTestId).toHaveBeenCalledWith('feedback-session-select');
        expect(f.locator).toHaveBeenCalledWith('option[value="take-123"]');
        expect(f.waitFor).toHaveBeenCalledWith({ state: 'attached', timeout: 10 });
        expect(f.selectOption).toHaveBeenCalledWith('take-123');
        expect(f.press).not.toHaveBeenCalled();
        expect(f.rows).toEqual([]);
    });

    it('a take that is not offered FAILs the feedback step, dismisses the dialog and selects nothing', async () => {
        const f = fake(false);
        await expect(selectFeedbackTake(f.page, f.receipt, 'take-123', 10)).resolves.toBe(false);
        expect(f.selectOption).not.toHaveBeenCalled();
        expect(f.press).toHaveBeenCalledWith('Escape');
        expect(f.rows).toEqual([{ step: 'feedback', verdict: 'FAIL', detail: expect.stringContaining('not offered'),
            evidence: { sessionSelected: false, submitted: false } }]);
        expect(JSON.stringify(f.rows)).not.toContain('take-123');
    });
});
