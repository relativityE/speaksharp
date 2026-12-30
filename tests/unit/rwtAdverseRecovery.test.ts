// AHT-12/13/14 (fifteen-case front-run review, 2026-11-10): the adverse journey's recovery is judged at the harness's `ownSaved`
// bar, Retry waits for the model to reach ready before ONE Start (Retry never records), and the Start-press budgets cite every
// press the journey can make. Pure verdicts with their failing controls, plus source-order checks on rwtAdverseJourney.ts.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
    AHT12_CATALOG_CASE_OPEN, AHT12_STAND_IN_LABEL, MODEL_SETUP_FAILED_COPY, NOT_SUPPORTED_WORDING,
    RECOVERY_CONTROLS, type BetweenFilesSnapshot, type MicControlRead, type ModelBytesRead, type OfflineFaultIo, type OfflineFaultOutcome, type RecoveryAttempt,
    type ReopenObservation, type ShownFailure, attemptPhase, betweenFilesFailureVerdict, betweenFilesGate, coldTakeSettledVerdict,
    isRecoveryControl, offlineNotExercisedVerdict, phaseAcrossPendingStart, runBetweenFilesFault, SETUP_RUNTIME_STATE, shownFailureVerdict, unprovenRestoreVerdict,
    waitForColdStartDebtZero, guardColdStartCleanup,
    faultUnprovenRecoveryVerdict, worstVerdict, pollShownFailure, shownFailureSettled, shownToastTexts, recoverySavedVerdict, retrySetupOutcome, reopenProgressTake, reviewReopenVerdict, savedTranscriptDigest,
} from '../live/helpers/rwtAdverseRecovery';
import { mapToRuntimeState } from '../../frontend/src/lib/forensicAnchors';
import { createProgressAggregator } from '../../frontend/src/services/transcription/engines/progressAggregator';
import { BetweenFilesHold, ModelTransferTracker, readPendingStartSnapshot } from '../live/helpers/rwtAdverse';
import type { SessionRowFacts } from '../live/helpers/rwtSaveRetry';
import { expectedReviewNumbers, formatTimerOf, livePaceVerdict, liveReadInPage, readReviewNumbersInPage, REVIEW_NUMBERS_ROW_J7, type ReviewNumbersRead, reviewNumbersVerdict } from '../live/helpers/rwtReviewNumbers';

const here = path.dirname(fileURLToPath(import.meta.url));
const AJ_PATH = path.resolve(here, '../live/helpers/rwtAdverseJourney.ts');
const aj = () => readFileSync(AJ_PATH, 'utf8');

const ID = '11111111-2222-3333-4444-555555555555';
const row = (over: Partial<SessionRowFacts> = {}): SessionRowFacts => ({
    id: ID, status: 'completed', hasIdempotencyKey: true, transcriptState: 'available', transcriptLength: 42, ...over,
});
const retried = (over: Partial<RecoveryAttempt> = {}): RecoveryAttempt => ({
    offered: 'mic-retry', retry: 'ready', startEnabled: true, recorded: true, ...over,
});
const cold = (over: Partial<RecoveryAttempt> = {}): RecoveryAttempt => ({
    offered: 'mic-download', retry: 'not-pressed', startEnabled: null, recorded: true, ...over,
});
const judge = (attempt: RecoveryAttempt, over: Partial<Parameters<typeof recoverySavedVerdict>[0]> = {}) =>
    recoverySavedVerdict({ variant: 'download-fails', preconditionEstablished: true, attempt, savedId: ID, rows: [row()], ...over });

describe('retrySetupOutcome — Retry\'s setup, from the complete status history after the press', () => {
    it('loading then ready → ready', () => expect(retrySetupOutcome(['loading', 'ready'])).toBe('ready'));
    it('the old failed state only (press not picked up yet) → pending, never failed again', () => {
        expect(retrySetupOutcome([])).toBe('pending');
        expect(retrySetupOutcome(['error'])).toBe('pending');
    });
    it('left the failed state and failed again → failed-again', () => {
        expect(retrySetupOutcome(['loading', 'error'])).toBe('failed-again');
        expect(retrySetupOutcome(['error', 'loading', 'init-failed'])).toBe('failed-again');
    });
    it('the first decisive state wins, in order', () => {
        expect(retrySetupOutcome(['loading', 'ready', 'error'])).toBe('ready');
        expect(retrySetupOutcome(['loading', 'error', 'loading', 'ready'])).toBe('failed-again');
    });
    it('still loading, or download-required (a second download press is not this design) → pending', () => {
        expect(retrySetupOutcome(['loading'])).toBe('pending');
        expect(retrySetupOutcome(['download-required'])).toBe('pending');
    });
    it('an unobserved history → unobserved', () => expect(retrySetupOutcome(null)).toBe('unobserved'));
});

describe('recoverySavedVerdict — deliberate/allowed recovery saved, at the ownSaved bar', () => {
    it('PASS: Retry → ready → Start recorded, one new completed row, page-bound, key, transcript kept', () => {
        expect(judge(retried())).toEqual({ status: 'PASS', detail: expect.stringMatching(/one completed session for the take/) });
    });
    it('AHT-12: the allowing browser\'s one cold press recorded and saved → PASS', () => {
        expect(judge(cold(), { variant: 'mic-denied' }).status).toBe('PASS');
        expect(judge(cold({ offered: 'mic-start' }), { variant: 'mic-denied' }).status).toBe('PASS');
    });
    it('FAIL: more than one new row (a stray or double save beside the take)', () => {
        expect(judge(retried(), { rows: [row(), row({ id: 'other' })] })).toEqual({ status: 'FAIL', detail: '2 session rows exist for one take' });
    });
    it('FAIL: no new row, though the page bound one', () => expect(judge(retried(), { rows: [] }).status).toBe('FAIL'));
    it('FAIL: the row is not the page-bound id', () => {
        expect(judge(retried(), { rows: [row({ id: 'other' })] }).detail).toMatch(/not the session the page bound/);
    });
    it('FAIL: completed only is no longer enough — the idempotency key is required', () => {
        expect(judge(retried(), { rows: [row({ hasIdempotencyKey: false })] }).detail).toMatch(/no idempotency key/);
    });
    it('FAIL: the transcript is not available, or empty', () => {
        expect(judge(retried(), { rows: [row({ transcriptState: 'expired' })] }).status).toBe('FAIL');
        expect(judge(retried(), { rows: [row({ transcriptLength: 0 })] }).status).toBe('FAIL');
    });
    it('FAIL: not completed', () => expect(judge(retried(), { rows: [row({ status: 'active' })] }).detail).toMatch(/active, not completed/));
    it('FAIL: the page bound no saved id', () => expect(judge(retried(), { savedId: null }).detail).toMatch(/did not bind/));
    it('FAIL: Retry failed again, never reached ready, or Start never enabled; no recording', () => {
        expect(judge(retried({ retry: 'failed-again', startEnabled: null, recorded: false })).detail).toMatch(/failed again/);
        expect(judge(retried({ retry: 'pending', startEnabled: null, recorded: false })).detail).toMatch(/did not reach ready/);
        expect(judge(retried({ startEnabled: false, recorded: false })).detail).toMatch(/Start never became enabled/);
        expect(judge(retried({ recorded: false })).detail).toMatch(/no take recorded/);
        expect(judge(cold({ recorded: false }), { variant: 'mic-denied' }).status).toBe('FAIL');
    });
    it('HOLD: the status after Retry was not observed', () => expect(judge(retried({ retry: 'unobserved' })).status).toBe('HOLD'));
    it('FAIL: the page offered another control than the variant\'s designed recovery (nothing pressed)', () => {
        expect(judge(cold({ offered: 'mic-start' }))).toEqual({ status: 'FAIL', detail: 'the page offered mic-start, not mic-retry, for the recovery' });
        expect(judge(retried(), { variant: 'mic-denied' }).status).toBe('FAIL');
        expect(judge(cold({ offered: null })).detail).toMatch(/no recovery control/);
    });
    it('HOLD, never PASS: no failure was established (13/14) and Retry was not offered', () => {
        expect(judge(cold({ offered: 'mic-start' }), { preconditionEstablished: false }).status).toBe('HOLD');
        expect(judge(cold({ offered: null }), { preconditionEstablished: false }).status).toBe('HOLD');
    });
    it('the designed controls: AHT-12 cold Start only; AHT-13/14 Retry only', () => {
        expect(RECOVERY_CONTROLS['mic-denied']).toEqual(['mic-download', 'mic-start']);
        expect(RECOVERY_CONTROLS['download-fails']).toEqual(['mic-retry']);
        expect(RECOVERY_CONTROLS['offline-mid-download']).toEqual(['mic-retry']);
        expect(isRecoveryControl('mic-retry')).toBe(true);
        expect(isRecoveryControl('verdict-practice-again')).toBe(false);
    });
});

describe('savedTranscriptDigest — the saved transcript, trimmed like the harness readback', () => {
    it('digests the trimmed text; surrounding whitespace never changes it', () => {
        const d = savedTranscriptDigest({ transcript_state: 'available', transcript: 'hello there' });
        expect(d).toMatch(/^[0-9a-f]{64}$/);
        expect(savedTranscriptDigest({ transcript_state: 'available', transcript: '  hello there\n' })).toBe(d);
    });
    it('null when not available, absent, empty or whitespace only', () => {
        expect(savedTranscriptDigest({ transcript_state: 'expired', transcript: 'x' })).toBeNull();
        expect(savedTranscriptDigest({ transcript_state: 'available', transcript: null })).toBeNull();
        expect(savedTranscriptDigest({ transcript_state: 'available', transcript: '  ' })).toBeNull();
        expect(savedTranscriptDigest(null)).toBeNull();
    });
});

describe('rwtAdverseJourney.ts — the recovery presses, in source order', () => {
    const fn = (src: string, name: string) => src.slice(src.indexOf(`async function ${name}(`), src.indexOf('\n}\n', src.indexOf(`async function ${name}(`)));
    it('Retry is pressed, then the model must reach ready, then Start is enabled and pressed, then RECORDING is awaited', () => {
        const body = fn(aj(), 'pressRecovery');
        const order = [
            "await pressCaptureControl(page, ['mic-retry'], { beforeClick: () => gate.confirm().then(() => noteRetryAdmission?.()) });",
            'attempt.retry = await waitForRetrySetup(page,',
            "if (attempt.retry !== 'ready') return attempt;",
            'await expect(start).toBeEnabled({ timeout: START_ENABLED_MS })',
            "await pressCaptureControl(page, ['mic-start'], { beforeClick: () => gate.confirm() });",
            'attempt.recorded = await isRecording(page, RECORDING_MS);',
        ].map((m) => body.indexOf(m));
        expect(order.filter((i) => i < 0)).toEqual([]);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        // No recording wait between the Retry press and the Start press: Retry never starts one (MicCard.tsx).
        expect(body.slice(order[0], order[4])).not.toContain('isRecording(');
    });
    it('the old loop that waited up to 600 s for a recording after Retry is gone', () => {
        const src = aj();
        expect(src).not.toContain('pressUntilRecording');
        expect(src).not.toContain('PRIMARY_CONTROLS');
        expect(src).not.toContain('recoveredTakeVerdict');
    });
    it('nothing is pressed unless the page offers the variant\'s designed control', () => {
        const body = fn(aj(), 'pressRecovery');
        const guard = body.indexOf('if (attempt.offered === null || !RECOVERY_CONTROLS[variant].includes(attempt.offered)) return attempt;');
        expect(guard).toBeGreaterThan(-1);
        expect(guard).toBeLessThan(body.indexOf('pressCaptureControl('));
        expect(body).not.toContain('.click(');
    });
    it('the recovery is judged on the full own-saved readback against the pre-press baseline', () => {
        const src = aj();
        // the PM's review of set 2: user_id is selected so the immediate review binds the owner on the row itself.
        expect(fn(src, 'readNewTakeRows')).toContain(".select('id,user_id,status,idempotency_key,transcript_state,transcript,created_at,wpm,duration,filler_counts')");
        expect(fn(src, 'saveRecoveredTake')).toContain('recoverySavedVerdict({ variant, preconditionEstablished, attempt, savedId, rows: read.rows })');
        const baseline = src.indexOf('baseline: await readSessionIds(owner.uid)');
        expect(baseline).toBeGreaterThan(src.indexOf('claimed = await prepareRunOwnedAccount('));
        expect(baseline).toBeLessThan(src.indexOf("await page.goto('/practice');"));
        // 13/14: Retry is judged only after the failed download was stated with Retry.
        expect(src).toContain("saveRecoveredTake(page, variant, failure.status === 'PASS', accountRows,");
    });
});

