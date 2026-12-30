/**
 * J1.f / J7.d on the disposable billing local stack: the pure parts of the two deletion journeys
 * (account-deletion.billing.spec.ts). Each journey records FACTS only, read before any fallback cleanup; scoring is separate
 * (deletionReceipt.mjs). A fallback cleanup never earns a pass: it is recorded, and a leg that needed it is not a deletion.
 */

export type DeletionLeg = 'J1.f' | 'J7.d';
/** J1.f enters from the expired trial's wall; J7.d from the Account page. */
export const ENTRY_ROUTE: Readonly<Record<DeletionLeg, 'trial_wall' | 'account_page'>> = Object.freeze({ 'J1.f': 'trial_wall', 'J7.d': 'account_page' });

/**
 * The one deletion verification link in the email: the local Auth verify endpoint on the stack's own API origin, a magic link,
 * redirecting to this app's /account/delete with its account_deletion_token. Returned only to the caller, never logged.
 * Anything else (no link, two links, another host, another redirect) is null.
 */
export function deletionLink(body: string, apiUrl: string, appUrl: string): string | null {
    const api = new URL(apiUrl); const app = new URL(appUrl);
    const links = [...new Set([...body.matchAll(/https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/g)].map((m) => m[0].replace(/&amp;/g, '&')))];
    if (links.length !== 1) return null;
    let link: URL; let redirect: URL;
    try { link = new URL(links[0]); redirect = new URL(link.searchParams.get('redirect_to') ?? ''); } catch { return null; }
    if (link.origin !== api.origin || link.searchParams.get('type') !== 'magiclink' || !link.searchParams.get('token')) return null;
    if (redirect.origin !== app.origin || redirect.pathname !== '/account/delete' || !redirect.searchParams.get('account_deletion_token')) return null;
    return link.toString();
}

export type TerminalMessage = 'deleted' | 'deleted_cleanup_unverified' | 'pending' | 'refused' | 'unverified' | 'none';
/**
 * The deletion page's own final message (AccountDeletionPage.tsx). Only "Your account has been deleted." is `deleted`; the
 * page's "deleted, but complete cleanup could not be verified" is its own class and never counts as a clean deletion.
 */
export function terminalMessage(texts: readonly string[]): TerminalMessage {
    const all = texts.join('\n');
    if (/Your account was deleted, but complete cleanup could not be verified/.test(all)) return 'deleted_cleanup_unverified';
    if (/Your account has been deleted\./.test(all)) return 'deleted';
    if (/We could not verify the deletion result|Account deletion could not be verified/.test(all)) return 'unverified';
    // Pending first: the page's pending notice also says "has not been deleted", and pending is the normal step before completion.
    if (/deletion request is (still )?pending/i.test(all)) return 'pending';
    if (/Verification was refused or expired|has not been deleted/.test(all)) return 'refused';
    return 'none';
}

/** How often the journey re-checks status while the deletion is pending (the page never polls on its own). */
export const STATUS_RECHECK_MS = 10_000;
export type DeletionLoopStep = 'stop' | 'complete' | 'check_status' | 'wait';
/**
 * One step of the post-confirmation loop, as a user would act. A confirmation answered `pending` only shows the pending
 * notice: the page starts completion (secured status, then the server's readiness decision) when the user presses
 * "Check deletion status". So the journey presses it (at most every STATUS_RECHECK_MS), completes when the page offers
 * it, and stops on the page's final message.
 */
export function deletionLoopStep(s: { terminal: TerminalMessage; completeVisible: boolean; statusButtonVisible: boolean; msSinceStatusCheck: number }): DeletionLoopStep {
    if (s.terminal === 'deleted' || s.terminal === 'deleted_cleanup_unverified' || s.terminal === 'refused' || s.terminal === 'unverified') return 'stop';
    if (s.completeVisible) return 'complete';
    if (s.statusButtonVisible && s.msSinceStatusCheck >= STATUS_RECHECK_MS) return 'check_status';
    return 'wait';
}

