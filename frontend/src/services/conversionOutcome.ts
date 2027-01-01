import type { User } from '@supabase/supabase-js';
import { safeEmit } from '@/services/telemetry/safeEmit';
import { savedTakeAttempt } from '@/services/telemetry/savedTakeTarget';
import type { SessionImprovement } from '@/services/progress/sessionImprovement';
import { MAX_READS, REREAD_MS } from '@/services/progress/settledRead';
import { channelOfAccount, currentChannel, isTestVisit } from './acquisition';

/**
 * The customer outcomes the conversion funnel counts, each emitted only from proven state:
 *  - `acquisition_landed`: a signed-out visit, once per tab, with its channel;
 *  - `signup_verified`: an account whose email the auth service reports as confirmed, with the account's own times;
 *  - `assessed_take`: one saved take whose coaching AND valid score out of 100 were both on screen.
 * The paid step is not here: only Stripe's settled invoice says it (the webhook's `membership_payment_settled`).
 * Content-free: no address, transcript, coaching text, session id or score value leaves with any of them.
 */
const LANDING_MARK = 'ss_landing_counted';
const SIGNUP_MARK = 'ss_signup_counted';
const MAX_TAKES = 32;

/** The same test claims and reserved addresses the billing server uses (`_shared/billingAccount.ts`); a unit test compares them. */
export const TEST_ACCOUNT_CLAIMS = ['test_account', 'internal_tester', 'canary', 'canary_run', 'ct_run', 'rwt_evidence_run'] as const;
export const TEST_ADDRESS = /^rwt-journey-|^soak-test\d+@test\.com$|@(?:[^@]+\.)?(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;

type Account = Pick<User, 'id' | 'email' | 'created_at' | 'email_confirmed_at' | 'confirmation_sent_at' | 'app_metadata' | 'user_metadata'>;

/** Server-issued claims and addresses nobody can own. A test link or an automated browser never makes an account a test account. */
export function isTestAccount(user: Account): boolean {
    const claims = (user.app_metadata ?? {}) as Record<string, unknown>;
    return TEST_ACCOUNT_CLAIMS.some((claim) => claims[claim] !== undefined && claims[claim] !== null && claims[claim] !== false)
        || TEST_ADDRESS.test((user.email ?? '').trim());
}

const isoTime = (value: string | undefined): string | null => {
    const time = Date.parse(value ?? '');
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

/** True the first time; a refused store counts once per page, and the funnel counts accounts, not events. */
const marked = new Set<string>();
function firstTime(storage: () => Storage, key: string, value: string): boolean {
    if (marked.has(`${key}:${value}`)) return false;
    marked.add(`${key}:${value}`);
    try {
        if (storage().getItem(key) === value) return false;
        storage().setItem(key, value);
    } catch { /* counted once per page then */ }
    return true;
}

let account: Account | null = null;

/** Call once identity is settled, so each event carries the right analytics identity: null for a signed-out visitor. */
export function noteAccount(user: Account | null): void {
    account = user;
    // A tab that has held an account is not a new visit after its owner signs out.
    const freshVisit = firstTime(() => window.sessionStorage, LANDING_MARK, '1');
    if (!user) {
        if (freshVisit) safeEmit('acquisition_landed', { acquisition_channel: currentChannel(), test_visit: isTestVisit() }, 'HIGH');
        return;
    }
    const confirmedAt = isoTime(user.email_confirmed_at);
    const signedUpAt = isoTime(user.created_at);
    if (!confirmedAt || !signedUpAt || !firstTime(() => window.localStorage, SIGNUP_MARK, user.id)) return;
    safeEmit('signup_verified', {
        acquisition_channel: channelOfAccount(user.user_metadata),
        // `automatic` = the project confirmed the address itself, so nobody proved they can read that mailbox.
        confirmation: user.confirmation_sent_at ? 'email_link' : 'automatic',
        // The account's own times: a first sign-in days later, or on a second device, stays in its real cohort.
        signed_up_at: signedUpAt,
        confirmed_at: confirmedAt,
        test_account: isTestAccount(user),
        test_visit: isTestVisit(),
    }, 'HIGH');
}

type Scored = { comparison: 'baseline' | 'earlier_takes'; change: 'none' | 'up' | 'down' | 'same' };
const takes = new Map<string, { coached: boolean; scored: Scored | null; sent: boolean }>();

function takeOf(sessionId: string) {
    const known = takes.get(sessionId);
    if (known) return known;
    const fresh = { coached: false, scored: null, sent: false };
    takes.set(sessionId, fresh);
    if (takes.size > MAX_TAKES) takes.delete(takes.keys().next().value as string);
    return fresh;
}

/** Only a whole score out of 100 counts. 80 (coaching did not judge it), partial, unavailable and failed never do. */
function validHundred(result: SessionImprovement | undefined): Scored | null {
    if (!result || (result.status !== 'comparison' && result.status !== 'baseline')) return null;
    if (result.outOf !== 100 || !Number.isInteger(result.score) || result.score < 0 || result.score > 100) return null;
    if (result.status === 'baseline') return { comparison: 'baseline', change: 'none' };
    return { comparison: 'earlier_takes', change: result.points > 0 ? 'up' : result.points < 0 ? 'down' : 'same' };
}

/** The same saved take always gives the same key, on any device; the key does not lead back to the session. */
export async function takeKey(sessionId: string): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`speaksharp:assessed-take:${sessionId}`)));
    return [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

type Repeat = { repeat: 'comparable' | 'not_comparable' | 'none' | 'unknown'; of: string | null };
const UNKNOWN: Repeat = { repeat: 'unknown', of: null };

/**
 * Whether this take is a proven comparable repeat, as far as one read can say.
 *  - `comparable`: the server linked the two takes, `comparisons` is present (both eligible, complete and in one group), and a
 *    Focus Points take was checked against the same saved points. An Open Mic take has no points to check.
 *  - `not_comparable`: the server's own final answer.
 *  - `unknown`: everything still unproven. A failed read, a score still being written and a real mismatch look the same there.
 */
async function repeatOf(sessionId: string, ownerId: string): Promise<Repeat> {
    try {
        // Loaded here only: this module starts with the app, and the repeat readers belong to the review.
        const { loadRepeatOrigin } = await import('@/services/progress/loadRepeatOrigin');
        const origin = await loadRepeatOrigin(sessionId, ownerId);
        if (origin.status === 'none') return { repeat: 'none', of: null };
        if (origin.status !== 'repeat') return UNKNOWN;
        if (origin.lifecycle === 'not_comparable') return { repeat: 'not_comparable', of: null };
        if (!origin.comparisons) return UNKNOWN;
        const { loadRepeatTakeComparison } = await import('@/services/progress/repeatTakeComparison');
        const { points } = await loadRepeatTakeComparison({ originalSessionId: origin.originalSessionId, sessionId, ownerId, compareDelivery: false });
        return points === null || points.status === 'compared' ? { repeat: 'comparable', of: origin.originalSessionId } : UNKNOWN;
    } catch {
        return UNKNOWN;
    }
}

async function countWhenComplete(sessionId: string): Promise<void> {
    const take = takeOf(sessionId);
    const owner = account;
    // Not saved by this tab = a reopened session: a revisit, never a second take.
    if (take.sent || !take.coached || !take.scored || !savedTakeAttempt(sessionId) || !owner) return;
    take.sent = true;
    const scored = take.scored;
    try {
        const key = await takeKey(sessionId);
        // Sent after the first read, so closing the tab early does not lose the take. The link, the scores and the points land a
        // little after the save, so anything unproven is read again, as the review itself does. A changed answer sends the same
        // take again, under the same key: the funnel counts distinct keys.
        let said: Repeat['repeat'] | null = null;
        for (let read = 1; read <= MAX_READS; read += 1) {
            if (read > 1) await new Promise((resolve) => { setTimeout(resolve, REREAD_MS); });
            const { repeat, of } = await repeatOf(sessionId, owner.id);
            const original = of ? await takeKey(of) : null;
            // Another account is signed in by now: its identity must not carry this person's take.
            if (account?.id !== owner.id) return;
            const final = repeat === 'comparable' || repeat === 'not_comparable';
            // `none` and `unknown` can still change, so only the last read may replace one of them with the other.
            if (said === null || final || (read === MAX_READS && repeat !== said)) {
                said = repeat;
                safeEmit('assessed_take', {
                    take_key: key, ...scored, repeat, repeats_take_key: original, test_account: isTestAccount(owner), test_visit: isTestVisit(),
                }, 'HIGH');
            }
            if (final) return;
        }
    } catch { /* without a key the take could be counted twice, so it is not counted */ }
}

export function noteCoachingShown(sessionId: string): void {
    takeOf(sessionId).coached = true;
    void countWhenComplete(sessionId);
}

export function noteScoreShown(sessionId: string, result: SessionImprovement | undefined): void {
    const scored = validHundred(result);
    if (!scored) return;
    takeOf(sessionId).scored = scored;
    void countWhenComplete(sessionId);
}

export function __resetConversionOutcomeForTests(): void {
    account = null;
    takes.clear();
    marked.clear();
    try { window.localStorage.removeItem(SIGNUP_MARK); window.sessionStorage.removeItem(LANDING_MARK); } catch { /* nothing stored */ }
}
