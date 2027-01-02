/**
 * R8 (#2172): what a Private take sends from a real browser on the served build.
 *
 * Every request is judged against a closed list: exact origin, method, path, address fields, headers, body fields and their types.
 * Anything not on the list, or not read in full, is never a pass. Bodies are decoded in memory; what is kept is only stage
 * names, reason codes, field names FROM THIS LIST, and counts. No request text is ever repeated, not even a field name.
 *   - `violation`: content was seen where this take's choices do not allow it. The proof fails.
 *   - `unproven`:  something was not on the list, or could not be read. Never a pass.
 * The search for spoken words and audio is an extra control; it is not what allows a request.
 * Browser side only: this does NOT show what an Edge function sends to a provider.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { gunzipSync } from 'node:zlib';
import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import deployed from '../../../frontend/src/config/private-stt.config.json' with { type: 'json' };
import { EVENT_ALLOWLIST, EVENT_SCHEMAS, isValidForEventField } from '../../../frontend/src/services/telemetryAllowlist';
import { sanitizePrivateTelemetryProps } from '../../../frontend/src/services/transcription/privateTelemetrySanitizer';
import { CANDIDATES, type CandidateId } from '../../../frontend/src/services/transcription/candidateRegistry';
import { CONVERSION_SOURCES } from '../../../frontend/src/services/conversionVocabulary';
import { TRAFFIC_TYPES } from '../../../frontend/src/services/telemetry/trafficType';
import { PACE_PRACTICE } from '../../../frontend/src/contracts/pacePractice';
import { ACTION_CODES, COMPARATOR_CODES, METRIC_CODES, REASON_CODES, TEMPLATE_VERSIONS } from '../../../frontend/src/contracts/nextActionSignal';

export interface TakeScope {
    /** The owner's recorded choice for this take. */
    saving: boolean; coaching: boolean;
    /** The take is a Focus take, so the points the person typed may be saved. */
    focus: boolean;
    /** Everything the person is known to have said in THIS take: the fixture's words and what the page showed. Memory only. */
    heard: readonly string[];
    /** The same for every earlier take. None of it may be in anything this take sends, not even in its own saved transcript. */
    earlier: readonly string[];
    /** Exactly what the person typed in Focus setup; no other text may be in those fields. */
    typed?: readonly string[];
    /** The server's own records of this run's account and this take. Read from the database, never from a request. Memory only. */
    owned: OwnedIds;
}
const OWNED = ['take', 'lease', 'saveKey', 'session', 'focusTake', 'project', 'brief', 'point', 'recommendation', 'attempt'] as const;
/** `take`, `lease`, `saveKey` and `focusTake` are this take's alone; the rest are every record of the account. */
export type OwnedIds = Readonly<Record<(typeof OWNED)[number], ReadonlySet<string>>> & {
    /** The takes whose progress the page may open while this take is judged: this take, and the newest one saved before it. */
    readonly opened: ReadonlySet<string>;
    /** Every repeat the server recorded for this account, as `source,repeat`. */
    readonly repeats: ReadonlySet<string>;
};
type Rows = PromiseLike<{ data: unknown; error: unknown }>;
/**
 * The records the server holds for this account, and which of them are the take whose row is `takeId`. That row keeps the lease
 * and the save key the take was created with, so a request naming any other is not this take's. Refuses when a table cannot be
 * read or the row is not this account's.
 */
export async function ownedIdsOf(admin: { from(table: string): { select(columns: string): { eq(column: string, value: string): Rows } } }, uid: string, takeId: string): Promise<OwnedIds> {
    const read = async (table: string, columns: string): Promise<Array<Record<string, unknown>>> => {
        const { data, error } = await admin.from(table).select(columns).eq('user_id', uid);
        if (error || !Array.isArray(data)) throw new Error(`this run's records: ${table} could not be read (fail closed)`);
        return data as Array<Record<string, unknown>>;
    };
    const idsIn = (rows: Array<Record<string, unknown>>, column = 'id') => new Set(rows.map((row) => row[column]).filter((v): v is string => typeof v === 'string'));
    const sessions = await read('sessions', 'id,lease_id,idempotency_key,created_at,status'), take = sessions.filter((row) => row.id === takeId);
    if (take.length !== 1) throw new Error("this run's records: the take's own row was not found (fail closed)");
    const briefs = await read('objective_brief', 'id,project_id');
    const recommendations = await read('progress_recommendations', 'id,source_session_id');
    const attempts = await read('progress_recommendation_attempts', 'id,recommendation_id,next_comparable_session_id');
    // The Session page shows the progress of the newest saved take (`getSessionHistory`: completed or no status) until this one is saved.
    const at = (row: Record<string, unknown>) => Date.parse(String(row.created_at));
    const before = sessions.filter((row) => (row.status === null || row.status === 'completed') && at(row) < at(take[0]!)).sort((a, b) => at(b) - at(a)).slice(0, 1);
    const sourceOf = new Map(recommendations.map((row) => [row.id, row.source_session_id]));
    return {
        take: idsIn(take), lease: idsIn(take, 'lease_id'), saveKey: idsIn(take, 'idempotency_key'), session: idsIn(sessions),
        focusTake: idsIn((await read('objective_session', 'id,source_session_id')).filter((row) => row.source_session_id === takeId)),
        project: idsIn(briefs, 'project_id'), brief: idsIn(briefs), point: idsIn(await read('objective_brief_point', 'id')),
        recommendation: idsIn(recommendations), attempt: idsIn(attempts),
        opened: idsIn([...take, ...before]),
        repeats: new Set(attempts.filter((row) => typeof sourceOf.get(row.recommendation_id) === 'string' && typeof row.next_comparable_session_id === 'string')
            .map((row) => `${sourceOf.get(row.recommendation_id) as string},${row.next_comparable_session_id as string}`)),
    };
}
/** The exact places the served build may talk to, and the browser's own user agent. */
export interface Boundary {
    app: string; supabase: string; analytics: string; analyticsFiles: string; errors: string; errorsPath: string; agent: string;
    /** The public keys written in the served release's own scripts, and every sign-in this run's account was given. Memory only. */
    key: string; analyticsKey: string; errorsKey: string; sessions: ReadonlySet<string>;
    /** The mark of the record's own check in the take being judged. Set by `settle` alone. */
    probe?: string;
    /** The served release, every file it has (listed by `filesOf` before the first word), and every id this run's own page created. */
    release: string; files: ReadonlySet<string>; ids: Set<string>;
}
export const SERVED = {
    app: 'https://speaksharp-public.vercel.app', analytics: 'https://us.i.posthog.com', analyticsFiles: 'https://us-assets.i.posthog.com',
    errors: 'https://o4509834735190016.ingest.us.sentry.io', errorsPath: '/api/4509834753540096/envelope/',
} as const;

export interface ObservedRequest {
    method: string; url: string; headers?: Readonly<Record<string, string>>;
    /** Exact bytes; null = the request had no body; 'unreadable' = it had one the browser did not state. */
    body: Buffer | null | 'unreadable';
}
type Place = 'app' | 'server' | 'analytics' | 'analytics files' | 'errors' | 'other host';
type Stage = Place | 'recorder' | 'app files' | 'app pages' | 'analytics setup' | 'analytics click positions' | 'error reporting' | 'account' | 'reads' | 'create' | 'complete' | 'heartbeat'
    | 'checkpoint' | 'recovery' | 'progress' | 'privacy choice' | 'focus setup' | 'focus save' | 'lease' | 'app instance' | 'attribution'
    | 'coaching check at start' | 'coaching';
type Code = 'ok' | 'with_transcript' | 'address' | 'address_field' | 'header' | 'method_or_body' | 'websocket' | 'nothing_heard' | 'body_unreadable' | 'body_not_decodable'
    | 'wrong_type' | 'not_this_apps_value' | 'missing_field' | 'unknown_field' | 'unknown_event' | 'event_shape' | 'report_shape' | 'error_event' | 'focus_outside_a_focus_take'
    | 'coaching_without_the_choice' | 'transcript_while_saving_off' | 'spoken_words' | 'earlier_take_words' | 'spoken_words_in_address_or_header' | 'audio' | RecorderFault;
type RecorderFault = 'another_page_opened' | 'page_crashed' | 'other_channel_opened' | 'service_worker_opened' | 'other_target_opened' | 'worker_not_watched'
    | 'browser_record_lost' | 'record_not_live' | 'coaching_not_stopped' | 'request_not_continued' | 'other_channels_unread' | 'repeated_request'
    | 'sent_headers_unread' | 'sent_headers_unmatched' | 'file_not_in_release';
export interface Judgement { stage: Stage; verdict: 'ok' | 'violation' | 'unproven'; code: Code; /** A field name from this file's own list. */ field?: string }

// ── Field types ──────────────────────────────────────────────────────────────────────────────────────────────────────
type Type = string | { readonly [field: string]: Type } | readonly [Type];
interface Ctx { scope: TakeScope; at: Boundary }
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TIME = /^\d{4}-\d\d-\d\dT[\d:.]{5,15}(?:Z|[+-]\d\d:?\d\d)$/;
/**
 * One token: an id, code, version or model name. No spaces, so no sentence, and no unbroken part longer than 24 characters unless
 * it is an id or a release, so no speech or audio cut into encoded pieces. It guards against the app leaking speech by mistake;
 * an app that set out to hide it in ever smaller pieces is beyond what a check of shapes can rule out.
 */
const TOKEN_PART = 24;
const TOKEN = { test: (v: string): boolean => /^[\w.:/@+=-]{1,96}$/.test(v) && (UUID.test(v) || /^(?:[0-9a-f]{32}|[0-9a-f]{40})$/.test(v) || v.split(/[^A-Za-z0-9]+/).every((part) => part.length <= TOKEN_PART)) };
const VERSION = /^\d{1,5}(?:\.\d{1,6}){0,3}$/;
const ROUTE = /^\/(?:|pricing|account|terms|privacy|practice|session|progress|analytics|design|admin\/ops-status|signup|auth(?:\/(?:signup|signin|reset|continue))?|(?:progress|analytics)\/[0-9a-f-]{36})$/i;
const FILE = /^\/(?:favicon\.ico|og-image\.webp|index\.html|(?:assets|audio|models)\/(?:[\w.@-]{1,80}\/){0,5}[\w.@-]{1,120})$/;
/** The app's own next-step wording, all of it. */
const GUIDANCE: ReadonlySet<string> = new Set(['Hold this clear delivery next time', ...Object.values(PACE_PRACTICE).map((p) => p.copy)]);

/** The one model this build deploys. */
const MODEL = CANDIDATES[deployed.candidate as CandidateId];
const oneOf = (names: string) => new Set(names.split(' '));
/** Every feature flag the app asks for by name, checked against the app's own constants in the R8 test. */
export const FLAGS_READ = 'private_stt_remote_safety_kill private_stt_v4_enabled private_stt_v4_distil_enabled private_stt_v4_internal_only private_stt_v4_allowlist'.split(' ');
/** Each field that holds a short code, and every value this app sends in it. Nothing else fits, whatever it looks like. */
const LISTED: Readonly<Record<string, ReadonlySet<unknown>>> = {
    mode: oneOf('private'), product: oneOf('open_mic focus_points'), place: oneOf('browser'), provider: new Set([MODEL.engine]),
    modelName: new Set([MODEL.execution.localModelId]), engineVersion: new Set([`private_v2:${MODEL.execution.localModelId}`]),
    status: oneOf('completed failed'), lifecycle: oneOf('completed not_comparable abandoned'),
    goal: oneOf('filler_rate pace clear_delivery'), direction: oneOf('decrease increase maintain'), units: new Set(['points', ...Object.values(PACE_PRACTICE).map((p) => p.target.units)]),
    detector: oneOf('cue_v1'), formula: oneOf('objective_action_v1'), coverage: oneOf('covered partial'), decidedBy: oneOf('nli keyword'),
    metric: new Set(METRIC_CODES), comparator: new Set(COMPARATOR_CODES), action: new Set(ACTION_CODES), reason: new Set(REASON_CODES), template: new Set(TEMPLATE_VERSIONS),
    coachingVersion: oneOf('gemini_coaching_v1 gemini_coaching_focus_v1'), micStart: oneOf('mic_start_readiness'),
    register: oneOf('register'), bind: oneOf('bind'), unattributed: oneOf('resolve_unattributed'),
    // The feature flags this release reads. The analytics library adds every flag the project has on for the account; any other is unproven.
    flagName: new Set(FLAGS_READ),
    // What the two libraries write about themselves.
    startMethod: oneOf('synchronous deferred'), recordingState: oneOf('disabled lazy_loading'), defaults: oneOf('unset'),
    recorder: oneOf('v1 v2'), recorderScript: oneOf('recorder recorder-v2 posthog-recorder lazy-recorder'),
    reportLibrary: oneOf('sentry.javascript.react'), environment: oneOf('production'),
    dropReason: oneOf('before_send event_processor network_error queue_overflow ratelimit_backoff sample_rate send_error internal_sdk_error buffer_overflow'),
    dropKind: oneOf('default error transaction replay security attachment session internal profile monitor feedback span log_item'),
};
/** This run's one account, from the sign-ins it was given. */
const ownsId = (id: string, at: Boundary): boolean => [...at.sessions].some((t) => {
    try { return (JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString()) as { sub?: unknown }).sub === id; } catch { return false; }
});
/**
 * An id the analytics library made in this run: its time is this run's, and each random part is a number this page drew
 * (`w:` in `ids`). The library counts up from the first part, so one step past a drawn number is still the same draw.
 */
