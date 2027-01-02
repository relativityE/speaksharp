/**
 * #1258 (PM 6114451615 / 6114590729) — live collection for the restricted synthetic coaching evidence artifact.
 *
 * Assembles each take's `RwtCoachingTakeEvidence` from what the run itself observed:
 *  - the outgoing `get-ai-suggestions` request and its actual Edge answer (`CoachingGenerationTap`, request boundary);
 *  - the owner-scoped saved prompt inputs (session row; Focus rows for a Focus take), read with the service role;
 *  - the server authority readback (`read_ai_suggestion_authority_v1`: Postgres computes both suggestion digests);
 *  - the pair the page RENDERED.
 * Then writes the artifact through `writeRwtCoachingEvidenceArtifact` into an explicitly configured private directory
 * (PM 6114547673): outside the checkout, the workspace and every test-output/report/upload tree.
 *
 * Public output is one receipt row of closed codes, the per-take prompt-binding verdicts and the artifact SHA-256.
 * Transcript, prompt, coaching text, identifiers and the response-only session-binding hash never leave the artifact.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import type { CoachingExchange, CoachingSentRequest, CoachingSuggestionPair } from './coachingGenerationTap';
import { AUTO_FALLBACK_RESPONSE_KEYS, EDGE_MAX_PROVIDER_ATTEMPTS, buildRwtCoachingEvidenceArtifact, coachingTakeContractVerdict, evaluateCoachingPromptBinding, isApprovedCoachingSelection, writeRwtCoachingEvidenceArtifact, type RenderedCoaching, type RwtCoachingTakeEvidence } from './rwtCoachingEvidence';
import { classifyShownNext, readShownNext, renderedCoachingOf, type ShownNextRaw } from './rwtShownNext';
import { passOnResponse, takesDifferVerdict } from './rwtCoachingConsistency';
import { meaningDecidedEveryPoint, withDecidedBy } from './rwtSavedFocusIdentity';

type Verdict = 'PASS' | 'FAIL' | 'HOLD';
type Product = 'open_mic' | 'focus_points';
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** Canonical path of a destination that may not exist yet: realpath of the deepest existing ancestor + the rest. */
export function canonicalPath(raw: string): string {
    let head = resolve(raw);
    const rest: string[] = [];
    while (!existsSync(head)) {
        const parent = dirname(head);
        if (parent === head) break;
        rest.unshift(basename(head));
        head = parent;
    }
    return join(existsSync(head) ? realpathSync(head) : head, ...rest);
}

/** The checkout this helper runs from (tests/live/helpers → repository root). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** Every tree the private artifact must stay out of (PM 6114547673), given the run's Playwright output directories. */
export function forbiddenEvidenceRoots(outputDirs: readonly string[]): string[] {
    return [REPO_ROOT, process.env.GITHUB_WORKSPACE ?? '', resolve(REPO_ROOT, 'test-results'), resolve(REPO_ROOT, 'playwright-report'), ...outputDirs]
        .filter((r) => r !== '');
}

const inside = (child: string, root: string): boolean => child === root || child.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * The private destination, or the closed reason it cannot be used. Never a default: an unset destination is HOLD, and a
 * destination inside the checkout, the CI workspace or any test-output/report/upload tree is refused.
 */
export function resolvePrivateEvidenceDir(raw: string | undefined, forbiddenRoots: readonly (string | undefined)[]):
    { dir: string } | { hold: 'private_evidence_destination_not_configured' | 'private_evidence_destination_not_absolute' | 'private_evidence_destination_inside_forbidden_tree' } {
    if (!raw || !raw.trim()) return { hold: 'private_evidence_destination_not_configured' };
    if (!isAbsolute(raw)) return { hold: 'private_evidence_destination_not_absolute' };
    const dir = canonicalPath(raw);
    const roots = forbiddenRoots.filter((r): r is string => typeof r === 'string' && r.trim() !== '').map(canonicalPath);
    if (roots.some((root) => inside(dir, root) || inside(root, dir))) return { hold: 'private_evidence_destination_inside_forbidden_tree' };
    return { dir };
}

export interface SavedPromptInputs {
    transcript: string;
    metrics: Record<string, Json>;
    promptContext: {
        transcriptState: string;
        focusContext: { kind: 'none' } | { kind: 'pending' | 'error' }
            | { kind: 'focus'; topic: string | null; points: Array<{ label: string; verdict: 'detected' | 'partial' | 'not_detected' | 'unavailable'; detectedAtSeconds: number | null }> };
    };
}

/** One row of `read_ai_suggestion_authority_v1`. */
export interface AuthorityReadback {
    session_id: string;
    user_id: string;
    ai_suggestions: CoachingSuggestionPair | null;
    provider: string | null;
    model: string | null;
    provider_request_made: boolean | null;
    cache_read_count: number | null;
    receipt_suggestion_sha256: string | null;
    current_suggestion_sha256: string | null;
}

export interface TakeIdentity {
    runId: string;
    suiteId: string;
    product: Product;
    fixtureName: string;
    fixtureSha256: string;
    sessionId: string;
    userId: string;
}

const PROOF_RESPONSE_KEYS = ['request_id', 'attempt_id', 'client_attempt', 'status', 'outcome', 'reason', 'provider', 'configured_model',
    'observed_model', 'source', 'provider_attempts', 'retry_count', 'prompt_sha256', 'product', 'has_session', 'client_release_id',
    'session_binding_sha256'] as const;

const successes = (exchanges: readonly CoachingExchange[], sessionId: string): CoachingExchange[] =>
    exchanges.filter((e) => e.sent.sessionId === sessionId && e.status === 200 && e.diagnostics?.outcome === 'success');

/**
 * One take's evidence, or the closed reason it is unavailable (HOLD). The terminal success is the take's last successful
 * exchange; the generation proof is the take's FRESH generation (for a cache replay, the original one — absent → the
 * helper HOLDs prompt binding rather than inventing it).
 */