describe('rwtAdverseJourney.ts — Start-press budgets cite every press', () => {
    // #1835 (Sam, #1916): every Start-control press is ONE pressCaptureControl call, its readback inside the press.
    const START_CLICK = /await pressCaptureControl\(page, \[(?:'mic-(?:download|retry|start)'(?:, )?)+\], \{ beforeClick: \(\) => gate\.confirm\(\)(?:\.then\(\(\) => noteRetryAdmission\?\.\(\)\))? \}\);/;
    const budgetComment = (src: string) => src.slice(src.indexOf(' * Harness parity (PO route 2026-11-10)'), src.indexOf('const AHT12_START_PRESS_BUDGET'));
    it('every cited line is a Start-control press, and every Start-control press in the journey is cited', () => {
        const src = aj();
        const lines = src.split('\n');
        const cited = new Set([...budgetComment(src).matchAll(/rwtAdverseJourney\.ts:(\d+)|, :(\d+)\)/g)].map((m) => Number(m[1] ?? m[2])));
        const presses = new Set(lines.flatMap((l, i) => (START_CLICK.test(l) ? [i + 1] : [])));
        expect(presses.size).toBe(6);
        for (const n of cited) expect(lines[n - 1], `line ${n}`).toMatch(START_CLICK);
        expect([...cited].sort((a, b) => a - b)).toEqual([...presses].sort((a, b) => a - b));
    });
    it('the budgets are the designed presses: AHT-12 two (the denied press, then ONE same-page recovery press; J7.a), AHT-13/14 exactly download, Retry, Start', () => {
        const src = aj();
        expect(src).toContain("const AHT12_START_PRESS_BUDGET: StartPressBudget = { total: 2, perControl: { 'mic-download': 2, 'mic-start': 2 } };");
        for (const c of ['AHT13', 'AHT14']) {
            expect(src).toContain(`const ${c}_START_PRESS_BUDGET: StartPressBudget = { total: 3, perControl: { 'mic-download': 1, 'mic-retry': 1, 'mic-start': 1 } };`);
        }
    });
});

describe('reviewReopenVerdict — the recovery take reopens from Analytics with its saved transcript, before and after reload', () => {
    const SAVED = 'a'.repeat(64);
    const seen = (over: Partial<ReopenObservation & { savedId: string | null; savedDigest: string | null }> = {}) => ({
        listed: true, detailShown: true, before: SAVED, reloadShown: true, after: SAVED, savedId: ID, savedDigest: SAVED, ...over,
    });
    it('PASS: listed, opened, digest equal before and after reload', () => expect(reviewReopenVerdict(seen()).status).toBe('PASS'));
    it('HOLD: no saved take, or no readable saved transcript to compare (the harness NOT RUN)', () => {
        expect(reviewReopenVerdict(seen({ savedId: null })).status).toBe('HOLD');
        expect(reviewReopenVerdict(seen({ savedDigest: null })).status).toBe('HOLD');
        expect(reviewReopenVerdict(seen({ savedDigest: 'not-a-digest' })).status).toBe('HOLD');
    });
    it('FAIL: Analytics does not list the take', () => expect(reviewReopenVerdict(seen({ listed: false })).detail).toMatch(/does not list/));
    it('FAIL: the detail showed no readable transcript', () => {
        expect(reviewReopenVerdict(seen({ detailShown: false })).status).toBe('FAIL');
        expect(reviewReopenVerdict(seen({ before: null })).status).toBe('FAIL');
    });
    it('FAIL: the reopened transcript differs, before or after reload', () => {
        expect(reviewReopenVerdict(seen({ before: 'b'.repeat(64) })).detail).toMatch(/reopened transcript differs/);
        expect(reviewReopenVerdict(seen({ after: 'b'.repeat(64) })).detail).toMatch(/after reload the transcript differs/);
    });
    it('FAIL: nothing readable after reload', () => {
        expect(reviewReopenVerdict(seen({ reloadShown: false })).status).toBe('FAIL');
        expect(reviewReopenVerdict(seen({ after: null })).status).toBe('FAIL');
    });
    it('the page digest and the saved digest agree on trimming (same SHA-256 of the trimmed text)', async () => {
        const text = '  the take words \n';
        const page = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text.trim()))))
            .map((b) => b.toString(16).padStart(2, '0')).join('');
        expect(savedTranscriptDigest({ transcript_state: 'available', transcript: text })).toBe(page);
    });
});

describe('J7.a normal post-save Progress reopen', () => {
    const savedDigest = 'a'.repeat(64);
    const detail = `/progress/${ID}`;
    function fixture(routes = ['/progress', detail, detail], listed = true, after = savedDigest, action = true) {
        const path = [...routes];
        let reloaded = false;
        return {
            clickProgress: vi.fn(async () => action),
            waitRoute: vi.fn(async (matches: (pathname: string) => boolean) => matches(path.shift() ?? '')),
            clickSavedRow: vi.fn(async () => listed),
            readDetail: vi.fn(async () => ({ shown: true, digest: reloaded ? after : savedDigest })),
            reload: vi.fn(async () => { reloaded = true; }),
        };
    }
    const score = async (io: ReturnType<typeof fixture>) =>
        reviewReopenVerdict({ ...await reopenProgressTake(ID, io), savedId: ID, savedDigest }).status;
    it('uses one Progress action, the exact listed take and a genuine reload before PASS', async () => {
        const io = fixture();
        expect(await score(io)).toBe('PASS');
        expect([io.clickProgress, io.clickSavedRow, io.reload].map(f => f.mock.calls.length)).toEqual([1, 1, 1]);
        expect(io.readDetail).toHaveBeenCalledTimes(2);
    });
    it.each([
        ['missing action', ['/progress', detail, detail], true, savedDigest, false, 0, 0],
        ['wrong list route', ['/signin'], true, savedDigest, true, 0, 0],
        ['missing exact row', ['/progress'], false, savedDigest, true, 1, 0],
        ['wrong detail route', ['/progress', '/progress/other'], true, savedDigest, true, 1, 0],
        ['wrong route after reload', ['/progress', detail, '/signin'], true, savedDigest, true, 1, 1],
        ['digest differs after reload', ['/progress', detail, detail], true, 'b'.repeat(64), true, 1, 1],
    ] as const)('fails closed: %s', async (_why, routes, listed, digest, action, clicks, reloads) => {
        const io = fixture([...routes], listed, digest, action);
        expect(await score(io)).toBe('FAIL');
        expect(io.clickSavedRow).toHaveBeenCalledTimes(clicks);
        expect(io.reload).toHaveBeenCalledTimes(reloads);
    });
});

describe('rwtAdverseJourney.ts — review-reopen, in source order', () => {
    const src = aj();
    const at = src.indexOf('async function reopenSavedTake(');
    const body = src.slice(at, src.indexOf('\n}\n', at));
    it('opens /analytics, the take\'s own detail control, digests, reloads, digests again', () => {
        const order = [
            "await page.goto('/analytics',",
            'page.getByTestId(`open-session-detail-${sessionId}`)',
            'await open.click();',
            'seen.before = await detailTranscriptDigest(page);',
            'await page.reload(',
            'seen.after = await detailTranscriptDigest(page);',
        ].map((m) => body.indexOf(m));
        expect(order.filter((i) => i < 0)).toEqual([]);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
    });
    it('the rendered transcript is trimmed and digested in the page; only the digest leaves', () => {
        const from = src.indexOf('const detailTranscriptDigest');
        const digest = src.slice(from, src.indexOf('.catch(() => null);', from));
        expect(digest).toContain("getByTestId('session-detail-transcript').evaluate(");
        expect(digest).toContain('innerText.trim()');
        expect(digest).toContain("crypto.subtle.digest('SHA-256'");
    });
    it('each recovering variant writes the reopen row right after its recovery row; mic denied (J7.a) recovers nothing', () => {
        expect(src).not.toContain("receipt.row('after allowing the microphone a take saves'");
        expect(src).not.toContain('allowedPage');
        const retry = src.indexOf("receipt.row('Retry downloads the model and a take saves'");
        expect(src.indexOf('await reopenRow(receipt, page, recovered);', retry)).toBeGreaterThan(retry);
    });
    it('rwtJourney.ts is only imported; its analyticsThroughActions is not used', () => {
        expect(src).not.toContain('analyticsThroughActions(');
        const journeyImport = src.slice(src.lastIndexOf('import {', src.indexOf("} from './rwtJourney';")), src.indexOf("} from './rwtJourney';"));
        expect(journeyImport).not.toContain('analyticsThroughActions');
    });
});