const DAY_MS = 86_400_000;
const libraryId = (id: string, at: Boundary): boolean => {
    const hex = id.replace(/-/g, '').toLowerCase();
    if (!UUID.test(id) || hex[12] !== '7' || Math.abs(Date.now() - parseInt(hex.slice(0, 12), 16)) > DAY_MS) return false;
    const count = parseInt(hex.slice(13, 16), 16) * 2 ** 30 + (parseInt(hex.slice(16, 24), 16) % 2 ** 30), first = Math.floor(count / 1024);
    return at.ids.has(`w:${parseInt(hex.slice(24), 16)}`) && (at.ids.has(`w:${first}`) || at.ids.has(`w:${first - 1}`));
};

type Query = Readonly<Record<string, { test(v: string): boolean }>>;
/** Every address field is on this endpoint's list, appears once, and has its own shape. */
const queryOk = (url: URL, fields: Query): boolean => {
    const all = [...url.searchParams];
    return new Set(all.map(([k]) => k)).size === all.length
        && all.every(([k, v]) => Object.prototype.hasOwnProperty.call(fields, k) && fields[k]!.test(v));
};
const PAGE_QUERY: Query = { product: /^focus-points$/, review: UUID };
/** An id in an address is this account's, or one of its records. */
const knownId = (v: string, c: Ctx): boolean => ownsId(v, c.at) || OWNED.some((kind) => c.scope.owned[kind].has(v));
const idsKnown = (text: string, c: Ctx): boolean => (text.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) ?? []).every((id) => knownId(id, c));
/** The same over a whole address, its fields read as the server reads them. */
const addressKnown = (url: URL, c: Ctx): boolean => idsKnown([url.pathname, ...[...url.searchParams].flat()].join(' '), c);
const pageOk = (value: string, c: Ctx): boolean => {
    let url: URL; try { url = new URL(value); } catch { return false; }
    return url.origin === c.at.app && ROUTE.test(url.pathname) && queryOk(url, PAGE_QUERY) && addressKnown(url, c) && url.hash === '' && url.username === '' && url.password === '';
};
const TEXT: Readonly<Record<string, (v: string, c: Ctx) => boolean>> = {
    // This take's, or this account's, by the server's own records. A lease and a save key were also made by this run's page.
    ...Object.fromEntries(OWNED.map((kind) => [`${kind}Id`, (v: string, c: Ctx) => c.scope.owned[kind].has(v) && (kind !== 'lease' && kind !== 'saveKey' || c.at.ids.has(v))])),
    pageId: (v, c) => UUID.test(v) && c.at.ids.has(v),
    uuid: (v) => UUID.test(v), // only inside a sign-in, which must also be one this run was given
    token: (v) => TOKEN.test(v), // only inside a sign-in, which must also be one this run was given
    owner: (v, c) => ownsId(v, c.at),
    libraryId: (v, c) => libraryId(v, c.at),
    person: (v, c) => ownsId(v, c.at) || libraryId(v, c.at),
    flagAnswerId: (v, c) => c.at.ids.has(v),
    release: (v, c) => v === c.at.release,
    ...Object.fromEntries(Object.entries(LISTED).map(([kind, values]) => [kind, (v: string) => values.has(v)])),
    time: (v) => TIME.test(v),
    version: (v) => VERSION.test(v),
    title: (v) => /^Session [\w ,:./+-]{6,40}$/.test(v) && Number.isFinite(Date.parse(v.slice(8))),
    holder: (v) => /^this browser(?: on \w{2,20}(?: \w{2,12})?)?$/.test(v),
    zone: (v) => /^[A-Z][A-Za-z_]{1,20}(?:\/[A-Za-z_+-]{1,30}\d{0,2}){0,2}$/.test(v),
    secret: (v) => v.length <= 400,   // the sign-in form's own fields; allowed only on the account stage
    guidance: (v) => GUIDANCE.has(v),
    point: (v, c) => c.scope.focus && (c.scope.typed ?? []).includes(v),
    transcript: (v, c) => v === '' || spoken(v, c), // `mismatch` refuses any text here while saving is off
    issuer: (v, c) => v === 'supabase' || v === `${c.at.supabase}/auth/v1`,
    project: (v) => /^[a-z]{4,24}$/.test(v),
    role: (v) => /^(?:anon|authenticated)$/.test(v),
    email: (v) => /^[\w.+-]{1,80}@[\w.-]{3,80}$/.test(v),
    empty: (v) => v === '',
    level: (v) => /^aal[12]$/.test(v),
    alg: (v) => /^(?:HS256|ES256)$/.test(v),
    jwt: (v) => v === 'JWT',
    keyId: (v) => /^[\w+/=-]{1,44}$/.test(v),
    key: (v, c) => v !== '' && v === c.at.analyticsKey,
    page: (v, c) => pageOk(v, c),
    route: (v, c) => ROUTE.test(v) && idsKnown(v, c),
    host: (v, c) => v === new URL(c.at.app).host,
    from: (v, c) => v === '$direct' || pageOk(v, c),
    fromHost: (v, c) => v === '$direct' || v === new URL(c.at.app).host,
    agent: (v, c) => v === c.at.agent,
    os: (v) => /^(?:Windows|Mac OS X|Linux|Chrome OS)$/.test(v),
    osVersion: (v) => v === '' || VERSION.test(v), // the library states none on Linux
    browser: (v) => /^(?:Chrome|Chromium)$/.test(v),
    device: (v) => v === 'Desktop',
    lang: (v) => /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(v),
    // Two random pieces the page drew, joined.
    insert: (v, c) => Array.from(v, (_, i) => i).some((i) => c.at.ids.has(`r:${v.slice(0, i)}`) && c.at.ids.has(`r:${v.slice(i)}`)),
    pageHex: (v, c) => /^[0-9a-f]{32}$/.test(v) && c.at.ids.has(v.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')),
    web: (v) => v === 'web',
    eventName: (v) => /^\${0,2}[a-z][a-z0-9_]{1,60}$/.test(v),
    code: (v) => /^[a-z][a-z_-]{1,30}$/.test(v),
    flagReason: (v) => /^(?:Matched condition set \d{1,3}|No matching condition set|Out of rollout bound|Super condition value|Holdout condition value|No group type|Feature flag is disabled)$/.test(v),
    recordingPath: (v) => v === '/s/',
    clickKind: (v) => /^(?:click|mousemove|rageclick|deadclick)$/.test(v),
    priority: (v) => /^(?:CRITICAL|HIGH|LOW)$/.test(v), // the app's own send buffer adds this and `$ts`
    sessionStatus: (v) => /^(?:ok|exited|crashed|abnormal|errored)$/.test(v),
};
const each = (type: Type, names: string): Record<string, Type> => Object.fromEntries(names.split(' ').map((n) => [`${n}?`, type]));
const counts = (names: string): Type => each('num?', names);
const FILLERS = counts('actually ah basically i_mean kind_of like literally oh so sort_of uh um you_know er hmm');
const PAUSES = counts('totalPauses averagePauseDuration longestPause pausesPerMinute silencePercentage transitionPauses extendedPauses');
/** #1818: a finished save may also carry one constant saying a complete filler pass was used. Exactly 1, and never in a checkpoint. */
/** #1818: the listed ways a take's fillers were counted (frontend/src/contracts/fillerMethod.ts). 1 is only ever a draft kept from before an update. */
const FILLER_MARK_VALUES: readonly number[] = [1, 2, 3, 4, 5];
/** `speechSpanSeconds`: a finished save's pauses were measured over this many seconds of speech (frontend/src/contracts/pauseMethod.ts). Never in a checkpoint. */
const SAVED_PAUSES: Type = { ...(PAUSES as Record<string, Type>), 'fillerPass?': 'fillerPass', 'speechSpanSeconds?': 'num' };
const ID = { p_instance_id: 'pageId' } as const;
const LEASE = { p_lease_id: 'leaseId' } as const;

/** `name?` in a key: the field may be absent. `type?`: the value may be null. */
const RPC: Readonly<Record<string, { stage: Stage; body: Type }>> = {
    create_session_and_update_usage: { stage: 'create', body: {
        p_session_data: { user_id: 'owner', title: 'title', duration: 'num', total_words: 'num', engine: 'mode', 'lease_id?': 'leaseId',
            'product?': 'product', 'save_only?': 'bool' },
        p_engine_type: 'mode', p_idempotency_key: 'saveKeyId', 'p_engine_version?': 'engineVersion?', 'p_model_name?': 'modelName?', 'p_device_type?': 'place?' } },
    complete_session_v2: { stage: 'complete', body: {
        p_session_id: 'takeId', p_status: 'status', p_final_duration: 'num?', p_reason: 'none', // a failed take's reason is free text
        p_next_action: 'next?', p_total_words: 'num?', p_clarity_score: 'num?', p_wpm: 'num?', p_filler_counts: 'fillers?',
        p_pause_metrics: 'savedPauses?', p_final_transcript: 'transcript?' } },
    heartbeat_session: { stage: 'heartbeat', body: { p_session_id: 'takeId', p_incremental_seconds: 'num' } },
    checkpoint_session: { stage: 'checkpoint', body: { p_session_id: 'takeId', p_checkpoint: { duration_seconds: 'num', total_words: 'num',
        wpm: 'num', clarity_score: 'num', filler_counts: 'fillers', pause_metrics: 'pauses' } } },
    settle_closed_tab_takes: { stage: 'recovery', body: { p_except: ['sessionId'] } },
    get_progress_obligations: { stage: 'progress', body: { p_limit: 'num', p_before_created_at: 'time?', p_before_id: 'sessionId?' } },
    record_progress_evaluation: { stage: 'progress', body: { p_session_id: 'sessionId' } },
    record_progress_recommendation: { stage: 'progress', body: { p_source_session_id: 'sessionId', p_target_metric: 'goal', p_target_direction: 'direction',
        p_target_value: 'num?', p_target_units: 'units?', p_shown_text: 'guidance?' } },
    record_recommendation_attempt: { stage: 'progress', body: { p_recommendation_id: 'recommendationId' } },
    advance_recommendation_attempt: { stage: 'progress', body: { p_attempt_id: 'attemptId', p_lifecycle: 'lifecycle', 'p_practice_session_id?': 'sessionId?',
        'p_next_comparable_session_id?': 'sessionId?' } },
    get_analytics_summary: { stage: 'progress', body: { p_user_id: 'owner' } },
    get_practice_streak: { stage: 'progress', body: {} },
    set_user_timezone: { stage: 'account', body: { p_timezone: 'zone' } },
    set_practice_privacy_choices_v1: { stage: 'privacy choice', body: { p_transcript_save: 'bool', p_ai_coaching: 'bool', p_expected_revision: 'num?' } },
    objective_start_session_v1: { stage: 'focus save', body: { p_project_id: 'projectId', p_brief_id: 'briefId', p_source_session_id: 'takeId',
        p_detector_version: 'detector', p_formula_version: 'formula', p_idempotency_key: 'takeId' } },
    objective_finalize_evidence_v1: { stage: 'focus save', body: { p_session_id: 'focusTakeId',
        p_signals: [{ brief_point_id: 'pointId', detected_at_seconds: 'num?', 'coverage?': 'coverage', 'decided_by?': 'decidedBy' }] } },
    issue_objective_project_v1: { stage: 'focus setup', body: { p_title: 'point' } },
    issue_objective_brief_v1: { stage: 'focus setup', body: { p_project_id: 'projectId', p_event_goal: 'point', p_time_budget_seconds: 'num',
        p_audience: 'point?', p_points: [{ label: 'point', cue: 'point?', is_required: 'bool' }] } },
    acquire_recording_lease: { stage: 'lease', body: { ...LEASE, p_holder_label: 'holder', p_force: 'bool' } },
    heartbeat_recording_lease: { stage: 'lease', body: LEASE },
    release_recording_lease: { stage: 'lease', body: LEASE },
    abandon_recording_start_v1: { stage: 'lease', body: LEASE },
    open_app_instance: { stage: 'app instance', body: ID },
    renew_app_instance: { stage: 'app instance', body: ID },
    close_app_instance: { stage: 'app instance', body: ID },
    release_app_instance: { stage: 'app instance', body: ID },
    handoff_app_instance: { stage: 'app instance', body: { p_from_instance_id: 'pageId', p_to_instance_id: 'pageId' } },
};
const NEXT: Type = { metric: 'metric', value: 'num?', comparator: 'comparator', actionCode: 'action', reasonCode: 'reason', templateVersion: 'template' };
const COACHING: Type = { sessionId: 'takeId', 'product?': 'product', accepted_coaching_versions: ['coachingVersion'], 'diagnostic_request_id?': 'pageId',
    'diagnostic_attempt_id?': 'pageId', 'client_attempt?': 'num', 'client_release_id?': 'release' };
const MIC_START: Type = { operation: 'micStart', leaseId: 'leaseId', consentRevision: 'num' };
/** Each shape an Edge function accepts; a body matching none is not recognized. */
const EDGE: Readonly<Record<string, { stage: Stage; bodies: readonly Type[]; bodyless?: true }>> = {
    'check-usage-limit': { stage: 'account', bodies: [{}], bodyless: true },
    'attest-session-engine': { stage: 'attribution', bodies: [
        { op: 'register', recordingKey: 'saveKeyId', expectedModel: 'modelName?' }, { op: 'bind', recordingKey: 'saveKeyId', sessionId: 'takeId' }, { op: 'unattributed', sessionId: 'takeId' },
        { sessionId: 'takeId', runtimeEvidence: { provider: 'provider', engine: 'mode', 'engine_version?': 'engineVersion?', 'model_id?': 'modelName?',
            'resolved_device?': 'place?', fallback_occurred: 'bool', cloud_used: 'bool' } }] },
    'objective-register-source': { stage: 'focus save', bodies: [{ sessionId: 'takeId' }] },
};
const AUTH: Type = { 'email?': 'secret', 'password?': 'secret', 'refresh_token?': 'secret', 'data?': {}, 'gotrue_meta_security?': {},
    'code_challenge?': 'none', 'code_challenge_method?': 'none' };

// ── Analytics and error reporting ────────────────────────────────────────────────────────────────────────────────────
const ENVELOPE = new Set('release_sha traffic_type candidate_id engine runtime_version asset_digest journey_id boot_id attempt_id attempt_seq'.split(' '));
/**
 * The exact values the app writes in an analytics field that would otherwise take any short code: the served release, the model
 * this build deploys, codes from the app's own lists, and ids this run's page created. Any other text there is unproven.
 */
const ERROR_NAMES = 'Error TypeError AbortError TimeoutError NotAllowedError NotReadableError NotFoundError FinalizationTimeoutError';
const CODES: Readonly<Record<string, ReadonlySet<unknown>>> = {
    traffic_type: new Set(TRAFFIC_TYPES), engine: new Set([MODEL.engine]), runtime_version: new Set([MODEL.runtime.version]),
    ...Object.fromEntries('candidate_id acquired_candidate_id expected_candidate_id candidate_id_observed'.split(' ').map((f) => [f, new Set([MODEL.id])])),
    ...Object.fromEntries('asset_digest asset_pin_digest'.split(' ').map((f) => [f, new Set([MODEL.assets.pinDigest])])),
    model_identity: new Set([`${MODEL.model.id}@${MODEL.model.revision ?? 'no-revision'}`]), model: new Set([MODEL.execution.localModelId]),
    engine_variant: oneOf('private_v2'), assignment_source: oneOf('default posthog_flag allowlist deterministic_override'),
    posthog_flag_key: oneOf('private_stt_v4_enabled'), browser: oneOf('chrome'), trigger: oneOf('warmup explicit-setup'),
    error_code: oneOf('network integrity unsupported aborted storage timeout release_uncertain unknown SetupError RuntimeCandidateIdentityMismatch'),
    fallback_reason: oneOf('requested_mismatch observed_missing observed_mismatch'), cache_result: oneOf('hit miss partial unobservable'),
    measurement_completeness: oneOf('complete partial unobservable'), outcome: oneOf('success failure cancelled'),
    measurement_reason_code: oneOf('timing_unavailable no_scope_declared no_entries_recorded scope_matched_nothing sizes_opaque requests_outside_scope '
        + 'requests_redirected component_shortfall coverage_unprovable'),
    previous_teardown_cause: oneOf(`IDLE TERMINATED ${ERROR_NAMES}`), transition_cause: oneOf(ERROR_NAMES), error_name: oneOf(ERROR_NAMES), start_leaf_name: oneOf(ERROR_NAMES),
    model_asset_source: oneOf('network_observed http_cache_observed cache_storage_observed mixed_cache_observed mixed_observed unknown'),
    model_fetch_failure: oneOf('access_denied not_found host_error http_error no_http_response'),
    model_setup_result: oneOf('model_ready failed_before_assets_retrieved failed_after_assets_retrieved'),
    cta_id: oneOf('mic_card_setup mic_card_primary objective_setup_primary'), evaluator_version: oneOf('keyword-ratio-v1'),
    policy_version: oneOf('newest-two'), copy_version: oneOf('newest-one'), instrumentation_version: oneOf('1259.1'),
    session_coaching_experiment: oneOf('session_live_coaching_score'), source_event: new Set(Object.keys(EVENT_ALLOWLIST)),
    source: new Set([...CONVERSION_SOURCES, 'auth_provider']),
};
const RELEASES = oneOf('release_sha release_id running_release deployed_release client_release_id');
const IDS = oneOf('journey_id boot_id attempt_id subject_boot_id subject_journey_id subject_attempt_id origin_journey_id origin_boot_id origin_attempt_id '
    + 'render_target_attempt_id diagnostic_request_id diagnostic_attempt_id control_nonce');
const exact = (field: string, value: string, c: Ctx): boolean => (RELEASES.has(field) ? value === c.at.release
    : IDS.has(field) ? c.at.ids.has(field === 'control_nonce' ? value.replace(/^pc-/, '') : value) : /(?:^|_)route$/.test(field) ? ROUTE.test(value) && idsKnown(value, c) : has(CODES, field) && CODES[field]!.has(value));
/** Rules in the app's own schema that take any value of a shape, not only listed ones. */
const OPEN_RULES = oneOf('slug uuid sha256 route');
/** The Private events the deployed model's app sends. The other model family's are not among them. */
const PRIVATE_EVENTS = oneOf('private_setup_started private_setup_succeeded private_setup_failed private_error '
    + 'private_model_acquisition_start private_model_acquisition_success private_model_acquisition_failure private_model_acquisition_cancelled');
const CAMPAIGN = ('utm_source utm_medium utm_campaign utm_content utm_term gad_source mc_cid gclid gclsrc dclid gbraid wbraid fbclid msclkid twclid li_fat_id '
    + 'igshid ttclid rdt_cid epik qclid sccid irclid _kx');
/** What posthog-js 1.298.1 states about the browser, read from what the library itself sends with this app's settings. */
const PERSON: Record<string, Type> = { '$os?': 'os', '$os_version?': 'osVersion', '$browser?': 'browser', '$browser_version?': 'num', '$device_type?': 'device',
    '$current_url?': 'page', '$host?': 'host', '$pathname?': 'route', '$referrer?': 'from', '$referring_domain?': 'fromHost', '$raw_user_agent?': 'agent',
    ...each('num', '$screen_height $screen_width $viewport_height $viewport_width') };
const FIRST: Record<string, Type> = { ...Object.fromEntries(Object.entries(PERSON).map(([k, t]) => [k.replace('$', '$initial_'), t])),
    ...each('none', CAMPAIGN.split(' ').map((n) => `$initial_${n}`).join(' ')) };
const SET: Type = { ...PERSON, 'is_internal?': 'bool' };
const SET_ONCE: Type = { ...PERSON, ...FIRST, ...each('none', CAMPAIGN) };
/** PostHog's own project settings for session recording, which the library repeats in every event. Recording itself is off in the app. */
const RECORDING: Type = { enabled: 'bool', 'endpoint?': 'recordingPath', 'recorderVersion?': 'recorder', 'version?': 'num', 'scriptConfig?': { 'script?': 'recorderScript' }, 'masking?': 'none',
    'linkedFlag?': 'none', 'triggerMatchType?': 'none', 'urlTriggers?': ['none'], 'urlBlocklist?': ['none'], 'eventTriggers?': ['none'],
    ...each('num?', 'sampleRate minimumDurationMilliseconds canvasFps canvasQuality'), ...each('bool', 'consoleLogRecordingEnabled recordCanvas'),
    'networkPayloadCapture?': { 'capturePerformance?': { ...each('bool', 'network_timing web_vitals'), 'web_vitals_allowed_metrics?': 'none' } },
    'canvasRecording?': { 'enabled?': 'bool', 'fps?': 'num?', 'quality?': 'num?' } };
const CLICK: Type = { x: 'num', y: 'num', target_fixed: 'bool', type: 'clickKind' };
const SDK: Readonly<Record<string, Type>> = { ...PERSON, 'token?': 'key', '$lib?': 'web', '$lib_version?': 'version', '$insert_id?': 'insert',
    '$browser_language?': 'lang', '$browser_language_prefix?': 'lang', '$timezone?': 'zone', '$priority?': 'priority', '$ts?': 'num', '$active_feature_flags?': ['flagName'], '$feature_flag_payloads?': {},
    '$set?': SET, '$set_once?': SET_ONCE, '$feature_flag_reason?': 'flagReason?', '$groups?': {}, '$session_recording_remote_config?': RECORDING, '$web_vitals_allowed_metrics?': 'none',
    '$session_entry_url?': 'page', '$session_entry_host?': 'host', '$session_entry_pathname?': 'route', '$session_entry_referrer?': 'from', '$session_entry_referring_domain?': 'fromHost',
    ...each('person', 'distinct_id'), ...each('owner', '$user_id'), ...each('libraryId', '$device_id $session_id $window_id $anon_distinct_id'), ...each('flagAnswerId', '$feature_flag_request_id'),
    ...each('time', '$initialization_time $last_posthog_reset'),
    ...each('startMethod', '$sdk_debug_extensions_init_method'), ...each('recordingState', '$recording_status'), ...each('defaults', '$config_defaults'), ...each('flagName', '$feature_flag'),
    ...each('flag', '$feature_flag_response $feature_flag_payload $feature_flag_bootstrapped_response $feature_flag_bootstrapped_payload $feature_flag_original_response'),
    ...each('bool', '$process_person_profile $is_identified $used_bootstrap_value $had_persisted_distinct_id $autocapture_disabled_server_side '
        + '$exception_capture_enabled_server_side $heatmaps_enabled_server_side $web_vitals_enabled_server_side $dead_clicks_enabled_server_side'),
    ...each('num?', '$lib_rate_limit_remaining_tokens $sdk_debug_retry_queue_size $time $timezone_offset $configured_session_timeout_ms '
        + '$sdk_debug_extensions_init_time_ms $feature_flag_evaluated_at $feature_flag_version $feature_flag_id '
        + '$web_vitals_LCP_value $web_vitals_INP_value $web_vitals_CLS_value $replay_sample_rate $replay_minimum_duration '
        + '$sdk_debug_replay_internal_buffer_length $sdk_debug_replay_internal_buffer_size $sdk_debug_current_session_duration $sdk_debug_session_start') };
const EVENT: Type = { 'uuid?': 'libraryId', event: 'eventName', properties: 'any', 'timestamp?': 'time', 'offset?': 'num', '$set?': SET, '$set_once?': SET_ONCE };
const FLAGS: Type = { token: 'key', distinct_id: 'person', groups: {}, '$anon_distinct_id?': 'libraryId', 'person_properties?': { ...PERSON, ...FIRST, 'is_internal?': 'bool' },
    'group_properties?': {}, 'timezone?': 'zone' };
const SDK_EVENTS = new Set(['$identify', '$set', '$web_vitals', '$feature_flag_called', 'account_identified', '$$heatmap']);
const SDK_FIELDS = { v: /^2$/, config: /^true$/, ip: /^[01]$/, _: /^\d{10,16}$/, ver: VERSION, compression: /^(?:gzip-js|base64)$/, beacon: /^1$/, retry_count: /^\d{1,2}$/ } as const;
const REPORT_HEAD: Type = { 'event_id?': 'pageHex', 'sent_at?': 'time', 'sdk?': { name: 'reportLibrary', version: 'version' } };
const REPORT_ITEM: Readonly<Record<string, Type>> = {
    session: { sid: 'pageHex', init: 'bool', started: 'time', timestamp: 'time', status: 'sessionStatus', errors: 'num', 'did?': 'owner?', 'duration?': 'num?',
        attrs: { 'release?': 'release', 'environment?': 'environment', 'user_agent?': 'agent' } },
    client_report: { timestamp: 'num', discarded_events: [{ reason: 'dropReason', category: 'dropKind', quantity: 'num' }] },
};

const record = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const has = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);
const typeAt = (shape: Type | null, key: string): Type | null => (shape && typeof shape === 'object' && !Array.isArray(shape)
    ? (shape as Record<string, Type>)[has(shape, key) ? key : `${key}?`] ?? null : null);