/**
 * The expected result after deletion is the retention promise the product already makes, unchanged: the deletion page's own
 * notice (frontend/src/pages/AccountDeletionPage.tsx) says "Your practice data and preferences will be removed." and "Your
 * trial email is retained to prevent repeat trials. Historical billing and support records may remain." So, per record type
 * still tied to the deleted user (accountDeletionLocalStack.mjs retainedDataSql):
 *   - the Auth user and the account's owned storage: removed (0), else a violation;
 *   - the trial email: exactly one row for the address and no longer linked to the user ("retained"), else a violation;
 *   - historical billing and support records: may remain, as the exact record types in `mayRemain` only;
 *   - anything else: removed (0). A record type the policy does not name that still holds rows is a GAP between code and
 *     policy. It is reported by type and count, never "fixed" here by widening this list or changing the code.
 */
export const RETENTION_POLICY = Object.freeze({
    source: 'frontend/src/pages/AccountDeletionPage.tsx retention notice',
    removedToZero: Object.freeze(['auth.users.id', 'storage.owned.objects']),
    trialEmail: 'public.trial_entitlements.email',
    trialEmailUnlinked: 'public.trial_entitlements.email_unlinked',
    /**
     * "Historical billing and support records may remain", as EXACT record types, never a name pattern (Sam on 999d88d2: a new
     * or operational table must not pass on its name). Support reports are user-keyed; billing history is keyed by Stripe
     * customer, not by user, so no user-keyed billing type is policy-backed today. Anything else that remains is a GAP.
     */
    mayRemain: Object.freeze(['public.user_issue_reports.user_id']),
});
export type RetainedVerdict = 'removed' | 'retained_allowed' | 'violation' | 'gap';
/** One record type: its schema.table.column name, row count, how many of those rows carry any email (each row once), and a verdict. */
export interface RetainedRecord { type: string; count: number; withEmail: number; verdict: RetainedVerdict }
/** PASS: only what the policy allows remains. GAP: a type the policy does not name remains. FAIL: a promise is broken. */
export interface RetainedData { verdict: 'PASS' | 'GAP' | 'FAIL' | 'UNREAD'; records: RetainedRecord[] }