describe('J7.c option B — the failure row: dropped between model files, the fault observed, then the AHT-13 rule', () => {
    const ok = { exercised: true, observed: true, statuses: ['download-required', 'loading', 'error'], finalStatus: 'error', retryOffered: true, mode: 'private' };
    it('PASS only when the network dropped between files, a failed model request was observed under the fault, and AHT-13 passes', () => {
        expect(betweenFilesFailureVerdict({ ...ok, droppedBetweenFiles: true }).status).toBe('PASS');
    });
    it('HOLD, never PASS: the network was not dropped between model files', () => {
        expect(betweenFilesFailureVerdict({ ...ok, droppedBetweenFiles: false }))
            .toEqual({ status: 'HOLD', detail: expect.stringMatching(/not dropped between model files/) });
    });
    it('HOLD, never PASS: dropped between files, but no failed model request of this download was observed under the fault', () => {
        expect(betweenFilesFailureVerdict({ ...ok, exercised: false, droppedBetweenFiles: true }))
            .toEqual({ status: 'HOLD', detail: expect.stringMatching(/fault's reach is unproven/) });
    });
    it('an incomplete status history stays HOLD; a contradiction still FAILs once exercised', () => {
        expect(betweenFilesFailureVerdict({ ...ok, observed: false, droppedBetweenFiles: true }).status).toBe('HOLD');
        expect(betweenFilesFailureVerdict({ ...ok, statuses: ['loading', 'ready', 'error'], droppedBetweenFiles: true }).status).toBe('FAIL');
        expect(betweenFilesFailureVerdict({ ...ok, retryOffered: false, droppedBetweenFiles: true }).status).toBe('FAIL');
    });
    it('the journey: the hold route is installed before the press; offline only inside runBetweenFilesFault, armed first', () => {
        const src = aj();
        const branch = src.slice(src.indexOf('// J7.c option B (PO, 2026-11-22'), src.indexOf('const history = await modelStatuses(page);'));
        const route = branch.indexOf('await context.route(MODEL_ASSETS, (route) =>');
        const index = branch.indexOf('pressIndex = (await page.evaluate(readRuntimeStateLog)');
        const starts = branch.indexOf('hold.startAttempt();');
        const press = branch.indexOf("await pressCaptureControl(page, ['mic-download'], { beforeClick: () => gate.confirm() });");
        const run = branch.indexOf('const run = await runBetweenFilesFault({');
        for (const [a, b] of [[route, index], [index, starts], [starts, press], [press, run]]) { expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); }
        expect(branch).toContain('hold.onRoute(route.request(), route.request().url(), transfer.snapshot().finished, () => route.continue())');
        // A held request is only ever continued: the drop is the browser's own offline switch, never a route abort.
        expect(branch).not.toMatch(/route\.(abort|fulfill)\(/);
        expect(src).not.toContain('context.setOffline(true)');
        expect(branch).toMatch(/armFault: \(\) => \{[^}]*watch\.setFaultPhase\(true\); fault\.armFault\(\); transfer\.armFault\(\);\s*\},/);
        expect(branch).toContain('release: () => hold.release(),');
        expect(branch).toContain('read: () => readModelBytes(page),');
        expect(branch).toContain("context.on('requestfinished', (r) => transfer.onFinished(r));");
        expect(branch).toContain("context.on('requestfailed', (r) => transfer.onFailed(r));");
        expect(src).toContain('const droppedBetweenFiles = betweenFilesGate(gateRead, gateFiles).inject;');
        expect(src).toContain('worstVerdict(betweenFilesFailureVerdict({ ...failureFacts, droppedBetweenFiles }), shownFailureVerdict(shown))');
        // Finalization sends any still-held file on before the route is removed and the context is closed.
        const release = src.indexOf("await steps.step('held model file release', () => hold.releaseAll());");
        const unroute = src.indexOf("await steps.step('model route restore', () => context.unroute(MODEL_ASSETS));");
        expect(release).toBeGreaterThan(src.indexOf("await steps.step('offline restore', () => context.setOffline(false));"));
        expect(unroute).toBeGreaterThan(release);
    });
});

describe('J7.c option B — what the person sees on the failed attempt (PO and Sam, 2026-11-22)', () => {
    const shown = (over: Partial<ShownFailure> = {}): ShownFailure => ({
        sameAttempt: true, cardText: `Retry Private setup\n${MODEL_SETUP_FAILED_COPY}`, toastTexts: ['file was not found locally at /models/x'],
        retryVisible: true, retryEnabled: true, ...over,
    });
    it('PASS: the card states that setup did not finish, Retry is enabled, and nothing calls it not supported', () => {
        expect(shownFailureVerdict(shown()).status).toBe('PASS');
        expect(shownFailureVerdict(shown({ toastTexts: [] })).status).toBe('PASS'); // the card itself is the visible message
    });
    it('FAIL: any "not supported" wording, on the card or in a toast, is a product bug, not a pass', () => {
        for (const text of ['no available backend found. ERR: [wasm] RuntimeError: not supported', 'This browser is unsupported',
            'Private mode isn’t supported here', "Private mode isn't supported here", 'NOT SUPPORTED']) {
            expect(shownFailureVerdict(shown({ toastTexts: ['first toast', text] })))
                .toEqual({ status: 'FAIL', detail: expect.stringMatching(/not supported: a product bug, not a pass/) });
        }
        expect(shownFailureVerdict(shown({ cardText: `Not supported\n${MODEL_SETUP_FAILED_COPY}` })).status).toBe('FAIL');
        // It is the finding reported first, even when Retry is missing too.
        expect(shownFailureVerdict(shown({ toastTexts: ['unsupported'], retryVisible: false })).detail).toMatch(/not supported/);
        // Words that merely contain the letters are not the wording.
        expect(NOT_SUPPORTED_WORDING.test('supported formats: wav')).toBe(false);
        expect(NOT_SUPPORTED_WORDING.test('notsupportedish')).toBe(false);
    });
    it('FAIL: Retry not shown or disabled; or the card does not state the failure', () => {
        expect(shownFailureVerdict(shown({ retryVisible: false, retryEnabled: false })))
            .toEqual({ status: 'FAIL', detail: expect.stringMatching(/no enabled Retry \(not shown\)/) });
        expect(shownFailureVerdict(shown({ retryEnabled: false }))).toEqual({ status: 'FAIL', detail: expect.stringMatching(/\(disabled\)/) });
        expect(shownFailureVerdict(shown({ retryEnabled: null })).status).toBe('FAIL');
        expect(shownFailureVerdict(shown({ cardText: 'Download Private model' })))
            .toEqual({ status: 'FAIL', detail: 'the failed attempt did not state that setup did not finish' });
    });
    it('HOLD: nothing read, not bound to the failed attempt, or unreadable', () => {
        expect(shownFailureVerdict(null).status).toBe('HOLD');
        for (const sameAttempt of [false, null]) expect(shownFailureVerdict(shown({ sameAttempt, toastTexts: ['not supported'] })).status).toBe('HOLD');
        expect(shownFailureVerdict(shown({ cardText: null })).status).toBe('HOLD');
        expect(shownFailureVerdict(shown({ toastTexts: null })).status).toBe('HOLD');
    });
    it('final early only when it can no longer pass (Sam, 2026-11-23): off the attempt, or "not supported" shown; never a correct card', () => {
        // A correct card with Retry and a toast is NOT final: a "not supported" toast can still arrive on a later read.
        expect(shownFailureSettled(shown())).toBe(false);
        expect(shownFailureSettled(shown({ toastTexts: [] }))).toBe(false);
        // The toast rendered before the card re-rendered (Elon on 90cf2eba): read on.
        expect(shownFailureSettled(shown({ cardText: 'Download Private model' }))).toBe(false);
        expect(shownFailureSettled(shown({ retryVisible: false, retryEnabled: false }))).toBe(false);
        // "Not supported" shown anywhere is FAIL whatever follows, so it ends the window at once.
        expect(shownFailureSettled(shown({ cardText: 'Download Private model', toastTexts: ['not supported'], retryVisible: false }))).toBe(true);
        expect(shownFailureSettled(shown({ cardText: 'Unsupported', toastTexts: [] }))).toBe(true);
        // Off the attempt: a pass needs the whole window on it, so it ends as HOLD.
        for (const sameAttempt of [false, null]) {
            expect(shownFailureSettled(shown({ sameAttempt }))).toBe(true);
            expect(shownFailureVerdict(shown({ sameAttempt })).status).toBe('HOLD');
        }
        // Unreadable reads with nothing forbidden in what was read are read again.
        expect(shownFailureSettled(shown({ cardText: null }))).toBe(false);
        expect(shownFailureSettled(shown({ toastTexts: null }))).toBe(false);
        // Codex P2 on ee8ffe4a: "not supported" in the part that WAS read is final and FAIL, whatever part was unreadable.
        for (const partial of [shown({ cardText: null, toastTexts: ['Private mode is not supported in this browser'] }),
            shown({ cardText: 'This browser is unsupported', toastTexts: null })]) {
            expect(shownFailureSettled(partial)).toBe(true);
            expect(shownFailureVerdict(partial).status).toBe('FAIL');
        }
    });
    describe('pollShownFailure: reads the whole observation window unless a read can no longer pass', () => {
        const run = async (reads: ShownFailure[], budgetMs = 5_000) => {
            let t = 0; let n = 0; const slept: number[] = [];
            const last = await pollShownFailure(async () => reads[Math.min(n++, reads.length - 1)], {
                budgetMs, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
            return { last, reads: n, slept };
        };
        const notSupported = shown({ toastTexts: ['file was not found locally at /models/x', 'Private mode is not supported in this browser'] });
        it('CONTROL (Sam, blocking): a visible "not supported" toast that arrives after a pass-shaped read is FAIL', async () => {
            const r = await run([shown(), notSupported, shown()], 1_000);
            expect(r.reads).toBe(2);
            expect(r.last).toEqual(notSupported);
            expect(shownFailureVerdict(r.last).status).toBe('FAIL');
            // The old stop at "correct card + Retry + any toast" judged the first read: a false PASS.
            expect(shownFailureVerdict(shown()).status).toBe('PASS');
        });
        it('CONTROL (Elon): the late toast lands well after the first settled-looking read and is still caught', async () => {
            const reads = [...Array(12).fill(shown()), notSupported];
            const r = await run(reads, 5_000);
            expect(r.reads).toBe(13); // read 13 is at 3000 ms, inside the 5 s window
            expect(shownFailureVerdict(r.last).status).toBe('FAIL');
        });
        it('CONTROL (Codex P2 on ee8ffe4a): "not supported" seen while the card was unreadable stays FAIL; a later clean read cannot pass it', async () => {
            const partial = shown({ cardText: null, toastTexts: ['Private mode is not supported in this browser'] });
            const r = await run([shown(), partial, shown(), shown()], 1_000);
            expect(r.reads).toBe(2);
            expect(r.last).toEqual(partial);
            expect(shownFailureVerdict(r.last).status).toBe('FAIL');
        });
        it('CONTROL (Sam): the correct card with no toast, held for the whole window, is PASS', async () => {
            const r = await run([shown({ toastTexts: [] })], 1_000);
            expect(r.reads).toBe(5); // 0, 250, 500, 750, 1000 ms
            expect(r.slept.every((ms) => ms === 250)).toBe(true);
            expect(shownFailureVerdict(r.last).status).toBe('PASS');
        });
        it('a correct card with a benign toast is read for the whole window, then PASS', async () => {
            const r = await run([shown()], 1_000);
            expect(r.reads).toBe(5);
            expect(shownFailureVerdict(r.last).status).toBe('PASS');
        });
        it('CONTROL (Elon on 90cf2eba): the toast lands one poll before the card\'s setup-failed line, and the row is PASS', async () => {
            const early = shown({ cardText: 'Retry Private setup\nDownloading Private model', retryVisible: false, retryEnabled: false });
            const r = await run([early, shown()], 1_000);
            expect(r.reads).toBe(5);
            expect(r.last).toEqual(shown());
            expect(shownFailureVerdict(r.last).status).toBe('PASS');
            expect(shownFailureVerdict(early).status).toBe('FAIL');
        });
        it('"not supported" on the first read ends it at once as FAIL', async () => {
            const r = await run([shown({ toastTexts: ['This browser is unsupported'] }), shown()]);
            expect(r.reads).toBe(1);
            expect(shownFailureVerdict(r.last).status).toBe('FAIL');
        });
        it('a card that never states the failure is FAIL at the bound', async () => {
            const r = await run([shown({ cardText: 'Download Private model' })], 1_000);
            expect(r.reads).toBe(5);
            expect(shownFailureVerdict(r.last).status).toBe('FAIL');
        });
        it('a read that moves off the attempt mid-window ends it as HOLD, never a pass, even if later reads would look right', async () => {
            const r = await run([shown(), shown({ sameAttempt: false }), shown()], 1_000);
            expect(r.reads).toBe(2);
            expect(shownFailureVerdict(r.last).status).toBe('HOLD');
        });
    });
    describe('shownToastTexts: only text a person can see (Sam, 2026-11-23: never a queued toast at opacity 0)', () => {
        type Style = { display: string; visibility: string; opacity: string };
        type Node = { innerText: string; parentElement: Node | null; style: Style };
        const SHOWN: Style = { display: 'flex', visibility: 'visible', opacity: '1' };
        const node = (style: Partial<Style> = {}, parentElement: Node | null = null, innerText = ''): Node =>
            ({ innerText, parentElement, style: { ...SHOWN, ...style } });
        const texts = (toasts: Node[]) => {
            vi.stubGlobal('getComputedStyle', (el: Node) => el.style);
            try { return shownToastTexts(toasts as unknown as Element[]); } finally { vi.unstubAllGlobals(); }
        };
        const body = node(); const list = node({}, body);
        it('CONTROL: hidden stale "not supported" text is not read; the shown toast is', () => {
            const stale = 'Private mode is not supported in this browser';
            const read = texts([
                node({ opacity: '0' }, list, stale), // sonner's queued toast (data-visible=false)
                node({}, node({ opacity: '0' }, list), stale), // inside a faded-out container
                node({ visibility: 'hidden' }, list, stale),
                node({ display: 'none' }, list, stale),
                node({}, node({ display: 'none' }, body), stale),
                node({ opacity: '0.4' }, list, 'file was not found locally at /models/x'), // mid-fade is shown
            ]);
            expect(read).toEqual(['file was not found locally at /models/x']);
            expect(shownFailureVerdict(shown({ toastTexts: read })).status).toBe('PASS');
        });
        it('CONTROL: a shown "not supported" toast is read, and is FAIL', () => {
            const read = texts([node({}, list, 'Private mode is not supported in this browser')]);
            expect(read).toEqual(['Private mode is not supported in this browser']);
            expect(shownFailureVerdict(shown({ toastTexts: read })).status).toBe('FAIL');
        });
        it('no toasts is an empty read, not an unreadable one', () => {
            expect(texts([])).toEqual([]);
        });
        it('runs in the page on its own: it names nothing outside itself', () => {
            const fn = shownToastTexts.toString();
            expect(fn).not.toMatch(/NOT_SUPPORTED_WORDING|MODEL_SETUP_FAILED_COPY|shownFailure|import|require\(/);
        });
    });
    it('one row from both verdicts: FAIL over HOLD over PASS, the first of the worst speaking', () => {
        const pass = { status: 'PASS' as const, detail: 'p' }; const hold = { status: 'HOLD' as const, detail: 'h' };
        const fail = { status: 'FAIL' as const, detail: 'f' }; const fail2 = { status: 'FAIL' as const, detail: 'f2' };
        expect(worstVerdict(pass, hold)).toBe(hold);
        expect(worstVerdict(hold, fail, fail2)).toBe(fail);
        expect(worstVerdict(pass, { status: 'PASS', detail: 'p2' })).toBe(pass);
    });
    it('the copy is MicCard’s own failed-setup line, character for character', () => {
        const card = readFileSync(path.resolve(here, '../../frontend/src/components/session/MicCard.tsx'), 'utf8');
        expect(card).toContain(`: modelError ? '${MODEL_SETUP_FAILED_COPY}'`);
    });
    it('the journey reads it on the same failed attempt, still offline, before any restore or press; never the telemetry code', () => {
        const src = aj();
        const exercised = src.indexOf("if (offlineOutcome.kind !== 'exercised') {");
        const read = src.indexOf('shown = await readShownFailure(page, pressIndex);', exercised);
        const restore = src.indexOf('else await context.setOffline(false);', read);
        const press = src.indexOf('const recovered = await saveRecoveredTake(', restore);
        for (const [a, b] of [[exercised, read], [read, restore], [restore, press]]) { expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); }
        const fn = src.slice(src.indexOf('async function readShownFailure('), src.indexOf('\n}\n', src.indexOf('async function readShownFailure(')));
        // Bound to the attempt before AND after the reads, so a log that moved on never binds them.
        expect(fn.match(/\(await attemptPhaseOf\(page, fromIndex\)\) === 'setup-failed'/g)?.length).toBe(2);
        expect(fn).toContain("page.getByTestId('mic-card').innerText(");
        // Sam, 2026-11-23: only toasts actually shown, never queued text at opacity 0.
        expect(fn).toContain("page.locator('[data-sonner-toast]').evaluateAll(shownToastTexts)");
        expect(fn).not.toContain('allInnerTexts');
        expect(fn).toContain("page.getByTestId('mic-retry')");
        expect(fn).toContain('retry.isEnabled()');
        expect(fn).not.toMatch(/\.click\(|\.press\(|setOffline|unsupported|acquisition/i);
        // Sam, 2026-11-23: read for the whole window; only a read that can no longer pass ends it early.
        expect(fn).toContain('return pollShownFailure(async () => {');
        expect(fn).toContain('{ budgetMs: SHOWN_FAILURE_MS, sleep: (ms) => page.waitForTimeout(ms) }');
        expect(fn).not.toMatch(/toastTexts\.length|toastTexts !== null/);
    });
    it('the isolated browser proof reads the same way: only shown toasts, through the same poll', () => {
        const spec = readFileSync(path.resolve(here, '../e2e/j7c-real-worker-isolated.e2e.spec.ts'), 'utf8');
        expect(spec).toContain("page.locator('[data-sonner-toast]').evaluateAll(shownToastTexts)");
        expect(spec).not.toContain('allInnerTexts');
        expect(spec).toContain('const shown = await pollShownFailure(async () => {');
    });
});

describe('AHT-14 — the page publishes no downloading state: the gate reads what it does publish (Codex P1 on df4db146)', () => {
    it('the product mapper: raw DOWNLOADING and ENGINE_INITIALIZING publish ENGINE_INITIALIZING; recordings, failures and the rest as pinned', () => {
        expect(mapToRuntimeState('DOWNLOADING')).toBe(SETUP_RUNTIME_STATE);
        expect(mapToRuntimeState('ENGINE_INITIALIZING')).toBe(SETUP_RUNTIME_STATE);
        expect(mapToRuntimeState('DOWNLOAD_COMPLETE')).toBe('IDLE');
        expect(mapToRuntimeState('DOWNLOAD_REQUIRED')).toBe('IDLE');
        expect(mapToRuntimeState('RECORDING')).toBe('RECORDING');
        expect(mapToRuntimeState('PAUSED')).toBe('RECORDING');
        expect(mapToRuntimeState('STOPPING')).toBe('STOPPING');
        expect(mapToRuntimeState('INIT_FAILED')).toBe('FAILED');
        expect(mapToRuntimeState('FAILED')).toBe('FAILED');
        expect(mapToRuntimeState('READY')).toBe('READY');
    });
    it('the cold download runs inside ENGINE_INITIALIZING: the service never dispatches DOWNLOAD_STARTED', () => {
        const svc = readFileSync(path.resolve(here, '../../frontend/src/services/transcription/TranscriptionService.ts'), 'utf8');
        expect(svc).not.toContain("type: 'DOWNLOAD_STARTED'");
        expect(svc).toContain("this.fsm.transition({ type: 'ENGINE_INIT_REQUESTED' });");
    });
    const page = { pct: 40, status: 'loading', runtimeState: 'ENGINE_INITIALIZING' };
    const between: BetweenFilesSnapshot = { finished: 1, failedUnderFault: 0, held: 'pending' };
    it('the gate: published setup + counted bytes (any %, 100 included) + one finished file + the next held, unsent', () => {
        expect(betweenFilesGate(page, between)).toEqual({ inject: true });
        expect(betweenFilesGate({ ...page, pct: 100 }, between)).toEqual({ inject: true }); // the aggregator holds 100 between files
        expect(betweenFilesGate(page, { ...between, finished: 4 })).toEqual({ inject: true });
    });
    it('each missing piece is refused, with its own reason, in order', () => {
        expect(betweenFilesGate(null, between)).toEqual({ inject: false, reason: 'the page state was unreadable' });
        expect(betweenFilesGate({ ...page, runtimeState: 'READY' }, between))
            .toEqual({ inject: false, reason: 'the runtime state was READY, not ENGINE_INITIALIZING' });
        for (const pct of [0, null]) expect(betweenFilesGate({ ...page, pct }, between)).toEqual({ inject: false, reason: 'no model bytes were counted yet' });
        expect(betweenFilesGate({ ...page, status: 'ready' }, between).inject).toBe(false);
        expect(betweenFilesGate(page, null)).toEqual({ inject: false, reason: 'no model file of this attempt had finished' });
        expect(betweenFilesGate(page, { ...between, finished: 0 })).toEqual({ inject: false, reason: 'no model file of this attempt had finished' });
        for (const held of ['none', 'unseen', 'finished', 'failed'] as const) {
            expect(betweenFilesGate(page, { ...between, held }))
                .toEqual({ inject: false, reason: 'no next model file of this attempt was held at the start of its request' });
        }
    });
    it('the run 43740031821 shape is refused (model `ready` while RECORDING), and every other published state', () => {
        expect(betweenFilesGate({ pct: null, status: 'ready', runtimeState: 'RECORDING' }, between))
            .toEqual({ inject: false, reason: expect.stringMatching(/runtime state was RECORDING, not ENGINE_INITIALIZING/) });
        for (const runtimeState of ['IDLE', 'INITIATING', 'DOWNLOAD_REQUIRED', 'READY', 'STOPPING', 'FAILED', 'FAILED_VISIBLE', 'TERMINATED', 'DOWNLOADING', null]) {
            expect(betweenFilesGate({ ...page, runtimeState }, between).inject).toBe(false);
        }
        expect(betweenFilesGate({ pct: 40, status: 'loading' }, between).inject).toBe(false); // no runtime read: never assumed
    });
});

describe('J7.c option B — ModelTransferTracker: this attempt\'s model requests, from the network', () => {
    it('only this attempt\'s model requests count; finished files are counted once; failures count only under the fault', () => {
        const t = new ModelTransferTracker<object>();
        const before = {}; t.onRequest(before, 'https://x.test/models/whisper-base.en/a.onnx'); t.onFinished(before);
        expect(t.snapshot()).toEqual({ finished: 0, failedUnderFault: 0 }); // before the press: not this attempt
        expect(t.stateOf(before)).toBe('none');
        t.startAttempt();
        const a = {}; const b = {}; const c = {}; const other = {};
        t.onRequest(a, 'https://x.test/models/whisper-base.en/config.json');
        t.onRequest(other, 'https://x.test/api/thing'); t.onFinished(other);
        expect(t.stateOf(a)).toBe('pending');
        expect(t.stateOf(other)).toBe('none');
        expect(t.stateOf(null)).toBe('none');
        expect(t.snapshot().finished).toBe(0);
        t.onFinished(a);
        expect(t.stateOf(a)).toBe('finished');
        expect(t.snapshot()).toEqual({ finished: 1, failedUnderFault: 0 });
        t.onFinished(a); // a repeated event never counts twice
        expect(t.snapshot().finished).toBe(1);
        t.onRequest(b, 'https://x.test/models/whisper-base.en/onnx/encoder_model.onnx'); t.onFailed(b);
        expect(t.stateOf(b)).toBe('failed');
        expect(t.snapshot()).toEqual({ finished: 1, failedUnderFault: 0 }); // failed before the fault: not the fault's
        t.onRequest(c, 'https://x.test/models/whisper-base.en/onnx/decoder_model_merged.onnx');
        t.armFault(); t.onFailed(c); t.onFailed(c);
        expect(t.snapshot()).toEqual({ finished: 1, failedUnderFault: 1 });
        t.disarm();
        const d = {}; t.onRequest(d, 'https://x.test/models/whisper-base.en/d.onnx');
        expect(t.stateOf(d)).toBe('none'); // after the cause is removed: not this attempt's window
    });
});

describe('J7.c option B — BetweenFilesHold: the next model file, held at its start until released', () => {
    const sentBy = (sent: string[]) => (name: string) => async () => { sent.push(name); };
    it('lets everything through until one file of this attempt finished; then holds exactly one model request, unsent, until release', async () => {
        const sent: string[] = []; const go = sentBy(sent);
        const h = new BetweenFilesHold<object>();
        await h.onRoute({}, 'https://x.test/models/a.onnx', 3, go('before-press')); // before the press: never held
        h.startAttempt();
        await h.onRoute({}, 'https://x.test/models/config.json', 0, go('first')); // nothing finished yet
        await h.onRoute({}, 'https://x.test/api/thing', 1, go('api')); // not a model file
        expect(h.held()).toBeNull();
        const next = {};
        const handler = h.onRoute(next, 'https://x.test/models/onnx/encoder_model.onnx', 1, go('next'));
        expect(h.held()).toBe(next);
        await h.onRoute({}, 'https://x.test/models/onnx/decoder_model_merged.onnx', 1, go('later')); // only one is ever held
        expect(sent).toEqual(['before-press', 'first', 'api', 'later']);
        expect(await h.release()).toBe(true);
        await handler; // the route handler settles once the held request has been sent
        expect(sent).toEqual(['before-press', 'first', 'api', 'later', 'next']);
        expect(await h.release()).toBe(false); // sent once
        expect(h.held()).toBe(next); // still the request the gate judged
    });
    it('release with nothing held is false; releaseAll sends a held request and holds nothing more', async () => {
        const sent: string[] = []; const go = sentBy(sent);
        const idle = new BetweenFilesHold<object>();
        expect(await idle.release()).toBe(false);
        await idle.releaseAll();
        const h = new BetweenFilesHold<object>();
        h.startAttempt();
        const handler = h.onRoute({}, 'https://x.test/models/b.onnx', 1, go('held'));
        await h.releaseAll();
        await handler;
        expect(sent).toEqual(['held']);
        const late = new BetweenFilesHold<object>();
        late.startAttempt(); await late.releaseAll();
        await late.onRoute({}, 'https://x.test/models/c.onnx', 2, go('after-finalization')); // finalization closed the attempt
        expect(late.held()).toBeNull();
        expect(sent).toEqual(['held', 'after-finalization']);
    });
    it('a continue that throws (the page or route already gone) is reported as not sent, and the route handler still settles', async () => {
        const h = new BetweenFilesHold<object>();
        h.startAttempt();
        const handler = h.onRoute({}, 'https://x.test/models/b.onnx', 1, async () => { throw new Error('Target page, context or browser has been closed'); });
        expect(await h.release()).toBe(false);
        await expect(handler).resolves.toBeUndefined();
    });
});

describe('J7.c option B — a finish reported after the next request is routed (CI run 47445905649)', () => {
    const CONFIG = 'https://x.test/models/whisper-base.en/config.json';
    const ENCODER = 'https://x.test/models/whisper-base.en/onnx/encoder_model_quantized.onnx';
    const clockFor = () => {
        let t = 0;
        return { now: () => t, sleep: async (ms: number) => { t += ms; await Promise.resolve(); }, advance: (ms: number) => { t += ms; } };
    };
    it('the CI failure, replayed: config.json answered, its finish lags the next route; the next file is now held, not let through', async () => {
        const run = async (withLateFinishRead: boolean) => {
            const t = new ModelTransferTracker<object>(); const h = new BetweenFilesHold<object>(); const clock = clockFor();
            const sent: string[] = [];
            t.startAttempt(); h.startAttempt();
            const config = {}; t.onRequest(config, CONFIG);
            await h.onRoute(config, CONFIG, 0, async () => { sent.push('config'); });
            t.onResponse(config); // the page has its headers and reads its body; the FINISH event has not reached the test yet
            const encoder = {}; t.onRequest(encoder, ENCODER);
            const finished = withLateFinishRead
                ? () => t.finishedForNext(encoder, { boundMs: 2_000, pollMs: 20, sleep: async (ms) => { await clock.sleep(ms); t.onFinished(config); }, now: clock.now })
                : t.snapshot().finished; // the old read: a number taken at route time
            const handler = h.onRoute(encoder, ENCODER, finished, async () => { sent.push('encoder'); });
            await new Promise((resolve) => setTimeout(resolve, 0)); // let the route handler decide
            const held = h.held();
            t.onFinished(config);
            await h.releaseAll(); await handler;
            return { held, sent };
        };
        const before = await run(false);
        expect(before.held).toBeNull(); // the defect: nothing held, the download ran on untouched
        expect(before.sent).toEqual(['config', 'encoder']);
        const after = await run(true);
        expect(after.held).not.toBeNull(); // the fix: held once config.json's finish is reported
        expect(after.sent).toEqual(['config', 'encoder']); // and still only ever continued, never dropped
    });
    it('files the page asks for together are never held against each other: an earlier file still unanswered never counts', async () => {
        const t = new ModelTransferTracker<object>(); const clock = clockFor();
        t.startAttempt();
        const tokenizer = {}; const config = {};
        t.onRequest(tokenizer, 'https://x.test/models/whisper-base.en/tokenizer.json'); t.onRequest(config, CONFIG);
        const waited = t.finishedForNext(config, { boundMs: 2_000, pollMs: 20, sleep: clock.sleep, now: clock.now });
        t.onResponse(tokenizer); t.onFinished(tokenizer); // tokenizer.json answers and finishes AFTER config.json was routed
        expect(await waited).toBe(0);
        expect(clock.now()).toBe(0); // and it never waited: nothing had answered when config.json was routed
    });
    it('an answered file that fails, or never reports within the bound, counts for nothing; one already counted answers at once', async () => {
        const failing = new ModelTransferTracker<object>(); const c1 = clockFor();
        failing.startAttempt();
        const a = {}; const next = {};
        failing.onRequest(a, CONFIG); failing.onResponse(a); failing.onRequest(next, ENCODER);
        const failed = failing.finishedForNext(next, { boundMs: 2_000, pollMs: 20, sleep: async (ms) => { await c1.sleep(ms); failing.onFailed(a); }, now: c1.now });
        expect(await failed).toBe(0);
        expect(c1.now()).toBe(20); // decided as soon as the answered file ended

        const silent = new ModelTransferTracker<object>(); const c2 = clockFor();
        silent.startAttempt();
        const b = {}; const next2 = {};
        silent.onRequest(b, CONFIG); silent.onResponse(b); silent.onRequest(next2, ENCODER);
        expect(await silent.finishedForNext(next2, { boundMs: 2_000, pollMs: 20, sleep: c2.sleep, now: c2.now })).toBe(0);
        expect(c2.now()).toBe(2_000); // bounded: never longer than boundMs

        const counted = new ModelTransferTracker<object>(); const c3 = clockFor();
        counted.startAttempt();
        const c = {}; counted.onRequest(c, CONFIG); counted.onFinished(c);
        expect(await counted.finishedForNext({}, { boundMs: 2_000, pollMs: 20, sleep: c3.sleep, now: c3.now })).toBe(1);
        expect(c3.now()).toBe(0);
    });
    it('a response for a request this attempt never started is ignored; the finished count is asked only for a request that could be held', async () => {
        const t = new ModelTransferTracker<object>(); const clock = clockFor();
        const old = {}; t.onResponse(old); // before the press: not this attempt's
        t.startAttempt();
        const next = {}; t.onRequest(next, ENCODER);
        expect(await t.finishedForNext(next, { boundMs: 2_000, pollMs: 20, sleep: clock.sleep, now: clock.now })).toBe(0);
        const asked: string[] = []; const sent: string[] = [];
        const ask = (name: string) => async () => { asked.push(name); return 1; };
        const h = new BetweenFilesHold<object>();
        await h.onRoute({}, ENCODER, ask('before-press'), async () => { sent.push('before-press'); });
        h.startAttempt();
        await h.onRoute({}, 'https://x.test/api/thing', ask('api'), async () => { sent.push('api'); });
        const handler = h.onRoute({}, ENCODER, ask('candidate'), async () => { sent.push('candidate'); });
        await new Promise((resolve) => setTimeout(resolve, 0));
        await h.onRoute({}, CONFIG, ask('after-taken'), async () => { sent.push('after-taken'); });
        expect(asked).toEqual(['candidate']);
        expect(sent).toEqual(['before-press', 'api', 'after-taken']);
        await h.releaseAll(); await handler;
        expect(sent).toEqual(['before-press', 'api', 'after-taken', 'candidate']);
    });
});

describe('J7.c option B — with the REAL publisher: sequential files and stale progress (Sam, #1868 on 887a76f6)', () => {
    // The product's own aggregator, fed per-file events in the order transformers.js reports them.
    const pctAfter = (events: Parameters<ReturnType<typeof createProgressAggregator>>[0][]) => {
        const agg = createProgressAggregator(); let last: number | null = null;
        for (const e of events) { const v = agg(e); if (v !== null) last = Math.round(v); }
        return last;
    };
    const encoderDone = [{ file: 'encoder_model.onnx', loaded: 0, total: 100, status: 'progress' }, { file: 'encoder_model.onnx', loaded: 100, total: 100, status: 'done' }];
    it('between files the publisher shows 100 % (first file done, next not started): the gate injects from the network, not the percent', () => {
        const pct = pctAfter(encoderDone);
        expect(pct).toBe(100);
        const read = { pct, status: 'loading', runtimeState: 'ENGINE_INITIALIZING' };
        expect(betweenFilesGate(read, { finished: 1, failedUnderFault: 0, held: 'pending' })).toEqual({ inject: true });
        // The same 100 % with no file finished on the network, or nothing held, is refused.
        expect(betweenFilesGate(read, { finished: 0, failedUnderFault: 0, held: 'pending' }).inject).toBe(false);
        expect(betweenFilesGate(read, { finished: 1, failedUnderFault: 0, held: 'none' }).inject).toBe(false);
    });
    it('stale progress mid-file (40 %) with no file of this attempt finished: refused', () => {
        const pct = pctAfter([{ file: 'encoder_model.onnx', loaded: 0, total: 100, status: 'progress' }, { file: 'encoder_model.onnx', loaded: 40, total: 100, status: 'progress' }]);
        expect(pct).toBe(40);
        expect(betweenFilesGate({ pct, status: 'loading', runtimeState: 'ENGINE_INITIALIZING' }, { finished: 0, failedUnderFault: 0, held: 'none' }))
            .toEqual({ inject: false, reason: 'no model file of this attempt had finished' });
    });
});

describe('AHT-14 — attemptPhase: one attempt, from its complete PUBLISHED runtime log (Sam, #1868 HOLD on f62e94c3)', () => {
    const log = (...states: string[]) => ({ observed: true, states });
    it('a setup failure counts only when reached from THIS attempt\'s ENGINE_INITIALIZING with no READY before it', () => {
        expect(attemptPhase(log('IDLE', 'ENGINE_INITIALIZING'), 0)).toBe('in-setup');
        expect(attemptPhase(log('IDLE', 'ENGINE_INITIALIZING', 'FAILED'), 0)).toBe('setup-failed');
        expect(attemptPhase(log('IDLE', 'ENGINE_INITIALIZING', 'FAILED_VISIBLE'), 0)).toBe('setup-failed');
        expect(attemptPhase(log('IDLE', 'FAILED'), 0)).toBe('unattributed-failure'); // bare FAILED: never a setup failure
        // A previous attempt's ENGINE_INITIALIZING (before the press index) never binds this attempt's FAILED.
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'FAILED', 'IDLE', 'FAILED'), 2)).toBe('unattributed-failure');
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'READY', 'FAILED'), 0)).toBe('left-setup'); // failed after ready: not setup
    });
    it('a recording anywhere in the attempt is `recorded`, whatever came after (the run 43740031821 shape)', () => {
        expect(attemptPhase(log('IDLE', 'ENGINE_INITIALIZING', 'READY', 'RECORDING', 'FAILED'), 0)).toBe('recorded');
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'STOPPING'), 0)).toBe('recorded');
        // Elon's isolated real-worker run (J7.c, 2026-11-22): after a visible setup failure the product tears down through
        // STOPPING with no RECORDING ever. That teardown is not a take: the attempt is still this setup's failure.
        expect(attemptPhase(log('INITIATING', 'INITIATING', 'IDLE', 'ENGINE_INITIALIZING', 'ENGINE_INITIALIZING', 'IDLE', 'ENGINE_INITIALIZING',
            'FAILED', 'FAILED', 'FAILED_VISIBLE', 'FAILED_VISIBLE', 'FAILED_VISIBLE', 'IDLE', 'STOPPING', 'TERMINATED', 'IDLE'), 0)).toBe('setup-failed');
        // A stop BEFORE the failure stays conservative (possibly a take), and any RECORDING is always recorded.
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'STOPPING', 'FAILED'), 0)).toBe('recorded');
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'FAILED', 'RECORDING', 'STOPPING'), 0)).toBe('recorded');
    });
    it('left setup without failing: READY, or IDLE / TERMINATED after it; nothing decisive is pre-setup', () => {
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'READY'), 0)).toBe('left-setup');
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'IDLE'), 0)).toBe('left-setup');
        expect(attemptPhase(log('ENGINE_INITIALIZING', 'TERMINATED'), 0)).toBe('left-setup');
        expect(attemptPhase(log('IDLE', 'INITIATING'), 0)).toBe('pre-setup');
    });
    it('unobserved: no log in this document, a replaced document, or an index beyond the log', () => {
        expect(attemptPhase(null, 0)).toBe('unobserved');
        expect(attemptPhase({ observed: false, states: ['ENGINE_INITIALIZING'] }, 0)).toBe('unobserved');
        expect(attemptPhase(log('ENGINE_INITIALIZING'), 2)).toBe('unobserved');
        expect(attemptPhase(log('ENGINE_INITIALIZING'), -1)).toBe('unobserved');
    });
});

