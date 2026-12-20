// @vitest-environment jsdom
//
// #2090 — in trial, a take that reaches the 10-minute cap with no row yet is saved by Stop's at-cap create, which writes
// the row already `completed` (status_reason `technical_duration_cap`, none of the take's final metrics or next action)
// and counts its 600 s. Stop then completes that row with the take's final metrics and next action, and
// `complete_session_v2` refuses it as an idempotency conflict (40003), because a completed row may only be re-completed
// with identical fields. So the person is told the save failed although the take was saved and counted, the full-save
// Retry Save re-sends the same completion and is refused the same way, and the saved row never gets the take's metrics.
//
// Acceptance (PO via Sam): one saved take and usage counted exactly once; Stop does not report a failed save; Retry Save
// is not stuck. This file drives the REAL SpeechRuntimeController (Stop, Retry Save) and the REAL storage module
// (`saveSession`, `completeSession`) against the REAL migration chain in PGlite. Only the Supabase transport is replaced:
// each RPC runs as the same SQL function call, as the signed-in account, in its own transaction, and the transport can
// lose an answer after the server committed it or lose a request before it arrives. Cases:
// - a clean at-cap Stop: Stop resolves, the take is reported saved, nothing is left to Retry Save, one completed row
//   carrying exactly the final metrics and next action Stop sent, counted 600 s once;
// - Stop's completion lands but its answer is lost, then Retry Save: Retry Save succeeds, still one row, 600 s once;
// - Stop's completion never arrives, then Retry Save: Retry Save succeeds, one row with the take's metrics, 600 s once;
// - control: an ordinary completed take is still refused (40003) when re-completed with different metrics, and an
//   identical re-completion is still idempotent (the replay guard #2090 must not loosen).
//
// Content-free: synthetic UUIDs and synthetic fixture words only.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

type RpcAnswer = { data: unknown; error: { message: string; code?: string } | null };

