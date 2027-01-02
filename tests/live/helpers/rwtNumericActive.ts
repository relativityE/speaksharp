/**
 * G03 ACTIVE numeric check for the Open Mic (J1.b) and Focus (J3.b) journeys (PO, 2026-11-22: Option A).
 *
 * The sealed cloud-test harness check (tools/cloud-test/progress-numeric/progress-numeric.cjs) qualifies a release only by
 * the historical 5a7bf6a1 consumer bytes, so every current release is NOT RUN there. This journey-only route lives OUTSIDE the
 * sealed packet (no packet, pin or nightly aggregate change) and qualifies a release by its own git bytes:
 *  1. Source: source and served must be the same exact full SHA, and the four consumer files at that SHA (git blob bytes) must equal
 *     ONE complete sealed set below. No SHA is trusted, the historical origin included; missing, unreadable or mixed bytes are
 *     NOT_RUN (HOLD).
 *  2. Identity: both saved sessions are the owner's and carry the journey's product (`sessions.product`), and the journey bound
 *     exactly one repeat attempt.
 *  3. The persisted comparison and the rendered numbers: the same reads and the same verdicts as the harness check. The read
 *     (`readPersistedNumeric`) and the page observation mirror the harness line for line, and the verdict is the harness's own
 *     `verify`. tests/unit/rwtNumericActive.test.ts pins that parity on the harness's case matrix, so the copies cannot drift.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { savedPauseSeconds } from './rwtDeliveryMarkers';

type Answer = { result: 'PASS' | 'FAIL' | 'NOT RUN'; facts: Record<string, unknown> };
type Expected = Answer | { value: Record<string, unknown>; result?: undefined };
type Res = { data: unknown; error: unknown } | null;
type Query = PromiseLike<Res> & {
    select(columns: string): Query; eq(key: string, value: unknown): Query; order(key: string, o: { ascending: boolean }): Query;
    limit(n: number): Query; maybeSingle(): PromiseLike<Res>;
};
type Db = { from(table: string): Query };
type Row = Record<string, unknown>;
type Page = {
    waitForFunction(fn: (route: string) => boolean, arg: string, options: { timeout: number }): Promise<unknown>;
    evaluate(fn: (route: string) => unknown, arg: string): Promise<unknown>;
};
export type NumericCaseConfig = { sourceSha: unknown; servedSha: unknown; account: { id: string } };
export type NumericActiveArgs = {
    db: unknown; caseConfig: NumericCaseConfig; sourceSessionId: unknown; repeatSessionId: unknown;
    expectedAttemptId?: unknown; product?: unknown; page?: unknown;
};

const load = createRequire(import.meta.url);
const ADAPTERS = '../../../tools/cloud-test/progress-numeric/';
const harness = load(fileURLToPath(new URL(ADAPTERS + 'progress-numeric.cjs', import.meta.url))) as {
    SOURCE_SHA: string; CONSUMERS: ReadonlyArray<{ path: string; snapshotSha256: string }>;
    SELECT: { recommendation: string; attempt: string; evaluation: string };
    verify(expected: Expected, observation: unknown): Answer;
};
const pure = load(fileURLToPath(new URL(ADAPTERS + 'progressNumericSelected.cjs', import.meta.url))) as {
    PROGRESS_FORMULA_VERSION: string; TARGET_METRIC_LABELS: Record<string, string>;
    hasCompleteEligibleProgressEvidence(evaluation: unknown): boolean; toEvaluation(row: unknown): unknown;
    loadRepeatResult(db: unknown, sourceSessionId: string, source: Row, rec: Row, attempt: Row): Promise<Record<string, unknown>>;
};

/** The four consumer files, in the harness's order (frontend progress evaluation, loader, panel and writer). */
export const NUMERIC_CONSUMER_PATHS: readonly string[] = Object.freeze(harness.CONSUMERS.map((c) => c.path));

/**
 * The complete sealed sets, as each file's sha256 in NUMERIC_CONSUMER_PATHS order. The historical set is the sealed packet's own
 * d100 snapshots (read from the packet, never copied). The registered-repeat set is the #1827 source: recordProgress.ts is git
 * blob 52eec0141fa42e046a88f05d46af1bc3e5d21afd at c921a3506da0008feb523f7059e775bf774944f8 (also served at bc634c5e); the other
 * three are byte-identical to the historical set there.
 */