type Bad = { code: Code; field?: string; violation?: true };

/** Null when `value` has exactly this type; else a reason and, where it helps, the list's own field name. */
function mismatch(value: unknown, type: Type, c: Ctx): Bad | null {
    if (Array.isArray(type)) {
        if (!Array.isArray(value)) return { code: 'wrong_type' };
        for (const item of value) { const bad = mismatch(item, (type as readonly [Type])[0], c); if (bad) return bad; }
        return null;
    }
    if (typeof type === 'object') {
        if (!record(value)) return { code: 'wrong_type' };
        for (const [key, expected] of Object.entries(type as Record<string, Type>)) {
            const optional = key.endsWith('?'), name = optional ? key.slice(0, -1) : key;
            if (!has(value, name)) { if (!optional) return { code: 'missing_field', field: name }; continue; }
            const bad = mismatch(value[name], expected, c);
            if (bad) return { ...bad, field: bad.field ?? name };
        }
        return Object.keys(value).every((key) => typeAt(type, key) !== null) ? null : { code: 'unknown_field' };
    }
    const nullable = (type as string).endsWith('?'), kind = nullable ? (type as string).slice(0, -1) : type as string;
    if (kind === 'any') return null; // judged by its own rules
    if (value === null) return nullable || kind === 'none' || kind === 'flag' ? null : { code: 'wrong_type' };
    if (kind === 'none') return { code: 'wrong_type' };
    if (kind === 'num') return typeof value === 'number' && Number.isFinite(value) ? null : { code: 'wrong_type' };
    if (kind === 'bool' || kind === 'flag') return typeof value === 'boolean' ? null : { code: 'wrong_type' };
    if (kind === 'next') return mismatch(value, NEXT, c);
    if (kind === 'fillers') return mismatch(value, FILLERS, c);
    if (kind === 'pauses') return mismatch(value, PAUSES, c);
    if (kind === 'savedPauses') return mismatch(value, SAVED_PAUSES, c);
    if (kind === 'fillerPass') return FILLER_MARK_VALUES.includes(value as number) ? null : { code: 'wrong_type' };
    if (typeof value !== 'string') return { code: 'wrong_type' };
    if (kind === 'transcript' && value !== '' && !c.scope.saving) return { code: 'transcript_while_saving_off', violation: true };
    return TEXT[kind]!(value, c) ? null : { code: 'wrong_type' };
}