export function assembleTake(input: {
    identity: TakeIdentity;
    exchanges: readonly CoachingExchange[];
    saved: SavedPromptInputs | null;
    /** Focus Points only: the meaning check decided every saved point. Comparison-only, kept apart from the prompt's inputs. */
    meaningDecided?: boolean;
    authority: AuthorityReadback | null;
    rendered: RenderedCoaching | null;
}): { take: RwtCoachingTakeEvidence } | { hold: string } {
    const { identity, saved, authority, rendered } = input;
    const ok = successes(input.exchanges, identity.sessionId);
    const terminal = ok[ok.length - 1];
    if (!terminal?.diagnostics) return { hold: 'no_successful_generation_observed' };
    if (!saved) return { hold: 'saved_prompt_inputs_unavailable' };
    if (!authority || !authority.ai_suggestions || authority.provider === null || authority.model === null
        || authority.provider_request_made === null || authority.receipt_suggestion_sha256 === null || authority.current_suggestion_sha256 === null) {
        return { hold: 'server_authority_readback_unavailable' };
    }
    if (!rendered) return { hold: 'rendered_pair_unavailable' };
    const d = terminal.diagnostics;
    const fresh = [...ok].reverse().find((e) => e.diagnostics?.source === 'fresh');
    const proof = fresh?.diagnostics && PROOF_RESPONSE_KEYS.every((k) => Object.prototype.hasOwnProperty.call(fresh.diagnostics, k))
        ? {
            request: {
                sessionId: fresh.sent.sessionId ?? '', product: (fresh.sent.product ?? '') as Product,
                requestId: fresh.sent.requestId ?? '', attemptId: fresh.sent.attemptId ?? '',
                clientAttempt: fresh.sent.clientAttempt ?? 0, clientReleaseId: fresh.sent.clientReleaseId ?? '',
            },
            // PO 2026-12-04 Auto fallback: its fields ride in the SAME bound receipt, only when the Edge emitted them.
            response: Object.fromEntries([...PROOF_RESPONSE_KEYS, ...AUTO_FALLBACK_RESPONSE_KEYS]
                .filter((k) => Object.prototype.hasOwnProperty.call(fresh.diagnostics, k))
                .map((k) => [k, fresh.diagnostics![k]])) as NonNullable<RwtCoachingTakeEvidence['promptGenerationReceipt']>['response'],
        }
        : undefined;
    const source = d.source === 'cache' ? 'cache' : 'fresh';
    const take: RwtCoachingTakeEvidence = {
        ...identity,
        runOwnedBinding: { verified: true, runId: identity.runId, sessionId: identity.sessionId, userId: identity.userId, fixtureSha256: identity.fixtureSha256 },
        transcript: saved.transcript,
        metrics: saved.metrics,
        savedInputReadback: {
            sessionId: identity.sessionId, userId: identity.userId, product: identity.product,
            transcript: saved.transcript, metrics: saved.metrics, promptContext: saved.promptContext as never,
            ...(input.meaningDecided === undefined ? {} : { meaningDecided: input.meaningDecided }),
        },
        configuredModel: String(d.configured_model ?? ''),
        diagnosticRequestId: String(d.request_id ?? ''),
        diagnosticAttemptId: String(d.attempt_id ?? ''),
        diagnosticClientAttempt: Number(d.client_attempt ?? 0),
        diagnosticStatus: terminal.status ?? 0,
        diagnosticOutcome: 'success',
        diagnosticReason: 'none',
        providerAttempts: Number(d.provider_attempts ?? -1),
        retryCount: Number(d.retry_count ?? -1),
        source,
        providerDurationMs: Number(d.provider_duration_ms ?? -1),
        totalDurationMs: Number(d.total_duration_ms ?? -1),
        promptSha256: typeof d.prompt_sha256 === 'string' ? d.prompt_sha256 : null,
        authorityReceipt: {
            session_id: authority.session_id, user_id: authority.user_id, provider: authority.provider, model: authority.model,
            provider_request_made: authority.provider_request_made,
            receipt_suggestion_sha256: authority.receipt_suggestion_sha256, current_suggestion_sha256: authority.current_suggestion_sha256,
            ai_suggestions: authority.ai_suggestions,
            ...(authority.cache_read_count === null ? {} : { cache_read_count: authority.cache_read_count }),
        },
        renderedSuggestions: rendered,
    };
    if (proof) take.promptGenerationReceipt = proof;
    return { take };
}

type Row = Record<string, unknown>;
type Result<T> = PromiseLike<{ data: T | null; error: { code?: string } | null }>;
/** The narrow service-role query surface this collector uses (structurally satisfied by the Supabase client). */
interface Query {
    select(columns: string): Query;
    eq(column: string, value: unknown): Query;
    order(column: string, options: { ascending: boolean }): Query;
    limit(count: number): Query;
    maybeSingle(): Result<Row>;
    then: Result<Row[]>['then'];
}
export interface AdminClient {
    from(table: string): Query;
    rpc(fn: string, args: Record<string, unknown>): Result<unknown>;
}

const PROMPT_METRIC_KEYS = ['wpm', 'duration', 'filler_counts', 'pause_metrics', 'filler_words', 'next_action_signal'] as const;

export type SavedPromptObservation =
    | { state: 'available'; saved: SavedPromptInputs; totalWords: number | null; meaningDecided?: boolean }
    | { state: 'query_error' | 'missing' | 'expired' | 'malformed' | 'identity_mismatch' };

/**
 * The saved inputs the Edge function builds its prompt from, scoped to the run-owned account and session.
 * Expiry is an explicit state, never evidence that inputs or coaching were previously saved.
 */
export async function readSavedPromptObservation(admin: AdminClient, userId: string, sessionId: string, product: Product, isActive = () => true): Promise<SavedPromptObservation> {
    const { data: row, error } = await admin.from('sessions').select(`id, user_id, product, transcript, transcript_state, total_words, ${PROMPT_METRIC_KEYS.join(', ')}`)
        .eq('id', sessionId).eq('user_id', userId).maybeSingle();
    if (!isActive()) return { state: 'query_error' };
    if (error) return { state: 'query_error' };
    if (!row) return { state: 'missing' };
    if (row.id !== sessionId || row.user_id !== userId || row.product !== product) return { state: 'identity_mismatch' };
    if (row.transcript_state === 'expired' && row.transcript === null) return { state: 'expired' };
    if (row.transcript_state !== 'available' || typeof row.transcript !== 'string' || !row.transcript.trim()) return { state: 'malformed' };
    const transcript = row.transcript;
    const metrics = Object.fromEntries(PROMPT_METRIC_KEYS.map((k) => [k, (row[k] ?? null) as Json])) as Record<string, Json>;
    const transcriptState = row.transcript_state;
    // Keep the raw count comparison-only. Independently bind only the closed eligibility fact the Edge checks
    // before using the current pace action; neither the count nor this boolean is forwarded to the provider.
    const totalWords = Number.isSafeInteger(row.total_words) && Number(row.total_words) >= 0 ? Number(row.total_words) : null;
    metrics.pace_action_words_verified = totalWords !== null && totalWords >= 3;
    if (product === 'open_mic') return { state: 'available', totalWords, saved: { transcript, metrics, promptContext: { transcriptState, focusContext: { kind: 'none' } } } };
    // Mirrors the Edge function's loadFocusContext over the same tables, keyed by the run-owned session.
    const { data: objective, error: oErr } = await admin.from('objective_session').select('id, brief_id')
        .eq('source_session_id', sessionId).eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!isActive()) return { state: 'query_error' };
    if (oErr) return { state: 'query_error' };
    if (!objective) return { state: 'missing' };
    const [brief, points, evidence] = await Promise.all([
        admin.from('objective_brief').select('event_goal').eq('id', objective.brief_id).eq('user_id', userId).maybeSingle(),
        admin.from('objective_brief_point').select('id, label, sort_order').eq('brief_id', objective.brief_id).eq('user_id', userId).order('sort_order', { ascending: true }),
        withDecidedBy('brief_point_id, verdict, detected_at_seconds, coverage', (columns) =>
            admin.from('objective_evidence').select(columns).eq('session_id', objective.id).eq('user_id', userId) as PromiseLike<{ data: unknown; error: { code?: string } | null }>),
    ] as const);
    if (brief.error || points.error || evidence.error) return { state: 'query_error' };
    const pointRows = (points.data ?? []) as Array<{ id: string; label: string }>;
    const evidenceRows = (evidence.data ?? []) as Array<{ brief_point_id: string; verdict: string; detected_at_seconds: number | null; coverage?: string | null; decided_by?: string | null }>;
    if (!brief.data || pointRows.length === 0 || evidenceRows.length !== pointRows.length) return { state: 'malformed' };
    const byPoint = new Map(evidenceRows.map((r) => [r.brief_point_id, r]));
    const verdicts = new Set(['detected', 'not_detected', 'unavailable']);
    if (byPoint.size !== pointRows.length || pointRows.some((p) => typeof p.label !== 'string' || !verdicts.has(byPoint.get(p.id)?.verdict ?? ''))) return { state: 'malformed' };
    const goal = brief.data?.event_goal;
    const topic = typeof goal === 'string' ? goal : null;
    return { state: 'available', totalWords, meaningDecided: meaningDecidedEveryPoint(evidenceRows, pointRows.length), saved: {
        transcript, metrics,
        promptContext: {
            transcriptState,
            focusContext: {
                kind: 'focus', topic,
                points: pointRows.map((p) => {
                    const r = byPoint.get(p.id);
                    // Mirrors the Edge: only a point the meaning check decided carries a verdict; any other was not checked.
                    const saved = (r?.decided_by === 'nli' && verdicts.has(r.verdict) ? r.verdict : 'unavailable') as 'detected' | 'not_detected' | 'unavailable';
                    // Mirrors the Edge (Nat F1): a detection saved with coverage = partial is told to the coach as partial.
                    const verdict: 'detected' | 'partial' | 'not_detected' | 'unavailable' = saved === 'detected' && r?.coverage === 'partial' ? 'partial' : saved;
                    return { label: p.label, verdict, detectedAtSeconds: (verdict === 'detected' || verdict === 'partial') && typeof r?.detected_at_seconds === 'number' ? r.detected_at_seconds : null };
                }),
            },
        },
    } };
}

