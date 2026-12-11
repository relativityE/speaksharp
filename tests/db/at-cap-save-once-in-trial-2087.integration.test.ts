// @vitest-environment jsdom
//
// #2087 — in trial, a 10-minute take that reaches the cap with no row yet is saved by Stop's at-cap create. That create
// was the only create for a take that carried no recording identity: the placeholder save and the save-only Retry Save
// both send the take's recording id as the idempotency key, Stop's late create sent none. So when the same save reached
// the server twice, nothing tied the second create to the first, and the take was saved as two completed rows and
// counted as 1200 s instead of 600 s.
//
// This file drives the REAL SpeechRuntimeController (its Stop and its Retry Save) and the REAL storage module
// (`saveSession`, `completeSession`) against the REAL migration chain (PGlite). Only the Supabase transport is replaced:
// each RPC the storage module sends is executed as the same SQL function call, as the signed-in account, in its own
// transaction. The transport can deliver a request twice, or lose an answer after the server committed it; nothing
// else is simulated. The assertions read the account's rows and its usage checkpoints, so they fail if one take is
// saved as two rows or counted twice:
// - a clean at-cap save writes one completed row, under the take's recording id, counted 600 s once;
// - Stop's at-cap create delivered twice: still one row, 600 s;
// - the at-cap save lands but its answer is lost, then the take's save-only Retry Save: still one row, 600 s;
// - two racing creates for the take cannot both commit: the recording id is unique across sessions;
// - two different takes are still two rows, each under its own recording id (the key does not merge takes);
// - control: a Retry Save for a take whose save never landed still saves it once, as a save-only row with no lease.
//
// Not asserted here, and not changed by #2087: after the at-cap create, Stop's `complete_session_v2` call is refused as
// an idempotency conflict (the at-cap row is already `completed`, without the take's final metrics or next action), so
// Stop reports the save as failed and a Retry Save of that row is refused the same way. That is a separate defect of
// the at-cap path; these cases read what was saved and counted, whatever Stop reports.
//
// Content-free: synthetic UUIDs and synthetic fixture words only.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

type RpcAnswer = { data: unknown; error: { message: string; code?: string } | null };

const H = vi.hoisted(() => ({
    db: null as unknown as InstanceType<typeof import('@electric-sql/pglite').PGlite>,
    owner: '',
    /** How the transport treats the next create: deliver it once (default), twice, or deliver it and lose the answer. */
    nextCreate: 'once' as 'once' | 'twice' | 'lose_answer' | 'never_arrives',
    otherRpcs: [] as string[],
    rpc: null as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcAnswer>,
}));

vi.mock('@/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('@/services/telemetry/fillerMeasurement', () => ({ emitFillerMeasurement: vi.fn() }));
vi.mock('@/lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({
        auth: { getSession: vi.fn(async () => ({ data: { session: { user: { id: H.owner } } } })) },
        functions: { invoke: vi.fn(async () => ({ data: { attributed: true }, error: null })) },
        rpc: (name: string, args: Record<string, unknown>) => H.rpc(name, args),
    })),
}));
// The REAL saveSession and completeSession; only the two writes Stop does not reach here are stubbed.
vi.mock('@/lib/storage', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/storage')>()),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    updateSession: vi.fn().mockResolvedValue({ success: true }),
}));

import { SpeechRuntimeController } from '@/services/SpeechRuntimeController';
import { useSessionStore } from '@/stores/useSessionStore';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const WORDS = 'So um I want to make three points about the rollout plan and why we should start next week';
const NEXT_ACTION = {
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
    value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1',
};

/** One RPC, as PostgREST runs it: the named function, as the signed-in account, in one transaction. */
async function call(sql: string, params: unknown[]): Promise<RpcAnswer> {
    try {
        const data = await H.db.transaction(async (tx) => {
            await tx.query("SELECT set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [H.owner]);
            await tx.query('SET LOCAL ROLE authenticated');
            return (await tx.query<{ r: unknown }>(sql, params)).rows[0].r;
        });
        return { data, error: null };
    } catch (e) {
        return { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code } };
    }
}
const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

H.rpc = async (name, args) => {
    if (name === 'create_session_and_update_usage') {
        const send = () => call('SELECT public.create_session_and_update_usage($1::jsonb,$2,$3::uuid,$4,$5,$6) AS r', [
            json(args.p_session_data), args.p_engine_type ?? 'private', args.p_idempotency_key ?? null,
            args.p_engine_version ?? null, args.p_model_name ?? null, args.p_device_type ?? null]);
        const mode = H.nextCreate;
        H.nextCreate = 'once';
        if (mode === 'never_arrives') return { data: null, error: { message: 'TypeError: Failed to fetch' } };
        const first = await send();
        if (mode === 'lose_answer') return { data: null, error: { message: 'TypeError: Failed to fetch' } };
        return mode === 'twice' ? send() : first;
    }
    if (name === 'complete_session_v2') {
        return call(`SELECT public.complete_session_v2(p_session_id => $1::uuid, p_status => $2, p_final_duration => $3::int,
            p_reason => $4, p_next_action => $5::jsonb, p_total_words => $6::int, p_clarity_score => $7::float8, p_wpm => $8::float8,
            p_filler_counts => $9::jsonb, p_pause_metrics => $10::jsonb, p_final_transcript => $11) AS r`, [
            args.p_session_id, args.p_status, args.p_final_duration ?? null, args.p_reason ?? null, json(args.p_next_action),
            args.p_total_words ?? null, args.p_clarity_score ?? null, args.p_wpm ?? null, json(args.p_filler_counts),
            json(args.p_pause_metrics), args.p_final_transcript ?? null]);
    }
    H.otherRpcs.push(name);
    return { data: null, error: null };
};