/**
 * A scripted page: the published runtime log, this attempt's model files (finished, failed under the fault, the held next file),
 * the network, and hooks that change them at exact points of the controller's sequence (during `setOffline(true)`, when the
 * held file is sent, during `setOffline(false)`, or right after the n-th phase read).
 */
type Step = { states?: string[]; held?: BetweenFilesSnapshot['held']; finished?: number; failedUnderFault?: number };
const gateOk: ModelBytesRead = { pct: 100, status: 'loading', runtimeState: 'ENGINE_INITIALIZING' };
function scriptedIo(o: {
    states?: string[]; read?: ModelBytesRead | null; files?: Partial<BetweenFilesSnapshot>; onOffline?: Step; onRelease?: Step;
    onRestore?: Step; afterRead?: Record<number, Step>; offlineRejects?: boolean; restoreRejects?: boolean; releaseFails?: boolean;
    onlineAfterRestore?: boolean | null; observed?: boolean;
    /** J7.c :194: when set, the io also answers `phaseAcrossPendingStart` from the same log read plus this mic-control read. */
    control?: (read: number) => MicControlRead;
}) {
    const states = [...(o.states ?? ['IDLE', 'ENGINE_INITIALIZING'])];
    const files: BetweenFilesSnapshot = { finished: 1, failedUnderFault: 0, held: 'pending', ...o.files };
    const calls: string[] = [];
    let offline = false; let reads = 0; let clock = 0;
    const apply = (step?: Step) => {
        if (!step) return;
        states.push(...(step.states ?? []));
        if (step.held !== undefined) files.held = step.held;
        if (step.finished !== undefined) files.finished = step.finished;
        if (step.failedUnderFault !== undefined) files.failedUnderFault = step.failedUnderFault;
    };
    const io: OfflineFaultIo = {
        setOffline: async (on) => {
            calls.push(`setOffline(${on})`);
            if (on && o.offlineRejects) throw new Error('setOffline failed');
            if (!on && o.restoreRejects) throw new Error('restore failed');
            offline = on;
            apply(on ? o.onOffline : o.onRestore);
            return true;
        },
        phase: async () => {
            reads += 1; calls.push('phase');
            const p = attemptPhase({ observed: o.observed ?? true, states }, 0);
            apply(o.afterRead?.[reads]);
            return p;
        },
        ...(o.control ? { phaseAcrossPendingStart: async () => {
            reads += 1; calls.push('phase');
            const p = phaseAcrossPendingStart({ observed: o.observed ?? true, states }, 0, o.control!(reads));
            apply(o.afterRead?.[reads]);
            return p;
        } } : {}),
        files: () => { calls.push('files'); return { ...files }; },
        read: async () => { calls.push('read'); return o.read === undefined ? gateOk : o.read; },
        release: async () => {
            calls.push('release');
            if (o.releaseFails || files.held === 'none') return false;
            apply(o.onRelease);
            return true;
        },
        isOnline: async () => (offline ? false : (o.onlineAfterRestore === undefined ? true : o.onlineAfterRestore)),
        armFault: () => { calls.push('arm'); },
        disarmFault: () => { calls.push('disarm'); },
        sleep: async (ms) => { clock += ms; },
        now: () => clock,
    };
    return { io, calls, isOffline: () => offline };
}
const bound = { holdBoundMs: 1_000, boundMs: 1_000, pollMs: 50 };
const notExercised = (o: OfflineFaultOutcome) => offlineNotExercisedVerdict(o as Exclude<OfflineFaultOutcome, { kind: 'exercised' }>);
const neverOffline = (calls: string[]) => { expect(calls).not.toContain('setOffline(true)'); expect(calls).not.toContain('arm'); };

