// @vitest-environment jsdom
/**
 * R8 (#2172), PO's launch payload decision 1A (12 Dec 2026): raw audio never leaves the device, and the transcript leaves
 * only through the save boundary, and only when the owner turned saving on.
 *
 * Read at the network boundary: every request the page makes (fetch, XMLHttpRequest, sendBeacon, WebSocket) and every
 * analytics event handed to PostHog, recorded as sent. What runs for real: the session page's hook and mic card, the
 * controller, TranscriptionService, the Private capture facade (PrivateWhisper), the audio utilities, `lib/storage`, the
 * Focus save, the analytics buffer and a real supabase-js client, whose requests are answered by an in-memory server at the
 * HTTP level. What is synthetic: the microphone hardware (it plays a planted audio signature) and the recognizer behind the
 * facade (it hears that audio and answers with planted words). The served build in a real browser is NOT exercised here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { act, render } from '@testing-library/react';
import deployed from '@/config/private-stt.config.json';
import { CANDIDATES, type CandidateId } from '../transcription/candidateRegistry';
import { EgressRecorder, FLAGS_READ, READS, SERVED, analyticsKeysIn, contentFreeRun, errorKeysIn, filesOf, judgeRequest, ownedIdsOf, proofReceipt, publicKeysIn, signInOf, type Boundary, type Judgement, type ObservedRequest, type OwnedIds, type TakeScope, webTransportsIn } from '../../../../tests/live/helpers/privateEgressProof';

vi.unmock('@/services/transcription/modes/PrivateWhisper');
vi.unmock('@/services/transcription/utils/AudioProcessor');
// Mock only the synthetic worker URL transform so its empty coverage copy cannot replace the real worker module.
vi.mock('@/services/transcription/utils/audio-processor.worker.ts?worker&url', () => ({ default: '/test-workers/audio-processor.js' }));
// Only the decoder's asset URLs: the evidence run links dependencies from outside its copy, where Vite refuses to serve them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('@xenova/transformers', () => ({}));

/** The planted audio: four sample values no speech meter, count or id would produce, repeated. */
const SIGNATURE = [0.3141592, -0.2718281, 0.1618033, -0.1414213] as const;
/** The Focus take's points: the first is covered by what is said, the second is not. */
const FOCUS_POINTS = ['The plan moves to Tuesday.', 'Updates get lost across scattered tools.'];
/** The planted words the recognizer answers with. */
const WORDS = 'Today the marmalade lighthouse plan moves to Tuesday for the quarterly review.';
/** Said in an earlier take, with saving off. */
const SAID_BEFORE = 'You know, the box was thrown beside the parked truck.';

const hardware = vi.hoisted(() => ({
    listeners: new Set<(frame: Float32Array) => void>(),
    opened: 0,
    /** Every buffer the recognizer was handed: proof the planted audio really flowed through the capture path. */
    heard: 0,
    heardSignature: false,
    failStart: null as Error | null,
    failTranscribe: null as Error | null,
}));
vi.mock('@/services/transcription/utils/audioUtils', () => ({
    createMicStream: vi.fn(async () => {
        hardware.opened += 1;
        return {
            state: 'ready', sampleRate: 16000,
            onFrame: (callback: (frame: Float32Array) => void) => { hardware.listeners.add(callback); return () => { hardware.listeners.delete(callback); }; },
            offFrame: (callback: (frame: Float32Array) => void) => { hardware.listeners.delete(callback); },
            stop: () => undefined, close: () => undefined, _mediaStream: null,
        };
    }),
}));
/**
 * The recognizer, at the registry seam the strategy factory resolves in tests (as in pendingColdStartReturn.aht04). The
 * real PrivateSTT facade wraps it and the real PrivateWhisper feeds it the captured audio; it answers with planted words.
 */
class SyntheticRecognizer {
    readonly type = 'transformers-js' as const;
    async checkAvailability() { return { isAvailable: true }; }
    async init() { return { isOk: true, data: undefined }; }
    async start() { if (hardware.failStart) throw hardware.failStart; }
    async stop() { /* no-op */ }
    async pause() { /* no-op */ }
    async resume() { /* no-op */ }
    async destroy() { /* no-op */ }
    async terminate() { /* no-op */ }
    updateOptions() { /* no-op */ }
    getLastHeartbeatTimestamp() { return Date.now(); }
    async transcribe(audio: Float32Array) {
        hardware.heard += 1;
        if (audio.some((v) => Math.abs(v - SIGNATURE[0]) < 1e-4)) hardware.heardSignature = true;
        if (hardware.failTranscribe) return { isOk: false, error: hardware.failTranscribe };
        return { isOk: true, data: WORDS };
    }
}

// Read-only account boundaries for the session page (as in pendingColdStartReturn.aht04): a signed-in, verified account.
const account = vi.hoisted(() => ({ user: { id: 'test-user' }, profile: { id: 'test-user', subscription_status: 'trial' } }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ session: { user: account.user }, user: account.user }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: account.profile, isVerified: true }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn(), getQueriesData: () => [] }) }));
vi.mock('@/hooks/useUsageLimit', () => ({ useUsageLimit: () => ({ data: { can_start: true, subscription_status: 'free' } }) }));
vi.mock('@/hooks/useStreak', () => ({ useStreak: () => ({ updateStreak: vi.fn(() => ({ currentStreak: 1, isNewDay: false })) }) }));
vi.mock('@/hooks/useUserFillerWords', () => ({ useUserFillerWords: () => ({ userFillerWords: [] }) }));
vi.mock('@/providers/useTranscriptionContext', () => ({ useTranscriptionContext: () => ({ runtimeState: useSessionStore((s) => s.runtimeState) }) }));
vi.mock('@/hooks/useSpeechRecognition', () => ({ useSpeechRecognition: () => ({
    transcript: { transcript: '', partial: '', total_words: 0, duration: 0, accuracy: 100 }, chunks: [], fillerData: {},
    isReady: false, modelLoadingProgress: null, mode: 'private', pauseMetrics: null, micLevel: 0, hasSpeechActivity: false,
}) }));
vi.mock('@/services/transcription/runtimeCandidateTakeGate', () => ({
    evaluateRuntimeCandidateTakeGate: () => ({ enabled: false, allowed: true }),
}));
/** The account lease: held by this take. Its own requests carry a lease id only and are covered by its suites. */
const lease = vi.hoisted(() => ({ id: 'bd63af39-0717-476e-9796-326154d822af' }));
vi.mock('../recordingLease', () => ({
    acquireTakeLease: vi.fn(async () => ({ action: 'start', tookOver: false })),
    confirmTakeLease: vi.fn(async () => 'held'),
    startLeaseHeartbeat: vi.fn(),
    releaseTakeLease: vi.fn(async () => undefined),
    currentTakeLeaseId: () => lease.id,
}));

type Store = typeof import('@/stores/useSessionStore').useSessionStore;
let useSessionStore: Store;

// ---------------------------------------------------------------------------------------------------------------------
// The network boundary.
// ---------------------------------------------------------------------------------------------------------------------
type Sent = { via: string; method: string; url: string; headers: Record<string, string>; body: string | null; binary: string | null };
const sent: Sent[] = [];
const analytics: Array<{ event: string; properties: string }> = [];
const server = { sessions: [] as Array<Record<string, unknown>>, privacy: null as Record<string, unknown> | null };

const describeBinary = (body: unknown): string | null => {
    if (body == null || typeof body === 'string') return null;
    if (body instanceof URLSearchParams) return null;
    return Object.prototype.toString.call(body);
};
const bodyText = (body: unknown): string | null =>
    body == null ? null : typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : null;

/** The in-memory Supabase: answers the save, the Focus save and reads the way PostgREST and the Edge do. */
function answer(method: string, url: URL, body: string | null, accept: string): Response {
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    const args = body ? JSON.parse(body) as Record<string, unknown> : {};
    const rpc = url.pathname.match(/\/rest\/v1\/rpc\/([a-z0-9_]+)$/)?.[1];
    if (rpc === 'create_session_and_update_usage') {
        const row = { ...(args.p_session_data as Record<string, unknown>), id: `0000000${server.sessions.length + 1}-0000-4000-8000-000000000000`,
            engine_type: args.p_engine_type, status: 'active', idempotency_key: args.p_idempotency_key };
        server.sessions.push(row);
        return json({ new_session: row });
    }
    if (rpc === 'complete_session_v2') {
        const row = server.sessions.find((r) => r.id === args.p_session_id);
        if (!row) return json({ code: 'P0002', message: 'no such session' }, 400);
        const transcript = typeof args.p_final_transcript === 'string' && args.p_final_transcript.trim() ? args.p_final_transcript : null;
        Object.assign(row, { status: args.p_status, transcript });
        return json({ success: true, session_saved: true, final_status: args.p_status,
            transcript_outcome: transcript ? 'retained' : 'not_provided', transcript_state: transcript ? 'available' : 'not_captured',
            transcript_retained: Boolean(transcript) });
    }
    if (rpc === 'heartbeat_session') return json({ success: true });
    if (rpc === 'get_progress_obligations') return json([]);
    if (rpc === 'objective_start_session_v1') return json('0b1ec71e-0000-4000-8000-000000000001');
    if (rpc === 'objective_finalize_evidence_v1') return json(3);
    if (rpc === 'record_progress_evaluation' || rpc === 'record_progress_recommendation') return json('9e0a11ad-0000-4000-8000-000000000001');
    if (rpc) return json(null);
    if (url.pathname.endsWith('/functions/v1/get-ai-suggestions')) return new Response(null, { status: 204 });
    if (url.pathname.endsWith('/functions/v1/objective-register-source')) return json({ registered: true });
    if (url.pathname.includes('/functions/v1/')) return json({});
    if (url.pathname.endsWith('/auth/v1/user')) return json({ id: 'test-user', aud: 'authenticated', role: 'authenticated' });
    if (url.pathname.endsWith('/rest/v1/objective_brief_point')) {
        return json(FOCUS_POINTS.map((label, i) => ({ id: `9f0c1a2b-0000-4000-8000-00000000c00${i}`, label, cue: null, sort_order: i })));
    }
    if (url.pathname.endsWith('/rest/v1/practice_privacy_choices')) {
        const rows = server.privacy ? [server.privacy] : [];
        return accept.includes('vnd.pgrst.object') ? (rows.length ? json(rows[0]) : json({ code: 'PGRST116' }, 406)) : json(rows);
    }
    if (method === 'GET' && accept.includes('vnd.pgrst.object')) return json({ code: 'PGRST116' }, 406);
    return json([]);
}

