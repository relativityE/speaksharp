/**
 * J1.d in the browser: the steps that produce `J1dObservations` (rwtJ1dJourney.ts judges them). Sam (16 Nov), option 1a: J1.d
 * runs in J1.a's worker, on J1.a's run-owned account and J1.a's known saved takes, reusing J1.a's in-memory sign-in closure and
 * the real sign-in form. No password file, magic link, new account or prior bearer.
 *
 * Order: owner reads the exact take (paired control, before) → sign out through the app with the recorder armed → anonymous probe
 * of the exact take from the page's own signed-out state → open the take's deep link signed out → sign in on the shown form →
 * the exact deep link renders that take → the mic stays off → every known take is in the owner's history read, its two most recent
 * are the Recent sessions rows, and every known take reopens → owner reopens the exact
 * take (paired control, after) → final sign-out. Content-free: digests, counts, booleans, routes and statuses only.
 */
import type { Page, Request } from '@playwright/test';
import { extractUidFromAuthStorage } from './proofAuthority';
import { waitForAppVisibleReady } from '../../e2e/helpers';
import { liveMicTracks, micAcquisitions, signOutThroughProduct } from './rwtJourney';
import { classifyJourneyWrite, digestOf, EMAIL_REFUSAL, EXAMPLE_LABEL, hasRetiredPlanWords, historyResponseIds, isOwnerHistoryRead, pollUntil, RECENT_SESSIONS_SHOWN, type J1dObservations,
    loadedReviewSessionId, type MicState, type PublicPagesRead, PASSWORD_REFUSAL, type RecentRowValues, type SavedTakeFacts, type ShownTranscript, statesThePrice } from './rwtJ1dJourney';
import { DELIVERY_KEYS, type DeliveryKey, readSessionRowMarkersInPage } from './rwtDeliveryMarkers';
import { PR_A_MARKERS } from './rwtPrAReviewChecks';
import { type CompareObservation, GOAL_PICKS, type GoalCardRead, type GoalsRead, readCompareDialogInPage, readGoalCardInPage, readPracticeSpellingInPage,
    readRuleMethodInPage, type RuleMethodRead } from './rwtProgressPageChecks';
import { type AfterRecordingImprovement, expectedSessionImprovement, type ImprovementAdmin, readImprovementScreen,
    SAVED_IMPROVEMENT } from './rwtSessionImprovementShown';
import { CLOSE_APP_INSTANCE_PATH, routeOf, SignOutRecorder } from './rwtSignOutRecorder';
import { chooseTrackProgress, type ControlsPage, exerciseProgressControls, type OverviewPage, type ProgressOverviewRead, readOverviewWhenReady } from './rwtProgressOverview';
import { REPEAT_CHANGE_ROOT, type RepeatChangeObservation, type RepeatChangeRead, readRepeatChange } from './rwtRepeatChange';
import { fillerMapSaved, readRepeatSavedInPage, REPEAT_SIGNAL_TESTIDS, type RepeatObservation, repeatOriginInPage } from './rwtRepeatOrigin';

export interface J1dLegContext {
    page: Page;
    /** The Supabase origin the page talks to. */
    backendOrigin: string;
    /** J1.a's run-owned account (its UID, in memory only). */
    ownerUid: string;
    /** The owner's saved takes (j1dKnownTakes), in memory only; the first is the deep link's requested take. */
    takeIds: readonly string[];
    /** Why the owner's saved takes could not be fully established before sign-out (j1dKnownTakes); null or absent when they were. */
    knownTakesHold?: string | null;
    /** J1.a's closure: sign in on the auth form the page already shows. */
    signInOnShownForm: () => Promise<void>;
    /** Nightly audit Dec 23: each known take's saved values, read before sign-out (readSavedTakeFacts), by take id; null when unread. */
    savedTakes?: Readonly<Record<string, SavedTakeFacts>> | null;
    /**
     * Finding 51: J1.b's repeat take C (one of `takeIds`), C's after-recording Session improvement as J1.b read it, and the
     * service-role client for the app's calculation over C's saved rows. Absent → the row HOLDs.
     */
    improvementTakeId?: string | null;
    /**
     * The journey's linked repeat: the take started from the saved review's own practice action (J1.d: B), whose saved target
     * and tip the repeat row is judged on. C, started from the button under the review, repeats B the same way (`repeats`).
     */
    linkedRepeatTakeId?: string | null;
    /** The original the journey selected before that press (J1.d: A); the linked repeat must be saved against exactly it. */
    linkedRepeatOriginalId?: string | null;
    /** PO 2027-01-01: each repeat the journey made, the take it repeats, and what its own review showed right after recording. */
    repeats?: readonly { takeId: string; originalId: string; name: string; afterRecording: RepeatChangeRead | null }[];
    afterRecordingImprovement?: AfterRecordingImprovement | null;
    improvementAdmin?: ImprovementAdmin | null;
}