describe('J7.c :194 — a transient IDLE inside the same pending Start is not an exit (CI run 47516793819)', () => {
    const E = 'ENGINE_INITIALIZING';
    const pending: MicControlRead = { disabled: true, starting: true };
    const settled: MicControlRead = { disabled: false, starting: false };
    const log = (states: string[]) => ({ observed: true, states });

    it('the phase: IDLE after setup with the Start pending is in-setup; settled is left-setup; unreadable is start-unreadable', () => {
        expect(phaseAcrossPendingStart(log([E, 'IDLE']), 0, pending)).toBe('in-setup');
        expect(phaseAcrossPendingStart(log([E, 'IDLE']), 0, settled)).toBe('left-setup');
        expect(phaseAcrossPendingStart(log([E, 'IDLE']), 0, null)).toBe('start-unreadable');
        // Disabled for another reason (not "Starting…") is not the same pending Start.
        expect(phaseAcrossPendingStart(log([E, 'IDLE']), 0, { disabled: true, starting: false })).toBe('left-setup');
        // READY and TERMINATED stay immediate exits, whatever the control shows (an unreadable one included).
        expect(phaseAcrossPendingStart(log([E, 'READY']), 0, pending)).toBe('left-setup');
        expect(phaseAcrossPendingStart(log([E, 'READY']), 0, null)).toBe('left-setup');
        expect(phaseAcrossPendingStart(log([E, 'IDLE', E, 'READY', 'IDLE']), 0, pending)).toBe('left-setup');
        expect(phaseAcrossPendingStart(log([E, 'TERMINATED']), 0, pending)).toBe('left-setup');
        // Every other phase is attemptPhase unchanged: a transient IDLE can never make a failure, a recording or a setup.
        expect(phaseAcrossPendingStart(log(['IDLE']), 0, pending)).toBe('pre-setup');
        expect(phaseAcrossPendingStart(log([E, 'IDLE', E]), 0, null)).toBe('in-setup');
        expect(phaseAcrossPendingStart(log([E, 'FAILED']), 0, pending)).toBe('setup-failed');
        expect(phaseAcrossPendingStart({ observed: false, states: [E, 'IDLE'] }, 0, pending)).toBe('unobserved');
    });

    // Poll 1 lands in the blip (log [E, IDLE], control still "Starting…"); the log then returns to E and the next file is held.
    const blipThenHeld = (control: (read: number) => MicControlRead) => scriptedIo({
        states: [E, 'IDLE'], files: { held: 'none' }, control,
        afterRead: { 1: { states: [E] }, 2: { held: 'pending' } },
        onRelease: { held: 'failed', failedUnderFault: 1, states: ['FAILED'] },
    });

    it('REPRO (before): without the control read, the blip poll ends the run not-exercised (the CI signature)', async () => {
        const t = scriptedIo({ states: [E, 'IDLE'], files: { held: 'none' }, afterRead: { 1: { states: [E] }, 2: { held: 'pending' } } });
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toEqual({ kind: 'not-exercised', reason: 'the attempt was left-setup before any next model file was held', restored: true });
    });

    it('with the same Start pending through the blip, the run waits, gates and is exercised by the real failure', async () => {
        const t = blipThenHeld(() => pending);
        expect((await runBetweenFilesFault(t.io, bound)).outcome).toEqual({ kind: 'exercised', settled: true });
    });

    it('control: a genuine exit (IDLE that stays, Start settled) still ends the run not-exercised, never offline', async () => {
        const t = scriptedIo({ states: [E, 'IDLE'], files: { held: 'none' }, control: () => settled });
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toEqual({ kind: 'not-exercised', reason: 'the attempt was left-setup before any next model file was held', restored: true });
        neverOffline(t.calls);
    });

    it('control: READY ends the run at once even while the control still reads "Starting…"', async () => {
        const t = scriptedIo({ states: [E, 'READY'], files: { held: 'none' }, control: () => pending });
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toEqual({ kind: 'not-exercised', reason: 'the attempt was left-setup before any next model file was held', restored: true });
        neverOffline(t.calls);
    });

    it('an IDLE whose Start state is unreadable HOLDs (not exercised, never offline), never read as in setup', async () => {
        const t = scriptedIo({ states: [E, 'IDLE'], files: { held: 'none' }, control: () => null });
        const { outcome } = await runBetweenFilesFault(t.io, bound);
        expect(outcome).toEqual({ kind: 'not-exercised', reason: 'the attempt showed IDLE and its Start state was unreadable before any next model file was held', restored: true });
        expect(notExercised(outcome).status).toBe('HOLD');
        neverOffline(t.calls);
    });

    it('control: a transient IDLE alone cannot mark the fault exercised (no failure under the fault → not exercised)', async () => {
        // Under the fault the blip comes and goes with the Start pending, the held file finishes and nothing fails.
        const t = scriptedIo({ states: [E], control: () => pending, onRelease: { states: ['IDLE', E], held: 'finished' } });
        const { outcome } = await runBetweenFilesFault(t.io, bound);
        expect(outcome.kind).not.toBe('exercised');
        expect(outcome).toMatchObject({ kind: 'not-exercised', reason: expect.stringMatching(/downloaded although the browser was offline/) });
    });

    it('the existing deadline still bounds a Start that stays pending at IDLE (no file is ever held)', async () => {
        const t = scriptedIo({ states: [E, 'IDLE'], files: { held: 'none' }, control: () => pending });
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toEqual({ kind: 'not-exercised', reason: 'no model file of this attempt was requested after one had finished, within the bound', restored: true });
        neverOffline(t.calls);
    });

    it('control: a confirmed exit wins over a later IDLE while the control still looks pending (TERMINATED → IDLE)', () => {
        expect(phaseAcrossPendingStart(log([E, 'TERMINATED', 'IDLE']), 0, pending)).toBe('left-setup');
        expect(phaseAcrossPendingStart(log([E, 'IDLE', E, 'TERMINATED', 'IDLE']), 0, pending)).toBe('left-setup');
        // A new Start (INITIATING after this attempt's setup) is not the original Start's blip either.
        expect(phaseAcrossPendingStart(log([E, 'IDLE', 'INITIATING', 'IDLE']), 0, pending)).toBe('left-setup');
        expect(phaseAcrossPendingStart(log([E, 'TERMINATED', 'IDLE']), 0, null)).toBe('left-setup');
        // Before this attempt's setup the pre-Start states are not the window (the CI sequence still counts as the blip).
        expect(phaseAcrossPendingStart(log(['IDLE', 'INITIATING', 'INITIATING', 'IDLE', E, E, 'IDLE']), 0, pending)).toBe('in-setup');
    });

    it('control: TERMINATED → IDLE with the control still "Starting…" ends the run not exercised; the fault is never injected', async () => {
        const t = scriptedIo({ states: [E, 'TERMINATED', 'IDLE'], files: { held: 'none' }, control: () => pending });
        const { outcome } = await runBetweenFilesFault(t.io, bound);
        expect(outcome).toEqual({ kind: 'not-exercised', reason: 'the attempt was left-setup before any next model file was held', restored: true });
        neverOffline(t.calls);
        // The same exit arriving while the held file waits at the gate: the gate is not re-read into an injection.
        let gateReads = 0;
        const g = scriptedIo({ states: [E, 'TERMINATED', 'IDLE'], files: { held: 'pending' }, control: () => pending });
        const realRead = g.io.read;
        g.io.read = async () => { gateReads += 1; return gateReads === 1 ? { ...gateOk, runtimeState: 'IDLE' } : realRead(); };
        expect((await runBetweenFilesFault(g.io, bound)).outcome.kind).toBe('not-exercised');
        expect(gateReads).toBe(1);
        neverOffline(g.calls);
    });

    it('ONE snapshot: the log and the mic control come from a single browser read, tied to the armed attempt token', () => {
        const w = window as unknown as Record<string, unknown>;
        const states = [E, 'IDLE'];
        let flushed = 0;
        w.__rwtRuntimeStateLog__ = { token: 'tok-1', states, observer: { takeRecords: () => [] }, record: () => { flushed += 1; } };
        document.body.innerHTML = '<div data-testid="mic-card"><button data-testid="mic-start" aria-label="Starting…" disabled>Starting…</button></div>';
        try {
            const snap = readPendingStartSnapshot();
            expect(snap).toEqual({ token: 'tok-1', states: [E, 'IDLE'], control: { disabled: true, starting: true } });
            expect(flushed).toBe(1);
            states.push(E); // a later transition does not leak into a snapshot already taken
            expect(snap.states).toEqual([E, 'IDLE']);
            document.body.innerHTML = '';
            expect(readPendingStartSnapshot().control).toBeNull();
            delete w.__rwtRuntimeStateLog__;
            expect(readPendingStartSnapshot()).toEqual({ token: null, states: [], control: null });
        } finally { delete w.__rwtRuntimeStateLog__; document.body.innerHTML = ''; }
        // Both wirings read the pair with exactly one page.evaluate, never a separate log read and control read.
        for (const file of ['../live/helpers/rwtAdverseJourney.ts', '../e2e/j7c-real-worker-isolated.e2e.spec.ts']) {
            const src = readFileSync(path.resolve(here, file), 'utf8');
            const at = src.indexOf('phaseAcrossPendingStart: async () => {');
            expect(at).toBeGreaterThan(0);
            const body = src.slice(at, src.indexOf('},', at));
            expect(body.match(/page\.evaluate\(/g)).toHaveLength(1);
            expect(body).toContain('page.evaluate(readPendingStartSnapshot)');
        }
    });

    it('a gate read that landed in the blip is read again while the same Start is pending; a READY gate read is final', async () => {
        let gateReads = 0;
        const t = scriptedIo({ states: [E], control: () => pending, onRelease: { held: 'failed', failedUnderFault: 1, states: ['FAILED'] } });
        const realRead = t.io.read;
        t.io.read = async () => { gateReads += 1; return gateReads === 1 ? { ...gateOk, runtimeState: 'IDLE' } : realRead(); };
        // The log still shows [E, IDLE] at the first gate check, then returns to E.
        const scripted = t.io.phaseAcrossPendingStart!;
        const io2 = { ...t.io, phaseAcrossPendingStart: async () => (gateReads <= 1
            ? phaseAcrossPendingStart({ observed: true, states: [E, 'IDLE'] }, 0, pending) : scripted()) };
        expect((await runBetweenFilesFault(io2, bound)).outcome).toEqual({ kind: 'exercised', settled: true });
        expect(gateReads).toBe(2);
        const ready = scriptedIo({ states: [E], control: () => pending, read: { ...gateOk, runtimeState: 'READY' } });
        expect((await runBetweenFilesFault(ready.io, bound)).outcome)
            .toMatchObject({ kind: 'not-exercised', reason: 'the runtime state was READY, not ENGINE_INITIALIZING' });
    });
});

describe('J7.c option B — runBetweenFilesFault: deterministic interleavings', () => {
    it('exercised: waits for the next file to be held, gates, arms, goes offline, and only THEN sends the held file; left offline', async () => {
        const t = scriptedIo({ files: { held: 'none', finished: 0 }, afterRead: { 2: { held: 'pending', finished: 1 } },
            onRelease: { held: 'failed', failedUnderFault: 1, states: ['FAILED'] } });
        const run = await runBetweenFilesFault(t.io, bound);
        expect(run).toEqual({ outcome: { kind: 'exercised', settled: true }, gateRead: gateOk, gateFiles: { finished: 1, failedUnderFault: 0, held: 'pending' } });
        const arm = t.calls.indexOf('arm'); const off = t.calls.indexOf('setOffline(true)'); const send = t.calls.indexOf('release');
        expect(t.calls.indexOf('read')).toBeLessThan(arm);
        expect(arm).toBeLessThan(off);
        expect(off).toBeLessThan(send);
        expect(t.calls.filter((c) => c === 'release')).toHaveLength(1);
        expect(t.calls).not.toContain('setOffline(false)');
        expect(t.isOffline()).toBe(true);
    });
    it('no next file is held within the bound: never offline; not exercised; HOLD', async () => {
        const t = scriptedIo({ files: { held: 'none' } });
        const run = await runBetweenFilesFault(t.io, bound);
        expect(run.outcome).toEqual({ kind: 'not-exercised', reason: 'no model file of this attempt was requested after one had finished, within the bound', restored: true });
        expect(run.gateFiles).toBeNull();
        neverOffline(t.calls);
        expect(notExercised(run.outcome).status).toBe('HOLD');
    });
    it('a held request the network never showed as this attempt\'s (unseen) is waited on, never gated or taken offline', async () => {
        const t = scriptedIo({ files: { held: 'unseen' } });
        expect((await runBetweenFilesFault(t.io, bound)).outcome.kind).toBe('not-exercised');
        expect(t.calls).not.toContain('read');
        neverOffline(t.calls);
    });
    it('before any file is held: a recording, a lost log or an unattributed failure fails closed; a setup that ended is not exercised', async () => {
        const rec = scriptedIo({ files: { held: 'none' }, states: ['ENGINE_INITIALIZING', 'READY', 'RECORDING'] });
        expect((await runBetweenFilesFault(rec.io, bound)).outcome)
            .toMatchObject({ kind: 'fail-closed', reason: expect.stringMatching(/recorded before any next model file was held/) });
        neverOffline(rec.calls);
        expect((await runBetweenFilesFault(scriptedIo({ files: { held: 'none' }, observed: false }).io, bound)).outcome.kind).toBe('fail-closed');
        expect((await runBetweenFilesFault(scriptedIo({ files: { held: 'none' }, states: ['IDLE', 'FAILED'] }).io, bound)).outcome.kind).toBe('fail-closed');
        expect((await runBetweenFilesFault(scriptedIo({ files: { held: 'none' }, states: ['ENGINE_INITIALIZING', 'FAILED'] }).io, bound)).outcome)
            .toMatchObject({ kind: 'not-exercised', reason: expect.stringMatching(/setup-failed before any next model file was held/) });
        expect((await runBetweenFilesFault(scriptedIo({ files: { held: 'none' }, states: ['ENGINE_INITIALIZING', 'READY'] }).io, bound)).outcome.kind).toBe('not-exercised');
    });
    it('gate refused, for each reason: the held file is sent on, online; never offline; the gate inputs are returned', async () => {
        const cases: [Parameters<typeof scriptedIo>[0], string][] = [
            [{ read: null }, 'the page state was unreadable'],
            [{ read: { ...gateOk, runtimeState: 'RECORDING' } }, 'the runtime state was RECORDING, not ENGINE_INITIALIZING'],
            [{ read: { ...gateOk, pct: 0 } }, 'no model bytes were counted yet'],
            [{ files: { finished: 0 } }, 'no model file of this attempt had finished'],
            [{ files: { held: 'finished' } }, 'no next model file of this attempt was held at the start of its request'],
        ];
        for (const [setup, reason] of cases) {
            const t = scriptedIo(setup);
            const run = await runBetweenFilesFault(t.io, bound);
            expect(run.outcome).toEqual({ kind: 'not-exercised', reason, restored: true });
            expect(run.gateFiles).not.toBeNull();
            expect(t.calls).toContain('release');
            neverOffline(t.calls);
        }
    });
    it('the attempt log contradicts the gate (already recorded): fail closed, held file sent on, never offline', async () => {
        const t = scriptedIo({ states: ['ENGINE_INITIALIZING', 'READY', 'RECORDING'] });
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toMatchObject({ kind: 'fail-closed', reason: expect.stringMatching(/recorded before going offline/) });
        expect(t.calls).toContain('release');
        neverOffline(t.calls);
    });
    it('the held file DOWNLOADS although offline (no failure under the fault): restored at once, online proven → HOLD', async () => {
        const t = scriptedIo({ onRelease: { held: 'finished', finished: 2 } });
        const { outcome } = await runBetweenFilesFault(t.io, bound);
        expect(outcome).toMatchObject({ kind: 'not-exercised', restored: true, reason: expect.stringMatching(/downloaded although the browser was offline/) });
        expect(t.isOffline()).toBe(false);
        expect(notExercised(outcome).status).toBe('HOLD');
    });
    it('the log reaches the setup failure between the phase read and a finished held file: exercised, not a benign miss', async () => {
        // Phase reads: 1 at the gate, 2 in the first poll (then FAILED lands), 3 the re-read for the finished held file.
        const t = scriptedIo({ onRelease: { held: 'finished' }, afterRead: { 2: { states: ['FAILED'] } } });
        expect((await runBetweenFilesFault(t.io, bound)).outcome).toEqual({ kind: 'exercised', settled: true });
        expect(t.calls).not.toContain('setOffline(false)');
    });
    it('straight into a recording under the fault: restored, and FAIL closed', async () => {
        const t = scriptedIo({ onOffline: { states: ['READY', 'RECORDING'] } });
        const { outcome } = await runBetweenFilesFault(t.io, bound);
        expect(outcome).toMatchObject({ kind: 'fail-closed', restored: true, reason: expect.stringMatching(/recorded under the fault/) });
        expect(t.isOffline()).toBe(false);
        expect(notExercised(outcome).status).toBe('FAIL');
    });
    it('a benign miss whose recording starts while the network comes back: FAIL closed', async () => {
        const t = scriptedIo({ onRelease: { held: 'finished' }, onRestore: { states: ['READY', 'RECORDING'] } });
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toMatchObject({ kind: 'fail-closed', restored: true, reason: expect.stringMatching(/recorded when the network came back/) });
    });
    it('the engine became READY under the fault (no recording yet): restored with online proven → HOLD', async () => {
        expect((await runBetweenFilesFault(scriptedIo({ onOffline: { states: ['READY'] } }).io, bound)).outcome)
            .toMatchObject({ kind: 'not-exercised', restored: true });
    });
    it('restoration not proven (the page does not report itself online, or the restore rejects): FAIL closed', async () => {
        expect((await runBetweenFilesFault(scriptedIo({ onRelease: { held: 'finished' }, onlineAfterRestore: false }).io, bound)).outcome)
            .toMatchObject({ kind: 'fail-closed', restored: false });
        expect((await runBetweenFilesFault(scriptedIo({ onRelease: { held: 'finished' }, restoreRejects: true }).io, bound)).outcome)
            .toMatchObject({ kind: 'fail-closed', restored: false });
    });
    it('going offline fails: restored, then the held file is sent; not exercised when online is proven, FAIL closed otherwise', async () => {
        const t = scriptedIo({ offlineRejects: true });
        expect((await runBetweenFilesFault(t.io, bound)).outcome).toMatchObject({ kind: 'not-exercised', restored: true });
        expect(t.calls.indexOf('release')).toBeGreaterThan(t.calls.indexOf('setOffline(false)'));
        expect((await runBetweenFilesFault(scriptedIo({ offlineRejects: true, onlineAfterRestore: null }).io, bound)).outcome)
            .toMatchObject({ kind: 'fail-closed', restored: false });
    });
    it('the held file cannot be sent once offline: restored; not exercised with online proven', async () => {
        const t = scriptedIo({ releaseFails: true });
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toMatchObject({ kind: 'not-exercised', restored: true, reason: expect.stringMatching(/could not be sent/) });
        expect(t.isOffline()).toBe(false);
    });
    it('a failure not bound to this attempt, or a lost log, under the fault: restored and FAIL closed', async () => {
        const lost = scriptedIo({});
        lost.io.phase = (() => { let n = 0; return async () => (++n === 1 ? 'in-setup' : 'unobserved'); })();
        expect((await runBetweenFilesFault(lost.io, bound)).outcome)
            .toMatchObject({ kind: 'fail-closed', restored: true, reason: expect.stringMatching(/unobserved under the fault/) });
        const foreign = scriptedIo({});
        foreign.io.phase = (() => { let n = 0; return async () => (++n === 1 ? 'in-setup' : 'unattributed-failure'); })();
        expect((await runBetweenFilesFault(foreign.io, bound)).outcome).toMatchObject({ kind: 'fail-closed', restored: true });
    });
    it('the held file failed under the fault but the setup has not failed by the bound: exercised, unsettled; stays offline; polls', async () => {
        const t = scriptedIo({ onRelease: { held: 'failed', failedUnderFault: 1 } });
        expect((await runBetweenFilesFault(t.io, bound)).outcome).toEqual({ kind: 'exercised', settled: false });
        expect(t.calls.filter((c) => c === 'phase').length).toBe(1 + bound.boundMs / bound.pollMs + 1);
        expect(t.calls).not.toContain('setOffline(false)');
    });
    it('nothing failed under the fault by the bound (the held file still pending): restored → HOLD', async () => {
        const t = scriptedIo({});
        expect((await runBetweenFilesFault(t.io, bound)).outcome)
            .toMatchObject({ kind: 'not-exercised', restored: true, reason: expect.stringMatching(/no model request of this attempt failed under the fault within the bound/) });
    });
});

describe('AHT-14 callers: nothing that can write a take runs without the page proven online (Sam on 481ae722)', () => {
    it('the verdicts are FAIL and say nothing was stopped, saved or pressed', () => {
        expect(unprovenRestoreVerdict('stop-and-save')).toEqual({ status: 'FAIL', detail: expect.stringMatching(/not proven.*not stopped or saved/) });
        expect(unprovenRestoreVerdict('recovery-press')).toEqual({ status: 'FAIL', detail: expect.stringMatching(/not proven.*no recovery control was pressed/) });
    });
    it('caller 1: a not-exercised outcome with restored:false returns before settleColdTake (no Stop/save)', () => {
        const src = aj();
        const branch = src.slice(src.indexOf("if (offlineOutcome.kind !== 'exercised') {"), src.indexOf('const history = await modelStatuses(page);'));
        const guard = branch.indexOf('if (!offlineOutcome.restored) {');
        const verdict = branch.indexOf("unprovenRestoreVerdict('stop-and-save')", guard);
        const ret = branch.indexOf('return;', verdict);
        const settle = branch.indexOf('await settleColdTake(');
        for (const [a, b] of [[guard, verdict], [verdict, ret], [ret, settle]]) { expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); }
    });
    it('caller 2: after the exercised fault is removed, AHT-14 checks navigator.onLine and returns before any recovery press', () => {
        const src = aj();
        const restore = src.indexOf("else await context.setOffline(false);");
        const check = src.indexOf("if (variant === 'offline-mid-download' && (await page.evaluate(() => navigator.onLine).catch(() => null)) !== true) {", restore);
        const verdict = src.indexOf("unprovenRestoreVerdict('recovery-press')", check);
        const ret = src.indexOf('return;', verdict);
        const press = src.indexOf('const recovered = await saveRecoveredTake(page, variant, failure.status', ret);
        for (const [a, b] of [[restore, check], [check, verdict], [verdict, ret], [ret, press]]) { expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); }
    });
});