let controller: SpeechRuntimeController;
const c = () => controller as unknown as Record<string, unknown>;

/** A fresh trial account that has turned saving on; it is the signed-in user for every RPC. */
async function trialAccount(): Promise<string> {
    const uid = randomUUID();
    await H.db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `c2087-${uid}@example.test`]);
    H.owner = uid;
    const privacy = await call('SELECT to_jsonb(public.set_practice_privacy_choices_v1(true,false,NULL)) AS r', []);
    expect(privacy.error).toBeNull();
    const usage = await call('SELECT public.check_usage_limit() AS r', []);
    expect(usage.data, 'a live trial account can record').toMatchObject({ can_start: true });
    return uid;
}

/** The controller as it stands at the 10-minute cap of a take whose row was never created: Stop is next. */
function takeAtCap(uid: string, recordingId: string) {
    const service = {
        getMode: vi.fn().mockReturnValue('private'),
        // Read when Stop measures the take: exactly the 600 s cap before Stop's own clock reading.
        getStartTime: vi.fn(() => Date.now() - 600_000),
        stopTranscription: vi.fn(async () => ({ transcript: '', stats: { accuracy: 0.95, total_words: 18, filler_words: {} } })),
        getMetadata: vi.fn().mockReturnValue({ engineVersion: 'private_v2:base', modelName: 'base', deviceType: 'wasm' }),
        destroy: vi.fn().mockResolvedValue(undefined),
        isServiceDestroyed: () => false,
        getState: vi.fn().mockReturnValue('RECORDING'),
        subscribe: vi.fn(() => vi.fn()),
        setSessionId: vi.fn(),
        fsm: { is: vi.fn().mockReturnValue(false) },
    };
    Object.assign(c(), {
        state: 'RECORDING', initialized: true, isEngineReady: true, isEmissionsSafe: true, sessionId: null, service,
        currentRecordingId: recordingId, stopAcceptedForRecordingId: null, capturedUserId: uid,
        // Set at Start for the window before the row exists; the Retry Save's initial save reads it.
        pendingInitialSaveContext: { userId: uid, recordingId, mode: 'private' },
        pendingDiscardSettlement: null, pendingFullSaveRetry: null, pendingAttributionRetry: null,
        recordingStartedUnresolved: true, rehydratedFor: null,
    });
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setRuntimeState('RECORDING');
    useSessionStore.getState().updateTranscript(WORDS, '');
}

/** What the controller arms when a take with no row is left to Retry Save: its own recording identity and final save. */
function armSaveOnlyRetry(uid: string, recordingId: string) {
    Object.assign(c(), {
        sessionId: null,
        recordingStartedUnresolved: true,
        pendingFullSaveRetry: {
            sessionId: null,
            initialSave: { userId: uid, recordingId, mode: 'private', engineVersion: 'private_v2:base', modelName: 'base', deviceType: 'wasm' },
            completeArgs: {
                status: 'completed', duration: 600, nextActionSignal: NEXT_ACTION,
                metrics: { totalWords: 18, clarityScore: 80, wpm: 130, fillerCounts: {}, pauseMetrics: null },
            },
            attributionEvidence: null,
            subject: null,
            progressContext: { mode: 'unknown' },
            progressMetrics: { payload: null, persisted: false },
        },
    });
}

/** Stop's own outcome is not what these cases measure (see the note above); the rows and the counted seconds are. */
const settle = (work: Promise<unknown>) => work.then(() => 'resolved', (e: unknown) => (e instanceof Error ? e.message : String(e)));

const rows = async (uid: string) => (await H.db.query<{ status: string; duration: number; idempotency_key: string | null; lease_id: string | null; recording_fenced_reason: string | null }>(
    `SELECT status, duration, idempotency_key, lease_id, recording_fenced_reason FROM public.sessions
     WHERE user_id=$1 ORDER BY created_at, id`, [uid])).rows;
const counted = async (uid: string) => Number((await H.db.query<{ s: string }>(
    'SELECT COALESCE(sum(incremental_seconds),0) AS s FROM public.usage_checkpoints WHERE user_id=$1', [uid])).rows[0].s);