const H = vi.hoisted(() => ({
    db: null as unknown as InstanceType<typeof import('@electric-sql/pglite').PGlite>,
    owner: '',
    /** How the transport treats the next create: deliver it once (default), twice, or deliver it and lose the answer. */
    nextCreate: 'once' as 'once' | 'twice' | 'lose_answer' | 'never_arrives',
    /** The same choice for the next completion. */
    nextComplete: 'once' as 'once' | 'lose_answer' | 'never_arrives',
    /** Every completion the storage module sent, in order. */
    completions: [] as Record<string, unknown>[],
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
const CANDIDATE = 'backend/supabase/migrations/20261207140000_at_cap_first_completion_2090.sql';
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
/** The #2090 migration bytes as executed (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS witness). */
const consumed: { file: string; sha256: string; beforeSha256: string; afterSha256: string }[] = [];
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
        H.completions.push(args);
        const mode = H.nextComplete;
        H.nextComplete = 'once';
        if (mode === 'never_arrives') return { data: null, error: { message: 'TypeError: Failed to fetch' } };
        const answer = await call(`SELECT public.complete_session_v2(p_session_id => $1::uuid, p_status => $2, p_final_duration => $3::int,
            p_reason => $4, p_next_action => $5::jsonb, p_total_words => $6::int, p_clarity_score => $7::float8, p_wpm => $8::float8,
            p_filler_counts => $9::jsonb, p_pause_metrics => $10::jsonb, p_final_transcript => $11) AS r`, [
            args.p_session_id, args.p_status, args.p_final_duration ?? null, args.p_reason ?? null, json(args.p_next_action),
            args.p_total_words ?? null, args.p_clarity_score ?? null, args.p_wpm ?? null, json(args.p_filler_counts),
            json(args.p_pause_metrics), args.p_final_transcript ?? null]);
        if (mode === 'lose_answer') return { data: null, error: { message: 'TypeError: Failed to fetch' } };
        return answer;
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

/** 'resolved', or the message Stop / Retry Save threw: what the person is shown as the outcome. */
const settle = (work: Promise<unknown>) => work.then(() => 'resolved', (e: unknown) => (e instanceof Error ? e.message : String(e)));

type Row = { id: string; status: string; duration: number; total_words: number | null; wpm: number | null; clarity_score: number | null;
    filler_counts: unknown; next_action_signal: unknown };
const rows = async (uid: string) => (await H.db.query<Row>(
    `SELECT id, status, duration, total_words, wpm, clarity_score, filler_counts, next_action_signal FROM public.sessions
     WHERE user_id=$1 ORDER BY created_at, id`, [uid])).rows;
const counted = async (uid: string) => Number((await H.db.query<{ s: string }>(
    'SELECT COALESCE(sum(incremental_seconds),0) AS s FROM public.usage_checkpoints WHERE user_id=$1', [uid])).rows[0].s);


const metricsOf = (r: Row) => ({ total_words: r.total_words, filler_counts: r.filler_counts, next_action_signal: r.next_action_signal });
const sentBy = (args: Record<string, unknown>) => ({
    total_words: args.p_total_words ?? null, filler_counts: args.p_filler_counts ?? null, next_action_signal: args.p_next_action ?? null,
});

describe('#2090 in trial, an at-cap Stop save is reported saved, keeps the take\'s metrics, and is counted once', () => {
    beforeAll(async () => {
        H.db = new PGlite();
        await H.db.exec(BOOTSTRAP);
        for (const file of readdirSync(DIR).filter(isProductReplayMigration).sort()) {
            const bytes = readFileSync(resolve(DIR, file));
            await H.db.exec(bytes.toString('utf8'));
            if (`backend/supabase/migrations/${file}` === CANDIDATE) {
                const beforeSha256 = sha256(bytes);
                const afterSha256 = sha256(readFileSync(resolve(process.cwd(), CANDIDATE)));
                if (afterSha256 !== beforeSha256) throw new Error('candidate migration changed while it was being applied');
                consumed.push({ file: CANDIDATE, sha256: beforeSha256, beforeSha256, afterSha256 });
            }
        }
        // Setup guard: the candidate migration was applied exactly once (a throw here fails every case below).
        if (consumed.length !== 1) throw new Error(`candidate migration consumed ${consumed.length} times, expected once`);
        await H.db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await H.db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
    }, 180_000);
    afterAll(async () => {
        await H.db?.close();
        const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
        if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
            phaseId: binding.phaseId, bindingSha256: sha256(JSON.stringify(binding)),
            consumer: 'tests/db/at-cap-stop-reports-saved-2090.integration.test.ts', consumed }));
    });

    beforeEach(() => {
        localStorage.clear();
        H.nextCreate = 'once';
        H.nextComplete = 'once';
        H.completions = [];
        H.otherRpcs = [];
        controller = SpeechRuntimeController.getInstance();
    });

    it('a clean at-cap Stop: reported saved, nothing left to Retry Save, one row with the take\'s metrics, 600 s once', async () => {
        const uid = await trialAccount();
        takeAtCap(uid, randomUUID());

        expect(await settle(controller.stopRecording()), 'Stop does not report a failed save').toBe('resolved');
        expect(useSessionStore.getState().sessionSaved, 'the take is reported saved').toBe(true);
        expect(c().pendingFullSaveRetry, 'nothing is left for Retry Save').toBeNull();

        const saved = await rows(uid);
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ status: 'completed', duration: 600 });
        expect(H.completions).toHaveLength(1);
        expect(metricsOf(saved[0]), 'the row carries the final metrics and next action Stop sent').toEqual(sentBy(H.completions[0]));
        expect(saved[0].next_action_signal, 'a completed take has its next action').not.toBeNull();
        expect(await counted(uid)).toBe(600);
    });

    it('Stop\'s completion lands but its answer is lost, then Retry Save: it succeeds, one row, 600 s once', async () => {
        const uid = await trialAccount();
        takeAtCap(uid, randomUUID());
        H.nextComplete = 'lose_answer';

        await settle(controller.stopRecording());
        expect(c().pendingFullSaveRetry, 'Stop never heard back, so Retry Save is offered').not.toBeNull();

        await expect(controller.retryRecordingSave(), 'Retry Save is not stuck').resolves.toBe(true);
        expect(useSessionStore.getState().sessionSaved).toBe(true);
        const saved = await rows(uid);
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ status: 'completed', duration: 600 });
        expect(metricsOf(saved[0])).toEqual(sentBy(H.completions[0]));
        expect(await counted(uid)).toBe(600);
    });

    it('Stop\'s completion never arrives, then Retry Save: it succeeds, one row with the take\'s metrics, 600 s once', async () => {
        const uid = await trialAccount();
        takeAtCap(uid, randomUUID());
        H.nextComplete = 'never_arrives';

        await settle(controller.stopRecording());
        expect(await rows(uid), 'the at-cap create landed before the completion was lost').toHaveLength(1);
        expect(c().pendingFullSaveRetry).not.toBeNull();

        await expect(controller.retryRecordingSave(), 'Retry Save is not stuck').resolves.toBe(true);
        expect(useSessionStore.getState().sessionSaved).toBe(true);
        expect(c().pendingFullSaveRetry).toBeNull();
        const saved = await rows(uid);
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ status: 'completed', duration: 600 });
        expect(metricsOf(saved[0])).toEqual(sentBy(H.completions[H.completions.length - 1]));
        expect(await counted(uid)).toBe(600);
    });

    it('control: an ordinary completed take still refuses a different re-completion (40003) and accepts an identical one', async () => {
        const uid = await trialAccount();
        const created = await call('SELECT public.create_session_and_update_usage($1::jsonb,$2,$3::uuid) AS r', [
            JSON.stringify({ user_id: uid, title: 'ordinary take', duration: 0, total_words: 0, engine: 'private' }), 'private', randomUUID()]);
        expect(created.error).toBeNull();
        const id = (created.data as { new_session: { id: string } }).new_session.id;
        const complete = (words: number) => call(`SELECT public.complete_session_v2(p_session_id => $1::uuid, p_status => 'completed',
            p_final_duration => 120, p_next_action => $2::jsonb, p_total_words => $3::int, p_clarity_score => 80, p_wpm => 130,
            p_filler_counts => '{}'::jsonb) AS r`, [id, JSON.stringify(NEXT_ACTION), words]);

        expect((await complete(18)).error).toBeNull();
        const same = await complete(18);
        expect(same.error).toBeNull();
        expect(same.data).toMatchObject({ success: true, idempotent: true });
        const different = await complete(19);
        expect(different.error?.code).toBe('40003');
        expect((await rows(uid)).map((r) => r.total_words)).toEqual([18]);
    });
    // Only the take's own completed save at 600 s may finalize the at-cap row: a first completion as failed, or as completed
    // with any other requested duration, would rewrite a take that is already saved and billed 600 s. The request is judged
    // as sent: an explicit 601 s is refused, not clamped to 600.
    it.each([
        ['as failed', 'failed', 600],
        ['as completed at 300 s', 'completed', 300],
        ['as completed at 599 s', 'completed', 599],
        ['as completed with an explicit 601 s', 'completed', 601],
    ] as const)('control: a first completion of an at-cap row %s is refused (40003); the take and its 600 s are unchanged', async (_label, status, duration) => {
        const uid = await trialAccount();
        const created = await call('SELECT public.create_session_and_update_usage($1::jsonb,$2,$3::uuid) AS r', [
            JSON.stringify({ user_id: uid, title: 'at-cap take', duration: 600, total_words: 0, engine: 'private' }), 'private', randomUUID()]);
        expect(created.error).toBeNull();
        const id = (created.data as { new_session: { id: string } }).new_session.id;
        const complete = (s: string, d: number) => call(`SELECT public.complete_session_v2(p_session_id => $1::uuid, p_status => $2,
            p_final_duration => $3::int, p_next_action => $4::jsonb, p_total_words => 18, p_clarity_score => 80, p_wpm => 130,
            p_filler_counts => '{}'::jsonb) AS r`, [id, s, d, s === 'completed' ? JSON.stringify(NEXT_ACTION) : null]);
        const before = await rows(uid);
        expect(before).toMatchObject([{ status: 'completed', duration: 600, next_action_signal: null }]);

        const wrong = await complete(status, duration);
        expect(wrong.error?.code, 'the wrong first completion is refused').toBe('40003');
        expect(await rows(uid)).toEqual(before);
        expect(await counted(uid)).toBe(600);

        // The refusal leaves the take's own completion possible: the completed 600 s save still lands, counted once.
        expect((await complete('completed', 600)).error).toBeNull();
        const after = await rows(uid);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({ status: 'completed', duration: 600, total_words: 18 });
        expect(after[0].next_action_signal).not.toBeNull();
        expect(await counted(uid)).toBe(600);
    });

    /** Stop's at-cap create as the signed-in account (the take's lease, when it holds one, in the same JSONB). */
    const atCapCreate = async (uid: string, lease: string | null = null) => {
        const created = await call('SELECT public.create_session_and_update_usage($1::jsonb,$2,$3::uuid) AS r', [
            JSON.stringify({ user_id: uid, title: 'at-cap take', duration: 600, total_words: 0, engine: 'private',
                ...(lease ? { lease_id: lease } : {}) }), 'private', randomUUID()]);
        expect(created.error).toBeNull();
        return (created.data as { new_session: { id: string } }).new_session.id;
    };
    const completeAt = (id: string, duration: number, words = 18) => call(`SELECT public.complete_session_v2(p_session_id => $1::uuid,
        p_status => 'completed', p_final_duration => $2::int, p_next_action => $3::jsonb, p_total_words => $4::int,
        p_clarity_score => 80, p_wpm => 130, p_filler_counts => '{}'::jsonb) AS r`, [id, duration, JSON.stringify(NEXT_ACTION), words]);

    it('control: a stored completed row shorter than 600 s with the cap reason is not the at-cap row; it is never rewritten to 600 s', async () => {
        const uid = await trialAccount();
        const id = await atCapCreate(uid);
        // The shape the first-completion check must not match: completed, the cap reason, no next action, but 599 s stored.
        await H.db.query('UPDATE public.sessions SET duration = 599 WHERE id = $1', [id]);
        const before = await rows(uid);
        expect(before).toMatchObject([{ status: 'completed', duration: 599, next_action_signal: null }]);

        for (const duration of [600, 599]) {
            const refused = await completeAt(id, duration);
            expect(refused.error?.code, `a ${duration} s completion of the short row is refused`).toBe('40003');
        }
        expect(await rows(uid), 'the short row keeps its 599 s and gets no metrics').toEqual(before);
        expect(await counted(uid), 'no usage is written for the difference').toBe(600);
    });

    it('the take\'s lease released after its save: an identical Retry Save stays idempotent, a different one is refused', async () => {
        const uid = await trialAccount();
        // Start acquires the take's lease in trial, as the real client does; Stop's at-cap create carries it.
        const lease = randomUUID();
        expect((await call("SELECT public.acquire_recording_lease($1::uuid,'c2090-take',false) AS r", [lease])).data)
            .toMatchObject({ acquired: true });
        const id = await atCapCreate(uid, lease);

        const first = await completeAt(id, 600);
        expect(first.error).toBeNull();
        expect(first.data).toMatchObject({ success: true });
        const saved = await rows(uid);
        expect(saved).toMatchObject([{ status: 'completed', duration: 600, total_words: 18 }]);

        // After the save the client releases the lease; the take's Retry Save replays the same completion afterwards.
        expect((await call('SELECT public.release_recording_lease($1::uuid) AS r', [lease])).data).toEqual({ released: true });
        const replay = await completeAt(id, 600);
        expect(replay.error).toBeNull();
        expect(replay.data).toMatchObject({ success: true, idempotent: true });
        const different = await completeAt(id, 600, 19);
        expect(different.error?.code, 'the completed row is now strict: a different completion conflicts').toBe('40003');
        expect(await rows(uid), 'one row, unchanged by the replay or the refusal').toEqual(saved);
        expect(await counted(uid), 'the 600 s are counted once').toBe(600);
    });
});