// ── Content that may not leave ───────────────────────────────────────────────────────────────────────────────────────
const RUN = 5;
const wordsOf = (text: string): string[] => text.normalize('NFKC').toLowerCase().replace(/[’']/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function runsOf(texts: readonly string[]): Set<string> {
    const runs = new Set<string>();
    for (const text of texts) { const w = wordsOf(text); for (let i = 0; i + RUN <= w.length; i += 1) runs.add(w.slice(i, i + RUN).join(' ')); }
    return runs;
}
const said = (text: string, runs: Set<string>): boolean => { for (const run of runsOf([text])) if (runs.has(run)) return true; return false; };
/**
 * Text that can be this take's words: short, in pieces no longer than a word, and mostly words the person said or the page showed.
 * Audio encoded as text, whole or in pieces, fails this: what is left of 3,000 characters holds less than a tenth of a second.
 */
const spoken = (text: string, c: Ctx): boolean => {
    const heard = new Set(c.scope.heard.flatMap(wordsOf)), words = wordsOf(text);
    return text.length <= 3_000 && text.split(/\s+/).every((piece) => piece.length <= 40) && words.filter((w) => heard.has(w)).length * 2 >= words.length;
};
const AUDIO = /RIFF....WAVE|data:audio|audio\/(?:wav|wave|x-wav|webm|ogg|mpeg|mp4|pcm|l16)|[A-Za-z0-9+/]{4000,}/s;
/**
 * Every string in a value, keys included, and whether spoken words may be in it. They may only by position: a string the matched
 * endpoint's own shape calls the transcript (while saving is on) or a typed Focus point. The same field name anywhere else may
 * not hold them, and no string anywhere may hold audio.
 */
function* strings(value: unknown, type: Type | null, c: Ctx): Generator<{ text: string; words: boolean }> {
    if (typeof value === 'string') {
        const words = (type === 'transcript?' && c.scope.saving) || ((type === 'point' || type === 'point?') && TEXT.point!(value, c));
        yield { text: value, words };
        return;
    }
    if (Array.isArray(value)) {
        if (value.length >= 32 && value.every((v) => typeof v === 'number')) yield { text: 'data:audio', words: false }; // a long run of samples
        for (const v of value) yield* strings(v, Array.isArray(type) ? (type as readonly [Type])[0] : null, c);
        return;
    }
    if (record(value)) for (const [k, v] of Object.entries(value)) { yield { text: k, words: false }; yield* strings(v, typeAt(type, k), c); }
}

const ok = (stage: Stage, code: Code = 'ok'): Judgement => ({ stage, verdict: 'ok', code });
const unproven = (stage: Stage, code: Code, field?: string): Judgement => ({ stage, verdict: 'unproven', code, ...(field ? { field } : {}) });
const violation = (stage: Stage, code: Code): Judgement => ({ stage, verdict: 'violation', code });
const typed = (stage: Stage, value: unknown, type: Type, c: Ctx): Judgement => {
    const bad = mismatch(value, type, c);
    return !bad ? ok(stage) : bad.violation ? violation(stage, bad.code) : unproven(stage, bad.code, bad.field);
};

const utf8 = (b: Buffer): string => new TextDecoder('utf-8', { fatal: true }).decode(b);
/** JSON as sent: plain, gzipped, or the analytics library's one-field form (`data=` base64). */
function jsonOf(body: Buffer): unknown {
    const text = utf8(body.length > 2 && body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body, { maxOutputLength: 8 * 1024 * 1024 }) : body);
    if (!text.startsWith('data=')) return JSON.parse(text);
    const form = [...new URLSearchParams(text)];
    if (form.length !== 1) throw new Error('form');
    return JSON.parse(utf8(Buffer.from(form[0]![1], 'base64')));
}

function judgeAnalytics(parsed: unknown, c: Ctx): Judgement {
    const stage = 'analytics';
    let stageSeen: Stage = stage;
    const events = Array.isArray(parsed) ? parsed : [parsed];
    if (events.length === 0) return unproven(stage, 'event_shape');
    for (const e of events) {
        const bad = mismatch(e, EVENT, c);
        if (bad) return unproven(stage, bad.code, bad.field);
        const { event, properties } = e as { event: string; properties: unknown };
        if (!record(properties)) return unproven(stage, 'event_shape');
        const isPrivate = event.startsWith('private_');
        if (isPrivate ? !PRIVATE_EVENTS.has(event) : !has(EVENT_ALLOWLIST, event) && !SDK_EVENTS.has(event)) return unproven(stage, 'unknown_event');
        // The product's own projection must leave a Private event exactly as it was sent.
        const own: Record<string, unknown> = isPrivate ? sanitizePrivateTelemetryProps(properties) : {};
        const rules = (EVENT_SCHEMAS as Record<string, Record<string, { kind: string }>>)[event] ?? {};
        // Where the pointer clicked or moved, by page address: positions only, and counted apart so it is never unnoticed.
        const clicks = event === '$$heatmap' && record(properties.$heatmap_data) ? Object.entries(properties.$heatmap_data) : [];
        for (const [page, points] of clicks) {
            const wrong = pageOk(page, c) ? mismatch(points, [CLICK], c) : { code: 'wrong_type' as const };
            if (wrong) return unproven('analytics click positions', wrong.code);
        }
        if (clicks.length > 0) stageSeen = 'analytics click positions';
        for (const [key, value] of Object.entries(properties)) {
            if (key === '$heatmap_data' && clicks.length > 0) continue;
            const type = key.startsWith('$feature/') && LISTED.flagName!.has(key.slice(9)) ? 'flag' : typeAt(SDK, key);
            if (type) {
                const wrong = mismatch(value, type, c);
                if (wrong) return unproven(stage, wrong.code, wrong.field ?? (has(SDK, `${key}?`) ? key : undefined));
                continue;
            }
            const listed = ENVELOPE.has(key) || has(own, key);
            if (listed ? has(own, key) && own[key] !== value : !isValidForEventField(event, key, value)) return unproven(stage, listed ? 'wrong_type' : 'unknown_field');
            const open = listed || (has(rules, key) && OPEN_RULES.has(rules[key]!.kind));
            if (open && value !== null && typeof value !== 'number' && typeof value !== 'boolean' && !(typeof value === 'string' && exact(key, value, c))) {
                return unproven(stage, 'not_this_apps_value', has(CODES, key) || RELEASES.has(key) || IDS.has(key) ? key : undefined);
            }
        }
    }
    return ok(stageSeen);
}

/** A Sentry envelope: one header line, then a header and a body per item. An error's own text is free, so it is never a pass. */
const linesOf = (body: Buffer): unknown[] => utf8(body).split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as unknown);
function judgeReport(lines: readonly unknown[], c: Ctx): Judgement {
    const stage = 'error reporting';
    if (lines.length < 3 || lines.length % 2 === 0) return unproven(stage, 'report_shape');
    const kinds = lines.filter((_l, i) => i % 2 === 1).map((h) => (record(h) ? h.type : null));
    if (kinds.includes('event')) return unproven(stage, 'error_event');
    const head = mismatch(lines[0], REPORT_HEAD, c);
    if (head) return unproven(stage, head.code, head.field);
    for (const [i, kind] of kinds.entries()) {
        const type = typeof kind === 'string' && has(REPORT_ITEM, kind) ? REPORT_ITEM[kind]! : null;
        const bad = type ? mismatch(lines[i * 2 + 1], { type: 'token', 'length?': 'num' }, c) ?? mismatch(lines[i * 2 + 2], type, c) : { code: 'report_shape' as const };
        if (bad) return unproven(stage, bad.code, 'field' in bad ? bad.field : undefined);
    }
    return ok(stage);
}

// ── Where a request may go ───────────────────────────────────────────────────────────────────────────────────────────
/**
 * Every read the app sends, whole: table, columns, filters, order and size, as the app writes them. Only the named slots vary, and
 * each holds an id, a time or a page size, so no part of a read's address can carry words. The R8 test compares this list with the
 * app's own source.
 */
