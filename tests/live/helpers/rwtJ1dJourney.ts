/**
 * J1.d — the returning user signs out and comes back, on J1.a's run-owned account and its known saved takes (Sam, 16 Nov).
 * J1.d is the canonical owner of these rows; the nightly invocation is `J1D`. There is no legacy execution path, home or
 * fallback: no AHT-15 receipt can satisfy J1.d.
 *
 * Order (Sam): establish the owner and history → sign out through the app while the sign-out recorder observes → from the
 * signed-out browser open a known take's deep link → sign back in as the same owner → the exact requested detail renders and
 * the known takes still reopen → the mic stays off on return and on the deep link, and nothing records or writes a session →
 * finish signed out. No signup, no maintained account, no injected prior bearer.
 *
 * Pure decisions only (no Playwright): every rule is unit-tested with its failing controls in tests/unit/rwtJ1dJourney.test.ts.
 * Missing or ambiguous evidence is HOLD, never PASS. Receipts are content-free: digests, counts and booleans only.
 */
import { createHash } from 'node:crypto';
import type { Verdict } from './rwtAbandonTakeover';
import { cardValuesVerdict, defaultFocusVerdict, keptFocusVerdict, PROGRESS_CONTROLS_ROW, PROGRESS_DEFAULT_FOCUS_ROW, PROGRESS_HEADER_ROW, type ProgressControlsObservation,
    progressControlsVerdict, progressHeaderVerdict, type ProgressOverviewRead, type SavedCardPart, type SavedCardParts, worstOf } from './rwtProgressOverview';
import { COUNTED_FILLER_KEYS, DELIVERY_KEYS, type DeliveryKey, deliveryMarkerVerdict, deliverySignalsVerdict, type MarkerRead, savedDeliverySignals, savedPauseSeconds, type SavedSignal } from './rwtDeliveryMarkers';
import { type CompareObservation, compareMeasuresVerdict, type GoalsRead, goalsVerdict, practiceSpellingVerdict, type PracticeSpellingRead,
    PROGRESS_COMPARE_ROW, PROGRESS_GOAL_BAR_ROW, PROGRESS_METHOD_ROW, PROGRESS_PRACTICE_SPELLING_ROW, type RuleMethodRead,
    ruleMethodVerdict } from './rwtProgressPageChecks';
import { LATEST_SCORED_ROW, latestScoredVerdict } from './rwtLatestScored';
import { REPEAT_CHANGE_ROW, type RepeatChangeObservation, repeatChangeVerdict } from './rwtRepeatChange';
import { REPEAT_ORIGIN_ROW, type RepeatObservation, repeatOriginVerdict } from './rwtRepeatOrigin';
import { type AfterRecordingImprovement, type ExpectedShown, type ImprovementScreen, improvementAfterRecordingVerdict,
    SESSION_IMPROVEMENT_AFTER_RECORDING_ROW } from './rwtSessionImprovementShown';
import { routeOf, SIGNOUT_STALE_REQUEST_ROW, SIGNOUT_UNAUTHORIZED_READ_ROW, type SignOutObservation, signOutStaleRequestVerdict,
    signOutUnauthorizedReadVerdict } from './rwtSignOutRecorder';

export const J1D_SUITE = 'returning-signout-j1d';
export const J1D_LEG = 'J1.d' as const;
/** J1.d's native rows, in plan order. tests/unit/rwtJ1dJourney.test.ts pins them to journey-plan.cjs NATIVE_LEG_ROWS. */
export const J1D_ROWS = Object.freeze([
    'history-preserved', 'switches-mic-off', 'signed-out', 'return-owner-preserved', 'no-recording-or-session-write',
    'return-entry-mic-off', 'deep-link-exact-return', 'deep-link-rendered-own-detail', 'deep-link-mic-off', 'return-signed-out',
    // Elon's UI review Dec 24 (findings 43-51): what a returning person reads on Progress and on a reopened take.
    SESSION_IMPROVEMENT_AFTER_RECORDING_ROW, PROGRESS_METHOD_ROW, PROGRESS_COMPARE_ROW, PROGRESS_GOAL_BAR_ROW,
    PROGRESS_PRACTICE_SPELLING_ROW,
    // Nightly audit Dec 24 (M7, #19, #21/#22/#41): the Progress overview J1.d already opens, judged as a person reads and uses it.
    PROGRESS_HEADER_ROW, PROGRESS_DEFAULT_FOCUS_ROW, PROGRESS_CONTROLS_ROW,
    // Nightly audit Dec 24 (M6, Sam's ruling): a reopened repeat states its saved target and evidence, with no clarity.
    REPEAT_ORIGIN_ROW,
    // PO human test 2026-12-27: a take too short to score never takes the last score off Progress.
    LATEST_SCORED_ROW,
    // PO 2027-01-01: what changed from the take it repeats, right after recording and reopened, for both ways of repeating.
    REPEAT_CHANGE_ROW,
    SIGNOUT_UNAUTHORIZED_READ_ROW, SIGNOUT_STALE_REQUEST_ROW,
] as const);
export type J1dRow = (typeof J1D_ROWS)[number];

export const digestOf = (value: string): string => createHash('sha256').update(value).digest('hex');

/**
 * Admission: J1.d runs only under the named nine-journey runner, in J1.a's worker (Sam 1a), on the account J1.a created in THIS
 * run. The record names the J1D suite, this run and attempt, `reusesLeg: 'J1.a'` and J1.a's non-secret lookup reference, which the
 * spec must match to the account it holds. J1.a's known takes come from J1.a in memory, never from the record. A record that
 * carries an account-create attempt is refused: J1.d never signs up.
 */