/** The trusted authority readback (service role), restricted to the run-owned account's row. */
export async function readAuthority(admin: AdminClient, userId: string, sessionId: string): Promise<AuthorityReadback | null> {
    const { data, error } = await admin.rpc('read_ai_suggestion_authority_v1', { p_session_ids: [sessionId] });
    if (error || !Array.isArray(data)) return null;
    const row = (data as AuthorityReadback[]).find((r) => r.session_id === sessionId && r.user_id === userId);
    return row ?? null;
}

export type CapturedCoachingTake =
    | { take: RwtCoachingTakeEvidence; totalWords: number | null }
    | { hold: string }
    | { fail: 'saved_identity_mismatch' | 'saved_evidence_changed' };

/** Own every nested value: later tap/DB/DOM mutation must not rewrite an earlier observation. */
function immutableCopy<T>(value: T): T {
    const copy = structuredClone(value);
    const freeze = (item: unknown): void => {
        if (!item || typeof item !== 'object' || Object.isFrozen(item)) return;
        Object.values(item).forEach(freeze);
        Object.freeze(item);
    };
    freeze(copy);
    return copy;
}

/** A positive witness requires an independently read SAVED pair, not the HTTP answer or the fact of expiry. */
export function captureCoachingTake(input: {
    identity: TakeIdentity;
    exchanges: readonly CoachingExchange[];
    observed: SavedPromptObservation;
    authority: AuthorityReadback | null;
    rendered: RenderedCoaching | null;
}): CapturedCoachingTake {
    if (input.observed.state === 'identity_mismatch') return { fail: 'saved_identity_mismatch' };
    if (input.observed.state !== 'available') return { hold: `saved_inputs_${input.observed.state}` };
    const assembled = assembleTake({ ...input, saved: input.observed.saved, meaningDecided: input.observed.meaningDecided });
    return immutableCopy('take' in assembled ? { ...assembled, totalWords: input.observed.totalWords } : assembled);
}

/** Use the existing artifact validators for BOTH witnesses before a saved-word-count comparison can PASS. */
export function capturedTakesDifferVerdict(first: CapturedCoachingTake, second: CapturedCoachingTake, releaseSha: string): ReturnType<typeof takesDifferVerdict> {
    if ('fail' in first || 'fail' in second) return { status: 'FAIL', detail: 'a saved take changed or does not match its run-owned identity' };
    if (!('take' in first) || !('take' in second)) return takesDifferVerdict(null, null, null);
    try {
        const artifact = buildRwtCoachingEvidenceArtifact({ releaseSha, firstTake: first.take, repeatTake: second.take });
        const bindings = [artifact.firstTake.promptBinding.verdict, artifact.repeatTake.promptBinding.verdict];
        if (bindings.includes('FAIL')) return { status: 'FAIL', detail: 'a captured take failed its saved-input generation binding' };
        if (bindings.includes('HOLD')) return { status: 'HOLD', detail: 'a captured take lacks proven saved-input generation binding' };
    } catch {
        return { status: 'FAIL', detail: 'captured coaching failed the saved-pair or take-identity contract' };
    }
    const pair = (take: RwtCoachingTakeEvidence) => ({ well: take.authorityReceipt.ai_suggestions.what_worked, next: take.authorityReceipt.ai_suggestions.what_to_try_next });
    // Both responses were received, each bound to its own take, so whether they say different things is quality.
    const compared = takesDifferVerdict(pair(first.take), pair(second.take),
        first.totalWords === null || second.totalWords === null ? null : first.totalWords !== second.totalWords);
    const row = passOnResponse(true, { verdict: compared.status as string, detail: compared.detail });
    return { status: row.verdict as typeof compared.status, detail: row.detail };
}

/**
 * Read identity and visible content in ONE browser turn. A B/C transition cannot splice two different DOM states.
 * The ONE next step shown is this take's saved action or the "no measured next step" sentence; see `renderedCoachingOf`.
 */
