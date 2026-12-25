import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { CANDIDATES } from '../../../frontend/src/services/transcription/candidateRegistry';
import { openProductsItem } from './productsMenu';
import { extractUidFromAuthStorage } from './proofAuthority';
import type { HttpCacheMode, ModelRequestCoverage, ModelTransfer, WitnessFault, trackModelReuse } from './modelReuseWitness';
import { armMeaningHold, readMeaningHold, type MeaningHold } from './rwtFocusMeaning';

/**
 * F9 (PO human test, 24 Dec): "moving from open mic download to focus points caused a new download instead of using cache", and
 * "Meaning model should download when STT model downloads, stored in the same place, both cached for reuse. No use should start
 * until both are available." The J3.a reuse row starts in Focus Points, so it never sees Open Mic first and Focus second.
 *
 * This is the row at the end of J1 (after J1.d, same page and account): a new person's cold Open Mic start, then the first
 * visit to Products → Focus Points. Sam's rules (24 Dec): "require all pinned meaning assets as well as speech, verified cache
 * before first Focus visit, and observe both families; an already-in-flight request continuing across the switch isn't a new
 * request. Don't add another leg or live run."
 *
 *   - Marker: just before the switch the test reads Cache Storage itself, on the served origin. Every pinned file of both models
 *     must be stored, and its bytes must match its pin (size and SHA-256). Anything missing: HOLD prefetch_unfinished.
 *   - Witness: the CDP watch of the page and every worker (modelReuseWitness.ts), from before the first model load.
 *   - FAIL: a NEW request for speech or meaning model bytes after the switch (one already in flight before it and still
 *     running is not new), meaning bytes after the switch with no meaning request before it (meaning-not-fetched-with-speech),
 *     a pinned speech or meaning file that arrived over the network twice at any time (Sam, ruling 1), a repeated runtime
 *     download while the HTTP cache was on (runtimeRedownloadIsEvidenceOnly), any unknown model file or one from another
 *     site, Focus offering the speech download again, or Start on while the card still prepares the meaning model.
 *   - HOLD: no cold first load witnessed, the meaning model never requested, the cache not complete before the switch, Focus
 *     not ready within the bound, the speech side not observed (no brief write), the cache unreadable, or a watch fault.
 *   - PASS: both families' first loads witnessed and verified in Cache Storage before the switch, zero new model bytes after
 *     it, and Focus Points ready (meaning ready, Start on, no download offered).
 * Evidence is closed codes, counts and byte totals only.
 */

/**
 * Sam, Dec 24 ruling 1: "ORT runtime bytes are diagnostic ONLY when the observer explicitly disables HTTP cache. Any repeated
 * pinned speech/meaning model transfer still FAILS; offsite/unknown asset fails, incomplete coverage HOLD. Preserve runtime reuse
 * as a gate in normal-cache mode; prefer normal cache when feasible."
 * The meaning worker's first start after the switch fetches the ONNX/ORT runtime files the speech worker already fetched (both
 * use TRANSFORMERS_V2_WASM_PATH_PREFIX); a browser with its HTTP cache on serves them from it. So the rule follows the cache
 * the witness recorded (modelReuseWitness.ts httpCache: its own Network.setCacheDisabled, or its cacheable repeat):
 *   - off (`disabled: true`, confirmed by the page and every watched worker, never by the launch line alone): a repeat is
 *     evidence (runtimeAgainRequests, runtimeAgainBytes) and never FAILs this row;
 *   - on (`disabled: false`): a repeat FAILs runtime-downloaded-again;
 *   - not known (null, or no witness): a repeat HOLDs runtime-again-cache-mode-unread (coverage incomplete, never PASS or FAIL).
 * Sam, Dec 24 (F9 cache): the page target's ACK covers the page alone (`page-only`): a repeat the page itself asked for is
 * evidence, a worker's repeat (or one whose requester is not known) is not downgraded and HOLDs as cache-mode-unread.
 */
export function runtimeRedownloadIsEvidenceOnly(cache: HttpCacheMode | null | undefined, from?: ModelTransfer['from']): boolean {
    return cache?.disabled === true || (cache?.by === 'page-only' && from === 'page');
}

/**
 * Sam, Dec 24 ruling 2: "Yes, J1 may use the actual Head to session UI to create exactly one run-owned project and brief for the
 * first Focus visit. Verify owner and delete both with zero residue at existing cleanup; no new take/account/provider call."
 * Only the Focus session page shows the speech side (`mic-download` / `mic-start`), and reaching it presses "Head to session".
 * The step reads this account's own rows (BRIEF_WRITE_TABLES, by user_id) before the press and after the session page opens:
 * exactly one new project and one new brief in it, every new point in that brief, no earlier row changed and no new take
 * (sessions), else FAIL; a read that failed HOLDs (briefWriteVerdict). The existing run-owned cleanup deletes the account and
 * reads each of these tables back to zero by user_id (runOwnedCleanup.ts RESIDUE_CHECKS, proveUidResidueZero), pinned in the
 * unit test. With false the row stops at the points dialog and can only HOLD (speech-side-not-observed), never PASS.
 */
export const J1_END_BRIEF_WRITE_ALLOWED = true;
/** What "Head to session" writes for the run's own account; each is residue-checked by user_id at cleanup (pinned). */
export const BRIEF_WRITE_TABLES = Object.freeze(['objective_project', 'objective_brief', 'objective_brief_point'] as const);
/** This account's own Focus set-up rows and takes, read by user_id with the service role (ids only). */
export type OwnedBriefRows = { projects: string[]; briefs: Array<{ id: string; project_id: string | null }>;
    points: Array<{ id: string; brief_id: string | null }>; takes: string[] };