export type J1dAdmission = { admitted: true; lookupRef: string } | { admitted: false; reason: string };
export const J1D_ADMISSION_ENV = 'RWT_J1D_RUNNER_ADMISSION';
const LOOKUP_REF = /^rwt-journey-[a-z0-9-]{4,80}@[a-z0-9.-]+\.[a-z]{2,}$/;
export function j1dRunnerAdmission(env: Readonly<Record<string, string | undefined>>, readFile: (p: string) => string): J1dAdmission {
    const file = env[J1D_ADMISSION_ENV];
    if (!file) return { admitted: false, reason: `no named-runner admission (${J1D_ADMISSION_ENV} is not set); J1.d never runs standalone` };
    let doc: Record<string, unknown>;
    try { doc = JSON.parse(readFile(file)) as Record<string, unknown>; } catch { return { admitted: false, reason: 'the runner admission record is unreadable' }; }
    if (doc?.suite !== J1D_SUITE) return { admitted: false, reason: 'the runner admission does not name the J1D suite' };
    if (!env.GITHUB_RUN_ID || doc.runId !== env.GITHUB_RUN_ID || doc.runAttempt !== env.GITHUB_RUN_ATTEMPT) {
        return { admitted: false, reason: 'the runner admission is not bound to this run and attempt' };
    }
    if (doc.createAttempt !== undefined) return { admitted: false, reason: 'J1.d never signs up: an admission carrying an account-create attempt is refused' };
    if (doc.reusesLeg !== 'J1.a') return { admitted: false, reason: 'J1.d runs only on the account J1.a created in this run' };
    if (typeof doc.lookupRef !== 'string' || !LOOKUP_REF.test(doc.lookupRef)) {
        return { admitted: false, reason: 'the runner admission names no run-owned J1.a account' };
    }
    return { admitted: true, lookupRef: doc.lookupRef };
}

/** The microphone and recorder state on one page at one moment: null when it could not be read. */
export interface MicState { recording: boolean | null; liveTracks: number | null }
const micOff = (m: MicState | null, where: string): Verdict => {
    if (!m || m.recording === null || m.liveTracks === null) return { status: 'HOLD', detail: `the microphone state ${where} was not observed` };
    if (m.recording || m.liveTracks > 0) return { status: 'FAIL', detail: `the microphone was live ${where} (recording ${m.recording}, ${m.liveTracks} live track(s))` };
    return { status: 'PASS', detail: `the microphone stayed off ${where}` };
};

/** Everything the J1D spec observed, as content-free facts. Every field is null when it was not observed. */
export interface J1dObservations {
    /**
     * The owner's saved takes (digests) established before sign-out: J1.a's captured pair first (the deep link's take is take 1),
     * then every other listable take the owner saved in this run (j1dKnownTakes). J1 saves four takes; only two ids are captured.
     */
    knownTakeDigests: readonly string[];
    /** Why the owner's saved takes could not be fully established before sign-out (history-preserved is then HOLD); null when they were. */
    knownTakesHold: string | null;
    /** The product's own history read after the return (isOwnerHistoryRead): its take digests in the product's order, newest first. */
    historyResponse: readonly string[] | null;
    /** The signed-in owner before sign-out, and after the return (digest of the user id the page's session names). */
    ownerBefore: string | null;
    ownerAfterReturn: string | null;
    /**
     * Of the history read's first RECENT_SESSIONS_SHOWN takes, the digests shown as Recent sessions rows after the return; and which
     * known takes reopened to their own detail.
     */
    listedAfterReturn: readonly string[] | null;
    /** Known older takes discovered by pressing Show older sessions and verifying their detail links. */
    olderListedAfterReturn: readonly string[] | null;
    reopened: Readonly<Record<string, boolean>> | null;
    /** The mic on the page that signed out, just after sign-out completed. */
    micAfterSignOut: MicState | null;
    /** Sign-out: the app's logout completed (2xx) and, afterwards, the page held no session. */
    signOut: { logoutCompleted: boolean | null; sessionAfter: boolean | null } | null;
    /** The deep link requested from the signed-out browser, and where the page landed after signing back in (path + query). */
    deepLink: { requested: string | null; landed: string | null } | null;
    /** The detail the deep link rendered: which take and which owner (digests); null when nothing identifiable rendered. */
    rendered: { takeDigest: string | null; ownerDigest: string | null } | null;
    /** The requested take (digest): one of the known takes. */
    requestedTakeDigest: string | null;
    micAtReturnEntry: MicState | null;
    micOnDeepLink: MicState | null;
    /** Recording starts and session writes (INSERT/UPDATE on sessions) seen from first sign-in to the end; complete only when closed. */
    writes: { recordingStarts: number; sessionWrites: number; windowClosed: boolean } | null;
    /** The final sign-out: completed, and no session afterwards. */
    finalSignOut: { logoutCompleted: boolean | null; sessionAfter: boolean | null } | null;
    /** Read signed out, after the final sign-out: the public help page, its sign-in link, and the address the site shares. null = not observed. */
    publicPages?: PublicPagesRead | null;
    /** The sign-out recorder's observation for the first sign-out. */
    recorder: SignOutObservation | null;
    /**
     * Nightly audit Dec 23 (#7, #8): each known take's SAVED values, read before sign-out (digest of the take id → facts); null
     * when the read failed. After the return, what each reopened detail shows of its transcript, and what each Recent sessions row
     * shows for pace, pauses, fillers and duration (both keyed by take digest; null when not observed).
     */
    savedTakes: Readonly<Record<string, SavedTakeFacts>> | null;
    shownTranscripts: Readonly<Record<string, ShownTranscript>> | null;
    recentRowValues: Readonly<Record<string, RecentRowValues>> | null;
    /**
     * Finding 51: J1.b's repeat take C (digest), its after-recording Session improvement (read by J1.b, handed over in memory), what
     * C's reopened saved session shows, and the app's calculation over C's saved rows. null when not observed. Optional so an
     * observation built before this row existed is simply unobserved (HOLD).
     */
    improvementTakeDigest?: string | null;
    afterRecordingImprovement?: AfterRecordingImprovement | null;
    savedImprovement?: ImprovementScreen | null;
    expectedImprovement?: ExpectedShown | 'unread' | null;
    /** Findings 44, 45, 49, 50 (rwtProgressPageChecks.ts), on /progress after the return: what each read showed; null = not observed. */
    ruleMethod?: RuleMethodRead | null;
    /** Finding 45: the Compare dialog over the two Recent rows (their digests in dialog order), judged against those rows. */
    compare?: CompareObservation | null;
    /** Finding 49: two goals picked, saved, shown in order and cleared again. */
    goals?: GoalsRead | null;
    /** Finding 50: the page's visible "Practise" words and the practice button's label. */
    practiceSpelling?: PracticeSpellingRead | null;
    /** Nightly audit Dec 24: the Progress overview after the return (header, focus, cards), and the controls' press sequence. */
    progressOverview?: ProgressOverviewRead | null;
    /** #19/#20: the overview before sign-out as an account that never chose a focus sees it, then after choosing Track Progress. */
    defaultOverview?: ProgressOverviewRead | null;
    chosenOverview?: ProgressOverviewRead | null;
    progressControls?: ProgressControlsObservation | null;
    /** M6: each reopened known take's repeat block, its saved attempt and whether both takes measured pace and pauses. */
    repeatOrigins?: ReadonlyArray<RepeatObservation> | null;
    /** PO 2027-01-01: each of the journey's repeats on each screen, beside its two takes' own saved scores. */
    repeatChanges?: readonly RepeatChangeObservation[] | null;
    /** Progress after one more take, too short to score. */
    latestScored?: Parameters<typeof latestScoredVerdict>[0];
    /** The caller made its own repeat (J1.d: take C); the repeat row then requires that take's own stored comparison. */
    ownRepeatExpected?: boolean;
}

