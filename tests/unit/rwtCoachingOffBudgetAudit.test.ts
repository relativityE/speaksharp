// @vitest-environment node
/**
 * Nightly audit Dec 23 (#B1; round 2 adds J5.b, J5.c and J6): J4.b, J5.a, J5.b/c, J6 and J7.b/c run with Save: Yes, Coaching: No,
 * yet their coaching budgets allowed 2, 1, 2, 2 and 1 requests, so a coaching request sent with coaching off PASSed. The ceiling now follows the run's fixed consent
 * (`coachingMaximumForConsent`): 0 for every Coaching: No mode. Controls on the REAL budget row (`coachingRequestBudgetRow`)
 * with a fake page: one answered request under the old ceilings PASSes (the defect), and under the consent's 0 FAILs.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { CoachingGenerationTap } from '../live/helpers/coachingGenerationTap';
import { coachingRequestBudgetRow } from '../live/helpers/rwtCoachingCollector';
import {
    ADVERSE_RECOVERY_CONSENT_MODE, ABANDON_TWO_PLACES_CONSENT_MODE, CONSENT_MODES, MIC_DENIED_CONSENT_MODE, OPEN_MIC_FIRST_SESSION_CONSENT_MODE,
    SAVE_RETRY_CONSENT_MODE, adverseConsentMode, coachingMaximumForConsent,
} from '../live/helpers/rwtPracticeConsent';
import { PENDING_START_CONSENT_MODE } from '../live/helpers/rwtPendingStartRecovery';

type Handler = (arg: unknown) => void;
class FakePage {
    private readonly handlers = new Map<string, Handler[]>();
    on(event: string, handler: Handler) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]); }
    emit(event: string, arg: unknown) { for (const h of this.handlers.get(event) ?? []) h(arg); }
}
const coachingRequest = (sessionId: string) => ({
    url: () => 'https://example.supabase.co/functions/v1/get-ai-suggestions',
    method: () => 'POST',
    postDataJSON: () => ({ sessionId, product: 'open_mic', diagnostic_request_id: `req-${sessionId}`, diagnostic_attempt_id: `att-${sessionId}`, client_attempt: 1 }),
});
const answer = (request: unknown) => ({ request: () => request, status: () => 200, json: async () => ({ diagnostics: { provider_attempts: 1, provider: 'google_gemini' } }) });
const receiptRows = () => {
    const rows: { step: string; verdict: string; detail: string }[] = [];
    return { rows, row: (step: string, verdict: string, detail: string) => { rows.push({ step, verdict, detail }); } };
};

/** One coaching request for `take`, answered once, settled: the leg's whole observed coaching traffic. */
async function oneAnsweredRequest(take: string): Promise<CoachingGenerationTap> {
    const page = new FakePage();
    const tap = new CoachingGenerationTap();
    tap.attach(page as never);
    const request = coachingRequest(take);
    page.emit('request', request);
    setTimeout(() => page.emit('response', answer(request)), 5);
    await tap.settle(1_000);
    return tap;
}
const verdictFor = async (maximum: number, perSession: string[]) => {
    const receipt = receiptRows();
    coachingRequestBudgetRow(receipt, await oneAnsweredRequest('take-1'), { maximum, oneRequestPerSession: perSession });
    return receipt.rows[0].verdict;
};