async function recordedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = input instanceof Request ? input : null;
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers ?? request?.headers).entries());
    let body: unknown = init?.body;
    if (body === undefined && request && method !== 'GET' && method !== 'HEAD') body = await request.clone().text();
    sent.push({ via: 'fetch', method, url: url.href, headers, body: bodyText(body), binary: describeBinary(body) });
    return answer(method, url, bodyText(body), headers.accept ?? '');
}

/** A key or sign-in as the server signs it: readable claims and a signature (here a stand-in of the same length). */
const signedAs = (claims: object) => `${[{ alg: 'HS256', typ: 'JWT' }, claims].map((x) => Buffer.from(JSON.stringify(x)).toString('base64url')).join('.')}.${'s'.repeat(43)}`;
const PUBLIC_KEY = signedAs({ iss: 'supabase', ref: 'test', role: 'anon', iat: 1, exp: 2 });
const SIGN_IN = { iss: 'https://test.supabase.co/auth/v1', sub: '9f0c1a2b-0000-4000-8000-0000000000d1', aud: 'authenticated', role: 'authenticated', email: 'r8@example.test',
    phone: '', aal: 'aal1', amr: [{ method: 'password', timestamp: 1 }], app_metadata: { provider: 'email', providers: ['email'], canary: true },
    user_metadata: { email: 'r8@example.test', email_verified: true, phone_verified: false }, iat: 1, exp: 2 };
/** A real Supabase browser session for the signed-in owner, as supabase-js keeps it. */
function seedSignedInSession() {
    localStorage.setItem('sb-test-auth-token', JSON.stringify({
        access_token: signedAs(SIGN_IN), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: 'r8-refresh-token', user: { id: 'test-user', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} },
    }));
}

// ---------------------------------------------------------------------------------------------------------------------
// What counts as audio, and as the transcript, in anything that leaves.
// ---------------------------------------------------------------------------------------------------------------------
const signatureFrame = (samples = 1600) => Float32Array.from({ length: samples }, (_v, i) => SIGNATURE[i % SIGNATURE.length]);
/** Base64 runs of the planted audio, as float32 and as 16-bit PCM, at each of the three byte alignments. */
const AUDIO_BASE64 = (() => {
    const float = new Uint8Array(signatureFrame(96).buffer);
    const pcm = new Uint8Array(Int16Array.from(signatureFrame(96), (v) => Math.round(v * 0x7fff)).buffer);
    const runs: string[] = [];
    for (const bytes of [float, pcm]) {
        for (const shift of [0, 1, 2]) runs.push(btoa(String.fromCharCode(...bytes.slice(shift, shift + 48))).slice(4, 28));
    }
    return runs;
})();
const AUDIO_TEXT = /RIFF|WAVEfmt|data:audio|audio\/(wav|wave|x-wav|webm|ogg|mpeg|mp4|pcm|l16)|inline_?data|input_audio/i;
/** The planted sample values as decimal text (how a float lands in JSON). */
const SAMPLE_DIGITS = ['0.31415', '0.27182', '0.16180', '0.14142'];

/** Every way a request could carry the planted audio. Content-free: says which rule, never the body. */
function audioFindings(): string[] {
    const findings: string[] = [];
    sent.forEach((request, index) => {
        const where = `${request.via} ${request.method} ${new URL(request.url).pathname}`;
        if (request.binary) findings.push(`${where}: binary body ${request.binary} (#${index})`);
        if (request.via !== 'fetch' && request.via !== 'xhr') findings.push(`${where}: a ${request.via} channel was opened (#${index})`);
        for (const text of [request.url, request.body ?? '', JSON.stringify(request.headers)]) {
            if (AUDIO_TEXT.test(text)) findings.push(`${where}: audio container or part (#${index})`);
            if (AUDIO_BASE64.some((run) => text.includes(run))) findings.push(`${where}: planted audio as base64 (#${index})`);
            if (SAMPLE_DIGITS.some((digits) => text.includes(digits))) findings.push(`${where}: planted sample values (#${index})`);
        }
        const runs = longNumberRuns(request.body);
        if (runs > 0) findings.push(`${where}: ${runs} run(s) of 32+ numbers (#${index})`);
    });
    analytics.forEach((event) => {
        if (AUDIO_TEXT.test(event.properties) || AUDIO_BASE64.some((run) => event.properties.includes(run))
            || SAMPLE_DIGITS.some((digits) => event.properties.includes(digits)) || longNumberRuns(event.properties) > 0) {
            findings.push(`analytics ${event.event}: audio-like content`);
        }
    });
    return findings;
}
function longNumberRuns(text: string | null): number {
    if (!text) return 0;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return 0; }
    let runs = 0;
    const walk = (value: unknown) => {
        if (Array.isArray(value)) {
            if (value.length >= 32 && value.every((v) => typeof v === 'number')) runs += 1;
            value.forEach(walk);
        } else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(parsed);
    return runs;
}
/** Where the planted words went, as `channel path key` labels. */
function transcriptEgress(): string[] {
    const marker = /marmalade|lighthouse/i;
    const places: string[] = [];
    sent.forEach((request) => {
        const path = new URL(request.url).pathname.replace(/^.*\/(rest|functions|auth)\/v1\//, '$1/');
        if (marker.test(request.url)) places.push(`${path} url`);
        if (!request.body || !marker.test(request.body)) return;
        let parsed: unknown = null;
        try { parsed = JSON.parse(request.body); } catch { places.push(`${path} body`); return; }
        const keys = parsed && typeof parsed === 'object' ? Object.entries(parsed as Record<string, unknown>)
            .filter(([, v]) => marker.test(JSON.stringify(v))).map(([k]) => k) : [];
        places.push(...(keys.length ? keys.map((k) => `${path} ${k}`) : [`${path} body`]));
    });
    analytics.forEach((event) => { if (marker.test(event.properties)) places.push(`analytics ${event.event}`); });
    return places;
}
/**
 * The live browser proof's own judge, run over what this app code really sends. It keeps that proof's closed list honest
 * (a new field or call fails here, not in the one live run), and the same requests with something added are its controls.
 */
/** Every id this app code creates, kept as the live recorder keeps them; and the page says it is Chromium, as the live one does. */
const ids = new Set<string>(['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', lease.id]); // the ids two fixtures here are written with
const createId = crypto.randomUUID.bind(crypto);
crypto.randomUUID = () => { const id = createId(); ids.add(id); return id; };
Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0' });
/** An id as the analytics library makes it, from numbers this run drew. */
const libraryId = (): string => {
    const [a, b, c] = [1, 2, 3].map((n) => n * 1_000_003), count = a! * 1024 + (b! & 1023);
    ids.add(`w:${a}`); ids.add(`w:${c}`);
    const hex = [[Date.now(), 12], [0x7000 + Math.floor(count / 2 ** 30), 4], [0x80000000 + (count % 2 ** 30), 8], [c!, 8]].map(([n, width]) => n!.toString(16).padStart(width!, '0')).join('');
    return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
};
const AT: Boundary = { ...SERVED, supabase: 'https://test.supabase.co', agent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0', key: PUBLIC_KEY, analyticsKey: 'phc_test', errorsKey: 'a'.repeat(32), sessions: new Set([signedAs(SIGN_IN)]),
    release: 'c'.repeat(40), files: new Set(['/favicon.ico', '/assets/main-a1b2c3d4.js']), ids };
const AT_TIME = '2026-12-19T20:00:00.123456+00:00';
/** The comparison group the server gives an Open Mic take. */
const GROUP = ((id) => `private|private_v2:${id}|${id}|clarity_v1|freeform`)(CANDIDATES[deployed.candidate as CandidateId].execution.localModelId);
const OWNER = '9f0c1a2b-0000-4000-8000-0000000000d1'; // the suite's short owner name, as the account id it stands for
const asOwner = (text: string) => text.split('test-user').join(OWNER);
const observed = (request: Sent): ObservedRequest => ({ method: request.method, url: asOwner(request.url), headers: request.headers,
    body: request.body === null ? null : Buffer.from(asOwner(request.body)) });
/** What posthog-js 1.298.1 adds to an event, as captured from the library itself. */
const TAKE = '00000001-0000-4000-8000-000000000000', PROJECT = '9f0c1a2b-0000-4000-8000-0000000000a1', BRIEF = '9f0c1a2b-0000-4000-8000-0000000000b1';
const FOCUS_TAKE = '0b1ec71e-0000-4000-8000-000000000001', OTHER = '9f0c1a2b-0000-4000-8000-0000000000d2';
const RECOMMENDATION = '0b1ec71e-0000-4000-8000-0000000000e1', ATTEMPT = '0b1ec71e-0000-4000-8000-0000000000e2';
/** Two other takes of the same account, and an id this page made for something else. */
const EARLIER = '00000009-0000-4000-8000-000000000000', UNRELATED = '00000008-0000-4000-8000-000000000000', PAGE_MADE = crypto.randomUUID();
/** The server's rows for the account, read by the live proof's own reader. `unreadable` names a table that answers with an error. */
const recordsOf = (takeId: string, unreadable = '') => ownedIdsOf({ from: (table) => ({ select: () => ({ eq: async (column, owner) => ({
    error: table === unreadable ? { code: 'x' } : null,
    data: column !== 'user_id' || owner !== OWNER ? [] : ({ sessions: [...server.sessions.map((row) => ({ status: 'completed', created_at: '1970-01-01T00:00:00Z', ...row })), { id: EARLIER, lease_id: OTHER, idempotency_key: OTHER, status: 'completed', created_at: '1969-12-31T00:00:02Z' },
        { id: UNRELATED, lease_id: OTHER, idempotency_key: OTHER, status: 'completed', created_at: '1969-12-31T00:00:01Z' }], objective_brief: [{ id: BRIEF, project_id: PROJECT }],
        objective_session: [{ id: FOCUS_TAKE, source_session_id: TAKE }], objective_brief_point: FOCUS_POINTS.map((_, i) => ({ id: `9f0c1a2b-0000-4000-8000-00000000c00${i}` })),
        progress_recommendations: [{ id: RECOMMENDATION, source_session_id: EARLIER }],
        progress_recommendation_attempts: [{ id: ATTEMPT, recommendation_id: RECOMMENDATION, next_comparable_session_id: TAKE }],
    } as Record<string, unknown>)[table] ?? [] }) }) }) }, OWNER, takeId);
const NONE = Object.fromEntries('take lease saveKey session focusTake project brief point recommendation attempt opened repeats'.split(' ').map((kind) => [kind, new Set<string>()])) as unknown as OwnedIds;
const SDK_ADDS = { token: 'phc_test', distinct_id: OWNER, $current_url: `${SERVED.app}/session?review=${TAKE}`, $pathname: '/session', $host: new URL(SERVED.app).host,
    $browser: 'Chrome', $os: 'Linux', $os_version: '', $raw_user_agent: AT.agent, $referrer: '$direct', $lib: 'web', $lib_version: '1.298.1', $time: 1797696658.801,
    $timezone: 'America/New_York', $active_feature_flags: ['private_stt_v4_enabled'], '$feature/private_stt_v4_enabled': true, $feature_flag_payloads: {} };
const analyticsRequest = (event: string, properties: string, sdk: object = {}): ObservedRequest => ({ method: 'POST', url: `${SERVED.analytics}/e/?ip=0&_=1797696658802&ver=1.298.1&compression=gzip-js`,
    body: Buffer.from(JSON.stringify([{ uuid: libraryId(), event, properties: { ...SDK_ADDS, ...sdk, ...JSON.parse(properties) }, timestamp: new Date(0).toISOString() }])) });
const batchOf = (all: ObservedRequest[]): ObservedRequest => ({ ...all[0]!, body: Buffer.from(JSON.stringify(all.flatMap((r) => JSON.parse(r.body!.toString()) as unknown[]))) });
const report = (type: string, item: Record<string, unknown>): ObservedRequest => ({ method: 'POST',
    url: `${SERVED.errors}${SERVED.errorsPath}?sentry_version=7&sentry_key=${'a'.repeat(32)}&sentry_client=sentry.javascript.react%2F10.27.0`,
    body: Buffer.from([{ sent_at: new Date(0).toISOString() }, { type }, item].map((line) => JSON.stringify(line)).join('\n')) });
const REPORT_SESSION = { sid: 'b'.repeat(32), init: true, started: new Date(0).toISOString(), timestamp: new Date(0).toISOString(), status: 'ok', errors: 0, attrs: { release: 'c'.repeat(40) } };
const judged = (request: ObservedRequest, scope: TakeScope) => judgeRequest(request, scope, AT);
const problems = (all: Judgement[]) => all.filter((j) => j.verdict !== 'ok').map((j) => `${j.verdict} ${j.stage} ${j.code} ${j.field ?? ''}`);
/** The headers Chromium 143 itself adds, read from its paused requests. */
const BROWSER = { Accept: '*/*', 'Accept-Language': 'en-US', Origin: SERVED.app, Referer: `${SERVED.app}/`, 'User-Agent': AT.agent,
    'sec-ch-ua': '"Chromium";v="143", "Not A(Brand";v="24"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Linux"' };
/** `request` with one thing changed in its JSON body. */
const altered = (request: ObservedRequest, change: (body: Record<string, unknown>) => void): ObservedRequest => {
    const body = JSON.parse((request.body as Buffer).toString()) as Record<string, unknown>;
    change(body);
    return { ...request, body: Buffer.from(JSON.stringify(body)) };
};
const coachingRequests = () => sent.filter((r) => new URL(r.url).pathname.endsWith('/functions/v1/get-ai-suggestions'));

// ---------------------------------------------------------------------------------------------------------------------
// The session page, as SessionPage wires it.
// ---------------------------------------------------------------------------------------------------------------------
// The suite clock is fake and advances with real time in 20 ms ticks (tests/setup.ts). Drive it in the same 20 ms steps
// instead of sleeping, so the app sees the same clock and timers while the file does not spend real minutes waiting.
const TICK_MS = 20;
const settle = async (turns = 12) => {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(TICK_MS);
    }
};
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