export const NUMERIC_SOURCE_SETS: ReadonlyArray<{ id: string; sealedAt: string; sha256: readonly string[]; fillers?: 'counted'; method?: 'same-only'; pace?: 'same-only' }> = Object.freeze([
    Object.freeze({ id: 'historical-5a7bf6a1', sealedAt: harness.SOURCE_SHA, sha256: Object.freeze(harness.CONSUMERS.map((c) => c.snapshotSha256)) }),
    Object.freeze({
        id: 'registered-repeat-c921a350', sealedAt: 'c921a3506da0008feb523f7059e775bf774944f8', sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            'f430efe3af8e23e069057b568cf7f4affdd979d81393a48710e0f785aaa7cbd4',
            '1d89559000a161393666ed667b3b9dcce80e317291118202b0110c32cbecdb73',
            'cc91f064a348e9e8205c1afb81fee3f04caa29628b7886d6482cec3b9233e1b5',
        ]),
    }),
    // ProgressPanel.tsx (#2186, #2206) and recordProgress.ts (#2157) as served at a812691c; the evaluation and loader are unchanged.
    // Neither changes what this check reads: the persisted target and evaluations, and the panel's `progress-attempt-values` line.
    Object.freeze({
        id: 'saved-cue-a812691c', sealedAt: 'a812691c68db4ee1721a7f45e2690c6079339d72', sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            'f430efe3af8e23e069057b568cf7f4affdd979d81393a48710e0f785aaa7cbd4',
            'd35065202ef0aa7a74fc0963fc976540f9077bb4e11b1884dbdfb46f32c104da',
            '0c1effa38f1b5d77d59139a8b9413cb8b43a8ea9b5697466fb4dc358633a3a11',
        ]),
    }),
    // #38 (PO 2026-12-23): the loader re-measures a filler repeat from both takes' saved maps (um, uh, ah, you know) and the panel
    // names that measurement. `fillers: 'counted'` makes the expected filler values the ones recomputed below, never the server's.
    Object.freeze({
        id: 'counted-fillers-38', sealedAt: 'the change that introduced the counted-filler repeat', fillers: 'counted' as const, sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            '187327def86e9200ed8ebf1c312aac77400b89de5f0ce33c8b8d3bf3763398e3',
            '81cec1d68127f5b40f3d1127c5b8ac349c7a4985bb215f9176d8505ee9ef1100',
            '0c1effa38f1b5d77d59139a8b9413cb8b43a8ea9b5697466fb4dc358633a3a11',
        ]),
    }),
    // PO/Sam 2026-12-24: only ProgressPanel.tsx changed. It no longer shows the older clear-delivery movement; its `progress-direction`
    // line now says which history the take has. The persisted values and the `progress-attempt-values` line this check reads are unchanged.
    Object.freeze({
        id: 'neutral-comparison-1224', sealedAt: 'the change that removed the clear-delivery movement', fillers: 'counted' as const, sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            '187327def86e9200ed8ebf1c312aac77400b89de5f0ce33c8b8d3bf3763398e3',
            '507bfab671a476325bbc0f38124f324edb0270c1ac0d79b0dc6b409afa7aee99',
            '0c1effa38f1b5d77d59139a8b9413cb8b43a8ea9b5697466fb4dc358633a3a11',
        ]),
    }),
    // #1818: takes whose fillers were counted in different ways are not compared, so the loader and the panel changed. `method: 'same-only'`
    // makes the expected filler-based comparison unavailable unless both saved takes carry the same known counting mark.
    Object.freeze({
        id: 'same-filler-method-1818', sealedAt: 'the change that marks how a take counted its fillers', fillers: 'counted' as const, method: 'same-only' as const, sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            '9cc6646485f400c0ed2c20b44e57fa33135c8d0bb3989d8b072b200b79527cae',
            'ea820d7fa9e2830140e518491c987c2d399d2b0650bf8a11ae93f20124399910',
            '0c1effa38f1b5d77d59139a8b9413cb8b43a8ea9b5697466fb4dc358633a3a11',
        ]),
    }),
    // Only ProgressPanel.tsx changed: its navigation calls are marked as not awaited for react-router 7. Nothing this check reads changed.
    Object.freeze({
        id: 'router-7-navigation-1230', sealedAt: 'the change that moved the app to react-router 7', fillers: 'counted' as const, method: 'same-only' as const, sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            '9cc6646485f400c0ed2c20b44e57fa33135c8d0bb3989d8b072b200b79527cae',
            '1d1e9adae0fe8fe8d8903ffe22afab57cc9218bb39e543d06810e950959a1a86',
            '0c1effa38f1b5d77d59139a8b9413cb8b43a8ea9b5697466fb4dc358633a3a11',
        ]),
    }),
    // PO 2027-01-01: only recordProgress.ts changed. An on-pace Open Mic take stores the words of its pause step; the persisted target and
    // evaluations, and the values this check reads, are unchanged.
    Object.freeze({
        id: 'pause-step-words-0101', sealedAt: 'the change that stores the pause step an Open Mic take gave', fillers: 'counted' as const, method: 'same-only' as const, sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            '9cc6646485f400c0ed2c20b44e57fa33135c8d0bb3989d8b072b200b79527cae',
            '1d1e9adae0fe8fe8d8903ffe22afab57cc9218bb39e543d06810e950959a1a86',
            '962c56003a5ba10796a54a86981f8088672930962bfe7664afdae2310de8d3e3',
        ]),
    }),
    // Criterion 6: pace, and the legacy score made from it, are compared only between takes measured over the same part (all of the recording,
    // or first speech to last), so the loader and the panel changed. `pace: 'same-only'` makes that comparison unavailable otherwise.
    Object.freeze({
        id: 'same-pace-method-0102', sealedAt: 'the change that compares pace only between takes that measured it the same way', fillers: 'counted' as const, method: 'same-only' as const, pace: 'same-only' as const, sha256: Object.freeze([
            'f562c249f25daaf52fc1cc5aec2b740b985a8b4200298cbc906b5053db8ceaad',
            '39f59fe2a78b06fc5c10ce04891e8141bf51f698ad284308408428ed95c31e52',
            '967df4b31a5d423e301f3b560fafd9d6f7c650f105f6a00695704cde3bc15a88',
            '962c56003a5ba10796a54a86981f8088672930962bfe7664afdae2310de8d3e3',
        ]),
    }),
]);