/** What a saved take's detail must show: its transcript state (and the trimmed text's digest when available) and its row values. */
export interface SavedTakeFacts {
    transcriptState: 'available' | 'expired' | 'not_captured' | 'unavailable';
    transcriptDigest: string | null;
    /** What the Recent sessions row must show: pace, pauses/min and counted fillers/min (rwtDeliveryMarkers.ts, as J9.a), and m:ss. */
    signals: Record<DeliveryKey, SavedSignal>; duration: string | null;
    /** The saved product and creation time (M7: the header's "Latest"); null when not a string. */
    product?: string | null; createdAt?: string | null;
    /** #24/#26: what this take adds to each Progress card; null = not read. */
    measured?: Record<DeliveryKey, SavedCardPart | 'unmeasured' | null>;
}
/** What a reopened detail showed: exactly one transcript kind (or none/several), and the shown text's digest when available. */
export interface ShownTranscript { kind: 'available' | 'expired' | 'not_captured' | 'unavailable' | 'none' | 'several'; digest: string | null }
/** The row's `session-row-<key>-<id>` markers; undefined when the read failed. */
export interface RecentRowValues { markers: Record<DeliveryKey, MarkerRead | null | undefined>; duration: string | null }

const mmss = (seconds: number): string => { const s = Math.max(0, Math.round(seconds)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** The counts behind a saved row's card values: total words, the two pause counts and the counted fillers, over the row's seconds. */
function savedMeasurements(row: Parameters<typeof savedTakeFactsOf>[0]): NonNullable<SavedTakeFacts['measured']> {
    const { pauses, fillers } = savedDeliverySignals(row);
    const seconds = typeof row.duration === 'number' && Number.isFinite(row.duration) && row.duration > 0 ? row.duration : null;
    const words = row.total_words;
    const over = (count: number): SavedCardPart | null => (seconds === null ? null : { count, seconds });
    const part = savedPauseSeconds(row.pause_metrics, row.duration);
    const sum = (of: unknown, keys: readonly string[]) => keys.reduce((n, k) => n + ((of as Record<string, number | undefined>)[k] ?? 0), 0);
    return {
        pace: words === undefined ? null : typeof words === 'number' && Number.isFinite(words) && words > 0
            // The time the saved pace itself was measured over. A take with words and no usable saved pace adds nothing.
            && typeof row.wpm === 'number' && Number.isFinite(row.wpm) && row.wpm > 0 && part !== null
            ? { count: words, seconds: 60 * words / row.wpm, method: part.method } : 'unmeasured',
        pauses: pauses.state === 'measured' && part !== null ? { count: sum(row.pause_metrics, ['transitionPauses', 'extendedPauses']), ...part } : 'unmeasured',
        fillers: fillers.state === 'measured' ? over(sum(row.filler_counts, COUNTED_FILLER_KEYS)) : 'unmeasured',
    };
}

/**
 * A saved row's facts, by the product's own rules: the transcript view (storage.ts resolveTranscriptView: expired/not_captured
 * suppress text, available needs non-blank text, anything else is unavailable); pace, pauses/min and fillers/min
 * by the shared saved-row rules (savedDeliverySignals: a value not measured is unavailable, never 0); duration = m:ss of the saved
 * seconds, else null.
 */
export function savedTakeFactsOf(row: { transcript_state?: unknown; transcript?: unknown; wpm?: unknown; duration?: unknown; filler_counts?: unknown; pause_metrics?: unknown;
    product?: unknown; created_at?: unknown; total_words?: unknown }): SavedTakeFacts {
    const text = typeof row.transcript === 'string' ? row.transcript.trim() : '';
    const transcriptState = row.transcript_state === 'expired' ? 'expired' : row.transcript_state === 'not_captured' ? 'not_captured'
        : row.transcript_state === 'available' && text !== '' ? 'available' : 'unavailable';
    return {
        transcriptState,
        transcriptDigest: transcriptState === 'available' ? digestOf(text) : null,
        signals: savedDeliverySignals(row),
        measured: savedMeasurements(row),
        duration: typeof row.duration === 'number' && Number.isFinite(row.duration) ? mmss(row.duration) : null,
        product: typeof row.product === 'string' ? row.product : null,
        createdAt: typeof row.created_at === 'string' ? row.created_at : null,
    };
}

/** M7: the newest known take's saved product (by created_at); null when any known take's time or product is unread. */
export function newestSavedProduct(o: Pick<J1dObservations, 'knownTakeDigests' | 'savedTakes'>): string | null {
    if (!o.savedTakes || o.knownTakeDigests.length === 0) return null;
    const facts = o.knownTakeDigests.map((t) => o.savedTakes![t]);
    if (facts.some((f) => !f || !f.createdAt || Number.isNaN(Date.parse(f.createdAt)))) return null;
    const newest = [...facts].sort((a, b) => Date.parse(b!.createdAt!) - Date.parse(a!.createdAt!))[0]!;
    return newest.product ?? null;
}

/** The structural slice of a Supabase client this read needs (stubbable). */
export interface SavedTakesAdmin {
    from(table: 'sessions'): { select(cols: string): { eq(col: string, v: string): { in(col: string, ids: readonly string[]): PromiseLike<{ data: unknown; error: unknown }> } } };
}

/**
 * Before sign-out: each known take's saved values, from one owner-scoped service-role read (bounded). Digests and display strings
 * only leave this function; the transcript text is hashed here. null on any error, timeout, missing or foreign row.
 */
export async function readSavedTakeFacts(admin: SavedTakesAdmin | null, ownerUid: string, takeIds: readonly string[], timeoutMs = 15_000):
    Promise<Record<string, SavedTakeFacts> | null> {
    if (!admin || !ownerUid || takeIds.length === 0) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const read = Promise.resolve(admin.from('sessions').select('id,user_id,transcript_state,transcript,wpm,duration,filler_counts,pause_metrics,product,created_at,total_words')
            .eq('user_id', ownerUid).in('id', takeIds));
        const answer = await Promise.race([read, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); })]);
        if (!answer || answer.error || !Array.isArray(answer.data)) return null;
        const out: Record<string, SavedTakeFacts> = {};
        for (const r of answer.data as Array<Record<string, unknown>>) {
            if (typeof r?.id !== 'string' || r.user_id !== ownerUid || !takeIds.includes(r.id)) return null;
            out[r.id] = savedTakeFactsOf(r);
        }
        return takeIds.every((id) => out[id]) ? out : null;
    } catch {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * Nightly audit Dec 23 (#7, #8): after the return, the values shown equal the values saved before sign-out. Each reopened known
 * take shows its saved transcript state, and an available transcript's digest equals the saved one; each Recent sessions row shows
 * the saved pace, pauses, fillers and duration. Unread evidence is HOLD; a differing value FAILs.
 */
export function savedValuesShownVerdict(o: J1dObservations, recent: readonly string[]): Verdict {
    if (!o.savedTakes) return { status: 'HOLD', detail: 'the known takes\' saved values were not read before sign-out' };
    if (o.knownTakeDigests.some((t) => !o.savedTakes![t])) return { status: 'HOLD', detail: 'a known take\'s saved values were not read before sign-out' };
    if (!o.shownTranscripts) return { status: 'HOLD', detail: 'the reopened takes\' transcripts were not read after the return' };
    let differ = 0;
    let unread = 0;
    for (const t of o.knownTakeDigests) {
        const saved = o.savedTakes[t];
        const shown = o.shownTranscripts[t];
        if (!shown || shown.kind === 'none' || saved.transcriptState === 'unavailable') { unread += 1; continue; }
        if (shown.kind !== saved.transcriptState) { differ += 1; continue; }
        if (saved.transcriptState === 'available' && (shown.digest === null || shown.digest !== saved.transcriptDigest)) differ += 1;
    }
    if (differ > 0) return { status: 'FAIL', detail: `${differ} reopened take(s) showed a transcript other than the one saved (text or retention state)` };
    if (!o.recentRowValues) return { status: 'HOLD', detail: 'the Recent sessions rows\' values were not read after the return' };
    let rowsDiffer = 0;
    const wrong = new Set<string>();
    for (const t of recent) {
        const saved = o.savedTakes[t];
        const shown = o.recentRowValues[t];
        if (!saved) { unread += 1; continue; }
        if (!shown) { unread += 1; continue; }
        const row = deliverySignalsVerdict(shown.markers, saved.signals);
        const durationUnread = shown.duration === null || saved.duration === null;
        if (row.status === 'FAIL') { rowsDiffer += 1; for (const k of DELIVERY_KEYS) if (deliveryMarkerVerdict(shown.markers[k], saved.signals[k], k).status === 'FAIL') wrong.add(`${k}:${row.perKey[k]}`); }
        else if (!durationUnread && shown.duration !== saved.duration) { rowsDiffer += 1; wrong.add('duration'); }
        else if (row.status === 'HOLD' || durationUnread) unread += 1;
    }
    if (rowsDiffer > 0) return { status: 'FAIL', detail: `${rowsDiffer} Recent sessions row(s) showed values other than the saved ones (${[...wrong].join(', ')})` };
    if (unread > 0) return { status: 'HOLD', detail: `${unread} shown or saved value(s) could not be read, so the return's values are unproven` };
    return { status: 'PASS', detail: 'each reopened take shows its saved transcript (digest or retention state) and each Recent sessions row shows the saved pace, pauses, fillers and duration' };
}

const signedOutVerdict = (s: J1dObservations['signOut'], what: string): Verdict => {
    if (!s || s.logoutCompleted === null || s.sessionAfter === null) return { status: 'HOLD', detail: `${what} was not observed` };
    if (!s.logoutCompleted) return { status: 'FAIL', detail: `${what}: the app's logout did not complete` };
    if (s.sessionAfter) return { status: 'FAIL', detail: `${what}: a session remained after logout` };
    return { status: 'PASS', detail: `${what}: logout completed and no session remained` };
};

/**
 * Progress "Recent sessions" shows exactly the first two rows of the owner's history read (AnalyticsDashboard, #G4 §5: the retention
 * window, not a truncation). Run 47440480848 judged J1.a's captured pair (takes 1-2) by visible rows after J1 had saved takes 3-4,
 * so "2 known take(s) missing" was the window, not lost history: take 1's deep link rendered its own saved review in that run.
 */
export const RECENT_SESSIONS_SHOWN = 2;

/**
 * The owner's saved takes before sign-out, from a service-role read of the owner's own rows (id and status). Listable takes are the
 * ones the product's history lists (`completed`, or legacy null status). The inventory must be EXACTLY the journey's designed saved
 * takes (`expectedSaved`, J1's four): distinct, J1.a's two captured ids first and among them, nothing missing and nothing extra
 * (Sam, #2076 at 5fcc62d2: a two-take inventory would let every later check PASS without testing takes 3-4). An unreadable read or an
 * incomplete or ambiguous inventory is a HOLD reason; the takes are never silently narrowed.
 */
export function j1dKnownTakes(captured: readonly string[], rows: ReadonlyArray<{ id: string; status: string | null }> | null,
    expectedSaved: number): { takeIds: string[]; hold: string | null } {
    const pair = captured.filter((id) => typeof id === 'string' && id.length > 0);
    if (pair.length !== 2 || pair[0] === pair[1]) return { takeIds: [...new Set(pair)], hold: "J1.a's captured pair is incomplete" };
    if (rows === null) return { takeIds: pair, hold: "the owner's saved takes could not be read before sign-out" };
    const saved = [...new Set(rows.filter((r) => r.status === 'completed' || r.status === null).map((r) => r.id))];
    if (!pair.every((id) => saved.includes(id))) return { takeIds: pair, hold: "a captured take was not among the owner's saved takes before sign-out" };
    if (saved.length !== expectedSaved) {
        return { takeIds: pair, hold: `the owner had ${saved.length} saved take(s) before sign-out, not the journey's ${expectedSaved} designed saves` };
    }
    return { takeIds: [...pair, ...saved.filter((id) => !pair.includes(id))], hold: null };
}

/**
 * The product's history list read (storage.ts getSessionHistory): GET sessions for this owner, listable statuses only, newest first,
 * ranged (offset). Not the narrow continuity read (limit 1, no range), not a single-take detail read, not a write.
 */
export function isOwnerHistoryRead(method: string, url: string, backendOrigin: string, ownerUid: string): boolean {
    if (method !== 'GET') return false;
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    const q = u.searchParams;
    return u.origin === backendOrigin && u.pathname === '/rest/v1/sessions' && q.get('user_id') === `eq.${ownerUid}`
        && (q.get('order') ?? '').startsWith('created_at.desc') && (q.get('or') ?? '').includes('status.eq.completed')
        && q.get('offset') === '0';
}

/** The take ids of a history read's body, in its order; null (not observed) for anything that is not a list of rows with ids. */
export function historyResponseIds(body: unknown): string[] | null {
    if (!Array.isArray(body)) return null;
    const ids = body.map((row) => (row && typeof row === 'object' ? (row as { id?: unknown }).id : undefined));
    return ids.every((id): id is string => typeof id === 'string' && id.length > 0) ? ids : null;
}

/**
 * Three separate checks (Sam, 5 Dec): every known take is in the owner's history read; the read's two most recent takes are the
 * visible Recent sessions rows; every known take reopens to its own detail.
 */
export function historyPreservedVerdict(o: J1dObservations): Verdict {
    if (o.knownTakesHold) return { status: 'HOLD', detail: o.knownTakesHold };
    if (o.knownTakeDigests.length === 0) return { status: 'HOLD', detail: 'no known saved takes to check' };
    if (o.historyResponse === null) return { status: 'HOLD', detail: "the owner's history response after the return was not observed" };
    const missing = o.knownTakeDigests.filter((t) => !o.historyResponse!.includes(t));
    if (missing.length > 0) return { status: 'FAIL', detail: `${missing.length} known take(s) missing from the owner's history response after the return` };
    const recent = o.historyResponse.slice(0, RECENT_SESSIONS_SHOWN);
    if (o.listedAfterReturn === null) return { status: 'HOLD', detail: 'the Recent sessions rows after the return were not observed' };
    const notShown = recent.filter((t) => !o.listedAfterReturn!.includes(t));
    if (notShown.length > 0) {
        return { status: 'FAIL', detail: `${notShown.length} of the ${recent.length} most recent take(s) not shown in Recent sessions after the return` };
    }
    const olderKnown = o.knownTakeDigests.filter(t => !recent.includes(t));
    if (olderKnown.length && o.olderListedAfterReturn === null) return { status: 'HOLD', detail: 'the older saved sessions UI was not observed' };
    if (olderKnown.some(t => !o.olderListedAfterReturn?.includes(t))) return { status: 'FAIL', detail: 'a known older take was not discoverable through its saved-session link' };
    if (o.reopened === null) return { status: 'HOLD', detail: 'the known takes were not reopened after the return' };
    const unopened = o.knownTakeDigests.filter((t) => o.reopened![t] !== true);
    if (unopened.some((t) => o.reopened![t] === false)) return { status: 'FAIL', detail: 'a known take did not reopen to its own detail' };
    if (unopened.length > 0) return { status: 'HOLD', detail: 'not every known take was reopened' };
    // Nightly audit Dec 23: ids alone are not enough; the values shown after the return must be the saved ones.
    const values = savedValuesShownVerdict(o, recent);
    if (values.status !== 'PASS') return values;
    return { status: 'PASS', detail: `all ${o.knownTakeDigests.length} known take(s) are in the owner's history, the ${recent.length} most recent `
        + 'are shown as Recent sessions with their saved Pace, Fillers and duration, older known takes have discoverable links, and each reopens to its own detail showing its saved transcript after the return' };
}

/**
 * What a signed-out visitor gets: help without an account, a share address that is this site and not somebody else's, an example on
 * the home page labelled as one, the one price with no retired plan wording, and a sign-up form that says which field is wrong.
 * `signupSent` counts sign-up requests the form tried to send for details it must refuse itself; the leg stops every one.
 */
export interface PublicPagesRead {
    helpShown: boolean; signInLinked: boolean; shareUrl: string | null;
    exampleShown: boolean; priceShown: boolean; retiredPlanWords: boolean;
    emailRefused: boolean; passwordRefused: boolean; signupSent: number;
}
export const EXAMPLE_LABEL = 'Illustrative example · Focus Points';
export const EMAIL_REFUSAL = 'Email not valid';
export const PASSWORD_REFUSAL = 'Your password must be at least 15 characters long.';
/** The price as the pricing page states it, in one phrase: "$10/month" or "$10 per month". */
export const statesThePrice = (text: string): boolean => /\$10(?:\s*\/\s*|\s+per\s+)month\b/.test(text);
/** Wording retired with the old plans. "Pro" only as a word of its own: "product" and "Progress" are ordinary copy. */
export const hasRetiredPlanWords = (text: string): boolean => /\bP(?:ro|RO)\b/.test(text) || /most popular/i.test(text);
export const SHARE_ORIGIN = 'https://speaksharp-public.vercel.app';
/** The final sign-out first; then, only for a browser proven signed out, the public pages it must still reach. */
export function publicPagesVerdict(signedOut: Verdict, read: PublicPagesRead | null | undefined): Verdict & { reason?: string } {
    if (signedOut.status !== 'PASS') return signedOut;
    if (!read) return { status: 'HOLD', reason: 'public_pages_unread', detail: 'the final sign-out completed, but the public help page was not observed' };
    if (!read.helpShown) return { status: 'FAIL', reason: 'public_help_missing', detail: 'the help page did not open for a signed-out visitor' };
    if (!read.signInLinked) return { status: 'FAIL', reason: 'public_help_no_sign_in', detail: 'the public help page does not lead to sign in' };
    if (read.shareUrl === null || read.shareUrl.replace(/\/$/, '') !== SHARE_ORIGIN) {
        return { status: 'FAIL', reason: 'share_address_wrong', detail: 'the address shared for this site is missing or is not this site' };
    }
    const fail = (reason: string, detail: string) => ({ status: 'FAIL' as const, reason, detail });
    if (!read.exampleShown) return fail('public_example_missing', 'the home page shows no Focus Points example labelled as an example');
    if (!read.priceShown) return fail('public_price_missing', 'the pricing page does not state $10 per month');
    if (read.retiredPlanWords) return fail('public_retired_plan_words', 'the pricing page still uses retired plan wording');
    if (read.signupSent > 0) return fail('signup_sent_invalid', 'the sign-up form tried to send details it must refuse itself');
    if (!read.emailRefused) return fail('signup_email_not_explained', 'the sign-up form did not say the email is not valid');
    if (!read.passwordRefused) return fail('signup_password_not_explained', 'the sign-up form did not say the password is too short');
    return { status: 'PASS', detail: `${signedOut.detail}; signed out, the help page opens and leads to sign in, the site shares its own address, `
        + 'the home page shows its labelled example, pricing states $10 per month, and sign-up names a wrong email or a short password without sending either' };
}

export function returnOwnerPreservedVerdict(o: J1dObservations): Verdict {
    if (!o.ownerBefore || !o.ownerAfterReturn) return { status: 'HOLD', detail: 'the owner before sign-out or after the return was not observed' };
    if (o.ownerBefore !== o.ownerAfterReturn) return { status: 'FAIL', detail: 'the return signed in as a different owner' };
    return { status: 'PASS', detail: 'the return signed back in as the same owner' };
}

export function noRecordingOrSessionWriteVerdict(o: J1dObservations): Verdict {
    const w = o.writes;
    if (!w) return { status: 'HOLD', detail: 'recording starts and session writes were not observed' };
    if (w.recordingStarts > 0 || w.sessionWrites > 0) {
        return { status: 'FAIL', detail: `the journey recorded or wrote a session (${w.recordingStarts} recording start(s), ${w.sessionWrites} session write(s))` };
    }
    if (!w.windowClosed) return { status: 'HOLD', detail: 'the write window was not closed, so a late write cannot be ruled out' };
    return { status: 'PASS', detail: 'no recording started and no session was written' };
}

export function deepLinkExactReturnVerdict(o: J1dObservations): Verdict {
    const d = o.deepLink;
    if (!d || !d.requested || !d.landed) return { status: 'HOLD', detail: 'the requested deep link or the landing after sign-in was not observed' };
    if (d.requested !== d.landed) return { status: 'FAIL', detail: 'signing back in did not return to the exact requested deep link' };
    return { status: 'PASS', detail: 'signing back in returned to the exact requested deep link' };
}

/** Sam: an arbitrary nonempty list or a generic detail is not proof. Only the requested take, rendered for its owner, passes. */
export function deepLinkRenderedOwnDetailVerdict(o: J1dObservations): Verdict {
    const r = o.rendered;
    if (!o.requestedTakeDigest || !o.knownTakeDigests.includes(o.requestedTakeDigest)) {
        return { status: 'HOLD', detail: 'the deep link did not name one of the known takes' };
    }
    if (!r || !r.takeDigest || !r.ownerDigest || !o.ownerBefore) return { status: 'HOLD', detail: 'no identifiable take detail rendered for the deep link' };
    if (r.takeDigest !== o.requestedTakeDigest) return { status: 'FAIL', detail: 'the deep link rendered a different take than the one requested' };
    if (r.ownerDigest !== o.ownerBefore) return { status: 'FAIL', detail: 'the deep link rendered a take for another owner' };
    return { status: 'PASS', detail: 'the deep link rendered the requested take for its own owner' };
}

/** Finding 45: the dialog's two sessions against the Progress rows J1.d read for the same takes (history-preserved checks those rows against the saved rows). */
function compareVerdictOf(o: J1dObservations): Verdict {
    const takes = o.compare?.kind === 'read' ? o.compare.takes : null;
    return compareMeasuresVerdict(o.compare,
        [takes ? o.recentRowValues?.[takes[0]]?.markers : undefined, takes ? o.recentRowValues?.[takes[1]]?.markers : undefined]);
}

/** #24/#26: the known takes' saved measurements per card; null when the inventory, a value or the cards' window of four is not established. */
function savedCardParts(o: J1dObservations): SavedCardParts | null {
    const known = o.knownTakeDigests;
    if (o.knownTakesHold || !o.savedTakes || known.length === 0 || known.length > 4 || known.some((t) => !o.savedTakes![t]?.measured)) return null;
    const of = (key: DeliveryKey): readonly SavedCardPart[] | null => {
        const all = known.map((t) => o.savedTakes![t].measured![key]);
        if (all.includes(null)) return null;
        const parts = all.flatMap((part, i) => (part && part !== 'unmeasured' ? [{ part, at: Date.parse(o.savedTakes![known[i]].createdAt ?? '') }] : []));
        // A card adds up only takes measured the way its newest measured take was. Without the order, two ways can't be settled.
        if (new Set(parts.map((p) => p.part.method)).size > 1) {
            if (parts.some((p) => Number.isNaN(p.at))) return null;
            const newest = parts.reduce((a, b) => (b.at > a.at ? b : a));
            return parts.filter((p) => p.part.method === newest.part.method).map((p) => p.part);
        }
        return parts.map((p) => p.part);
    };
    return { speaking_pace: of('pace'), pause_rhythm: of('pauses'), filler_words_per_min: of('fillers') };
}

/** Every J1.d row's verdict. Exactly the J1D rows, each present; a row with no evidence is HOLD. */
/** A J1.d verdict with its producer's own fixed reason code, when it has one (fail-codes.cjs carries it, content-free). */
export type J1dVerdict = Verdict & { reason?: string };
const progressRow = (v: { status: Verdict['status']; detail: string; reason?: string }): J1dVerdict =>
    ({ status: v.status, detail: v.detail, ...(typeof v.reason === 'string' ? { reason: v.reason } : {}) });
export function j1dVerdicts(o: J1dObservations): Readonly<Record<J1dRow, J1dVerdict>> {
    const fromRecorder = (f: (x: SignOutObservation) => Verdict & { evidence?: Record<string, unknown> }): J1dVerdict => {
        if (!o.recorder) return { status: 'HOLD', detail: 'the sign-out recorder did not observe the sign-out' };
        const v = f(o.recorder);
        const reason = v.evidence?.reason;
        return { status: v.status, detail: v.detail, ...(typeof reason === 'string' ? { reason } : {}) };
    };
    return Object.freeze({
        'history-preserved': historyPreservedVerdict(o),
        'switches-mic-off': micOff(o.micAfterSignOut, 'after sign-out'),
        'signed-out': signedOutVerdict(o.signOut, 'sign-out'),
        'return-owner-preserved': returnOwnerPreservedVerdict(o),
        'no-recording-or-session-write': noRecordingOrSessionWriteVerdict(o),
        'return-entry-mic-off': micOff(o.micAtReturnEntry, 'on return'),
        'deep-link-exact-return': deepLinkExactReturnVerdict(o),
        'deep-link-rendered-own-detail': deepLinkRenderedOwnDetailVerdict(o),
        'deep-link-mic-off': micOff(o.micOnDeepLink, 'on the deep link'),
        'return-signed-out': publicPagesVerdict(signedOutVerdict(o.finalSignOut, 'the final sign-out'), o.publicPages),
        [SESSION_IMPROVEMENT_AFTER_RECORDING_ROW]: improvementAfterRecordingVerdict({ takeDigest: o.improvementTakeDigest ?? null,
            ownerDigest: o.ownerBefore, after: o.afterRecordingImprovement, saved: o.savedImprovement, expected: o.expectedImprovement }),
        [PROGRESS_METHOD_ROW]: ruleMethodVerdict(o.ruleMethod),
        [PROGRESS_COMPARE_ROW]: compareVerdictOf(o),
        [PROGRESS_GOAL_BAR_ROW]: goalsVerdict(o.goals),
        [PROGRESS_PRACTICE_SPELLING_ROW]: practiceSpellingVerdict(o.practiceSpelling),
        [PROGRESS_HEADER_ROW]: progressRow(progressHeaderVerdict({ read: o.progressOverview,
            savedTakes: o.knownTakesHold || o.knownTakeDigests.length === 0 ? null : o.knownTakeDigests.length, newestProduct: newestSavedProduct(o) })),
        [PROGRESS_DEFAULT_FOCUS_ROW]: progressRow(worstOf(defaultFocusVerdict(o.defaultOverview), cardValuesVerdict(o.defaultOverview, savedCardParts(o)),
            keptFocusVerdict({ chosen: o.chosenOverview, returned: o.progressOverview }))),
        [PROGRESS_CONTROLS_ROW]: progressRow(progressControlsVerdict(o.progressControls, 'Track Progress')),
        [REPEAT_ORIGIN_ROW]: progressRow(repeatOriginVerdict(o.repeatOrigins, { ownRepeat: o.ownRepeatExpected === true })),
        [LATEST_SCORED_ROW]: progressRow(latestScoredVerdict(o.latestScored)),
        [REPEAT_CHANGE_ROW]: progressRow(repeatChangeVerdict(o.repeatChanges)),
        [SIGNOUT_UNAUTHORIZED_READ_ROW]: fromRecorder(signOutUnauthorizedReadVerdict),
        [SIGNOUT_STALE_REQUEST_ROW]: fromRecorder(signOutStaleRequestVerdict),
    } as Record<J1dRow, Verdict>);
}

/** The J1D invocation result rows the nightly splitter places: native `J1.d:<row>` on leg J1.d, outcomes only. */
export function j1dCaseAssertions(verdicts: Readonly<Record<J1dRow, Verdict>>): ReadonlyArray<{ id: string; leg: 'J1.d'; result: Verdict['status'] }> {
    return J1D_ROWS.map((row) => ({ id: `${J1D_LEG}:${row}`, leg: J1D_LEG, result: verdicts[row]?.status ?? 'HOLD' }));
}

/** The part of a Playwright page the loaded-review read needs (kept structural so this module stays free of Playwright). */
export interface ReviewPage {
    getByTestId(id: string): { first(): { getAttribute(name: string, options?: { timeout?: number }): Promise<string | null> } };
    waitForTimeout(ms: number): Promise<void>;
}

/**
 * Matched on the FULL pathname: `routeOf()` keeps three segments, so every RPC collapses to `/rest/v1/rpc` (Codex, #1883). The
 * sessions table matches by route, so a row path (`/rest/v1/sessions/...`) still counts.
 */
/**
 * Every product RPC that creates, completes, heartbeats, discards or finalizes a session (audited from frontend/src, Codex #1883:
 * `complete_session_v2` is the save/retry completion path), and every RPC that acquires or keeps a recording.
 */
const SESSION_WRITE_RPCS = new Set([
    '/rest/v1/rpc/create_session_and_update_usage', '/rest/v1/rpc/complete_session_v2', '/rest/v1/rpc/heartbeat_session',
    '/rest/v1/rpc/discard_unsaved_recordings_for_closure_v1', '/rest/v1/rpc/objective_start_session_v1',
    '/rest/v1/rpc/objective_finalize_evidence_v1',
]);
const SESSION_TABLE_ROUTE = '/rest/v1/sessions';
const RECORDING_START_RPCS = new Set([
    '/rest/v1/rpc/acquire_recording_lease', '/rest/v1/rpc/heartbeat_recording_lease', '/rest/v1/rpc/abandon_recording_start_v1',
]);
/** Exported for its unit test: is this request a session write, or a recording start? */
export function classifyJourneyWrite(method: string, pathname: string): 'session-write' | 'recording-start' | null {
    const path = pathname.replace(/\/+$/, '');
    if (RECORDING_START_RPCS.has(path)) return 'recording-start';
    if (method === 'GET' || method === 'HEAD') return null;
    if (SESSION_WRITE_RPCS.has(path) || routeOf(path) === SESSION_TABLE_ROUTE) return 'session-write';
    return null;
}

/**
 * The take the saved review was actually read from. The section renders while its read is in flight, without
 * `data-session-id` (Codex, #1883), so wait for the loaded id itself, never for visibility alone. null: nothing loaded in time.
 */
export async function loadedReviewSessionId(page: ReviewPage, timeoutMs = 45_000, now: () => number = Date.now): Promise<string | null> {
    const review = page.getByTestId('saved-review').first();
    // The attribute read returns at once while the review loads, so the wait is the elapsed-time deadline (Codex, #1883). The
    // attempt cap only stops a frozen clock: each real attempt waits at least POLL_MS, so it never ends the wait early.
    const POLL_MS = 250;
    const deadline = now() + timeoutMs;
    const cap = Math.ceil(timeoutMs / POLL_MS) + 1;
    for (let i = 0; i < cap && now() < deadline; i += 1) {
        const id = await review.getAttribute('data-session-id', { timeout: 1_000 }).catch(() => null);
        if (id) return id;
        await page.waitForTimeout(POLL_MS);
    }
    return null;
}

/**
 * Poll `check` until it holds or `timeoutMs` has elapsed (elapsed time, injectable clock; the attempt cap only stops a frozen
 * clock). Resolves whether it held. Used to wait for the product's logout answer before judging sign-out (Codex, #1883).
 */
export async function pollUntil(check: () => boolean, wait: (ms: number) => Promise<unknown>, timeoutMs: number,
    now: () => number = Date.now, pollMs = 250): Promise<boolean> {
    const deadline = now() + timeoutMs;
    const cap = Math.ceil(timeoutMs / pollMs) + 1;
    for (let i = 0; i < cap; i += 1) {
        if (check()) return true;
        if (now() >= deadline) break;
        await wait(pollMs);
    }
    return check();
}