export async function readLiveCoachingPair(page: Pick<Page, 'evaluate'>, product: Product): Promise<{ sessionId: string; pair: RenderedCoaching } | null> {
    const raw = await page.evaluate(() => {
        const root = document.documentElement;
        const sessionId = root.getAttribute('data-session-persisted-id');
        const card = document.querySelector('[data-testid="ai-suggestions-card"][data-review-state="ready"]');
        const block = card?.querySelector('[data-testid="ai-suggestions-pair"]');
        if (!sessionId || root.getAttribute('data-session-persisted') !== 'true' || !block || block.getClientRects().length === 0) return null;
        const shown = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
        const el = block.querySelector<HTMLElement>('[data-testid="review-what-went-well"]');
        const well = el && shown(el) ? el.innerText.trim() : '';
        // Serialised into the page, so it repeats `collectShownNextInPage` inline.
        const all = (from: Element, id: string) => [...from.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter(shown);
        const text = (from: Element, id: string) => all(from, id).map((n) => n.innerText.trim()).join('\n');
        return {
            sessionId, well, aiSteps: all(block, 'review-try-next').map((n) => n.innerText),
            actions: all(block, 'review-next-action').map((n) => ({
                sessionId: n.getAttribute('data-next-action-session'), kind: n.getAttribute('data-next-action-kind'),
                source: n.getAttribute('data-next-action-source'), label: text(n, 'review-next-action-source'),
                title: text(n, 'review-next-action-title'), measure: text(n, 'review-next-action-measure'),
                heading: [...n.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')].filter(shown).map((h) => h.innerText.trim()).join('\n'),
            })),
            noStep: all(block, 'review-no-measured-step').map((n) => n.innerText),
        };
    });
    if (!raw) return null;
    const pair = renderedCoachingOf(product === 'focus_points' ? 'gemini_coaching_focus_v1' : 'gemini_coaching_v1', raw.well,
        classifyShownNext(raw), raw.sessionId, 'live');
    return pair ? { sessionId: raw.sessionId, pair } : null;
}

/**
 * Transient synthetic witnesses, keyed by exact session ID, not take order. Start alongside Practice again, never await
 * a coaching result before its rapid Repeat press. An interrupted B with no positive saved/rendered witness stays HOLD;
 * C can never stand in for B. No navigation, provider call, retry or durable write is performed by this observer.
 */
export const COACHING_CAPTURE_READ_TIMEOUT_MS = 5_000;
/** The explicit hold window of one read: it closes at `closesAt` on the caller's clock. */
export interface HoldWindow { closesAt: number; now: () => number }

export function createCoachingTakeCapture(input: {
    page: Page;
    admin: AdminClient;
    tap: { exchanges: readonly CoachingExchange[]; inFlight(): { sent: CoachingSentRequest }[] };
    fixture: { key: string; kind: string; sha256?: string };
    /** J3.b: every take other than `firstSessionId` played this recording (the Practice-again repeat), so it is bound to it. */
    repeat?: { firstSessionId: string; fixture: { key: string; kind: string; sha256?: string } };
    /**
     * J1.b D2 (Sam, 6cd2a664): an EXACT binding instead of `repeat`. Only the one session the journey proved is its repeat C,
     * with its scripted source proven, plays `fixture`; the sessions listed by `firstAudio` (A and B) play the first take's
     * recording; any other session, or C before its source is proven, has no proven audio and HOLDs (`take_fixture_unproven`).
     */
    exactRepeat?: { fixture: { key: string; kind: string; sha256?: string }; sessionId: () => string | null; sourceProven: () => boolean;
        firstAudio: () => readonly (string | null)[];
        /** J1.b pace proof (PO 2026-12-22): the save take B plays its own pinned recording, bound exactly like C, once proven. */
        baseline?: { fixture: { key: string; kind: string; sha256?: string }; sessionId: () => string | null; sourceProven: () => boolean } };
    suiteId: string;
    product: Product;
    userId: string;
    /** Injectable only for offline tests; production reads the page atomically above. */
    readRendered?: () => Promise<{ sessionId: string; pair: RenderedCoaching } | null>;
}) {
    const captures = new Map<string, CapturedCoachingTake>();
    const witnesses = new Map<string, Extract<CapturedCoachingTake, { take: RwtCoachingTakeEvidence }>>();
    // A timed-out transport may still be pending. Do not stack more reads behind it or accept its late answer.
    const reading = new Set<string>();
    const activeReads = new Set<Promise<void>>();
    const cancellations = new Set<() => void>();
    const runId = `${process.env.GITHUB_RUN_ID ?? 'local'}-${process.env.GITHUB_RUN_ATTEMPT ?? '1'}`;
    const synthetic = [input.fixture, ...(input.repeat ? [input.repeat.fixture] : []), ...(input.exactRepeat ? [input.exactRepeat.fixture] : []),
        ...(input.exactRepeat?.baseline ? [input.exactRepeat.baseline.fixture] : [])]
        .every((f) => f.kind === 'synthetic' && Boolean(f.sha256));
    const fixtureOf = (sessionId: string): { key: string; kind: string; sha256?: string } | null => {
        const exact = input.exactRepeat;
        if (exact) {
            const repeatId = exact.sessionId();
            if (repeatId !== null && sessionId === repeatId) return exact.sourceProven() ? exact.fixture : null;
            const baselineId = exact.baseline?.sessionId() ?? null;
            if (exact.baseline && baselineId !== null && sessionId === baselineId) return exact.baseline.sourceProven() ? exact.baseline.fixture : null;
            return exact.firstAudio().some((id) => id !== null && id === sessionId) ? input.fixture : null;
        }
        return input.repeat && sessionId !== input.repeat.firstSessionId ? input.repeat.fixture : input.fixture;
    };
    let stopped = false;
    let disposed = false;
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Promise<void> = Promise.resolve();
    const get = (id: string | null): CapturedCoachingTake => disposed ? { hold: 'capture_disposed' }
        : !synthetic ? { hold: 'collector_synthetic_only' }
            : id ? captures.get(id) ?? { hold: 'saved_take_not_witnessed' } : { hold: 'saved_take_identity_unavailable' };
    /**
     * `holdWindow` marks an explicit hold-window read (`witnessShownTake`): its result is judged when it is PUBLISHED, not when the read
     * started. A read that starts before `closesAt` but resolves at or after it publishes no NEW positive witness (Sam on #1961);
     * a prior timely witness, a HOLD or a FAIL publishes as usual, and the passive poll (no window) is unchanged.
     */
    const sample = async (sessionId: string, rendered?: RenderedCoaching | null, holdWindow?: HoldWindow): Promise<void> => {
        if (disposed || !synthetic || reading.has(sessionId) || ('fail' in get(sessionId))) return;
        reading.add(sessionId);
        let active = true;
        let deadline: ReturnType<typeof setTimeout>;
        let cancel: () => void;
        const timeout = new Promise<CapturedCoachingTake>((resolve) => {
            cancel = () => { active = false; clearTimeout(deadline); resolve({ hold: 'capture_disposed' }); };
            deadline = setTimeout(() => { active = false; resolve({ hold: 'saved_evidence_read_timeout' }); }, COACHING_CAPTURE_READ_TIMEOUT_MS);
            cancellations.add(cancel);
        });
        const read = (async (): Promise<CapturedCoachingTake> => {
          try {
            const observed = await readSavedPromptObservation(input.admin, input.userId, sessionId, input.product, () => active && !disposed);
            if (!active || disposed) return { hold: 'saved_evidence_read_timeout' };
            const authority = observed.state === 'available' ? await readAuthority(input.admin, input.userId, sessionId) : null;
            if (!active || disposed) return { hold: 'saved_evidence_read_timeout' };
            const previous = witnesses.get(sessionId);
            if (previous && observed.state === 'expired') {
                return previous; // Explicit, identity-checked expiry preserves only a prior positive witness.
            } else if (previous && observed.state === 'malformed') {
                return { fail: 'saved_evidence_changed' };
            } else if (previous && observed.state === 'available') {
                const savedBefore = previous.take.savedInputReadback;
                const unchangedInputs = savedBefore.transcript === observed.saved.transcript && previous.totalWords === observed.totalWords
                    && JSON.stringify(savedBefore.metrics) === JSON.stringify(observed.saved.metrics)
                    && JSON.stringify(savedBefore.promptContext) === JSON.stringify(observed.saved.promptContext);
                const before = previous.take.authorityReceipt;
                const unchangedPair = authority && ['session_id', 'user_id', 'provider', 'model', 'provider_request_made', 'receipt_suggestion_sha256', 'current_suggestion_sha256', 'ai_suggestions']
                    .every((key) => JSON.stringify(before[key as keyof typeof before]) === JSON.stringify(authority[key as keyof AuthorityReadback]));
                return !unchangedInputs ? { fail: 'saved_evidence_changed' }
                    : !authority?.ai_suggestions ? { hold: 'server_authority_readback_unavailable' }
                        : unchangedPair ? previous : { fail: 'saved_evidence_changed' };
            } else {
                const takeFixture = fixtureOf(sessionId);
                if (!takeFixture) return { hold: 'take_fixture_unproven' };
                const shown = rendered === undefined ? await (input.readRendered?.() ?? readLiveCoachingPair(input.page, input.product)) : null;
                if (!active || disposed) return { hold: 'saved_evidence_read_timeout' };
                return captureCoachingTake({
                identity: { runId, suiteId: input.suiteId, product: input.product, fixtureName: takeFixture.key,
                    fixtureSha256: takeFixture.sha256!, sessionId, userId: input.userId },
                exchanges: input.tap.exchanges, observed, authority,
                rendered: rendered === undefined ? (shown?.sessionId === sessionId ? shown.pair : null) : rendered,
                });
            }
          } catch { return { hold: 'saved_evidence_query_error' }; }
          finally { reading.delete(sessionId); }
        })();
        const bounded = Promise.race([read, timeout]).then((captured) => {
            if (disposed) return;
            if ('take' in captured && !witnesses.has(sessionId) && holdWindow && holdWindow.now() >= holdWindow.closesAt) {
                captures.set(sessionId, { hold: 'shown_witness_after_hold_window' });
                return;
            }
            captures.set(sessionId, captured);
            if ('take' in captured && !witnesses.has(sessionId)) witnesses.set(sessionId, captured);
        }).finally(() => { active = false; clearTimeout(deadline); cancellations.delete(cancel); });
        activeReads.add(bounded);
        try { await bounded; } finally { activeReads.delete(bounded); }
    };
    const poll = (): void => {
        if (stopped || disposed || !synthetic) return;
        pending = (async () => {
            const ids = new Set([...input.tap.exchanges.map((e) => e.sent.sessionId), ...input.tap.inFlight().map((e) => e.sent.sessionId)]);
            for (const id of ids) if (id && !stopped && !disposed) await sample(id);
        })().finally(() => { if (!stopped && !disposed) timer = setTimeout(poll, 250); });
    };
    return {
        sample, get,
        start: () => { if (!started && !stopped && !disposed) { started = true; poll(); } },
        stop: async () => { stopped = true; clearTimeout(timer); await Promise.all([pending, ...activeReads]); },
        dispose: async () => {
            disposed = true; stopped = true; clearTimeout(timer); captures.clear(); witnesses.clear();
            for (const cancel of cancellations) cancel();
            await Promise.all([pending, ...activeReads]);
        },
    };
}

/**
 * J1.b (run 45142628330): the interrupted take B is never on the live page while the repeat records, so the passive poll's live
 * read finds no rendered pair for it, and the repeat's save then expires B's inputs (`saved_inputs_expired`, no witness). This
 * witnesses B with the pair its OWN reopened saved review showed (the caller proves route, rendered session, transcript and
 * pair), while its inputs are still retained. Bounded by `closesAt` (the repeat's Stop deadline): no sample starts at or after
 * it, and a sample that starts before the close but resolves at or after it publishes no new positive witness (the collector
 * checks the window when it publishes). A sample skipped by an in-flight poll read, or a HOLD, is retried until the close; a
 * witness or a FAIL ends it. It can only ADD a positive witness through the collector's ordinary checks; expiry, identity and
 * changed-evidence verdicts are unchanged.
 */
export const SHOWN_WITNESS_RETRY_MS = 250;
export async function witnessShownTake(
    capture: { sample(sessionId: string, rendered?: RenderedCoaching | null, holdWindow?: HoldWindow): Promise<void>; get(sessionId: string | null): CapturedCoachingTake },
    sessionId: string,
    shown: RenderedCoaching,
    closesAt: number,
    clock: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
    const now = clock.now ?? Date.now;
    const sleep = clock.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    while (now() < closesAt) {
        await capture.sample(sessionId, shown, { closesAt, now });
        const got = capture.get(sessionId);
        if ('take' in got || 'fail' in got) return;
        const left = closesAt - now();
        if (left > 0) await sleep(Math.min(SHOWN_WITNESS_RETRY_MS, left));
    }
}

export interface CoachingEvidenceOutcome {
    verdict: Verdict;
    detail: string;
    /** Closed codes and digests only. */
    evidence: Record<string, string | number | boolean | null>;
}

/**
 * Build and write the artifact for the first and repeat takes; return the PUBLIC row (closed codes only).
 * PASS only when the artifact was written and BOTH takes' prompt bindings PASS; a binding FAIL is FAIL; anything
 * unavailable (destination, a take's inputs/proof, a binding HOLD) is HOLD. A validation refusal by the helper is FAIL.
 */
export function coachingEvidenceOutcome(input: {
    releaseSha: string;
    destination: ReturnType<typeof resolvePrivateEvidenceDir>;
    firstTake: ReturnType<typeof assembleTake>;
    repeatTake: ReturnType<typeof assembleTake>;
    write?: typeof writeRwtCoachingEvidenceArtifact;
}): CoachingEvidenceOutcome {
    if ('hold' in input.destination) return { verdict: 'HOLD', detail: 'no private evidence destination; the restricted artifact was not written', evidence: { reason: input.destination.hold } };
    if ('hold' in input.firstTake) return { verdict: 'HOLD', detail: 'the first take\'s evidence is unavailable', evidence: { reason: input.firstTake.hold, take: 'first' } };
    if ('hold' in input.repeatTake) return { verdict: 'HOLD', detail: 'the repeat take\'s evidence is unavailable', evidence: { reason: input.repeatTake.hold, take: 'repeat' } };
    let written: { file: string; sha256: string; mode: number };
    let artifact: ReturnType<typeof buildRwtCoachingEvidenceArtifact>;
    try {
        written = (input.write ?? writeRwtCoachingEvidenceArtifact)({ releaseSha: input.releaseSha, firstTake: input.firstTake.take, repeatTake: input.repeatTake.take }, input.destination.dir);
        artifact = JSON.parse(readFileSync(written.file, 'utf8'));
    } catch (error) {
        // The helper's refusals are fixed sentences naming the take and the failed check — never a field VALUE.
        const message = error instanceof Error ? error.message : 'unknown';
        const refusal = /^(firstTake|repeatTake)[.:\w]*: [a-z][a-z ,/-]+$/i.test(message) ? message.slice(0, 160) : 'artifact_write_refused';
        // `code` is the one fixed, producer-owned value a published diagnostic may key on (Sam, 16 Dec); `refusal` stays restricted text.
        return { verdict: 'FAIL', detail: 'the run\'s coaching evidence did not satisfy the restricted artifact contract',
            evidence: { refusal, code: 'artifact_write_refused' } };
    }
    // For a cache replay, the terminal request's configured model can be the
    // default. Only the bound original generation says what generated the pair.
    const provenModel = (take: typeof artifact.firstTake): string | null => {
        const model = take.promptGenerationReceipt?.response.configured_model;
        return take.promptBinding.verdict === 'PASS' && typeof model === 'string' && isApprovedCoachingSelection(model) ? model : null;
    };
    const first = artifact.firstTake.promptBinding;
    const repeat = artifact.repeatTake.promptBinding;
    const verdict: Verdict = first.verdict === 'FAIL' || repeat.verdict === 'FAIL' ? 'FAIL'
        : first.verdict === 'PASS' && repeat.verdict === 'PASS' ? 'PASS' : 'HOLD';
    return {
        verdict,
        detail: verdict === 'PASS' ? 'both takes\' coaching is bound to their saved prompt inputs and the server generation receipt'
            : verdict === 'FAIL' ? 'a take\'s generation does not match its saved prompt inputs or binding' : 'a take\'s prompt binding could not be proven',
        evidence: { firstConfiguredModel: provenModel(artifact.firstTake), repeatConfiguredModel: provenModel(artifact.repeatTake),
            artifactSha256: written.sha256, firstBinding: first.verdict, firstReason: first.reason, repeatBinding: repeat.verdict, repeatReason: repeat.reason },
    };
}

/**
 * The pair a saved take's Analytics detail RENDERS (its own `saved-review` block), read in memory only. Null when the
 * block or either phrase is not shown — the caller HOLDs; it never substitutes the server's copy for what was rendered.
 */
export async function readSavedReviewPair(page: Page, sessionId: string, version: CoachingSuggestionPair['version']): Promise<RenderedCoaching | null> {
    await page.goto(`/analytics/${sessionId}`);
    const block = page.getByTestId('saved-review');
    if (!(await block.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false))) return null;
    await expect.poll(async () => block.getAttribute('data-review-state'), { timeout: 30_000 }).not.toBe('loading').catch(() => undefined);
    const text = async (id: string) => (await block.getByTestId(id).innerText({ timeout: 10_000 }).catch(() => '')).trim();
    const well = await text('review-what-went-well');
    return renderedCoachingOf(version, well, await readShownNext(block), sessionId, 'saved');
}


/** What the exact saved Focus review shows, raw; judged in Node by `boundFocusReviewPair`. */
export interface BoundFocusReviewRaw extends ShownNextRaw { well: string }

/**
 * One DOM snapshot from the exact saved review. Never fall back to live C or the server's copy. Serialised into the page, so it
 * repeats `collectShownNextInPage` inline.
 */
export function readBoundFocusReviewPairInPage(sessionId: string): BoundFocusReviewRaw | null {
    if (location.pathname !== '/progress/' + sessionId) return null;
    const shown = (el: HTMLElement): boolean => {
        const style = getComputedStyle(el);
        return el.getClientRects().length > 0 && style.visibility === 'visible';
    };
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="saved-review"]')]
        .filter((el) => el.getAttribute('data-session-id') === sessionId);
    if (cards.length !== 1 || !shown(cards[0]) || cards[0].getAttribute('data-review-state') !== 'review'
        || cards[0].getAttribute('data-product') !== 'focus_points') return null;
    const pairs = [...cards[0].querySelectorAll<HTMLElement>('[data-testid="saved-review-pair"]')];
    if (pairs.length !== 1 || !shown(pairs[0])) return null;
    const all = (from: Element, id: string) => [...from.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].filter(shown);
    const text = (from: Element, id: string) => all(from, id).map((n) => n.innerText.trim()).join('\n');
    const worked = [...pairs[0].querySelectorAll<HTMLElement>('[data-testid="review-what-went-well"]')];
    return {
        well: worked.length === 1 && shown(worked[0]) ? worked[0].innerText.trim() : '',
        aiSteps: all(pairs[0], 'review-try-next').map((n) => n.innerText),
        actions: all(pairs[0], 'review-next-action').map((n) => ({
            sessionId: n.getAttribute('data-next-action-session'), kind: n.getAttribute('data-next-action-kind'),
            source: n.getAttribute('data-next-action-source'), label: text(n, 'review-next-action-source'),
            title: text(n, 'review-next-action-title'), measure: text(n, 'review-next-action-measure'),
            heading: [...n.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')].filter(shown).map((h) => h.innerText.trim()).join('\n'),
        })),
        noStep: all(pairs[0], 'review-no-measured-step').map((n) => n.innerText),
    };
}

/** The rendered record of that snapshot; an extra, missing or foreign next step reads as nothing. */
export const boundFocusReviewPair = (raw: BoundFocusReviewRaw | null, sessionId: string): RenderedCoaching | null =>
    raw ? renderedCoachingOf('gemini_coaching_focus_v1', raw.well, classifyShownNext(raw), sessionId, 'saved') : null;

/** Bounded visual witness for an interrupted repeat whose settled saved review can still be reopened. */
export async function reopenBoundFocusReviewPair(page: Page, sessionId: string): Promise<RenderedCoaching | null> {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)) return null;
    let pair: RenderedCoaching | null = null;
    try {
        await page.goto('/progress/' + sessionId, { timeout: 15_000 });
        await expect.poll(async () => {
            pair = boundFocusReviewPair(await page.evaluate(readBoundFocusReviewPairInPage, sessionId), sessionId);
            return pair !== null;
        }, { timeout: 15_000 }).toBe(true);
    } catch {
        return null;
    }
    return pair;
}