/** What the panel calls the counted measurement; the page's own copy is pinned to this in the unit test. */
export const COUNTED_REPEAT_LABEL = 'Fillers counted now (um, uh, ah, you know)';
const SAVED_FILLER_KEYS: readonly string[] = Object.freeze(['um', 'uh', 'ah', 'like', 'you_know', 'so', 'actually', 'oh', 'i_mean', 'basically', 'literally', 'kind_of', 'sort_of']);
const COUNTED_KEYS: readonly string[] = Object.freeze(['um', 'uh', 'ah', 'you_know']);

/** fillerMethod.ts `agreedAndSettled`: both filler steps finished over the text that was saved. The only mark that makes a zero a measurement. */
const FINISHED_COUNT: ReturnType<typeof savedFillerMethod> = 'mark-2';
/**
 * One take's counted fillers as a percent of its words. Null when the map is malformed. A total of zero is a value only with `zero`: the
 * saved evaluation is comparable and the count is saved as finished; and then all four counted words must carry their own zero.
 */
export function countedPercent(fillerCounts: unknown, words: unknown, zero?: { eligible: unknown; measurements: unknown }): number | null {
    if (!fillerCounts || typeof fillerCounts !== 'object' || Array.isArray(fillerCounts)) return null;
    const entries = Object.entries(fillerCounts as Row);
    if (entries.some(([key, n]) => !SAVED_FILLER_KEYS.includes(key) || !Number.isInteger(n) || (n as number) < 0)) return null;
    const total = entries.reduce((sum, [key, n]) => sum + (COUNTED_KEYS.includes(key) ? n as number : 0), 0);
    if (!Number.isInteger(words) || (words as number) <= 0) return null;
    if (total === 0 && !(zero?.eligible === true && savedFillerMethod(zero.measurements) === FINISHED_COUNT
        && COUNTED_KEYS.every((key) => Object.prototype.hasOwnProperty.call(fillerCounts, key)))) return null;
    return (total / (words as number)) * 100;
}

