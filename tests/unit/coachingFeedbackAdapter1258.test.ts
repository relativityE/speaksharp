// @vitest-environment node
/**
 * #1258 (PM 6114590729): the #1589 → #1590 adapter maps what the run observed at the request boundary into the
 * feedback-diagnostic contract without deciding the verdict itself. The contract then PASSes only a complete chain,
 * HOLDs missing evidence and FAILs contradictions — including shapes the adapter cannot map.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    buildFeedbackLookup, contractOutcome, echoMismatch, feedbackDiagnosticChainRow, currentTakeExpectation, reportAssociation, servingModelPolicyReason, terminalRequests, toAiRequestDiagnostic,
} from '../live/helpers/coachingFeedbackAdapter';
import { readSentRequest, readSuggestionPair, type CoachingExchange } from '../live/helpers/coachingGenerationTap';
import { validateFeedbackDiagnostics } from '../live/helpers/feedbackDiagnosticContract';

const MODEL = 'gemini-3.6-flash';
const SES = '11111111-1111-4111-8111-111111111111';
const OLD = '22222222-2222-4222-8222-222222222222';
const REQ = '33333333-3333-4333-8333-333333333333';
const ATT1 = '44444444-4444-4444-8444-444444444444';
const ATT2 = '55555555-5555-4555-8555-555555555555';

const exchange = (over: Partial<CoachingExchange> & { diag?: Record<string, unknown> } = {}): CoachingExchange => {
    const { diag, ...rest } = over;
    return {
        sent: { sessionId: SES, product: 'open_mic', requestId: REQ, attemptId: ATT1, clientAttempt: 1, clientReleaseId: null },
        status: 200,
        diagnostics: {
            schema_version: 'coaching_diagnostic_v1', request_id: REQ, attempt_id: ATT1, client_attempt: 1, phase: 'complete',
            outcome: 'success', reason: 'none', status: 200, provider_status: 200, provider: 'google_gemini',
            configured_model: MODEL, observed_model: `${MODEL}-001`, source: 'fresh', provider_attempts: 1, retry_count: 0,
            provider_duration_ms: 640, total_duration_ms: 920, prompt_sha256: 'a'.repeat(64), product: 'open_mic', has_session: true,
            ...diag,
        },
        suggestions: null, clientMs: 1000, at: 1,
        ...rest,
    };
};
const report = (sessionId: string | null = SES, ref: string | null = REQ) => ({ id: 'rep-1', sessionId, coachingDiagnosticRef: ref, storedRows: 1 });
const lookup = (exchanges: CoachingExchange[], telemetryReceived = true, r = report()) => buildFeedbackLookup({
    report: r, currentSessionId: SES, acknowledgementVisible: true, telemetryReceived, exchanges, failureCategory: () => 'unavailable',
});
const expectation = (exchanges: CoachingExchange[]) => currentTakeExpectation({ reportId: 'rep-1', currentSessionId: SES, exchanges, configuredModel: MODEL })!;

/**
 * Codex r4290615981 (PM 6207410484) — a BODY timeout keeps the received 2xx (the Edge function records the status when the
 * headers arrive). End to end: the exchange, the adapter's derived classes, and the contract all agree; a timeout before
 * any headers keeps provider none; a malformed body stays invalid_response.
 */
describe('timeout shapes, end to end through the adapter and the contract', () => {
    const failed = (diag: Record<string, unknown>) => [exchange({ status: 502, diag: { outcome: 'failure', status: 502, observed_model: null, ...diag } })];
    it('a body timeout (received 200, then stalled) is a timeout with provider 2xx — PASS', () => {
        const ex = failed({ reason: 'provider_timeout', provider_status: 200, provider_attempts: 3, retry_count: 2 });
        expect(toAiRequestDiagnostic(ex[0], 'timeout')).toMatchObject({ outcome: 'timeout', providerStatusClass: '2xx' });
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex))).toEqual({ verdict: 'PASS', reasons: [] });
    });
    it('a timeout before any headers keeps provider none — PASS', () => {
        const ex = failed({ reason: 'provider_timeout', provider_status: null, provider_duration_ms: null });
        expect(toAiRequestDiagnostic(ex[0], 'timeout')).toMatchObject({ outcome: 'timeout', providerStatusClass: 'none' });
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex)).verdict).toBe('PASS');
    });
    it('#1625 end to end: a 2xx timeout claiming ZERO provider attempts is rejected, never PASS', () => {
        const ex = failed({ reason: 'provider_timeout', provider_status: 200, provider_attempts: 0, retry_count: 0 });
        expect(toAiRequestDiagnostic(ex[0], 'timeout')).toMatchObject({ providerStatusClass: '2xx', providerMs: null });
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex)).verdict).not.toBe('PASS');
    });
    it('a malformed 200 body stays invalid_response (not a timeout)', () => {
        const ex = failed({ reason: 'provider_malformed_response', provider_status: 200 });
        expect(contractOutcome(ex[0])).toBe('invalid_response');
    });
});