describe('#2087 in trial, a take saved at the 10-minute cap is saved once and counted 600 s once, even when its save repeats', () => {
    beforeAll(async () => {
        H.db = new PGlite();
        await H.db.exec(BOOTSTRAP);
        for (const file of readdirSync(DIR).filter(isProductReplayMigration).sort()) {
            await H.db.exec(readFileSync(resolve(DIR, file), 'utf8'));
        }
        await H.db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await H.db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
    }, 180_000);
    afterAll(async () => { await H.db?.close(); });

    beforeEach(() => {
        localStorage.clear();
        H.nextCreate = 'once';
        H.otherRpcs = [];
        controller = SpeechRuntimeController.getInstance();
    });

    it('a clean at-cap save: one completed row, under the take\'s recording id, counted 600 s once', async () => {
        const uid = await trialAccount();
        const recordingId = randomUUID();
        takeAtCap(uid, recordingId);

        await settle(controller.stopRecording());

        expect(await rows(uid)).toEqual([
            { status: 'completed', duration: 600, idempotency_key: recordingId, lease_id: null, recording_fenced_reason: null },
        ]);
        expect(await counted(uid)).toBe(600);
    });

    it('Stop\'s at-cap create reaches the server twice: still one row, counted 600 s once', async () => {
        const uid = await trialAccount();
        const recordingId = randomUUID();
        takeAtCap(uid, recordingId);
        H.nextCreate = 'twice';

        await settle(controller.stopRecording());

        expect(await rows(uid)).toEqual([
            { status: 'completed', duration: 600, idempotency_key: recordingId, lease_id: null, recording_fenced_reason: null },
        ]);
        expect(await counted(uid)).toBe(600);
    });

    it('the at-cap save lands but its answer is lost, then the take\'s save-only Retry Save: still one row, counted 600 s once', async () => {
        const uid = await trialAccount();
        const recordingId = randomUUID();
        takeAtCap(uid, recordingId);
        H.nextCreate = 'lose_answer';

        await settle(controller.stopRecording());
        expect(await rows(uid), 'the at-cap save landed although Stop never heard back').toHaveLength(1);
        expect(await counted(uid)).toBe(600);

        armSaveOnlyRetry(uid, recordingId);
        await settle(controller.retryRecordingSave());
        expect(await rows(uid)).toEqual([
            { status: 'completed', duration: 600, idempotency_key: recordingId, lease_id: null, recording_fenced_reason: null },
        ]);
        expect(await counted(uid)).toBe(600);
        // And again: a repeated Retry Save writes nothing either.
        await settle(controller.retryRecordingSave());
        expect(await rows(uid)).toHaveLength(1);
        expect(await counted(uid)).toBe(600);
    });

    it('two racing creates for the take cannot both commit: a recording id belongs to one session row', async () => {
        // A second create that passed the replay lookup before the first committed waits on the account's profile row,
        // then fails on this unique index instead of writing a second row (the race itself runs on native Postgres).
        const unique = await H.db.query<{ n: string }>(`SELECT count(*) AS n FROM pg_index i
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indrelid = 'public.sessions'::regclass AND i.indisunique AND i.indnatts = 1 AND a.attname = 'idempotency_key'`);
        expect(Number(unique.rows[0].n)).toBe(1);
        const uid = await trialAccount();
        const recordingId = randomUUID();
        takeAtCap(uid, recordingId);
        await settle(controller.stopRecording());
        const id = (await H.db.query<{ id: string }>('SELECT id FROM public.sessions WHERE user_id=$1', [uid])).rows[0].id;
        await expect(H.db.query(`INSERT INTO public.sessions (user_id, title, duration, status, idempotency_key)
            VALUES ($1, 'second create', 600, 'completed', $2)`, [uid, recordingId])).rejects.toThrow(/duplicate key|unique/i);
        expect((await H.db.query<{ id: string }>('SELECT id FROM public.sessions WHERE user_id=$1', [uid])).rows).toEqual([{ id }]);
    });

    it('two different takes are still two rows, each under its own recording id and counted once', async () => {
        const uid = await trialAccount();
        const first = randomUUID();
        takeAtCap(uid, first);
        await settle(controller.stopRecording());
        const second = randomUUID();
        takeAtCap(uid, second);
        await settle(controller.stopRecording());

        // Order-free: PGlite's clock is millisecond-grained, so two quick saves can share a created_at.
        const saved = (await rows(uid)).map((r) => [r.status, r.duration, r.idempotency_key]);
        expect(saved).toHaveLength(2);
        expect(saved).toEqual(expect.arrayContaining([['completed', 600, first], ['completed', 600, second]]));
        expect(await counted(uid)).toBe(1200);
    });

    it('control: when the at-cap save never reached the server, the Retry Save still saves the take once, as a save-only row with no lease', async () => {
        const uid = await trialAccount();
        const recordingId = randomUUID();
        takeAtCap(uid, recordingId);
        H.nextCreate = 'never_arrives';

        await settle(controller.stopRecording());
        expect(await rows(uid), 'nothing reached the server').toEqual([]);

        armSaveOnlyRetry(uid, recordingId);
        await expect(controller.retryRecordingSave()).resolves.toBe(true);

        expect(await rows(uid)).toEqual([
            { status: 'completed', duration: 600, idempotency_key: recordingId, lease_id: null, recording_fenced_reason: 'save_only' },
        ]);
        expect(await counted(uid)).toBe(600);
    });
});