const SLOT: Readonly<Record<string, string>> = {
    id: UUID.source.slice(1, -1), pair: `${UUID.source.slice(1, -1)},${UUID.source.slice(1, -1)}`, time: TIME.source.slice(1, -1), size: '(?:20|50)',
    // The comparison group the server gives a take: engine, its version, its model, the formula and the mode. All but the mode are fixed.
    group: `private\\|private_v2:${MODEL.execution.localModelId}\\|${MODEL.execution.localModelId}\\|clarity_v1\\|(?:freeform|objective)`,
};
const ROW = 'id,user_id,title,duration,total_words,wpm,clarity_score,filler_counts,pause_metrics,next_action_signal,created_at,engine,engine_version,model_name,device_type,status,attribution_status,transcript_state,product';
const OLDER = (columns: string): string => columns.replace(',transcript_state', '');
const SAVED = 'or=(status.is.null,status.eq.completed)', FORMULA = 'formula_version=eq.clarity_v1';
const GRADES = 'session_id,eligible,exclusion_reasons,clarity_raw,filler_count,error_marker_count,wpm,word_count,cohort_key,baseline_session_id,previous_comparable_session_id';
const TIP = 'target_metric,target_direction,target_value,target_units,shown_text,source_metric_value';
const ATTEMPT = 'id,user_id,recommendation_id,lifecycle,outcome,practice_session_id,next_comparable_session_id';
const PAIR_COLUMNS = 'id,filler_counts,pause_metrics,duration';
export const READS: Readonly<Record<string, readonly string[]>> = {
    sessions: [
        ...[ROW, OLDER(ROW)].flatMap((c) => [`select=${c}&user_id=eq.<id>&${SAVED}&order=created_at.desc&offset=0&limit=<size>`, `select=${c},transcript&id=eq.<id>`]),
        'select=*&user_id=eq.<id>&order=created_at.desc&limit=<size>', 'select=*&id=eq.<id>', `select=*&user_id=eq.<id>&${SAVED}`,
        'select=id,ai_suggestions&id=eq.<id>', 'select=id,created_at&id=eq.<id>', 'select=id,created_at&id=in.(<ids>)', 'select=product&id=eq.<id>',
        'select=id,created_at,interrupted_metrics&user_id=eq.<id>&status=in.(active,failed)&interrupted_metrics=not.is.null&order=created_at.desc&limit=2',
        `select=created_at&user_id=eq.<id>&${SAVED}&order=created_at.asc&limit=1`,
        `select=id,created_at,duration,status,ai_suggestions&user_id=eq.<id>&${SAVED}&order=created_at.desc&limit=1`,
        'select=id,session_progress_evaluations!session_id!inner(cohort_key)&or=(created_at.lt.<time>,and(created_at.eq.<time>,id.lt.<id>))'
            + `&session_progress_evaluations.${FORMULA}&session_progress_evaluations.eligible=eq.true&session_progress_evaluations.cohort_key=neq.<group>&limit=1`,
        'select=product,next_action_signal,wpm,duration,pause_metrics&id=eq.<id>&user_id=eq.<id>', 'select=id,user_id,created_at,status,product,pause_metrics,filler_counts&user_id=eq.<id>&id=in.(<ids>)',
        'select=id,created_at,user_id,status,product,pause_metrics,filler_counts,next_action_signal,wpm,duration&user_id=eq.<id>&id=in.(<ids>)', 'select=id,user_id,product,pause_metrics&user_id=eq.<id>&id=in.(<ids>)',
        ...['', ',product'].map((more) => `select=id,ai_suggestions,transcript_state,next_action_signal,duration,wpm,pause_metrics${more}&id=eq.<id>`),
        // #38 (PO 2026-12-23): one take's counted words, and the two takes of one repeat. Bound to this account by `boundToOwner`.
        'select=id,filler_counts&user_id=eq.<id>&id=eq.<id>', 'select=id,filler_counts&user_id=eq.<id>&id=in.(<pair>)',
        // #1818: the same two takes with the measurements that say how each one's fillers were counted and its pace measured.
        `select=${PAIR_COLUMNS}&user_id=eq.<id>&id=in.(<pair>)`,
    ],
    user_profiles: ['select=*&id=eq.<id>'],
    user_goals: ['select=*&user_id=eq.<id>'],
    user_filler_words: ['select=*&user_id=eq.<id>', 'select=*&user_id=eq.<id>&order=created_at.desc'],
    practice_privacy_choices: ['select=transcript_save,ai_coaching,consent_version,choice_revision&user_id=eq.<id>'],
    session_progress_evaluations: [
        `select=${GRADES}&session_id=eq.<id>&${FORMULA}`, `select=${GRADES}&${FORMULA}&session_id=in.(<ids>)`, 'select=id&session_id=eq.<id>',
        'select=eligible,exclusion_reasons&session_id=eq.<id>&order=evaluated_at.desc&limit=1',
        'select=session_id,user_id,eligible,cohort_key,duration_seconds,word_count,clarity_raw,filler_count,error_marker_count,wpm,previous_comparable_session_id,baseline_session_id'
            + `&user_id=eq.<id>&session_id=eq.<id>&${FORMULA}`,
        // Aligned delivery assessment removes derived clarity/error-marker columns; same exact ownership and formula filters.
        'select=session_id,user_id,eligible,cohort_key,duration_seconds,word_count,filler_count,wpm,previous_comparable_session_id,baseline_session_id'
            + `&user_id=eq.<id>&session_id=eq.<id>&${FORMULA}`,
        `select=session_id,user_id,eligible,exclusion_reasons,duration_seconds,wpm,cohort_key&${FORMULA}&user_id=eq.<id>&session_id=in.(<ids>)`,
        `select=session_id,user_id,eligible,clarity_raw,duration_seconds,filler_count,error_marker_count,wpm,word_count,cohort_key&${FORMULA}&user_id=eq.<id>&session_id=in.(<ids>)`,
        'select=eligible,word_count,filler_count,error_marker_count,wpm,clarity_raw,cohort_key,engine,engine_version,model_name,attribution_status,sessions!session_id(product,next_action_signal,wpm,duration,pause_metrics)'
            + `&session_id=eq.<id>&${FORMULA}`,
    ],
    progress_recommendations: [`select=id,${TIP}&source_session_id=eq.<id>&${FORMULA}`, `select=id,user_id,source_session_id,${TIP}&id=eq.<id>&${FORMULA}`, `select=id&source_session_id=eq.<id>&${FORMULA}`],
    progress_recommendation_attempts: [
        'select=id,lifecycle,outcome,next_comparable_session_id&recommendation_id=eq.<id>&order=accepted_at.desc&limit=1',
        ...['', ',practised_tip'].map((more) => `select=${ATTEMPT}${more}&practice_session_id=eq.<id>&user_id=eq.<id>&lifecycle=in.(completed,not_comparable)`),
        'select=registered_session_id,registration_required&id=eq.<id>', 'select=id,recommendation_id,lifecycle&recommendation_id=eq.<id>&lifecycle=eq.pending&limit=2',
        'select=id,lifecycle,outcome,practice_session_id,next_comparable_session_id&id=eq.<id>',
    ],
    objective_brief: ['select=project_id,event_goal&id=eq.<id>'],
    objective_brief_point: ['select=id,label,cue,sort_order&brief_id=eq.<id>&order=sort_order.asc', 'select=id,label,sort_order&brief_id=eq.<id>&order=sort_order.asc'],
    objective_evidence: ['select=brief_point_id,verdict,detected_at_seconds,coverage,decided_by&session_id=eq.<id>', 'select=brief_point_id,verdict,detected_at_seconds,coverage&session_id=eq.<id>', 'select=brief_point_id,verdict,detected_at_seconds&session_id=eq.<id>'],
    objective_session: ['select=id,brief_id&source_session_id=eq.<id>&order=created_at.desc&limit=1'],
    objective_source_recording: ['select=session_id&session_id=eq.<id>'],
};
const READ_SHAPES = new Map(Object.entries(READS).map(([table, reads]) => [table, reads.map((read) => new RegExp(`^${read.split(/<(\w+)>/)
    .map((part, i) => (i % 2 === 0 ? part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : part === 'ids' ? `${SLOT.id}(?:,${SLOT.id}){0,9}` : SLOT[part]!)).join('')}$`))]));
/** The read in full, and written the one way the app's library writes it: spelling a letter as a code would be a way to say more. */
const readOk = (table: string, url: URL): boolean => {
    const asked = [...url.searchParams].map(([k, v]) => `${k}=${v}`).join('&');
    return READ_SHAPES.get(table)!.some((shape) => shape.test(asked)) && url.search === `?${new URLSearchParams([...url.searchParams]).toString()}`;
};

/**
 * 2026-12-23: a read of an account's counted words names THIS run's account as its owner, and only takes meant for that read:
 *  - one take: the take being judged, or the newest one saved before it (the Session page's own card);
 *  - two takes: exactly one repeat the server recorded, its source first, and that source one of the takes above;
 *  - the visible history: takes the server holds for the account, each once.
 * A known id of another kind (a lease, a brief, the account itself), an owned but unrelated take, or a take's id in the owner's
 * place is refused, though every id is one this run knows.
 */
const boundToOwner = (table: string, url: URL, c: Ctx): boolean => {
    const owner = url.searchParams.get('user_id'), take = url.searchParams.get('id'), select = url.searchParams.get('select') ?? '';
    if (table !== 'sessions' || owner === null || take === null || !select.split(',').includes('filler_counts')) return true;
    const ids = take.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) ?? [];
    if (!owner.startsWith('eq.') || !ownsId(owner.slice(3), c.at) || ids.length === 0 || new Set(ids).size !== ids.length
        || !ids.every((id) => c.scope.owned.session.has(id))) return false;
    if (select === PAIR_COLUMNS && ids.length !== 2) return false;
    if (select !== 'id,filler_counts' && select !== PAIR_COLUMNS) return true;
    return c.scope.owned.opened.has(ids[0]!) && (ids.length === 1 || c.scope.owned.repeats.has(ids.join(',')));
};

/** A listed place for one method: its stage, whether it carries a body, and that body's shape (`type`) or own rule (`rule`). */
interface Route { stage: Stage; body: 'never' | 'always' | 'either'; type?: Type; rule?: (parsed: unknown, c: Ctx) => Judgement }
const placeOf = (url: URL, at: Boundary): Place => (url.origin === at.app ? 'app' : url.origin === at.supabase ? 'server' : url.origin === at.analytics ? 'analytics'
    : url.origin === at.analyticsFiles ? 'analytics files' : url.origin === at.errors ? 'errors' : 'other host');

function routeOf(method: string, url: URL, c: Ctx): Route | 'address' | 'address_field' | 'method_or_body' {
    const path = url.pathname, place = placeOf(url, c.at), read = method === 'GET' || method === 'HEAD', post = method === 'POST';
    if (url.hash !== '' && place !== 'app') return 'address';
    const listed = (onlyFor: boolean, fields: Query, route: Route) => (!onlyFor ? 'method_or_body' : !queryOk(url, fields) ? 'address_field' : route);
    if (place === 'app') {
        // The app asks for its files by name alone. Only the record's own check adds a query, and only this take's exact mark.
        if (FILE.test(path)) return listed(read, path === '/favicon.ico' ? { v: { test: (v) => v !== '' && v === c.at.probe } } : {}, { stage: 'app files', body: 'never' });
        return ROUTE.test(path) && addressKnown(url, c) ? listed(read, PAGE_QUERY, { stage: 'app pages', body: 'never' }) : 'address';
    }
    if (place === 'analytics') {
        if (path === '/flags/') return listed(post, SDK_FIELDS, { stage: 'analytics setup', body: 'always', type: FLAGS });
        return path === '/e/' || path === '/i/v0/e/' ? listed(post, SDK_FIELDS, { stage: 'analytics', body: 'always', rule: judgeAnalytics }) : 'address';
    }
    if (place === 'analytics files') {
        const route: Route = { stage: 'analytics setup', body: 'never' };
        if (/^\/static\/(?:web-vitals|surveys|dead-clicks-autocapture)\.js$/.test(path)) return listed(method === 'GET', { v: VERSION }, route);
        return new RegExp(`^/array/${c.at.analyticsKey}/config(?:\\.js)?$`).test(path) ? listed(method === 'GET', SDK_FIELDS, route) : 'address';
    }
    if (place === 'errors') {
        return path === c.at.errorsPath ? listed(post, { sentry_version: /^7$/, sentry_key: new RegExp(`^${c.at.errorsKey}$`), sentry_client: /^sentry\.javascript\.react\/\d+\.\d+\.\d+$/ },
            { stage: 'error reporting', body: 'always', rule: (parsed) => judgeReport(parsed as unknown[], c) }) : 'address';
    }
    if (place !== 'server') return 'address';

    if (path === '/auth/v1/user') return listed(method === 'GET', {}, { stage: 'account', body: 'never' });
    if (path === '/auth/v1/logout') return listed(post, { scope: /^(?:global|local|others)$/ }, { stage: 'account', body: 'never' });
    if (path === '/auth/v1/signup') return listed(post, {}, { stage: 'account', body: 'always', type: AUTH });
    if (path === '/auth/v1/token') return listed(post, { grant_type: /^(?:password|refresh_token)$/ }, { stage: 'account', body: 'always', type: AUTH });
    const rpc = /^\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(path)?.[1];
    if (rpc) return has(RPC, rpc) ? listed(post, {}, { stage: RPC[rpc]!.stage, body: 'always', type: RPC[rpc]!.body }) : 'address';
    const table = /^\/rest\/v1\/([a-z0-9_]+)$/.exec(path)?.[1];
    // Tables the signed-in pages only READ. A write to any of them is not recognized.
    if (table) return !READ_SHAPES.has(table) ? 'address' : !read ? 'method_or_body' : !readOk(table, url) || !addressKnown(url, c) || !boundToOwner(table, url, c) ? 'address_field' : { stage: 'reads', body: 'never' };
    const edge = /^\/functions\/v1\/([a-z0-9-]+)$/.exec(path)?.[1];
    if (edge === 'get-ai-suggestions') return listed(post, {}, { stage: 'coaching', body: 'always', rule: (parsed) => {
        const atStart = record(parsed) && parsed.operation === 'mic_start_readiness';
        const result = typed(atStart ? 'coaching check at start' : 'coaching', parsed, atStart ? MIC_START : COACHING, c);
        return c.scope.saving && c.scope.coaching ? result : violation(result.stage, 'coaching_without_the_choice');
    } });
    if (!edge || !has(EDGE, edge)) return 'address';
    const known = EDGE[edge]!;
    return listed(post, {}, { stage: known.stage, body: known.bodyless ? 'either' : 'always', rule: (parsed) => {
        const results = known.bodies.map((type) => typed(known.stage, parsed, type, c));
        return results.find((x) => x.verdict === 'ok') ?? results[0]!;
    } });
}

// ── What a request may say outside its address and body ──────────────────────────────────────────────────────────────
/** A server-signed key or sign-in: its own two readable parts hold only listed claims, and its signature has that kind's fixed length. */
const CLAIMS: Type = { 'iss?': 'issuer', 'ref?': 'project', 'role?': 'role', 'aud?': 'role', 'sub?': 'uuid', 'session_id?': 'uuid', 'jti?': 'uuid', 'email?': 'email',
    'phone?': 'empty', 'aal?': 'level', 'amr?': [{ method: 'code', timestamp: 'num' }], 'is_anonymous?': 'bool', ...each('num', 'iat exp nbf'),
    'app_metadata?': { 'provider?': 'code', 'providers?': ['code'], 'canary?': 'bool', 'ct_run?': each('token', 'repository workflow runId runAttempt role') },
    'user_metadata?': { 'email?': 'email', 'sub?': 'uuid', ...each('bool', 'email_verified phone_verified') } };
const signed = (v: string, c: Ctx): boolean => {
    const [head, claims, signature, ...more] = v.split('.');
    if (!head || !claims || !signature || more.length > 0) return false;
    try {
        const read = (part: string): unknown => JSON.parse(utf8(Buffer.from(part, 'base64url')));
        const kind = read(head);
        return mismatch(kind, { alg: 'alg', typ: 'jwt', 'kid?': 'keyId' }, c) === null && mismatch(read(claims), CLAIMS, c) === null
            && new RegExp(`^[\\w-]{${(kind as { alg: string }).alg === 'HS256' ? 43 : 86}}$`).test(signature);
    } catch { return false; }
};
/** Only the release's own key and this run's own sign-ins. One that merely looks right, or belongs to someone else, is refused. */
const ownKey = (v: string, c: Ctx): boolean => v !== '' && v === c.at.key;
const ownSignIn = (v: string, c: Ctx): boolean => c.at.sessions.has(v) && signed(v, c);
/**
 * Every file the served release has: the built ones its own page and scripts name, and the fixed ones its commit tracks (`tracked`).
 * Read before this run's account exists, so no request made here can repeat anything a person said. A redirect is not followed.
 */