describe('#B1 coaching budget follows the run\'s Coaching: No consent', () => {
    it('every ordinary leg\'s fixed mode has coaching off, so its ceiling is 0; a coaching-on mode keeps its allowance', () => {
        for (const mode of [SAVE_RETRY_CONSENT_MODE, PENDING_START_CONSENT_MODE, ADVERSE_RECOVERY_CONSENT_MODE, MIC_DENIED_CONSENT_MODE,
            ABANDON_TWO_PLACES_CONSENT_MODE, adverseConsentMode('download-fails'), adverseConsentMode('offline-mid-download')]) {
            expect(CONSENT_MODES[mode].aiCoaching).toBe(false);
            expect(coachingMaximumForConsent(mode, 2)).toBe(0);
        }
        expect(coachingMaximumForConsent(OPEN_MIC_FIRST_SESSION_CONSENT_MODE, 4)).toBe(4);
    });

    it('BEFORE (the defect): one coaching request under the old J4.b (2) and J5.a / J7.b/c (1) ceilings PASSes', async () => {
        expect(await verdictFor(2, ['take-1', 'take-2'])).toBe('PASS');
        expect(await verdictFor(1, ['take-1'])).toBe('PASS');
    });

    it('AFTER: the same single request under the consent\'s ceiling FAILs, for each leg', async () => {
        expect(await verdictFor(coachingMaximumForConsent(SAVE_RETRY_CONSENT_MODE, 2), ['take-1', 'take-2'])).toBe('FAIL');
        expect(await verdictFor(coachingMaximumForConsent(PENDING_START_CONSENT_MODE, 1), ['take-1'])).toBe('FAIL');
        expect(await verdictFor(coachingMaximumForConsent(adverseConsentMode('download-fails'), 1), ['take-1'])).toBe('FAIL');
    });

    it('round 2 BEFORE: J5.b, J5.c and J6 (finishJourney, maximum 2) PASS one request; AFTER: the abandon consent\'s ceiling FAILs it', async () => {
        expect(await verdictFor(2, ['take-1', 'take-2'])).toBe('PASS');
        expect(coachingMaximumForConsent(ABANDON_TWO_PLACES_CONSENT_MODE, 2)).toBe(0);
        expect(await verdictFor(coachingMaximumForConsent(ABANDON_TWO_PLACES_CONSENT_MODE, 2), ['take-1', 'take-2'])).toBe('FAIL');
    });

    it('AFTER, good path: no request at all under the ceiling 0 PASSes', () => {
        const receipt = receiptRows();
        coachingRequestBudgetRow(receipt, { sentCount: 0, exchanges: [] }, { maximum: 0, oneRequestPerSession: ['take-1'] });
        expect(receipt.rows[0].verdict).toBe('PASS');
    });

    it('the three journeys pass the consent-derived ceiling to the budget row (source pins)', () => {
        const src = (f: string) => readFileSync(f, 'utf8');
        expect(src('tests/live/rwt-save-retry-recovery.live.spec.ts'))
            .toContain('{ maximum: j4a ? J4A_COACHING_MAXIMUM : coachingMaximumForConsent(SAVE_RETRY_CONSENT_MODE, 2), oneRequestPerSession: takes }');
        expect(src('tests/live/rwt-pending-start-navigation.live.spec.ts'))
            .toContain('{ maximum: coachingMaximumForConsent(PENDING_START_CONSENT_MODE, 1), oneRequestPerSession: [recoveryId] }');
        expect(src('tests/live/helpers/rwtAdverseJourney.ts'))
            .toContain("{ maximum: coachingMaximumForConsent(adverseConsentMode(variant), variant === 'mic-denied' ? 0 : 1), oneRequestPerSession: takes }");
        // Round 2: J5.b, J5.c and J6 share finishJourney's one budget row; no fixed maximum is left in the spec.
        const abandon = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        expect(abandon).toContain('{ maximum: coachingMaximumForConsent(ABANDON_TWO_PLACES_CONSENT_MODE, 2), oneRequestPerSession: takes, sessionIdsVerified }');
        expect(abandon.split('coachingRequestBudgetRow(receipt,').length).toBe(2);
        expect(abandon).not.toMatch(/coachingRequestBudgetRow\([^)]*maximum: \d/);
        expect(abandon.split('mode: ABANDON_TWO_PLACES_CONSENT_MODE').length).toBe(3);
    });

    it('reconciles each spec\'s fixed consent with the dispatch\'s expected calls (0) and the plan\'s unchanged reservation', () => {
        const req = createRequire(import.meta.url);
        const { DISPATCHES } = req('../../tools/cloud-test/nightly/regression-sequence.cjs') as {
            DISPATCHES: Array<{ id: string; consent: string; coaching: number; suites: Record<string, string[]> }> };
        const { legById } = req('../../tools/cloud-test/nightly/journey-plan.cjs') as { legById: (id: string) => { coachingRequests: number } };
        const specMode: Record<string, string> = {
            'J4.a': SAVE_RETRY_CONSENT_MODE, 'J4.b': SAVE_RETRY_CONSENT_MODE, 'J5.a': PENDING_START_CONSENT_MODE,
            'J5.b': ABANDON_TWO_PLACES_CONSENT_MODE, 'J5.c': ABANDON_TWO_PLACES_CONSENT_MODE, J6: ABANDON_TWO_PLACES_CONSENT_MODE,
            'J7.a': adverseConsentMode('mic-denied'), 'J7.b': adverseConsentMode('download-fails'), 'J7.c': adverseConsentMode('offline-mid-download'),
        };
        for (const [leg, mode] of Object.entries(specMode)) {
            const d = DISPATCHES.find((x) => Object.values(x.suites).some((legs) => legs.includes(leg)));
            expect([leg, d?.consent, d?.coaching]).toEqual([leg, mode, 0]);
            expect([leg, coachingMaximumForConsent(mode as typeof SAVE_RETRY_CONSENT_MODE, 2)]).toEqual([leg, d?.coaching]);
            expect(legById(leg).coachingRequests).toBeGreaterThanOrEqual(d!.coaching);
        }
    });
});