/**
 * Nightly audit Dec 23 (#7): what the reopened detail shows of its transcript, in one page snapshot, polled (bounded) until a
 * transcript kind renders. Only a digest of the shown (trimmed) text leaves the page, computed IN the page.
 */
async function shownTranscript(page: Page, timeoutMs = 10_000): Promise<ShownTranscript> {
    const once = () => page.evaluate(async () => {
        const byId = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
        const available = byId('session-detail-transcript');
        const others = (['expired', 'not_captured', 'unavailable'] as const).filter((k) => byId(`session-detail-transcript-${k}`).length > 0);
        const kinds = [...(available.length > 0 ? ['available'] : []), ...others];
        const kind = available.length > 1 || kinds.length > 1 ? 'several' : (kinds[0] ?? 'none');
        let digest: string | null = null;
        if (kind === 'available') {
            const bytes = new TextEncoder().encode(available[0].innerText.trim());
            digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map((b) => b.toString(16).padStart(2, '0')).join('');
        }
        return { kind, digest } as ShownTranscript;
    }).catch((): ShownTranscript => ({ kind: 'none', digest: null }));
    let seen: ShownTranscript = { kind: 'none', digest: null };
    await pollUntil(() => seen.kind !== 'none', async (ms) => { seen = await once(); if (seen.kind === 'none') await page.waitForTimeout(ms); }, timeoutMs);
    return seen.kind === 'none' ? once() : seen;
}

/** Nightly audit Dec 23 (#8): the Recent sessions row's shown pace, pauses, fillers and duration (AnalyticsDashboard SessionHistoryItem). */
async function recentRowValues(page: Page, takeId: string): Promise<RecentRowValues> {
    const ids = Object.fromEntries(DELIVERY_KEYS.map((k) => [k, PR_A_MARKERS.sessionRow(k, takeId)])) as Record<DeliveryKey, string>;
    const unread = Object.fromEntries(DELIVERY_KEYS.map((k) => [k, undefined])) as Record<DeliveryKey, undefined>;
    const markers = await page.evaluate(readSessionRowMarkersInPage, ids).catch(() => unread);
    const duration = await page.evaluate((id) => {
        const row = document.querySelector(`[data-testid="session-history-item-${id}"]`);
        const shown = Array.from(row?.querySelectorAll('span') ?? []).map((s) => s.textContent?.trim() ?? '').filter((t) => /^\d+:\d{2}$/.test(t));
        return shown.length === 1 ? shown[0] : null;
    }, takeId).catch(() => null);
    return { markers, duration };
}

/**
 * Finding 44: the person taps "How we worked this out" on the rule card (a <details>; no write), then the opened method is read.
 * Bounded: waits up to 5 s for the card the Recent rows' history produces; no card stays a HOLD.
 */
async function ruleMethodAfterTap(page: Page): Promise<RuleMethodRead | null> {
    try {
        const card = page.getByTestId('try-this-next');
        await card.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
        if ((await card.count()) === 1) await card.getByTestId('hero-method').click({ timeout: 5_000 }).catch(() => undefined);
        return await page.evaluate(readRuleMethodInPage, undefined);
    } catch {
        return null;
    }
}

/**
 * Finding 45 (PO Dec 27: one visible press, no boxes): press "Compare sessions", read the dialog, close it. Client state only.
 * `ids` are the two Recent rows, newest first. The app compares the newest take with the one before it in the same product and puts the
 * older first; `takes` are returned in that order, and every measure is still checked against its own row.
 */
export async function compareRecentRows(page: Page, ids: readonly [string, string]): Promise<CompareObservation> {
    const [newer, older] = ids;
    try {
        const press = page.getByRole('button', { name: 'Compare sessions' });
        if (!(await press.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false))) return { kind: 'not_offered' };
        await press.click({ timeout: 5_000 });
        await page.locator('[aria-label="Session Comparison"]').first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
        return { kind: 'read', takes: [digestOf(older), digestOf(newer)], read: await page.evaluate(readCompareDialogInPage, undefined) };
    } catch {
        return { kind: 'unread' };
    } finally {
        await Promise.resolve().then(() => page.keyboard.press('Escape')).catch(() => undefined);
    }
}

/**
 * #49 (PO Dec 27): pick two goals out of their listed order, save, read the card, open again, untick both, save. The choice lives only
 * in this browser: nothing is written to the account.
 */