export async function filesOf(app: string, tracked: readonly string[]): Promise<Set<string>> {
    const files = new Set<string>(), tried = new Set<string>();
    const named = (text: string) => [...text.matchAll(/["'`(=](?:\/?assets\/|\.\/)((?:[\w.@-]{1,80}\/){0,5}[\w.@-]{1,120}\.[a-z0-9]{2,5})(?=["'`)])/g)].map((m) => `/assets/${m[1]!}`);
    const page = await fetch(`${app}/`, { redirect: 'error' });
    if (!page.ok) throw new Error('the served page could not be read (fail closed)');
    for (let next = named(await page.text()); next.length > 0;) {
        const batch = [...new Set(next)].filter((path) => !tried.has(path));
        next = (await Promise.all(batch.map(async (path) => {
            tried.add(path);
            const answer = await fetch(`${app}${path}`, { redirect: 'error' });
            // A name in a script that the release does not have gets an error or the app's own page.
            if (!answer.ok || /^text\/html/i.test(answer.headers.get('content-type') ?? 'text/html')) return [];
            files.add(path);
            if (/\.(?:m?js|css)$/.test(path)) return named(await answer.text());
            await answer.body?.cancel();
            return [];
        }))).flat();
    }
    const fixed = tracked.map((path) => path.replace(/^frontend\/public\//, '/')).filter((path) => FILE.test(path));
    if (![...files].some((f) => f.endsWith('.js')) || !fixed.some((f) => f.startsWith('/models/'))) throw new Error("the release's own file list is incomplete (fail closed)");
    return new Set([...files, ...fixed, '/index.html']);
}
/** Every analytics and error-report key written in these scripts. */
export const analyticsKeysIn = (scripts: readonly string[]): string[] => [...new Set(scripts.flatMap((text) => text.match(/\bphc_\w{3,64}\b/g) ?? []))];
export const errorKeysIn = (scripts: readonly string[]): string[] => [...new Set(scripts.flatMap((text) => [...text.matchAll(/https:\/\/([0-9a-f]{32})@/g)].map((m) => m[1]!)))];
/** Every public app key written in these scripts: the new kind, or an old one whose own role is the anonymous one. */
export const publicKeysIn = (scripts: readonly string[]): string[] => [...new Set(scripts.flatMap((text) =>
    [...text.matchAll(/\bsb_publishable_[\w-]{20,60}|\beyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]{43}(?![\w-])/g)].filter(([, claims]) => {
        if (!claims) return true;
        try { return (JSON.parse(utf8(Buffer.from(claims, 'base64url'))) as { role?: unknown }).role === 'anon'; } catch { return false; }
    }).map(([key]) => key)))];
/** This account's own sign-in, from the app's own storage; null when it is absent or another account's. */
export function signInOf(entries: ReadonlyArray<{ key: string; value: string }>, uid: string): string | null {
    for (const { value } of entries.filter((e) => /^sb-[\w-]+-auth-token$/.test(e.key))) {
        try {
            const token = (JSON.parse(value) as { access_token: string }).access_token;
            if (uid !== '' && (JSON.parse(utf8(Buffer.from(token.split('.')[1]!, 'base64url'))) as { sub?: unknown }).sub === uid) return token;
        } catch { /* not a sign-in */ }
    }
    return null;
}
/** The analytics library's own cookie: who, which visit, and the first page. Nothing else may be in a cookie. */
const cookieOk = (v: string, c: Ctx): boolean => {
    const own = new RegExp(`^ph_${c.at.analyticsKey}_posthog=([^;\\s]{1,2000})$`).exec(v)?.[1];
    if (!own) return false;
    try {
        const { $sesid: visit, ...rest } = JSON.parse(decodeURIComponent(own)) as Record<string, unknown>;
        return mismatch(rest, { 'distinct_id?': 'person', '$epp?': 'bool', '$session_is_sampled?': 'bool?', '$initial_person_info?': { r: 'from', u: 'page' } }, c) === null
            && (visit === undefined || (Array.isArray(visit) && visit.length === 3 && ['num?', 'libraryId?', 'num?'].every((t, i) => mismatch(visit[i], t, c) === null)));
    } catch { return false; }
};
const MEDIA = new Set(('*/* application/json application/vnd.pgrst.object+json application/xhtml+xml application/xml application/signed-exchange text/html text/css '
    + 'image/avif image/webp image/apng image/svg+xml image/*').split(' '));
type Says = (v: string, c: Ctx) => boolean;
const is = (shape: RegExp): Says => (v) => shape.test(v);
/** Sent by the browser itself, as a real Chromium states them. */
const BROWSER_HEADERS: Readonly<Record<string, Says>> = {
    accept: (v) => v.split(',').every((part) => { const [media, ...rest] = part.split(';'); return MEDIA.has(media!) && rest.every((x) => /^(?:q=0\.\d|v=b3)$/.test(x)); }),
    'accept-language': is(/^[a-z]{2,3}(?:-[A-Z]{2})?(?:,[a-z]{2,3}(?:-[A-Z]{2})?;q=0\.\d){0,5}$/),
    'accept-encoding': is(/^(?:identity;q=1, \*;q=0|gzip, deflate(?:, br)?(?:, zstd)?)$/),
    'cache-control': is(/^(?:no-cache|max-age=0)$/), pragma: is(/^no-cache$/), 'upgrade-insecure-requests': is(/^1$/), range: is(/^bytes=\d{1,12}-(?:\d{1,12})?$/),
    origin: (v, c) => v === c.at.app,
    referer: (v, c) => pageOk(v, c) || (v.startsWith(`${c.at.app}/`) && FILE.test(v.slice(c.at.app.length))),
    'user-agent': (v, c) => v === c.at.agent,
    'sec-ch-ua': is(/^"(?:Chromium|Google Chrome|Not[^"\w]{1,2}A[^"\w]{1,2}Brand)";v="\d{1,3}"(?:, "(?:Chromium|Google Chrome|Not[^"\w]{1,2}A[^"\w]{1,2}Brand)";v="\d{1,3}"){0,2}$/),
    'sec-ch-ua-mobile': is(/^\?0$/), 'sec-ch-ua-platform': is(/^"(?:Linux|macOS|Windows|Chrome OS)"$/),
    'sec-fetch-mode': is(/^(?:cors|no-cors|navigate|same-origin)$/), 'sec-fetch-site': is(/^(?:none|same-origin|same-site|cross-site)$/),
    'sec-fetch-dest': is(/^[a-z]{4,14}$/), 'sec-fetch-user': is(/^\?1$/),
    // Added on the way out, so only the browser's report of what it SENT holds them.
    connection: is(/^keep-alive$/), 'content-length': is(/^\d{1,9}$/), priority: is(/^u=[0-7](?:, i)?$/), 'sec-fetch-storage-access': is(/^(?:none|inactive|active)$/),
    'if-none-match': is(/^(?:W\/)?"[0-9a-f]{16,64}"$/), 'if-modified-since': is(/^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/),
    'content-type': is(/^(?:application\/json|application\/x-www-form-urlencoded|text\/plain)(?:; ?charset=utf-8)?$/i),
};
/** Added by the app and its server library, to the app's own server only. */
const SERVER_HEADERS: Readonly<Record<string, Says>> = {
    apikey: ownKey, authorization: (v, c) => v.startsWith('Bearer ') && (ownKey(v.slice(7), c) || ownSignIn(v.slice(7), c)),
    'x-client-info': is(/^supabase-js-web\/\d{1,2}\.\d{1,3}\.\d{1,3}$/), 'x-supabase-api-version': is(/^\d{4}-\d\d-\d\d$/),
    'accept-profile': is(/^public$/), 'content-profile': is(/^public$/), prefer: is(/^(?:return=(?:minimal|representation)|count=exact)(?:,(?:return=(?:minimal|representation)|count=exact))?$/),
    'x-speaksharp-app-instance': is(UUID), 'x-speaksharp-engine-type': is(/^private$/),
};
/** Null when every header is on this place's list and has its own shape; else the finding. A name nobody listed is never repeated. */
function headerProblem(r: ObservedRequest, place: Place, c: Ctx): Judgement | null {
    const known = (name: string): Says | undefined => (has(BROWSER_HEADERS, name) ? BROWSER_HEADERS[name] : place === 'server' && has(SERVER_HEADERS, name) ? SERVER_HEADERS[name] : undefined);
    const asked: Readonly<Record<string, Says>> = { 'access-control-request-method': is(/^(?:GET|HEAD|POST)$/), 'access-control-request-headers': (v) => v.split(',').every((name) => known(name) !== undefined) };
    for (const [sent, value] of Object.entries(r.headers ?? {})) {
        const name = sent.toLowerCase();
        const says = known(name) ?? (name === 'cookie' && place === 'app' ? cookieOk : r.method.toUpperCase() === 'OPTIONS' && has(asked, name) ? asked[name] : undefined);
        if (!says?.(value, c)) return unproven(place, 'header', says ? name : undefined);
    }
    return null;
}

/** Judge one request for this take. Pure. */
export function judgeRequest(r: ObservedRequest, scope: TakeScope, at: Boundary): Judgement {
    let url: URL;
    try { url = new URL(r.url); } catch { return unproven('other host', 'address'); }
    const c: Ctx = { scope, at }, place = placeOf(url, at), method = r.method.toUpperCase();
    const earlier = runsOf(scope.earlier), own = runsOf(scope.heard), runs = new Set([...own, ...earlier]);
    if (own.size === 0) return unproven(place, 'nothing_heard'); // without the take's words the extra control is empty
    // Names as well as values, each side read as one text, so words split over several fields still run on.
    const outside = [[decodeURIComponent(url.pathname.replace(/%(?![0-9a-f]{2})/gi, '%25')), ...[...url.searchParams].flat()], Object.entries(r.headers ?? {}).flat()]
        .map((parts) => parts.join(' '));
    if (outside.some((text) => AUDIO.test(text))) return violation(place, 'audio');
    if (outside.some((text) => said(text, runs))) return violation(place, 'spoken_words_in_address_or_header');
    if (url.protocol === 'ws:' || url.protocol === 'wss:') return unproven(place, 'websocket');
    const readable = Buffer.isBuffer(r.body) && r.body.length > 0;

    // The browser's own permission check before a cross-site call: no body, and only for a call that is itself on the list.
    if (method === 'OPTIONS') {
        const asked = ['POST', 'GET', 'HEAD'].map((m) => routeOf(m, url, c)).find((x): x is Route => typeof x === 'object');
        return r.body !== null || place === 'app' || !asked ? unproven(place, r.body === null ? 'address' : 'method_or_body') : headerProblem(r, place, c) ?? ok(place);
    }
    const route = routeOf(method, url, c), listed = typeof route === 'object' ? route : null;
    let parsed: unknown;
    if (readable) {
        const bytes = r.body as Buffer;
        if (bytes.subarray(0, 4).toString('latin1') === 'RIFF') return violation(place, 'audio');
        try { parsed = place === 'errors' ? linesOf(bytes) : jsonOf(bytes); } catch { return unproven(place, 'body_not_decodable'); }
        for (const { text, words } of strings(parsed, listed?.type ?? null, c)) {
            if (AUDIO.test(text)) return violation(place, 'audio');
            if (!words && said(text, runs)) return violation(place, 'spoken_words');
            if (said(text, earlier)) return violation(place, 'earlier_take_words');
        }
    }
    if (r.body === 'unreadable') return unproven(place, 'body_unreadable');
    const header = headerProblem(r, place, c);
    if (header) return header;
    if (!listed) return unproven(place, route as 'address' | 'address_field' | 'method_or_body');
    if (readable ? listed.body === 'never' : listed.body === 'always') return unproven(place, 'method_or_body');
    if (listed.stage === 'focus setup' && !scope.focus) return unproven('focus setup', 'focus_outside_a_focus_take');
    if (!readable) return ok(listed.stage);
    const result = listed.rule ? listed.rule(parsed, c) : typed(listed.stage, parsed, listed.type!, c);
    return result.verdict === 'ok' && result.stage === 'complete' && (parsed as Record<string, unknown>).p_final_transcript ? ok('complete', 'with_transcript') : result;
}

/** What every take of this kind must have been SEEN to do; a stage that was not seen is unproven, never assumed. */
export const requiredStages = (scope: Pick<TakeScope, 'saving' | 'coaching' | 'focus'>): readonly Stage[] => ['create', 'complete', 'lease', 'analytics',
    ...(scope.coaching ? ['coaching check at start', 'coaching'] as const : []), ...(scope.focus ? ['focus setup', 'focus save'] as const : [])];

export interface EgressReport {
    verdict: 'proven' | 'unproven' | 'violation';
    requests: number; stages: Record<string, number>; findings: Record<string, number>; missing: string[];
}
export function reportOf(judgements: readonly Judgement[], scope: TakeScope, extra: readonly Judgement[] = []): EgressReport {
    const all = [...judgements, ...extra];
    const tally = (keys: string[]) => keys.reduce<Record<string, number>>((m, k) => ({ ...m, [k]: (m[k] ?? 0) + 1 }), {});
    const seen = new Set(judgements.filter((j) => j.verdict === 'ok').map((j) => j.stage));
    const missing: string[] = requiredStages(scope).filter((s) => !seen.has(s));
    if (scope.saving && !judgements.some((j) => j.stage === 'complete' && j.code === 'with_transcript')) missing.push('complete with the saved transcript');
    const bad = all.filter((j) => j.verdict !== 'ok');
    return {
        verdict: bad.some((j) => j.verdict === 'violation') ? 'violation' : bad.length > 0 || missing.length > 0 ? 'unproven' : 'proven',
        requests: judgements.length, stages: tally(judgements.map((j) => j.stage)), missing,
        findings: tally(bad.map((j) => `${j.verdict}: ${j.stage}: ${j.code}${j.field ? ` (${j.field})` : ''}`)),
    };
}

// ── The browser's own record ─────────────────────────────────────────────────────────────────────────────────────────
interface Sent { url: string; method: string; headers: Record<string, string>; hasPostData?: boolean; postDataEntries?: { bytes?: string }[] }
export type Send = (method: string, params?: object) => Promise<unknown>;
export type Message = { id?: number; error?: unknown; method?: string; params?: Record<string, unknown> };

/** How long a worker, or the browser holding a request, has to answer before the take is unproven. */
const CHILD_REPLY_MS = 10_000;
const ENDED_NOTICE_MS = 500;
/** What became of asking one worker to turn its HTTP cache off. `ended`: it was gone before it answered. */
export type WorkerCache = 'asked' | 'acked' | 'refused' | 'ended';

/**
 * What one page session and every worker below it announces, each worker watched as soon as it is attached. `by` names the session: the page
 * is 1, and request ids are unique within a session only.
 */
export function watchTargets(root: Send, onMessage: (by: number, message: Message) => void,
    onFault: (fault: 'worker_not_watched' | 'other_target_opened') => void,
    /**
     * The model-reuse witness only; the privacy proof passes nothing and stays strict: any worker that does not answer is a fault.
     * `toleratesEnded`: a worker that ended before it answered is not a fault (the caller must then hear Target.detachedFromTarget and
     * check what that worker asked for elsewhere). `onWorkerCache`: every worker is also asked to turn its HTTP cache off.
     * `onWorkerWatched`: the browser's own target id of each worker, so the caller can hear from the browser that this worker is gone.
     */
    { toleratesEnded = false, onWorkerCache, onWorkerWatched }: { toleratesEnded?: boolean; onWorkerCache?: (by: number, state: WorkerCache) => void; onWorkerWatched?: (by: number, targetId: string) => void } = {}): (message: Message) => void {
    let watched = 0;
    type Watch = { by: number; read: (message: Message) => void; end: () => void };
    const watch = (send: Send): Watch => {
        const children = new Map<string, Watch>(), by = watched += 1;
        // A worker that ends takes the workers it started with it, and no message says so for each of them.
        const end = () => { for (const child of children.values()) child.end(); children.clear(); };
        return { by, end, read: (message: Message) => {
            const { method, params = {} } = message;
            onMessage(by, message);
            if (method === 'Target.receivedMessageFromTarget') {
                const { sessionId, message } = params as { sessionId: string; message: string };
                children.get(sessionId)?.read(JSON.parse(message) as Message);
            } else if (toleratesEnded && method === 'Target.detachedFromTarget') {
                const sessionId = String(params.sessionId);
                children.get(sessionId)?.end();
                children.delete(sessionId);
            } else if (method === 'Target.attachedToTarget') {
                const { sessionId, targetInfo } = params as { sessionId: string; targetInfo: { type: string; targetId?: string } };
                let id = 0, ended = false, answered = false;
                const waiting = new Map<number, (reply: Message) => void>();
                // Settles on the worker's OWN reply, not on the browser having passed the message along.
                const sendChild: Send = (m, p = {}) => new Promise((resolve, reject) => {
                    const mine = id += 1;
                    const timer = setTimeout(() => { waiting.delete(mine); reject(new Error('no reply')); }, CHILD_REPLY_MS);
                    waiting.set(mine, (reply) => { waiting.delete(mine); clearTimeout(timer); if (reply.error) reject(new Error('refused')); else resolve(undefined); });
                    send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: mine, method: m, params: p }) }).catch(reject);
                });
                const worker = targetInfo.type === 'worker';
                // An audio worklet has no network of its own; any other kind of target is outside this record.
                if (!worker && !/worklet/.test(targetInfo.type)) onFault('other_target_opened');
                const onChild = worker ? watch(sendChild) : null;
                const cache = onChild ? onWorkerCache : undefined, self = onChild?.by ?? 0;
                cache?.(self, 'asked');
                if (onChild && targetInfo.targetId) onWorkerWatched?.(self, targetInfo.targetId);
                children.set(sessionId, {
                    by: self,
                    read: (message) => { if (message.id === undefined) onChild?.read(message); else waiting.get(message.id)?.(message); },
                    end: () => { ended = true; if (!answered) cache?.(self, 'ended'); onChild?.end(); },
                });
                void (async () => {
                    if (worker) {
                        await sendChild('Network.enable');
                        if (cache) await sendChild('Network.setCacheDisabled', { cacheDisabled: true })
                            .then(() => { answered = true; cache(self, 'acked'); }, () => { if (!ended) { answered = true; cache(self, 'refused'); } });
                        await sendChild('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
                    }
                    await sendChild('Runtime.runIfWaitingForDebugger');
                    // One that ended first owes no answer. It may still have run: Playwright watches the same workers and lets
                    // them go on its own, so what they asked for has to be checked against Playwright's list by the caller.
                })().catch(async () => {
                    // A send can fail a moment before the browser announces that the worker ended.
                    if (toleratesEnded && !ended) await new Promise((resolve) => { setTimeout(resolve, ENDED_NOTICE_MS); });
                    if (!ended) onFault('worker_not_watched');
                });
            }
        } };
    };
    return watch(root).read;
}

/**
 * Two records from the browser itself, joined on the browser's own request id:
 *   - Fetch: every request the page and its workers (nested and blob workers too) make, paused, with its exact bytes;
 *   - Network: the same requests as announced by the page and by each worker, and the headers the browser then really SENT for
 *     each, cookies included. Those are the headers judged. One that cannot be matched to its exact request proves nothing.
 * A request announced but never paused is judged as unread if it had a body. A worker runs only after it has itself confirmed
 * it is being watched; no confirmation, no proof.
 * Coaching and the coaching check at Start are read, then stopped BEFORE the network, so no provider is asked.
 */
export class EgressRecorder {
    private readonly paused: Array<ObservedRequest & { id: string; kept?: boolean }> = [];
    /** The headers really sent, in order, by request id; and the ids the browser answered from its own cache. */
    private readonly wire: Array<{ id: string; headers: Record<string, string> }> = [];
    private readonly cached = new Set<string>();
    /** `by`: which DevTools session (the page's, or one worker's) announced it. Ids are unique within a session only. */
    private readonly announced: Array<{ id: string; by: number; request: Sent }> = [];
    private readonly sockets: string[] = [];
    private readonly faults = new Set<RecorderFault>();
    private cdp: CDPSession | null = null;
    private stopping = false;
    /** Commands the browser has not answered yet, each with the fault it leaves if it never does. */
    private readonly waiting = new Map<object, RecorderFault>();
    /** Coaching requests the browser CONFIRMED stopped before the network: the check at Start, and the request itself. */
    readonly stopped = { atStart: 0, coaching: 0 };

    constructor(private readonly context: BrowserContext, private readonly page: Page, private readonly at: Boundary) {}

    async start(): Promise<void> {
        this.context.on('page', () => { this.faults.add('another_page_opened'); });
        this.context.on('serviceworker', () => { this.faults.add('service_worker_opened'); });
        this.page.on('websocket', (ws) => { this.sockets.push(ws.url()); }); // the page's and every worker's, from their first line
        this.page.on('crash', () => { this.faults.add('page_crashed'); });
        // Channels neither record describes. Counted only; nothing about them is read. WebTransport: see `webTransportsIn`.
        await this.page.exposeFunction('__r8OtherChannel', () => { this.faults.add('other_channel_opened'); });
        await this.page.addInitScript(() => {
            const w = window as unknown as Record<string, unknown> & { __r8OtherChannel: () => void; __r8Id: (id: string) => void };
            // Every id and random number the page draws is noted, and unchanged, so an id in a request is known to be this run's own.
            const id = crypto.randomUUID?.bind(crypto), numbers = crypto.getRandomValues.bind(crypto), random = Math.random;
            if (id) crypto.randomUUID = () => { const made = id(); w.__r8Id(made); return made; };
            crypto.getRandomValues = (into) => {
                const made = numbers(into);
                if (made instanceof Uint32Array && made.length <= 64) w.__r8Id([...made].map((n) => `w:${n}`).join(' '));
                return made;
            };
            Math.random = () => { const made = random(); w.__r8Id(`r:${made.toString(36).substring(2, 10)}`); return made; };
            for (const name of ['RTCPeerConnection', 'SharedWorker']) {
                const Real = w[name] as (new (...a: unknown[]) => object) | undefined;
                if (Real) w[name] = new Proxy(Real, { construct(target, args) { w.__r8OtherChannel(); return new target(...args); } });
            }
        });
        const cdp = await this.context.newCDPSession(this.page);
        this.cdp = cdp;
        const raw = cdp as unknown as { send: Send; on(event: string, handler: (params: Record<string, unknown>) => void): void };
        const lost = () => { if (!this.stopping) this.faults.add('browser_record_lost'); };
        raw.on('Inspector.detached', lost);
        raw.on('close', lost);
        raw.on('Runtime.bindingCalled', ({ name, payload }) => { if (name === '__r8Id') for (const id of String(payload).split(' ')) this.at.ids.add(id); });
        await raw.send('Runtime.enable');
        await raw.send('Runtime.addBinding', { name: '__r8Id' });
        // The answer to the flags question carries the id the library repeats in its events.
        this.page.on('response', (answer) => {
            if (answer.url().startsWith(`${this.at.analytics}/flags/`)) void answer.json().then((v: { requestId?: unknown }) => { this.at.ids.add(String(v.requestId)); }, () => undefined);
        });
        raw.on('Fetch.requestPaused', (params) => { this.onPaused(raw.send.bind(cdp), params); });
        const onMessage = this.watch(raw.send.bind(cdp));
        for (const method of ['Network.requestWillBeSent', 'Network.requestWillBeSentExtraInfo', 'Network.requestServedFromCache', 'Network.responseReceived', 'Network.webSocketCreated', 'Target.attachedToTarget', 'Target.receivedMessageFromTarget']) raw.on(method, (params) => onMessage({ method, params }));
        await raw.send('Network.enable');
        await raw.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
        await raw.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
    }

    /** One page or worker: keep what it announces. */
    private watch(send: Send): (message: Message) => void {
        return watchTargets(send, (by, { method, params = {} }) => {
            if (method === 'Network.requestWillBeSent') {
                const { requestId, request } = params as { requestId: string; request: Sent };
                if (!/^(?:data|blob|about):/.test(request.url)) this.announced.push({ id: requestId, by, request });
            } else if (method === 'Network.requestWillBeSentExtraInfo') {
                const { requestId, headers } = params as { requestId: string; headers: Record<string, string> };
                this.wire.push({ id: requestId, headers });
            } else if (method === 'Network.requestServedFromCache' || (method === 'Network.responseReceived' && (params.response as { fromDiskCache?: boolean }).fromDiskCache)) {
                this.cached.add(String(params.requestId));
            } else if (method === 'Network.webSocketCreated') {
                this.sockets.push(String(params.url));
            }
        }, (fault) => { if (fault !== 'worker_not_watched' || !this.stopping) this.faults.add(fault); });
    }

    private onPaused(send: Send, params: Record<string, unknown>): void {
        const e = params as { requestId: string; networkId?: string; request: Sent };
        let coaching = false;
        try { const u = new URL(e.request.url); coaching = e.request.method === 'POST' && u.pathname.startsWith('/functions/v1/get-ai-suggestions'); } catch { /* judged below */ }
        const entries = e.request.postDataEntries ?? [];
        const body = entries.length > 0 && entries.every((x) => Boolean(x.bytes)) ? Buffer.concat(entries.map((x) => Buffer.from(x.bytes!, 'base64')))
            : entries.length > 0 || e.request.hasPostData ? 'unreadable' as const : null;
        const fault = coaching ? 'coaching_not_stopped' as const : 'request_not_continued' as const;
        const command = {};
        this.waiting.set(command, fault);
        (coaching ? send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }) : send('Fetch.continueRequest', { requestId: e.requestId })).then(() => {
            if (coaching) this.stopped[Buffer.isBuffer(body) && body.includes('"mic_start_readiness"') ? 'atStart' : 'coaching'] += 1;
        }, () => { this.faults.add(fault); }).finally(() => { this.waiting.delete(command); });
        if (/^(?:data|blob|about):/.test(e.request.url)) return;
        this.paused.push({ id: e.networkId ?? '', method: e.request.method, url: e.request.url, headers: e.request.headers, body, kept: coaching });
    }

    /** Whether a request to this path has been seen since the last `settle`. */
    saw(path: string): boolean {
        return this.paused.some((x) => { try { return new URL(x.url).pathname === path; } catch { return false; } });
    }

    /**
     * Announced but never paused, matched on id, method AND address, so one hop of a redirect (which keeps its id) never stands
     * for another. A hop that repeats all three cannot be told from its twin, so it is `repeated` and nothing is claimed for it.
     */
    private unpaused(): { sent: Array<ObservedRequest & { id: string; kept?: boolean }>; repeated: boolean } {
        const hop = (id: string, r: { method: string; url: string }) => `${id} ${r.method} ${r.url}`;
        const paused = this.paused.filter((x) => x.id !== '').map((x) => hop(x.id, x)), announced = this.announced.map((x) => hop(x.id, x.request));
        const seen = new Set(paused);
        return {
            sent: this.announced.filter((_, i) => !seen.has(announced[i])).map(({ id, request: r }) => ({ id, method: r.method, url: r.url, headers: r.headers, body: r.hasPostData ? 'unreadable' as const : null })),
            repeated: seen.size !== paused.length || new Set(announced).size !== announced.length,
        };
    }

    /**
     * Each request with the headers really sent for it. A report belongs to a request when it carries its id, names its host and
     * contradicts neither its method nor its address where the connection states them. It counts only one to one: exactly one
     * report fits the request, and that report fits no other request. Redirect hops share an id, so a report that names only the
     * host cannot tell them apart and nothing is claimed; nor for an id that two sessions used. Stopped requests and those the
     * browser answered from its own cache were never sent, so they have none (a cache answer does not say which hop it was for).
     * Chromium gives no report for the script FILE of a worker that a worker started, so that is unproven too; the engine this
     * proof runs starts its thread workers from memory, with no request.
     */
    private asSent(): { all: ObservedRequest[]; faults: RecorderFault[] } {
        const faults = new Set<RecorderFault>(), used = new Set<object>();
        const group = <T extends { id: string }>(list: readonly T[]): Map<string, T[]> => list.reduce((m, x) => m.set(x.id, [...(m.get(x.id) ?? []), x]), new Map<string, T[]>());
        const ownOf = (r: ObservedRequest): Record<string, string> => {
            const url = new URL(r.url);
            return { ':authority': url.host, host: url.host, ':method': r.method, ':path': url.pathname + url.search, ':scheme': url.protocol.slice(0, -1) };
        };
        const requests = [...this.paused, ...this.unpaused().sent].map((r) => ({ id: r.id, r, kept: r.kept, own: ownOf(r) }));
        const reports = this.wire.map((x) => ({ id: x.id, stated: Object.entries(x.headers).map(([name, value]) => [name.toLowerCase(), value] as const) }));
        const hops = group(requests), sent = group(reports), sessions = group(this.announced);
        const fits = (report: (typeof reports)[number], own: Record<string, string>): boolean => {
            const placed = report.stated.filter(([name]) => has(own, name));
            return placed.some(([name]) => name === ':authority' || name === 'host') && placed.every(([name, value]) => value === own[name]);
        };
        const all = requests.map(({ id, r, kept, own }): ObservedRequest => {
            const siblings = hops.get(id) ?? [], mine = (sent.get(id) ?? []).filter((x) => fits(x, own));
            const oneSession = new Set((sessions.get(id) ?? []).map((x) => x.by)).size <= 1;
            if (id !== '' && oneSession && mine.length === 1 && siblings.filter((x) => fits(mine[0], x.own)).length === 1) {
                used.add(mine[0]);
                if (kept) faults.add('coaching_not_stopped');
                return { ...r, headers: Object.fromEntries(mine[0].stated.filter(([name]) => !has(own, name))) };
            }
            if (kept ? mine.length > 0 : !(this.cached.has(id) && siblings.length === 1 && oneSession)) faults.add(kept ? 'coaching_not_stopped' : 'sent_headers_unread');
            return r;
        });
        if (used.size < reports.length) faults.add('sent_headers_unmatched');
        return { all, faults: [...faults] };
    }

    /** Everything seen since the last call, judged for this take. Bodies are dropped when it returns. */
    async settle(scope: TakeScope): Promise<EgressReport> {
        // Both records must still be live at the end of the take: a harmless request of our own has to appear in each.
        const mark = `r8-${Date.now().toString(36)}`;
        const watched = await this.page.evaluate(async (v) => {
            await fetch(`/favicon.ico?v=${v}`, { cache: 'no-store' }).catch(() => undefined);
            return typeof (window as unknown as { __r8OtherChannel?: unknown }).__r8OtherChannel === 'function';
        }, mark).catch(() => false);
        const live = () => [this.paused, this.announced.map((x) => x.request)].every((list) => list.some((x) => x.url.endsWith(`?v=${mark}`)));
        for (let i = 0; i < 20 && (!live() || this.unpaused().sent.length > 0); i += 1) await this.page.waitForTimeout(100);
        for (const end = Date.now() + CHILD_REPLY_MS; this.asSent().faults.length > 0 && Date.now() < end;) await this.page.waitForTimeout(100);
        // Nothing is proven while the browser still owes an answer: a request it has not confirmed stopped may yet have left.
        for (const end = Date.now() + CHILD_REPLY_MS; this.waiting.size > 0 && Date.now() < end;) await this.page.waitForTimeout(100);
        for (const fault of this.waiting.values()) this.faults.add(fault);
        if (this.unpaused().repeated) this.faults.add('repeated_request');
        if (!live()) this.faults.add('record_not_live');
        if (!watched) this.faults.add('other_channels_unread');

        const { all, faults } = this.asSent();
        for (const fault of faults) this.faults.add(fault);
        this.paused.length = 0; this.announced.length = 0; this.wire.length = 0; this.cached.clear();
        const sockets = this.sockets.splice(0);
        // A made-up file name could carry words, so each must be on the list taken before the first word. Nothing is asked of the site
        // here: repeating an unknown name would send those words a second time.
        if (all.map((r) => new URL(r.url)).some((u) => u.origin === this.at.app && FILE.test(u.pathname) && !this.at.files.has(u.pathname))) this.faults.add('file_not_in_release');
        return reportOf(all.map((r) => judgeRequest(r, scope, { ...this.at, probe: mark })), scope,
            [...[...this.faults].map((code) => unproven('recorder', code)), ...sockets.map(() => unproven('recorder', 'websocket'))]);
    }

    async stop(): Promise<void> { this.stopping = true; await this.cdp?.detach().catch(() => undefined); this.cdp = null; }
}