async function mountSessionPage() {
    const { useSessionLifecycle } = await import('@/hooks/useSessionLifecycle');
    const { MicCard } = await import('@/components/session/MicCard');
    const handler: { startStop: () => Promise<void> } = { startStop: async () => undefined };
    const Page = () => {
        const lifecycle = useSessionLifecycle();
        handler.startStop = () => lifecycle.handleStartStop();
        const starting = useSessionStore((st) => st.startupWaitStartedAt !== null && !st.captureLive);
        return React.createElement(MicCard, {
            onStart: () => { void lifecycle.handleStartStop(); }, starting,
            privateModelStatus: lifecycle.privateModelStatus, disabled: lifecycle.isButtonDisabled,
        });
    };
    const view = render(React.createElement(Page));
    await act(async () => { await settle(30); });
    const primary = () => view.container.querySelector('button[data-testid^="mic-"]') as HTMLButtonElement;
    return {
        view, primary,
        press: async () => { await act(async () => { primary().click(); await settle(60); }); },
        stop: async () => { await act(async () => { await handler.startStop(); await settle(60); }); },
    };
}

/** The person speaks: the microphone delivers the planted audio to whoever listens, for `seconds`. */
async function speak(seconds: number) {
    for (let i = 0; i < seconds * 10; i += 1) {
        for (const listener of [...hardware.listeners]) listener(signatureFrame());
        if (i % 5 === 4) await wait(260);
    }
    await wait(300);
}

type Consent = 'unset' | 'off' | 'save only' | 'save and coaching';
const CONSENTS: Consent[] = ['unset', 'off', 'save only', 'save and coaching'];
const PRODUCTS = ['Open Mic', 'Focus'] as const;