export async function rankedGoals(page: Page): Promise<GoalsRead> {
    const T = 5_000;
    const out: GoalsRead = { opened: false, title: null, offered: [], saved: null, reopened: null, cleared: null };
    const dialog = page.getByTestId('edit-goals-dialog');
    const open = async () => {
        await page.getByTestId('edit-goals-button').click({ timeout: T });
        await dialog.waitFor({ state: 'visible', timeout: T });
    };
    const save = async (): Promise<GoalCardRead> => {
        await page.getByTestId('save-goals-button').click({ timeout: T });
        await dialog.waitFor({ state: 'hidden', timeout: T });
        return page.evaluate(readGoalCardInPage, undefined);
    };
    const options = () => dialog.getByRole('checkbox').evaluateAll((all) => all.map((e) => ({
        goal: (e.getAttribute('data-testid') ?? '').replace('goal-option-', ''),
        rank: Number(/priority (\d+)$/.exec(e.getAttribute('aria-label') ?? '')?.[1] ?? 0),
    })));
    const toggle = async () => { for (const goal of GOAL_PICKS) await page.getByTestId(`goal-option-${goal}`).click({ timeout: T }); };
    try {
        await open();
        out.opened = true;
        out.title = (await dialog.getByRole('heading').first().textContent({ timeout: T }))?.trim() ?? null;
        out.offered = (await options()).map((o) => o.goal);
        await toggle();
        out.saved = await save();
        await open();
        out.reopened = (await options()).filter((o) => o.rank > 0).sort((a, b) => a.rank - b.rank).map((o) => o.goal);
        await toggle();
        out.cleared = await save();
    } catch { /* what was reached is reported; the verdict names the first step that is missing */ }
    await Promise.resolve().then(() => page.keyboard.press('Escape')).catch(() => undefined);
    return out;
}

/** The overview once its cards (and, with `header`, its header lines) have rendered, in one bounded window; at once when they have. */
async function overviewRead(page: Page, card: string, header = false): Promise<ProgressOverviewRead | null> {
    return readOverviewWhenReady(page as unknown as OverviewPage, card, { header });
}

/**
 * Nightly audit Dec 24 (M6): one reopened take's repeat block against the owner's saved attempt, read first with the page's own
 * session (no write). Only a take that has a saved attempt waits (bounded, returns at once) for its block to render; a take with
 * none is read at once, so a block shown without an attempt still FAILs.
 */
async function repeatObservationOf(page: Page, origin: string, anonKey: string | null, takeId: string,
    savedTakes: Readonly<Record<string, SavedTakeFacts>> | null, expectedRepeat = false, expectedOriginalId: string | null = null): Promise<RepeatObservation> {
    const readSaved = async () => (anonKey ? await page.evaluate(readRepeatSavedInPage, { origin, anon: anonKey, id: takeId, tokenKey: AUTH_TOKEN_KEY.source }).catch(() => null) : null);
    // The app resolves a repeat's attempt after its save, without blocking it, and retries a pending one on each page load
    // (recordProgress.ts reconcileProgressEvaluations); this goto is such a load. So the journey's own repeat may still read
    // `none` here for a moment: it is re-read, bounded, for that load's own retry. Still unresolved, it HOLDs by name.
    const saved = expectedRepeat ? await settledRepeatSaved(readSaved, (ms) => page.waitForTimeout(ms)) : await readSaved();
    if (saved && saved !== 'none') await page.getByTestId('repeat-origin').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
    const read = await page.evaluate(repeatOriginInPage, REPEAT_SIGNAL_TESTIDS).catch(() => null);
    const both = saved && saved !== 'none' ? [savedTakes?.[takeId], savedTakes?.[saved.originalId]] : [savedTakes?.[takeId]];
    const measured = both.some((f) => !f) ? null : {
        pace: both.every((f) => f!.signals.pace.state === 'measured'),
        pauses: both.every((f) => f!.signals.pauses.state === 'measured' || f!.signals.pauses.state === 'either_zero'),
        fillers: both.every((f) => fillerMapSaved(f!.signals.fillers)),
    };
    return { read, saved, measured, ...(expectedRepeat ? { expectedRepeat: true, expectedOriginalId } : {}) };
}

/** Whether this take is the journey's named linked repeat; with none named (or an empty id), no take is. */
export function isLinkedRepeat(ctx: Pick<J1dLegContext, 'linkedRepeatTakeId'>, takeId: string): boolean {
    return typeof ctx.linkedRepeatTakeId === 'string' && ctx.linkedRepeatTakeId.length > 0 && takeId === ctx.linkedRepeatTakeId;
}

