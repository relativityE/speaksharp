/**
 * J7.a same-page microphone recovery (PO 2026-12-05; Sam's review): after the denial rows, the test allows the site's
 * microphone the way a person's site setting does, presses the page's own visible, enabled Start control ONCE more on the SAME
 * page (no reload, new tab or third press), and judges the take: recorded, exactly one new saved row, Private throughout, then
 * reopened from Analytics by its saved id. Denial and recovery keep separate verdicts. EXERCISED (the recovery press's own first
 * acquisition was granted after a verified allow) is recorded apart from PASS. A refusal by the app despite a verified allow and
 * a valid press stays FAIL, for a separate product issue. Pure and Playwright-free, so every gate is unit-tested with its
 * negative control (tests/unit/rwtMicDeniedJ7a.test.ts). Inputs are content-free: states, ids, counts.
 */
import type { Verdict } from './rwtAbandonTakeover';
import { type SessionRowFacts, savedTakeReadbackVerdict } from './rwtSaveRetry';

/** The row the recovery writes for the take; the reopen row is the shared 'the recovered take reopens from Analytics'. */
export const MIC_RECOVERY_SAVED_ROW = 'after allowing the microphone a take saves';
export const MIC_RECOVERY_REOPEN_ROW = 'the recovered take reopens from Analytics';
/** `receipt.meta.samePageRecovery`: whether the recovery itself was exercised. Never a verdict and never a pass. */
export const SAME_PAGE_RECOVERY_STATES = ['EXERCISED', 'NOT_EXERCISED'] as const;
export type SamePageRecovery = (typeof SAME_PAGE_RECOVERY_STATES)[number];
/** The Start controls the page may offer after a refused Start (MicCard.tsx: `mic-start`, or `mic-download` on a cold model). */
export const MIC_RECOVERY_CONTROLS = ['mic-start', 'mic-download'] as const;
export type MicRecoveryControl = (typeof MIC_RECOVERY_CONTROLS)[number];

/**
 * What the page offered after the denial, read within a bound. `unreadable`: the page could not be read at all (missing browser
 * evidence, HOLD). `none`: the page was readable but showed no Start control. `disabled`: it showed one, not enabled.
 */
export type OfferedControl =
    | { kind: 'enabled'; id: MicRecoveryControl }
    | { kind: 'disabled'; id: MicRecoveryControl }
    | { kind: 'none' }
    | { kind: 'unreadable' };

/** The decision before the recovery press. `press` false always carries the verdict that explains it. */
export type RecoveryPlan = { press: true; control: MicRecoveryControl } | { press: false; verdict: Verdict };

/**
 * Sam (2026-12-05): every read is bound to ONE document. The journey arms a token in the page before the block; each read
 * returns that token and the page's origin. A reload or replaced document has no token, so it binds nothing.
 */
export interface DocumentRead { token: string | null; origin: string | null }
export function sameDocument(expected: { token: string; origin: string }, reads: readonly (DocumentRead | null)[]): boolean {
    return reads.length > 0 && reads.every((r) => r !== null && r.token === expected.token && r.origin === expected.origin);
}

/**
 * The browser's own answer to a microphone request made by the TEST (not the app) in the same document after the allow, its
 * track stopped at once. `granted` proves the browser setup lets this page have the microphone; anything else is a browser or
 * permission SETUP error (HOLD), never the app's failure.
 */
export type BrowserGrantProbe = 'granted' | 'refused' | 'failed' | 'unreadable';

/**
 * G1, G2, the document binding, the browser's own grant, and the offered control, in that order. G1: the denial was established (both denial rows PASS); otherwise recovery is
 * not attempted (HOLD). G2: the site's microphone reads `granted` after the allow; otherwise HOLD and nothing is pressed, so a
 * take cannot be credited to an allow that was never verified. Then the page's own control: unreadable → HOLD (no browser
 * evidence); readable but absent or disabled → FAIL (the page offered no way to try again).
 */
export function micRecoveryPlan(o: {
    deniedRow: Verdict['status'] | null; noTakeRow: Verdict['status'] | null; permissionAfterAllow: string | null;
    boundBeforePress: boolean; browserProbe: BrowserGrantProbe | null; offered: OfferedControl;
}): RecoveryPlan {
    if (o.deniedRow !== 'PASS' || o.noTakeRow !== 'PASS') {
        return { press: false, verdict: { status: 'HOLD', detail: 'not exercised: the denial was not established, so recovery was not attempted' } };
    }
    if (o.permissionAfterAllow !== 'granted') {
        return { press: false, verdict: { status: 'HOLD', detail: `not exercised: the site's microphone did not read allowed after the allow (${o.permissionAfterAllow ?? 'unreadable'})` } };
    }
    if (!o.boundBeforePress) {
        return { press: false, verdict: { status: 'HOLD', detail: 'not exercised: the denial and the allow were not read in the same document and origin' } };
    }
    if (o.browserProbe !== 'granted') {
        return { press: false, verdict: { status: 'HOLD', detail: `not exercised: browser/permission setup error — the browser did not give the test the microphone after the allow (${o.browserProbe ?? 'not probed'}), so the app is not judged` } };
    }
    switch (o.offered.kind) {
        case 'enabled': return { press: true, control: o.offered.id };
        case 'unreadable': return { press: false, verdict: { status: 'HOLD', detail: 'not exercised: the page could not be read after the microphone was allowed' } };
        case 'disabled': return { press: false, verdict: { status: 'FAIL', detail: `after the microphone was allowed, the page's ${o.offered.id} stayed disabled` } };
        default: return { press: false, verdict: { status: 'FAIL', detail: 'after the microphone was allowed, the page offered no Start control' } };
    }
}

