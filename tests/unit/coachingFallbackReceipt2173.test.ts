// @vitest-environment node
/**
 * R9 #2173 — the received coaching receipt says whether THIS request was really moved from Gemini to Claude.
 *
 * Only a fresh success whose own diagnostic reports Auto, a move that started on the selected Gemini and ended on Claude,
 * a reserved Claude attempt and Claude as the answering provider counts (`proves_claude_fallback`). A pinned or Fixed run
 * (no fallback record), a cache replay, a request an earlier move's override started on Claude, a move that ended on
 * another Gemini, or a move nobody answered never counts. Received fallback facts that contradict the answer are a FAIL.
 * The classification is content-free: closed codes only.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    evaluateCoachingDiagnosticReceipt, type CoachingDiagnosticExpectation, type ReceivedCoachingRow,
} from '../../frontend/src/services/telemetry/coachingDiagnosticReceipt';

const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
const RELEASE = 'b'.repeat(40);
const REQ = '33333333-3333-4333-8333-333333333333';
const ATT = '44444444-4444-4444-8444-444444444444';
const MODEL = 'gemini-3.6-flash';
const SONNET = 'claude-sonnet-5-5';
const expected: CoachingDiagnosticExpectation = { requestSha256: sha(REQ), attemptSha256: sha(ATT), product: 'focus_points', configuredModel: MODEL, outcome: 'success' };
const MOVED = { fallbackMode: 'auto', fallbackPath: 'selected_gemini>claude', fallbackMoved: true, fallbackClaude: 'reserved', fallbackOverride: 'none' };
const diag = (over: Partial<ReceivedCoachingRow> = {}): ReceivedCoachingRow => ({
    event: 'ai_coaching_diagnostic', requestId: REQ, attemptId: ATT, outcome: 'success', product: 'focus_points', configuredModel: MODEL,
    observedModel: SONNET, provider: 'anthropic_claude', status: 200, providerStatus: 200, source: 'fresh', providerAttempts: 2,
    clientReleaseId: RELEASE, coachingDiagnosticId: null, ...MOVED, ...over,
});
const feedback: ReceivedCoachingRow = {
    event: 'feedback_submit', requestId: null, attemptId: null, outcome: 'storage_ok', product: null, configuredModel: null,
    observedModel: null, status: null, providerStatus: null, source: null, providerAttempts: null, clientReleaseId: null, coachingDiagnosticId: REQ,
};
const judge = (row: ReceivedCoachingRow, exp: CoachingDiagnosticExpectation = expected) =>
    evaluateCoachingDiagnosticReceipt([row, feedback], exp, RELEASE, sha);
const NO_FALLBACK = { fallbackMode: null, fallbackPath: null, fallbackMoved: null, fallbackClaude: null, fallbackOverride: null };

describe('R9 #2173: the receipt credits a move to Claude only when this request really moved', () => {
    it('PROOF: a fresh success moved from the selected Gemini to Claude, answered by Claude → PASS and proves the fallback', () => {
        const r = judge(diag());
        expect(r.verdict).toBe('PASS');
        expect(r.fallback).toEqual({ classification: 'moved_to_claude', path: 'selected_gemini>claude', claude: 'reserved', override: 'none', proves_claude_fallback: true });
    });

    it('the readback may return the move as the string "true": still proof; any other spelling is not a boolean', () => {
        expect(judge(diag({ fallbackMoved: 'true' })).fallback.classification).toBe('moved_to_claude');
        expect(judge(diag({ fallbackMoved: 'yes' })).fallback.classification).toBe('incoherent');
    });

    it.each([
        ['a pinned or Fixed run (no fallback record)', diag({ ...NO_FALLBACK, provider: 'google_gemini', observedModel: MODEL }), 'not_reported'],
        ['an older page that does not forward the record', diag({ ...NO_FALLBACK, fallbackMode: undefined }), 'not_reported'],
        ['the selected Gemini answered', diag({ provider: 'google_gemini', observedModel: MODEL, fallbackPath: 'selected_gemini', fallbackMoved: false, fallbackClaude: 'not_needed', fallbackOverride: 'none' }), 'not_moved'],
        ['an earlier move\'s override started this request on Claude', diag({ fallbackPath: 'claude', fallbackMoved: false, fallbackOverride: 'applied' }), 'override_applied'],
        // Codex P2 on #2180: a request started on Claude by a live override ends that override when Claude fails or the cap cannot
        // fund another call. Both are valid records the Edge suite covers; neither is a move from Gemini to Claude.
        ['the override was cleared after Claude failed and the selected Gemini answered', diag({ provider: 'google_gemini', observedModel: MODEL, fallbackPath: 'claude>selected_gemini', fallbackOverride: 'cleared' }), 'override_cleared'],
        ['Claude answered under the override and the override was cleared', diag({ fallbackPath: 'claude', fallbackMoved: false, fallbackOverride: 'cleared' }), 'override_cleared'],
        ['the override clear was skipped for lack of time', diag({ fallbackPath: 'claude', fallbackMoved: false, fallbackOverride: 'clear_skipped' }), 'override_cleared'],
        ['Claude failed and another Gemini answered', diag({ provider: 'google_gemini', observedModel: 'gemini-4-neon', fallbackPath: 'selected_gemini>claude>other_gemini', fallbackOverride: 'none' }), 'moved_to_other_gemini'],
        ['the cap refused Claude and another Gemini answered', diag({ provider: 'google_gemini', observedModel: 'gemini-4-neon', fallbackPath: 'selected_gemini>other_gemini', fallbackClaude: 'cap_reached', fallbackOverride: 'none' }), 'moved_to_other_gemini'],
        ['a cache replay of a take Claude answered earlier', diag({ ...NO_FALLBACK, source: 'cache', providerAttempts: 0, providerStatus: null }), 'cache_replay'],
    ])('NOT PROOF: %s', (_label, row, classification) => {
        const r = judge(row);
        expect(r.verdict).toBe('PASS');
        expect(r.fallback.classification).toBe(classification);
        expect(r.fallback.proves_claude_fallback).toBe(false);
    });

    it('NOT PROOF: all providers failed after the move — an honest failure, never a fallback answer', () => {
        const r = judge(diag({ outcome: 'failure', status: 502, providerStatus: 503, provider: 'google_gemini', observedModel: null,
            providerAttempts: 3, fallbackPath: 'selected_gemini>claude>other_gemini', fallbackOverride: 'none' }), { ...expected, outcome: 'failure' });
        expect(r.verdict).toBe('PASS');
        expect(r.fallback).toMatchObject({ classification: 'moved_no_answer', proves_claude_fallback: false });
    });

    it.each([
        ['the record says Claude answered but the provider is Gemini', diag({ provider: 'google_gemini' })],
        ['moved, but the path has one step', diag({ fallbackPath: 'claude' })],
        ['ended on Claude without a reserved Claude attempt', diag({ fallbackClaude: 'cap_reached' })],
        ['a cache replay that claims a move', diag({ source: 'cache', providerAttempts: 0, providerStatus: null })],
        ['an override that did not start on Claude', diag({ fallbackPath: 'selected_gemini', fallbackMoved: false, fallbackOverride: 'applied' })],
        ['a cleared override whose answer is not the last step\'s provider', diag({ fallbackPath: 'claude>selected_gemini', fallbackOverride: 'cleared' })],
        ['a cleared override on a Claude-only path answered by Gemini', diag({ provider: 'google_gemini', fallbackPath: 'claude', fallbackMoved: false, fallbackOverride: 'cleared' })],
        ['an unknown code', diag({ fallbackClaude: 'free text' })],
        ['half a record', diag({ fallbackOverride: null })],
    ])('CONTRADICTION is FAIL, never proof: %s', (_label, row) => {
        const r = judge(row);
        expect(r.verdict).toBe('FAIL');
        expect(r.reasons).toContain('provenance_incoherent');
        expect(r.fallback).toMatchObject({ classification: 'incoherent', proves_claude_fallback: false });
    });

    it('no terminal diagnostic: nothing to classify, nothing proven', () => {
        const r = evaluateCoachingDiagnosticReceipt([feedback], expected, RELEASE, sha);
        expect(r.fallback).toEqual({ classification: 'none', path: null, claude: null, override: null, proves_claude_fallback: false });
    });

    it('the classification carries closed codes only, never an id', () => {
        const out = JSON.stringify(judge(diag()).fallback);
        for (const raw of [REQ, ATT, RELEASE]) expect(out).not.toContain(raw);
    });
});