/** Open Mic (J1.a): the first take's own binding, beside the two-take row, so a repeat with no answer never hides or decides it. */
export const FIRST_TAKE_BINDING_ROW = 'first take coaching prompt binding';

/**
 * The first take judged on its own capture: its saved identity, its take contract and its saved-input generation binding, the same checks
 * the two-take artifact makes on it. The sentences are the two-take row's own, so one reader names the cause of either. No request is made.
 */
export function firstTakeBindingOutcome(first: CapturedCoachingTake | ReturnType<typeof assembleTake>, releaseSha: string): CoachingEvidenceOutcome {
    if ('fail' in first) return { verdict: 'FAIL', detail: 'a saved take changed or does not match its run-owned identity', evidence: { reason: first.fail, take: 'first' } };
    if ('hold' in first) return { verdict: 'HOLD', detail: 'the first take\'s evidence is unavailable', evidence: { reason: first.hold, take: 'first' } };
    const binding = evaluateCoachingPromptBinding(first.take, releaseSha);
    const evidence = { firstBinding: binding.verdict, firstReason: binding.reason };
    if (binding.verdict === 'FAIL') return { verdict: 'FAIL', detail: 'a take\'s generation does not match its saved prompt inputs or binding', evidence };
    if (coachingTakeContractVerdict(first.take, releaseSha).reason === 'take-contract-failed') {
        return { verdict: 'FAIL', detail: 'the run\'s coaching evidence did not satisfy the restricted artifact contract', evidence: { code: 'artifact_write_refused' } };
    }
    return { verdict: binding.verdict, detail: binding.verdict === 'PASS' ? 'the first take\'s coaching is bound to its saved prompt inputs and the server generation receipt'
        : 'a take\'s prompt binding could not be proven', evidence };
}