/**
 * G3: the recovery press's OWN acquisition — the first one invoked after the press (`acquisitionsBeforePress` is the log length
 * read at the press). `unreadable`: the log could not be read (HOLD). `none`: no acquisition was invoked after the press.
 * An earlier grant, or a later retry, can never qualify the press (mirror of `deniedAfterPress`).
 */
export type RecoveryAcquisition = 'granted' | 'refused' | 'failed' | 'pending' | 'none' | 'unreadable';
export function recoveryAcquisition(log: readonly { id: number; outcome: string }[] | null, acquisitionsBeforePress: number | null): RecoveryAcquisition {
    if (log === null || acquisitionsBeforePress === null) return 'unreadable';
    const own = log.find((a) => a.id >= acquisitionsBeforePress);
    if (!own) return 'none';
    if (own.outcome === 'granted') return 'granted';
    if (own.outcome === 'pending') return 'pending';
    return own.outcome === 'NotAllowedError' ? 'refused' : 'failed';
}

/** G7: EXERCISED only when the recovery press's own first acquisition was granted, in the same document, after a verified allow. */
export function samePageRecoveryState(o: { pressed: boolean; acquisition: RecoveryAcquisition | null; boundAfterPress: boolean }): SamePageRecovery {
    return o.pressed && o.acquisition === 'granted' && o.boundAfterPress ? 'EXERCISED' : 'NOT_EXERCISED';
}

/**
 * G3–G5: the recovery take. Refused/failed/none after a verified allow, the browser's own grant and a valid press are the app's
 * failure (FAIL, kept for a separate product issue); an unreadable or still-pending acquisition, a read outside the denial's
 * document, or no live track observed while recording proves nothing (HOLD). Then the engine stayed Private
 * before the press and after the save (a silent switch to Cloud is FAIL), a take recorded, and the account has EXACTLY one new
 * row: the page-bound id, completed, idempotency key, available non-empty transcript (`savedTakeReadbackVerdict`, unchanged).
 */
export function micRecoverySavedVerdict(o: {
    plan: RecoveryPlan; acquisition: RecoveryAcquisition | null; boundAfterPress: boolean; modeBefore: string | null; modeAfter: string | null;
    recorded: boolean; liveTrack: boolean | null; savedId: string | null; rows: readonly SessionRowFacts[];
}): Verdict {
    if (!o.plan.press) return o.plan.verdict;
    switch (o.acquisition) {
        case 'granted': break;
        case 'refused': return { status: 'FAIL', detail: 'the recovery Start was refused although the microphone was allowed' };
        case 'failed': return { status: 'FAIL', detail: 'the recovery Start\'s microphone acquisition failed although the microphone was allowed' };
        case 'none': return { status: 'FAIL', detail: 'the recovery Start never asked for the microphone again' };
        case 'pending': return { status: 'HOLD', detail: 'the recovery Start\'s microphone acquisition never settled, so the recovery is not judged' };
        default: return { status: 'HOLD', detail: 'the recovery Start\'s microphone acquisition was not observed, so the recovery is not judged' };
    }
    if (!o.boundAfterPress) return { status: 'HOLD', detail: 'the recovery\'s grant was not read in the same document and origin as the denial' };
    if (o.modeBefore !== 'private' || o.modeAfter !== 'private') {
        return { status: 'FAIL', detail: `the engine left Private (before ${o.modeBefore ?? 'unreadable'}, after ${o.modeAfter ?? 'unreadable'})` };
    }
    if (!o.recorded) return { status: 'FAIL', detail: 'no take recorded after the microphone was allowed and Start was pressed' };
    if (o.liveTrack !== true) return { status: 'HOLD', detail: 'no live microphone track was observed in the same document while the recovered take recorded' };
    const saved = savedTakeReadbackVerdict(o.rows, o.savedId);
    return saved.status === 'PASS' ? { status: 'PASS', detail: `after allowing the microphone on the same page, ${saved.detail}` } : saved;
}