describe('AHT-14: no Retry without a proven fault (Sam on f326a7b0)', () => {
    it('verdict: HOLD when nothing recorded or the take was saved; FAIL when a recorded take is unsaved or the attempt unknown', () => {
        expect(faultUnprovenRecoveryVerdict({ recorded: false, savedId: null })).toEqual({ status: 'HOLD', detail: 'the download failure was not proven, so no recovery control was pressed' });
        expect(faultUnprovenRecoveryVerdict({ recorded: true, savedId: 's1' }).status).toBe('HOLD');
        expect(faultUnprovenRecoveryVerdict({ recorded: true, savedId: null }).status).toBe('FAIL');
        expect(faultUnprovenRecoveryVerdict({ recorded: null, savedId: null }).status).toBe('FAIL');
    });
    it('regression: an unproven failure row returns before saveRecoveredTake (no Retry press); only Stop through settleColdTake', () => {
        const src = aj();
        const online = src.indexOf("unprovenRestoreVerdict('recovery-press')");
        const guard = src.indexOf("if (variant === 'offline-mid-download' && failure.status !== 'PASS') {", online);
        const settle = src.indexOf('await settleColdTake(page, `adverse-${variant}-cold`, takes, pressIndex);', guard);
        const verdict = src.indexOf('faultUnprovenRecoveryVerdict(cold)', settle);
        const ret = src.indexOf('return;', verdict);
        const press = src.indexOf('const recovered = await saveRecoveredTake(page, variant, failure.status', ret);
        for (const [a, b] of [[online, guard], [guard, settle], [settle, verdict], [verdict, ret], [ret, press]]) { expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); }
        const branch = src.slice(guard, ret);
        expect(branch).not.toMatch(/mic-retry|saveRecoveredTake|pressRecovery/);
    });
});