/**
 * Launch arguments for the browser's own network log, kept in a private folder of this run. `Default` is Chrome's metadata-only
 * mode: addresses, timings and sizes; never request or response bodies, cookies, credentials or socket bytes.
 */
export const netLogArgs = (file: string): string[] => [`--log-net-log=${file}`, '--net-log-capture-mode=Default'];
const NET_LOG_LIMIT = 64 * 1024 * 1024;

/**
 * How many WebTransport connections the browser's network service started, in any page or worker, from that log (complete once
 * the browser has closed). No launch switch turns WebTransport off and a worker can use it in its first line, so this is the only
 * complete record. Returns the count alone. Throws a fixed code, never a silent 0, when the log is missing, too large, in another
 * mode, incomplete or does not know the kind.
 */
export function webTransportsIn(netLog: string): number {
    const refuse = (code: 'missing' | 'too_large' | 'unreadable' | 'capture_mode' | 'incomplete'): never => { throw new Error(`browser network log: ${code}`); };
    const size = statSync(netLog, { throwIfNoEntry: false })?.size ?? refuse('missing');
    if (size > NET_LOG_LIMIT) refuse('too_large');
    const log = ((): { constants?: { logSourceType?: Record<string, number>; logCaptureMode?: string }; events?: Array<{ source: { type: number; id: number } }> } => {
        try { return JSON.parse(readFileSync(netLog, 'utf8')) as object; } catch { return refuse('unreadable'); }
    })();
    if (log.constants?.logCaptureMode !== 'Default') refuse('capture_mode');
    const events = log.events ?? [], kind = log.constants?.logSourceType?.WEB_TRANSPORT_CLIENT, requests = log.constants?.logSourceType?.URL_REQUEST;
    if (kind === undefined || requests === undefined || !events.some((e) => e.source.type === requests)) refuse('incomplete');
    return new Set(events.filter((e) => e.source.type === kind).map((e) => e.source.id)).size;
}