/** How a saved take counted its fillers, from its saved measurements alone: no mark = 'plain'; exactly 1 to 5 = that way of counting (fillerMethod.ts); else null, unknown. */
export function savedFillerMethod(measurements: unknown): 'plain' | `mark-${number}` | null {
    if (measurements === null || measurements === undefined) return 'plain';
    if (typeof measurements !== 'object' || Array.isArray(measurements)) return null;
    if (!Object.prototype.hasOwnProperty.call(measurements, 'fillerPass')) return 'plain';
    const mark = (measurements as Row).fillerPass;
    return typeof mark === 'number' && [1, 2, 3, 4, 5].includes(mark) ? `mark-${mark}` : null;
}

export type ReadBlob = (sha: string, file: string) => Buffer;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Git blob bytes of `file` at full commit `sha` in this checkout; throws when the object is absent. */
export const gitBlob: ReadBlob = (sha, file) =>
    execFileSync('git', ['show', `${sha}:${file}`], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024 });
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** The id of the ONE complete set all four consumer files at `sha` equal, or null. Each set is judged whole; unreadable is null. */
export function matchingNumericSet(sha: string, readBlob: ReadBlob = gitBlob, sets = NUMERIC_SOURCE_SETS): string | null {
    let actual: string[];
    try { actual = NUMERIC_CONSUMER_PATHS.map((file) => sha256(readBlob(sha, file))); } catch { return null; }
    const set = sets.find((s) => s.sha256.length === actual.length && s.sha256.every((h, i) => h === actual[i]));
    return set ? set.id : null;
}

function notRun(reason: string): never {
    const e = new Error(reason) as Error & { code: string; trustedBlocker: string };
    e.code = 'NOT_RUN'; e.trustedBlocker = reason;
    throw e;
}
function answer(result: Answer['result'], reason: string, more: Record<string, unknown> = {}): Answer {
    return { result, facts: { sourceNumericContract: true, reason, ...more } };
}

/** The active source preflight: exact full source=served, then one complete sealed set by git bytes. Throws NOT_RUN otherwise. */
export function preflightActive(c: NumericCaseConfig | undefined, options: { readBlob?: ReadBlob } = {}): { ready: true; sourceSha: string; set: string } {
    if (typeof c?.sourceSha !== 'string' || !/^[0-9a-f]{40}$/.test(c.sourceSha) || c.sourceSha !== c.servedSha) {
        notRun('G03 numeric source requires an exact full source/served binding to the same release');
    }
    const set = matchingNumericSet(c.sourceSha, options.readBlob ?? gitBlob);
    if (!set) notRun('G03 active numeric source: the four consumer files at the served release are unreadable or equal no complete sealed set');
    return { ready: true, sourceSha: c.sourceSha, set };
}

const PRODUCTS: readonly string[] = Object.freeze(['open_mic', 'focus_points']);

/**
 * The persisted comparison: recommendation, the attempt bound to this repeat and both durable evaluations. A line-for-line mirror
 * of the harness check's read after its source preflight (pinned by the parity test); run only after `preflightActive`.
 */