describe('R8 (#2172): Private never sends audio, and the transcript leaves only through the save the owner turned on', () => {
    let controller: import('../SpeechRuntimeController').SpeechRuntimeController;

    beforeEach(async () => {
        sent.length = 0; analytics.length = 0; server.sessions.length = 0; server.privacy = null;
        Object.assign(hardware, { opened: 0, heard: 0, heardSignature: false, failStart: null, failTranscribe: null });
        hardware.listeners.clear();
        localStorage.clear();
        seedSignedInSession();
        // The project the real client talks to (the suite's own test values), and the mic-start readiness check switched on.
        vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', PUBLIC_KEY);
        vi.stubEnv('VITE_COACHING_MODEL_READINESS_ENABLED', 'true');
        vi.stubGlobal('fetch', vi.fn(recordedFetch));
        vi.stubGlobal('WebSocket', vi.fn(function (this: unknown, url: string) {
            sent.push({ via: 'websocket', method: 'OPEN', url: String(url), headers: {}, body: null, binary: null });
            throw new Error('no sockets in this test');
        }));
        Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: vi.fn((url: string, data?: unknown) => {
            sent.push({ via: 'beacon', method: 'POST', url: new URL(url, location.href).href, headers: {}, body: bodyText(data), binary: describeBinary(data) });
            return true;
        }) });
        const XHR = globalThis.XMLHttpRequest;
        const open = XHR.prototype.open;
        vi.spyOn(XHR.prototype, 'open').mockImplementation(function (this: XMLHttpRequest & { __r8?: Sent }, method: string, url: string | URL) {
            this.__r8 = { via: 'xhr', method, url: new URL(String(url), location.href).href, headers: {}, body: null, binary: null };
            return open.call(this, method, url, true);
        });
        vi.spyOn(XHR.prototype, 'send').mockImplementation(function (this: XMLHttpRequest & { __r8?: Sent }, data?: Document | XMLHttpRequestBodyInit | null) {
            sent.push({ ...(this.__r8 as Sent), body: bodyText(data), binary: describeBinary(data) });
        });

        vi.resetModules();
        const posthog = (await import('posthog-js')).default;
        vi.spyOn(posthog, 'capture').mockImplementation(((event: string, properties?: Record<string, unknown>) => {
            analytics.push({ event, properties: JSON.stringify(properties ?? {}) });
            return undefined;
        }) as typeof posthog.capture);
        (await import('@/services/AnalyticsBuffer')).analyticsBuffer.flush();
        const { sttRegistry } = await import('../transcription/STTRegistry');
        sttRegistry.register('transformers-js', () => new SyntheticRecognizer() as never);
        sttRegistry.register('private', () => new SyntheticRecognizer() as never);
        useSessionStore = (await import('@/stores/useSessionStore')).useSessionStore;
        (await import('../recordingIntent')).__resetRecordingIntentForTests();
        controller = (await import('../SpeechRuntimeController')).speechRuntimeController;
        const priv = controller as unknown as Record<string, unknown>;
        priv.state = 'IDLE';
        priv.service = null;
        priv.isEngineReady = false;
        priv.recordingStartedUnresolved = false;
        priv.pendingAttributionRetry = null;
        priv.pendingFullSaveRetry = null;
        useSessionStore.getState().resetSession();
        useSessionStore.getState().setRuntimeState('IDLE');
        useSessionStore.setState({ sttMode: null });
        document.documentElement.removeAttribute('data-model-status');
    });
    afterEach(async () => {
        // This test's client stops its own background token refresh, so nothing from it reaches the next test's recorder.
        await (await import('@/lib/supabaseClient')).getSupabaseClient().auth.stopAutoRefresh();
        vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    });

    async function setConsent(consent: Consent) {
        const privacy = await import('../../../tests/test-utils/practicePrivacy');
        if (consent === 'unset') {
            // The server has answered "no recorded choice". An unread choice is a different state, and refuses the Start.
            privacy.resetPracticePrivacyForTests();
            (await import('../practicePrivacy')).usePracticePrivacyStore.setState({ ownerId: 'test-user', status: 'unknown' });
            return;
        }
        const transcriptSave = consent !== 'off';
        const aiCoaching = consent === 'save and coaching';
        privacy.grantPracticePrivacy({ transcriptSave, aiCoaching, ownerId: 'test-user', revision: 4 });
        server.privacy = { transcript_save: transcriptSave, ai_coaching: aiCoaching, consent_version: 1, choice_revision: 4 };
    }
    function setProduct(product: typeof PRODUCTS[number]) {
        useSessionStore.getState().setActiveObjectiveBrief(product === 'Focus' ? {
            projectId: '9f0c1a2b-0000-4000-8000-0000000000a1', briefId: '9f0c1a2b-0000-4000-8000-0000000000b1',
            points: FOCUS_POINTS, topic: 'A better weekly team handoff',
        } : null);
    }

    /** Start, speak past the five-second minimum, Stop. Returns the controller state after Stop. */
    async function recordTake(page: Awaited<ReturnType<typeof mountSessionPage>>) {
        await page.press();
        expect(controller.getState(), 'recording').toBe('RECORDING');
        await speak(3);
        const liveStart = useSessionStore.getState().startTime as number;
        useSessionStore.getState().setStartTime(liveStart - 6_000);
        await page.stop();
        return controller.getState();
    }

    /** The judge is not vacuous: each thing that must never leave is refused, and an unread body is never a pass. */
    function expectControls(requests: ObservedRequest[], scope: TakeScope, label: string) {
        const create = requests.find((r) => r.url.endsWith('/rpc/create_session_and_update_usage'))!;
        const complete = requests.find((r) => r.url.endsWith('/rpc/complete_session_v2'));
        const verdictOf = (r: ObservedRequest, as = scope) => { const j = judged(r, as); return `${j.verdict}: ${j.code}`; };
        const spoken = WORDS.split(' ').slice(2, 9).join(' '), coded = Buffer.from(WORDS).toString('base64url');
        const inData = (value: unknown) => altered(create, (b) => { (b.p_session_data as Record<string, unknown>).title = value; });
        const get = (url: string): ObservedRequest => ({ method: 'GET', url, body: null });
        const to = (url: string, request = create): ObservedRequest => ({ ...request, url });
        const typedIn = complete && altered(complete, (b) => { b.p_final_transcript = 'Hi.'; });
        const alignedRead = (owner: string, session: string, extraColumn = '') => get(`${AT.supabase}/rest/v1/session_progress_evaluations?${new URLSearchParams({
            select: 'session_id,user_id,eligible,cohort_key,duration_seconds,word_count,filler_count,wpm,previous_comparable_session_id,baseline_session_id' + extraColumn,
            user_id: `eq.${owner}`, session_id: `eq.${session}`, formula_version: 'eq.clarity_v1',
        })}`);
        const fillerRead = (owner: string, takes: string, columns = 'id,filler_counts') => get(`${AT.supabase}/rest/v1/sessions?${new URLSearchParams({ select: columns, user_id: `eq.${owner}`, id: takes })}`);
        const historyRead = (owner: string, takes: string) => fillerRead(owner, `in.(${takes})`, 'id,user_id,created_at,status,product,pause_metrics,filler_counts');
        const METHOD = 'id,filler_counts,pause_metrics,duration';
        const countedReads: Array<[string, ObservedRequest, string]> = [
            ['one take\'s counted words, for this account', fillerRead(OWNER, `eq.${TAKE}`), 'ok: ok'],
            ['the newest take before this one (the Session page card)', fillerRead(OWNER, `eq.${EARLIER}`), 'ok: ok'],
            ['the two takes of the recorded repeat, for this account', fillerRead(OWNER, `in.(${EARLIER},${TAKE})`), 'ok: ok'],
            ['an OWNED but unrelated take by itself', fillerRead(OWNER, `eq.${UNRELATED}`), 'unproven: address_field'],
            ['this take paired with an OWNED but unrelated take', fillerRead(OWNER, `in.(${TAKE},${UNRELATED})`), 'unproven: address_field'],
            ['the earlier take paired with an OWNED but unrelated take', fillerRead(OWNER, `in.(${EARLIER},${UNRELATED})`), 'unproven: address_field'],
            ['the recorded repeat, turned round', fillerRead(OWNER, `in.(${TAKE},${EARLIER})`), 'unproven: address_field'],
            ['counted words of the visible history, for this account', historyRead(OWNER, `${EARLIER},${TAKE}`), 'ok: ok'],
            ['another account as the owner', fillerRead(OTHER, `eq.${TAKE}`), 'unproven: address_field'],
            ['a KNOWN id of this account that is not its owner id, as the owner', fillerRead(EARLIER, `eq.${TAKE}`), 'unproven: address_field'],
            ['a KNOWN record of another kind (a brief) as the take', fillerRead(OWNER, `eq.${BRIEF}`), 'unproven: address_field'],
            ['a KNOWN record of another kind (a brief) in the pair', fillerRead(OWNER, `in.(${TAKE},${BRIEF})`), 'unproven: address_field'],
            ['the account id itself as the take', fillerRead(OWNER, `eq.${OWNER}`), 'unproven: address_field'],
            ['an unknown take in the pair', fillerRead(OWNER, `in.(${TAKE},${crypto.randomUUID()})`), 'unproven: address_field'],
            ['the same take twice', fillerRead(OWNER, `in.(${TAKE},${TAKE})`), 'unproven: address_field'],
            ['one take in the pair read', fillerRead(OWNER, `in.(${TAKE})`), 'unproven: address_field'],
            ['three takes in the pair read', fillerRead(OWNER, `in.(${TAKE},${EARLIER},${TAKE})`), 'unproven: address_field'],
            ['no owner named', get(`${AT.supabase}/rest/v1/sessions?${new URLSearchParams({ select: 'id,filler_counts', id: `eq.${TAKE}` })}`), 'unproven: address_field'],
            ['the transcript beside the counted words', fillerRead(OWNER, `eq.${TAKE}`, 'id,filler_counts,transcript'), 'unproven: address_field'],
            ['every column', fillerRead(OWNER, `eq.${TAKE}`, '*'), 'unproven: address_field'],
            // #1818: the recorded repeat with how each take was counted: the same two takes only.
            ['the recorded repeat with its measurements', fillerRead(OWNER, `in.(${EARLIER},${TAKE})`, METHOD), 'ok: ok'],
            ['one take with its measurements', fillerRead(OWNER, `eq.${TAKE}`, METHOD), 'unproven: address_field'],
            ['the recorded repeat with its measurements, turned round', fillerRead(OWNER, `in.(${TAKE},${EARLIER})`, METHOD), 'unproven: address_field'],
            ['an OWNED but unrelated pair with its measurements', fillerRead(OWNER, `in.(${EARLIER},${UNRELATED})`, METHOD), 'unproven: address_field'],
            ['another account\'s repeat with its measurements', fillerRead(OTHER, `in.(${EARLIER},${TAKE})`, METHOD), 'unproven: address_field'],
            ['the transcript beside the measurements', fillerRead(OWNER, `in.(${EARLIER},${TAKE})`, `${METHOD},transcript`), 'unproven: address_field'],
            ['history counted words with a brief as a take', historyRead(OWNER, `${TAKE},${BRIEF}`), 'unproven: address_field'],
        ];
        const controls: Array<[string, ObservedRequest, string]> = [
            ...countedReads,
            ['the aligned delivery history read for this owner', alignedRead(OWNER, TAKE), 'ok: ok'],
            ['aligned history read with a different owner', alignedRead(OTHER, TAKE), 'unproven: address_field'],
            ['aligned history read with a different session', alignedRead(OWNER, OTHER), 'unproven: address_field'],
            ['aligned history read with an added transcript column', alignedRead(OWNER, TAKE, ',transcript'), 'unproven: address_field'],
            // #1818: a finished save may carry one of the listed constants (1 only from a draft kept across an update); nothing else, and never in a checkpoint.
            ...(complete ? [...([1, 2, 3, 4, 5] as const).map((mark) => [mark, verdictOf(complete)] as const), [6, 'unproven: wrong_type'], [0, 'unproven: wrong_type'], [2.5, 'unproven: wrong_type'], ['2', 'unproven: wrong_type'], [true, 'unproven: wrong_type'], [null, 'unproven: wrong_type']] as const : [])
                .map(([mark, verdict]): [string, ObservedRequest, string] => [`the filler-pass mark ${JSON.stringify(mark)} in a save`,
                    altered(complete!, (b) => { b.p_pause_metrics = { totalPauses: 2, fillerPass: mark }; }), verdict]),
            ...(complete ? [['an unlisted name beside the mark', altered(complete, (b) => { b.p_pause_metrics = { fillerPass: 2, fillerPassNote: 1 }; }), 'unproven: unknown_field'] as [string, ObservedRequest, string]] : []),
            ['words in another field', inData(`Session ${spoken}`), 'violation: spoken_words'],
            ['words as a field name', altered(create, (b) => { b[spoken] = 1; }), 'violation: spoken_words'],
            ['the transcript field name, elsewhere in a listed call', altered(create, (b) => { (b.p_session_data as Record<string, unknown>).p_final_transcript = spoken; }), 'violation: spoken_words'],
            ['the transcript field name, at another server', { method: 'POST', url: 'https://example.test/rest/v1/rpc/complete_session_v2', body: Buffer.from(JSON.stringify({ p_final_transcript: spoken })) }, 'violation: spoken_words'],
            ['words in the address', to(`${create.url}?note=${encodeURIComponent(spoken)}`), 'violation: spoken_words_in_address_or_header'],
            ['words in a header', { ...create, headers: { 'x-note': spoken } }, 'violation: spoken_words_in_address_or_header'],
            ['words in a header name', { ...create, headers: { [`x-${spoken.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`]: '1' } }, 'violation: spoken_words_in_address_or_header'],
            ['words split over header names and values', { ...create, headers: Object.fromEntries(spoken.split(' ').map((w, i, all) => [w, all[i + 1] ?? '']).filter((_, i) => i % 2 === 0)) }, 'violation: spoken_words_in_address_or_header'],
            // Encoded, or too few to look like speech: only a listed header with its own shape is ever sent.
            ...([['x-debug-transcript', coded], ['x-debug-transcript', 'plan moves to tuesday'], ['X-Marmalade', '1'], ['accept', `${coded}/json`], ['referer', `${SERVED.app}/${coded}`], ['cookie', `note=${coded}`],
                ['cookie', `ph_phc_test_posthog=${encodeURIComponent(JSON.stringify({ distinct_id: OWNER, note: coded }))}`], ['user-agent', coded], ['authorization', `Bearer ${coded}`],
                ['authorization', `Bearer ${signedAs({ ...SIGN_IN, note: coded })}`], ['authorization', `Bearer ${signedAs(SIGN_IN).slice(0, -43)}${coded}`], ['apikey', coded],
                // Well formed, and not this run's: another key, another account's sign-in, a sign-in where the key belongs.
                ['apikey', `sb_publishable_${'k'.repeat(31)}`], ['apikey', signedAs(SIGN_IN)], ['authorization', `Bearer ${signedAs({ ...SIGN_IN, sub: '9f0c1a2b-0000-4000-8000-0000000000d2' })}`],
                ['if-none-match', `"${coded}"`], ['priority', coded]] as const)
                .map(([name, value]): [string, ObservedRequest, string] => [`unlisted content in ${name}`, name === 'cookie' ? { ...get(`${SERVED.app}/favicon.ico`), headers: { [name]: value } } : { ...create, headers: { ...create.headers, [name]: value } }, 'unproven: header']),
            ['the app\'s server headers, at another place', { ...analyticsRequest('account_identified', '{}'), headers: { apikey: PUBLIC_KEY } }, 'unproven: header'],
            ['a permission check asking for an unlisted header', { method: 'OPTIONS', url: create.url, body: null, headers: { 'Access-Control-Request-Headers': 'apikey,x-debug-transcript' } }, 'unproven: header'],
            // What a real Chromium states for a call to the server, a page file with the analytics cookie, and a permission check.
            ['the browser\'s own headers on a call', { ...create, headers: { ...create.headers, ...BROWSER } }, 'ok: ok'],
            ['the browser\'s own headers on a page', { ...get(`${SERVED.app}/session`), headers: { ...BROWSER, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
                'Upgrade-Insecure-Requests': '1', Cookie: `ph_phc_test_posthog=${encodeURIComponent(JSON.stringify({ distinct_id: OWNER, $sesid: [1797703459376, libraryId(), 1797703459375], $initial_person_info: { r: '$direct', u: `${SERVED.app}/session?review=${TAKE}` } }))}` } }, 'ok: ok'],
            ['the browser\'s own headers on a permission check', { method: 'OPTIONS', url: create.url, body: null, headers: { ...BROWSER, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'apikey,authorization,content-profile,content-type,x-client-info,x-speaksharp-app-instance', 'Sec-Fetch-Mode': 'cors' } }, 'ok: ok'],
            ['audio in a header', { ...create, headers: { 'x-note': `data:audio/wav;base64,${'A'.repeat(5_000)}` } }, 'violation: audio'],
            ['audio in the address', to(`${create.url}?note=${'A'.repeat(5_000)}`), 'violation: audio'],
            ['words in analytics', analyticsRequest('account_identified', '{}', { $current_url: spoken }), 'violation: spoken_words'],
            ['a sample run', altered(create, (b) => { b.frame = [...signatureFrame(64)]; }), 'violation: audio'],
            ['a sound file', { ...create, body: Buffer.from('RIFF0000WAVEfmt ') }, 'violation: audio'],
            ['words in an error report', report('event', { exception: { values: [{ type: 'Error', value: `failed: ${spoken}` }] } }), 'violation: spoken_words'],
            ['an error report without them', report('event', { exception: { values: [{ type: 'Error', value: 'failed to fetch' }] } }), 'unproven: error_event'],
            ['an error-reporting session', report('session', REPORT_SESSION), 'ok: ok'],
            ['an unlisted error-reporting item', report('replay_event', {}), 'unproven: report_shape'],
            ['an unread body', { ...create, body: 'unreadable' }, 'unproven: body_unreadable'],
            ['an unknown field', altered(create, (b) => { b.p_note = 1; }), 'unproven: unknown_field'],
            ['an unknown call', to(create.url.replace('create_session_and_update_usage', 'not_listed')), 'unproven: address'],
            ['a lookalike analytics host', to('https://eu.posthog.com/e/', analyticsRequest('account_identified', '{}')), 'unproven: address'],
            ['an unlisted analytics path', get(`${SERVED.analyticsFiles}/static/recorder.js?v=1.298.1`), 'unproven: address'],
            ['an analytics field of the wrong kind', analyticsRequest('account_identified', '{}', { $os: 'free text' }), 'unproven: wrong_type'],
            // Speech cut into pieces, each in a field a code or model name may fill, is no code: not whole, and not across a batch.
            ...([['speech', coded.match(/.{1,96}/g)!], ['audio', Buffer.from(Array.from({ length: 12_000 }, (_, i) => (i * 197 + (i >> 3)) % 251)).toString('base64').match(/.{1,60}/g)!]] as const)
                .map(([what, pieces]): [string, ObservedRequest, string] => [`${what} in pieces, as model names`, batchOf(pieces.map((model) => analyticsRequest('private_setup_succeeded', JSON.stringify({ model })))), 'unproven: not_this_apps_value']),
            // Short, well formed, and not what this app or this run put there.
            ...([['private_setup_succeeded', 'model', 'plan-moves'], ['private_error', 'error_code', 'tuesday'], ['private_setup_succeeded', 'release_sha', 'd'.repeat(40)], ['account_identified', 'journey_id', OWNER],
                ['account_identified', 'candidate_id', 'v2:tiny.en'], ['recording_start_failed', 'error_name', 'plan-moves'], ['session_saved', 'comparison_nonce', 'plan-moves'], ['journey_step', 'from_route', '/plan/moves']] as const)
                .map(([event, field, value]): [string, ObservedRequest, string] => [`${field} of another app or run`, analyticsRequest(event, JSON.stringify({ [field]: value })), 'unproven: not_this_apps_value']),
            ...([['$active_feature_flags', ['plan_moves']], ['$feature_flag', 'plan_moves'],
                // Named in the app's code and never asked for: a label on its own events, and a switch nothing uses.
                ['$active_feature_flags', ['private_stt_v4_enabled', 'session_live_coaching_score']], ['$feature_flag', 'executive_rehearsal_enabled'], ['distinct_id', '9f0c1a2b-0000-4000-8000-0000000000d2'], ['$device_id', OWNER], ['$session_id', libraryId().replace(/.$/, (last) => (last === '0' ? '1' : '0'))],
                ['$insert_id', 'planmovestuesday'], ['$feature_flag_request_id', OWNER], ['$recording_status', 'tuesday']] as const)
                .map(([field, value]): [string, ObservedRequest, string] => [`${field} of another app, person or run`, analyticsRequest('account_identified', '{}', { [field]: value }), 'unproven: wrong_type']),
            ['a feature flag this release does not read', analyticsRequest('account_identified', '{}', { '$feature/plan_moves': true }), 'unproven: unknown_field'],
            ...(['p_engine_type', 'p_engine_version', 'p_model_name', 'p_device_type'] as const).map((field): [string, ObservedRequest, string] => [`${field}, not a value this app sends`, altered(create, (b) => { b[field] = 'plan-moves'; }), 'unproven: wrong_type']),
            ['a save for another account', altered(create, (b) => { (b.p_session_data as Record<string, unknown>).user_id = '9f0c1a2b-0000-4000-8000-0000000000d2'; }), 'unproven: wrong_type'],
            ...(complete ? (['p_status', 'p_reason'] as const).map((field): [string, ObservedRequest, string] => [`${field}, not a value this app sends`, altered(complete, (b) => { b[field] = 'plan-moves'; }), 'unproven: wrong_type']) : []),
            // Well formed, and even the page's own or another take's of this account: not this take's by the server's own row.
            ...requests.flatMap((r): Array<[string, ObservedRequest, string]> => {
                const path = new URL(r.url).pathname, named = r.method === 'POST' && r.body ? JSON.parse(String(r.body)) as Record<string, unknown> : {};
                return ['p_session_id', 'p_source_session_id', 'sessionId', 'p_idempotency_key', 'recordingKey', 'p_project_id', 'p_brief_id', 'leaseId'].filter((field) => typeof named[field] === 'string')
                    .flatMap((field) => (path.endsWith('/record_progress_evaluation') || path.endsWith('/record_progress_recommendation') ? [OTHER] : [OTHER, EARLIER, PAGE_MADE])
                        .map((id): [string, ObservedRequest, string] => [`${field} of another take in ${path}`, altered(r, (b) => { b[field] = id; }),
                            path.endsWith('/get-ai-suggestions') && !scope.coaching ? 'violation: coaching_without_the_choice' : 'unproven: wrong_type']));
            }),
            ['a lease of another take', altered(create, (b) => { (b.p_session_data as Record<string, unknown>).lease_id = PAGE_MADE; }), 'unproven: wrong_type'],
            ['a page about a record that is not this account\'s', get(`${SERVED.app}/progress/${OTHER}`), 'unproven: address'],
            ['the same, with the id written another way', get(`${SERVED.app}/session?review=${OTHER.replace('9', '%39')}`), 'unproven: address'],
            ['a read of a record that is not this account\'s', get(`${AT.supabase}/rest/v1/sessions?select=id&id=eq.${OTHER}`), 'unproven: address_field'],
            ['a Private event this build does not send', analyticsRequest('private_stt_v4_ready', '{}'), 'unproven: unknown_event'],
            ['an analytics field nobody listed', analyticsRequest('account_identified', '{}', { $note: 1 }), 'unproven: unknown_field'],
            ['analytics setup', { method: 'POST', url: `${SERVED.analytics}/flags/?v=2&config=true&ip=0&_=1797696611339&ver=1.298.1&compression=base64`,
                body: Buffer.from(`data=${encodeURIComponent(Buffer.from(JSON.stringify({ token: 'phc_test', distinct_id: OWNER, groups: {}, person_properties: {} })).toString('base64'))}`) }, 'ok: ok'],
            ['a page of the app', get(`${SERVED.app}/session?review=${TAKE}`), 'ok: ok'],
            ['an unlisted page field', get(`${SERVED.app}/session?note=hello`), 'unproven: address_field'],
            ['an unlisted page', get(`${SERVED.app}/hello-there`), 'unproven: address'],
            ...([
                ['a read the app sends', `select=created_at&user_id=eq.${OWNER}&or=(status.is.null,status.eq.completed)&order=created_at.asc&limit=1`, 'ok: ok'],
                ['its check for an earlier comparison group', `select=id,session_progress_evaluations!session_id!inner(cohort_key)&or=(created_at.lt.${AT_TIME},and(created_at.eq.${AT_TIME},id.lt.${TAKE}))`
                    + `&session_progress_evaluations.formula_version=eq.clarity_v1&session_progress_evaluations.eligible=eq.true&session_progress_evaluations.cohort_key=neq.${GROUP}&limit=1`, 'ok: ok'],
                ['free text in a filter', `select=id&status=eq.Hello there`, 'unproven: address_field'],
                ['words as column names', `select=dghlihbsyw4gaxm,id&id=eq.${OWNER}`, 'unproven: address_field'],
                ['known columns in an order of its own', `select=created_at,id&id=eq.${OWNER}`, 'unproven: address_field'],
                ['another page size', `select=*&user_id=eq.${OWNER}&order=created_at.desc&limit=73`, 'unproven: address_field'],
                ['a read of another table', `select=brief_id,id&id=eq.${OWNER}`, 'unproven: address_field'],
            ] as const).map(([name, query, wanted]): [string, ObservedRequest, string] => [name, get(`${AT.supabase}/rest/v1/sessions?${new URLSearchParams([...new URL(`x:?${query.replace(/\+/g, '%2B')}`).searchParams])}`), wanted]),
            ['a letter of a read spelled as a code', get(`${AT.supabase}/rest/v1/sessions?select=product&id=%65q.${OWNER}`), 'unproven: address_field'],
            ['a write to a read table', { method: 'PATCH', url: `${AT.supabase}/rest/v1/sessions?id=eq.${OWNER}`, body: Buffer.from('{}') }, 'unproven: method_or_body'],
            ['a permission check for a listed call', { method: 'OPTIONS', url: create.url, body: null }, 'ok: ok'],
            ['a permission check for anything else', { method: 'OPTIONS', url: `${AT.supabase}/rest/v1/rpc/not_listed`, body: null }, 'unproven: address'],
            ['a socket', get('wss://test.supabase.co/realtime/v1/websocket'), 'unproven: websocket'],
            ['coaching without the choice', { method: 'POST', url: 'https://test.supabase.co/functions/v1/get-ai-suggestions',
                body: Buffer.from(JSON.stringify({ sessionId: TAKE, accepted_coaching_versions: ['gemini_coaching_v1'] })) },
            scope.coaching ? 'ok: ok' : 'violation: coaching_without_the_choice'],
            ['a Focus point nobody typed', { method: 'POST', url: `${AT.supabase}/rest/v1/rpc/issue_objective_project_v1`, body: Buffer.from('{"p_title":"Not typed"}') },
                scope.focus ? 'unproven: wrong_type' : 'unproven: focus_outside_a_focus_take'],
        ];
        // Nothing from a request is ever repeated in a finding, not even an unknown field's or event's name.
        expect(verdictOf(analyticsRequest('conversion_cta_viewed', JSON.stringify({ source: 'nav_upgrade', route: '/session' }))), `${label}: the app's own page path`).toBe('ok: ok');
        const told = [...controls.map(([, r]) => judged(r, scope)), judged(analyticsRequest('Marmalade_Event', '{}'), scope), judged(analyticsRequest('account_identified', '{"Marmalade_Field":1}'), scope)];
        expect(JSON.stringify(told), `${label}: findings hold only this list's own names`).not.toMatch(/marmalade|p_note|not_listed|example|hello/i);
        // The server's row alone is not enough either: the lease and the save key must also be ones this run's page made.
        for (const id of [lease.id, String((JSON.parse(String(create.body)) as { p_idempotency_key: string }).p_idempotency_key)]) {
            ids.delete(id);
            expect(verdictOf(create), `${label}: a lease or save key this page did not make`).toBe('unproven: wrong_type');
            ids.add(id);
        }
        for (const [name, request, expected] of controls) expect(verdictOf(request), `${label}: ${name}`).toBe(expected);
        expect(verdictOf(create, { ...scope, heard: [] }), `${label}: no known words, no pass`).toBe('unproven: nothing_heard');
        // A take whose words were not to be saved: they may not turn up in a later save, alone or next to that save's own words.
        if (complete && scope.saving) for (const text of [SAID_BEFORE, `${WORDS} ${SAID_BEFORE}`]) {
            const later = altered(complete, (b) => { b.p_final_transcript = text; });
            expect(verdictOf(later), `${label}: an earlier take's words in this take's save`).toBe('violation: earlier_take_words');
            expect(verdictOf(later, { ...scope, heard: [WORDS, SAID_BEFORE] }), `${label}: also when the page showed them again`).toBe('violation: earlier_take_words');
        }
        if (typedIn) expect(verdictOf(typedIn, { ...scope, saving: false, coaching: false }), `${label}: any text while saving is off`).toBe('violation: transcript_while_saving_off');
        // Where words are allowed, sound still is not: the saved transcript, and a Focus point.
        const sound = `data:audio/wav;base64,${'A'.repeat(5_000)}`;
        if (complete) expect(verdictOf(altered(complete, (b) => { b.p_final_transcript = sound; })), `${label}: audio in the transcript field`).toBe('violation: audio');
        // Audio as text, cut into pieces of any size, and hidden among words that were said; or simply more text than a take.
        const bytes = Buffer.from(Array.from({ length: 9_000 }, (_, i) => (i * 197) % 251)).toString('base64');
        const pieces = (size: number) => bytes.match(new RegExp(`.{1,${size}}`, 'g'))!.join(' ');
        if (complete && scope.saving) for (const text of [pieces(3_000), pieces(30), pieces(4).slice(0, 2_900), `${WORDS} ${bytes.slice(0, 2_000)}`, `${WORDS} `.repeat(60)]) {
            expect(verdictOf(altered(complete, (b) => { b.p_final_transcript = text; })), `${label}: text that is not this take's words`).toBe('unproven: wrong_type');
        }
        // Words carried in a key's place: only the release's own keys are listed.
        const hex = Buffer.from(WORDS).toString('hex');
        expect([get(`${SERVED.analyticsFiles}/array/phc_test/config.js`), get(`${SERVED.analyticsFiles}/array/phc_${hex.slice(0, 60)}/config.js`)].map((r) => verdictOf(r))).toEqual(['ok: ok', 'unproven: address']);
        const errorReport = report('session', REPORT_SESSION);
        expect([verdictOf(errorReport), verdictOf({ ...errorReport, url: errorReport.url.replace('a'.repeat(32), hex.slice(0, 32)) })]).toEqual(['ok: ok', 'unproven: address_field']);
        expect(verdictOf(analyticsRequest('account_identified', '{}', { token: `phc_${hex.slice(0, 60)}` }))).toBe('unproven: wrong_type');
        const point = { method: 'POST', url: `${AT.supabase}/rest/v1/rpc/issue_objective_project_v1`, body: Buffer.from(JSON.stringify({ p_title: sound })) };
        expect(verdictOf(point, { ...scope, focus: true, typed: [sound] }), `${label}: audio in a Focus point`).toBe('violation: audio');
    }
    async function expectBoundary(consent: Consent, label: string) {
        expect(hardware.heardSignature, `${label}: the planted audio reached the recognizer through the real capture path`).toBe(true);
        expect(audioFindings(), `${label}: no audio in any request or analytics event`).toEqual([]);
        const egress = transcriptEgress();
        const saving = consent === 'save only' || consent === 'save and coaching';
        expect(egress, `${label}: the transcript leaves only in the completion save, and only with saving on`)
            .toEqual(saving ? egress.map(() => 'rest/rpc/complete_session_v2 p_final_transcript') : []);
        if (saving) expect(egress.length, `${label}: with saving on, the completion carries the transcript`).toBeGreaterThan(0);
        const coaching = coachingRequests();
        for (const request of coaching) {
            expect(JSON.parse(request.body ?? '{}'), `${label}: the only coaching call here is the content-free mic-start check`)
                .toEqual({ operation: 'mic_start_readiness', leaseId: lease.id, consentRevision: 4 });
        }
        const scope: TakeScope = { saving, coaching: consent === 'save and coaching', focus: label.startsWith('Focus'), heard: [WORDS], earlier: [SAID_BEFORE], typed: ['A better weekly team handoff', ...FOCUS_POINTS], owned: await recordsOf(TAKE) };
        const requests = sent.map(observed);
        // A refused Start no longer issues an unbound attribution request. Every request, including retry, must be proven.
        expect(problems([...requests, ...analytics.map((a) => analyticsRequest(a.event, a.properties))].map((r) => judged(r, scope))),
            `${label}: the live proof's closed list recognizes everything this app code sent`).toEqual([]);
        for (const table of ['sessions', 'objective_brief', 'objective_session']) await expect(recordsOf(TAKE, table), `${label}: ${table} unread`).rejects.toThrow('could not be read');
        await expect(recordsOf(OTHER), `${label}: a take that is not this account's`).rejects.toThrow("the take's own row was not found");
        expectControls(requests, scope, label);
        if (consent !== 'save and coaching') expect(coaching, `${label}: no coaching call without both choices`).toEqual([]);
        else expect(coaching.length, `${label}: with both choices on, the mic-start check ran (this path is exercised)`).toBeGreaterThan(0);
    }
    /** The Focus take went all the way through its own save: registered, started and scored on the server. */
    function expectFocusSaveRan(label: string) {
        const rpcs = sent.map((r) => new URL(r.url).pathname.split('/').pop());
        expect(rpcs, `${label}: the Focus save ran end to end`).toEqual(expect.arrayContaining([
            'objective-register-source', 'objective_start_session_v1', 'objective_finalize_evidence_v1']));
        expect(server.sessions[0]?.product, `${label}: saved as a Focus take`).toBe('focus_points');
    }

    for (const product of PRODUCTS) {
        for (const consent of CONSENTS) {
            it(`${product}, consent ${consent}: Start, speak, Stop`, async () => {
                await setConsent(consent);
                const page = await mountSessionPage();
                setProduct(product);
                expect(await recordTake(page)).toBe('READY');
                expect(server.sessions, 'one take saved').toHaveLength(1);
                await expectBoundary(consent, `${product} / ${consent}`);
                if (product === 'Focus') expectFocusSaveRan(`${product} / ${consent}`);
                page.view.unmount();
            }, 60_000);
        }

        it(`${product}, saving on: a failed Start, then a retry that records and saves`, async () => {
            await setConsent('save and coaching');
            const page = await mountSessionPage();
            setProduct(product);
            hardware.failStart = new Error('engine start failed');
            await page.press();
            for (const listener of [...hardware.listeners]) listener(signatureFrame());
            await wait(300);
            expect(controller.getState(), 'the first Start did not record').not.toBe('RECORDING');
            hardware.failStart = null;
            await wait(2_100);
            expect(await recordTake(page)).toBe('READY');
            await expectBoundary('save and coaching', `${product} / retry`);
            if (product === 'Focus') expectFocusSaveRan(`${product} / retry`);
            page.view.unmount();
        }, 60_000);

        /** Words are said for `before` seconds, then the recognizer fails for good: the rest of the take and every decode at Stop. */
        const failMidTake = async (before: number) => {
            await setConsent('save and coaching');
            const page = await mountSessionPage();
            setProduct(product);
            await page.press();
            expect(controller.getState()).toBe('RECORDING');
            await speak(before);
            const shown = useSessionStore.getState().transcript;
            hardware.failTranscribe = new Error('decoder crashed');
            await speak(2);
            const liveStart = useSessionStore.getState().startTime as number;
            useSessionStore.getState().setStartTime(liveStart - 6_000);
            await page.stop();
            await wait(500);
            const completions = sent.filter((r) => new URL(r.url).pathname.endsWith('/complete_session_v2')).map((r) => JSON.parse(r.body ?? '{}') as Record<string, unknown>);
            return { page, shown: `${shown.transcript} ${shown.partial}`.trim(), completions };
        };

        it(`${product}, saving on: the recognizer fails after words were recognized: exactly those words are saved, marked incomplete`, async () => {
            // Open Mic holds unbroken speech up to 4 s for a pause (OPEN_MIC_MAX_WAIT_SECONDS), and this planted audio never pauses.
            const { page, shown, completions } = await failMidTake(5);
            await expectBoundary('save and coaching', `${product} / mid-take failure`);
            // Tidying may add a comma; no word is added, lost or changed.
            const words = (text: unknown) => String(text).replace(/,/g, '');
            expect(words(shown), 'words were on screen before the failure').toBe(WORDS);
            expect(completions).toHaveLength(1);
            expect(completions[0]).toMatchObject({ p_status: 'completed' });
            expect(words(completions[0]!.p_final_transcript)).toBe(WORDS);
            expect(useSessionStore.getState()).toMatchObject({ sessionSaved: true, finalizedTranscriptIncomplete: true });
            page.view.unmount();
        }, 60_000);
    }

    it('Open Mic, saving on: the recognizer fails before any words: nothing is invented, saved or scored, and the failure is ours, not silence', async () => {
        await setConsent('save and coaching');
        const page = await mountSessionPage();
        setProduct('Open Mic');
        await page.press();
        await speak(1);
        expect(hardware.heardSignature, 'no word was recognized: the audio is still held for a pause').toBe(false);
        hardware.failTranscribe = new Error('decoder crashed');
        await speak(2);
        useSessionStore.getState().setStartTime((useSessionStore.getState().startTime as number) - 6_000);
        await page.stop();
        await wait(500);
        expect(hardware.heardSignature, 'the final decode was given the held audio').toBe(true);
        expect(audioFindings()).toEqual([]);
        expect(transcriptEgress()).toEqual([]);
        const completions = sent.filter((r) => new URL(r.url).pathname.endsWith('/complete_session_v2')).map((r) => JSON.parse(r.body ?? '{}') as Record<string, unknown>);
        expect(completions).toHaveLength(1);
        expect(completions[0]).toMatchObject({ p_status: 'failed', p_final_transcript: null, p_total_words: null, p_clarity_score: null, p_wpm: null, p_filler_counts: null, p_pause_metrics: null });
        expect(useSessionStore.getState()).toMatchObject({ sessionSaved: false, completedSessionId: null, savedTakeSnapshot: null, finalizedAnalysis: null, runtimeState: 'READY', transcript: { transcript: '', partial: '' } });
        expect(useSessionStore.getState().sttStatus).toMatchObject({ type: 'warning', message: "We couldn't turn this recording into text, so it wasn't saved.", detail: 'Try recording again. If it happens again, reload the page.' });
        page.view.unmount();
    }, 60_000);

    it('Open Mic, saving on: live decodes fail before any words but the final decode works: the held audio is recovered whole', async () => {
        await setConsent('save and coaching');
        const page = await mountSessionPage();
        setProduct('Open Mic');
        await page.press();
        await speak(1);
        hardware.failTranscribe = new Error('decoder crashed');
        await speak(5);
        expect(useSessionStore.getState().transcript, 'the live decodes failed, so nothing is on screen').toMatchObject({ transcript: '', partial: '' });
        hardware.failTranscribe = null;
        useSessionStore.getState().setStartTime((useSessionStore.getState().startTime as number) - 6_000);
        await page.stop();
        await wait(500);
        await expectBoundary('save and coaching', 'Open Mic / recovered at Stop');
        const saved = sent.filter((r) => new URL(r.url).pathname.endsWith('/complete_session_v2')).map((r) => JSON.parse(r.body ?? '{}') as Record<string, unknown>);
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ p_status: 'completed' });
        expect(String(saved[0]!.p_final_transcript).replace(/,/g, '')).toBe(WORDS);
        expect(useSessionStore.getState()).toMatchObject({ sessionSaved: true, finalizedTranscriptIncomplete: false });
        page.view.unmount();
    }, 60_000);
});