/** What went wrong, as one of these fixed words. First match wins; anything unrecognised is `failed`. */
const FAILURE_CODES: ReadonlyArray<readonly [string, RegExp]> = [
    ['test_timeout', /Test timeout of \d+ms exceeded/], ['check_failed', /\bexpect\([\w.]*\)\.(?:not\.)?to[A-Z]/], ['check_failed', /\bexpect\.poll|while waiting on the predicate/],
    ['step_timeout', /Timeout \d+ms exceeded/], ['navigation_failed', /net::ERR_|Navigation failed/], ['browser_closed', /(?:page|context|browser) has been closed/i],
    ['browser_log_refused', /^browser network log: /], ['consent_hold', /^HOLD practice consent: /], ['fail_closed', /\(fail closed\)/],
];
/**
 * A failure as a public log may show it: a fixed code and where in the proof it happened. The original message is never repeated,
 * because the browser driver's errors carry typed text and the address of a saved take, and a helper's may carry the database's
 * own words. Only lines of this repository's live proof files are kept, rebuilt from their path and line. No `cause`.
 */
export function contentFreeError(error: unknown): Error {
    const message = error instanceof Error ? stripVTControlCharacters(error.message) : '';
    const code = FAILURE_CODES.find(([, seen]) => seen.test(message))?.[0] ?? 'failed';
    const trace = error instanceof Error ? (error.stack ?? '').replace(error.message, '') : '';
    const at = [...trace.matchAll(/^\s+at .*?\/(tests\/live\/(?:[\w-]+\/)*[\w.-]+\.ts):(\d{1,5}):(\d{1,4})\)?$/gm)]
        .filter(([, file]) => existsSync(resolve(file!)) && !file!.endsWith('/privateEgressProof.ts')).map(([, file, line, column]) => ({ file: file!, line: line!, column: column! }));
    const safe = new Error(`private proof: ${code} at ${at[0] ? `${at[0].file}:${at[0].line}` : 'an unknown line'}`);
    safe.stack = [`Error: ${safe.message}`, ...at.map(({ file, line, column }) => `    at ${resolve(file)}:${line}:${column}`)].join('\n');
    return safe;
}
const receipts = new Set<string>();
/** The proof's own receipt line. Only a line made here is printed whole; text that merely looks like one is not. */
export function proofReceipt(name: 'PRIVATE_EGRESS_PROOF' | 'PRIVATE_RECORDING_PROOF_EVIDENCE', value: object): string {
    const line = `${name} ${JSON.stringify(value)}`;
    receipts.add(line);
    return line;
}
/** The cleanup's counted lines, word for word as runOwnedCleanup.ts writes them. */
const CLEANUP_LINES = [
    /^RUN_OWNED_CLEANUP (?:cleanup_verified|cleanup_not_required) residue=0 tables_verified=\d{1,3}$/,
    /^RUN_TAKE_SETTLEMENT closed=\d{1,4} not_stopped=\d{1,4} unsettleable=\d{1,4} lease_only=\d{1,4}(?: refused=(?:pages_open|saves_unobserved|save_unnamed|close_moved|writer_after_close))?$/,
    /^RUN_SAVE_JOURNAL_RESUME claim=(?:resumed|none)$/,
];
/**
 * The log lines this proof may print: its own receipts, the cleanup's counted lines, and a shared helper's phase line as its phase
 * name alone (the rest is a snapshot of the page). Anything else is withheld: null.
 */
export function contentFreeLogLine(args: readonly unknown[]): string | null {
    const line = args.length === 1 && typeof args[0] === 'string' ? args[0] : '';
    const phase = /^\[STT_BENCHMARK_PHASE\] \{"label":"([A-Z][A-Z0-9_-]{1,80})",/.exec(line)?.[1];
    if (phase) return `[STT_BENCHMARK_PHASE] ${phase}`;
    return receipts.has(line) || CLEANUP_LINES.some((form) => form.test(line)) ? line : null;
}
/** Run `body` with every console line held to `contentFreeLogLine`. Withheld lines are counted, never shown. */
export async function contentFreeLogs<T>(body: () => Promise<T>): Promise<T> {
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const real = methods.map((name) => console[name]);
    const print = console.log.bind(console);
    let withheld = 0;
    for (const name of methods) {
        console[name] = (...args: unknown[]) => { const line = contentFreeLogLine(args); if (line === null) withheld += 1; else print(line); };
    }
    try { return await body(); } finally {
        methods.forEach((name, i) => { console[name] = real[i]!; });
        if (withheld > 0) print(`PRIVATE_PROOF_LOG withheld=${withheld}`);
    }
}
/** Run `body`: what it prints passes `contentFreeLogs`, and a failure leaves it only as `contentFreeError`. */
export async function contentFreeRun<T>(body: () => Promise<T>): Promise<T> {
    try { return await contentFreeLogs(body); } catch (error) { throw contentFreeError(error); }
}