interface ReceiptLike {
    readonly rows: ReadonlyArray<{ step: string; verdict: string }>;
    row(step: string, verdict: Verdict, detail: string, evidence?: Record<string, string | number | boolean | null>): void;
}

/**
 * Row `coaching prompt binding` for one product journey: assemble the first and repeat takes and write the restricted
 * artifact. Open Mic also records the first take alone (`FIRST_TAKE_BINDING_ROW`), from the same captures.
 * `firstRendered` is the pair the live review showed when the caller read it; otherwise (and always for the
 * repeat take, whose live review is left at once for its own repeat action) the pair is read from that take's Analytics
 * detail in a separate tab, leaving the journey's page and telemetry untouched.
 */
export async function coachingPromptBindingRow(input: {
    receipt: ReceiptLike;
    page: Page;
    admin: AdminClient;
    exchanges: readonly CoachingExchange[];
    fixture: { key: string; kind: string; sha256?: string };
    /** J3.b: the recording the Practice-again (repeat) take played, when it is not the first take's. */
    repeatFixture?: { key: string; kind: string; sha256?: string };
    suiteId: string;
    product: Product;
    userId: string;
    firstSessionId: string | null;
    repeatSessionId: string | null;
    firstRendered: RenderedCoaching | null;
    releaseSha: string;
    outputDirs: readonly string[];
    /** Prior positive witnesses; when supplied, NEVER fall back to late DB reads or another session. */
    captured?: { get(sessionId: string | null): CapturedCoachingTake };
}): Promise<void> {
    const { receipt, page, admin, product, userId } = input;
    const repeatFixture = input.repeatFixture ?? input.fixture;
    const firstTakeRow = (first: Parameters<typeof firstTakeBindingOutcome>[0]) => {
        if (product !== 'open_mic') return;
        const own = firstTakeBindingOutcome(first, input.releaseSha);
        receipt.row(FIRST_TAKE_BINDING_ROW, own.verdict, own.detail, own.evidence);
    };
    if ([input.fixture, repeatFixture].some((f) => f.kind !== 'synthetic' || !f.sha256)) {
        firstTakeRow({ hold: 'collector_synthetic_only' });
        receipt.row('coaching prompt binding', 'HOLD', 'the restricted collector runs only on a synthetic fixture', { reason: 'collector_synthetic_only' });
        return;
    }
    const version: CoachingSuggestionPair['version'] = product === 'focus_points' ? 'gemini_coaching_focus_v1' : 'gemini_coaching_v1';
    const destination = resolvePrivateEvidenceDir(process.env.RWT_PRIVATE_EVIDENCE_DIR, forbiddenEvidenceRoots(input.outputDirs));
    if (input.captured) {
        const firstTake = input.captured.get(input.firstSessionId);
        const repeatTake = input.captured.get(input.repeatSessionId);
        firstTakeRow(firstTake);
        if ('fail' in firstTake || 'fail' in repeatTake) {
            receipt.row('coaching prompt binding', 'FAIL', 'a saved take changed or does not match its run-owned identity',
                { reason: 'fail' in firstTake ? firstTake.fail : 'fail' in repeatTake ? repeatTake.fail : 'saved_identity_mismatch' });
            return;
        }
        // totalWords is comparison-only evidence; it must never enter the strict artifact or provider-prompt shape.
        const evidence = (captured: Exclude<CapturedCoachingTake, { fail: string }>) => 'take' in captured ? { take: captured.take } : captured;
        const outcome = coachingEvidenceOutcome({ releaseSha: input.releaseSha, destination, firstTake: evidence(firstTake), repeatTake: evidence(repeatTake) });
        receipt.row('coaching prompt binding', outcome.verdict, outcome.detail, outcome.evidence);
        return;
    }
    const runId = `${process.env.GITHUB_RUN_ID ?? 'local'}-${process.env.GITHUB_RUN_ATTEMPT ?? '1'}`;
    const renderedFromAnalytics = async (sessionId: string) => {
        const tab = await page.context().newPage();
        try { return await readSavedReviewPair(tab, sessionId, version); } finally { await tab.close(); }
    };
    const takeFor = async (sessionId: string | null, rendered: RenderedCoaching | null, missing: string,
        fixture: { key: string; sha256?: string }): Promise<ReturnType<typeof assembleTake>> => {
        if (!sessionId) return { hold: missing };
        const observed = await readSavedPromptObservation(admin, userId, sessionId, product);
        const readable = observed.state === 'available' ? observed : null;
        return assembleTake({
            identity: { runId, suiteId: input.suiteId, product, fixtureName: fixture.key, fixtureSha256: fixture.sha256!, sessionId, userId },
            exchanges: input.exchanges,
            saved: readable?.saved ?? null, meaningDecided: readable?.meaningDecided,
            authority: await readAuthority(admin, userId, sessionId),
            rendered: rendered ?? await renderedFromAnalytics(sessionId),
        });
    };
    const firstTake = await takeFor(input.firstSessionId, input.firstRendered, 'no_saved_take', input.fixture);
    firstTakeRow(firstTake);
    const repeatTake = await takeFor(input.repeatSessionId, null, 'no_repeat_take', repeatFixture);
    const outcome = coachingEvidenceOutcome({ releaseSha: input.releaseSha, destination, firstTake, repeatTake });
    receipt.row('coaching prompt binding', outcome.verdict, outcome.detail, outcome.evidence);
}