describe('AHT-14 — the cold take is judged from the attempt, never "nothing to recover" when it recorded', () => {
    it('recorded and saved: HOLD (Retry not judged); recorded but unsaved: FAIL; unknown: FAIL; no recording: HOLD', () => {
        expect(coldTakeSettledVerdict({ recorded: true, savedId: 's1' }).status).toBe('HOLD');
        const unsaved = coldTakeSettledVerdict({ recorded: true, savedId: null });
        expect(unsaved).toEqual({ status: 'FAIL', detail: expect.stringMatching(/recorded but its save was not confirmed/) });
        expect(unsaved.detail).not.toMatch(/nothing to recover/);
        expect(coldTakeSettledVerdict({ recorded: null, savedId: null }).status).toBe('FAIL');
        expect(coldTakeSettledVerdict({ recorded: false, savedId: null })).toEqual({ status: 'HOLD', detail: expect.stringMatching(/shows no recording/) });
    });
    it('the journey: log index read before the press; the controller decides; the cold take reads the attempt, not the current state', () => {
        const src = aj();
        const index = src.indexOf('pressIndex = (await page.evaluate(readRuntimeStateLog)');
        const press = src.indexOf("await pressCaptureControl(page, ['mic-download'], { beforeClick: () => gate.confirm() });", index);
        const run = src.indexOf('const run = await runBetweenFilesFault({', press);
        const outcome = src.indexOf('const offlineOutcome = run.outcome;', run);
        for (const [a, b] of [[index, press], [press, run], [run, outcome]]) { expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); }
        expect(src).toContain('phase: () => attemptPhaseOf(page, pressIndex),');
        expect(src).toContain("context.on('request', (r) => transfer.onRequest(r, r.url()));");
        expect(src).toContain("context.on('requestfinished', (r) => transfer.onFinished(r));");
        expect(src).toContain("context.on('requestfailed', (r) => transfer.onFailed(r));");
        expect(src.indexOf('transfer.startAttempt();')).toBeLessThan(src.indexOf("await pressCaptureControl(page, ['mic-download'], { beforeClick: () => gate.confirm() });", src.indexOf('transfer.startAttempt();')));
        expect(src).toContain('isOnline: () => page.evaluate(() => navigator.onLine)');
        expect(src).toContain('await settleColdTake(page, `adverse-${variant}-cold`, takes, pressIndex);');
        const settle = src.slice(src.indexOf('async function settleColdTake('), src.indexOf('\n}\n', src.indexOf('async function settleColdTake(')));
        expect(settle).toContain('attemptPhaseOf(page, fromIndex)');
        expect(settle).not.toMatch(/'FAILED'\]\.includes/); // no current-state FAILED shortcut
        expect(settle).toContain('stopBenchmarkRecording(page, label, 180_000)');
        expect(settle).not.toMatch(/getByTestId\('mic-(start|download|retry)'\)/); // no Start press
        const branch = src.slice(src.indexOf("if (offlineOutcome.kind !== 'exercised') {"), src.indexOf('const history = await modelStatuses(page);'));
        expect(branch).toContain('return;');
        expect(branch).not.toContain('mic-retry');
        expect(branch).not.toContain('saveRecoveredTake');
        expect(src).toContain('await page.evaluate(armRuntimeStateLog, runtimeStateToken);');
    });
    it('no separate transfer wait remains: the controller waits for the held file; the page read stays one immediate read', () => {
        const src = aj();
        expect(src).not.toContain('waitForTransfer');
        expect(src).not.toContain("context.on('response'");
        const read = src.slice(src.indexOf('const readModelBytes = (page: Page)'), src.indexOf('}).catch(() => null);', src.indexOf('const readModelBytes = (page: Page)')));
        expect(read.length).toBeGreaterThan(0);
        expect(read).toContain("getAttribute('data-runtime-state')");
        expect(read).not.toMatch(/waitFor|setTimeout|while|for \(/);
        expect(src).toContain('{ holdBoundMs: NEXT_FILE_MS, boundMs: 300_000, pollMs: 50 }');
    });
});

describe('AHT-12: the stand-in labels stay truthful; J7.a runs no stand-in and records same-page recovery UNTESTED (2026-11-19)', () => {
    const src = readFileSync(AJ_PATH, 'utf8');
    const catalog = JSON.parse(readFileSync(path.resolve(here, '../../tools/cloud-test/config/assertion-catalog.json'), 'utf8')) as
        Record<string, unknown>;
    const findCase = (o: unknown): { minimumStarts?: number } | null => {
        if (!o || typeof o !== 'object') return null;
        const rec = o as Record<string, unknown>;
        if (rec['AHT-12'] && typeof rec['AHT-12'] === 'object') return rec['AHT-12'] as { minimumStarts?: number };
        for (const v of Object.values(rec)) { const f = findCase(v); if (f) return f; }
        return null;
    };
    it('the label says what the test does not prove', () => {
        expect(AHT12_STAND_IN_LABEL).toMatch(/fresh-browser stand-in/);
        expect(AHT12_STAND_IN_LABEL).toMatch(/does not prove Allow → Retry on the original denied page/);
        expect(AHT12_CATALOG_CASE_OPEN).toMatch(/separate requirement this test does not meet/);
    });
    it('J7.a writes no fresh-browser stand-in row; it recovers on the SAME page and records whether that was exercised (PO 2026-12-05)', () => {
        expect(src).not.toContain('AHT12_STAND_IN_LABEL');
        expect(src).not.toContain('standIn: true');
        expect(src).toContain('receipt.meta.samePageRecovery = samePageRecoveryState({ pressed: plan.press, acquisition, boundAfterPress });');
    });
    it('the catalog still asks three Starts for AHT-12 (not silently changed); J7.a is designed for the denied press plus one recovery press', () => {
        expect(findCase(catalog)?.minimumStarts).toBe(3);
        expect(src).toContain("const AHT12_START_PRESS_BUDGET: StartPressBudget = { total: 2,");
    });
});