/** The recorder against a scripted browser: what it claims when a stop is confirmed, refused or never answered, and when a hop repeats. */
const claimsOf = ({ before, stopped, faults }: { before: number; stopped: number; faults: string[] }) => ({ before, stopped, faults });
/** The sent headers an HTTP/2 connection reports: the request's own method and address as well as its host. */
const h2 = (url: string, over = {}) => ({ ':authority': new URL(url).host, ':method': 'GET', ':path': new URL(url).pathname + new URL(url).search, ':scheme': 'https', ...over });
async function recorderClaims(stop: 'confirmed' | 'late' | 'refused' | 'silent', hops: readonly string[] = [], report: (id: string, url: string, say: (id: string, headers: Record<string, string>) => void,
    cached: (id: string) => void) => void = (id, url, say) => { if (id === 'hop') say(id, h2(url)); }, otherSession: readonly string[] = []) {
    const on = new Map<string, (params: unknown) => void>();
    let clock = 1_000_000, answer: () => void = () => undefined;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const request = (id: string, method: string, url: string) => {
        on.get('Network.requestWillBeSent')!({ requestId: id, request: { url, method, headers: {} } });
        on.get('Fetch.requestPaused')!({ requestId: `f${id}`, networkId: id, request: { url, method, headers: {} } });
        const say = (as: string, headers: Record<string, string>) => on.get('Network.requestWillBeSentExtraInfo')!({ requestId: as, headers });
        if (id === 'hop' || id === 'ai') report(id, url, say, (as) => on.get('Network.requestServedFromCache')!({ requestId: as }));
        else say(id, { Host: new URL(url).host });
    };
    const send = (method: string) => method !== 'Fetch.failRequest' || stop === 'confirmed' ? Promise.resolve()
        : stop === 'refused' ? Promise.reject(new Error('refused')) : new Promise<void>((resolve) => { answer = resolve; });
    const page = {
        on: () => undefined, exposeFunction: async () => undefined, addInitScript: async () => undefined,
        evaluate: async (_: unknown, mark: string) => { request('mark', 'GET', `${SERVED.app}/favicon.ico?v=${mark}`); return true; },
        waitForTimeout: async (ms: number) => { clock += ms; if (stop === 'late' && clock > 1_003_000) answer(); await Promise.resolve(); },
    };
    const context = { on: () => undefined, newCDPSession: async () => ({ send, on: (name: string, handler: (params: unknown) => void) => on.set(name, handler), detach: async () => undefined }) };
    const recorder = new EgressRecorder(context as never, page as never, AT);
    const site = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('the recorder asks nothing of the site'));
    try {
        await recorder.start();
        request('ai', 'POST', `${AT.supabase}/functions/v1/get-ai-suggestions`);
        for (const url of hops) request('hop', 'GET', url);
        if (otherSession.length > 0) on.get('Target.attachedToTarget')!({ sessionId: 'w', targetInfo: { type: 'worker' } });
        for (const url of otherSession) on.get('Target.receivedMessageFromTarget')!({ sessionId: 'w', message: JSON.stringify({ method: 'Network.requestWillBeSent', params: { requestId: 'hop', request: { url, method: 'GET', headers: {} } } }) });
        const before = recorder.stopped.coaching;
        const { findings } = await recorder.settle({ saving: true, coaching: true, focus: false, heard: [WORDS], earlier: [], owned: NONE });
        expect(site, 'no address the page asked for is ever asked for again by the recorder').not.toHaveBeenCalled();
        return { before, stopped: recorder.stopped.coaching, findings: Object.keys(findings), faults: Object.keys(findings).filter((f) => f.includes('recorder') || f.includes('header')) };
    } finally { now.mockRestore(); site.mockRestore(); }
}