export async function readPersistedNumeric(args: NumericActiveArgs): Promise<Expected> {
    const db = args.db as Db, c = args.caseConfig, sourceSessionId = args.sourceSessionId as string, repeatSessionId = args.repeatSessionId as string;
    const expectedAttemptId = args.expectedAttemptId;
    const SELECT = harness.SELECT;
    if (typeof sourceSessionId !== 'string' || typeof repeatSessionId !== 'string' || sourceSessionId === repeatSessionId) notRun('G03 actual distinct saved session identities missing');
    const read = async (q: PromiseLike<Res>) => { const r = await q; if (r?.error || !r) notRun('G03 owner GET unavailable; no admin fallback'); return r.data; };
    const rec = await read(db.from('progress_recommendations').select(SELECT.recommendation).eq('source_session_id', sourceSessionId).eq('formula_version', pure.PROGRESS_FORMULA_VERSION).maybeSingle()) as Row | null;
    if (!rec) return answer('NOT RUN', 'source-recommendation-unavailable');
    if (rec.user_id !== c.account.id || rec.source_session_id !== sourceSessionId || rec.formula_version !== pure.PROGRESS_FORMULA_VERSION) return answer('FAIL', 'persisted-recommendation-identity-mismatch');
    if (!Object.prototype.hasOwnProperty.call(pure.TARGET_METRIC_LABELS, rec.target_metric as string) || !['decrease', 'increase', 'maintain'].includes(rec.target_direction as string) || !Number.isFinite(rec.target_value) || typeof rec.target_units !== 'string' || !rec.target_units.trim() || typeof rec.shown_text !== 'string' || !rec.shown_text.trim()) return answer('NOT RUN', 'source-recommendation-evidence-unavailable');
    const attempts = await read(db.from('progress_recommendation_attempts').select(SELECT.attempt).eq('recommendation_id', rec.id).order('accepted_at', { ascending: false }).limit(2)) as Row[] | null;
    if (!Array.isArray(attempts) || !attempts.length) return answer('NOT RUN', 'linked-attempt-unavailable');
    const attempt = attempts[0]; if (attempts.some((x) => x.user_id !== c.account.id || x.recommendation_id !== rec.id)) return answer('FAIL', 'persisted-attempt-owner-or-recommendation-mismatch');
    if (!Number.isFinite(Date.parse(attempt.accepted_at as string)) || (attempts[1] && (!Number.isFinite(Date.parse(attempts[1].accepted_at as string)) || Date.parse(attempts[1].accepted_at as string) >= Date.parse(attempt.accepted_at as string)))) return answer('NOT RUN', 'latest-attempt-order-ambiguous');
    if (attempt.practice_session_id !== repeatSessionId || (expectedAttemptId && attempt.id !== expectedAttemptId)) return answer('FAIL', 'stale-or-wrong-repeat-attempt');
    if (attempt.lifecycle !== 'completed' || !['moved', 'did_not_move'].includes(attempt.outcome as string)) return answer('NOT RUN', 'completed-comparable-repeat-unavailable');
    if (attempt.next_comparable_session_id !== repeatSessionId) return answer('FAIL', 'persisted-linked-comparison-is-not-this-repeat');
    const source = await read(db.from('session_progress_evaluations').select(SELECT.evaluation).eq('session_id', sourceSessionId).eq('formula_version', pure.PROGRESS_FORMULA_VERSION).maybeSingle()) as Row | null;
    if (!source) return answer('NOT RUN', 'source-evaluation-unavailable');
    if (source.user_id !== c.account.id || source.session_id !== sourceSessionId || source.formula_version !== pure.PROGRESS_FORMULA_VERSION) return answer('FAIL', 'persisted-source-evaluation-identity-mismatch');
    if (!pure.hasCompleteEligibleProgressEvidence(pure.toEvaluation(source))) return answer('NOT RUN', 'source-evaluation-ineligible-or-incomplete');
    // Exact source derivation requests the persisted next-comparable evaluation, with owner/formula identity checks around that GET;
    // no fallback to session history, rounded metrics, target_value or zero.
    let nextIntegrity: string | null = null;
    const boundDb = {
        from(table: string) {
            if (table !== 'session_progress_evaluations') notRun('G03 unexpected source read');
            let q = db.from(table);
            return {
                select() { q = q.select(SELECT.evaluation); return this; },
                eq(k: string, v: unknown) { q = q.eq(k, v); return this; },
                async maybeSingle() {
                    const r = await q.maybeSingle() as { data: Row | null; error: unknown };
                    if (r.error) notRun('G03 linked evaluation owner GET unavailable');
                    if (r.data && (r.data.user_id !== c.account.id || r.data.formula_version !== pure.PROGRESS_FORMULA_VERSION || r.data.session_id !== repeatSessionId)) {
                        nextIntegrity = 'persisted-linked-evaluation-identity-mismatch';
                        return { data: null, error: null };
                    }
                    return r;
                },
            };
        },
    };
    const value = await pure.loadRepeatResult(boundDb, sourceSessionId, source, rec, attempt);
    if (nextIntegrity) return answer('FAIL', nextIntegrity);
    return { value };
}

/**
 * The active expected values: source preflight, the journey's product, the bound attempt, both saved sessions' owner and product,
 * then the persisted read. Throws NOT_RUN (HOLD) for a missing precondition; returns a FAIL / NOT RUN answer for a wrong identity.
 */