type AdminRead = { from(table: string): { select(columns: string): { eq(column: string, value: string): PromiseLike<{ data: unknown; error: unknown }> } } };
/** Never throws: any read that failed or did not answer a list is null (HOLD brief-write-unread). */
export async function readOwnedBriefRows(admin: AdminRead | null, uid: string): Promise<OwnedBriefRows | null> {
    if (!admin || !uid) return null;
    try {
        const read = async (table: string, columns: string) => {
            const { data, error } = await admin.from(table).select(columns).eq('user_id', uid);
            if (error || !Array.isArray(data)) throw new Error('unread');
            return data as Array<Record<string, unknown>>;
        };
        const [projects, briefs, points, takes] = await Promise.all([read('objective_project', 'id'), read('objective_brief', 'id,project_id'),
            read('objective_brief_point', 'id,brief_id'), read('sessions', 'id')]);
        const id = (r: Record<string, unknown>) => String(r.id);
        const ref = (r: Record<string, unknown>, k: string) => (typeof r[k] === 'string' ? r[k] as string : null);
        return { projects: projects.map(id), briefs: briefs.map((r) => ({ id: id(r), project_id: ref(r, 'project_id') })),
            points: points.map((r) => ({ id: id(r), brief_id: ref(r, 'brief_id') })), takes: takes.map(id) };
    } catch { return null; }
}
export type BriefWrite = { status: 'ok' | 'fail' | 'unread'; codes: string[]; created: { projects: number; briefs: number; points: number; takes: number } };
/** Exactly one new project, one new brief in it, its points only, nothing earlier gone, and no take: ok. */
export function briefWriteVerdict(before: OwnedBriefRows | null, after: OwnedBriefRows | null): BriefWrite {
    const none = { projects: 0, briefs: 0, points: 0, takes: 0 };
    if (!before || !after) return { status: 'unread', codes: ['brief-write-unread'], created: none };
    const fresh = <T>(now: T[], was: T[], key: (x: T) => string) => now.filter((x) => !was.some((y) => key(y) === key(x)));
    const projects = fresh(after.projects, before.projects, (x) => x);
    const briefs = fresh(after.briefs, before.briefs, (x) => x.id);
    const points = fresh(after.points, before.points, (x) => x.id);
    const takes = fresh(after.takes, before.takes, (x) => x);
    const gone = fresh(before.projects, after.projects, (x) => x).length + fresh(before.briefs, after.briefs, (x) => x.id).length
        + fresh(before.points, after.points, (x) => x.id).length + fresh(before.takes, after.takes, (x) => x).length;
    const codes: string[] = [];
    if (projects.length !== 1 || briefs.length !== 1) codes.push('brief-write-not-exactly-one');
    else if (briefs[0].project_id !== projects[0]) codes.push('brief-write-brief-not-in-project');
    if (points.length === 0 || (briefs.length === 1 && points.some((p) => p.brief_id !== briefs[0].id))) codes.push('brief-write-points-not-in-brief');
    if (gone > 0) codes.push('brief-write-changed-earlier-rows');
    if (takes.length > 0) codes.push('switch-created-a-take');
    return { status: codes.length ? 'fail' : 'ok', codes, created: { projects: projects.length, briefs: briefs.length, points: points.length, takes: takes.length } };
}

/**
 * What the Focus card's progress line says after the switch, against the bytes the witness counted. The line is the product's
 * meaningProgressCopy (meaningReadiness.ts), chosen by MeaningMatcher's `fromCache`: "Downloading meaning-based detection… N%"
 * below 100% and "Downloaded 100%. Starting meaning-based detection…" at 100% when it is false ("Loading…" / "Loaded 100%…"
 * when true). readFocusInPage maps them to `downloading` / `starting-downloaded` (and `loading` / `starting-loaded`).
 * This flag covers one case only: a read after the switch showed `downloading` or `starting-downloaded` while no new meaning
 * request and no meaning byte crossed the network after the switch (focusSeen.downloadingCopyFromCache). false: it FAILs
 * focus-says-downloading-from-cache (#9; the product says "Loading" from its cache). true: reported only (copyRule 'evidence-only'). A meaning byte after the switch FAILs either way (meaning-model-downloaded-again).
 */
export const FOCUS_DOWNLOADING_COPY_IS_EVIDENCE_ONLY = false;

export const COLD_SWITCH_ROW = 'Open Mic then Focus Points downloads no model again';
export const COLD_SWITCH_ROW_ID = 'open-mic-then-focus-no-download';
export const COLD_SWITCH_LEG = 'J1.a';
/** The product's meaning cache (meaningAssetPins.ts MEANING_MODEL_CACHE), pinned against the source by the unit test. */
export const MEANING_CACHE_NAME = 'speaksharp-meaning-model-v1';
/** The built-in v2 loader's cache (ModelManager.ts TRANSFORMERS_CACHE: Xenova 2.17.2 useBrowserCache), pinned likewise. */
export const SPEECH_V2_CACHE_NAME = 'transformers-cache';
/** How long Focus Points may take to be ready after the switch, loading both models from the cache. */
export const FOCUS_READY_BOUND_MS = 90_000;
/**
 * "Ready, then failed" (Elon, Dec 24: the meaning worker can say ready and fail ~30 ms later). Focus counts as ready only after this
 * many consecutive reads of the 250 ms wait showed it ready with Start on (about 2 s, ~70x that window), with the in-page latch
 * (rwtFocusMeaning.ts armMeaningHold) seeing no failure after the ready. No take is started here (Sam ruling 2), so a failure that
 * only comes with the first match is J3.a/J3.b's to catch (their #10 row is decided after the live window).
 */
export const READY_HOLD_READS = 8;