const RETAINED_LINE = /^([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)\|(\d{1,9})\|(\d{1,9})$/;
/**
 * Judges retainedDataSql's output against RETENTION_POLICY. Any line that is not `type|count|withEmail`, a repeated type, or a
 * missing fixed type makes the whole read UNREAD (never a pass).
 */
export function classifyRetainedData(output: string): RetainedData {
    const unread: RetainedData = { verdict: 'UNREAD', records: [] };
    const rows = output.split('\n').map((l) => l.trim()).filter(Boolean);
    const seen = new Map<string, { count: number; withEmail: number }>();
    for (const row of rows) {
        const m = RETAINED_LINE.exec(row);
        if (!m || seen.has(m[1])) return unread;
        seen.set(m[1], { count: Number(m[2]), withEmail: Number(m[3]) });
    }
    const fixed = [...RETENTION_POLICY.removedToZero, RETENTION_POLICY.trialEmail, RETENTION_POLICY.trialEmailUnlinked];
    if (fixed.some((t) => !seen.has(t))) return unread;
    const trial = seen.get(RETENTION_POLICY.trialEmail)!; const unlinked = seen.get(RETENTION_POLICY.trialEmailUnlinked)!;
    const trialKept = trial.count === 1 && unlinked.count === 1;
    const records = [...seen.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([type, { count, withEmail }]): RetainedRecord => {
        let verdict: RetainedVerdict;
        if (type === RETENTION_POLICY.trialEmail || type === RETENTION_POLICY.trialEmailUnlinked) verdict = trialKept ? 'retained_allowed' : 'violation';
        else if (count === 0) verdict = 'removed';
        else if ((RETENTION_POLICY.removedToZero as readonly string[]).includes(type)) verdict = 'violation';
        else if ((RETENTION_POLICY.mayRemain as readonly string[]).includes(type)) verdict = 'retained_allowed';
        else verdict = 'gap';
        return { type, count, withEmail, verdict };
    });
    const verdict = records.some((r) => r.verdict === 'violation') ? 'FAIL' : records.some((r) => r.verdict === 'gap') ? 'GAP' : 'PASS';
    return { verdict, records };
}
/** The record types that are a gap between code and policy, for the report (type names only). */
export const retainedGaps = (data: RetainedData | null): string[] => (data?.records ?? []).filter((r) => r.verdict === 'gap').map((r) => r.type);

export type SignInOutcome = 'refused' | 'accepted' | 'unread';
/**
 * A password sign-in after deletion. A session is `accepted`. Only Auth's own refusal of the credentials (HTTP 400,
 * invalid_credentials) is `refused`; a network failure, rate limit or anything else proves nothing and is `unread`.
 */
export function signInOutcome(r: { session: unknown; error: { status?: number | null; code?: string | null; message?: string | null } | null }): SignInOutcome {
    if (r.session) return 'accepted';
    const e = r.error;
    if (e && e.status === 400 && (e.code === 'invalid_credentials' || /^Invalid login credentials$/i.test(e.message ?? ''))) return 'refused';
    return 'unread';
}

/** Facts one leg records before teardown. Content-free: hashes and fixed words, never an address, id, token or link. */
export interface DeletionLegFacts {
    leg: DeletionLeg;
    route: 'trial_wall' | 'account_page';
    accountSha: string;
    entryReached: boolean;
    verificationRequested: boolean;
    verificationLinkFound: boolean;
    /** The link was opened and the final delete was pressed. Until then the account is still there by design. */
    deletionConfirmed: boolean;
    terminal: TerminalMessage;
    /** account_closure_attempts.phase for this user, read with the stack's service key, or null when no row. */
    closurePhase: string | null;
    authUser: 'absent' | 'present' | 'unread';
    /** public.verify_account_closure_residue(uid, email): the shipped residue check. */
    residueClear: boolean | null;
    /** Every record type still tied to the deleted user, judged against RETENTION_POLICY; null when not read. */
    retainedData: RetainedData | null;
    /** A real password sign-in with the account's own credentials, after deletion: it must be refused. */
    signInAfterDeletion: SignInOutcome;
    /** Only after every read above: whether the leg needed the fallback cleanup (then it is not a deletion). */
    fallbackCleanup: 'not_run' | 'ran_deleted' | 'ran_residue' | 'ran_failed';
    /** J7.d only: the re-signup check's verdict (reuseVerdict), scored by deletionReceipt.mjs. Absent or null = not run. */
    reuse?: ReuseVerdict | null;
    /** The signed-in browser session is this leg's own account; null when it was never read. */
    ownerBound: boolean | null;
    /** Every page this leg opened has closed; null when that could not be told. */
    pagesClosed: boolean | null;
}

/** The receipt one leg writes before teardown; the scorer combines it with the stack's teardown and destruction proof. */
export function legReceipt(facts: DeletionLegFacts, run: { release: string; stackRun: string; startedAt: number; finishedAt: number }) {
    return { kind: 'account-deletion-local-stack-leg', disposable: true, productionAcceptance: false, release: run.release, stackRun: run.stackRun,
        ...facts, durationMs: run.finishedAt - run.startedAt };
}

/**
 * The scorer's per-account record (deletionReceipt.mjs DELETION_ACCOUNT_KEYS). `accountRef` is the sha256 of the run's user id,
 * so the two legs can be told apart without the id. Any fallback cleanup is recorded as such and can never pass.
 * A check that was never read is null, never false: false means it was read and was wrong.
 */
export function scorerAccount(facts: DeletionLegFacts, accountRefSha256: string) {
    if (!/^[0-9a-f]{64}$/.test(accountRefSha256)) throw new Error('account ref must be a sha256');
    return { accountRef: accountRefSha256, authUserAbsent: facts.authUser === 'unread' ? null : facts.authUser === 'absent', closurePhase: facts.closurePhase,
        entryReached: facts.entryReached, fallbackCleanup: facts.fallbackCleanup === 'not_run' ? 'NOT_RUN' : 'RAN', leg: facts.leg, ownerBound: facts.ownerBound, pagesClosed: facts.pagesClosed,
        residueVerified: facts.residueClear, retainedData: facts.retainedData?.verdict ?? 'UNREAD', retainedGaps: retainedGaps(facts.retainedData),
        // The re-signup check is part of the score (Sam, Dec 22): its verdict, its fixed reason words, and HOW the second
        // account was made. `admin_create` proves the signup trigger's behaviour, not the person's own signup form.
        resignup: facts.reuse?.verdict ?? 'NOT_RUN', resignupPath: facts.reuse?.signupPath ?? 'none', resignupReasons: [...(facts.reuse?.reasons ?? [])],
        route: facts.route, signInRefused: facts.signInAfterDeletion === 'unread' ? null : facts.signInAfterDeletion === 'refused', terminalUi: facts.terminal,
        // The one deletion link arrived for this address, the leg opened it and pressed the final delete. A link only found proves nothing:
        // an account still there would otherwise read as a deletion the app got wrong.
        verificationObserved: facts.verificationRequested && facts.verificationLinkFound && facts.deletionConfirmed };
}

/** The scorer's combined receipt for the run (deletionReceipt.mjs DELETION_RECEIPT_KEYS), written before teardown. */
export function combinedDeletionReceipt(accounts: ReadonlyArray<ReturnType<typeof scorerAccount>>, run: { release: string; stackRun: string }) {
    return { accounts: [...accounts], schema: 'account-deletion-local/v4', stackRun: run.stackRun, stripeMode: 'test', testedRelease: run.release };
}

/**
 * Each leg writes its own scorer record to a file (Sam on run 45407419238: each route runs on its own). A failed leg restarts
 * Playwright's worker, which loses any in-memory list, so the combined receipt is rebuilt from these files: only this run's
 * (release and stack run), in leg order. A duplicate leg is kept, so the scorer's account count fails it, never hides it.
 */
export function legScorerFile(account: ReturnType<typeof scorerAccount>, run: { release: string; stackRun: string }) {
    return { kind: 'account-deletion-leg-scorer', release: run.release, stackRun: run.stackRun, account };
}
export function combineLegScorerFiles(files: readonly unknown[], run: { release: string; stackRun: string }): Array<ReturnType<typeof scorerAccount>> {
    const order: Record<string, number> = { 'J1.f': 0, 'J7.d': 1 };
    return files
        .filter((f): f is ReturnType<typeof legScorerFile> => !!f && typeof f === 'object'
            && (f as { kind?: unknown }).kind === 'account-deletion-leg-scorer'
            && (f as { release?: unknown }).release === run.release && (f as { stackRun?: unknown }).stackRun === run.stackRun
            && typeof (f as { account?: { leg?: unknown } }).account?.leg === 'string')
        .map((f) => f.account)
        .sort((a, b) => (order[a.leg] ?? 9) - (order[b.leg] ?? 9));
}

/**
 * The replay-expiry checks (the closure receipt holds no email copy; consumed coverage is gone) are only meaningful once the
 * deletion completed AND the page reported it. When this is false the spec's own floor already fails on the fact that is
 * missing (terminal, phase or Auth user), so the replay checks are not asserted on an absent reading: that once surfaced as
 * "the closure receipt no longer carries a copy of the email" when the real failure was the page's terminal message (run
 * 47766124925).
 */
export function replayChecksApply(facts: Pick<DeletionLegFacts, 'authUser' | 'closurePhase' | 'terminal'>): boolean {
    return facts.authUser === 'absent' && facts.closurePhase === 'completed' && facts.terminal === 'deleted';
}

/**
 * Diagnosis only, never part of the verdict: what the leg's last page showed, as FIXED LABELS ONLY (Sam on #2095 deea6253:
 * no browser screenshot, no free text, no browser storage). Nothing the page renders is copied: the route is an allowlisted
 * label (a dynamic or unknown path is 'other'), each status message and button is mapped to a known state or counted as
 * 'other', and a failed read is recorded as null, never as an empty (passing) reading.
 */
export const ROUTE_LABELS = Object.freeze({
    '/account/delete': 'account_delete', '/account': 'account', '/auth/signin': 'auth_signin', '/auth/signup': 'auth_signup',
    '/auth': 'auth', '/': 'home', '/practice': 'practice', '/pricing': 'pricing', '/analytics': 'analytics', '/progress': 'progress',
} as const);
export type RouteLabel = (typeof ROUTE_LABELS)[keyof typeof ROUTE_LABELS] | 'other' | 'unparseable';
export function routeLabel(url: string): RouteLabel {
    let path: string;
    try { path = new URL(url).pathname; } catch { return 'unparseable'; }
    const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path;
    return Object.hasOwn(ROUTE_LABELS, trimmed) ? ROUTE_LABELS[trimmed as keyof typeof ROUTE_LABELS] : 'other';
}
export type StatusState = TerminalMessage | 'checking' | 'check_email' | 'other';
/** One status message as a state: the terminal classes the journey already scores, the page's own interim notices, else 'other'. */
export function statusState(text: string): StatusState {
    const terminal = terminalMessage([text]);
    if (terminal !== 'none') return terminal;
    if (/^Checking your (sign-in|account deletion status|deletion result)/.test(text.trim())) return 'checking';
    if (/Check your account email\./.test(text)) return 'check_email';
    return 'other';
}
/** The deletion page's own controls, by exact name. Anything else is only counted. */
export const KNOWN_BUTTONS = Object.freeze(['Email me a verification link', 'Sending…', 'Permanently delete my account', 'Deleting…',
    'Complete permanent account deletion', 'Check deletion status', 'Discard unsaved recording', 'Sign In', 'Sign Up', 'Delete account'] as const);
export function buttonState(names: readonly string[]): { known: string[]; other: number } {
    const known = new Set<string>();
    let other = 0;
    for (const n of names.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
        if ((KNOWN_BUTTONS as readonly string[]).includes(n)) known.add(n); else other += 1;
    }
    return { known: [...known].sort(), other };
}
export interface PageState { atMs: number; route: RouteLabel; mounted: boolean | null; statuses: StatusState[] | null }
export interface FinalPageEvidence {
    kind: 'account-deletion-final-page';
    leg: DeletionLeg;
    /** null: the one document read failed or spanned a navigation, so nothing about the final page was read. */
    route: RouteLabel | null;
    heading: 'delete_account' | 'other' | 'absent' | null;
    statuses: StatusState[] | null;
    deletionPageMounted: boolean | null;
    buttons: { known: string[]; other: number } | null;
    /** The page's state each time it changed while the leg ran (route, mounted, statuses), most recent last. */
    trail: PageState[];
}
const FINAL_LIST_MAX = 30;
const states = (texts: readonly string[] | null) => texts === null ? null : texts.filter((t) => t.trim()).map(statusState).slice(0, FINAL_LIST_MAX);
/** A sampled page state; `null` texts or mount means the read failed. */
export function pageState(atMs: number, raw: { url: string; mounted: boolean | null; statusTexts: readonly string[] | null }): PageState {
    return { atMs: Math.max(0, Math.round(atMs)), route: routeLabel(raw.url), mounted: raw.mounted, statuses: states(raw.statusTexts) };
}
/** Appends only a CHANGED state (route, mount or statuses), keeping the most recent entries. */
export function recordState(trail: PageState[], next: PageState): void {
    const last = trail[trail.length - 1];
    if (last && last.route === next.route && last.mounted === next.mounted && JSON.stringify(last.statuses) === JSON.stringify(next.statuses)) return;
    trail.push(next);
    if (trail.length > FINAL_LIST_MAX) trail.splice(0, trail.length - FINAL_LIST_MAX);
}
/**
 * One document-bound reading, taken in a single page evaluation: url, mount, status texts, the first h1 (null when there is
 * none) and the button names all come from the same document. null when the read failed or the page changed under it.
 */
export type PageSnapshot = { url: string; mounted: boolean; statusTexts: string[]; heading: string | null; buttons: string[] } | null;

/**
 * The final record, built from ONE reading (Sam on #2095 785ae878): every field describes the same document. A failed or
 * stale reading leaves every field null; it is never filled from a second, separate read.
 */
export function finalPageEvidence(leg: DeletionLeg, reading: PageSnapshot, trail: readonly PageState[]): FinalPageEvidence {
    const base = { kind: 'account-deletion-final-page' as const, leg, trail: trail.slice(-FINAL_LIST_MAX) };
    if (reading === null) return { ...base, route: null, heading: null, statuses: null, deletionPageMounted: null, buttons: null };
    return {
        ...base, route: routeLabel(reading.url),
        heading: reading.heading === null ? 'absent' : reading.heading.replace(/\s+/g, ' ').trim() === 'Delete account' ? 'delete_account' : 'other',
        statuses: states(reading.statusTexts), deletionPageMounted: reading.mounted, buttons: buttonState(reading.buttons),
    };
}

/**
 * The state trail, serialized (Sam on #2095 a76af8f0, 785ae878): every row comes from ONE snapshot of ONE document and rows are
 * appended in the order they were taken. A sample belongs to the page that was current when it was SCHEDULED: once the main
 * frame navigates, a sample already in flight is discarded and a sample still queued is skipped before it reads, so neither
 * can pair the new page with the old route nor land before the navigation row.
 */
export class StateSampler {
    readonly trail: PageState[] = [];
    private generation = 0;
    private outstanding = 0;
    private chain: Promise<void> = Promise.resolve();
    constructor(private readonly snapshot: () => Promise<PageSnapshot>, private readonly now: () => number) {}
    /** A main-frame navigation: samples scheduled before it are void; the route row joins the queue in order. */
    navigated(url: string): void {
        this.generation += 1;
        const atMs = this.now();
        this.chain = this.chain.then(() => recordState(this.trail, pageState(atMs, { url, mounted: null, statusTexts: null })));
    }
    /** Queues one read and resolves to the reading it recorded, or null when the read failed or a navigation voided it. */
    sample(): Promise<PageSnapshot> {
        const generation = this.generation;
        this.outstanding += 1;
        const result = this.chain.then(async (): Promise<PageSnapshot> => {
            try {
                if (generation !== this.generation) return null;
                const snap = await this.snapshot().catch(() => null);
                if (snap === null || generation !== this.generation) return null;
                recordState(this.trail, pageState(this.now(), snap));
                return snap;
            } finally {
                this.outstanding -= 1;
            }
        });
        this.chain = result.then(() => undefined);
        return result;
    }
    /** The interval tick: coalesced while any read is queued or in flight, so a slow or failing page never builds a backlog. */
    tick(): void {
        if (this.outstanding > 0) return;
        void this.sample();
    }
    settled(): Promise<void> { return this.chain; }
}

/**
 * J7.d (Sam's re-signup check, Dec 22): a deleted account cannot be reused to restart the trial. The original trial's start and
 * expiry are read BEFORE deletion; after a verified deletion the same address signs up again (a new user id), and the new
 * account must carry exactly those two timestamps, own no session (with or without coaching) and inherit none of the old
 * account's, while the old password is refused and the new one accepted. Nothing is seeded: the timestamps come from the real
 * signup trigger. Fixed reason words only; never a timestamp, address or id.
 */
export interface ReuseFacts {
    /** The original account's trial, read before deletion; null when unreadable. */
    before: { startedAtMs: number; expiresAtMs: number } | null;
    /** The re-signup account's trial, read after it was created; null when unreadable. */
    after: { startedAtMs: number; expiresAtMs: number } | null;
    /** The re-signup produced a user id, and it is not the deleted one. */
    newUserId: 'distinct' | 'same' | 'none';
    /** Session rows (coaching lives on them) still owned by the deleted id, and owned by the new id; null when unread. */
    oldSessions: number | null;
    newSessions: number | null;
    oldPasswordSignIn: SignInOutcome;
    newPasswordSignIn: SignInOutcome;
    /**
     * The re-signup account's own cleanup. `deleted` only when Auth itself answered "no such user" afterwards; `unread` when
     * that read failed for any other reason (a read error is never absence); `residue` when the user is still there.
     */
    cleanup: 'deleted' | 'residue' | 'failed' | 'unread' | 'not_run';
    /**
     * How the second account was made. `admin_create` (the service key's createUser) fires the real signup trigger, so it
     * proves what the trigger writes; it is NOT the person's own signup form. `user_signup` is the public signup call.
     */
    signupPath: SignupPath;
}
export type SignupPath = 'admin_create' | 'user_signup' | 'none';
export type ReuseVerdict = { verdict: 'PASS' | 'FAIL' | 'HOLD'; reasons: string[]; signupPath: SignupPath };

/**
 * Whether an Auth user exists, from `auth.admin.getUserById`'s own answer. `present` when a user came back. `absent` ONLY
 * when Auth said so itself (HTTP 404 / user_not_found). Anything else (a network failure, 5xx, rate limit, an empty answer
 * with no error) proves nothing and is `unread`: a failed read is never counted as absence.
 */
export function authPresence(r: { data?: { user?: unknown } | null; error?: { status?: number | null; code?: string | null; message?: string | null } | null } | null | undefined): 'present' | 'absent' | 'unread' {
    if (r?.data?.user) return 'present';
    const e = r?.error;
    if (e && (e.status === 404 || e.code === 'user_not_found' || /^user not found$/i.test(e.message ?? ''))) return 'absent';
    return 'unread';
}
export function reuseVerdict(f: ReuseFacts): ReuseVerdict {
    const fail: string[] = [];
    const hold: string[] = [];
    if (!f.before) hold.push('trial_before_unread');
    if (f.newUserId === 'none') hold.push('resignup_not_created');
    else if (f.newUserId === 'same') fail.push('resignup_reused_deleted_id');
    if (!f.after) { if (f.newUserId === 'distinct') hold.push('trial_after_unread'); }
    if (f.before && f.after) {
        if (f.after.startedAtMs !== f.before.startedAtMs) fail.push('trial_start_changed');
        if (f.after.expiresAtMs !== f.before.expiresAtMs) fail.push('trial_expiry_changed');
    }
    if (f.oldSessions === null) hold.push('old_sessions_unread'); else if (f.oldSessions !== 0) fail.push('old_sessions_remain');
    if (f.newSessions === null) hold.push('new_sessions_unread'); else if (f.newSessions !== 0) fail.push('new_account_inherited_sessions');
    if (f.oldPasswordSignIn === 'accepted') fail.push('old_login_accepted'); else if (f.oldPasswordSignIn !== 'refused') hold.push('old_login_unread');
    if (f.newPasswordSignIn === 'refused') fail.push('new_login_refused'); else if (f.newPasswordSignIn !== 'accepted') hold.push('new_login_unread');
    if (f.cleanup === 'residue' || f.cleanup === 'failed') fail.push('resignup_cleanup_unverified');
    else if (f.cleanup === 'unread') hold.push('resignup_cleanup_unread');
    else if (f.cleanup !== 'deleted') hold.push('resignup_cleanup_not_run');
    if (f.signupPath === 'none' && f.newUserId !== 'none') hold.push('resignup_path_unrecorded');
    const signupPath = f.signupPath;
    return fail.length > 0 ? { verdict: 'FAIL', reasons: [...fail, ...hold], signupPath } : hold.length > 0 ? { verdict: 'HOLD', reasons: hold, signupPath } : { verdict: 'PASS', reasons: [], signupPath };
}