/** Bound on re-reading the journey's own repeat while this page load's reconciler resolves its pending attempt. */
export const REPEAT_RESOLVE_WAIT_MS = 20_000;
/** Re-read until the attempt resolves (or a read fails), every 500 ms, within REPEAT_RESOLVE_WAIT_MS; at once when it has. */
export async function settledRepeatSaved<T>(read: () => Promise<T | 'none' | null>, sleep: (ms: number) => Promise<void>,
    now: () => number = Date.now, boundMs = REPEAT_RESOLVE_WAIT_MS): Promise<T | 'none' | null> {
    const until = now() + boundMs;
    let saved = await read();
    while (saved === 'none' && now() < until) {
        await sleep(Math.min(500, until - now()));
        saved = await read();
    }
    return saved;
}

/** Bound on waiting for the product's logout call to answer after the sign-out click. */
const LOGOUT_WAIT_MS = 30_000;
const AUTH_TOKEN_KEY = /^sb-.*-auth-token$/;

async function pageUid(page: Page): Promise<string | null> {
    return page.evaluate(() => Object.keys(localStorage).map((k) => ({ key: k, value: localStorage.getItem(k) ?? '' })))
        .then((entries) => extractUidFromAuthStorage(entries)).catch(() => null);
}

async function micState(page: Page): Promise<MicState> {
    const runtime = await page.locator('html').getAttribute('data-runtime-state').catch(() => null);
    const tracks = await liveMicTracks(page).catch(() => null);
    return { recording: runtime === null ? null : runtime === 'RECORDING', liveTracks: tracks };
}

/** On the signed-out page: help and its way to sign in, the address the site's own markup shares, the example, the price, and sign-up's own refusals. */
export async function readPublicPages(page: Page): Promise<PublicPagesRead> {
    await page.goto('/help');
    const help = page.getByTestId('public-help-page');
    const helpShown = await help.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
    const signInLinked = helpShown && await help.locator('a[href="/auth/signin"]').first().isVisible().catch(() => false);
    const shareUrl = await page.locator('meta[property="og:url"]').first().getAttribute('content', { timeout: 5_000 }).catch(() => null);
    await page.goto('/');
    const example = page.getByRole('article', { name: 'Example Focus Points review' });
    const exampleShown = await example.getByText(EXAMPLE_LABEL, { exact: true }).waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
    await page.goto('/pricing');
    await page.getByText('per month', { exact: false }).first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => undefined);
    const pricing = await page.locator('body').innerText();
    return { helpShown, signInLinked, shareUrl, exampleShown, priceShown: statesThePrice(pricing), retiredPlanWords: hasRetiredPlanWords(pricing),
        ...await readSignupRefusals(page) };
}

/** The form must refuse both by itself. Any sign-up request is stopped and counted, so this never creates an account or sends an email. */
async function readSignupRefusals(page: Page): Promise<Pick<PublicPagesRead, 'emailRefused' | 'passwordRefused' | 'signupSent'>> {
    let signupSent = 0;
    const signup = /\/auth\/v1\/signup(\?|$)/;
    await page.route(signup, (route) => { signupSent += 1; return route.abort('blockedbyclient'); });
    try {
        await page.goto('/auth/signup');
        const says = async (email: string, password: string, problem: string) => {
            await page.getByTestId('email-input').fill(email);
            await page.getByTestId('password-input').fill(password);
            await page.getByTestId('sign-up-submit').click();
            return page.getByTestId('signup-inline-error').filter({ hasText: problem }).waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
        };
        // A browser accepts an address with no dot after the @, so these reach the form's own check.
        const emailRefused = await says('visitor@example', 'a long enough passphrase', EMAIL_REFUSAL);
        const passwordRefused = await says('visitor@example.invalid', 'too short', PASSWORD_REFUSAL);
        return { emailRefused, passwordRefused, signupSent };
    } finally {
        await page.unroute(signup);
    }
}

/**
 * One read of `sessions?id=eq.<take>` from the page itself, with whatever session the page holds now (its own stored access token,
 * or the anon key alone when signed out). The anon key is taken from the page's own earlier requests; nothing is injected.
 */
