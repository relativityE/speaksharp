// @vitest-environment node
/**
 * PO 12-22: a coaching answer from Claude on a leg without a reviewed grant fails the scenario's coaching request budget row
 * closed, with a reason code. Gemini answers are untouched, a pinned grant (J1.b / J3.b) keeps the scenario's own budget as
 * its cap, and a fallback grant (J1, J3.a, J3.b, J8 on their Gemini route) is capped at the lower of 4 (J3.b's Claude cap)
 * and the scenario's own budget.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_FALLBACK_CAP, J3A_CLAUDE_FALLBACK_CAP, claudeAnswerGuard, coachingRequestBudgetRow } from '../live/helpers/rwtCoachingCollector';
import type { CoachingExchange } from '../live/helpers/coachingGenerationTap';

const GRANT = '0b6f3c2e-1d4a-4c8b-9e7f-2a5d8c1b3e4f';
const exchange = (i: number, provider: string): CoachingExchange => ({
    sent: { sessionId: `take-${i}`, product: 'focus_points', requestId: `request-${i}`, attemptId: `attempt-${i}`, clientAttempt: 1, clientReleaseId: 'release' },
    status: 200, diagnostics: { provider_attempts: 1, provider }, suggestions: null, clientMs: 1, at: 1, outcome: 'answered',
});
function row(exchanges: CoachingExchange[], maximum = 7) {
    const rows: { verdict: string; detail: string; evidence: Record<string, unknown> | undefined }[] = [];
    coachingRequestBudgetRow({ row: (_step, verdict, detail, evidence) => { rows.push({ verdict, detail, evidence }); } },
        { sentCount: exchanges.length, exchanges }, { maximum });
    expect(rows).toHaveLength(1);
    return rows[0];
}
afterEach(() => { vi.unstubAllEnvs(); });

describe('Claude answers pass only under a reviewed grant', () => {
    it('Gemini-only answers with no grant still PASS, and the evidence says no Claude answered', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', '');
        const r = row([exchange(1, 'google_gemini'), exchange(2, 'google_gemini')]);
        expect(r).toMatchObject({ verdict: 'PASS', evidence: { claudeAnswers: 0, claudeGrant: 'none', claudeReason: 'none' } });
    });

    it('one Claude answer on a leg with no grant FAILs closed with claude-answer-without-grant (the J3.a case of run 50909366995)', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', '');
        const r = row([exchange(1, 'google_gemini'), exchange(2, 'anthropic_claude'), exchange(3, 'google_gemini')]);
        expect(r.verdict).toBe('FAIL');
        expect(r.detail.startsWith('claude-answer-without-grant:')).toBe(true);
        expect(r.evidence).toMatchObject({ claudeAnswers: 1, claudeGrant: 'none', claudeCap: 0, claudeReason: 'claude-answer-without-grant' });
    });

    it('a malformed grant value is no grant', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', 'not-a-grant');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', 'ABC');
        expect(row([exchange(1, 'anthropic_claude')]).evidence).toMatchObject({ claudeGrant: 'none', claudeReason: 'claude-answer-without-grant' });
    });

    it('a pinned grant (J1.b / J3.b) PASSes Claude answers within the scenario budget', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', GRANT);
        const r = row([exchange(1, 'anthropic_claude'), exchange(2, 'anthropic_claude')], 4);
        expect(r).toMatchObject({ verdict: 'PASS', evidence: { claudeAnswers: 2, claudeGrant: 'pin', claudeCap: 4, claudeReason: 'none' } });
    });

    it('a fallback grant without J3.a\'s own cap PASSes up to 4 of a larger budget and FAILs one over it with claude-answers-over-cap', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', GRANT);
        expect(CLAUDE_FALLBACK_CAP).toBe(4);
        const within = Array.from({ length: CLAUDE_FALLBACK_CAP }, (_, i) => exchange(i, 'anthropic_claude'));
        expect(row([...within, exchange(9, 'google_gemini')])).toMatchObject({ verdict: 'PASS', evidence: { claudeGrant: 'fallback', claudeCap: 4 } });
        const over = row([...within, exchange(9, 'anthropic_claude')]);
        expect(over.verdict).toBe('FAIL');
        expect(over.evidence).toMatchObject({ claudeAnswers: 5, claudeReason: 'claude-answers-over-cap' });
    });

    it('PO 12-25: J3.a PASSes when Claude, as the fallback, answered 5, 6 or all 7 of its requests (run 51804393186)', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', GRANT);
        const j3a = (n: number) => {
            const rows: Array<{ verdict: string; evidence: Record<string, unknown> }> = [];
            const exchanges = Array.from({ length: n }, (_, i) => exchange(i, 'anthropic_claude'));
            coachingRequestBudgetRow({ row: (_s: string, verdict: string, _d: string, evidence: Record<string, unknown> = {}) => { rows.push({ verdict, evidence }); } } as never,
                { sentCount: n, exchanges }, { maximum: 7, claudeFallbackCap: J3A_CLAUDE_FALLBACK_CAP });
            return rows[0];
        };
        for (const n of [5, 6, 7]) expect(j3a(n)).toMatchObject({ verdict: 'PASS', evidence: { claudeAnswers: n, claudeGrant: 'fallback', claudeCap: 7, claudeReason: 'none' } });
        // An 8th request still fails, and so does any Claude answer without a grant.
        expect(j3a(8).verdict).toBe('FAIL');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', '');
        expect(j3a(1)).toMatchObject({ verdict: 'FAIL', evidence: { claudeReason: 'claude-answer-without-grant' } });
    });

    it('a fallback grant\'s cap is the lower of 4 and the scenario budget (J8 sends at most 2)', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', GRANT);
        expect(row([exchange(1, 'anthropic_claude'), exchange(2, 'anthropic_claude')], 2))
            .toMatchObject({ verdict: 'PASS', evidence: { claudeGrant: 'fallback', claudeCap: 2 } });
        expect(claudeAnswerGuard([exchange(1, 'anthropic_claude'), exchange(2, 'anthropic_claude'), exchange(3, 'anthropic_claude')], 2,
            { RWT_CLAUDE_FALLBACK_GRANT: GRANT })).toMatchObject({ cap: 2, reason: 'claude-answers-over-cap' });
    });

    it('a Claude answer fails the row even when the rest of the budget would only HOLD', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', '');
        const unread: CoachingExchange = { ...exchange(2, 'google_gemini'), diagnostics: null };
        expect(row([exchange(1, 'anthropic_claude'), unread]).verdict).toBe('FAIL');
        expect(row([exchange(1, 'google_gemini'), unread]).verdict).toBe('HOLD');
    });

    it('Sam on c29d1a8e: a completed answer with an unknown or unreadable provider leaves Claude accounting unproven (HOLD), never zero', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', '');
        const noProvider: CoachingExchange = { ...exchange(2, 'google_gemini'), diagnostics: { provider_attempts: 1 } };
        for (const unknown of [exchange(2, 'Claude'), exchange(2, ''), noProvider]) {
            const r = row([exchange(1, 'google_gemini'), unknown]);
            expect(r.verdict).toBe('HOLD');
            expect(r.detail.startsWith('claude-accounting-unproven:')).toBe(true);
            expect(r.evidence).toMatchObject({ claudeAnswers: 0, claudeAccounting: 'unproven', unknownProviderAnswers: 1, claudeReason: 'none' });
        }
        // The same answer under a fallback grant is still unproven: an unknown answer could be Claude past the cap.
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', GRANT);
        expect(row([exchange(1, 'google_gemini'), exchange(2, 'Claude')]).verdict).toBe('HOLD');
    });

    it('negative controls: known providers and non-answers keep their semantics', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', '');
        // Known Gemini-only answers stay PASS and proven.
        expect(row([exchange(1, 'google_gemini')])).toMatchObject({ verdict: 'PASS', evidence: { claudeAccounting: 'proven', unknownProviderAnswers: 0 } });
        // The Edge's own 'none' (no provider ran) is proven only with zero provider attempts.
        const cache: CoachingExchange = { ...exchange(2, 'none'), diagnostics: { provider_attempts: 0, provider: 'none' } };
        expect(row([exchange(1, 'google_gemini'), cache])).toMatchObject({ verdict: 'PASS', evidence: { unknownProviderAnswers: 0 } });
        expect(row([exchange(1, 'google_gemini'), exchange(2, 'none')]).verdict).toBe('HOLD');
        // A known Claude answer with no grant still FAILs, even beside an unknown one (FAIL outranks HOLD).
        expect(row([exchange(1, 'anthropic_claude'), exchange(2, 'Claude')]).verdict).toBe('FAIL');
        // A non-2xx answer (provider error) carries no provider and is not a completed answer: unchanged, not unknown.
        const errored: CoachingExchange = { ...exchange(2, 'google_gemini'), status: 503, diagnostics: { provider_attempts: 1 } };
        expect(row([exchange(1, 'google_gemini'), errored]).evidence).toMatchObject({ unknownProviderAnswers: 0, claudeAccounting: 'proven' });
    });

    it('Codex on c65f7fb3: a FAILED Claude request is not a Claude answer — no false grant violation, no cap consumed', () => {
        vi.stubEnv('RWT_CLAUDE_GRANT', '');
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', '');
        const failedClaude: CoachingExchange = { ...exchange(2, 'anthropic_claude'), status: 503 };
        const r = row([exchange(1, 'google_gemini'), failedClaude]);
        expect(r.verdict).toBe('PASS');
        expect(r.evidence).toMatchObject({ claudeAnswers: 0, claudeFailedAttempts: 1, claudeReason: 'none' });
        // Negative control: the same request answered (2xx) by Claude with no grant still FAILs.
        expect(row([exchange(1, 'google_gemini'), exchange(2, 'anthropic_claude')]).verdict).toBe('FAIL');
        // A failed Claude request does not consume a fallback cap: 4 answers + 1 failure under the 4-cap PASSes.
        vi.stubEnv('RWT_CLAUDE_FALLBACK_GRANT', GRANT);
        const four = [1, 2, 3, 4].map((i) => exchange(i, 'anthropic_claude'));
        expect(row([...four, { ...exchange(5, 'anthropic_claude'), status: 503 }]).verdict).toBe('PASS');
    });

    it('counts only the Edge\'s own provider field', () => {
        expect(claudeAnswerGuard([exchange(1, 'Claude'), exchange(2, 'claude')], 4, {}).claudeAnswers).toBe(0);
        expect(claudeAnswerGuard([exchange(1, 'anthropic_claude')], 4, {}).reason).toBe('claude-answer-without-grant');
    });
});