export async function readExpectedActive(args: NumericActiveArgs, options: { readBlob?: ReadBlob } = {}): Promise<Expected> {
    const c = args?.caseConfig;
    const { set } = preflightActive(c, options);
    if (!PRODUCTS.includes(args.product as string)) notRun('G03 active numeric check needs the journey product');
    if (typeof args.expectedAttemptId !== 'string' || !args.expectedAttemptId) notRun('G03 active numeric check needs the attempt bound to this repeat');
    const { sourceSessionId, repeatSessionId } = args;
    if (typeof sourceSessionId !== 'string' || typeof repeatSessionId !== 'string' || sourceSessionId === repeatSessionId) notRun('G03 actual distinct saved session identities missing');
    const db = args.db as Db;
    for (const id of [sourceSessionId, repeatSessionId]) {
        const r = await db.from('sessions').select('id,user_id,product').eq('id', id).maybeSingle();
        if (r?.error || !r) notRun('G03 owner GET unavailable; no admin fallback');
        const row = r.data as Row | null;
        if (!row) return answer('NOT RUN', 'saved-session-unavailable');
        if (row.id !== id || row.user_id !== c.account.id) return answer('FAIL', 'saved-session-owner-mismatch');
        if (row.product !== args.product) return answer('FAIL', 'saved-session-product-mismatch');
    }
    const expected = await readPersistedNumeric(args);
    const sealed = NUMERIC_SOURCE_SETS.find((s) => s.id === set);
    const counted = sealed?.fillers === 'counted';
    // Only pace says nothing about fillers. Different or unknown counting on either side means the panel shows no values.
    if (sealed?.method === 'same-only' && !expected.result && expected.value.status === 'available' && expected.value.metric !== 'pace') {
        const methods: Array<ReturnType<typeof savedFillerMethod>> = [];
        for (const id of [sourceSessionId, repeatSessionId]) {
            const take = await db.from('sessions').select('id,user_id,pause_metrics').eq('id', id).maybeSingle();
            if (take?.error || !take) notRun('G03 filler counting method unavailable');
            const row = take.data as Row | null;
            if (row?.id !== id || row.user_id !== c.account.id) return answer('FAIL', 'counted-filler-identity-mismatch');
            methods.push(savedFillerMethod(row.pause_metrics));
        }
        if (methods[0] === null || methods[1] === null) return { value: { status: 'unavailable' } };
        if (methods[0] !== methods[1]) return { value: { status: 'unavailable', reason: FILLER_METHODS_DIFFER, marked: !methods.includes('plain') } };
    }
    // A filler comparison does not use pace. Every other one needs both takes' pace measured over the same, readable part.
    if (sealed?.pace === 'same-only' && !expected.result && expected.value.status === 'available' && expected.value.metric !== 'filler_rate') {
        const parts: Array<ReturnType<typeof savedPauseSeconds>> = [];
        for (const id of [sourceSessionId, repeatSessionId]) {
            const take = await db.from('sessions').select('id,user_id,pause_metrics,duration').eq('id', id).maybeSingle();
            if (take?.error || !take) notRun('G03 pace measuring method unavailable');
            const row = take.data as Row | null;
            if (row?.id !== id || row.user_id !== c.account.id) return answer('FAIL', 'pace-method-identity-mismatch');
            parts.push(savedPauseSeconds(row.pause_metrics, row.duration));
        }
        if (!parts[0] || !parts[1] || parts[0].method !== parts[1].method) return { value: { status: 'unavailable', reason: PACE_METHODS_DIFFER } };
    }
    if (expected.result || !counted || expected.value.metric !== 'filler_rate' || expected.value.status !== 'available') return expected;
    // Both takes are re-measured from their own saved rows, never from the page; either side uncountable means the panel shows no values.
    const percents: Array<number | null> = [];
    for (const id of [sourceSessionId, repeatSessionId]) {
        const take = await db.from('sessions').select('id,user_id,filler_counts,pause_metrics').eq('id', id).maybeSingle();
        const evaluation = await db.from('session_progress_evaluations').select(harness.SELECT.evaluation).eq('session_id', id)
            .eq('formula_version', pure.PROGRESS_FORMULA_VERSION).maybeSingle();
        if (take?.error || !take || evaluation?.error || !evaluation) notRun('G03 counted filler evidence unavailable');
        const row = take.data as Row | null, words = evaluation.data as Row | null;
        if (row?.id !== id || row.user_id !== c.account.id || words?.session_id !== id || words.user_id !== c.account.id) return answer('FAIL', 'counted-filler-identity-mismatch');
        // Only a release that compares same-method takes alone can show a zero beside another take's count, so only there is one accepted.
        percents.push(countedPercent(row.filler_counts, words.word_count, sealed?.method === 'same-only' ? { eligible: words.eligible, measurements: row.pause_metrics } : undefined));
    }
    const [before, after] = percents;
    if (before === null || after === null) return { value: { status: 'unavailable' } };
    return { value: { ...expected.value, before, after, measurement: 'counted_fillers' } };
}