type Verdict = 'PASS' | 'FAIL' | 'HOLD';
export type CacheFamily = 'speech' | 'meaning';
export type PinnedFile = { url: string; bytes: number | null; sha256: string | null };
export type PinnedCache = { family: CacheFamily; cacheName: string; files: PinnedFile[] };
export type PinnedCaches = { speech: PinnedCache | null; meaning: PinnedCache };

const frontendJson = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../frontend/src/${path}`, import.meta.url)), 'utf8')) as Record<string, unknown>;
type PinEntry = { path: string; sha256: string; bytes: number };

/**
 * The cache each model's loader reads and the exact request URLs it must find there, from the same pins the app ships (Node).
 * Speech mirrors ModelManager.cacheIdentity for the built-in v2 loader: `transformers-cache`, `/models/<localModelId>/<file>` for
 * each required cache file. Any other loader returns null (HOLD speech-cache-identity-unknown), never a guess.
 * Meaning mirrors meaningModelResponsePins: every pinned file under the served directory.
 */
export function pinnedModelCaches(origin: string): PinnedCaches {
    const at = new URL(origin).origin;
    const meaningPins = frontendJson('services/objective/meaning/meaningAssetPins.json') as { servedFrom: string; files: PinEntry[] };
    const scope = new URL(`${meaningPins.servedFrom}/`, at).href;
    const meaning: PinnedCache = { family: 'meaning', cacheName: MEANING_CACHE_NAME,
        files: meaningPins.files.map((f) => ({ url: new URL(f.path, scope).href, bytes: f.bytes, sha256: f.sha256 })) };
    const candidate = CANDIDATES[frontendJson('config/private-stt.config.json').candidate as keyof typeof CANDIDATES] as unknown as
        { engine: string; modelPackage?: unknown; execution: { localModelId?: string; cacheFiles?: readonly string[] }; assets: { servedFrom?: string; files?: PinEntry[] } } | undefined;
    let speech: PinnedCache | null = null;
    const localId = candidate?.execution.localModelId;
    const required = candidate?.execution.cacheFiles ?? [];
    if (candidate && candidate.engine === 'transformers-js' && !candidate.modelPackage && localId && required.length > 0) {
        const pinned = new Map((candidate.assets.files ?? []).map((f) => [f.path, f]));
        speech = { family: 'speech', cacheName: SPEECH_V2_CACHE_NAME, files: required.map((file) => {
            const pin = candidate.assets.servedFrom === `/models/${localId}` ? pinned.get(file) : undefined;
            return { url: new URL(`/models/${localId}/${file}`, at).href, bytes: pin?.bytes ?? null, sha256: pin?.sha256 ?? null };
        }) };
    }
    return { speech, meaning };
}

/** One pinned file as Cache Storage holds it: absent, or present with what its stored bytes measure. */
export type StoredFile = { present: false } | { present: true; opaque: boolean; bytes: number | null; sha256: string | null };
export type CacheRead = { available: false; reason: 'no-cache-storage' | 'not-secure' | 'read-failed' }
    | { available: true; caches: Array<{ family: CacheFamily; cacheName: string; exists: boolean; keyCount: number; files: StoredFile[] }> };

/**
 * IN THE PAGE (serialised by page.evaluate, so self-contained): open each named cache on this origin, list its keys, and for every
 * pinned URL read the stored body's size and SHA-256. Bodies are read in the page and only their measures leave it.
 * Never creates a cache: `caches.has` is asked first, because `caches.open` on a missing name would create it.
 */
export async function readModelCachesInPage(spec: Array<{ family: CacheFamily; cacheName: string; urls: string[]; hash: boolean }>): Promise<CacheRead> {
    if (typeof caches === 'undefined') return { available: false, reason: 'no-cache-storage' };
    if (typeof isSecureContext === 'boolean' && !isSecureContext) return { available: false, reason: 'not-secure' };
    try {
        const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
        const out: Array<{ family: CacheFamily; cacheName: string; exists: boolean; keyCount: number; files: StoredFile[] }> = [];
        for (const { family, cacheName, urls, hash } of spec) {
            if (!(await caches.has(cacheName))) { out.push({ family, cacheName, exists: false, keyCount: 0, files: urls.map(() => ({ present: false as const })) }); continue; }
            const cache = await caches.open(cacheName);
            const keys = new Set((await cache.keys()).map((r) => r.url));
            const files: StoredFile[] = [];
            for (const url of urls) {
                const stored = keys.has(url) ? await cache.match(url) : undefined;
                if (!stored) { files.push({ present: false }); continue; }
                if (stored.type === 'opaque' || stored.type === 'opaqueredirect') { files.push({ present: true, opaque: true, bytes: null, sha256: null }); continue; }
                const body = await stored.arrayBuffer();
                files.push({ present: true, opaque: false, bytes: body.byteLength, sha256: hash ? hex(await crypto.subtle.digest('SHA-256', body)) : null });
            }
            out.push({ family, cacheName, exists: true, keyCount: keys.size, files });
        }
        return { available: true, caches: out };
    } catch {
        return { available: false, reason: 'read-failed' };
    }
}

export type CacheMarker = {
    /** Every pinned file of this family stored with its pinned size and digest. */
    complete: Record<CacheFamily, boolean>;
    evidence: Record<CacheFamily, { pinned: number; present: number; verified: number; mismatched: number; opaque: number }>;
    hold: string[];
};

/** What the Cache Storage read proves about each family, against the pins. Unverifiable is never complete. */
export function cacheMarkerOf(pins: PinnedCaches, read: CacheRead): CacheMarker {
    const empty = { pinned: 0, present: 0, verified: 0, mismatched: 0, opaque: 0 };
    const marker: CacheMarker = { complete: { speech: false, meaning: false }, evidence: { speech: { ...empty }, meaning: { ...empty } }, hold: [] };
    if (!pins.speech) marker.hold.push('speech-cache-identity-unknown');
    if (!read.available) { marker.hold.push(`cache-storage-${read.reason}`); return marker; }
    for (const family of ['speech', 'meaning'] as const) {
        const pinned = pins[family];
        const stored = read.caches.find((c) => c.family === family);
        if (!pinned) continue;
        const e = marker.evidence[family];
        e.pinned = pinned.files.length;
        if (!stored || stored.cacheName !== pinned.cacheName || stored.files.length !== pinned.files.length) { marker.hold.push(`${family}-cache-unread`); continue; }
        pinned.files.forEach((pin, i) => {
            const file = stored.files[i];
            if (!file.present) return;
            e.present += 1;
            if (file.opaque) { e.opaque += 1; return; }
            const sizeOk = pin.bytes === null || file.bytes === pin.bytes;
            const digestOk = pin.sha256 === null || file.sha256 === pin.sha256;
            if (sizeOk && digestOk) e.verified += 1; else e.mismatched += 1;
        });
        marker.complete[family] = e.pinned > 0 && e.verified === e.pinned;
        if (e.opaque > 0) marker.hold.push(`${family}-cache-entry-opaque`);
        if (e.mismatched > 0) marker.hold.push(`${family}-cache-entry-not-verified`);
    }
    return marker;
}

/** The Focus Points page after the switch, read in one page task. */
export type FocusRead = {
    /** The points dialog opened (Products → Focus Points reached Focus). */
    dialog: boolean;
    /** The Focus session page was reached through "Head to session" (the speech side is visible only there). */
    sessionPage: boolean;
    meaningReady: boolean; meaningFailed: boolean;
    micStartEnabled: boolean; micDownloadShown: boolean;
    /** `<html data-model-status>`: download-required means the page wants the speech model again. */
    modelStatus: string | null;
    /**
     * What the Focus card's progress line says, as a closed word: `preparing` (focus-meaning-preparing), `downloading` / `loading`
     * (below 100%), `starting-downloaded` / `starting-loaded` (100%, the model still starting, Start held), null when none shows.
     */
    meaningCopy: MeaningCopy | null;
    /** The meaning bar's aria-valuenow while it shows. */
    meaningPct: number | null;
};
export type MeaningCopy = 'preparing' | 'downloading' | 'loading' | 'starting-downloaded' | 'starting-loaded' | 'other';

export function readFocusInPage(): FocusRead {
    const el = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const shown = (id: string) => { const e = el(id); return !!e && e.getClientRects().length > 0; };
    const start = el('mic-start') as HTMLButtonElement | null;
    // The product's words: FocusMeaningOptIn.tsx (base: "Loading|Downloading meaning-based detection… N%"; bars patch:
    // meaningReadiness.ts meaningProgressCopy, "Loaded|Downloaded 100%. Starting meaning-based detection…").
    const line = shown('focus-meaning-progress') ? (el('focus-meaning-progress')!.textContent ?? '') : null;
    const meaningCopy: MeaningCopy | null = line === null ? (shown('focus-meaning-preparing') ? 'preparing' : null)
        : /\bStarting\b/.test(line) ? (/\bLoaded\b/.test(line) ? 'starting-loaded' : /\bDownloaded\b/.test(line) ? 'starting-downloaded' : 'other')
            : /^\s*Loading\b/.test(line) ? 'loading' : /^\s*Downloading\b/.test(line) ? 'downloading' : 'other';
    const bar = document.querySelector('[data-testid="focus-meaning-progress"] [role="progressbar"]');
    const raw = bar?.getAttribute('aria-valuenow');
    const now = raw === null || raw === undefined ? NaN : Number(raw);
    return {
        dialog: shown('objective-setup-dialog'),
        sessionPage: shown('focus-points-rail') || shown('mic-start') || shown('mic-download') || shown('mic-checking'),
        meaningReady: shown('focus-meaning-ready'), meaningFailed: shown('focus-meaning-failed'),
        micStartEnabled: !!start && start.getClientRects().length > 0 && !start.disabled && start.getAttribute('aria-disabled') !== 'true',
        micDownloadShown: shown('mic-download'),
        modelStatus: document.documentElement.getAttribute('data-model-status'),
        meaningCopy, meaningPct: line !== null && Number.isFinite(now) ? now : null,
    };
}

/**
 * Across every read of the Focus page during the wait: the progress words seen, and whether Start was on while the meaning card
 * still prepared the model (its preparing or progress line showing, not ready). A build with the meaning feature off shows no
 * card, so it is held as meaning-never-requested, never failed here.
 */
export type FocusSeen = { copies: MeaningCopy[]; startBeforeMeaningReady: boolean;
    /** A read showing the meaning failure after a read that showed it ready. */
    failedAfterReady?: boolean;
    /** Start on while the card showed the meaning failure (Focus Points must not start without it). */
    startWithMeaningFailed?: boolean;
    /** The trailing run of reads on the session page with meaning ready and Start on. */
    readyStreak?: number };
export function seenAcross(reads: ReadonlyArray<FocusRead | null>): FocusSeen {
    const copies = [...new Set(reads.flatMap((r) => (r?.meaningCopy ? [r.meaningCopy] : [])))];
    const firstReady = reads.findIndex((r) => !!r?.meaningReady);
    const ready = (r: FocusRead | null) => !!r && r.sessionPage && r.meaningReady && r.micStartEnabled && !r.meaningFailed;
    let readyStreak = 0;
    for (let i = reads.length - 1; i >= 0 && ready(reads[i]); i -= 1) readyStreak += 1;
    return { copies, startBeforeMeaningReady: reads.some((r) => !!r && r.sessionPage && r.micStartEnabled && !r.meaningReady && !!r.meaningCopy),
        failedAfterReady: firstReady >= 0 && reads.slice(firstReady).some((r) => !!r?.meaningFailed),
        startWithMeaningFailed: reads.some((r) => !!r && r.sessionPage && r.micStartEnabled && r.meaningFailed),
        readyStreak };
}

export type ColdSwitchInput = {
    transfers: readonly ModelTransfer[];
    faults: readonly WitnessFault[];
    marker: CacheMarker;
    focus: FocusRead | null;
    /** "Head to session" was pressed (J1_END_BRIEF_WRITE_ALLOWED). */
    briefWritten: boolean;
    /** Ruling 2: this account's own rows around the press (briefWriteVerdict). Absent with the brief written: HOLD brief-write-unread. */
    briefWrite?: BriefWrite | null;
    /** Every Focus read of the wait (seenAcross). Absent: only the last read is known (pure callers; the live step always passes it). */
    focusSeen?: FocusSeen | null;
    /** The in-page latch from the session page on (rwtFocusMeaning.ts). Absent: not used (pure callers); null: not read (HOLD). */
    meaningHold?: MeaningHold | null;
    /** The HTTP cache while the witness watched (witness.httpCache()); null or absent: not known. */
    httpCache?: HttpCacheMode | null;
    copyEvidenceOnly?: boolean;
    /**
     * Why "Head to session" was not pressed (F9 owner): the run-owned account was not confirmed (at the check before the rows were
     * read, or again right before the press), its rows were not read first, or the very first owner read at run entry never answered.
     */
    briefRefused?: 'owner-not-confirmed-before-write' | 'brief-before-unread' | 'owner-unread-at-entry' | null;
    /** Sam, Dec 24 (4): the witness's request coverage by phase, page and worker (witness.requestCounts()); evidence only, its HOLD is a fault. */
    coverage?: ModelRequestCoverage | null;
};
export type ColdSwitchFamilyEvidence = { before: { requests: number; networkBytes: number }; inFlightAtSwitch: { requests: number; bytesAfter: number };
    after: { newRequests: number; networkBytes: number; answeredFromCache: number } };
export type RowEvidence = Record<string, string | number | boolean | null>;
export type ColdSwitchResult = {
    verdict: Verdict; codes: string[]; detail: string;
    /** The receipt row's evidence: the same facts, flat (dotted keys), codes joined. */
    rowEvidence: RowEvidence;
    evidence: { leg: string; id: string; speech: ColdSwitchFamilyEvidence; meaning: ColdSwitchFamilyEvidence;
        runtimeAgainRequests: number; runtimeAgainBytes: number; runtimeRule: 'evidence-only' | 'gating' | 'cache-mode-unread'; httpCache: HttpCacheMode['by'];
        cache: CacheMarker['evidence']; cacheComplete: CacheMarker['complete'];
        focus: FocusRead | null; briefWritten: boolean; speechSideObserved: boolean; brief: BriefWrite['created'] & { status: BriefWrite['status'] | 'not-written' };
        focusSeen: { copies: string; startBeforeMeaningReady: boolean; downloadingCopyFromCache: boolean; readyStreak: number | null; failedAfterReady: boolean | null } | null;
        meaningHold: 'not-used' | 'unread' | 'failed-after-ready' | 'held' | 'ready-not-seen'; copyRule: 'evidence-only' | 'gating';
        /** Model requests by phase: what Playwright saw, and what is on record from the page and from its workers (null: not read). */
        coverage: ModelRequestCoverage | null };
};

const WEIGHTS_MIN_BYTES = 1_000_000;
/**
 * No bytes crossed for the model, or the server confirmed the kept copy (304). Review, 25 Dec: an ambiguous status (the id was
 * sent more than once) is never that confirmation; it proves a download only by the weights bound, and below it is unread.
 */
const answeredFromCache = (t: ModelTransfer) => (t.status === 304 && !t.statusAmbiguous) || (t.finished && t.bytes === 0);
const statusUnread = (t: ModelTransfer) => t.statusAmbiguous === true && t.bytes > 0 && t.bytes < WEIGHTS_MIN_BYTES;
const brought = (t: ModelTransfer) => (t.statusAmbiguous ? t.bytes >= WEIGHTS_MIN_BYTES : t.bytes > 0 && t.status !== 304);

export const COLD_SWITCH_DETAIL = Object.freeze({
    PASS: 'after a cold Open Mic start both models were verified in the cache before the first Focus Points visit, and Focus Points was ready with no model downloaded again',
    FAIL: 'the first Focus Points visit after a cold Open Mic start downloaded a model again, or offered the speech download again',
    HOLD: 'the cold Open Mic to Focus Points switch was not fully witnessed',
});

/** FAIL beats HOLD beats PASS. Pure: the unit test drives today's build, the fixed build and every HOLD through it. */
export function judgeColdSwitch(input: ColdSwitchInput): ColdSwitchResult {
    const { transfers, faults, marker, focus, briefWritten } = input;
    const httpCache: HttpCacheMode = input.httpCache ?? { disabled: null, by: 'unread' };
    const runtimeAgain = transfers.filter((t) => t.family === 'runtime' && t.phase === 'reuse' && t.again && !answeredFromCache(t) && !statusUnread(t));
    // Each repeat by who asked for it: a page-only ACK covers the page's own requests, never a worker's.
    const runtimeUncovered = runtimeAgain.filter((t) => !runtimeRedownloadIsEvidenceOnly(httpCache, t.from));
    const runtimeRule = (runtimeAgain.length > 0 ? runtimeUncovered.length === 0 : runtimeRedownloadIsEvidenceOnly(httpCache)) ? 'evidence-only' as const
        : httpCache.disabled === false ? 'gating' as const : 'cache-mode-unread' as const;
    const copyEvidenceOnly = input.copyEvidenceOnly ?? FOCUS_DOWNLOADING_COPY_IS_EVIDENCE_ONLY;
    const seen = input.focusSeen ?? (focus ? seenAcross([focus]) : null);
    const fail: string[] = [];
    const hold: string[] = [];
    const family = (name: CacheFamily): ColdSwitchFamilyEvidence => {
        const before = transfers.filter((t) => t.family === name && t.phase === 'first');
        const across = before.filter((t) => t.acrossSwitch);
        const after = transfers.filter((t) => t.family === name && t.phase === 'reuse');
        return {
            before: { requests: before.length, networkBytes: before.reduce((s, t) => s + t.bytes - (t.acrossSwitch?.bytes ?? 0), 0) },
            inFlightAtSwitch: { requests: across.length, bytesAfter: across.reduce((s, t) => s + (t.acrossSwitch?.bytes ?? 0), 0) },
            after: { newRequests: after.filter((t) => !answeredFromCache(t)).length, networkBytes: after.reduce((s, t) => s + (brought(t) ? t.bytes : 0), 0),
                answeredFromCache: after.filter(answeredFromCache).length },
        };
    };
    const speech = family('speech');
    const meaning = family('meaning');
    // A NEW request after the switch for model bytes. In flight before the switch and still running is not new (Sam).
    const newAfter = (name: CacheFamily) => transfers.some((t) => t.family === name && t.phase === 'reuse' && !answeredFromCache(t) && !statusUnread(t));
    if (newAfter('meaning')) fail.push(meaning.before.requests === 0 ? 'meaning-not-fetched-with-speech' : 'meaning-model-downloaded-again');
    if (newAfter('speech')) fail.push('speech-model-downloaded-again');
    // Ruling 1: a pinned model file that arrived over the network a second time, before the switch too, is a download again.
    for (const name of ['speech', 'meaning'] as const) {
        if (transfers.some((t) => t.family === name && t.phase === 'first' && t.again && brought(t))) fail.push(`${name}-model-downloaded-again`);
    }
    if (runtimeUncovered.length > 0 && runtimeRule === 'gating') fail.push('runtime-downloaded-again');
    if (runtimeUncovered.length > 0 && runtimeRule === 'cache-mode-unread') hold.push('runtime-again-cache-mode-unread');
    // Review, 25 Dec: a repeat whose status is not its own and whose bytes prove nothing, or whose earlier arrival is unread: HOLD.
    for (const name of ['speech', 'meaning', 'runtime'] as const) {
        if (transfers.some((t) => t.family === name && t.phase === 'reuse' && (statusUnread(t) || (name === 'runtime' && t.againUnknown === true && !answeredFromCache(t))))) hold.push(`${name}-status-ambiguous`);
    }
    // Ruling 1: an unknown model file FAILs whenever it is asked for (before or after the switch, from the cache or not).
    if (transfers.some((t) => t.family === 'other')) fail.push('unknown-model-requested');
    if (transfers.some((t) => t.family === 'off-site')) fail.push('off-site-model-requested');
    const speechSideObserved = briefWritten && !!focus?.sessionPage;
    if (focus && speechSideObserved && (focus.micDownloadShown || focus.modelStatus === 'download-required')) fail.push('speech-download-offered-again');
    // PO 24 Dec: "No use should start until both are available." Start on while the card still prepares the meaning model, or
    // while it shows that the meaning model failed.
    if (seen?.startBeforeMeaningReady) fail.push('focus-start-before-meaning-ready');
    if (seen?.startWithMeaningFailed) fail.push('focus-start-with-meaning-failed');
    // The card said it was downloading while no meaning byte crossed the network after the switch (FOCUS_DOWNLOADING_COPY_IS_EVIDENCE_ONLY).
    const downloadingCopyFromCache = !!seen && seen.copies.some((c) => c === 'downloading' || c === 'starting-downloaded')
        && meaning.after.newRequests === 0 && meaning.after.networkBytes === 0;
    if (downloadingCopyFromCache && !copyEvidenceOnly) fail.push('focus-says-downloading-from-cache');

    for (const name of ['speech', 'meaning'] as const) {
        if (name === 'meaning' && !transfers.some((t) => t.family === 'meaning')) { hold.push('meaning-never-requested'); continue; }
        if (!transfers.some((t) => t.family === name && t.phase === 'first' && t.weights && t.finished && (t.status === 200 || t.statusAmbiguous) && t.bytes - (t.acrossSwitch?.bytes ?? 0) >= WEIGHTS_MIN_BYTES)) {
            hold.push(`${name}-first-load-not-witnessed`);
        }
    }
    if (input.briefRefused) hold.push(input.briefRefused);
    const briefWrite = briefWritten ? input.briefWrite ?? briefWriteVerdict(null, null) : null;
    if (briefWrite?.status === 'fail') fail.push(...briefWrite.codes);
    if (briefWrite?.status === 'unread') hold.push(...briefWrite.codes);
    if (!marker.complete.speech || !marker.complete.meaning) hold.push('prefetch_unfinished');
    hold.push(...marker.hold);
    if (!focus) hold.push('focus-unread');
    else if (!focus.dialog && !focus.sessionPage) hold.push('focus-not-reached');
    else if (!briefWritten) hold.push('speech-side-not-observed');
    else if (!focus.sessionPage) hold.push('focus-session-not-reached');
    else if (!focus.meaningReady || !focus.micStartEnabled) hold.push(focus.meaningFailed ? 'focus-meaning-failed' : 'focus-not-ready-within-bound');
    // "Ready, then failed": ready must hold (READY_HOLD_READS reads, no failure latched after it), else the switch is not proven ready.
    else if (input.meaningHold?.failedAfterReady || input.meaningHold?.failedNow || input.focusSeen?.failedAfterReady) hold.push('focus-meaning-failed-after-ready');
    else if (input.focusSeen && (input.focusSeen.readyStreak ?? 0) < READY_HOLD_READS) hold.push('focus-ready-not-held');
    else if (input.meaningHold === null || (input.meaningHold !== undefined && !input.meaningHold.readySeen)) hold.push('focus-ready-hold-unread');
    hold.push(...new Set(faults));
    const codes = [...new Set([...fail, ...hold])];
    const verdict: Verdict = fail.length ? 'FAIL' : hold.length ? 'HOLD' : 'PASS';
    const evidence: ColdSwitchResult['evidence'] = { leg: COLD_SWITCH_LEG, id: COLD_SWITCH_ROW_ID, speech, meaning,
        runtimeAgainRequests: runtimeAgain.length, runtimeAgainBytes: runtimeAgain.reduce((s, t) => s + t.bytes, 0),
        runtimeRule, httpCache: httpCache.by,
        cache: marker.evidence, cacheComplete: marker.complete, focus, briefWritten, speechSideObserved,
        brief: briefWrite ? { status: briefWrite.status, ...briefWrite.created } : { status: 'not-written', projects: 0, briefs: 0, points: 0, takes: 0 },
        focusSeen: seen ? { copies: seen.copies.join(','), startBeforeMeaningReady: seen.startBeforeMeaningReady, downloadingCopyFromCache,
            readyStreak: seen.readyStreak ?? null, failedAfterReady: seen.failedAfterReady ?? null } : null,
        meaningHold: input.meaningHold === undefined ? 'not-used' : input.meaningHold === null ? 'unread'
            : input.meaningHold.failedAfterReady || input.meaningHold.failedNow ? 'failed-after-ready' : input.meaningHold.readySeen ? 'held' : 'ready-not-seen',
        copyRule: copyEvidenceOnly ? 'evidence-only' : 'gating', coverage: input.coverage ?? null };
    return { verdict, codes, detail: COLD_SWITCH_DETAIL[verdict], evidence, rowEvidence: { codes: codes.join(','), ...flatten(evidence) } };
}

function flatten(value: unknown, prefix = ''): RowEvidence {
    if (value === null || typeof value !== 'object') return { [prefix]: value as string | number | boolean | null };
    return Object.entries(value).reduce<RowEvidence>((out, [k, v]) => ({ ...out, ...flatten(v, prefix ? `${prefix}.${k}` : k) }), {});
}

/** Whether the page holds this account's session now (J1.d ends signed out). Unreadable storage is not signed in. */
export async function signedInAs(page: Pick<Page, 'evaluate'>, uid: string): Promise<boolean> {
    if (!uid) return false;
    const entries = await page.evaluate(() => Object.keys(localStorage).map((k) => ({ key: k, value: localStorage.getItem(k) ?? '' }))).catch(() => null);
    return !!entries && extractUidFromAuthStorage(entries) === uid;
}

type Witness = Awaited<ReturnType<typeof trackModelReuse>>;
type Sleep = (ms: number) => Promise<void>;
/** How long one read of the owner or of the account's rows may take before it counts as not read (HOLD, never a press). */
const OWNED_READ_BOUND_MS = 15_000;
/** The read's answer, or `fallback` once `ms` pass (or it throws): a read that never answers cannot hold the step forever. */
async function boundedRead<T>(read: () => Promise<T>, ms: number, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<T>((done) => { timer = setTimeout(() => { done(fallback); }, ms); });
    try { return await Promise.race([Promise.resolve().then(read).catch(() => fallback), late]); } finally { clearTimeout(timer); }
}

/** The Products → Focus Points switch at the end of J1, observed and judged. Never throws: a broken step is HOLD, not a crash. */
export async function runColdSwitch(page: Page, witness: Witness | null, options: {
    /** Signs this account back in on the sign-in form the page shows (J1.d ends signed out). */
    signInOnShownForm: (() => Promise<void>) | null;
    /** Reads whether the page holds this account's session now. */
    signedIn: () => Promise<boolean>;
    briefAllowed?: boolean; boundMs?: number; sleep?: Sleep;
    /** Bound on each owner and owned-rows read (OWNED_READ_BOUND_MS): one that does not answer is not read. */
    readBoundMs?: number;
    /** Ruling 2: reads this account's own rows (readOwnedBriefRows with the run's service role and uid). Absent: HOLD. */
    ownedBriefRows?: () => Promise<OwnedBriefRows | null>;
    /** Test seams: the real ones press the header's Products → Focus Points and read the shipped pins. */
    openFocus?: () => Promise<void>; pins?: (origin: string) => PinnedCaches;
}): Promise<ColdSwitchResult> {
    const briefAllowed = options.briefAllowed ?? J1_END_BRIEF_WRITE_ALLOWED;
    const boundMs = options.boundMs ?? FOCUS_READY_BOUND_MS;
    const sleep: Sleep = options.sleep ?? ((ms) => page.waitForTimeout(ms));
    let marker: CacheMarker = { complete: { speech: false, meaning: false }, evidence: { speech: { pinned: 0, present: 0, verified: 0, mismatched: 0, opaque: 0 }, meaning: { pinned: 0, present: 0, verified: 0, mismatched: 0, opaque: 0 } }, hold: ['cache-unread'] };
    let focus: FocusRead | null = null;
    const reads: Array<FocusRead | null> = [];
    let briefWritten = false;
    let briefWrite: BriefWrite | null = null;
    let holdArmed = false;
    let briefRefused: ColdSwitchInput['briefRefused'] = null;
    const readBoundMs = options.readBoundMs ?? OWNED_READ_BOUND_MS;
    const reader = options.ownedBriefRows ?? (async () => null);
    const ownedRows = () => boundedRead<OwnedBriefRows | null>(reader, readBoundMs, null);
    try {
        // Sam, Dec 24 (0034, 4a): the run-entry owner read is bounded like every later one. One that never answers (or throws) is
        // not a "signed out": nothing is signed in, opened or pressed on an unknown page, and the row HOLDs owner-unread-at-entry.
        const atEntry = await boundedRead<boolean | 'unread'>(options.signedIn, readBoundMs, 'unread');
        if (atEntry === 'unread') { briefRefused = 'owner-unread-at-entry'; throw new Error('owner unread at entry'); }
        if (!atEntry) {
            // J1.d's last step signs out. Sign back in the way it did: the sign-in form, this account's own closure.
            if (!options.signInOnShownForm) throw new Error('no sign-in');
            await page.goto('/auth/signin');
            await options.signInOnShownForm();
        }
        const pins = (options.pins ?? pinnedModelCaches)(new URL(page.url()).origin);
        const spec = (['speech', 'meaning'] as const).flatMap((f) => { const p = pins[f]; return p ? [{ family: f, cacheName: p.cacheName, urls: p.files.map((x) => x.url), hash: true }] : []; });
        marker = cacheMarkerOf(pins, await page.evaluate(readModelCachesInPage, spec).catch(() => ({ available: false as const, reason: 'read-failed' as const })));
        // The switch: model bytes from here on are new requests, unless already in flight.
        witness?.startReuse();
        await (options.openFocus ?? (() => openProductsItem(page, 'focus-points')))();
        await page.getByTestId('objective-setup-dialog').waitFor({ state: 'visible', timeout: 30_000 });
        if (briefAllowed) {
            await page.getByTestId('objective-goal-select').selectOption('other');
            await page.getByTestId('objective-goal-input').fill('Practice one point');
            await page.getByTestId('objective-point-label-0').fill('Say the main point first');
            // Sam, Dec 24 (F9 owner): immediately before the write, the page must hold exactly the run-owned account (after any
            // sign-in above) and its own rows must have been read; an unknown or other owner, or an unread snapshot, never presses.
            // Each read is bounded: one that never answers is not confirmed, and nothing is pressed.
            const owner = await boundedRead(options.signedIn, readBoundMs, false);
            const before = owner ? await ownedRows() : null;
            // Sam, Dec 24 (0034, 1): the before-snapshot is asynchronous, so the page could change account while it ran. The owner
            // is read again after it, immediately before the press (same bound); changed or unread: no press.
            const ownerAtPress = owner && before ? await boundedRead(options.signedIn, readBoundMs, false) : false;
            if (!owner) briefRefused = 'owner-not-confirmed-before-write';
            else if (!before) briefRefused = 'brief-before-unread';
            else if (!ownerAtPress) briefRefused = 'owner-not-confirmed-before-write';
            else {
                await page.getByTestId('objective-setup-submit').click();
                briefWritten = true;
                await page.waitForURL(/\/session/, { timeout: 45_000 });
                // The write lands with the press; read until it shows (bounded), then judge exactly what it created.
                for (const end = Date.now() + 10_000; ;) {
                    briefWrite = briefWriteVerdict(before, await ownedRows());
                    if (briefWrite.status !== 'fail' || briefWrite.created.projects > 0 || Date.now() >= end) break;
                    await sleep(250);
                }
            }
        }
        // "Ready, then failed": from the session page on, the page latches a meaning failure shown after the ready.
        if (briefWritten) holdArmed = await armMeaningHold(page, true);
        // Wait for ready to HOLD (READY_HOLD_READS reads), for a failure, or for model bytes after the switch (already decisive).
        // A brief refused before the press (F9 owner) is already HOLD and was never written, so the page stays on the points
        // dialog: no read can show a ready session page there, and it never waits out the bound for one (one read below).
        const decided = () => (witness?.snapshot() ?? []).some((t) => (t.family === 'speech' || t.family === 'meaning') && t.phase === 'reuse' && t.bytes > 0);
        for (const end = Date.now() + (briefRefused ? 0 : boundMs); Date.now() < end;) {
            focus = await page.evaluate(readFocusInPage).catch(() => null);
            reads.push(focus);
            const ready = !!focus && (briefAllowed ? (seenAcross(reads).readyStreak ?? 0) >= READY_HOLD_READS : focus.dialog);
            if (ready || focus?.meaningFailed || focus?.micDownloadShown || decided()) break;
            await sleep(250);
        }
        focus = await page.evaluate(readFocusInPage).catch(() => focus);
        reads.push(focus);
    } catch {
        focus ??= await page.evaluate(readFocusInPage).catch(() => null);
        reads.push(focus);
    }
    witness?.switched('focus-points', !!focus?.meaningReady && !!focus?.micStartEnabled);
    const meaningHold = holdArmed ? await readMeaningHold(page) : null;
    const observed = witness ? await witness.observed() : { transfers: [], faults: ['not-started' as const] };
    const httpCache = witness ? await witness.httpCache().catch(() => null) : null;
    // Read after observed(): the coverage its faults were judged on.
    let coverage: ModelRequestCoverage | null = null;
    try { coverage = witness?.requestCounts?.() ?? null; } catch { coverage = null; }
    await witness?.stop();
    return judgeColdSwitch({ transfers: observed.transfers, faults: observed.faults, marker, focus, briefWritten, briefWrite, focusSeen: seenAcross(reads), httpCache,
        meaningHold: briefWritten ? meaningHold : undefined, briefRefused, coverage });
}