describe('R8: the browser records refuse rather than claim what they cannot show', () => {
    it('lists every set of columns the app reads, from its own source', () => {
        const root = join(__dirname, '../..'), listed = new Set(Object.values(READS).flat().map((read) => /^select=([^&]+)/.exec(read)![1]!));
        const source = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/__tests__|\.test\.|mock/i.test(f)).map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
        const asked = [...source.matchAll(/(?:\.select\(|readRow\(|_FIELDS = )['"`]([^'"`$]+)['"`]/g)].map((m) => m[1]!.replace(/\s/g, ''));
        expect(asked.length).toBeGreaterThan(35);
        expect([...new Set(asked)].filter((columns) => !listed.has(columns))).toEqual([]);
    });

    it('takes the list of files from the release itself, and refuses an incomplete one', async () => {
        const site: Record<string, string> = { '/': '<script src="/assets/main-a1.js"></script>', '/assets/main-a1.js': 'import("./page-b2.js");f(["assets/page-c3.css"]);x("./gone-d4.js");y("/assets/engine/run.wasm")', '/assets/page-b2.js': '', '/assets/engine/run.wasm': '', '/assets/page-c3.css': '' };
        const read = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => { const { pathname } = new URL(String(input));
            return new Response(site[pathname] ?? '<html>', { headers: { 'content-type': pathname === '/' || !(pathname in site) ? 'text/html' : 'text/javascript' } }); });
        try {
            const tracked = ['frontend/public/models/a/config.json', 'frontend/public/robots.txt', ''];
            expect([...await filesOf(SERVED.app, tracked)].sort()).toEqual(['/assets/engine/run.wasm', '/assets/main-a1.js', '/assets/page-b2.js', '/assets/page-c3.css', '/index.html', '/models/a/config.json']);
            expect(read.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
            await expect(filesOf(SERVED.app, [])).rejects.toThrow('incomplete');
            site['/'] = '';
            await expect(filesOf(SERVED.app, tracked)).rejects.toThrow('incomplete');
        } finally { read.mockRestore(); }
    });

    it('lists exactly the feature flags the app asks for', async () => {
        const { V4_FLAG_KEYS } = await import('../transcription/privateV4Flags'), { SAFETY_KILL_FLAG } = await import('../transcription/safetyKill');
        expect([...FLAGS_READ].sort()).toEqual([...Object.values(V4_FLAG_KEYS), SAFETY_KILL_FLAG].sort());
    });
    it('counts distinct connections and confirmed stops, and names why a record is refused', async () => {
        const two = [`${SERVED.app}/a`, `${SERVED.app}/b`];
        expect(claimsOf(await recorderClaims('confirmed', two))).toEqual({ before: 0, stopped: 1, faults: [] });
        expect(claimsOf(await recorderClaims('late'))).toEqual({ before: 0, stopped: 1, faults: [] });
        expect(claimsOf(await recorderClaims('refused'))).toEqual({ before: 0, stopped: 0, faults: ['unproven: recorder: coaching_not_stopped'] });
        expect(claimsOf(await recorderClaims('silent'))).toEqual({ before: 0, stopped: 0, faults: ['unproven: recorder: coaching_not_stopped'] });
        expect(claimsOf(await recorderClaims('confirmed', [...two, two[0]]))).toEqual({ before: 0, stopped: 1, faults: ['unproven: recorder: repeated_request', 'unproven: recorder: sent_headers_unread', 'unproven: recorder: sent_headers_unmatched'] });
        // The headers really sent: each hop's own report, matched on its id, host, method and address. Anything else proves nothing.
        type Report = Parameters<typeof recorderClaims>[2];
        const unread = 'unproven: recorder: sent_headers_unread', unmatched = 'unproven: recorder: sent_headers_unmatched';
        const only = (say: NonNullable<Report>): Report => (id, url, ...rest) => { if (id === 'hop') say(id, url, ...rest); };
        const file = `${SERVED.app}/favicon.ico`;
        const sentCases: Array<[string, Report, string[]]> = [
            ['a matched report', only((id, url, say) => say(id, h2(url))), []], ['a host-only report of the one request with that id', only((id, url, say) => say(id, { Host: new URL(url).host })), []],
            ['no report', only(() => undefined), [unread]], ['answered from the cache', only((id, _, __, cached) => cached(id)), []],
            ['a report under another id', only((_, url, say) => say('other', h2(url))), [unread, unmatched]],
            ['another address', only((id, url, say) => say(id, h2(url, { ':path': '/other' }))), [unread, unmatched]],
            ['another host', only((id, _, say) => say(id, { Host: 'example.test' })), [unread, unmatched]],
            ['no host stated', only((id, _, say) => say(id, { Accept: '*/*' })), [unread, unmatched]],
            ['one report too many', only((id, _, say) => { say(id, { Host: new URL(SERVED.app).host }); say(id, { Host: new URL(SERVED.app).host }); }), [unread, unmatched]],
            ['a cookie only the sent headers show', only((id, _, say) => say(id, { Host: new URL(SERVED.app).host, Cookie: 'note=1' })), ['unproven: app: header (cookie)']],
            ['an unlisted header only the sent headers show', only((id, _, say) => say(id, { Host: new URL(SERVED.app).host, 'X-Added': '1' })), ['unproven: app: header']],
        ];
        for (const [name, report, faults] of sentCases) expect({ name, faults: (await recorderClaims('confirmed', [file], report)).faults.sort() }).toEqual({ name, faults: faults.sort() });
        // Words sent a few letters at a time in file requests: only a file the release has, by its name alone, is accepted.
        const asked = async (path: string) => (await recorderClaims('confirmed', [`${SERVED.app}${path}`])).findings.filter((f) => /app files|app: address|file_not_in_release/.test(f));
        expect(await asked('/assets/main-a1b2c3d4.js')).toEqual([]);
        for (const [path, finding] of [['/favicon.ico?v=dGhlIHBs', 'unproven: app: address_field'], ['/assets/main-a1b2c3d4.js?v=dGhlIHBs', 'unproven: app: address_field'],
            ['/assets/dGhlIHBsYW4.js', 'unproven: recorder: file_not_in_release'], ['/audio/dGhlIHBsYW4.wav', 'unproven: recorder: file_not_in_release']] as const) expect({ path, found: await asked(path) }).toEqual({ path, found: [finding] });
        // Redirect hops share one id. Each report must name its hop: the host alone could be either's, and a cookie on one could be
        // credited to the other. Nor does a cache answer say which hop it was for, or an id used in two sessions whose it is.
        const hopCases: Array<[string, Report, string[]]> = [
            ['each hop named, out of order', only((id, url, say) => { if (url === two[1]) { say(id, h2(two[1])); say(id, h2(two[0])); } }), []],
            ['host only', only((id, url, say) => say(id, { Host: new URL(url).host })), [unread, unmatched]],
            ['one named, one host only', only((id, url, say) => say(id, url === two[0] ? h2(url) : { Host: new URL(url).host, Cookie: 'note=1' })), [unread, unmatched]],
            ['two reports of one hop', only((id, _, say) => say(id, h2(two[0]))), [unread, unmatched]],
            ['one hop reported, the other from the cache', only((id, url, say, cached) => { if (url === two[0]) say(id, h2(url)); else cached(id); }), [unread]],
        ];
        for (const [name, report, faults] of hopCases) expect({ name, faults: (await recorderClaims('confirmed', two, report)).faults.sort() }).toEqual({ name, faults: faults.sort() });
        expect((await recorderClaims('confirmed', [two[0]], undefined, [two[1]])).faults).toEqual(expect.arrayContaining([unread, unmatched]));
        // A coaching request with a report of sent headers did leave, whatever the stop said.
        expect((await recorderClaims('confirmed', [], (id, url, say) => say(id, { Host: new URL(url).host }))).faults).toEqual(['unproven: recorder: coaching_not_stopped']);
        // Where the key and the sign-in come from: exactly the public key, and only this account's own sign-in.
        const published = `sb_publishable_${'k'.repeat(31)}`, stored = (claims: object, key = 'sb-test-auth-token') => [{ key, value: JSON.stringify({ access_token: signedAs(claims) }) }];
        expect(publicKeysIn([`a="${published}"`, `b="${published}";c="${PUBLIC_KEY}"`])).toEqual([published, PUBLIC_KEY]);
        expect(publicKeysIn([`c="${signedAs({ role: 'service_role' })}"`, 'sb_secret_abcdefghijklmnopqrstuvwxyz'])).toEqual([]);
        expect([analyticsKeysIn(['a="phc_one"', 'b="phc_one"']), errorKeysIn([`c="https://${'a'.repeat(32)}@o1.ingest.us.sentry.io/2"`])]).toEqual([['phc_one'], ['a'.repeat(32)]]);
        expect(signInOf(stored(SIGN_IN), OWNER)).toBe(signedAs(SIGN_IN));
        for (const [entries, uid] of [[stored({ ...SIGN_IN, sub: 'x' }), OWNER], [stored(SIGN_IN, 'other-token'), OWNER], [stored(SIGN_IN), ''], [[], OWNER], [[{ key: 'sb-test-auth-token', value: '{' }], OWNER]] as const) expect(signInOf(entries, uid)).toBeNull();
        const dir = mkdtempSync(join(tmpdir(), 'r8-net-'));
        const read = (log: unknown) => { const file = join(dir, 'n.json'); writeFileSync(file, typeof log === 'string' ? log : JSON.stringify(log)); return webTransportsIn(file); };
        const constants = { logCaptureMode: 'Default', logSourceType: { URL_REQUEST: 1, WEB_TRANSPORT_CLIENT: 9 } };
        const event = (type: number, id: number) => ({ source: { type, id } });
        try {
            expect(read({ constants, events: [event(1, 1)] })).toBe(0);
            expect(read({ constants, events: [event(1, 1), event(9, 2), event(9, 2), event(9, 3)] })).toBe(2);
            expect(() => webTransportsIn(join(dir, 'absent.json'))).toThrow('browser network log: missing');
            expect(() => read('{"constants":')).toThrow('browser network log: unreadable');
            expect(() => read({ constants: { ...constants, logCaptureMode: 'Everything' }, events: [event(1, 1)] })).toThrow('browser network log: capture_mode');
            expect(() => read({ constants, events: [] })).toThrow('browser network log: incomplete');
            expect(() => read({ constants: { ...constants, logSourceType: { URL_REQUEST: 1 } }, events: [event(1, 1)] })).toThrow('browser network log: incomplete');
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    it('shows a failure as a fixed code and line, and only its own receipts and counted lines, never the message', async () => {
        const id = '11111111-2222-4333-8444-555555555555', spec = 'tests/live/private-recording-proof.live.spec.ts';
        const fails = async (thrown: unknown) => contentFreeRun(async () => { throw thrown; }).then(() => '', (e: Error) => `${e.message}\n${e.stack}`);
        const at = (message: string) => { const e = new Error(message); e.stack = `Error: ${message}\n    at fill (/ci/repo/${spec}:260:57)\n    at /ci/repo/node_modules/x.js:1:1`; return e; };
        for (const [message, code] of [
            ['locator.fill: Timeout 30000ms exceeded.\nCall log:\n  - fill("TYPED-9a!")', 'step_timeout'], ['locator.fill: Test timeout of 900000ms exceeded.\n  - fill("TYPED-9a!")', 'test_timeout'],
            [`page.goto: net::ERR_FAILED at https://app.test/analytics/${id}`, 'navigation_failed'], ['the take\n\nexpect(received).toBe(expected)\n\nReceived: "spoken words"', 'check_failed'],
            ['HOLD practice consent: me@mail.test', 'consent_hold'], [`read failed (fail closed): duplicate key spoken words ${id}`, 'fail_closed'],
            ['duplicate key value spoken words', 'failed'], [`spoken words\n    at /ci/repo/${spec}:9:9`, 'failed'],
        ] as const) {
            const where = `private proof: ${code} at ${spec}:260`;
            expect(await fails(at(message))).toBe(`${where}\nError: ${where}\n    at ${process.cwd()}/${spec}:260:57`);
        }
        for (const thrown of ['spoken words', null, new Error('spoken words')]) expect(await fails(thrown)).toMatch(/^private proof: failed at an unknown line\nError: private proof: failed at an unknown line$/);
        const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            const shown = ['RUN_OWNED_CLEANUP cleanup_verified residue=0 tables_verified=17', 'RUN_SAVE_JOURNAL_RESUME claim=none',
                'RUN_TAKE_SETTLEMENT closed=1 not_stopped=0 unsettleable=0 lease_only=0 refused=pages_open', proofReceipt('PRIVATE_EGRESS_PROOF', { take: 'a' })];
            const withheld = ['PRIVATE_EGRESS_PROOF {"take":"spoken words"}', `RUN_OWNED_CLEANUP uid=${id}`, 'RUN_SAVE_JOURNAL_RESUME claim=spoken', 'me@mail.test', new Error('spoken words')];
            await contentFreeRun(async () => {
                console.log(`[STT_BENCHMARK_PHASE] ${JSON.stringify({ label: 'PROOF_STOPPED', url: `https://app.test/analytics/${id}`, ui: 'spoken words' })}`);
                for (const line of shown) console.log(line);
                for (const line of withheld) console.warn(line);
            });
            expect(print.mock.calls).toEqual([['[STT_BENCHMARK_PHASE] PROOF_STOPPED'], ...shown.map((line) => [line]), [`PRIVATE_PROOF_LOG withheld=${withheld.length}`]]);
        } finally { print.mockRestore(); }
    });
});