/**
 * #1594 (PM 6120326867) — THE WHOLE-SCENARIO COACHING REQUEST BUDGET, evaluated once at the END of a scenario (after
 * feedback/navigation, before cleanup), never sampled mid-flow. Its evidence, stated exactly:
 *  - `browserRequests`: `get-ai-suggestions` POSTs the BROWSER sent (the tap's request count, including any unanswered);
 *  - `answered`: those that returned a response the tap could read;
 *  - `providerAttemptsReported`: the sum of `diagnostics.provider_attempts` the EDGE function reported for the answered
 *    requests — the server's own provider-invocation count, not something the browser can observe directly. Only a
 *    nonnegative safe-integer count is summed; a malformed count is reported (`malformedProviderAttempts`), never summed.
 * A browser count is not a provider-invocation count, and the client may retry, so both are bounded. FAIL when either
 * exceeds `maximum` or any listed take received more than one request; HOLD when a sent request has no readable Edge
 * diagnostics (provider invocations unprovable). PASS only when every sent request was answered with readable
 * diagnostics within budget. No retry is executed or hidden here; a retry the page made is simply counted.
 *
 * #1258 RWT round 2 (run 38876644751, PM 6216341052) — ONE REQUEST MAY COST UP TO `EDGE_MAX_PROVIDER_ATTEMPTS` PROVIDER
 * ATTEMPTS. Merge 2's shipped Edge retry (#1624) spends up to that many attempts inside one request's 45 s budget, so the
 * old rule — provider attempts bounded by the same `maximum` as browser requests — refused the shipped contract (2
 * requests that each retried read as a breach). The browser-request cap and one-request-per-take are unchanged. Provider
 * attempts are now bounded TWICE: in aggregate by `maximum × EDGE_MAX_PROVIDER_ATTEMPTS`, AND per request by
 * `EDGE_MAX_PROVIDER_ATTEMPTS`, so a request over the server cap can never hide behind another request's underspend.
 */
const sha = (v: string | null): string => (v ? createHash('sha256').update(v, 'utf8').digest('hex') : '-');
const n = (v: number | null | undefined): string => (Number.isFinite(v) ? String(v) : '-');
/**
 * #1593 — one record per exchange, in arrival order: `outcome|status|sentAt|recordedAt|clientMs|requestSha256|attemptSha256|clientAttempt`
 * (epoch ms; `-` when absent). Content-free: hashed ids and numbers only.
 */
export function exchangeTimeline(exchanges: readonly CoachingExchange[]): string {
    return exchanges.map((e) => [e.outcome ?? '-', n(e.status), n(e.sentAt), n(e.at), n(e.clientMs), sha(e.sent.requestId),
        sha(e.sent.attemptId), n(e.sent.clientAttempt)].join('|')).join(';');
}

/**
 * #1593 (Sam, #1656 review) — the requests STILL OPEN when the row is written, one record each:
 * `in_flight|statusSeen|sentAt|ageMs|requestSha256|attemptSha256|clientAttempt`. Nonterminal and separate from
 * `exchangeTimeline`, so an in-flight request is correlatable (its hashes are captured at the request event) without
 * being counted as answered or unanswered.
 */
export function inFlightTimeline(open: readonly { sent: CoachingExchange['sent']; sentAt: number | null; ageMs: number | null; status: number | null }[]): string {
    return open.map((o) => ['in_flight', n(o.status), n(o.sentAt), n(o.ageMs), sha(o.sent.requestId), sha(o.sent.attemptId),
        n(o.sent.clientAttempt)].join('|')).join(';');
}

/**
 * Layout A (PO 12-22 00:33Z; Sam's go 01:22Z): with the lanes side by side, a Gemini failure can move a request to Claude
 * through the product's Auto fallback on a leg that has no Claude grant (seen once on J3.a in run 50909366995). This guard
 * fails such a scenario closed, with a closed reason code, instead of letting an ungranted Claude answer pass.
 *  - `pin`: the leg's reviewed Claude grant (`RWT_CLAUDE_GRANT`, J1.b / J3.b). Its cap is the scenario's own budget.
 *  - `fallback`: the leg's reviewed Claude fallback grant (`RWT_CLAUDE_FALLBACK_GRANT`, J1 / J3.a / J3.b / J8 on their
 *    Gemini-first route). Gemini stays first; a Claude fallback answer passes only under this grant, capped at the lower of
 *    CLAUDE_FALLBACK_CAP (J3.b's Claude cap) and the scenario's own budget. J3.a alone passes J3A_CLAUDE_FALLBACK_CAP instead.
 *  - none: any exchange the Edge reports as answered by Claude fails the budget row.
 * Only the Edge's own `diagnostics.provider` counts; a grant value is never written to the receipt.
 */
export const CLAUDE_PROVIDER_ID = 'anthropic_claude';
/** Equal to J3.b's Claude cap (its reviewed coaching budget, DISPATCHES in tools/cloud-test/nightly/regression-sequence.cjs). */
export const CLAUDE_FALLBACK_CAP = 4;
/**
 * J3.a only (PO 12-25): Claude answering when Gemini fails is the product working, so its check accepts up to all 7 of its
 * reviewed requests. Run 51804393186 failed J3.a on a correct product for more than 4. Every other leg keeps CLAUDE_FALLBACK_CAP.
 */
export const J3A_CLAUDE_FALLBACK_CAP = 7;
const GRANT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export type ClaudeGrantKind = 'pin' | 'fallback' | 'none';
export type ClaudeGuardReason = 'claude-answer-without-grant' | 'claude-answers-over-cap';
/** The providers the Edge can report for a completed coaching answer (get-ai-suggestions/providers/approvedSelections.ts). */
export const KNOWN_COACHING_PROVIDERS: ReadonlySet<string> = new Set(['google_gemini', CLAUDE_PROVIDER_ID]);
export function claudeAnswerGuard(exchanges: readonly CoachingExchange[], maximum: number, env: NodeJS.ProcessEnv = process.env, fallbackCap: number = CLAUDE_FALLBACK_CAP):
    { claudeAnswers: number; grant: ClaudeGrantKind; cap: number; reason: ClaudeGuardReason | null;
      unknownProviderAnswers: number; claudeFailedAttempts: number; accounting: 'proven' | 'unproven' } {
    const valid = (v: string | undefined) => GRANT_UUID.test((v ?? '').trim().toLowerCase());
    const grant: ClaudeGrantKind = valid(env.RWT_CLAUDE_GRANT) ? 'pin' : valid(env.RWT_CLAUDE_FALLBACK_GRANT) ? 'fallback' : 'none';
    const cap = grant === 'pin' ? maximum : grant === 'fallback' ? Math.min(fallbackCap, maximum) : 0;
    // Codex on c65f7fb3: the Edge names the provider on failure diagnostics too, so only a COMPLETED (2xx) answer from
    // Claude is a Claude answer. A failed Claude request is published (claudeFailedAttempts) but neither fails the grant
    // nor consumes the cap; it keeps the budget row's existing provider-failure semantics.
    const completed = exchanges.filter((e) => e.status !== null && e.status >= 200 && e.status < 300);
    const claudeAnswers = completed.filter((e) => e.diagnostics?.provider === CLAUDE_PROVIDER_ID).length;
    const claudeFailedAttempts = exchanges.filter((e) => e.status !== null && (e.status < 200 || e.status >= 300)
        && e.diagnostics?.provider === CLAUDE_PROVIDER_ID).length;
    // Sam on c29d1a8e: a COMPLETED answer (2xx) whose provider is missing, unreadable or not a known value could be Claude,
    // so it leaves the Claude accounting unproven: never counted as zero Claude answers just because its attempt count reads.
    // Non-2xx answers (provider errors) and unanswered requests keep their existing semantics and are not counted here.
    // The Edge reports `provider: 'none'` when no provider ran (provider_attempts 0, e.g. a cache answer with no observed
    // model): that is a proven non-Claude answer only while the attempt count really is 0.
    const unknownProviderAnswers = completed.filter((e) => {
        const provider = e.diagnostics?.provider;
        if (provider === 'none') return e.diagnostics?.provider_attempts !== 0;
        return typeof provider !== 'string' || !KNOWN_COACHING_PROVIDERS.has(provider);
    }).length;
    const reason: ClaudeGuardReason | null = claudeAnswers === 0 ? null
        : grant === 'none' ? 'claude-answer-without-grant' : claudeAnswers > cap ? 'claude-answers-over-cap' : null;
    return { claudeAnswers, grant, cap, reason, unknownProviderAnswers, claudeFailedAttempts, accounting: unknownProviderAnswers > 0 ? 'unproven' : 'proven' };
}

