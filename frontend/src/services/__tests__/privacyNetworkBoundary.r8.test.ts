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
import React from 'react';
import { act, render } from '@testing-library/react';

vi.unmock('@/services/transcription/modes/PrivateWhisper');
vi.unmock('@/services/transcription/utils/AudioProcessor');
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
            engine_type: args.p_engine_type, status: 'active' };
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

/** A real Supabase browser session for the signed-in owner, as supabase-js keeps it. */
function seedSignedInSession() {
    localStorage.setItem('sb-test-auth-token', JSON.stringify({
        access_token: 'r8-access-token', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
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
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'test-anon-key');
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

    function expectBoundary(consent: Consent, label: string) {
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
                expectBoundary(consent, `${product} / ${consent}`);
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
            expectBoundary('save and coaching', `${product} / retry`);
            if (product === 'Focus') expectFocusSaveRan(`${product} / retry`);
            page.view.unmount();
        }, 60_000);

        it(`${product}, saving on: the recognizer fails mid-take`, async () => {
            await setConsent('save and coaching');
            const page = await mountSessionPage();
            setProduct(product);
            await page.press();
            expect(controller.getState()).toBe('RECORDING');
            await speak(1);
            hardware.failTranscribe = new Error('decoder crashed');
            await speak(2);
            const liveStart = useSessionStore.getState().startTime as number;
            useSessionStore.getState().setStartTime(liveStart - 6_000);
            await page.stop();
            await wait(500);
            expectBoundary('save and coaching', `${product} / mid-take failure`);
            page.view.unmount();
        }, 60_000);
    }
});