/**
 * The counted measurement's page text, restated under the harness's own metric label so the verdict stays the harness's `verify`.
 * Any other label, the old "Filler rate" included, can never match.
 */
function countedObservation(observation: unknown): unknown {
    const o = observation as { text?: unknown } | null;
    if (!o || typeof o.text !== 'string') return observation;
    const text = o.text.trim(), label = `${COUNTED_REPEAT_LABEL}:`;
    return { ...o, text: text.startsWith(label) ? `${pure.TARGET_METRIC_LABELS.filler_rate}:${text.slice(label.length)}` : 'unexpected measurement label' };
}

/** The saved methods are both known and differ, so the page must show no values (#1818). */
const FILLER_METHODS_DIFFER = 'filler-methods-differ';
/** The two paces were not measured over the same readable part, so the page must show no values. Showing some is a failure; showing none stays the harness's own NOT RUN. */
const PACE_METHODS_DIFFER = 'pace-methods-differ';
/** ProgressPanel.tsx RepeatValues, for a comparison with no values; a unit test keeps the two equal. */
export const NO_VALUES_TEXT = 'The original and repeat values for this comparison are not available.';

/** The active check end to end: the expected values, then the panel the journey opened (a mirror of the harness observation). */
export async function observeActive(args: NumericActiveArgs, options: { readBlob?: ReadBlob } = {}): Promise<Answer> {
    const expected = await readExpectedActive(args, options);
    if (expected.result) return expected as Answer;
    const page = args.page as Page, sourceSessionId = args.sourceSessionId as string;
    try { await page.waitForFunction((route) => location.pathname === route && !!document.querySelector('[data-testid="progress-panel"] [data-testid="progress-direction"]') && !document.querySelector('[data-testid="progress-panel"] [data-testid="progress-loading"]'), '/progress/' + sourceSessionId, { timeout: 45000 }); } catch { return answer('NOT RUN', 'numeric-panel-not-settled'); }
    let observation: unknown;
    try { observation = await page.evaluate((route) => { const panel = document.querySelector('[data-testid="progress-panel"]'), nodes = panel ? Array.from(panel.querySelectorAll('[data-testid="progress-attempt-values"]')) : [], node = nodes[0], style = node ? getComputedStyle(node) : null; return { readable: true, pathMatches: location.pathname === route, settled: !!panel?.querySelector('[data-testid="progress-direction"]') && !panel?.querySelector('[data-testid="progress-loading"]'), count: nodes.length, visible: !!node && style?.visibility !== 'hidden' && style?.display !== 'none' && node.getClientRects().length > 0, text: node?.textContent ?? null }; }, '/progress/' + sourceSessionId); } catch { return answer('NOT RUN', 'numeric-ui-observation-unavailable'); }
    const value = (expected as { value: Record<string, unknown> }).value;
    const verdict = harness.verify(expected, value.measurement === 'counted_fillers' ? countedObservation(observation) : observation);
    // The harness has found the right, settled page and no expected values. Values shown for two methods that differ are a failure. The difference is
    // a reason only when both takes carry their own mark and the page says it has no values: a take with no mark proves nothing.
    if ((value.reason !== FILLER_METHODS_DIFFER && value.reason !== PACE_METHODS_DIFFER) || verdict.facts?.reason !== 'source-comparison-evidence-unavailable') return verdict;
    const seen = observation as { count?: unknown; visible?: unknown; text?: unknown };
    if (seen.count === 1 && seen.visible === true && String(seen.text).replace(/\s+/g, ' ').trim() === NO_VALUES_TEXT) return value.marked === true ? answer('NOT RUN', FILLER_METHODS_DIFFER) : verdict;
    return /→/.test(String(seen.text)) ? answer('FAIL', value.reason === PACE_METHODS_DIFFER ? 'values-shown-across-pace-methods' : 'values-shown-across-filler-methods') : verdict;
}