export function coachingRequestBudgetRow(
    receipt: ReceiptLike,
    tap: { sentCount: number; readinessSentCount?: number; readiness204Count?: number; exchanges: readonly CoachingExchange[]; inFlight?: () => { sent: CoachingExchange['sent']; sentAt: number | null; ageMs: number | null; status: number | null }[] },
    budget: { maximum: number; oneRequestPerSession?: readonly string[]; sessionIdsVerified?: boolean; claudeFallbackCap?: number },
): void {
    const answered = tap.exchanges.filter((e) => e.status !== null);
    // PM RETURN 6121020210: only a nonnegative SAFE integer is a provider-attempt count. A malformed value (negative,
    // fractional, unsafe, non-numeric) is never summed — so it can neither PASS nor offset a valid count above budget —
    // and it makes the budget unprovable (HOLD) unless the valid counts already exceed it (FAIL).
    const validCount = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
    const readable = answered.filter((e) => validCount(e.diagnostics?.provider_attempts));
    const malformed = answered.length - readable.length;
    const providerAttemptsReported = readable.reduce((sum, e) => sum + Number(e.diagnostics!.provider_attempts), 0);
    const perSession = (budget.oneRequestPerSession ?? []).map((id) => tap.exchanges.filter((e) => e.sent.sessionId === id).length);
    const providerAttemptAllowance = budget.maximum * EDGE_MAX_PROVIDER_ATTEMPTS;
    const maxProviderAttemptsForOneRequest = readable.reduce((m, e) => Math.max(m, Number(e.diagnostics!.provider_attempts)), 0);
    const exceeded = tap.sentCount > budget.maximum || providerAttemptsReported > providerAttemptAllowance
        || maxProviderAttemptsForOneRequest > EDGE_MAX_PROVIDER_ATTEMPTS || perSession.some((n) => n > 1);
    const claude = claudeAnswerGuard(tap.exchanges, budget.maximum, process.env, budget.claudeFallbackCap);
    const unprovable = !exceeded && (budget.sessionIdsVerified === false
        || malformed > 0 || readable.length !== tap.sentCount || answered.length !== tap.sentCount
        || claude.accounting === 'unproven');
    const verdict: Verdict = exceeded || claude.reason ? 'FAIL' : unprovable ? 'HOLD' : 'PASS';
    // #1474 (Sam 6242612760): how each unproven exchange ended, as observed after settling every sent request.
    const outcomeCount = (o: CoachingExchange['outcome']) => tap.exchanges.filter((e) => e.outcome === o).length;
    const unansweredAtBound = outcomeCount('unanswered');
    const bodyPendingAtBound = outcomeCount('body_pending');
    const failedInBrowser = outcomeCount('failed');
    // #1593 (Sam case-1 diagnosis): a request still inside its own allowance when the scenario ended is left OPEN by
    // settle() — not closed as unanswered — so it is counted here, and it keeps the budget unprovable (HOLD), never PASS.
    const inFlightAtEnd = Math.max(0, tap.sentCount - tap.exchanges.length);
    const holdReason = claude.accounting === 'unproven' && !(budget.sessionIdsVerified === false)
        ? `claude-accounting-unproven: ${claude.unknownProviderAnswers} completed coaching answer(s) carried no known provider, so Claude answers are unproven`
        : budget.sessionIdsVerified === false
        ? 'final saved-take identities could not be verified, so the per-take coaching budget is unproven'
        : inFlightAtEnd > 0
        ? 'a sent coaching request was still inside its allowance when the scenario ended, so provider invocations are unproven'
        : unansweredAtBound > 0
        ? 'a sent coaching request was still unanswered when the bounded wait ended, so provider invocations are unproven'
        : bodyPendingAtBound > 0
            ? 'a coaching response body was still unread when the bounded wait ended, so provider invocations are unproven'
            : failedInBrowser > 0
                ? 'a sent coaching request failed in the browser before an answer, so provider invocations are unproven'
                : 'a sent coaching request has no readable Edge diagnostics, so provider invocations are unproven';
    receipt.row('coaching request budget', verdict,
        verdict === 'PASS' ? `the whole scenario sent at most ${budget.maximum} coaching request(s); the Edge reported at most ${providerAttemptAllowance} provider attempt(s) in all and at most ${EDGE_MAX_PROVIDER_ATTEMPTS} for any one request`
            : verdict === 'FAIL' ? (claude.reason === 'claude-answer-without-grant'
                ? 'claude-answer-without-grant: Claude answered coaching on a leg that has no reviewed Claude grant'
                : claude.reason === 'claude-answers-over-cap'
                    ? `claude-answers-over-cap: Claude answered ${claude.claudeAnswers} coaching request(s), over this leg's grant cap of ${claude.cap}`
                    : 'the scenario exceeded its coaching request budget, its provider-attempt allowance or the per-request provider-attempt cap, or a take was requested twice')
                : holdReason,
        {
            maximum: budget.maximum, browserRequests: tap.sentCount, answered: answered.length,
            ...(tap.readinessSentCount === undefined ? {} : { readinessBrowserRequests: tap.readinessSentCount, readinessResponses204: tap.readiness204Count ?? 0 }),
            withDiagnostics: readable.length, malformedProviderAttempts: malformed, providerAttemptsReported,
            providerAttemptAllowance, perRequestProviderAttemptCap: EDGE_MAX_PROVIDER_ATTEMPTS, maxProviderAttemptsForOneRequest,
            maxRequestsForOneTake: perSession.length > 0 ? Math.max(...perSession) : 0,
            unansweredAtBound, bodyPendingAtBound, failedInBrowser, inFlightAtEnd,
            claudeAnswers: claude.claudeAnswers, claudeGrant: claude.grant, claudeCap: claude.cap, claudeReason: claude.reason ?? 'none',
            claudeAccounting: claude.accounting, unknownProviderAnswers: claude.unknownProviderAnswers, claudeFailedAttempts: claude.claudeFailedAttempts,
            // #1593 (Sam case-1 diagnosis): per-exchange, content-free correlation and timing, so each browser exchange can be
            // bound to the Edge's own diagnostic (which records the same SHA-256 of the request and attempt ids) instead of
            // inferred from order. Ids are hashed; no session id, text or token is published. Receipt evidence is scalar,
            // so the exchanges are one ';'-separated string (see exchangeTimeline).
            exchangeTimeline: exchangeTimeline(tap.exchanges),
            inFlightTimeline: inFlightTimeline(tap.inFlight?.() ?? []),
        });
}