async function readTakeFromPage(page: Page, origin: string, anonKey: string, takeId: string): Promise<{ status: number | null; rows: number | null; wellFormed: boolean }> {
    return page.evaluate(async ({ origin: o, anon, id, tokenKey }) => {
        const key = Object.keys(localStorage).find((k) => new RegExp(tokenKey).test(k));
        let bearer = anon;
        try { const t = key ? JSON.parse(localStorage.getItem(key) ?? 'null')?.access_token : null; if (typeof t === 'string' && t) bearer = t; } catch { /* anon */ }
        try {
            const r = await fetch(`${o}/rest/v1/sessions?select=id&id=eq.${encodeURIComponent(id)}`, { headers: { apikey: anon, authorization: `Bearer ${bearer}` } });
            const body: unknown = await r.json().catch(() => undefined);
            return { status: r.status, rows: Array.isArray(body) ? body.length : null, wellFormed: Array.isArray(body) };
        } catch { return { status: null, rows: null, wellFormed: false }; }
    }, { origin, anon: anonKey, id: takeId, tokenKey: AUTH_TOKEN_KEY.source });
}

export async function runJ1dLeg(ctx: J1dLegContext): Promise<J1dObservations> {
    const { page, backendOrigin, ownerUid } = ctx;
    const known = ctx.takeIds.filter((id) => id);
    const requestedId = known[0] ?? null;
    const knownTakeDigests = known.map(digestOf);
    const recorder = new SignOutRecorder<Request>(backendOrigin);
    let anonKey: string | null = null;
    /** The page sent an authenticated backend request (a bearer that is not the anon key) since arming. */
    let authenticatedSeen = false;
    let recordingStarts = 0;
    let sessionWrites = 0;
    const context = page.context();
    const onRequest = (r: Request) => {
        let url: URL;
        try { url = new URL(r.url()); } catch { return; }
        if (url.origin !== backendOrigin) return;
        const headers = r.allHeaders();
        recorder.onRequest(r, r.url(), r.method(), headers);
        void headers.then((h) => {
            const key = typeof h.apikey === 'string' && h.apikey ? h.apikey : null;
            if (!anonKey && key) anonKey = key;
            const bearer = /^Bearer\s+(.+)$/i.exec(h.authorization ?? '')?.[1] ?? null;
            if (key && bearer && bearer !== key) authenticatedSeen = true;
        }, () => undefined);
        const kind = classifyJourneyWrite(r.method(), url.pathname);
        if (kind === 'session-write') sessionWrites += 1;
        if (kind === 'recording-start') recordingStarts += 1;
    };
    /** The final sign-out's own logout answer (the recorder's window is closed by then). */
    let finalPhase = false;
    let finalLogoutStatus: number | null = null;
    const onResponse = (res: { request(): Request; status(): number; text(): Promise<string> }) => {
        recorder.onResponse(res.request(), res.status());
        const r = res.request();
        // The product's instance close: only its answer's shape is kept (the bare boolean or not), never its text.
        try {
            const u = new URL(r.url());
            if (u.origin === backendOrigin && r.method() === 'POST' && u.pathname === CLOSE_APP_INSTANCE_PATH) recorder.onCloseAnswer(r, res.text().catch(() => null));
        } catch { /* not a URL */ }
        let path = '';
        try { path = routeOf(new URL(r.url()).pathname); } catch { /* not a URL */ }
        if (finalPhase && r.method() === 'POST' && path === '/auth/v1/logout' && finalLogoutStatus === null) finalLogoutStatus = res.status();
    };
    const signedOutWithin = async (ms: number) => {
        let signedOut = false;
        await pollUntil(() => signedOut, async (wait) => { signedOut = (await pageUid(page)) === null; if (!signedOut) await page.waitForTimeout(wait); }, ms);
        return signedOut || (await pageUid(page)) === null;
    };
    const onFailed = (r: Request) => recorder.onFailed(r);
    const onFinished = (r: Request) => recorder.onFinished(r);
    context.on('request', onRequest);
    context.on('response', onResponse);
    context.on('requestfailed', onFailed);
    context.on('requestfinished', onFinished);
    /**
     * Mic acquisitions per document, read before leaving it (the counter is per document). Keyed by the document's time origin, so
     * reading the same document twice never counts it twice.
     */
    const acquisitionsByDocument = new Map<number, number>();
    /** A document whose counter could not be read leaves recording starts unknown: the write row is then HOLD, never PASS. */
    let acquisitionReadFailed = false;
    const countAcquisitions = async () => {
        const doc = await page.evaluate(() => performance.timeOrigin).catch(() => null);
        const list = doc === null ? null : await micAcquisitions(page).catch(() => null);
        if (doc === null || list === null) { acquisitionReadFailed = true; return; }
        acquisitionsByDocument.set(doc, Math.max(list.length, acquisitionsByDocument.get(doc) ?? 0));
    };
    const micStarts = () => [...acquisitionsByDocument.values()].reduce((a, b) => a + b, 0);

    const obs: J1dObservations = {
        knownTakeDigests, knownTakesHold: ctx.knownTakesHold ?? null, historyResponse: null,
        ownerBefore: null, ownerAfterReturn: null, listedAfterReturn: null, olderListedAfterReturn: null, reopened: null, micAfterSignOut: null,
        signOut: null, deepLink: null, rendered: null, requestedTakeDigest: requestedId ? digestOf(requestedId) : null,
        micAtReturnEntry: null, micOnDeepLink: null, writes: null, finalSignOut: null, recorder: null,
        savedTakes: ctx.savedTakes ? Object.fromEntries(Object.entries(ctx.savedTakes).map(([id, f]) => [digestOf(id), f])) : null,
        shownTranscripts: null, recentRowValues: null,
        improvementTakeDigest: ctx.improvementTakeId && known.includes(ctx.improvementTakeId) ? digestOf(ctx.improvementTakeId) : null,
        afterRecordingImprovement: ctx.afterRecordingImprovement ?? null, savedImprovement: null, expectedImprovement: null,
        ruleMethod: null, compare: null, goals: null, practiceSpelling: null,
        progressOverview: null, defaultOverview: null, chosenOverview: null, progressControls: null, repeatOrigins: null, repeatChanges: null,
    };
    try {
        // Owner and the paired control (before): the signed-in owner reads the exact take.
        // Wait for the shared visible-readiness signal and the page's own authenticated traffic (which also yields the anon key),
        // so the owner control and the click never run before the page has hydrated (Codex, #1883).
        await page.goto('/progress');
        await waitForAppVisibleReady(page, 45_000).catch(() => undefined);
        await pollUntil(() => anonKey !== null && authenticatedSeen, (ms) => page.waitForTimeout(ms), 30_000);
        const before = await pageUid(page);
        obs.ownerBefore = before ? digestOf(before) : null;
        if (anonKey && requestedId && before === ownerUid) {
            const read = await readTakeFromPage(page, backendOrigin, anonKey, requestedId);
            recorder.recordOwnerRead('before', read.status === 200 && read.rows === 1);
        }
        // #19/#24/#26: what an account that never chose a focus sees; then #20, choose Track Progress (this browser's own setting, no
        // account write), which must still be shown after signing back in.
        obs.defaultOverview = await overviewRead(page, 'pause_rhythm');
        if (obs.defaultOverview && await chooseTrackProgress(page as unknown as ControlsPage)) obs.chosenOverview = await overviewRead(page, 'total_sessions');
        await recorder.settled();

        // Sign out through the product, with the recorder armed.
        recorder.markClick();
        await signOutThroughProduct(page as never).catch(() => undefined);
        // The app clears local storage BEFORE its logout call answers (AuthProvider.signOut), so wait for the observed logout
        // answer before judging sign-out or starting the post-logout window and probe (Codex, #1883).
        await pollUntil(() => recorder.snapshot().logout?.completedSeq != null, (ms) => page.waitForTimeout(ms), LOGOUT_WAIT_MS);
        const signedOut = await signedOutWithin(30_000);
        const logout = recorder.snapshot().logout;
        obs.signOut = { logoutCompleted: logout?.status == null ? null : logout.status >= 200 && logout.status < 300, sessionAfter: !signedOut };
        obs.micAfterSignOut = await micState(page);

        // The anonymous probe of the exact take, from the page's own signed-out state.
        await recorder.observeAtLeast();
        if (anonKey && requestedId) {
            const sent = page.waitForRequest((r) => r.url().includes('/rest/v1/sessions?') && r.url().includes(encodeURIComponent(requestedId)), { timeout: 15_000 });
            const probe = await readTakeFromPage(page, backendOrigin, anonKey, requestedId);
            const request = await sent.catch(() => null);
            if (request) recorder.designateProbe(request);
            recorder.recordProbe({ status: probe.status, dataRows: probe.rows, wellFormed: probe.wellFormed, boundToTake: request !== null });
        }
        await recorder.settled();
        await countAcquisitions();

        // Signed out, open the take's deep link; the product shows the sign-in form; sign in there.
        const requested = requestedId ? `/progress/${requestedId}` : null;
        if (requested) {
            await page.goto(requested);
            recorder.markWindowEnd();
            await recorder.settled();
            obs.recorder = recorder.snapshot();
            await ctx.signInOnShownForm();
            await page.waitForURL((u) => !u.pathname.startsWith('/auth'), { timeout: 30_000 }).catch(() => undefined);
            await waitForAppVisibleReady(page, 45_000).catch(() => undefined);
            obs.micAtReturnEntry = await micState(page);
            // The post-auth continue step may pass through another route first: give the return its bounded chance to settle on
            // the requested link before judging where it landed.
            const here = () => { const u = new URL(page.url()); return `${u.pathname}${u.search}`; };
            await pollUntil(() => here() === requested, (ms) => page.waitForTimeout(ms), 15_000);
            const landedUrl = new URL(page.url());
            obs.deepLink = { requested, landed: `${landedUrl.pathname}${landedUrl.search}` };
            const after = await pageUid(page);
            obs.ownerAfterReturn = after ? digestOf(after) : null;
            const renderedId = await loadedReviewSessionId(page);
            obs.rendered = { takeDigest: renderedId ? digestOf(renderedId) : null, ownerDigest: renderedId && after ? digestOf(after) : null };
            obs.micOnDeepLink = await micState(page);
            await countAcquisitions();
        }

        // History after the return, three separate facts (Sam, 5 Dec): the product's own history read (every known take in it), its
        // two most recent takes as the visible Recent sessions rows (the product shows exactly those), and each known take reopening.
        // The read is armed before the navigation; an async wrapper turns any synchronous throw into "not observed". Only a successful
        // answer is the history: before the transcript_state migration the product's first select is rejected and its legacy select
        // answers (storage.ts getSessionHistory), so a rejected answer keeps the wait going; reads that only ever fail stay not observed.
        const historyRead = (async () => page.waitForResponse(
            (res) => res.ok() && isOwnerHistoryRead(res.request().method(), res.url(), backendOrigin, ownerUid), { timeout: 45_000 }))().catch(() => null);
        await page.goto('/progress');
        await waitForAppVisibleReady(page, 45_000).catch(() => undefined);
        const historyAnswer = await historyRead;
        const historyIds = historyAnswer ? historyResponseIds(await historyAnswer.json().catch(() => undefined)) : null;
        obs.historyResponse = historyIds === null ? null : historyIds.map(digestOf);
        if (historyIds !== null) {
            const listed: string[] = [];
            const values: Record<string, RecentRowValues> = {};
            for (const id of historyIds.slice(0, RECENT_SESSIONS_SHOWN)) {
                const row = page.getByTestId(`download-pdf-btn-${id}`).or(page.getByTestId(`download-pdf-btn-mobile-${id}`)).first();
                if (await row.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false)) {
                    listed.push(digestOf(id));
                    values[digestOf(id)] = await recentRowValues(page, id);
                }
            }
            obs.listedAfterReturn = listed;
            obs.recentRowValues = values;
            const olderIds = historyIds.slice(RECENT_SESSIONS_SHOWN).filter(id => known.includes(id));
            if (olderIds.length) {
                const toggle = page.getByTestId('show-older-sessions');
                const panel = page.getByTestId('older-session-history-list');
                if (await toggle.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) {
                    if (await toggle.click({ timeout: 5_000 }).then(() => true, () => false)
                        && await panel.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) {
                        const olderLinked: string[] = [];
                        for (const id of olderIds) {
                            const link = panel.getByTestId(`open-session-detail-${id}`);
                            if (await link.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)
                                && await link.getAttribute('href').catch(() => null) === `/progress/${id}`) olderLinked.push(digestOf(id));
                        }
                        obs.olderListedAfterReturn = olderLinked;
                        await toggle.click({ timeout: 5_000 }).catch(() => undefined);
                    }
                }
            } else obs.olderListedAfterReturn = [];

            // Elon's UI review Dec 24: what the person reads on this same Progress page (no write, no extra navigation).
            obs.goals = await rankedGoals(page);
            obs.ruleMethod = await ruleMethodAfterTap(page);
            // Finding 50: after the rule card has rendered (its button is the one "Practise" today), one read of the visible page.
            obs.practiceSpelling = await page.evaluate(readPracticeSpellingInPage, undefined).catch(() => null);
            const recent = historyIds.slice(0, RECENT_SESSIONS_SHOWN);
            if (recent.length === 2 && recent.every((id) => listed.includes(digestOf(id)))) obs.compare = await compareRecentRows(page, [recent[0], recent[1]]);
        }
        // Nightly audit Dec 24 (M7, #19): the overview's header, focus and cards as shown, one page read (after the bounded readiness wait); then (#21/#22/
        // #41) each control pressed once, bounded, ending on the menu's own "Reset to default". Nothing is written to the account.
        // Run 51690450753: this read feeds the header row, so it also waits (same window) for the header's own lines.
        obs.progressOverview = await overviewRead(page, 'session_improvement', true);
        obs.progressControls = obs.progressOverview ? await exerciseProgressControls(page as unknown as ControlsPage).catch(() => null) : null;
        await countAcquisitions();
        const reopened: Record<string, boolean> = {};
        const transcripts: Record<string, ShownTranscript> = {};
        const repeats: RepeatObservation[] = [];
        const changes: RepeatChangeObservation[] = [];
        for (const id of known) {
            await page.goto(`/progress/${id}`);
            reopened[digestOf(id)] = (await loadedReviewSessionId(page)) === id;
            // Only a detail that loaded THIS take is read; another take's transcript is never attributed to it.
            if (reopened[digestOf(id)]) transcripts[digestOf(id)] = await shownTranscript(page);
            // Nightly audit Dec 24 (M6, Sam's ruling): a reopened repeat states its saved target, the original tip and only measured
            // signals, with no clarity and no "like" counted. Every loaded take is read; only J1.b's repeat renders the block.
            if (reopened[digestOf(id)]) repeats.push(await repeatObservationOf(page, backendOrigin, anonKey, id, ctx.savedTakes ?? null, isLinkedRepeat(ctx, id), ctx.linkedRepeatOriginalId ?? null));
            // PO 2027-01-01: the same "What changed" a repeat showed right after recording, and the two takes' own saved scores.
            const made = ctx.repeats?.find((r) => r.takeId === id);
            if (made) {
                const [before, after] = await Promise.all([made.originalId, id].map(async (take) => {
                    const e = await expectedSessionImprovement(ctx.improvementAdmin ?? null, take, ownerUid);
                    return e === 'unread' ? e : e.scoreLabel;
                }));
                const shown = reopened[digestOf(id)] ? await readRepeatChange(page as never, REPEAT_CHANGE_ROOT.saved) : null;
                for (const [screen, read] of [['right after recording', made.afterRecording], ['reopened', shown]] as const) {
                    changes.push({ name: `${made.name}, ${screen}`, read, originalId: made.originalId, before, after });
                }
            }
            // Finding 51: on C's own loaded detail, its Session improvement (bounded; returns once settled) and the calculation.
            if (reopened[digestOf(id)] && id === ctx.improvementTakeId) {
                obs.savedImprovement = await readImprovementScreen(page as never, SAVED_IMPROVEMENT, await pageUid(page), { boundTakeId: id })
                    .catch(() => null);
                obs.expectedImprovement = await expectedSessionImprovement(ctx.improvementAdmin ?? null, id, ownerUid);
            }
            await countAcquisitions();
        }
        obs.reopened = reopened;
        obs.shownTranscripts = transcripts;
        obs.repeatOrigins = repeats.length === known.length ? repeats : null;
        obs.repeatChanges = ctx.repeats?.length && changes.length === 2 * ctx.repeats.length ? changes : null;
        // The caller named its linked repeat (take B; null when it did not save): the row rests on that take's own comparison.
        obs.ownRepeatExpected = ctx.linkedRepeatTakeId !== undefined;

        // The paired control (after): the same owner reads the exact take again.
        if (anonKey && requestedId && (await pageUid(page)) === ownerUid) {
            const read = await readTakeFromPage(page, backendOrigin, anonKey, requestedId);
            recorder.recordOwnerRead('after', read.status === 200 && read.rows === 1);
        }
        obs.recorder = recorder.snapshot();

        // Finish signed out (the write window closes after the final sign-out's answer).
        await countAcquisitions();
        finalPhase = true;
        await signOutThroughProduct(page as never).catch(() => undefined);
        await pollUntil(() => finalLogoutStatus !== null, (ms) => page.waitForTimeout(ms), LOGOUT_WAIT_MS);
        const finallySignedOut = await signedOutWithin(30_000);
        obs.finalSignOut = {
            logoutCompleted: finalLogoutStatus === null ? null : finalLogoutStatus >= 200 && finalLogoutStatus < 300,
            sessionAfter: !finallySignedOut,
        };
        // Writes are judged only when every visited document's mic counter was read (Codex-style fail-closed: unread is not zero).
        obs.writes = acquisitionReadFailed || acquisitionsByDocument.size === 0
            ? null : { recordingStarts: recordingStarts + micStarts(), sessionWrites, windowClosed: true };
        // Last, and only once signed out: what a visitor without an account can reach. A failed load stays unread (HOLD).
        if (finallySignedOut) obs.publicPages = await readPublicPages(page).catch(() => null);
    } finally {
        context.off('request', onRequest);
        context.off('response', onResponse);
        context.off('requestfailed', onFailed);
        context.off('requestfinished', onFinished);
    }
    return obs;
}