describe('#1258 coaching → feedback adapter', () => {
    it('a fresh success about the current take resolves to a complete PASS chain', () => {
        const ex = [exchange()];
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex))).toEqual({ verdict: 'PASS', reasons: [] });
        expect(toAiRequestDiagnostic(ex[0], 'unavailable')).toMatchObject({ outcome: 'success', failureCategory: null, providerMs: 640, statusClass: '2xx', providerStatusClass: '2xx' });
    });

    it('a cache success carries no provider leg (providerMs null, provider class none) and still PASSes', () => {
        const ex = [exchange({ diag: { source: 'cache', provider_status: null, provider_attempts: 0, provider_duration_ms: 0 } })];
        expect(toAiRequestDiagnostic(ex[0], null)).toMatchObject({ source: 'cache', providerMs: null, providerStatusClass: 'none' });
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex)).verdict).toBe('PASS');
    });

    it('received telemetry not yet proven is an honest HOLD, never PASS', () => {
        const ex = [exchange()];
        expect(validateFeedbackDiagnostics(lookup(ex, false), expectation(ex))).toEqual({ verdict: 'HOLD', reasons: ['telemetry_not_received'] });
    });

    it('`retrying` is intermediate: the terminal record is the request\'s LAST terminal attempt', () => {
        const ex = [
            exchange({ status: 425, diag: { outcome: 'retrying', reason: 'focus_results_pending', status: 425 } }),
            exchange({ sent: { sessionId: SES, product: 'open_mic', requestId: REQ, attemptId: ATT2, clientAttempt: 2, clientReleaseId: null }, diag: { attempt_id: ATT2, client_attempt: 2 } }),
        ];
        expect(contractOutcome(ex[0])).toBeNull();
        expect(terminalRequests(ex, () => null)).toHaveLength(1);
        expect(expectation(ex)).toMatchObject({ attemptId: ATT2, outcome: 'success' });
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex)).verdict).toBe('PASS');
    });

    it.each([
        ['provider_http_5xx', 'provider_error'], ['provider_http_4xx', 'provider_error'], ['provider_timeout', 'timeout'],
        ['provider_transport', 'transport_error'], ['missing_text', 'invalid_response'], ['over_character_ceiling', 'invalid_response'],
        ['provider_malformed_response', 'invalid_response'],
        ['quota_exceeded', 'rate_limited'], ['auth_failed', 'server_error'], ['persist_failed', 'server_error'],
    ])('failure reason %s maps to contract outcome %s', (reason, outcome) => {
        expect(contractOutcome(exchange({ status: 502, diag: { outcome: 'failure', reason, status: 502 } }))).toBe(outcome);
    });

    describe('a consent refusal keeps the provider call it followed, and invents none (nightly 52052101790, J1.b)', () => {
        const refused = (diag: Record<string, unknown>, status = 503) => [exchange({ status, diag: { outcome: 'failure', reason: status === 403 ? 'consent_required' : 'consent_unavailable',
            status, observed_model: null, ...diag } })];
        const none = { provider_status: null, provider_attempts: 0, retry_count: 0, provider_duration_ms: 0, source: 'unknown' };
        const verdict = (ex: CoachingExchange[]) => validateFeedbackDiagnostics(lookup(ex), expectation(ex)).verdict;
        it.each([
            ['after a provider timeout with no headers', refused({ provider_status: null, provider_duration_ms: 800 }), 'fresh', 'none'],
            ['after a provider 429', refused({ provider_status: 429 }), 'fresh', '4xx'],
            ['after a provider 503', refused({ provider_status: 503 }), 'fresh', '5xx'],
            ['choice turned off after a provider 503', refused({ provider_status: 503 }, 403), 'fresh', '5xx'],
            ['before the save, after an answer', refused({ provider_status: 200, phase: 'persist' }), 'fresh', '2xx'],
            ['before any provider call, not readable', refused(none), 'unknown', 'none'],
            ['before any provider call, not given', refused(none, 403), 'unknown', 'none'],
        ])('PASS: %s', (_label, ex, source, provider) => {
            expect(toAiRequestDiagnostic(ex[0], 'unavailable')).toMatchObject({ outcome: 'server_error', source, providerStatusClass: provider });
            expect(verdict(ex)).toBe('PASS');
        });
        it.each([
            ['a provider call claimed without one', refused({ ...none, source: 'fresh' })],
            ['a provider status without a call', refused({ ...none, provider_status: 503 })],
            ['a provider call it does not admit', refused({ provider_status: 503, source: 'unknown' })],
            ['a cached answer', refused({ provider_status: 200, source: 'cache' })],
            ['not readable, answered 403', refused({ reason: 'consent_unavailable' }, 403)],
            ['not given, answered 503', refused({ reason: 'consent_required' })],
            ['not readable, answered 500', refused({ reason: 'consent_unavailable' }, 500)],
            ['HTTP 500 although its record says 503', [{ ...refused({ provider_status: 503 })[0], status: 500 }]],
            ['HTTP 503 although its record says 500', refused({ provider_status: 503, status: 500 })],
            ['HTTP 503 although its record says 403', [{ ...refused({ provider_status: 503 }, 403)[0], status: 503 }]],
            ['a provider call without its duration', refused({ provider_status: 503, provider_duration_ms: null })],
            ['a provider call without its duration, called unknown', refused({ provider_status: null, provider_duration_ms: null, source: 'unknown' })],
            ['another server reason after a provider 503 is still refused', refused({ reason: 'internal_error', provider_status: 503 })],
            ['another server reason after a timeout is still refused', refused({ reason: 'internal_error', provider_status: null })],
        ])('CASUALTY: %s', (_label, ex) => {
            expect(validateFeedbackDiagnostics(lookup(ex), { ...expectation([exchange()]), outcome: 'server_error', serverReason: String(ex[0].diagnostics!.reason),
                failureCategory: 'unavailable' }).verdict).toBe('FAIL');
        });
    });

    it('a request the browser never got an answer for is client_network, timed by the client, with no server reason', () => {
        const ex = exchange({ status: null, diagnostics: null, clientMs: 30_000 });
        expect(toAiRequestDiagnostic(ex, 'network')).toMatchObject({ outcome: 'client_network', serverReason: null, statusClass: 'none', totalMs: 30_000, requestId: REQ, attemptId: ATT1 });
    });

    it('an unmappable terminal shape is reported, so the contract FAILs it instead of the adapter dropping it', () => {
        const ex = [exchange({ status: 502, diag: { outcome: 'failure', reason: 'focus_results_pending', status: 502 } })];
        expect(contractOutcome(ex[0])).toBe('unmappable');
        const verdict = validateFeedbackDiagnostics(lookup(ex), { ...expectation([exchange()]), outcome: 'server_error' });
        expect(verdict.verdict).toBe('FAIL');
    });

    it('the request → session binding is the session the page SENT, never tap order', () => {
        const ex = [exchange(), exchange({ sent: { sessionId: OLD, product: 'open_mic', requestId: '66666666-6666-4666-8666-666666666666', attemptId: ATT2, clientAttempt: 1, clientReleaseId: null }, diag: { request_id: '66666666-6666-4666-8666-666666666666', attempt_id: ATT2 } })];
        expect(expectation(ex)).toMatchObject({ requestId: REQ, sessionId: SES });
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex)).verdict).toBe('PASS');
    });

    it('no request sent for the current take gives no expectation (the caller HOLDs; it never guesses)', () => {
        expect(currentTakeExpectation({ reportId: 'rep-1', currentSessionId: SES, exchanges: [], configuredModel: MODEL })).toBeNull();
    });

    it('a report linking no request is HOLD; a report about another session carrying the current request FAILs', () => {
        const ex = [exchange()];
        expect(validateFeedbackDiagnostics(lookup(ex, true, report(SES, null)), expectation(ex))).toEqual({ verdict: 'HOLD', reasons: ['request_link_missing'] });
        expect(validateFeedbackDiagnostics(lookup(ex, true, report(OLD, REQ)), expectation(ex)).verdict).toBe('FAIL');
    });

    it('association is derived from the stored report\'s session', () => {
        expect(reportAssociation(null, SES)).toBe('no_session');
        expect(reportAssociation(SES, SES)).toBe('current_take');
        expect(reportAssociation(OLD, SES)).toBe('selected_older_session');
    });

    it('the tap reads only the request ids and a well-formed suggestion pair', () => {
        expect(readSentRequest({ postDataJSON: () => ({ sessionId: SES, product: 'open_mic', diagnostic_request_id: REQ, diagnostic_attempt_id: ATT1, client_attempt: 1, client_release_id: 'b'.repeat(40), transcript: 'never kept' }) }))
            .toEqual({ sessionId: SES, product: 'open_mic', requestId: REQ, attemptId: ATT1, clientAttempt: 1, clientReleaseId: 'b'.repeat(40) });
        expect(readSentRequest({ postDataJSON: () => { throw new Error('no body'); } })).toEqual({ sessionId: null, product: null, requestId: null, attemptId: null, clientAttempt: null, clientReleaseId: null });
        expect(readSuggestionPair({ suggestions: { version: 'gemini_coaching_v1', what_worked: 'a', what_to_try_next: 'b' } })).toEqual({ version: 'gemini_coaching_v1', what_worked: 'a', what_to_try_next: 'b' });
        expect(readSuggestionPair({ suggestions: { version: 'v0', what_worked: 'a', what_to_try_next: 'b' } })).toBeNull();
    });

    it('the live row reads the stored report by id for the run-owned account and HOLDs only on received telemetry', async () => {
        const rows: Array<{ step: string; verdict: string; detail: string; evidence?: Record<string, unknown> }> = [{ step: 'feedback', verdict: 'PASS', detail: '' }];
        const receipt = { rows, row: (step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', detail: string, evidence?: Record<string, string | number | boolean | null>) => { rows.push({ step, verdict, detail, evidence }); } };
        const reads: string[] = [];
        const admin = { from: (t: string) => ({ select: (c: string) => ({ eq: (k1: string, v1: string) => ({ eq: (k2: string, v2: string) => {
            reads.push(`${t}:${c}:${k1}=${v1}:${k2}=${v2}`);
            return Promise.resolve({ data: [{ id: 'rep-1', session_id: SES, metadata: { coaching_diagnostic_ref: REQ } }], error: null });
        } }) }) }) };
        await feedbackDiagnosticChainRow({ receipt, admin, userId: 'uid-1', reportId: 'rep-1', currentSessionId: SES, exchanges: [exchange()], configuredModel: MODEL, product: 'open_mic' });
        expect(reads).toEqual(['user_issue_reports:id, session_id, metadata:id=rep-1:user_id=uid-1']);
        const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
        expect(rows[rows.length - 1]).toMatchObject({ step: 'feedback diagnostic chain', verdict: 'HOLD', evidence: {
            reasons: 'telemetry_not_received', expectedRequestSha256: sha(REQ), expectedAttemptSha256: sha(ATT1),
            expectedProduct: 'open_mic', expectedConfiguredModel: MODEL, expectedOutcome: 'success',
        } });
        // Digests only: neither the session nor the raw request/attempt ids reach the receipt.
        for (const raw of [SES, REQ, ATT1]) expect(JSON.stringify(rows[rows.length - 1])).not.toContain(raw);
    });

    it('J1.b uses a valid observed Gemini selection only from the reported take, without a global pin', async () => {
        const rows: Array<{ verdict: string; evidence?: Record<string, unknown> }> = [];
        const receipt = { rows, row: (_step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', _detail: string, evidence?: Record<string, string | number | boolean | null>) => { rows.push({ verdict, evidence }); } };
        const admin = { from: () => ({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [{ id: 'rep-1', session_id: SES, metadata: { coaching_diagnostic_ref: REQ } }], error: null }) }) }) }) };
        const otherReq = '66666666-6666-4666-8666-666666666666';
        const other = exchange({
            sent: { sessionId: OLD, product: 'open_mic', requestId: otherReq, attemptId: ATT2, clientAttempt: 1, clientReleaseId: null },
            diag: { request_id: otherReq, attempt_id: ATT2, configured_model: MODEL },
            at: 2,
        });
        for (const model of ['gemini-4-neon', 'gemini-3.4-flash', null] as const) {
            await feedbackDiagnosticChainRow({ receipt, admin, userId: 'uid-1', reportId: 'rep-1', currentSessionId: SES,
                exchanges: [exchange({ diag: { configured_model: model, observed_model: model } }), other], product: 'open_mic', acknowledgementVisible: true });
        }
        expect(rows).toEqual([
            { verdict: 'HOLD', evidence: expect.objectContaining({ reasons: 'telemetry_not_received', expectedConfiguredModel: 'gemini-4-neon' }) },
            { verdict: 'HOLD', evidence: { reasons: 'configured_model_not_proven' } },
            { verdict: 'HOLD', evidence: { reasons: 'configured_model_not_proven' } },
        ]);
    });

    it('Claude (Sam on #2015 32e291b7): the J1.b chain accepts an observed approved Claude model; other Claude ids stay unproven', async () => {
        const rows: Array<{ verdict: string; evidence?: Record<string, unknown> }> = [];
        const receipt = { rows, row: (_step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', _detail: string, evidence?: Record<string, string | number | boolean | null>) => { rows.push({ verdict, evidence }); } };
        const admin = { from: () => ({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [{ id: 'rep-1', session_id: SES, metadata: { coaching_diagnostic_ref: REQ } }], error: null }) }) }) }) };
        for (const model of ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5-20260101'] as const) {
            await feedbackDiagnosticChainRow({ receipt, admin, userId: 'uid-1', reportId: 'rep-1', currentSessionId: SES,
                exchanges: [exchange({ diag: { provider: 'anthropic_claude', configured_model: model, observed_model: model } })], product: 'open_mic', acknowledgementVisible: true });
        }
        expect(rows).toEqual([
            { verdict: 'HOLD', evidence: expect.objectContaining({ reasons: 'telemetry_not_received', expectedConfiguredModel: 'claude-haiku-5-5' }) },
            { verdict: 'HOLD', evidence: expect.objectContaining({ reasons: 'telemetry_not_received', expectedConfiguredModel: 'claude-sonnet-5-5' }) },
            { verdict: 'HOLD', evidence: { reasons: 'configured_model_not_proven' } },
            { verdict: 'HOLD', evidence: { reasons: 'configured_model_not_proven' } },
        ]);
    });

    // ── Model version from the system of record (PO: "no LLM version should be fixed"; Sam's J8/Focus handoff) ──────────────
    describe('no global model pin: the expected model comes from the exact request, and the serving model fits the policy', () => {
        const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
        const OLD_REQ = '66666666-6666-4666-8666-666666666666';
        const older = (diag: Record<string, unknown> = {}) => exchange({
            sent: { sessionId: OLD, product: 'open_mic', requestId: OLD_REQ, attemptId: ATT2, clientAttempt: 1, clientReleaseId: null },
            diag: { request_id: OLD_REQ, attempt_id: ATT2, configured_model: 'gemini-4-hydrogen', observed_model: 'gemini-4-hydrogen', ...diag },
            at: 1,
        });
        const newer = (diag: Record<string, unknown> = {}) => exchange({ diag: { configured_model: 'gemini-4-neon', observed_model: 'gemini-4-neon', ...diag }, at: 2 });
        const run = async (opts: { exchanges: CoachingExchange[]; linked: string | null; sessionId?: string; configuredModel?: string; reported?: string }) => {
            const rows: Array<{ step: string; verdict: string; evidence?: Record<string, unknown> }> = [];
            const receipt = { rows, row: (step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', _d: string, evidence?: Record<string, string | number | boolean | null>) => { rows.push({ step, verdict, evidence }); } };
            const admin = { from: () => ({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({
                data: [{ id: 'rep-1', session_id: opts.sessionId ?? OLD, metadata: { coaching_diagnostic_ref: opts.linked } }], error: null }) }) }) }) };
            await feedbackDiagnosticChainRow({ receipt, admin, userId: 'uid-1', reportId: 'rep-1', currentSessionId: SES,
                reportedSessionId: opts.reported ?? OLD, exchanges: opts.exchanges, product: 'open_mic', acknowledgementVisible: true,
                ...(opts.configuredModel === undefined ? {} : { configuredModel: opts.configuredModel }) });
            return rows[0];
        };

        it('J8.b shape (run 47450543813): an older take served by readiness hydrogen is a telemetry-only HOLD bound to that exact request', async () => {
            const row = await run({ exchanges: [older(), newer()], linked: OLD_REQ });
            expect(row).toMatchObject({ step: 'feedback diagnostic chain', verdict: 'HOLD', evidence: {
                reasons: 'telemetry_not_received', expectedRequestSha256: sha(OLD_REQ), expectedAttemptSha256: sha(ATT2),
                // The REPORTED take's own model, never the newer take's and never the stale contract pin.
                expectedConfiguredModel: 'gemini-4-hydrogen', expectedOutcome: 'success', expectedProduct: 'open_mic',
            } });
        });

        it('the old stale pin is exactly what made J8.b FAIL: an explicit fixed model still compares strictly', async () => {
            const row = await run({ exchanges: [older(), newer()], linked: OLD_REQ, configuredModel: MODEL });
            // The same two reasons the real J8.b receipt carried.
            expect(row).toMatchObject({ verdict: 'FAIL', evidence: { reasons: 'telemetry_not_received,configured_model_mismatch' } });
            expect(row.evidence).not.toHaveProperty('expectedConfiguredModel');
        });

        it('negative control, wrong take: a report about the older take that links the newer take\'s request FAILs with no binding', async () => {
            const row = await run({ exchanges: [older(), newer()], linked: REQ });
            expect(row.verdict).toBe('FAIL');
            expect(String(row.evidence?.reasons)).toContain('current_attempt_attached_to_other_session');
            expect(row.evidence).not.toHaveProperty('expectedConfiguredModel');
        });

        it('negative control, wrong model: an unapproved configured model is unproven (HOLD) and carries no binding', async () => {
            for (const configured of ['gemini-3.4-flash', 'claude-opus-5-5', 'gemini-4-xenon']) {
                const row = await run({ exchanges: [older({ configured_model: configured, observed_model: configured }), newer()], linked: OLD_REQ });
                expect(row).toEqual({ step: 'feedback diagnostic chain', verdict: 'HOLD', evidence: { reasons: 'configured_model_not_proven' } });
            }
        });

        it('negative control, missing evidence: a success with no serving model HOLDs, and the readback cannot settle it', async () => {
            const row = await run({ exchanges: [older({ observed_model: null }), newer()], linked: OLD_REQ });
            expect(row.verdict).toBe('HOLD');
            expect(String(row.evidence?.reasons)).toContain('observed_model_missing');
            expect(row.evidence).not.toHaveProperty('expectedConfiguredModel');
        });

        it('negative control, unauthorized fallback: an approved serving model that differs from the configured one FAILs without a moved Auto fallback', async () => {
            for (const diag of [
                { observed_model: 'gemini-4-neon' },
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude' },
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude', fallback_mode: 'auto', fallback_moved: false, fallback_path: 'gemini' },
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude', fallback_mode: 'auto', fallback_moved: true, fallback_path: '' },
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude', fallback_mode: 'off', fallback_moved: true, fallback_path: 'selected_gemini>claude' },
                // The Auto step must belong to the provider that served: a hop that ended on Gemini, or an override path that never reached Claude.
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude', fallback_mode: 'auto', fallback_moved: true, fallback_path: 'claude>selected_gemini' },
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude', fallback_mode: 'auto', fallback_moved: false, fallback_override: 'applied', fallback_path: 'selected_gemini' },
                // No hop and no applied override: an override the Edge did not apply authorizes nothing.
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude', fallback_mode: 'auto', fallback_moved: false, fallback_override: 'none', fallback_path: 'claude' },
                // Only a cache replay is exempt from the Auto step; a fresh answer claiming a cached provenance is not.
                { observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude', source: 'unknown' },
            ]) {
                const row = await run({ exchanges: [older(diag), newer()], linked: OLD_REQ });
                expect(row).toEqual({ step: 'feedback diagnostic chain', verdict: 'FAIL', evidence: { reasons: 'serving_model_not_authorized' } });
            }
        });

        it('an unapproved serving model, or a provider that does not offer it, FAILs even with a moved fallback', async () => {
            const moved = { fallback_mode: 'auto', fallback_moved: true, fallback_path: 'selected_gemini>claude' };
            expect(await run({ exchanges: [older({ observed_model: 'claude-opus-5-5', provider: 'anthropic_claude', ...moved }), newer()], linked: OLD_REQ }))
                .toEqual({ step: 'feedback diagnostic chain', verdict: 'FAIL', evidence: { reasons: 'serving_model_not_approved' } });
            expect(await run({ exchanges: [older({ observed_model: 'claude-sonnet-5-5', provider: 'google_gemini', ...moved }), newer()], linked: OLD_REQ }))
                .toEqual({ step: 'feedback diagnostic chain', verdict: 'FAIL', evidence: { reasons: 'serving_provider_mismatch' } });
        });

        it('a legitimate Auto fallback (configured Gemini, served by approved Claude after a moved hop) keeps the configured model as the binding', async () => {
            const row = await run({ exchanges: [older({ observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude',
                fallback_mode: 'auto', fallback_moved: true, fallback_path: 'selected_gemini>claude' }), newer()], linked: OLD_REQ });
            expect(row).toMatchObject({ verdict: 'HOLD', evidence: { reasons: 'telemetry_not_received', expectedConfiguredModel: 'gemini-4-hydrogen' } });
        });

        it('Codex P2 r4811331330: a live override the Edge applied (served straight on Claude, no hop) keeps the configured model as the binding', async () => {
            const row = await run({ exchanges: [older({ observed_model: 'claude-sonnet-5-5', provider: 'anthropic_claude',
                fallback_mode: 'auto', fallback_moved: false, fallback_override: 'applied', fallback_path: 'claude' }), newer()], linked: OLD_REQ });
            expect(row).toMatchObject({ verdict: 'HOLD', evidence: { reasons: 'telemetry_not_received', expectedConfiguredModel: 'gemini-4-hydrogen' } });
        });

        it('Codex P2 r4811331332: a cache replay is served by the model its authority receipt recorded, which may differ from today\'s default', async () => {
            const cached = { source: 'cache', provider_attempts: 0, provider_status: null, provider_duration_ms: 0 };
            const row = await run({ exchanges: [older({ ...cached, configured_model: 'gemini-3.6-flash', observed_model: 'gemini-4-hydrogen', provider: 'google_gemini' }), newer()], linked: OLD_REQ });
            expect(row).toMatchObject({ verdict: 'HOLD', evidence: { reasons: 'telemetry_not_received', expectedConfiguredModel: 'gemini-3.6-flash' } });
            // The recorded model still has to be in policy and offered by the recorded provider.
            expect(await run({ exchanges: [older({ ...cached, configured_model: 'gemini-3.6-flash', observed_model: 'gemini-2.0-flash', provider: 'google_gemini' }), newer()], linked: OLD_REQ }))
                .toEqual({ step: 'feedback diagnostic chain', verdict: 'FAIL', evidence: { reasons: 'serving_model_not_approved' } });
            expect(await run({ exchanges: [older({ ...cached, configured_model: 'gemini-3.6-flash', observed_model: 'gemini-4-hydrogen', provider: 'anthropic_claude' }), newer()], linked: OLD_REQ }))
                .toEqual({ step: 'feedback diagnostic chain', verdict: 'FAIL', evidence: { reasons: 'serving_provider_mismatch' } });
        });

        it('servingModelPolicyReason: same model or a dated version of it is consistent; nothing reported is left to the contract', () => {
            const ex = (diag: Record<string, unknown>) => exchange({ diag });
            expect(servingModelPolicyReason(ex({ configured_model: 'gemini-4-hydrogen', observed_model: 'gemini-4-hydrogen' }))).toBeNull();
            expect(servingModelPolicyReason(ex({ configured_model: 'gemini-4-hydrogen', observed_model: 'gemini-4-hydrogen-001' }))).toBeNull();
            expect(servingModelPolicyReason(ex({ configured_model: 'gemini-4-hydrogen', observed_model: 'gemini-4-hydrogen-01' }))).toBe('serving_model_not_approved');
            expect(servingModelPolicyReason(ex({ configured_model: 'gemini-4-hydrogen', observed_model: 'gemini-4-hydrogenx' }))).toBe('serving_model_not_approved');
            expect(servingModelPolicyReason(ex({ configured_model: 'gemini-4-hydrogen', observed_model: null }))).toBeNull();
            expect(servingModelPolicyReason(ex({ configured_model: 'gemini-4-hydrogen', observed_model: 'gemini-4-hydrogen', provider: 'none' }))).toBeNull();
            expect(servingModelPolicyReason(undefined)).toBeNull();
        });
    });

    it('Codex P1 r4247280690: an explicitly observed acknowledgement counts without a core `feedback` row', async () => {
        const rows: Array<{ step: string; verdict: string; detail: string; evidence?: Record<string, unknown> }> = [];
        const receipt = { rows, row: (step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', detail: string, evidence?: Record<string, string | number | boolean | null>) => { rows.push({ step, verdict, detail, evidence }); } };
        const admin = { from: () => ({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [{ id: 'rep-1', session_id: SES, metadata: { coaching_diagnostic_ref: REQ } }], error: null }) }) }) }) };
        await feedbackDiagnosticChainRow({ receipt, admin, userId: 'uid-1', reportId: 'rep-1', currentSessionId: SES, exchanges: [exchange()], configuredModel: MODEL, product: 'open_mic', acknowledgementVisible: true });
        expect(rows[rows.length - 1]).toMatchObject({ verdict: 'HOLD', evidence: { reasons: 'telemetry_not_received', expectedRequestSha256: expect.any(String) } });
        // Explicitly NOT observed is a contradiction (FAIL) and carries no settlement binding.
        await feedbackDiagnosticChainRow({ receipt, admin, userId: 'uid-1', reportId: 'rep-1', currentSessionId: SES, exchanges: [exchange()], configuredModel: MODEL, product: 'open_mic', acknowledgementVisible: false });
        expect(rows[rows.length - 1]).toMatchObject({ verdict: 'FAIL' });
        expect(rows[rows.length - 1].evidence?.expectedRequestSha256).toBeUndefined();
    });

    it('J8 receipt proof: the stored report\'s own trace is bound as a digest only; a missing or malformed trace binds nothing', async () => {
        const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
        const TRACE = sha('speaksharp:feedback-trace:v1:stored-report-key');
        const run = async (metadata: Record<string, unknown>, bindFeedbackTrace?: boolean) => {
            const rows: Array<{ step: string; verdict: string; evidence?: Record<string, unknown> }> = [];
            const receipt = { rows, row: (step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', _d: string, evidence?: Record<string, string | number | boolean | null>) => { rows.push({ step, verdict, evidence }); } };
            const admin = { from: () => ({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [{ id: 'rep-1', session_id: SES, metadata }], error: null }) }) }) }) };
            await feedbackDiagnosticChainRow({ receipt, admin, userId: 'uid-1', reportId: 'rep-1', currentSessionId: SES, exchanges: [exchange()],
                configuredModel: MODEL, product: 'open_mic', acknowledgementVisible: true, ...(bindFeedbackTrace === undefined ? {} : { bindFeedbackTrace }) });
            return rows[0];
        };
        const bound = await run({ coaching_diagnostic_ref: REQ, feedback_trace_ref: TRACE }, true);
        expect(bound).toMatchObject({ verdict: 'HOLD', evidence: { reasons: 'telemetry_not_received', feedbackTraceStored: true,
            expectedRequestSha256: sha(REQ), expectedFeedbackTraceSha256: sha(TRACE) } });
        // The stored trace itself never reaches the receipt — only its digest.
        expect(JSON.stringify(bound)).not.toContain(TRACE);
        for (const metadata of [{ coaching_diagnostic_ref: REQ }, { coaching_diagnostic_ref: REQ, feedback_trace_ref: 'not-a-trace' },
            { coaching_diagnostic_ref: REQ, feedback_trace_ref: TRACE.toUpperCase() }, { coaching_diagnostic_ref: REQ, feedback_trace_ref: 7 }]) {
            const unbound = await run(metadata, true);
            // A report without a well-formed trace carries no settlement binding: the readback cannot settle it (HOLD, never PASS).
            expect(unbound).toEqual({ step: 'feedback diagnostic chain', verdict: 'HOLD', evidence: { reasons: 'telemetry_not_received', echoMismatches: 0, feedbackTraceStored: false } });
        }
        // Without the J8 flag the row is unchanged (other suites): no trace field at all, even when the report has one.
        const legacy = await run({ coaching_diagnostic_ref: REQ, feedback_trace_ref: TRACE });
        expect(legacy.evidence).not.toHaveProperty('feedbackTraceStored');
        expect(legacy.evidence).not.toHaveProperty('expectedFeedbackTraceSha256');
        expect(legacy.evidence).toHaveProperty('expectedRequestSha256', sha(REQ));
    });

    it('no stored report is HOLD report_not_found without a database read', async () => {
        const rows: Array<{ step: string; verdict: string; evidence?: unknown }> = [];
        const receipt = { rows, row: (step: string, verdict: 'PASS' | 'FAIL' | 'HOLD', _d: string, evidence?: Record<string, string | number | boolean | null>) => { rows.push({ step, verdict, evidence }); } };
        const admin = { from: () => { throw new Error('must not read'); } };
        await feedbackDiagnosticChainRow({ receipt, admin: admin as never, userId: 'uid-1', reportId: null, currentSessionId: SES, exchanges: [], configuredModel: MODEL, product: 'open_mic' });
        expect(rows).toEqual([{ step: 'feedback diagnostic chain', verdict: 'HOLD', evidence: { reasons: 'report_not_found' } }]);
    });

    // ── PM RETURN 6115025110: identity is the SENT boundary; a response echo can never establish it ──────────────
    const WRONG_REQ = '77777777-7777-4777-8777-777777777777';
    const WRONG_ATT = '88888888-8888-4888-8888-888888888888';

    it('CASUALTY: mutually consistent WRONG echoes (B/b) with the report linked to B can never PASS', () => {
        const ex = [exchange({ diag: { request_id: WRONG_REQ, attempt_id: WRONG_ATT } })];
        const exp = expectation(ex);
        expect(exp).toMatchObject({ requestId: REQ, attemptId: ATT1, currentRequestId: REQ });
        const v = validateFeedbackDiagnostics(lookup(ex, true, report(SES, WRONG_REQ)), exp);
        expect(v.verdict).toBe('FAIL');
        expect(v.reasons).toContain('request_mismatch');
    });

    it.each([
        ['a changed response request id', { request_id: WRONG_REQ }, 'request'],
        ['a changed response attempt id', { attempt_id: WRONG_ATT }, 'attempt'],
    ])('CASUALTY: %s poisons the request — FAIL even when the report links the sent id', (_label, diag, kind) => {
        const ex = [exchange({ diag })];
        expect(echoMismatch(ex[0])).toBe(kind);
        const records = terminalRequests(ex, () => null);
        expect(records).toEqual([expect.objectContaining({ requestId: REQ, attemptId: ATT1, outcome: 'unmapped:echo_mismatch' })]);
        const v = validateFeedbackDiagnostics(lookup(ex), expectation(ex));
        expect(v.verdict).toBe('FAIL');
        expect(v.reasons).toContain('request_field_invalid');
    });

    it('CASUALTY: an inconsistent echo on an intermediate retry is not dropped — the request still FAILs', () => {
        const ex = [
            exchange({ status: 425, diag: { outcome: 'retrying', reason: 'focus_results_pending', status: 425, attempt_id: WRONG_ATT } }),
            exchange({ sent: { sessionId: SES, product: 'open_mic', requestId: REQ, attemptId: ATT2, clientAttempt: 2, clientReleaseId: null }, diag: { attempt_id: ATT2, client_attempt: 2 } }),
        ];
        expect(terminalRequests(ex, () => null)).toEqual([expect.objectContaining({ attemptId: ATT2, outcome: 'unmapped:echo_mismatch' })]);
        expect(validateFeedbackDiagnostics(lookup(ex), expectation(ex)).verdict).toBe('FAIL');
    });

    it('an exchange the page sent without a request id keeps its own record (never merged, never dropped)', () => {
        const unsent = exchange({ sent: { sessionId: SES, product: 'open_mic', requestId: null, attemptId: null, clientAttempt: 1, clientReleaseId: null } });
        const records = terminalRequests([exchange(), unsent], () => null);
        expect(records).toHaveLength(2);
        expect(records[1]).toMatchObject({ requestId: '', outcome: 'unmapped:echo_mismatch' });
    });

    it('CONTROL: consistent echoes keep PASS for fresh, cache and retry chains', () => {
        const fresh = [exchange()];
        const cache = [exchange({ diag: { source: 'cache', provider_status: null, provider_attempts: 0, provider_duration_ms: 0 } })];
        expect(validateFeedbackDiagnostics(lookup(fresh), expectation(fresh)).verdict).toBe('PASS');
        expect(validateFeedbackDiagnostics(lookup(cache), expectation(cache)).verdict).toBe('PASS');
        expect(echoMismatch(fresh[0])).toBeNull();
        expect(echoMismatch(exchange({ status: null, diagnostics: null }))).toBeNull();
    });
});