describe('failed-J7.c reconnect settlement', () => {
    it('requires settlement once the cold press reaches offline injection, even if the verdict or blocked look is unproven', async () => {
        const source = aj();
        const fault = source.slice(source.indexOf('const run = await runBetweenFilesFault('), source.indexOf('const offlineOutcome = run.outcome;'));
        expect(fault).toMatch(/armFault: \(\) => \{\s*failedColdOwner = owner\.uid;/);
        expect(source.match(/failedColdOwner = owner\.uid;/g)).toHaveLength(1);
        const runner = readFileSync(path.resolve(here, '../live/helpers/rwtAdverseRecovery.ts'), 'utf8');
        expect(runner).toMatch(/io\.armFault\(\);\s*if \(!\(await io\.setOffline\(true\)/);
        const cleanup = vi.fn(async () => 'deleted');
        await expect(guardColdStartCleanup({ expectedOwner: ID, cleanupOwner: ID, observedZero: false,
            readZero: async () => null, cleanup })).rejects.toThrow('cold-start-settlement-not-proven');
        expect(cleanup).not.toHaveBeenCalled();
    });

    it('waits for existing abandonment, then requires a fresh owner-bound zero before deletion', async () => {
        let time = 0;
        const readZero = vi.fn<() => Promise<boolean | null>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
        await waitForColdStartDebtZero({ readZero, alive: () => true, now: () => time, sleep: async (ms) => { time += ms; } });
        expect(time).toBe(250);
        const cleanup = vi.fn(async () => 'deleted');
        await expect(guardColdStartCleanup({ expectedOwner: ID, cleanupOwner: ID, observedZero: true, readZero, cleanup })).resolves.toBe('deleted');
        expect(readZero).toHaveBeenLastCalledWith(ID);
        expect(cleanup).toHaveBeenCalledExactlyOnceWith();
        const source = aj();
        const restore = source.indexOf("steps.step('offline restore'");
        const settle = source.indexOf("steps.step('failed cold Start settlement'");
        const close = source.indexOf("steps.step('owned pages closed'");
        const remove = source.indexOf('() => guardColdStartCleanup(');
        expect(restore).toBeGreaterThanOrEqual(0);
        expect(settle).toBeGreaterThan(restore);
        expect(close).toBeGreaterThan(settle);
        expect(remove).toBeGreaterThan(close);
    });
    it('refuses an unreadable count, a timeout, and a late success after cancellation', async () => {
        let time = 0;
        const base = { now: () => time, sleep: async (ms: number) => { time += ms; }, budgetMs: 500 };
        const unknown = vi.fn(async () => null);
        await expect(waitForColdStartDebtZero({ ...base, readZero: unknown, alive: () => true })).rejects.toThrow('cold-start-settlement-not-proven');
        expect(unknown).toHaveBeenCalledTimes(1);
        await expect(waitForColdStartDebtZero({ ...base, readZero: async () => false, alive: () => true })).rejects.toThrow('cold-start-settlement-not-proven');
        expect(time).toBe(500);
        let alive = true;
        await expect(waitForColdStartDebtZero({ ...base, budgetMs: 1000, alive: () => alive,
            readZero: async () => { alive = false; return true; } })).rejects.toThrow('cold-start-settlement-not-proven');
    });
    it('never starts deletion when the final read resolves true after the proof deadline', async () => {
        vi.useFakeTimers();
        try {
            let allow!: (value: boolean) => void;
            const readZero = vi.fn(() => new Promise<boolean>((resolve) => { allow = resolve; }));
            const cleanup = vi.fn(async () => 'deleted');
            const guarded = guardColdStartCleanup({ expectedOwner: ID, cleanupOwner: ID, observedZero: true, readZero, cleanup });
            await Promise.all([
                expect(guarded).rejects.toThrow('cold-start-settlement-not-proven'),
                (async () => {
                    await vi.advanceTimersByTimeAsync(5_000);
                    allow(true);
                })(),
            ]);
            expect(cleanup).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
    it('never calls cleanup on missing proof, a different owner, or a nonzero final read', async () => {
        const cleanup = vi.fn(async () => 'deleted');
        const readZero = vi.fn(async () => false);
        const args = { expectedOwner: ID, cleanupOwner: ID, observedZero: true, readZero, cleanup };
        await expect(guardColdStartCleanup({ ...args, observedZero: false })).rejects.toThrow('cold-start-settlement-not-proven');
        await expect(guardColdStartCleanup({ ...args, cleanupOwner: 'other' })).rejects.toThrow('cold-start-settlement-not-proven');
        expect(readZero).not.toHaveBeenCalled();
        await expect(guardColdStartCleanup(args)).rejects.toThrow('cold-start-settlement-not-proven');
        expect(cleanup).not.toHaveBeenCalled();
        await expect(guardColdStartCleanup({ ...args, expectedOwner: null })).resolves.toBe('deleted');
        expect(readZero).toHaveBeenCalledExactlyOnceWith(ID);
    });
});

// Moved from tests/unit/rwtReviewNumbers.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtReviewNumbers.ts's helper contract runs this file, J7's recovery consumer (whose readNewTakeRows carries the M2 numbers).
describe('rwtReviewNumbers.ts (M2): the review numbers, through the J7 recovery consumer', () => {
    /** A minimal document: `[data-testid="…"]` lookups over a flat list, and the html element's attributes. */
    const doc = (els: Record<string, string[]>, html: Record<string, string> = {}) => ({
        documentElement: { getAttribute: (n: string) => html[n] ?? null },
        querySelectorAll: (sel: string) => (els[/^\[data-testid="(.+)"\]$/.exec(sel)?.[1] ?? ''] ?? []).map((t) => ({ textContent: t })),
    }) as unknown as Pick<Document, 'querySelectorAll' | 'documentElement'>;

    const ID = 'take-1';
    const CONFIRMED = { 'data-session-persisted': 'true', 'data-session-persisted-id': ID };
    /** The saved row of the PO's #8 take: 92 wpm, 49 s, four counted fillers and two discourse words. */
    const SAVED = { wpm: 91.6, duration: 49, filler_counts: { um: 3, uh: 1, ah: 1, you_know: 2, like: 2, so: 1 } };
    /** Today's correct review of it (ThisRunCard: Math.round(saved wpm), the four-key count; RunShape: formatTimer). */
    const RIGHT = { 'this-run-card-pace': ['92'], 'this-run-card-fillers': ['7'], 'run-shape-duration': ['00:49'] };
    const read = (over: Record<string, string[] | undefined> = {}, html = CONFIRMED): ReviewNumbersRead => {
        const els = Object.fromEntries(Object.entries({ ...RIGHT, ...over }).filter(([, v]) => v !== undefined)) as Record<string, string[]>;
        return readReviewNumbersInPage(doc(els, html));
    };

    describe('J1.a: the pace shown while speaking agrees with the saved pace, with no silent-microphone notice over speech', () => {
        const live = { midPace: 190, endPace: 194, silentNotice: false };
        it.each([
            ['agrees', live, 192, 'PASS'],
            ['a slower opening is still the same take', { ...live, midPace: 150 }, 192, 'PASS'],
            ['no pace yet part-way', { ...live, midPace: null }, 192, 'PASS'],
            ['the clock counted words not yet heard: 122 for a 192 speaker', { ...live, midPace: 122 }, 192, 'FAIL'],
            ['far too fast', { ...live, endPace: 300 }, 192, 'FAIL'],
            ['never shown', { ...live, endPace: null }, 192, 'FAIL'],
            ['said it heard nothing over speech', { ...live, silentNotice: true }, 192, 'FAIL'],
            ['page unread', null, 192, 'HOLD'],
            ['no saved pace', live, null, 'HOLD'],
        ] as const)('%s', (_label, shown, savedWpm, status) => expect(livePaceVerdict({ live: shown, savedWpm }).status).toBe(status));
        it('reads the number and the notice from the page, or neither', () => {
            const page = (texts: Record<string, string>) => ({ querySelector: (s: string) => {
                const id = /data-testid="([^"]+)"/.exec(s)![1];
                return id in texts ? { textContent: texts[id] } : null;
            } }) as unknown as Document;
            expect(liveReadInPage(page({}))).toEqual({ pace: null, silentNotice: false });
            expect(liveReadInPage(page({ 'this-run-pace': '128', 'mic-silent-notice': 'x' }))).toEqual({ pace: 128, silentNotice: true });
        });
    });

    describe('the review shows the saved pace, counted fillers and length (nightly audit Dec 24, M2)', () => {
        it('names the J7 row', () => {
            expect(REVIEW_NUMBERS_ROW_J7).toBe("the recovered take's review shows its saved pace, fillers and length");
        });
        it('expected values follow the product: round(wpm), the four-key count when > 0, formatTimer(duration)', () => {
            expect(expectedReviewNumbers(SAVED)).toEqual({ pace: '92', fillers: '7', duration: '00:49' });
            expect(formatTimerOf(605.9)).toBe('10:05');
            // Discourse-only or empty maps claim no count; a total-only or unknown-key map is refused whole.
            expect(expectedReviewNumbers({ wpm: 120, duration: 7, filler_counts: { like: 4 } }).fillers).toBeNull();
            expect(expectedReviewNumbers({ wpm: 120, duration: 7, filler_counts: {} }).fillers).toBeNull();
            expect(expectedReviewNumbers({ wpm: 120, duration: 7, filler_counts: { total: 4 } }).fillers).toBeNull();
            expect(expectedReviewNumbers({ wpm: 120, duration: 7, filler_counts: { um: 1, hmm: 2 } }).fillers).toBeNull();
            expect(expectedReviewNumbers({ wpm: null, duration: null, filler_counts: null })).toEqual({ pace: null, fillers: null, duration: null });
        });
        it("today's correct review PASSes", () => {
            expect(reviewNumbersVerdict({ read: read(), savedId: ID, saved: SAVED })).toEqual({ status: 'PASS', reason: 'review_numbers_equal_saved' });
            // No counted filler: no Fillers row is the right thing to show.
            expect(reviewNumbersVerdict({ read: read({ 'this-run-card-fillers': undefined }), savedId: ID, saved: { ...SAVED, filler_counts: { so: 2 } } }).status).toBe('PASS');
        });
        it("fail-before: the PO's #8 review (pace from the page timer, 81 vs saved 92) FAILs", () => {
            expect(reviewNumbersVerdict({ read: read({ 'this-run-card-pace': ['81'] }), savedId: ID, saved: SAVED })).toEqual({ status: 'FAIL', reason: 'pace_not_saved' });
        });
        it.each([
            ['the length from the page timer (0:47 vs saved 0:49)', { 'run-shape-duration': ['00:47'] }, SAVED, 'duration_not_saved'],
            ['the three-key count (you know dropped)', { 'this-run-card-fillers': ['5'] }, SAVED, 'fillers_not_saved'],
            ['discourse words counted as fillers', { 'this-run-card-fillers': ['10'] }, SAVED, 'fillers_not_saved'],
            ['the unrounded saved pace', { 'this-run-card-pace': ['91.6'] }, SAVED, 'pace_not_saved'],
            ['a count shown where none was saved', {}, { ...SAVED, filler_counts: { like: 3 } }, 'fillers_invented'],
            ['a pace shown where none was saved', {}, { ...SAVED, wpm: null }, 'pace_invented'],
            ['the saved count hidden', { 'this-run-card-fillers': undefined }, SAVED, 'fillers_missing'],
            ['the saved pace shown as "—"', { 'this-run-card-pace': undefined, 'this-run-card-pace-unavailable': ['—'] }, SAVED, 'pace_saved_value_hidden'],
            ['the length missing', { 'run-shape-duration': undefined }, SAVED, 'duration_missing'],
            ['two pace values on screen', { 'this-run-card-pace': ['92', '81'] }, SAVED, 'pace_not_saved'],
        ])('FAILs %s', (_n, over, saved, reason) => {
            expect(reviewNumbersVerdict({ read: read(over as Record<string, string[] | undefined>), savedId: ID, saved })).toEqual({ status: 'FAIL', reason });
        });
        it('HOLDs, never PASSes, without a confirmed save of this take or a saved row', () => {
            expect(reviewNumbersVerdict({ read: read({ 'this-run-card-pace': ['81'] }, {}), savedId: ID, saved: SAVED })).toEqual({ status: 'HOLD', reason: 'save_unconfirmed' });
            expect(reviewNumbersVerdict({ read: read({}, { 'data-session-persisted': 'true', 'data-session-persisted-id': 'other' }), savedId: ID, saved: SAVED }).reason).toBe('save_unconfirmed');
            expect(reviewNumbersVerdict({ read: null, savedId: ID, saved: SAVED }).reason).toBe('review_unread');
            expect(reviewNumbersVerdict({ read: read(), savedId: null, saved: SAVED }).reason).toBe('no_saved_take');
            expect(reviewNumbersVerdict({ read: read(), savedId: ID, saved: null }).reason).toBe('saved_unread');
            expect(reviewNumbersVerdict({ read: read(), savedId: ID, saved: { ...SAVED, duration: null } }).reason).toBe('saved_duration_unread');
        });
    });
});
