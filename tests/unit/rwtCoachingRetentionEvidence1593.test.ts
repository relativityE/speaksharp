// @vitest-environment node
/** #1593: retention cannot erase a positive witness or invent one for an interrupted take. */
import { POINTS_NOT_CREDITED } from '../../frontend/src/services/review/focusMeaningReview';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import manifest from '../fixtures/rwt/rwt-fixtures.manifest.json';
import type { CoachingExchange, CoachingSuggestionPair } from '../live/helpers/coachingGenerationTap';
import {
    COACHING_CAPTURE_READ_TIMEOUT_MS, SHOWN_WITNESS_RETRY_MS, captureCoachingTake, capturedTakesDifferVerdict, coachingEvidenceOutcome, createCoachingTakeCapture,
    readSavedPromptObservation, witnessShownTake, type AuthorityReadback, type SavedPromptInputs, type TakeIdentity,
} from '../live/helpers/rwtCoachingCollector';
import { canonicalSuggestionSha256, coachingContract, coachingSessionBindingSha256, recomputeCoachingPromptSha256, type RenderedCoaching } from '../live/helpers/rwtCoachingEvidence';
import { switchIsolationVerdict, type SwitchIsolationObservation } from '../live/helpers/rwtOracles';

const RELEASE = 'c'.repeat(40);
const USER = '20000000-0000-4000-8000-000000000001';
const pair = (n = 1): CoachingSuggestionPair => ({ version: 'gemini_coaching_v1', what_worked: `Synthetic opening ${n} was clear.`, what_to_try_next: `Pause before synthetic example ${n}.` });
/** What the review shows for that saved pair: this fixture's take saved no pace cue, so no measured next step. */
const shownPair = (p: CoachingSuggestionPair): RenderedCoaching => ({ version: p.version, what_worked: p.what_worked, next_step: { kind: 'no_measured_step' }, view: 'saved' });
// Take 2 is J1's Practice-again take, which plays its own pinned repeat recording (#2262).
const fixtureKeyFor = (n: number) => (n === 2 ? 'open_mic_repeat_slow_tts' : 'open_mic_tts');
const identity = (n: number): TakeIdentity => ({ runId: 'retention-run', suiteId: 'open-mic-first-session', product: 'open_mic',
    fixtureName: fixtureKeyFor(n), fixtureSha256: manifest.fixtures[fixtureKeyFor(n)].sha256,
    sessionId: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`, userId: USER });
const saved = (): SavedPromptInputs => ({ transcript: 'Synthetic um opening and one example.',
    metrics: { wpm: 115, filler_counts: { um: 1 }, filler_words: null, next_action_signal: null, duration: 60, pause_metrics: { silencePercentage: 11, transitionPauses: 2, extendedPauses: 1, longestPause: 2.2 }, pace_action_words_verified: true },
    promptContext: { transcriptState: 'available', focusContext: { kind: 'none' } } });
const fixture = (n: number, words = 100, p = pair(n)) => {
    const id = identity(n);
    const inputs = saved();
    const requestId = `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const attemptId = `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const exchange: CoachingExchange = { sent: { sessionId: id.sessionId, product: 'open_mic', requestId, attemptId, clientAttempt: 1, clientReleaseId: RELEASE },
        status: 200, clientMs: 1000, at: 1, suggestions: p, diagnostics: {
            request_id: requestId, attempt_id: attemptId, client_attempt: 1, status: 200, outcome: 'success', reason: 'none', provider: 'google_gemini',
            configured_model: coachingContract.model, observed_model: `${coachingContract.model}-001`, source: 'fresh', provider_attempts: 1,
            retry_count: 0, provider_duration_ms: 600, total_duration_ms: 900, product: 'open_mic', has_session: true, client_release_id: RELEASE,
            prompt_sha256: recomputeCoachingPromptSha256({ sessionId: id.sessionId, userId: USER, product: 'open_mic', ...inputs } as never),
            session_binding_sha256: coachingSessionBindingSha256(USER, id.sessionId),
        } };
    const authority: AuthorityReadback = { session_id: id.sessionId, user_id: USER, ai_suggestions: p, provider: 'google_gemini',
        model: `${coachingContract.model}-001`, provider_request_made: true, cache_read_count: 0,
        receipt_suggestion_sha256: canonicalSuggestionSha256(p), current_suggestion_sha256: canonicalSuggestionSha256(p) };
    const row: Record<string, unknown> = { id: id.sessionId, user_id: USER, product: 'open_mic', transcript: inputs.transcript,
        transcript_state: 'available', total_words: words, ...inputs.metrics };
    return { id, inputs, exchange, authority, row, rendered: shownPair(p), words };
};
type Fixture = ReturnType<typeof fixture>;
const capture = (f: Fixture, totalWords: number | null = f.words) => captureCoachingTake({ identity: f.id, exchanges: [f.exchange],
    observed: { state: 'available', saved: f.inputs, totalWords }, authority: f.authority, rendered: f.rendered });

function database(fixtures: Fixture[]) {
    const rows = new Map(fixtures.map((f) => [f.id.sessionId, f.row]));
    const authorities = new Map(fixtures.map((f) => [f.id.sessionId, f.authority]));
    const read = vi.fn(async (id: string) => ({ data: rows.get(id) ?? null, error: null as { code: string } | null }));
    const admin = { from: () => {
        let id = '';
        const query = { select: () => query, eq: (key: string, value: string) => { if (key === 'id') id = value; return query; },
            maybeSingle: () => read(id) };
        return query;
    }, rpc: vi.fn(async (_fn: string, args: { p_session_ids: string[] }) => ({ data: args.p_session_ids.flatMap((id) => authorities.get(id) ?? []), error: null })) };
    return { rows, authorities, read, admin };
}
const observer = (db: ReturnType<typeof database>, fixtures: Fixture[], readRendered = vi.fn(async () => null as { sessionId: string; pair: RenderedCoaching } | null),
    repeat?: { first: Fixture; repeat: Fixture }) => createCoachingTakeCapture({
    page: {} as never, admin: db.admin as never, tap: { exchanges: fixtures.map((f) => f.exchange), inFlight: () => [] },
    fixture: { key: 'open_mic_tts', kind: 'synthetic', sha256: manifest.fixtures.open_mic_tts.sha256 }, suiteId: 'open-mic-first-session',
    // As J1 binds it (#2262): the Practice-again take plays its own pinned repeat recording, the first take the first recording.
    ...(repeat ? { exactRepeat: { fixture: { key: 'open_mic_repeat_slow_tts', kind: 'synthetic', sha256: manifest.fixtures.open_mic_repeat_slow_tts.sha256 },
        sessionId: () => repeat.repeat.id.sessionId, sourceProven: () => true, firstAudio: () => [repeat.first.id.sessionId] } } : {}),
    product: 'open_mic', userId: USER, readRendered,
});

describe('product-switch isolation distinguishes prior witnessed expiry from overwrite', () => {
    const clean: SwitchIsolationObservation = {
        railPendingBefore: true, openMicId: identity(1).sessionId, focusId: identity(2).sessionId, ownerId: USER,
        savedProduct: 'focus_points', finalStatuses: ['covered', 'missing', 'missing', 'missing'],
        staleCoachingBeforeStart: false, markerSupport: [true, true, true], heardPoints: [0],
        openMicBefore: { product: 'open_mic', digest: 'saved-digest', state: 'available', sessionId: identity(1).sessionId, userId: USER },
        openMicAfter: { product: 'open_mic', digest: null, state: 'expired', sessionId: identity(1).sessionId, userId: USER },
    };
    const verdict = (over: Partial<SwitchIsolationObservation> = {}) => switchIsolationVerdict({ ...clean, ...over }).verdict;
    it('PASS for unchanged source or available/nonempty witness followed by identity-bound expired/null', () => {
        expect(verdict()).toBe('PASS');
        expect(verdict({ openMicAfter: { ...clean.openMicBefore } })).toBe('PASS');
    });
    it('expiry without prior positive evidence is HOLD, never proof that the source was correct', () => {
        expect(verdict({ openMicBefore: { ...clean.openMicBefore, state: undefined } })).toBe('HOLD');
        expect(verdict({ openMicBefore: { ...clean.openMicBefore, digest: null, state: 'expired' } })).toBe('HOLD');
        expect(verdict({ ownerId: undefined })).toBe('HOLD');
    });
    it.each(['missing', 'query_error'] as const)('a %s source read is HOLD rather than expiry', (state) => {
        expect(verdict({ openMicAfter: { product: null, digest: null, state } })).toBe('HOLD');
    });
    it.each([
        ['openMicBefore', 'missing'], ['openMicBefore', 'query_error'],
        ['openMicAfter', 'missing'], ['openMicAfter', 'query_error'],
    ] as const)('an unavailable %s (%s) cannot hide known marker, identity, product or stale-coaching failures', (field, state) => {
        const unread = { [field]: { product: null, digest: null, state } };
        expect(verdict({ ...unread, finalStatuses: ['covered', 'covered', 'missing', 'missing'] })).toBe('FAIL');
        expect(verdict({ ...unread, focusId: clean.openMicId })).toBe('FAIL');
        expect(verdict({ ...unread, savedProduct: 'open_mic' })).toBe('FAIL');
        expect(verdict({ ...unread, staleCoachingBeforeStart: true })).toBe('FAIL');
    });
    it.each([
        { userId: identity(9).userId + '-other' }, { sessionId: identity(9).sessionId },
        { product: 'focus_points' }, { state: 'malformed' as const }, { digest: 'text-remains' },
    ])('wrong identity/product or contradictory expiry still FAILs: %j', (change) => {
        expect(verdict({ openMicAfter: { ...clean.openMicAfter, ...change } })).toBe('FAIL');
    });
    it('an available transcript changed after the switch still FAILs', () => {
        expect(verdict({ openMicAfter: { ...clean.openMicBefore, digest: 'overwritten' } })).toBe('FAIL');
    });
    it('lawful expiry does not waive distinct sessions, Focus product or old-audio marker isolation', () => {
        expect(verdict({ focusId: clean.openMicId })).toBe('FAIL');
        expect(verdict({ savedProduct: 'open_mic' })).toBe('FAIL');
        expect(verdict({ finalStatuses: ['covered', 'covered', 'missing', 'missing'] })).toBe('FAIL');
        expect(verdict({ staleCoachingBeforeStart: true })).toBe('FAIL');
        expect(verdict({ markerSupport: [true, false, true] })).toBe('HOLD');
    });
});
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('passive coaching capture has bounded, non-overlapping reads', () => {
    it.each(['session', 'authority'])('a never-resolving %s read cannot stall sample or stop beyond the bound', async (stage) => {
        vi.useFakeTimers(); const a = fixture(1); const db = database([a]);
        if (stage === 'session') db.read.mockImplementation(() => new Promise(() => undefined));
        else db.admin.rpc.mockImplementation(() => new Promise(() => undefined));
        const rendered = vi.fn(async () => ({ sessionId: a.id.sessionId, pair: a.rendered }));
        const c = observer(db, [a], rendered);
        let sampleFinished = false; let stopped = false;
        const sampling = c.sample(a.id.sessionId).then(() => { sampleFinished = true; });
        c.start();
        const stopping = c.stop().then(() => { stopped = true; });
        await vi.advanceTimersByTimeAsync(COACHING_CAPTURE_READ_TIMEOUT_MS - 1);
        expect(sampleFinished).toBe(false); expect(stopped).toBe(false);
        await vi.advanceTimersByTimeAsync(1); await Promise.all([sampling, stopping]);
        expect(sampleFinished).toBe(true); expect(stopped).toBe(true);
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'saved_evidence_read_timeout' });
        expect(db.read).toHaveBeenCalledTimes(1); expect(rendered).not.toHaveBeenCalled();
        await c.dispose(); expect(vi.getTimerCount()).toBe(0);
    });
    it('polling and concurrent sample calls never multiply a still-stuck underlying read', async () => {
        vi.useFakeTimers(); const a = fixture(1); const db = database([a]);
        db.read.mockImplementation(() => new Promise(() => undefined));
        const c = observer(db, [a]);
        const first = c.sample(a.id.sessionId); const duplicate = c.sample(a.id.sessionId); c.start();
        await vi.advanceTimersByTimeAsync(COACHING_CAPTURE_READ_TIMEOUT_MS);
        await Promise.all([first, duplicate]);
        await vi.advanceTimersByTimeAsync(COACHING_CAPTURE_READ_TIMEOUT_MS * 2);
        expect(db.read).toHaveBeenCalledTimes(1); expect(db.admin.rpc).not.toHaveBeenCalled();
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'saved_evidence_read_timeout' });
        await c.stop(); await c.dispose(); expect(vi.getTimerCount()).toBe(0);
    });
    it.each(['session', 'authority'])('late %s resolution after timeout starts no downstream work and cannot rewrite HOLD', async (stage) => {
        vi.useFakeTimers(); const a = fixture(1); const db = database([a]);
        let resolveLate!: () => void;
        if (stage === 'session') db.read.mockImplementationOnce(() => new Promise((resolve) => {
            resolveLate = () => resolve({ data: a.row, error: null });
        }));
        else db.admin.rpc.mockImplementationOnce(() => new Promise((resolve) => {
            resolveLate = () => resolve({ data: [a.authority], error: null });
        }));
        const rendered = vi.fn(async () => ({ sessionId: a.id.sessionId, pair: a.rendered }));
        const c = observer(db, [a], rendered);
        const sampling = c.sample(a.id.sessionId);
        await vi.advanceTimersByTimeAsync(COACHING_CAPTURE_READ_TIMEOUT_MS); await sampling; await c.stop();
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'saved_evidence_read_timeout' });
        resolveLate(); await vi.advanceTimersByTimeAsync(0);
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'saved_evidence_read_timeout' });
        expect(db.admin.rpc).toHaveBeenCalledTimes(stage === 'authority' ? 1 : 0); expect(rendered).not.toHaveBeenCalled();
        await c.dispose(); expect(vi.getTimerCount()).toBe(0);
    });
    it('disposal after a timeout clears timers and cannot be repopulated by a late session response', async () => {
        vi.useFakeTimers(); const a = fixture(1); const db = database([a]);
        let resolveLate!: () => void;
        db.read.mockImplementationOnce(() => new Promise((resolve) => { resolveLate = () => resolve({ data: a.row, error: null }); }));
        const rendered = vi.fn(async () => ({ sessionId: a.id.sessionId, pair: a.rendered }));
        const c = observer(db, [a], rendered); c.start();
        await vi.advanceTimersByTimeAsync(COACHING_CAPTURE_READ_TIMEOUT_MS); await c.dispose();
        expect(vi.getTimerCount()).toBe(0); resolveLate(); await vi.advanceTimersByTimeAsync(0);
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'capture_disposed' });
        expect(db.admin.rpc).not.toHaveBeenCalled(); expect(rendered).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });
    it('disposal cancels the observer deadline immediately even when the transport never resolves', async () => {
        vi.useFakeTimers(); const a = fixture(1); const db = database([a]);
        db.read.mockImplementation(() => new Promise(() => undefined));
        const c = observer(db, [a]); const start = Date.now();
        const sampling = c.sample(a.id.sessionId); c.start(); await c.dispose(); await sampling;
        expect(Date.now()).toBe(start); expect(vi.getTimerCount()).toBe(0);
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'capture_disposed' }); expect(db.admin.rpc).not.toHaveBeenCalled();
    });
    it('a stalled DOM observation shares the same overall deadline instead of extending the bound', async () => {
        vi.useFakeTimers(); const a = fixture(1); const db = database([a]);
        const rendered = vi.fn(() => new Promise<{ sessionId: string; pair: RenderedCoaching } | null>(() => undefined));
        const c = observer(db, [a], rendered); const sampling = c.sample(a.id.sessionId);
        await vi.advanceTimersByTimeAsync(COACHING_CAPTURE_READ_TIMEOUT_MS); await sampling; await c.stop();
        expect(rendered).toHaveBeenCalledTimes(1); expect(c.get(a.id.sessionId)).toEqual({ hold: 'saved_evidence_read_timeout' });
        await c.dispose(); expect(vi.getTimerCount()).toBe(0);
    });
});

describe('Focus Points uses the same retention-safe capture and binding validator', () => {
    it('captures independently saved Focus prompt context and pairs, then preserves only those witnesses through expiry', async () => {
        const fixtures = [fixture(1, 100), fixture(2, 30)];
        for (const f of fixtures) {
            f.id.product = 'focus_points'; f.id.suiteId = 'focus-points-session'; f.id.fixtureName = 'focus_points_tts';
            f.id.fixtureSha256 = manifest.fixtures.focus_points_tts.sha256;
            f.inputs.promptContext.focusContext = { kind: 'focus', topic: 'Synthetic topic', points: [{ label: 'State the price', verdict: 'unavailable', detectedAtSeconds: null }] };
            f.row.product = 'focus_points'; f.rendered.version = 'gemini_coaching_focus_v1'; f.rendered.what_worked = POINTS_NOT_CREDITED; (f.authority.ai_suggestions as CoachingSuggestionPair).version = 'gemini_coaching_focus_v1'; f.exchange.sent.product = 'focus_points';
            f.exchange.diagnostics!.product = 'focus_points';
            f.exchange.diagnostics!.prompt_sha256 = recomputeCoachingPromptSha256({ sessionId: f.id.sessionId, userId: USER, product: 'focus_points', ...f.inputs } as never);
            f.authority.receipt_suggestion_sha256 = canonicalSuggestionSha256(f.authority.ai_suggestions as CoachingSuggestionPair);
            f.authority.current_suggestion_sha256 = f.authority.receipt_suggestion_sha256;
        }
        const db = database(fixtures);
        const from = db.admin.from;
        const focusTables: Record<string, unknown> = {
            objective_session: { id: 'objective', brief_id: 'brief' }, objective_brief: { event_goal: 'Synthetic topic' },
            objective_brief_point: [{ id: 'point', label: 'State the price', sort_order: 0 }],
            objective_evidence: [{ brief_point_id: 'point', verdict: 'detected', detected_at_seconds: 2 }],
        };
        const admin = { ...db.admin, from: (table: string) => {
            if (table === 'sessions') return from();
            const result = () => Promise.resolve({ data: focusTables[table], error: null });
            const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, maybeSingle: result,
                then: (resolve: (value: { data: unknown; error: null }) => unknown) => result().then(resolve) };
            return q;
        } };
        const c = createCoachingTakeCapture({ page: {} as never, admin: admin as never,
            tap: { exchanges: fixtures.map((f) => f.exchange), inFlight: () => [] },
            fixture: { key: 'focus_points_tts', kind: 'synthetic', sha256: manifest.fixtures.focus_points_tts.sha256 },
            suiteId: 'focus-points-session', product: 'focus_points', userId: USER });
        for (const f of fixtures) await c.sample(f.id.sessionId, f.rendered);
        expect(capturedTakesDifferVerdict(c.get(fixtures[0].id.sessionId), c.get(fixtures[1].id.sessionId), RELEASE).status).toBe('PASS');
        for (const f of fixtures) { db.rows.set(f.id.sessionId, { ...f.row, transcript: null, transcript_state: 'expired' }); await c.sample(f.id.sessionId); }
        expect(capturedTakesDifferVerdict(c.get(fixtures[0].id.sessionId), c.get(fixtures[1].id.sessionId), RELEASE).status).toBe('PASS');
        await c.dispose();
    });
});

/**
 * J1.b (run 45142628330: `bothPairsSaved=false`, repeat binding `saved_inputs_expired`). While the repeat records, the live page
 * shows the repeat, not B, so the passive poll's live read has no rendered pair for B; the repeat's save then expires B's inputs.
 * The fix witnesses B, inside the repeat's window, with the pair B's own reopened saved review showed.
 */
describe('J1.b: the interrupted take is witnessed from its own saved review before the repeat expires it', () => {
    const expire = (db: ReturnType<typeof database>, f: Fixture) => db.rows.set(f.id.sessionId, { ...f.row, transcript_state: 'expired', transcript: null });
    const clock = (start = 0) => { let t = start; return { now: () => t, sleep: async (ms: number) => { t += ms; }, at: () => t }; };
    const CLOSES = 6_500;
    it('reproduces run 45142628330: the poll sees B only while the page shows the repeat, so expiry leaves B unwitnessed', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]);
        // The page is on the repeat's recording surface: whatever it shows is not B's pair.
        const c = observer(db, [a, b], vi.fn(async () => null));
        await c.sample(a.id.sessionId, a.rendered);
        await c.sample(b.id.sessionId);
        expect(c.get(b.id.sessionId)).toEqual({ hold: 'rendered_pair_unavailable' });
        expire(db, b); await c.sample(b.id.sessionId);
        expect(c.get(b.id.sessionId)).toEqual({ hold: 'saved_inputs_expired' });
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('HOLD');
        await c.dispose();
    });
    it('witnessed in the window from B\'s own saved review, B survives the repeat\'s expiry and the takes compare', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]);
        const c = observer(db, [a, b], vi.fn(async () => null), { first: a, repeat: b }); const k = clock();
        await c.sample(a.id.sessionId, a.rendered);
        await c.sample(b.id.sessionId);
        await witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, k);
        expect('take' in c.get(b.id.sessionId)).toBe(true);
        expect(k.at()).toBe(0); // a witness on the first sample ends at once: no waiting inside the window
        expire(db, b); await c.sample(b.id.sessionId);
        expect('take' in c.get(b.id.sessionId)).toBe(true);
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('PASS');
        await c.dispose();
    });
    it('control (a): at or after the window\'s close nothing is sampled, so a post-window read with no prior witness stays HOLD', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]);
        const c = observer(db, [a, b], vi.fn(async () => null));
        await c.sample(a.id.sessionId, a.rendered);
        const reads = db.read.mock.calls.length;
        await witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, clock(CLOSES));
        expect(db.read.mock.calls.length).toBe(reads);
        expire(db, b); await c.sample(b.id.sessionId);
        expect(c.get(b.id.sessionId)).toEqual({ hold: 'saved_inputs_expired' });
        // Inside the window but already expired: the witness cannot invent B either.
        await witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, clock());
        expect(c.get(b.id.sessionId)).toEqual({ hold: 'saved_inputs_expired' });
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('HOLD');
        await c.dispose();
    });
    it('control (b): a pair shown for another session never makes B pass', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const other = fixture(3, 50); const db = database([a, b]);
        const c = observer(db, [a, b]);
        await c.sample(a.id.sessionId, a.rendered);
        await witnessShownTake(c, b.id.sessionId, other.rendered, CLOSES, clock());
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('FAIL');
        await c.dispose();
    });
    it('a sample skipped by an in-flight poll read is retried until the witness lands, never past the close', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]);
        const real = observer(db, [a, b]); const k = clock();
        let busy = 2;
        // The first two samples find B already being read by the poll and return without reading (the collector's own guard).
        const c = { get: real.get, sample: async (id: string, p?: CoachingSuggestionPair | null) => { if (busy > 0) { busy -= 1; return; } await real.sample(id, p); } };
        await witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, k);
        expect('take' in real.get(b.id.sessionId)).toBe(true);
        expect(k.at()).toBe(2 * SHOWN_WITNESS_RETRY_MS);
        await real.dispose();
    });
    it('a HOLD that never clears is retried only until the close; no sample starts at or after it', async () => {
        const b = fixture(2, 30); const k = clock();
        const starts: number[] = [];
        const c = { get: () => ({ hold: 'server_authority_readback_unavailable' }) as const, sample: async () => { starts.push(k.at()); } };
        await witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, k);
        expect(starts.length).toBe(Math.ceil(CLOSES / SHOWN_WITNESS_RETRY_MS));
        expect(Math.max(...starts)).toBeLessThan(CLOSES);
        expect(k.at()).toBe(CLOSES);
    });
    // Sam on #1961: a read that STARTS inside the window but RESOLVES at or after its close must not publish a new positive witness.
    // The real collector read is held open at the database, the clock is moved, then the read is released.
    const heldRead = (db: ReturnType<typeof database>) => {
        let release!: () => void; let started!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const begun = new Promise<void>((r) => { started = r; });
        const original = db.read.getMockImplementation()!;
        db.read.mockImplementationOnce(async (id: string) => { started(); await gate; return original(id); });
        return { begun, release };
    };
    const movable = (start = 0) => { let t = start; return { now: () => t, sleep: async (ms: number) => { t += ms; }, set: (v: number) => { t = v; } }; };
    it.each([CLOSES, CLOSES + 1])('a hold-window read started before the close and resolved at %i ms exposes no new witness for B', async (resolvedAt) => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]);
        const c = observer(db, [a, b], vi.fn(async () => null)); const k = movable(CLOSES - 1);
        await c.sample(a.id.sessionId, a.rendered);
        const held = heldRead(db);
        const witnessing = witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, k);
        await held.begun; // the read started at CLOSES - 1, inside the window
        expect('take' in c.get(b.id.sessionId)).toBe(false);
        k.set(resolvedAt); held.release(); await witnessing;
        expect(c.get(b.id.sessionId)).toEqual({ hold: 'shown_witness_after_hold_window' });
        // The repeat's save then expires B: still no witness, and the takes cannot compare.
        expire(db, b); await c.sample(b.id.sessionId);
        expect(c.get(b.id.sessionId)).toEqual({ hold: 'saved_inputs_expired' });
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('HOLD');
        await c.dispose();
    });
    it('the same held read resolved just before the close still witnesses B', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]);
        const c = observer(db, [a, b], vi.fn(async () => null)); const k = movable(CLOSES - 2);
        const held = heldRead(db);
        const witnessing = witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, k);
        await held.begun; k.set(CLOSES - 1); held.release(); await witnessing;
        expect('take' in c.get(b.id.sessionId)).toBe(true);
        await c.dispose();
    });
    it('a late hold-window read keeps an earlier timely witness, and the passive poll is not windowed', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]);
        const c = observer(db, [a, b], vi.fn(async () => null));
        await witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, movable());
        const timely = c.get(b.id.sessionId);
        expect('take' in timely).toBe(true);
        await c.sample(b.id.sessionId, b.rendered, { closesAt: CLOSES, now: () => CLOSES + 1 });
        expect(c.get(b.id.sessionId)).toBe(timely);
        // The passive poll has no window: its read witnesses A whenever it resolves.
        await c.sample(a.id.sessionId, a.rendered);
        expect('take' in c.get(a.id.sessionId)).toBe(true);
        await c.dispose();
    });
    it('a FAIL ends the witness at once', async () => {
        const b = fixture(2, 30); const k = clock(); let n = 0;
        const c = { get: () => ({ fail: 'saved_evidence_changed' }) as const, sample: async () => { n += 1; } };
        await witnessShownTake(c, b.id.sessionId, b.rendered, CLOSES, k);
        expect([n, k.at()]).toEqual([1, 0]);
    });
});

describe('saved coaching witnesses survive lawful retention, never absence', () => {
    it('positive independent A/B witnesses remain usable after both rows expire', async () => {
        const a = fixture(1, 100); const b = fixture(2, 30); const db = database([a, b]); const c = observer(db, [a, b], undefined, { first: a, repeat: b });
        await c.sample(a.id.sessionId, a.rendered); await c.sample(b.id.sessionId, b.rendered);
        for (const f of [a, b]) { db.rows.set(f.id.sessionId, { ...f.row, transcript_state: 'expired', transcript: null }); db.authorities.delete(f.id.sessionId); }
        await c.sample(a.id.sessionId); await c.sample(b.id.sessionId);
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('PASS');
        await c.dispose();
    });
    it('expiry without prior observation and a successful HTTP answer without saved authority both HOLD', async () => {
        const a = fixture(1); const b = fixture(2, 30); const db = database([a, b]); const c = observer(db, [a, b]);
        db.rows.set(a.id.sessionId, { ...a.row, transcript_state: 'expired', transcript: null }); db.authorities.delete(b.id.sessionId);
        await c.sample(a.id.sessionId, a.rendered); await c.sample(b.id.sessionId, b.rendered);
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'saved_inputs_expired' });
        expect(c.get(b.id.sessionId)).toEqual({ hold: 'server_authority_readback_unavailable' });
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('HOLD');
        await c.dispose();
    });
    it.each(['id', 'user_id', 'product'])('a witnessed take with later changed %s FAILs rather than hiding corruption', async (key) => {
        const a = fixture(1); const b = fixture(2, 30); const db = database([a, b]); const c = observer(db, [a, b]);
        await c.sample(a.id.sessionId, a.rendered); await c.sample(b.id.sessionId, b.rendered);
        db.rows.set(a.id.sessionId, { ...a.row, [key]: 'corrupt-identity' });
        await c.sample(a.id.sessionId);
        expect(c.get(a.id.sessionId)).toEqual({ fail: 'saved_identity_mismatch' });
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('FAIL');
        await c.dispose();
    });
    it.each(['transcript', 'pair'])('a witnessed take with later changed %s FAILs, even if a valid old snapshot exists', async (field) => {
        const a = fixture(1); const db = database([a]); const c = observer(db, [a]);
        await c.sample(a.id.sessionId, a.rendered);
        if (field === 'transcript') db.rows.set(a.id.sessionId, { ...a.row, transcript: 'different synthetic content' });
        else db.authorities.set(a.id.sessionId, { ...a.authority, ai_suggestions: pair(9) });
        await c.sample(a.id.sessionId);
        expect(c.get(a.id.sessionId)).toEqual({ fail: 'saved_evidence_changed' });
        // A later lawful-looking expiry cannot clear a previously observed corruption.
        db.rows.set(a.id.sessionId, { ...a.row, transcript: null, transcript_state: 'expired' });
        await c.sample(a.id.sessionId);
        expect(c.get(a.id.sessionId)).toEqual({ fail: 'saved_evidence_changed' });
        await c.dispose();
    });
    it.each(['missing', 'query_error'])('later %s evidence HOLDs instead of passing from a stale witness', async (state) => {
        const a = fixture(1); const b = fixture(2, 30); const db = database([a, b]); const c = observer(db, [a, b]);
        await c.sample(a.id.sessionId, a.rendered); await c.sample(b.id.sessionId, b.rendered);
        db.read.mockResolvedValueOnce({ data: null, error: state === 'query_error' ? { code: 'unreadable' } : null });
        await c.sample(a.id.sessionId);
        expect(c.get(a.id.sessionId)).toEqual({ hold: `saved_inputs_${state}` });
        expect(capturedTakesDifferVerdict(c.get(a.id.sessionId), c.get(b.id.sessionId), RELEASE).status).toBe('HOLD');
        await c.dispose();
    });
    it('non-synthetic capture performs no DB or DOM reads', async () => {
        vi.useFakeTimers(); const a = fixture(1); const db = database([a]); const rendered = vi.fn(async () => null);
        const c = createCoachingTakeCapture({ page: {} as never, admin: db.admin as never,
            tap: { exchanges: [a.exchange], inFlight: () => [] }, fixture: { key: 'untrusted-recording', kind: 'human' },
            suiteId: 'open-mic-first-session', product: 'open_mic', userId: USER, readRendered: rendered });
        c.start(); await c.sample(a.id.sessionId); await vi.advanceTimersByTimeAsync(1000);
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'collector_synthetic_only' });
        expect(db.read).not.toHaveBeenCalled(); expect(db.admin.rpc).not.toHaveBeenCalled(); expect(rendered).not.toHaveBeenCalled();
        await c.dispose();
    });
    it.each([
        ['missing', null, null], ['query_error', null, { code: 'unreadable' }],
        ['malformed', { transcript_state: 'available', transcript: '' }, null],
        ['malformed', { transcript_state: 'expired', transcript: 'text contradicts expiry' }, null],
        ['malformed', { transcript_state: 'unknown' }, null],
        ['identity_mismatch', { user_id: 'wrong-owner' }, null],
        ['identity_mismatch', { id: 'wrong-session' }, null],
        ['identity_mismatch', { product: 'focus_points' }, null],
    ])('saved read distinguishes %s (%j)', async (state, override, error) => {
        const a = fixture(1); const db = database([a]);
        db.read.mockResolvedValue({ data: override === null ? null : { ...a.row, ...override }, error });
        expect(await readSavedPromptObservation(db.admin as never, USER, a.id.sessionId, 'open_mic')).toEqual({ state });
    });
    it('saved total_words is retained separately and never enters the provider prompt metrics', async () => {
        const a = fixture(1, 123); const db = database([a]);
        const observed = await readSavedPromptObservation(db.admin as never, USER, a.id.sessionId, 'open_mic');
        expect(observed).toMatchObject({ state: 'available', totalWords: 123 });
        if (observed.state !== 'available') throw new Error('expected available fixture');
        expect(observed.saved.metrics).not.toHaveProperty('total_words');
        expect(observed.saved.metrics).toHaveProperty('pace_action_words_verified', true);
    });
    it('two received responses PASS whatever they say, and the row names an identical pair for the quality review (PO 2026-12-27)', () => {
        const a = fixture(1, 100, pair()); const b = fixture(2, 30, pair());
        const same = capturedTakesDifferVerdict(capture(a), capture(b), RELEASE);
        expect([same.status, same.detail]).toEqual(['PASS', 'a coaching response was received; for the quality review, not a result: two takes with different saved evidence received the identical coaching pair']);
        for (const words of [100, null]) expect(capturedTakesDifferVerdict(capture(a), capture(b, words), RELEASE).status).toBe('PASS');
        // CONTROL: no second response is still not a PASS.
        expect(capturedTakesDifferVerdict(capture(a), { hold: 'no_repeat_take' }, RELEASE).status).toBe('HOLD');
    });
    it.each(['request_id', 'attempt_id', 'client_attempt', 'session_binding_sha256', 'product', 'client_release_id', 'configured_model', 'observed_model'])('wrong %s binding FAILs through existing validators', (key) => {
        const a = fixture(1); const b = fixture(2, 30);
        b.exchange.diagnostics![key] = key === 'client_attempt' ? 2 : key === 'session_binding_sha256' ? 'b'.repeat(64) : 'wrong-binding';
        expect(capturedTakesDifferVerdict(capture(a), capture(b), RELEASE).status).toBe('FAIL');
    });
    it.each(['session_id', 'user_id'])('wrong saved authority %s FAILs', (key) => {
        const a = fixture(1); const b = fixture(2, 30); b.authority[key as 'session_id' | 'user_id'] = identity(9).sessionId;
        expect(capturedTakesDifferVerdict(capture(a), capture(b), RELEASE).status).toBe('FAIL');
    });
    it('saved identity mismatch FAILs, and a mismatching visible pair FAILs rather than becoming a witness PASS', () => {
        const a = fixture(1); const b = fixture(2, 30); b.rendered = shownPair(pair(9));
        expect(capturedTakesDifferVerdict(capture(a), capture(b), RELEASE).status).toBe('FAIL');
        const bad = captureCoachingTake({ identity: b.id, exchanges: [b.exchange], observed: { state: 'identity_mismatch' }, authority: b.authority, rendered: b.rendered });
        expect(capturedTakesDifferVerdict(capture(a), bad, RELEASE).status).toBe('FAIL');
    });
    it('C cannot substitute for interrupted B, even when C is visible during the B read', async () => {
        const b = fixture(2, 30); const c = fixture(3, 20); const db = database([b, c]);
        const captures = observer(db, [b, c], vi.fn(async () => ({ sessionId: c.id.sessionId, pair: c.rendered })));
        await captures.sample(b.id.sessionId); await captures.sample(c.id.sessionId);
        expect(captures.get(b.id.sessionId)).toEqual({ hold: 'rendered_pair_unavailable' });
        expect(captures.get(c.id.sessionId)).toHaveProperty('take.sessionId', c.id.sessionId);
        expect(captures.get(identity(4).sessionId)).toEqual({ hold: 'saved_take_not_witnessed' });
        await captures.dispose();
    });
    it('deep snapshots own their data and cannot be mutated through the source or returned witness', () => {
        const a = fixture(1); const captured = capture(a);
        if (!('take' in captured)) throw new Error('expected positive witness');
        const before = JSON.stringify(captured);
        a.inputs.metrics.filler_counts = { um: 999 }; a.inputs.promptContext.transcriptState = 'expired';
        a.authority.ai_suggestions!.what_worked = 'source mutation'; a.exchange.diagnostics!.request_id = 'source mutation';
        expect(JSON.stringify(captured)).toBe(before);
        expect(Object.isFrozen(captured.take.savedInputReadback.metrics)).toBe(true);
        expect(Object.isFrozen(captured.take.authorityReceipt.ai_suggestions)).toBe(true);
        expect(() => { captured.take.renderedSuggestions.what_worked = 'illegal mutation'; }).toThrow(TypeError);
    });
    it('disposal stops timers and prevents pending DB reads from repopulating content', async () => {
        vi.useFakeTimers();
        const a = fixture(1); const db = database([a]);
        let resolveRead!: (result: { data: Record<string, unknown>; error: null }) => void;
        db.read.mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve; }));
        const c = observer(db, [a], vi.fn(async () => ({ sessionId: a.id.sessionId, pair: a.rendered })));
        c.start(); const disposing = c.dispose(); resolveRead({ data: a.row, error: null }); await disposing;
        const reads = db.read.mock.calls.length;
        await vi.advanceTimersByTimeAsync(5_000);
        expect(db.read).toHaveBeenCalledTimes(reads); expect(c.get(a.id.sessionId)).toEqual({ hold: 'capture_disposed' });
        c.start(); await c.sample(a.id.sessionId); expect(db.read).toHaveBeenCalledTimes(reads);
    });
    it('public outcomes expose no raw transcript, pair, owner or session identifiers', () => {
        const a = fixture(1); const b = fixture(2, 30); const first = capture(a); const second = capture(b);
        if (!('take' in first) || !('take' in second)) throw new Error('expected positive witnesses');
        const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'rwt-retention-evidence-')); dirs.push(dir);
        const out = coachingEvidenceOutcome({ releaseSha: RELEASE, destination: { dir }, firstTake: first, repeatTake: second });
        expect(out.verdict).toBe('PASS');
        for (const raw of [a.inputs.transcript, a.rendered.what_worked, pair(2).what_to_try_next, USER, a.id.sessionId, b.id.sessionId]) {
            expect(JSON.stringify(out)).not.toContain(raw);
        }
    });
});

/**
 * Hosted J3.b run 46964120028 (Sam's preflight on main): the collector bound BOTH takes to the first fixture's name and hash,
 * though the Practice-again take plays its own repeat recording. With `repeat` set, the first take keeps its fixture and every
 * other take is bound to the repeat recording's pinned name and hash.
 */
describe('J3.b: each take is bound to the recording it played', () => {
    it('binds the first take to its fixture and the repeat take to the repeat recording', async () => {
        const a = fixture(1); const b = fixture(2); const db = database([a, b]);
        const repeat = { key: 'focus_points_partial_repeat_tts', kind: 'synthetic', sha256: manifest.fixtures.focus_points_partial_repeat_tts.sha256 };
        const c = createCoachingTakeCapture({ page: {} as never, admin: db.admin as never,
            tap: { exchanges: [a.exchange, b.exchange], inFlight: () => [] },
            fixture: { key: 'open_mic_tts', kind: 'synthetic', sha256: manifest.fixtures.open_mic_tts.sha256 },
            repeat: { firstSessionId: a.id.sessionId, fixture: repeat },
            suiteId: 'open-mic-first-session', product: 'open_mic', userId: USER, readRendered: vi.fn(async () => null) });
        await c.sample(a.id.sessionId, a.rendered);
        await c.sample(b.id.sessionId, b.rendered);
        const first = c.get(a.id.sessionId); const second = c.get(b.id.sessionId);
        expect('take' in first && [first.take.fixtureName, first.take.fixtureSha256, first.take.runOwnedBinding.fixtureSha256])
            .toEqual(['open_mic_tts', manifest.fixtures.open_mic_tts.sha256, manifest.fixtures.open_mic_tts.sha256]);
        expect('take' in second && [second.take.fixtureName, second.take.fixtureSha256, second.take.runOwnedBinding.fixtureSha256])
            .toEqual([repeat.key, repeat.sha256, repeat.sha256]);
        await c.dispose();
    });

    it('without a repeat recording, every take keeps the one fixture, as before', async () => {
        const a = fixture(1); const b = fixture(2); const db = database([a, b]);
        const c = observer(db, [a, b]);
        await c.sample(a.id.sessionId, a.rendered);
        await c.sample(b.id.sessionId, b.rendered);
        for (const id of [a.id.sessionId, b.id.sessionId]) {
            const got = c.get(id);
            expect('take' in got && got.take.fixtureName).toBe('open_mic_tts');
        }
        await c.dispose();
    });

    it('holds when the repeat recording is not a synthetic pinned fixture', async () => {
        const a = fixture(1); const db = database([a]);
        const c = createCoachingTakeCapture({ page: {} as never, admin: db.admin as never,
            tap: { exchanges: [a.exchange], inFlight: () => [] },
            fixture: { key: 'open_mic_tts', kind: 'synthetic', sha256: manifest.fixtures.open_mic_tts.sha256 },
            repeat: { firstSessionId: a.id.sessionId, fixture: { key: 'focus_points_partial_repeat_tts', kind: 'human' } },
            suiteId: 'open-mic-first-session', product: 'open_mic', userId: USER });
        expect(c.get(a.id.sessionId)).toEqual({ hold: 'collector_synthetic_only' });
        await c.dispose();
    });
});

/**
 * J1.b D2 (Sam on 6cd2a664): C plays the scripted repeat; A and B play A's recording. `exactRepeat` binds C ALONE, and only
 * once its source is proven. Never "every take but A": B, a decoy session, or C before its proof is never labelled repeat.
 */
describe('J1.b D2: only the proven repeat take C is bound to the repeat recording', () => {
    const OPEN = { key: 'open_mic_tts', kind: 'synthetic', sha256: manifest.fixtures.open_mic_tts.sha256 };
    const REPEAT = { key: 'open_mic_repeat_slow_tts', kind: 'synthetic', sha256: manifest.fixtures.open_mic_repeat_slow_tts.sha256 };
    const make = (takes: ReturnType<typeof fixture>[], state: { c: string | null; proven: boolean }, repeatFixture = REPEAT) => {
        const db = database(takes);
        return createCoachingTakeCapture({ page: {} as never, admin: db.admin as never,
            tap: { exchanges: takes.map((t) => t.exchange), inFlight: () => [] }, fixture: OPEN,
            exactRepeat: { fixture: repeatFixture, sessionId: () => state.c, sourceProven: () => state.proven, firstAudio: () => [takes[0].id.sessionId, takes[1].id.sessionId] },
            suiteId: 'open-mic-first-session', product: 'open_mic', userId: USER, readRendered: vi.fn(async () => null) });
    };
    const named = (got: ReturnType<ReturnType<typeof make>['get']>) => ('take' in got ? [got.take.fixtureName, got.take.fixtureSha256] : got);

    it('A and B keep the first recording; C, proven, is bound to the repeat recording', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3);
        const cap = make([a, b, c], { c: c.id.sessionId, proven: true });
        for (const t of [a, b, c]) await cap.sample(t.id.sessionId, t.rendered);
        expect(named(cap.get(a.id.sessionId))).toEqual([OPEN.key, OPEN.sha256]);
        expect(named(cap.get(b.id.sessionId))).toEqual([OPEN.key, OPEN.sha256]);
        expect(named(cap.get(c.id.sessionId))).toEqual([REPEAT.key, REPEAT.sha256]);
        await cap.dispose();
    });

    it('NEGATIVE: C with an unproven microphone source HOLDs, then binds once its source is proven', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3);
        const state = { c: c.id.sessionId, proven: false };
        const cap = make([a, b, c], state);
        await cap.sample(c.id.sessionId, c.rendered);
        expect(cap.get(c.id.sessionId)).toEqual({ hold: 'take_fixture_unproven' });
        state.proven = true;
        await cap.sample(c.id.sessionId, c.rendered);
        expect(named(cap.get(c.id.sessionId))).toEqual([REPEAT.key, REPEAT.sha256]);
        await cap.dispose();
    });

    it('NEGATIVE: C not yet identified, or a decoy session that is none of A/B/C, has no proven audio (HOLD), never A\'s or the repeat', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3); const decoy = fixture(4);
        const state = { c: null as string | null, proven: true };
        const cap = make([a, b, c, decoy], state);
        await cap.sample(c.id.sessionId, c.rendered);
        expect(cap.get(c.id.sessionId)).toEqual({ hold: 'take_fixture_unproven' });
        state.c = c.id.sessionId;
        await cap.sample(decoy.id.sessionId, decoy.rendered);
        expect(cap.get(decoy.id.sessionId)).toEqual({ hold: 'take_fixture_unproven' });
        await cap.dispose();
    });

    it('NEGATIVE: B is never relabelled as the repeat, even when C is proven', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3);
        const cap = make([a, b, c], { c: c.id.sessionId, proven: true });
        await cap.sample(b.id.sessionId, b.rendered);
        expect(named(cap.get(b.id.sessionId))).toEqual([OPEN.key, OPEN.sha256]);
        await cap.dispose();
    });

    it('NEGATIVE: a wrong (non-synthetic or unpinned) repeat fixture holds the whole collector', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3);
        for (const wrong of [{ key: 'open_mic_repeat_slow_tts', kind: 'human' }, { key: 'open_mic_repeat_slow_tts', kind: 'synthetic' }]) {
            const cap = make([a, b, c], { c: c.id.sessionId, proven: true }, wrong as typeof REPEAT);
            expect(cap.get(c.id.sessionId)).toEqual({ hold: 'collector_synthetic_only' });
            await cap.dispose();
        }
    });
});

/**
 * J1.b pace proof (PO 2026-12-22): B, the save take, plays its own pinned fast recording. `exactRepeat.baseline` binds B
 * ALONE to it, only once B's source is proven; A keeps A's recording; B is never labelled as A's recording or as C's.
 */
describe('J1.b pace proof: only the proven save take B is bound to its own fast recording', () => {
    const OPEN = { key: 'open_mic_tts', kind: 'synthetic', sha256: manifest.fixtures.open_mic_tts.sha256 };
    const REPEAT = { key: 'open_mic_repeat_slow_tts', kind: 'synthetic', sha256: '1'.repeat(64) };
    const FAST = { key: 'open_mic_save_fast_tts', kind: 'synthetic', sha256: '2'.repeat(64) };
    const make = (takes: ReturnType<typeof fixture>[], state: { b: string | null; bProven: boolean; c: string | null }, baseline = FAST) => {
        const db = database(takes);
        return createCoachingTakeCapture({ page: {} as never, admin: db.admin as never,
            tap: { exchanges: takes.map((t) => t.exchange), inFlight: () => [] }, fixture: OPEN,
            exactRepeat: { fixture: REPEAT, sessionId: () => state.c, sourceProven: () => true, firstAudio: () => [takes[0].id.sessionId],
                baseline: { fixture: baseline, sessionId: () => state.b, sourceProven: () => state.bProven } },
            suiteId: 'open-mic-first-session', product: 'open_mic', userId: USER, readRendered: vi.fn(async () => null) });
    };
    const named = (got: ReturnType<ReturnType<typeof make>['get']>) => ('take' in got ? [got.take.fixtureName, got.take.fixtureSha256] : got);

    it('A keeps the first recording; B, proven, is bound to the fast recording; C to the repeat', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3);
        const cap = make([a, b, c], { b: b.id.sessionId, bProven: true, c: c.id.sessionId });
        for (const t of [a, b, c]) await cap.sample(t.id.sessionId, t.rendered);
        expect(named(cap.get(a.id.sessionId))).toEqual([OPEN.key, OPEN.sha256]);
        expect(named(cap.get(b.id.sessionId))).toEqual([FAST.key, FAST.sha256]);
        expect(named(cap.get(c.id.sessionId))).toEqual([REPEAT.key, REPEAT.sha256]);
        await cap.dispose();
    });

    it('NEGATIVE: B unproven or not yet identified HOLDs, never A\'s recording', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3);
        const state = { b: null as string | null, bProven: true, c: c.id.sessionId };
        const cap = make([a, b, c], state);
        await cap.sample(b.id.sessionId, b.rendered);
        expect(cap.get(b.id.sessionId)).toEqual({ hold: 'take_fixture_unproven' });
        state.b = b.id.sessionId; state.bProven = false;
        await cap.sample(b.id.sessionId, b.rendered);
        expect(cap.get(b.id.sessionId)).toEqual({ hold: 'take_fixture_unproven' });
        await cap.dispose();
    });

    it('NEGATIVE: an unpinned baseline fixture holds the whole collector', async () => {
        const a = fixture(1); const b = fixture(2); const c = fixture(3);
        const cap = make([a, b, c], { b: b.id.sessionId, bProven: true, c: c.id.sessionId }, { key: FAST.key, kind: 'synthetic' } as typeof FAST);
        expect(cap.get(b.id.sessionId)).toEqual({ hold: 'collector_synthetic_only' });
        await cap.dispose();
    });
});
