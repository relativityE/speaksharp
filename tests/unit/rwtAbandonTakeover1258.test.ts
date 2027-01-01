// @vitest-environment node
/**
 * #1258 R2 (row 16) — the leaving/returning and two-tab live spec's verdicts, each with the failing controls a real run
 * could produce, and the guards that keep the spec, the acceptance map and the product's copy in step.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BLOCKED_COPY, LEASE_BUSY_COPY, CLOSED_TAB_REPLACEMENT_HISTORY_ROW, closedTabReplacementHistoryVerdict, CLOSED_TAB_TAKE_ROW, LEASE_LIVENESS_MS, LEASE_RECOVERY_MARGIN_MS, type ReturnEntryFacts, CLOUD_STT_REQUEST, DISPLACED_COPY, LEAVE_PROMPT_COPY, SAME_BROWSER_TAB_COPY, STOP_FAILED_ALERT_COPY, type TabState,
    MUTED_MIC_ROW, mutedMicVerdict, setMicMutedInPage, toldAtOnceVerdict,
    CANCELLED_REPEAT_ROW, REPEAT_INTENT_KEY, cancelledRepeatVerdict, SILENT_START_ROW, SILENT_START_TEXT, endSilentMicInPage, silenceMicInPage, silentStartSeenInPage, silentStartVerdict,
    TWO_TAB_SUITE, RECOVERY_NOTICE_COPY, answerLeaveDialog, classifyRecoveryClaim, leavePromptVerdict, leftTakeSavedOnce, leftTakeSavedVerdict, newLeaveDialogs, newRowsSince, nextTakeOnlyItselfVerdict, priorTakeSaved, noCloudVerdict, recoveryNoticeVerdict, releasedVerdict, returnStartVerdict,
    secondTabBlockedVerdict, takeOverRowsVerdict, takeOverVerdict, leaseRefusalWindowVerdict, modelWorkBeforeRefusal, type LeaseRefusalWindow, type ObservationClose, pressPrivateStartForLease,
} from '../live/helpers/rwtAbandonTakeover';
import {
    type ClosedTabRecoveryFacts, type LateRetrySaveFacts, type NeverReturnFacts, type RecoveryCharge, type RecoveryRowFacts,
    COMPLETED_ONLY_FILTER, INTERRUPTED_METRIC_KEYS, INTERRUPTED_TAKE_STATUSES, LATE_RETRY_SAVE_ROW, NEVER_RETURN_ROW, RECOVERY_ROW_COLUMNS,
    closedTabNoticeCopy, closedTabNoticeExact, closedTabRecoveryVerdict, emptyClosedTabRecoveryFacts, isStorageWrite, lateRetrySaveVerdict,
    leftTakeIdOf, neverReturnVerdict, recoveryEnforcementOf, recoveryRowOf, recoveryRowsSince,
} from '../live/helpers/rwtAbandonTakeover';
import { SessionCreateBinding } from '../live/helpers/rwtRecoveryCapture';
import { MIC_NO_SOUND_YET } from '../../frontend/src/utils/micSilence';
import { closedTabSavedNotice } from '../../frontend/src/lib/closedTabSavedNotice';
import { interpretAcquireResult } from '../../frontend/src/services/recordingLeasePolicy';
import {
    ABANDON_CLOSE_TAB_SUITE, ABANDON_NAVIGATE_SUITE, finalizeReceipt, humanWorksheet, parseHumanWorksheet, receiptAcceptance,
    requiredAutomatedRows, requiredHumanObservations, type ReceiptRow,
} from '../live/helpers/rwtAcceptance';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const idle: TabState = { runtimeState: 'READY', recorderVisible: false, liveTracks: 0 };
const live: TabState = { runtimeState: 'RECORDING', recorderVisible: true, liveTracks: 1 };

describe('the independent review: a muted microphone, and a take ended by a refresh', () => {
    afterEach(() => vi.unstubAllGlobals());
    const good = { mutedTracks: 1, shownBefore: false, shownWhileMuted: true, clearedAfter: true };
    it.each([
        ['said while muted, gone once heard', good, 'PASS'],
        ['never said', { ...good, shownWhileMuted: false, clearedAfter: false }, 'FAIL'],
        ['said over ordinary speech', { ...good, shownBefore: true }, 'FAIL'],
        ['never cleared', { ...good, clearedAfter: false }, 'FAIL'],
        ['nothing was muted', { ...good, mutedTracks: 0 }, 'HOLD'],
    ] as const)('%s', (_label, facts, status) => expect(mutedMicVerdict(facts).status).toBe(status));

    it('mutes only the live microphone tracks, and gives them back', () => {
        const track = (readyState: string) => ({ readyState, enabled: true });
        const [on, ended] = [track('live'), track('ended')];
        vi.stubGlobal('window', { __rwtMicStreams__: [{ getAudioTracks: () => [on, ended] }] });
        expect(setMicMutedInPage(true)).toBe(1);
        expect([on.enabled, ended.enabled]).toEqual([false, true]);
        setMicMutedInPage(false);
        expect(on.enabled).toBe(true);
    });

    it('a page that says nothing after the take was cut off fails; J5.b carries the muted microphone as a required row', () => {
        expect([toldAtOnceVerdict(true).status, toldAtOnceVerdict(false).status]).toEqual(['PASS', 'FAIL']);
        expect(requiredAutomatedRows(ABANDON_NAVIGATE_SUITE)!.product).toContain(MUTED_MIC_ROW);
        expect(requiredAutomatedRows(ABANDON_CLOSE_TAB_SUITE)!.product).not.toContain(MUTED_MIC_ROW);
        for (const id of ['session-interrupted-checking', 'session-closed-tab-saved', 'session-recovery-actions']) expect(src('frontend/src/pages/SessionPage.tsx')).toContain(id);
        expect(src('frontend/src/components/session/SessionDuringState.tsx')).toContain('mic-silent-notice');
    });
});

describe('case 11 first activation waits for the cold/warm decision, never for a cold download', () => {
    afterEach(() => vi.unstubAllGlobals());
    function scheduledPage(states: Array<{ status: string | null; ready?: boolean; control?: string; disabled?: boolean; hidden?: boolean }>) {
        let index = 0;
        const clicks: string[] = [];
        const current = () => states[index];
        const control = () => ({
            disabled: current().disabled === true,
            getAttribute: (name: string) => name === 'aria-disabled' ? String(current().disabled === true) : null,
            getClientRects: () => current().hidden ? [] : [{}],
        });
        vi.stubGlobal('document', {
            documentElement: { getAttribute: (name: string) => name === 'data-model-status' ? current().status
                : name === 'data-stt-ready' ? String(current().ready === true) : null },
            querySelector: (selector: string) => selector === `[data-testid="${current().control}"]` ? control() : null,
        });
        vi.stubGlobal('getComputedStyle', () => ({ visibility: current().hidden ? 'hidden' : 'visible', display: current().hidden ? 'none' : 'block' }));
        const page = {
            evaluate: async (fn: () => unknown) => fn(),
            waitForFunction: vi.fn(async (fn: () => unknown, _arg: unknown, options: { timeout: number }) => {
                expect(options.timeout).toBe(30_000);
                for (; index < states.length; index++) {
                    const value = fn();
                    if (value) return { jsonValue: async () => value, dispose: vi.fn() };
                }
                index = states.length - 1;
                throw new Error('no actionable private control within the bound');
            }),
            getByTestId: (id: string) => ({ click: async () => {
                expect(id).toBe(current().control);
                expect(current().disabled).not.toBe(true);
                clicks.push(id);
            } }),
        };
        // Model readiness cannot happen on a cold device before its consent/Start press. This is the existing
        // waitForPrivateEngineReady predicate; a readiness wait here reproduces the pre-press timeout deterministically.
        const waitReady = vi.fn(async () => {
            index = states.length - 1;
            if (current().status !== 'ready' && !current().ready) throw new Error('cold model cannot become ready before Start');
        });
        return { page: page as never, waitReady, clicks };
    }
    // The live caller's press is pressCaptureControl (its own tests are in benchmarkHarnessControls.test.ts); here, a press that
    // reads back then clicks the decided control through the fake page, recording what it was asked to press.
    const pressed: string[] = [];
    const press = async (p: never, control: 'mic-download' | 'mic-start', beforeClick: () => Promise<void>) => {
        pressed.push(control);
        await beforeClick();
        await (p as unknown as { getByTestId: (id: string) => { click: () => Promise<void> } }).getByTestId(control).click();
    };
    const none = async () => undefined;
    afterEach(() => { pressed.length = 0; });
    it.each([null, 'idle'])('mode resolves before availability: %s then download-required still presses cold once', async (status) => {
        const s = scheduledPage([{ status, control: 'mic-start' }, { status: 'download-required', control: 'mic-download' }]);
        expect(await pressPrivateStartForLease(s.page, s.waitReady, none, press)).toBe(true);
        expect(s.clicks).toEqual(['mic-download']);
        expect(s.waitReady).not.toHaveBeenCalled();
    });
    it('a settled cold control does not wait for engine readiness', async () => {
        const s = scheduledPage([{ status: 'download-required', control: 'mic-download' }]);
        expect(await pressPrivateStartForLease(s.page, s.waitReady, none, press)).toBe(true);
        expect(s.clicks).toEqual(['mic-download']); expect(s.waitReady).not.toHaveBeenCalled();
    });
    it('warm readiness still checks the engine then presses Start once', async () => {
        const s = scheduledPage([{ status: 'loading', control: 'mic-start', disabled: true }, { status: 'ready', control: 'mic-start' }]);
        expect(await pressPrivateStartForLease(s.page, s.waitReady, none, press)).toBe(false);
        expect(s.clicks).toEqual(['mic-start']);
        expect(s.waitReady).toHaveBeenCalledExactlyOnceWith(s.page, 30_000);
    });
    it.each([
        { status: null, control: 'mic-start' }, { status: 'idle', control: 'mic-start' },
        { status: 'error', control: 'mic-retry' }, { status: 'download-required', control: 'mic-download', disabled: true },
        { status: 'download-required', control: 'mic-download', hidden: true }, { status: 'ready', control: 'mic-start', disabled: true },
    ])('unresolved, failed, hidden or disabled state never starts: %j', async (state) => {
        const s = scheduledPage([state]);
        await expect(pressPrivateStartForLease(s.page, s.waitReady, none, press)).rejects.toThrow('no actionable private control within the bound');
        expect(s.clicks).toEqual([]); expect(pressed).toEqual([]); expect(s.waitReady).not.toHaveBeenCalled();
    });
    it('the live caller supplies both observation windows to the first-press callback before checking refusal', () => {
        const spec = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const press = spec.indexOf('const coldB = await pressPrivateStartForLease(deviceB, waitForPrivateEngineReady, async () => {');
        expect(press).toBeGreaterThan(-1);
        expect(spec.indexOf('openedB = await deviceB.evaluate(openObservationWindow')).toBeGreaterThan(press);
        expect(press).toBeLessThan(spec.indexOf('const refusalShownB = deviceB.getByText(BLOCKED_COPY)'));
    });
    it('opens observation after delayed availability settles, before the single actual cold press', async () => {
        const s = scheduledPage([{ status: 'idle', control: 'mic-start' }, { status: 'download-required', control: 'mic-download' }]);
        const open = vi.fn(async () => {
            expect(document.documentElement.getAttribute('data-model-status')).toBe('download-required');
            expect(s.clicks).toEqual([]);
        });
        await pressPrivateStartForLease(s.page, s.waitReady, open, press);
        expect(open).toHaveBeenCalledOnce(); expect(s.clicks).toEqual(['mic-download']);
    });
    it('#1835 (Sam, #1916): the caller\'s readback goes INTO the press of the decided control, never before it', async () => {
        const s = scheduledPage([{ status: 'download-required', control: 'mic-download' }]);
        const order: string[] = [];
        const readback = vi.fn(async () => { order.push(`readback:${s.clicks.length}`); });
        const spy = vi.fn(async (p: never, control: 'mic-download' | 'mic-start', beforeClick: () => Promise<void>) => {
            order.push(`press:${control}`);
            expect(readback, 'nothing is read back before the press is entered').not.toHaveBeenCalled();
            await press(p, control, beforeClick);
        });
        expect(await pressPrivateStartForLease(s.page, s.waitReady, readback, spy)).toBe(true);
        expect(spy).toHaveBeenCalledExactlyOnceWith(s.page, 'mic-download', readback);
        expect(order).toEqual(['press:mic-download', 'readback:0']);
        expect(s.clicks).toEqual(['mic-download']);
    });
    it('#1835: a slow readback that succeeds presses once; a slow refusal presses nothing and is the caller\'s own error', async () => {
        vi.useFakeTimers();
        try {
            const ok = scheduledPage([{ status: 'ready', control: 'mic-start' }]);
            const slowOk = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 45_000)));
            const done = pressPrivateStartForLease(ok.page, ok.waitReady, slowOk, press);
            await vi.advanceTimersByTimeAsync(45_000);
            expect(await done).toBe(false);
            expect(ok.clicks).toEqual(['mic-start']);
            const refused = scheduledPage([{ status: 'download-required', control: 'mic-download' }]);
            const hold = new Error('HOLD practice consent: the saved choice changed');
            const slowNo = vi.fn(() => new Promise<void>((_, reject) => setTimeout(() => reject(hold), 45_000)));
            const failed = pressPrivateStartForLease(refused.page, refused.waitReady, slowNo, press).then(() => null, (error: unknown) => error);
            await vi.advanceTimersByTimeAsync(45_000);
            expect(await failed).toBe(hold);
            expect(refused.clicks).toEqual([]);
        } finally { vi.useRealTimers(); }
    });
    it('#1835: the live caller presses through pressCaptureControl, with the consent readback LAST in its hook', () => {
        const spec = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const at = spec.indexOf('const coldB = await pressPrivateStartForLease(deviceB, waitForPrivateEngineReady, async () => {');
        const call = spec.slice(at, spec.indexOf('.then(() => undefined));', at) + 25);
        expect(call).toContain("}, (p, control, beforeClick) => pressCaptureControl(p, [control], { beforeClick, waitMs: 30_000, clickTimeoutMs: 30_000 }).then(() => undefined));");
        const confirm = call.indexOf('await requireGate(consentGate).confirm();');
        expect(confirm).toBeGreaterThan(call.indexOf('openedB = await deviceB.evaluate(openObservationWindow'));
        expect(call.slice(confirm).match(/await /g)).toHaveLength(1);
        expect(call.split('confirm()').length - 1).toBe(1);
    });
});

describe('releasedVerdict — leaving ends the recording and the microphone', () => {
    it('nothing records and no track is live → PASS', () => { expect(releasedVerdict(idle, 'after leaving').status).toBe('PASS'); });
    it('a live track, a recorder, or a RECORDING state → FAIL', () => {
        expect(releasedVerdict({ ...idle, liveTracks: 1 }, 'x').detail).toMatch(/microphone track is still live/);
        expect(releasedVerdict({ ...idle, recorderVisible: true }, 'x').status).toBe('FAIL');
        expect(releasedVerdict({ ...idle, runtimeState: 'RECORDING' }, 'x').status).toBe('FAIL');
    });
});

describe('answerLeaveDialog — only the first exact leave confirm is ever accepted (Sam 6218709582)', () => {
    it('the first confirm with the product\'s exact copy → accept, counted once', () => {
        const seen = newLeaveDialogs();
        expect(answerLeaveDialog(seen, { type: 'confirm', message: LEAVE_PROMPT_COPY })).toBe('accept');
        expect(seen).toEqual({ prompts: 1, unexpectedDialogs: 0, stopFailedAlerts: 0 });
    });
    it.each([
        ['a confirm with other copy', { type: 'confirm', message: 'Discard this recording?' }],
        ['a prompt', { type: 'prompt', message: LEAVE_PROMPT_COPY }],
        ['a beforeunload', { type: 'beforeunload', message: '' }],
        ['an unrelated alert', { type: 'alert', message: 'Something else' }],
    ])('%s → dismissed, never accepted, and the verdict FAILs', (_label, d) => {
        const seen = newLeaveDialogs();
        expect(answerLeaveDialog(seen, d)).toBe('dismiss');
        expect(seen.unexpectedDialogs).toBe(1);
        expect(leavePromptVerdict({ ...seen, arrived: true }).status).toBe('FAIL');
    });
    it('a REPEATED exact confirm → dismissed and counted unexpected; the verdict FAILs even though the page arrived', () => {
        const seen = newLeaveDialogs();
        answerLeaveDialog(seen, { type: 'confirm', message: LEAVE_PROMPT_COPY });
        expect(answerLeaveDialog(seen, { type: 'confirm', message: LEAVE_PROMPT_COPY })).toBe('dismiss');
        expect(seen).toEqual({ prompts: 1, unexpectedDialogs: 1, stopFailedAlerts: 0 });
        expect(leavePromptVerdict({ ...seen, arrived: true }).status).toBe('FAIL');
    });
    it('the guard\'s stop-failure alert → dismissed and counted as a stop failure; the verdict FAILs', () => {
        const seen = newLeaveDialogs();
        answerLeaveDialog(seen, { type: 'confirm', message: LEAVE_PROMPT_COPY });
        expect(answerLeaveDialog(seen, { type: 'alert', message: STOP_FAILED_ALERT_COPY })).toBe('dismiss');
        expect(seen.stopFailedAlerts).toBe(1);
        const v = leavePromptVerdict({ ...seen, arrived: true });
        expect(v.status).toBe('FAIL');
        expect(v.detail).toMatch(/could not stop/);
    });
});

describe('leavePromptVerdict — navigate away answers the product\'s own leave prompt (#1258 run 38876623812)', () => {
    const asked = { prompts: 1, unexpectedDialogs: 0, stopFailedAlerts: 0, arrived: true };
    it('asked once in the product\'s words, nothing else, and the page arrived → PASS', () => {
        expect(leavePromptVerdict(asked).status).toBe('PASS');
    });
    it('no prompt, an unexpected dialog, a stop failure, or no arrival → FAIL status', () => {
        for (const o of [{ ...asked, prompts: 0 }, { ...asked, unexpectedDialogs: 1 }, { ...asked, stopFailedAlerts: 1 }, { ...asked, arrived: false }]) {
            expect({ o, status: leavePromptVerdict(o).status }).toEqual({ o, status: 'FAIL' });
        }
        expect(leavePromptVerdict({ ...asked, prompts: 0 }).detail).toMatch(/did not ask/);
        expect(leavePromptVerdict({ ...asked, arrived: false }).detail).toMatch(/did not reach/);
    });
});

describe('leftTakeSavedVerdict — navigate away\'s Leave must leave a saved row (Codex P1 r4296551953, Sam 6219377681)', () => {
    const baseline = [{ id: 'old', status: 'completed' }];
    const saved = (rows: { id: string; status: string | null }[]) => leftTakeSavedVerdict(leftTakeSavedOnce(baseline, rows));
    it('the left take holds a new completed row → PASS', () => {
        expect(saved([...baseline, { id: 'left', status: 'completed' }]).status).toBe('PASS');
    });
    it.each([
        ['absent', [...baseline]],
        ['still active', [...baseline, { id: 'left', status: 'active' }]],
        ['failed', [...baseline, { id: 'left', status: 'failed' }]],
        // Codex P1 r4297070691: a duplicate save is not "saved once", and neither is a second new row in any state.
        ['DUPLICATED (two completed)', [...baseline, { id: 'left', status: 'completed' }, { id: 'dup', status: 'completed' }]],
        ['completed plus a stray active', [...baseline, { id: 'left', status: 'completed' }, { id: 'stray', status: 'active' }]],
        ['completed plus a failed', [...baseline, { id: 'left', status: 'completed' }, { id: 'stray', status: 'failed' }]],
        ['only active and failed', [...baseline, { id: 'a', status: 'active' }, { id: 'f', status: 'failed' }]],
    ])('a prior row that is %s → FAIL', (_label, rows) => {
        expect(saved(rows).status).toBe('FAIL');
    });
    it('arrived + no notice + no saved row still FAILs: arrival and silence are not persistence', () => {
        const leave = leavePromptVerdict({ prompts: 1, unexpectedDialogs: 0, stopFailedAlerts: 0, arrived: true });
        const noNotice = recoveryNoticeVerdict({ shown: false, state: null, claimsSavedTranscript: false, claimsUnsavedTranscript: false, priorTakeSaved: false });
        const kept = saved(baseline);
        expect([leave.status, noNotice.status, kept.status]).toEqual(['PASS', 'PASS', 'FAIL']);
        const rows: ReceiptRow[] = [
            { step: 'leave prompt answered Leave', verdict: leave.status, detail: leave.detail },
            { step: 'recovery notice is truthful', verdict: noNotice.status, detail: noNotice.detail },
            { step: 'leaving saved the left take', verdict: kept.status, detail: kept.detail },
        ];
        expect(receiptAcceptance(rows).acceptance).toBe('FAIL');
    });
});

describe('persistence vs idempotency — grouped controls (Codex P1 r4297070691, Sam 6220514829)', () => {
    const baseline = [{ id: 'old', status: 'completed' }];
    const cases = {
        'one completed': { rows: [{ id: 'l', status: 'completed' }], anySaved: true, once: true },
        'two completed': { rows: [{ id: 'l', status: 'completed' }, { id: 'd', status: 'completed' }], anySaved: true, once: false },
        'mixed completed + active': { rows: [{ id: 'l', status: 'completed' }, { id: 'a', status: 'active' }], anySaved: true, once: false },
        'zero': { rows: [], anySaved: false, once: false },
        'only failed': { rows: [{ id: 'f', status: 'failed' }], anySaved: false, once: false },
    } as const;
    it.each(Object.entries(cases))('%s → persistence and the saved-once gate as expected', (_label, c) => {
        const atReturn = [...baseline, ...c.rows];
        expect(priorTakeSaved(baseline, atReturn)).toBe(c.anySaved);
        expect(leftTakeSavedVerdict(leftTakeSavedOnce(baseline, atReturn)).status).toBe(c.once ? 'PASS' : 'FAIL');
    });
    it('notice truth follows persistence, not idempotency: a truthful "saved" notice PASSes with two completed rows; a false one FAILs', () => {
        const two = [...baseline, ...cases['two completed'].rows];
        const saved = { shown: true, state: 'finalized_pending_save', claimsSavedTranscript: true, claimsUnsavedTranscript: false };
        expect(recoveryNoticeVerdict({ ...saved, priorTakeSaved: priorTakeSaved(baseline, two) }).status, 'truthful saved').toBe('PASS');
        const unsaved = { shown: true, state: 'active_interrupted', ...classifyRecoveryClaim(RECOVERY_NOTICE_COPY.interrupted) };
        expect(recoveryNoticeVerdict({ ...unsaved, priorTakeSaved: priorTakeSaved(baseline, two) }).status, 'false unsaved').toBe('FAIL');
        expect(recoveryNoticeVerdict({ ...saved, priorTakeSaved: priorTakeSaved(baseline, baseline) }).status, 'false saved').toBe('FAIL');
    });
    it('the SCENARIO fails on a duplicate even after a successful arrival and no recovery notice', () => {
        const two = [...baseline, ...cases['two completed'].rows];
        const leave = leavePromptVerdict({ prompts: 1, unexpectedDialogs: 0, stopFailedAlerts: 0, arrived: true });
        const noNotice = recoveryNoticeVerdict({ shown: false, state: null, claimsSavedTranscript: false, claimsUnsavedTranscript: false, priorTakeSaved: priorTakeSaved(baseline, two) });
        const kept = leftTakeSavedVerdict(leftTakeSavedOnce(baseline, two));
        expect([leave.status, noNotice.status, kept.status]).toEqual(['PASS', 'PASS', 'FAIL']);
        expect(receiptAcceptance([
            { step: 'leave prompt answered Leave', verdict: leave.status, detail: leave.detail },
            { step: 'recovery notice is truthful', verdict: noNotice.status, detail: noNotice.detail },
            { step: 'leaving saved the left take', verdict: kept.status, detail: kept.detail },
        ]).acceptance).toBe('FAIL');
    });
});

describe('acceptance map — the saved-row requirement is navigate-away only', () => {
    const SHA = 'c'.repeat(40);
    const canonical = (suite: string, drop?: string, fail?: string) => {
        const inv = requiredAutomatedRows(suite)!;
        const rows: ReceiptRow[] = [...inv.required, ...inv.product]
            .filter((step) => step !== drop)
            .map((step): ReceiptRow => (step === 'signup-stage telemetry received' || step === 'journey telemetry received'
                ? { step, verdict: 'HOLD', detail: 'pending' }
                : { step, verdict: step === fail ? 'FAIL' : 'PASS', detail: 'ok' }));
        // No journey readback is qualified for these suites (like pending Start): the receipt carries an empty one.
        return { suite, release: SHA, meta: { fixtureKind: 'synthetic', runScope: 'full-gate' }, rows, readback: { journeys: [], reportedJourneyIds: [], missingBindings: [] } };
    };
    const finalize = (r: ReturnType<typeof canonical>) =>
        finalizeReceipt(r, parseHumanWorksheet(humanWorksheet(r.suite, SHA, [], r.rows)), undefined);

    it('navigate away requires it; close-tab does not', () => {
        expect(requiredAutomatedRows(ABANDON_NAVIGATE_SUITE)!.product).toContain('leaving saved the left take');
        expect(requiredAutomatedRows(ABANDON_CLOSE_TAB_SUITE)!.product).not.toContain('leaving saved the left take');
        expect(requiredAutomatedRows(ABANDON_CLOSE_TAB_SUITE)!.product).not.toContain('leave prompt answered Leave');
    });
    it('J5.c: close-tab requires its own left-take row and the two separate checks; navigate away keeps its own', () => {
        for (const row of [CLOSED_TAB_TAKE_ROW, CLOSED_TAB_REPLACEMENT_HISTORY_ROW, LATE_RETRY_SAVE_ROW, NEVER_RETURN_ROW]) {
            expect(requiredAutomatedRows(ABANDON_CLOSE_TAB_SUITE)!.product).toContain(row);
            expect(requiredAutomatedRows(ABANDON_NAVIGATE_SUITE)!.product).not.toContain(row);
        }
    });
    it('J5.c (PO, Dec 8 05:57Z): a missing receipt for either separate check is HOLD, so the run is INCOMPLETE, never PASS', () => {
        for (const row of [LATE_RETRY_SAVE_ROW, NEVER_RETURN_ROW, CLOSED_TAB_TAKE_ROW, CLOSED_TAB_REPLACEMENT_HISTORY_ROW]) {
            const r = canonical(ABANDON_CLOSE_TAB_SUITE);
            const held = { ...r, rows: r.rows.map((x) => (x.step === row ? { ...x, verdict: 'HOLD' as const, detail: 'no receipt' } : x)) };
            expect({ row, acceptance: finalize(held).finalAcceptance }).toEqual({ row, acceptance: 'INCOMPLETE' });
            expect(finalize(canonical(ABANDON_CLOSE_TAB_SUITE, row)).status).toBe('binding_error');
            expect(finalize(canonical(ABANDON_CLOSE_TAB_SUITE, undefined, row)).finalAcceptance).toBe('FAIL');
        }
    });
    it('J5.c: close-tab — a MISSING left-take row never passes; a lost take (FAIL) fails the run; a HOLD is never PASS', () => {
        const missing = finalize(canonical(ABANDON_CLOSE_TAB_SUITE, CLOSED_TAB_TAKE_ROW));
        expect({ status: missing.status, pass: missing.finalAcceptance === 'PASS' }).toEqual({ status: 'binding_error', pass: false });
        expect(finalize(canonical(ABANDON_CLOSE_TAB_SUITE, undefined, CLOSED_TAB_TAKE_ROW)).finalAcceptance).toBe('FAIL');
    });
    it('complete receipts finalize PASS for both variants', () => {
        expect(finalize(canonical(ABANDON_NAVIGATE_SUITE))).toMatchObject({ status: 'final', finalAcceptance: 'PASS' });
        expect(finalize(canonical(ABANDON_CLOSE_TAB_SUITE))).toMatchObject({ status: 'final', finalAcceptance: 'PASS' });
    });
    it('navigate away: a MISSING saved-row row never passes; a FAILING one fails the run', () => {
        const missing = finalize(canonical(ABANDON_NAVIGATE_SUITE, 'leaving saved the left take'));
        expect({ status: missing.status, pass: missing.finalAcceptance === 'PASS' }).toEqual({ status: 'binding_error', pass: false });
        expect(finalize(canonical(ABANDON_NAVIGATE_SUITE, undefined, 'leaving saved the left take')).finalAcceptance).toBe('FAIL');
    });
});

describe('returnStartVerdict — J5.c: a truthful refusal is diagnostic; PASS needs a recording within the bound', () => {
    const admitted: ReturnEntryFacts = { first: 'admitted', occupiedCopyExact: null, recovery: 'none', final: 'admitted', firstAtMs: 4_000, finalAtMs: 4_000 };
    const waited: ReturnEntryFacts = { first: 'occupied', occupiedCopyExact: true, recovery: 'try_again', final: 'admitted', firstAtMs: 5_000, finalAtMs: 104_000 };
    it('records at once → PASS; refused truthfully, then the one press after the lease window records → PASS', () => {
        expect(returnStartVerdict({ entry: null, firstPressRecorded: true, refusal: 'none', boundedPressRecorded: null }).status).toBe('PASS');
        expect(returnStartVerdict({ entry: null, firstPressRecorded: false, refusal: 'lease', boundedPressRecorded: true }).status).toBe('PASS');
        expect(returnStartVerdict({ entry: admitted, firstPressRecorded: true, refusal: 'none', boundedPressRecorded: null }).status).toBe('PASS');
        expect(returnStartVerdict({ entry: waited, firstPressRecorded: false, refusal: 'lease', boundedPressRecorded: true }).detail)
            .toMatch(/admitted once the closed tab's slot cleared/);
    });
    it('FAILING CONTROL: a truthful refusal alone is never a pass — the bounded press must record', () => {
        expect(returnStartVerdict({ entry: null, firstPressRecorded: false, refusal: 'lease', boundedPressRecorded: false }).status).toBe('FAIL');
        expect(returnStartVerdict({ entry: null, firstPressRecorded: false, refusal: 'lease', boundedPressRecorded: null }).status).toBe('FAIL');
        expect(returnStartVerdict({ entry: waited, firstPressRecorded: false, refusal: 'same_browser_tab', boundedPressRecorded: false }).status).toBe('FAIL');
    });
    it('FAILING CONTROL: a refusal with no truthful reason → FAIL', () => {
        expect(returnStartVerdict({ entry: null, firstPressRecorded: false, refusal: 'none', boundedPressRecorded: null }).detail).toMatch(/no truthful reason/);
    });
    it('FAILING CONTROL: the closed tab\'s entry — untruthful occupied wording, a false tab lock, or no admission after the bound', () => {
        const recorded = { firstPressRecorded: true, refusal: 'none' as const, boundedPressRecorded: null };
        expect(returnStartVerdict({ entry: { ...waited, occupiedCopyExact: false }, ...recorded }).detail).toMatch(/truthful wait-and-retry wording/);
        expect(returnStartVerdict({ entry: { ...waited, first: 'same_browser_lock', occupiedCopyExact: null }, ...recorded }).status).toBe('FAIL');
        expect(returnStartVerdict({ entry: { ...waited, final: 'same_browser_lock' }, ...recorded }).status).toBe('FAIL');
        for (const final of ['occupied', 'unavailable', 'unknown'] as const) {
            expect(returnStartVerdict({ entry: { ...waited, final }, ...recorded }).detail).toMatch(/not admitted after waiting out the closed tab's slot/);
        }
    });
    it('the lease bound is the server\'s own 15 s liveness plus a margin', () => {
        expect(LEASE_LIVENESS_MS).toBe(15_000);
        expect(LEASE_RECOVERY_MARGIN_MS).toBeGreaterThan(0);
        expect(src('backend/supabase/migrations/20260923120000_one_active_engine_per_account_1476.sql')).toContain("heartbeat_at >= now() - interval '15 seconds'");
    });
});

describe('closedTabRecoveryVerdict — J5.c (PO, Dec 8 05:57Z): recovered once, as interrupted, never Completed', () => {
    const KEYS = [...INTERRUPTED_METRIC_KEYS].sort();
    const take = (over: Partial<RecoveryRowFacts> = {}): RecoveryRowFacts => ({
        id: 'left-take-id', status: 'active', statusReason: null, billedSeconds: 30, recoveredSeconds: 10, interruptedKeys: KEYS,
        hasTranscript: false, hasCheckpoint: false, ...over,
    });
    const next: RecoveryRowFacts = {
        id: 'next-take-id', status: 'completed', statusReason: null, billedSeconds: 60, recoveredSeconds: null, interruptedKeys: null,
        hasTranscript: true, hasCheckpoint: false,
    };
    const charge = (over: Partial<RecoveryCharge> = {}): RecoveryCharge => ({ takeBeats: 1, takeSeconds: 30, usageSeconds: 90, dailyUsageSeconds: 90, ...over });
    const replay = (over: Partial<NonNullable<ClosedTabRecoveryFacts['replay']>> = {}): ClosedTabRecoveryFacts['replay'] => ({
        rowsBefore: [take(), next], rowsAfter: [take(), next], chargeBefore: charge(), chargeAfter: charge(), noticeShown: false, ...over,
    });
    const facts = (over: Partial<ClosedTabRecoveryFacts> = {}): ClosedTabRecoveryFacts => ({
        leftTake: { state: 'observed', sessionId: 'left-take-id' }, enforcement: 'ON', checkpointBeforeLeave: true, atReturn: [take()], chargeAtReturn: charge(),
        notice: { shown: true, exactCopy: true }, replay: replay(), final: take(), completedOnlyIds: ['next-take-id'],
        history: { interruptedItems: 1, otherInterruptedItems: 0, savedItems: 0, itemControls: 0 }, coachingRequests: 0, storageWrites: 0, ...over,
    });

    it('ON, every receipt read and right → PASS, and only then launch evidence', () => {
        const v = closedTabRecoveryVerdict(facts());
        expect(v).toMatchObject({ status: 'PASS', evidence: { enforcement: 'ON', launchEvidence: true, historyInterrupted: 1, statusAtEnd: 'active' } });
        expect(v.evidence).toMatchObject({
            leftTakeBound: 'observed', sameTakeAtReturn: true, otherTakesAtReturn: 0, sameTakeOnReplay: true, sameTakeAtEnd: true,
            sameTakeInHistory: true, historyOtherInterrupted: 0,
        });
    });
    it('the take may end failed (OFF, displaced and recovered): History lists active and failed alike', () => {
        expect(INTERRUPTED_TAKE_STATUSES).toEqual(['active', 'failed']);
        const failed = take({ status: 'failed', statusReason: 'tab_closed_saved_from_checkpoint' });
        expect(closedTabRecoveryVerdict(facts({ final: failed, replay: replay({ rowsBefore: [failed, next], rowsAfter: [failed, next] }) })).status).toBe('PASS');
    });
    it('evidence is content-free: no id and no text', () => {
        const text = JSON.stringify(closedTabRecoveryVerdict(facts()));
        expect(text).not.toContain('left-take-id');
        expect(text).not.toContain('next-take-id');
    });
    it('OFF: a missing notice is accepted as diagnostic coverage only → HOLD, never PASS and never launch evidence', () => {
        const v = closedTabRecoveryVerdict(facts({ enforcement: 'OFF', notice: { shown: false, exactCopy: null } }));
        expect(v).toMatchObject({ status: 'HOLD', evidence: { enforcement: 'OFF', launchEvidence: false } });
        expect(v.detail).toMatch(/diagnostic only/);
        expect(closedTabRecoveryVerdict(facts({ enforcement: 'OFF' })).status).toBe('HOLD');
    });
    it('OFF: History must still identify the take as Interrupted → FAIL when it does not', () => {
        const v = closedTabRecoveryVerdict(facts({ enforcement: 'OFF', notice: { shown: false, exactCopy: null }, history: { interruptedItems: 0, otherInterruptedItems: 0, savedItems: 0, itemControls: 0 } }));
        expect(v.status).toBe('FAIL');
        expect(v.detail).toMatch(/not in History as Interrupted/);
    });
    it('FAILING CONTROL: ON without the notice → FAIL', () => {
        const v = closedTabRecoveryVerdict(facts({ notice: { shown: false, exactCopy: null } }));
        expect(v.status).toBe('FAIL');
        expect(v.detail).toMatch(/with enforcement ON the reopened page did not say/);
    });
    it('FAILING CONTROL: ON, the reopened page did not recover the take on return → FAIL', () => {
        const unrecovered = take({ recoveredSeconds: null, interruptedKeys: null, hasCheckpoint: true });
        expect(closedTabRecoveryVerdict(facts({ atReturn: [unrecovered] })).detail).toMatch(/did not recover the take/);
        expect(closedTabRecoveryVerdict(facts({ final: unrecovered })).detail).toMatch(/was not recovered/);
    });
    const failing: Array<[string, Partial<ClosedTabRecoveryFacts>, RegExp]> = [
        ['no checkpoint when it was left', { checkpointBeforeLeave: false }, /held no checkpoint/],
        ['no row: the take was lost', { atReturn: [] }, /was lost/],
        ['a second take beside the left one on return', { atReturn: [take(), take({ id: 'other-id' })] }, /a take other than the one left has a row on return/],
        ['the left take\'s creation contradicted itself', { leftTake: { state: 'contradiction', reason: 'one_session_two_leases' } }, /creation contradicted itself/],
        ['the replay sees another take in place of the left one', { replay: replay({ rowsBefore: [take({ id: 'take-b-id' }), next], rowsAfter: [take({ id: 'take-b-id' }), next] }) }, /no row of its own around the replay/],
        ['the end read is another take', { final: take({ id: 'take-b-id' }) }, /not the take that was left/],
        ['History shows another take as Interrupted', { history: { interruptedItems: 1, otherInterruptedItems: 1, savedItems: 0, itemControls: 0 } }, /other than the one left as Interrupted/],
        ['saved as Completed on return', { atReturn: [take({ status: 'completed' })] }, /saved as Completed/],
        ['a null status counts as Completed', { final: take({ status: null }) }, /saved as Completed/],
        ['saved as Completed at the end', { final: take({ status: 'completed' }) }, /saved as Completed/],
        ['a transcript kept', { final: take({ hasTranscript: true }) }, /kept a transcript/],
        ['more than a checkpoint\'s numbers', { final: take({ interruptedKeys: [...KEYS, 'transcript'] }) }, /more than a checkpoint/],
        ['recovered longer than billed', { atReturn: [take({ recoveredSeconds: 31 })] }, /more than the take was billed/],
        ['billed unknown', { final: take({ billedSeconds: null }) }, /more than the take was billed/],
        ['the row is gone at the end', { final: 'gone' }, /gone at the end/],
        ['a state History does not list', { final: take({ status: 'expired' }) }, /state History does not list/],
        ['billed again after it was left', { final: take({ billedSeconds: 60 }) }, /charged again/],
        ['in the completed-only reads', { completedOnlyIds: ['next-take-id', 'left-take-id'] }, /Progress, comparisons and export/],
        ['the replay added a row', { replay: replay({ rowsAfter: [take(), next, { ...next, id: 'dup-id' }] }) }, /added or removed a row/],
        ['the replay changed the take', { replay: replay({ rowsAfter: [take({ recoveredSeconds: 5 }), next] }) }, /changed a take/],
        ['the replay charged the account', { replay: replay({ chargeAfter: charge({ usageSeconds: 120 }) }) }, /charged the account/],
        ['the replay reported a second recovery', { replay: replay({ noticeShown: true }) }, /a second time/],
        ['billed again before the replay', { replay: replay({ chargeBefore: charge({ takeBeats: 2 }), chargeAfter: charge({ takeBeats: 2 }) }) }, /charged again/],
        ['not in History as Interrupted', { history: { interruptedItems: 0, otherInterruptedItems: 0, savedItems: 0, itemControls: 0 } }, /not in History as Interrupted/],
        ['in History as Interrupted twice', { history: { interruptedItems: 2, otherInterruptedItems: 0, savedItems: 0, itemControls: 0 } }, /more than once/],
        ['in History as a saved session', { history: { interruptedItems: 1, otherInterruptedItems: 0, savedItems: 1, itemControls: 0 } }, /as a saved session/],
        ['its History item offers a control', { history: { interruptedItems: 1, otherInterruptedItems: 0, savedItems: 0, itemControls: 1 } }, /Open, Compare or PDF/],
        ['coaching requested for it', { coachingRequests: 1 }, /coaching was requested/],
        ['audio uploaded', { storageWrites: 1 }, /audio left the page/],
        ['the notice says something else', { notice: { shown: true, exactCopy: false } }, /does not say what was recovered/],
    ];
    for (const [name, over, detail] of failing) {
        it(`FAILING CONTROL: ${name} → FAIL, with enforcement ON and OFF alike`, () => {
            for (const enforcement of ['ON', 'OFF'] as const) {
                const v = closedTabRecoveryVerdict(facts({ enforcement, ...over }));
                expect({ enforcement, status: v.status }).toEqual({ enforcement, status: 'FAIL' });
                expect(v.detail).toMatch(detail);
            }
        });
    }
    it('NEGATIVE CONTROL (Sam, Dec 8 07:04Z): take A held the checkpoint, take B is the only row on return → FAIL, never PASS', () => {
        // Every read sees only take B, and B on its own looks like a perfect recovery: one new row, recovered, in History once.
        const b = take({ id: 'take-b-id' });
        const onlyB: Partial<ClosedTabRecoveryFacts> = {
            atReturn: [b], final: b, replay: replay({ rowsBefore: [b, next], rowsAfter: [b, next] }),
            history: { interruptedItems: 0, otherInterruptedItems: 1, savedItems: 0, itemControls: 0 },
        };
        for (const enforcement of ['ON', 'OFF'] as const) {
            const v = closedTabRecoveryVerdict(facts({ enforcement, ...onlyB }));
            expect({ enforcement, status: v.status }).toEqual({ enforcement, status: 'FAIL' });
            for (const reason of [/has no row on return: it was lost/, /a take other than the one left has a row on return/,
                /no row of its own around the replay/, /not in History as Interrupted/, /other than the one left as Interrupted/]) {
                expect(v.detail).toMatch(reason);
            }
            expect(v.evidence).toMatchObject({ sameTakeAtReturn: false, otherTakesAtReturn: 1, sameTakeOnReplay: false, sameTakeAtEnd: false, sameTakeInHistory: false, launchEvidence: false });
            const text = JSON.stringify(v);
            for (const id of ['left-take-id', 'take-b-id', 'next-take-id']) expect(text, 'only match flags, never an id').not.toContain(id);
        }
        // The same reads with A's own id are the PASS above: the id, not the row count, decides.
        expect(closedTabRecoveryVerdict(facts()).status).toBe('PASS');
    });
    const unread: Array<[string, Partial<ClosedTabRecoveryFacts>]> = [
        ['which take was left (its creation not read)', { leftTake: null }],
        ['which take was left (its creation not bound)', { leftTake: { state: 'unavailable', reason: 'ambiguous_creations' } }],
        ['the enforcement', { enforcement: null }],
        ['the checkpoint before leaving', { checkpointBeforeLeave: null }],
        ['the rows on return', { atReturn: null }],
        ['the charge on return', { chargeAtReturn: null }],
        ['the notice', { notice: null }],
        ['the notice\'s wording', { notice: { shown: true, exactCopy: null } }],
        ['the replay', { replay: null }],
        ['the take at the end', { final: null }],
        ['the completed-only reads', { completedOnlyIds: null }],
        ['History', { history: null }],
        ['the coaching requests', { coachingRequests: null }],
        ['the storage writes', { storageWrites: null }],
        ['a replay before the take was recovered', { enforcement: 'OFF', notice: { shown: false, exactCopy: null }, replay: replay({ rowsBefore: [take({ recoveredSeconds: null, interruptedKeys: null }), next] }) }],
        ['OFF, not yet recovered at the end', { enforcement: 'OFF', notice: { shown: false, exactCopy: null }, atReturn: [take({ recoveredSeconds: null, interruptedKeys: null })], final: take({ recoveredSeconds: null, interruptedKeys: null }), replay: replay({ rowsBefore: [take({ recoveredSeconds: null, interruptedKeys: null }), next], rowsAfter: [take({ recoveredSeconds: null, interruptedKeys: null }), next] }) }],
    ];
    for (const [name, over] of unread) {
        it(`A MISSING RECEIPT is HOLD, never PASS: ${name}`, () => {
            const v = closedTabRecoveryVerdict(facts(over));
            expect(v.status).toBe('HOLD');
            expect(v.evidence.launchEvidence).toBe(false);
        });
    }
    it('nothing read at all → HOLD, never PASS', () => {
        expect(closedTabRecoveryVerdict(emptyClosedTabRecoveryFacts())).toMatchObject({ status: 'HOLD', evidence: { launchEvidence: false } });
    });
    it('a failure outranks a missing receipt', () => {
        expect(closedTabRecoveryVerdict(facts({ history: null, storageWrites: 1 })).status).toBe('FAIL');
    });
});

describe('J5.c recovery reads — content-free facts, the product\'s own filters and copy', () => {
    it('leftTakeIdOf: the left take is only ever the id its own Start\'s creation bound (Sam, Dec 8 07:04Z)', () => {
        expect(leftTakeIdOf({ leftTake: { state: 'observed', sessionId: 'a' } })).toBe('a');
        expect(leftTakeIdOf({ leftTake: { state: 'observed', sessionId: '' } })).toBeNull();
        expect(leftTakeIdOf({ leftTake: { state: 'unavailable', reason: 'ambiguous_creations' } })).toBeNull();
        expect(leftTakeIdOf({ leftTake: { state: 'contradiction', reason: 'one_session_two_leases' } })).toBeNull();
        expect(leftTakeIdOf({ leftTake: null })).toBeNull();
        // The live spec's binding is the same shape: an unarmed binding reads unavailable, never an id.
        const unbound = new SessionCreateBinding('https://example.invalid', () => 'owner');
        expect(leftTakeIdOf({ leftTake: unbound.binding('A') })).toBeNull();
    });
    it('recoveryRowOf keeps no text, only booleans, keys and seconds', () => {
        const row = recoveryRowOf({
            id: 'x', status: 'active', status_reason: null, duration: 30, transcript: 'private words',
            interrupted_metrics: { wpm: 120, duration_seconds: 10, total_words: 20, clarity_score: 90, filler_counts: {}, pause_metrics: {} },
            take_checkpoint: null,
        });
        expect(row).toEqual({
            id: 'x', status: 'active', statusReason: null, billedSeconds: 30, recoveredSeconds: 10, interruptedKeys: [...INTERRUPTED_METRIC_KEYS].sort(),
            hasTranscript: true, hasCheckpoint: false,
        });
        expect(JSON.stringify(row)).not.toContain('private words');
        expect(recoveryRowOf({ id: 'y', status: null, duration: null, transcript: null, interrupted_metrics: null, take_checkpoint: { duration_seconds: 5 } }))
            .toMatchObject({ status: null, billedSeconds: null, recoveredSeconds: null, interruptedKeys: null, hasTranscript: false, hasCheckpoint: true });
        expect(recoveryRowOf({ id: 'z', transcript: '' }).hasTranscript).toBe(false);
    });
    it('the row read names exactly the columns the facts come from', () => {
        expect(RECOVERY_ROW_COLUMNS.split(',')).toEqual(['id', 'status', 'status_reason', 'duration', 'transcript', 'interrupted_metrics', 'take_checkpoint']);
    });
    it('recoveryRowsSince keeps only the rows created since the baseline', () => {
        const rows = [recoveryRowOf({ id: 'a' }), recoveryRowOf({ id: 'b' })];
        expect(recoveryRowsSince([{ id: 'a', status: 'completed' }], rows).map((r) => r.id)).toEqual(['b']);
    });
    it('the interrupted numbers are exactly a checkpoint\'s (the migration\'s own key list)', () => {
        const migration = src('backend/supabase/migrations/20261208010000_closed_tab_take_checkpoint_j5c.sql');
        expect(migration).toContain(`v_keys constant text[] := ARRAY[${INTERRUPTED_METRIC_KEYS.map((k) => `'${k}'`).join(',')}];`);
    });
    it('the completed-only filter is the product\'s own, in every completed-only read (Progress, comparisons, export)', () => {
        const storage = src('frontend/src/lib/storage.ts');
        expect(storage.split(`.or('${COMPLETED_ONLY_FILTER}')`).length - 1).toBeGreaterThanOrEqual(3);
        expect(storage).toContain(".in('status', ['active', 'failed'])");
    });
    it('recoveryEnforcementOf: the reopened page\'s own open answers; mixed or none is never guessed', () => {
        expect(recoveryEnforcementOf(['STRICT_ENFORCED'])).toBe('ON');
        expect(recoveryEnforcementOf(['REFUSED', 'STRICT_ENFORCED'])).toBe('ON');
        expect(recoveryEnforcementOf(['OFF'])).toBe('OFF');
        expect(recoveryEnforcementOf(['UNVERIFIED', 'OFF'])).toBe('OFF');
        expect(recoveryEnforcementOf(['OFF', 'STRICT_ENFORCED'])).toBeNull();
        expect(recoveryEnforcementOf(['UNVERIFIED'])).toBeNull();
        expect(recoveryEnforcementOf([])).toBeNull();
    });
    it('the notice copy is the product\'s own, for one take, at each length', () => {
        for (const seconds of [5, 9.6, 30, 61, 600]) {
            expect(closedTabNoticeCopy(seconds)).toBe(closedTabSavedNotice({ count: 1, durationSeconds: seconds }));
            expect(closedTabNoticeExact(`  ${closedTabSavedNotice({ count: 1, durationSeconds: seconds })}\n`, seconds)).toBe(true);
        }
        expect(closedTabNoticeExact(closedTabSavedNotice({ count: 1, durationSeconds: 12 }), 30)).toBe(false);
        expect(closedTabNoticeExact(closedTabSavedNotice({ count: 2, durationSeconds: 30 }), 30)).toBe(false);
    });
    it('isStorageWrite counts uploads to Storage only', () => {
        expect(isStorageWrite('POST', 'https://p.supabase.co/storage/v1/object/audio/take.webm')).toBe(true);
        expect(isStorageWrite('put', 'https://p.supabase.co/storage/v1/object/audio/take.webm')).toBe(true);
        expect(isStorageWrite('GET', 'https://p.supabase.co/storage/v1/object/public/ops-health/ops-health.summary.json')).toBe(false);
        expect(isStorageWrite('POST', 'https://p.supabase.co/rest/v1/sessions')).toBe(false);
        expect(isStorageWrite('POST', 'not a url')).toBe(false);
    });
});

describe('J5.c separate checks — the late Retry Save and the never-return take, each on its own receipt', () => {
    const late = (over: Partial<LateRetrySaveFacts> = {}): LateRetrySaveFacts => ({
        enforcement: 'ON', checkpointKeptBeforeKeep: true, checkpointGoneAfterKeep: true, rowOtherwiseUnchanged: true, completedRows: 1,
        transcriptKept: true, recovered: false, historyInterruptedItems: 0, closedTabNoticeShown: false, chargeUnchanged: true, rowsAfterReplay: 1, ...over,
    });
    const never = (over: Partial<NeverReturnFacts> = {}): NeverReturnFacts => ({
        enforcement: 'ON', checkpointKeptBeforeKeep: true, checkpointGoneAfterKeep: true, onlyCheckpointChanged: true, recovered: false,
        transcript: false, completedRows: 0, chargeUnchanged: true, laterNoticeShown: false, laterHistoryInterruptedItems: 0, savingOffCheckpoints: 0, ...over,
    });
    it('no receipt → HOLD, never PASS', () => {
        expect(lateRetrySaveVerdict(null)).toMatchObject({ status: 'HOLD', evidence: { receipt: false } });
        expect(neverReturnVerdict(null)).toMatchObject({ status: 'HOLD', evidence: { receipt: false } });
    });
    it('a right receipt → PASS, with enforcement ON or OFF recorded', () => {
        for (const enforcement of ['ON', 'OFF'] as const) {
            expect(lateRetrySaveVerdict(late({ enforcement }))).toMatchObject({ status: 'PASS', evidence: { enforcement, receipt: true } });
            expect(neverReturnVerdict(never({ enforcement }))).toMatchObject({ status: 'PASS', evidence: { enforcement, receipt: true } });
        }
    });
    const lateFails: Array<[string, Partial<LateRetrySaveFacts>, RegExp]> = [
        ['purged before its keep', { checkpointKeptBeforeKeep: false }, /before its keep/],
        ['outlived its keep', { checkpointGoneAfterKeep: false }, /outlived its keep/],
        ['the job changed more', { rowOtherwiseUnchanged: false }, /more than the checkpoint/],
        ['not saved', { completedRows: 0 }, /0 completed rows/],
        ['saved twice', { completedRows: 2 }, /2 completed rows/],
        ['transcript lost', { transcriptKept: false }, /exact transcript/],
        ['still interrupted', { historyInterruptedItems: 1 }, /still shown as interrupted/],
        ['recovered after its own save', { recovered: true }, /still shown as interrupted/],
        ['closed-tab notice', { closedTabNoticeShown: true }, /closed-tab notice/],
        ['charged again', { chargeUnchanged: false }, /charged again/],
        ['a replayed save added a row', { rowsAfterReplay: 2 }, /added a row/],
    ];
    for (const [name, over, detail] of lateFails) {
        it(`late Retry Save FAILING CONTROL: ${name}`, () => {
            const v = lateRetrySaveVerdict(late(over));
            expect(v.status).toBe('FAIL');
            expect(v.detail).toMatch(detail);
        });
    }
    const neverFails: Array<[string, Partial<NeverReturnFacts>, RegExp]> = [
        ['purged before its keep', { checkpointKeptBeforeKeep: false }, /before its keep/],
        ['outlived its keep', { checkpointGoneAfterKeep: false }, /outlived its keep/],
        ['the job changed more', { onlyCheckpointChanged: false }, /more than the checkpoint/],
        ['recovered', { recovered: true }, /recovered after its keep/],
        ['a later notice', { laterNoticeShown: true }, /recovered after its keep/],
        ['a later History item', { laterHistoryInterruptedItems: 1 }, /recovered after its keep/],
        ['a transcript', { transcript: true }, /transcript/],
        ['saved', { completedRows: 1 }, /Completed/],
        ['charged again', { chargeUnchanged: false }, /charged again/],
        ['saving off wrote a checkpoint', { savingOffCheckpoints: 1 }, /saving off/],
    ];
    for (const [name, over, detail] of neverFails) {
        it(`never-return FAILING CONTROL: ${name}`, () => {
            const v = neverReturnVerdict(never(over));
            expect(v.status).toBe('FAIL');
            expect(v.detail).toMatch(detail);
        });
    }
});

describe('recoveryNoticeVerdict — the notice tells the truth about the left take, as the server holds it (Sam 6218709582)', () => {
    const notice = { shown: true, state: 'active_interrupted', claimsSavedTranscript: false, claimsUnsavedTranscript: false, priorTakeSaved: false };
    it('no notice, or a known state that claims nothing → PASS', () => {
        expect(recoveryNoticeVerdict({ ...notice, shown: false, state: null }).status).toBe('PASS');
        expect(recoveryNoticeVerdict(notice).status).toBe('PASS');
        expect(recoveryNoticeVerdict({ ...notice, state: 'finalized_pending_save' }).status).toBe('PASS');
    });
    it('TRUTHFUL: saved and says saved → PASS; unsaved and says unsaved → PASS', () => {
        expect(recoveryNoticeVerdict({ ...notice, claimsSavedTranscript: true, priorTakeSaved: true }).status).toBe('PASS');
        expect(recoveryNoticeVerdict({ ...notice, claimsUnsavedTranscript: true, priorTakeSaved: false }).status).toBe('PASS');
    });
    it('FALSELY SAVED: says saved, but the left take was not → FAIL', () => {
        const v = recoveryNoticeVerdict({ ...notice, claimsSavedTranscript: true, priorTakeSaved: false });
        expect(v.status).toBe('FAIL');
        expect(v.detail).toMatch(/claims a transcript was saved/);
    });
    it('FALSELY UNSAVED: says none was saved, but the left take was → FAIL', () => {
        const v = recoveryNoticeVerdict({ ...notice, claimsUnsavedTranscript: true, priorTakeSaved: true });
        expect(v.status).toBe('FAIL');
        expect(v.detail).toMatch(/says no transcript was saved/);
    });
    it('an unknown state → FAIL', () => {
        expect(recoveryNoticeVerdict({ ...notice, state: 'interrupted' }).status).toBe('FAIL');
    });
    it('CLASSIFIER: the interrupted wordings are unsaved claims; the finalized (unconfirmed) wording claims neither (#1474)', () => {
        for (const [state, text] of Object.entries(RECOVERY_NOTICE_COPY)) {
            const unsaved = state !== 'finalized_pending_save';
            expect({ state, claim: classifyRecoveryClaim(text) }).toEqual({ state, claim: { claimsSavedTranscript: false, claimsUnsavedTranscript: unsaved } });
        }
        expect(classifyRecoveryClaim('Your transcript was saved.')).toEqual({ claimsSavedTranscript: true, claimsUnsavedTranscript: false });
        expect(classifyRecoveryClaim('')).toEqual({ claimsSavedTranscript: false, claimsUnsavedTranscript: false });
    });
    it('WIRED (#1474, Sam 1792278508): the actual finalized_pending_save notice is truthful whether the server saved the take (response lost) or not (request lost)', () => {
        const pending = { shown: true, state: 'finalized_pending_save', ...classifyRecoveryClaim(RECOVERY_NOTICE_COPY.finalized_pending_save) };
        expect(recoveryNoticeVerdict({ ...pending, priorTakeSaved: true }).status, 'response-lost: server saved it').toBe('PASS');
        expect(recoveryNoticeVerdict({ ...pending, priorTakeSaved: false }).status, 'request-lost: server holds nothing').toBe('PASS');
        // The OLD definite wording is exactly the false claim a lost response produced, and the oracle still catches it.
        const oldDefinite = classifyRecoveryClaim('Your last session finished but was not saved. Its measurements were kept on this device; no transcript was stored.');
        expect(recoveryNoticeVerdict({ shown: true, state: 'finalized_pending_save', ...oldDefinite, priorTakeSaved: true }).status, 'old copy after a lost response').toBe('FAIL');
        const interrupted = { shown: true, state: 'active_interrupted', ...classifyRecoveryClaim(RECOVERY_NOTICE_COPY.interrupted) };
        expect(recoveryNoticeVerdict({ ...interrupted, priorTakeSaved: true }).status).toBe('FAIL');
        expect(recoveryNoticeVerdict({ ...interrupted, priorTakeSaved: false }).status).toBe('PASS');
    });
    it('priorTakeSaved reads the SERVER: only a new completed row counts; a pre-existing or still-active row does not', () => {
        const baseline = [{ id: 'old', status: 'completed' }];
        expect(priorTakeSaved(baseline, [...baseline, { id: 'left', status: 'completed' }])).toBe(true);
        expect(priorTakeSaved(baseline, baseline), 'only the pre-existing row').toBe(false);
        expect(priorTakeSaved(baseline, [...baseline, { id: 'left', status: 'active' }]), 'left take still active').toBe(false);
        expect(priorTakeSaved([], [])).toBe(false);
        // Persistence (notice truth) is "any completed"; idempotency is "exactly one" — kept distinct (Sam 6220514829).
        const two = [...baseline, { id: 'a', status: 'completed' }, { id: 'b', status: 'completed' }];
        expect(priorTakeSaved(baseline, two), 'a transcript WAS persisted').toBe(true);
        expect(leftTakeSavedOnce(baseline, two), 'but not exactly once').toBe(false);
        expect(newRowsSince(baseline, [...baseline, { id: 'a', status: 'completed' }, { id: 'b', status: 'active' }]).map((r) => r.id)).toEqual(['a', 'b']);
    });
    it('the states it accepts are the recovery draft\'s own', () => {
        const draft = src('frontend/src/services/sessionRecoveryDraft.ts');
        expect(draft).toContain("export type RecoveryState = 'finalized_pending_save' | 'active_interrupted';");
    });
});

describe('nextTakeOnlyItselfVerdict — one new completed row, none left active', () => {
    const before = [{ id: 'abandoned', status: 'active' }];
    it('the abandoned take closed and one new completed row bound by the page → PASS', () => {
        expect(nextTakeOnlyItselfVerdict(before, [{ id: 'abandoned', status: 'failed' }, { id: 'next', status: 'completed' }], 'next').status).toBe('PASS');
    });
    it('the abandoned take left active (orphan) → FAIL', () => {
        expect(nextTakeOnlyItselfVerdict(before, [{ id: 'abandoned', status: 'active' }, { id: 'next', status: 'completed' }], 'next').detail)
            .toMatch(/still active/);
    });
    it('two new rows, an unbound or different row, or an uncompleted take → FAIL', () => {
        expect(nextTakeOnlyItselfVerdict(before, [...before, { id: 'next', status: 'completed' }, { id: 'extra', status: 'completed' }], 'next').status).toBe('FAIL');
        expect(nextTakeOnlyItselfVerdict(before, [{ id: 'next', status: 'completed' }], null).status).toBe('FAIL');
        expect(nextTakeOnlyItselfVerdict(before, [{ id: 'other', status: 'completed' }], 'next').status).toBe('FAIL');
        expect(nextTakeOnlyItselfVerdict(before, [{ id: 'next', status: 'failed' }], 'next').status).toBe('FAIL');
    });
});

describe('two tabs — refused truthfully, one engine after the take-over, both takes closed', () => {
    it('the refused tab starts nothing while the first keeps recording → PASS; any leak → FAIL', () => {
        expect(secondTabBlockedVerdict({ refusalCopyShown: true, tabB: idle, tabA: live }).status).toBe('PASS');
        expect(secondTabBlockedVerdict({ refusalCopyShown: false, tabB: idle, tabA: live }).status).toBe('FAIL');
        expect(secondTabBlockedVerdict({ refusalCopyShown: true, tabB: { ...idle, liveTracks: 1 }, tabA: live }).status).toBe('FAIL');
        expect(secondTabBlockedVerdict({ refusalCopyShown: true, tabB: idle, tabA: idle }).detail).toMatch(/first tab stopped/);
    });
    it('B records and A stopped and said why → PASS; two engines, none, or a silent stop → FAIL', () => {
        expect(takeOverVerdict({ tabA: idle, tabB: live, displacedCopyShown: true }).status).toBe('PASS');
        expect(takeOverVerdict({ tabA: live, tabB: live, displacedCopyShown: true }).detail).toMatch(/still recording/);
        expect(takeOverVerdict({ tabA: idle, tabB: idle, displacedCopyShown: true }).status).toBe('FAIL');
        expect(takeOverVerdict({ tabA: idle, tabB: live, displacedCopyShown: false }).detail).toMatch(/did not say/);
    });
    it('both takes saved and none active → PASS; an active orphan or an unsaved displaced take → FAIL', () => {
        const done = [{ id: 'a', status: 'completed' }, { id: 'b', status: 'completed' }];
        expect(takeOverRowsVerdict(done, 'a', 'b').status).toBe('PASS');
        expect(takeOverRowsVerdict([{ id: 'a', status: 'active' }, { id: 'b', status: 'completed' }], 'a', 'b').status).toBe('FAIL');
        expect(takeOverRowsVerdict(done, null, 'b').detail).toMatch(/no saved session was bound/);
        expect(takeOverRowsVerdict([{ id: 'a', status: 'failed' }, { id: 'b', status: 'completed' }], 'a', 'b').status).toBe('FAIL');
    });
    it('one completed row cannot stand in for two distinct takes', () => {
        expect(takeOverRowsVerdict([{ id: 'a', status: 'completed' }], 'a', 'a').status).toBe('FAIL');
    });
    it('any Cloud STT request → FAIL', () => {
        expect(noCloudVerdict(0).status).toBe('PASS');
        expect(noCloudVerdict(1).status).toBe('FAIL');
        expect(CLOUD_STT_REQUEST.test('https://x.supabase.co/functions/v1/assemblyai-token')).toBe(true);
        expect(CLOUD_STT_REQUEST.test('wss://streaming.assemblyai.com/v3/ws')).toBe(true);
    });
});

describe('guards — the spec, the acceptance map and the product copy stay in step', () => {
    const spec = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
    const written = `${spec}\n${src('tests/live/helpers/rwtDisposableAccount.ts')}`;

    it('strict product copy differs from the existing released takeover probe', () => {
        const policy = src('frontend/src/services/recordingLeasePolicy.ts');
        expect(policy).not.toContain(DISPLACED_COPY); // legacy J6 evidence, not the new product contract
        // J5.c (Sam, Dec 7): the account-lease refusal is the neutral wait and retry line, whole, with no take-over offer.
        const blocked = interpretAcquireResult({ acquired: false, reason: 'held_by_other', holder_label: 'this browser on MacIntel' });
        expect(blocked.action === 'blocked' && blocked.message).toBe(LEASE_BUSY_COPY);
        expect(policy).not.toContain('take over');
        expect(src('frontend/src/App.tsx'), 'the leave prompt is the product\'s own').toContain(`'${LEAVE_PROMPT_COPY}'`);
        expect(src('frontend/src/App.tsx'), 'the stop-failure alert is the product\'s own').toContain(`'${STOP_FAILED_ALERT_COPY}'`);
        const page = src('frontend/src/pages/SessionPage.tsx');
        for (const text of Object.values(RECOVERY_NOTICE_COPY)) expect(page, 'each recovery wording is the product\'s own').toContain(`'${text}'`);
        const notice = page.slice(page.indexOf('data-testid="session-recovery-message"'), page.indexOf('</span>', page.indexOf('data-testid="session-recovery-message"')));
        // Every user-facing sentence in the notice (the state token it branches on is not copy).
        expect((notice.match(/'Your [^']+'/g) ?? []).length, 'the notice has exactly these wordings').toBe(Object.keys(RECOVERY_NOTICE_COPY).length);
        expect(BLOCKED_COPY.test(LEASE_BUSY_COPY)).toBe(true);
        // Failing controls: the retired wordings (the take-over line, and the place-naming line) are not the product's copy.
        expect(BLOCKED_COPY.test('A recording is active on another device. Stop it there, or press Start again to take over here')).toBe(false);
        expect(BLOCKED_COPY.test('A recording is active on this browser on MacIntel. Stop it there before trying again here.')).toBe(false);
        for (const f of ['frontend/src/hooks/useSessionLifecycle.ts', 'frontend/src/services/SpeechRuntimeController.ts']) {
            const line = /'⛔ (Active session in another tab\.[^']*)'/.exec(src(f))?.[1] ?? '';
            expect({ f, matches: SAME_BROWSER_TAB_COPY.test(line) }).toEqual({ f, matches: true });
        }
    });

    it('every suite is known, fully automated, and requires each row the spec writes plus its own cleanup', () => {
        for (const suite of [ABANDON_NAVIGATE_SUITE, ABANDON_CLOSE_TAB_SUITE, TWO_TAB_SUITE]) {
            expect(requiredHumanObservations({ suite } as never)).toEqual([]);
            const inv = requiredAutomatedRows(suite)!;
            expect(inv.required).toContain('run-owned cleanup');
            expect(inv.absent).toContain('journey telemetry received');
            for (const step of inv.product) {
                expect({ suite, step, written: written.includes(`'${step}'`) || step === 'coaching request budget' }).toEqual({ suite, step, written: true });
            }
        }
        expect(spec).toContain('new RwtReceipt(`${ABANDON_SUITE}-${variant}`)');
        expect(spec).toContain('new RwtReceipt(TWO_TAB_SUITE)');
    });

    it('J5.c (Sam 13:47 ET): the close-tab return observes the entry before any Open Mic or app-ready wait; only an admitted tab goes on', () => {
        const close = spec.slice(spec.indexOf('planPageClose(page);'), spec.indexOf('const back = await tabState(returned);'));
        const enter = close.indexOf('entry = await enterAfterClose(returned, leftAt);');
        const gate = close.indexOf("if (entry.final !== 'admitted')");
        const openMic = close.indexOf("await openProductsItem(returned, 'open-mic');");
        expect(close.indexOf('leftAt = Date.now();'), 'the bound starts at the close').toBeLessThan(close.indexOf('await page.close({ runBeforeUnload: true });'));
        expect(enter).toBeGreaterThan(0);
        expect(gate).toBeGreaterThan(enter);
        expect(openMic).toBeGreaterThan(gate);
        expect(close.indexOf('data-app-visible-ready'), 'the app-ready wait comes only after admission').toBeGreaterThan(openMic);
        expect(close).not.toContain('openOpenMic(returned)');
        const refusedEntry = close.slice(gate, openMic);
        expect(refusedEntry, 'the left take is still read when the tab is not admitted').toContain('recoveryFacts.atReturn = await readRecoveryRows(owner.uid)');
        expect(refusedEntry, 'and judged at the end like an admitted one').toContain('recoveryProbe = { page: returned');
        expect(refusedEntry).toContain("receipt.row('return Start is truthful'");
        const helper = spec.slice(spec.indexOf('async function enterAfterClose('), spec.indexOf('function entryEvidence('));
        expect(helper.indexOf("await page.goto('/practice');")).toBeLessThan(helper.indexOf('readReturnEntry(page, 30_000)'));
        expect(helper).not.toContain('openProductsItem');
        expect(helper).not.toContain('data-app-visible-ready');
        expect(helper, 'the one recovery waits out the server\'s own slot deadline').toContain('leftAt + SLOT_DEADLINE_MS + LAPSE_MARGIN_MS - Date.now()');
        expect(helper.match(/await tryAgain\.click\(\)|await page\.reload\(\)/g), 'one recovery action, Try again or a reload').toHaveLength(2);
        expect(helper.split('readReturnEntry(').length - 1, 'two looks: before and after the one recovery').toBe(2);
    });

    it('J5.c (Sam 14:02 ET): after a truthful refusal the person waits out the lease, then presses ONCE — no immediate re-press, no take-over', () => {
        const ret = spec.slice(spec.indexOf('const firstPressRecorded = await isRecording(returned, 30_000);'), spec.indexOf("receipt.row('return Start is truthful', start.status"));
        const wait = ret.indexOf('leftAt + LEASE_LIVENESS_MS + LEASE_RECOVERY_MARGIN_MS - Date.now()');
        const press = ret.indexOf("await pressCaptureControl(returned, ['mic-start']");
        expect(wait).toBeGreaterThan(0);
        expect(press).toBeGreaterThan(wait);
        expect(ret.split('pressCaptureControl(').length - 1, 'exactly one further press').toBe(1);
        expect(ret).not.toContain('armTakeoverGesture');
        expect(ret).not.toContain('force');
        expect(CLOSED_TAB_TAKE_ROW).toBe('left take recovered once, as interrupted, after the tab closed');
    });

    it('J5.c (PO, Dec 8 05:57Z): the recovery is read where it happens and judged once, before the account is deleted', () => {
        // Before leaving: the server must hold a checkpoint of the take (bounded), before the close's own bound starts.
        const close = spec.slice(spec.indexOf("// A person closing the tab sees the browser's"), spec.indexOf('await page.close({ runBeforeUnload: true });'));
        expect(close.indexOf('const preClose = await waitForCheckpoint(owner.uid, creations, 30_000);')).toBeGreaterThan(0);
        expect(close.indexOf('const preClose = await waitForCheckpoint(owner.uid, creations, 30_000);')).toBeLessThan(close.indexOf('leftAt = Date.now();'));
        expect(close).toContain('recoveryFacts.leftTake = preClose.take;');
        expect(close).toContain('recoveryFacts.checkpointBeforeLeave = preClose.checkpoint;');
        // Sam (Dec 8 07:04Z): the left take is the one its own Start created (phase A, armed before that Start), and the
        // checkpoint is read on THAT take's row, never on whichever new row holds one.
        expect(spec.indexOf("creations.arm('A');")).toBeLessThan(spec.indexOf('await startFirstPrivateTake(receipt, page, `abandon-${variant}-1`'));
        const wait = spec.slice(spec.indexOf('async function waitForCheckpoint('), spec.indexOf('/** J5.c: the left take\'s own billing beats'));
        expect(wait).toContain("creations.binding('A')");
        expect(wait).toContain('all.find((r) => r.id === id)');
        expect(wait).not.toContain('.some((r) => r.hasCheckpoint)');
        expect(spec, 'the left take is never "the only new row"').not.toMatch(/atReturn\?\.length === 1|atReturn\[0\]/);
        expect(spec).toContain('recoveryProbe = { page: returned, leftId: leftTakeIdOf(recoveryFacts), admitted: false, replacementId: null, leftAt };');
        // On return: the enforcement from the reopened page's OWN open answers, recorded from before its first navigation.
        const reopen = spec.slice(spec.indexOf('returned = await context.newPage();'), spec.indexOf('entry = await enterAfterClose(returned, leftAt);'));
        expect(reopen).toContain('const returnedRpc = recordInstanceRpc(returned);');
        expect(reopen).toContain('countStorageWrites(returned, storage);');
        const admitted = spec.slice(spec.indexOf("// J5.c (Sam, Dec 7 14:02 ET; PO, Dec 8 05:57Z): the take left by closing the tab"), spec.indexOf('const recovery = recoveryNoticeVerdict({'));
        for (const read of [
            'recoveryEnforcementOf(reopenedRpc.opens.map(enforcementOf))', "getByTestId('session-closed-tab-saved')", 'closedTabNoticeExact(noticeText, leftRow.recoveredSeconds)',
            'recoveryFacts.atReturn = await readRecoveryRows(owner.uid)', 'const leftId = leftTakeIdOf(recoveryFacts);',
            'const leftRow = leftId ? recoveryFacts.atReturn?.find((r) => r.id === leftId) ?? null : null;',
            'recoveryFacts.chargeAtReturn = leftRow ? await readRecoveryCharge(owner.uid, leftRow.id) : null;',
            'recoveryProbe = { page: returned, leftId, admitted: true, replacementId: null, leftAt };',
        ]) expect(admitted).toContain(read);
        // The judge runs in the one finalization: after the watchdog's window, before finishJourney closes pages and deletes.
        const fin = spec.slice(spec.indexOf("await steps.step('watchdog', () => watch.record(receipt));"), spec.indexOf('    try {\n        await parity.attach(page.context());'));
        expect(fin.indexOf('await judgeClosedTabRecovery(steps, receipt,')).toBeGreaterThan(0);
        expect(fin.indexOf('await judgeClosedTabRecovery(steps, receipt,')).toBeLessThan(fin.indexOf('await finishJourney('));
        // The judge: the replay is the person opening SpeakSharp again, then the end reads, History, and all three rows always.
        const judge = spec.slice(spec.indexOf('async function judgeClosedTabRecovery('), spec.indexOf('/** Every page of the scenario'));
        // Audit Dec 23: the replay's slot wait counts from the ORIGINAL leave, never a fresh `Date.now()` (a second 100 s wait).
        expect(judge).not.toContain('enterAfterClose(probe.page, Date.now())');
        const order = ["'closed-tab recovery replay'", 'enterAfterClose(probe.page, probe.leftAt)', "openProductsItem(probe.page, 'open-mic')",
            "getByTestId('session-closed-tab-saved')", "'closed-tab recovery end'", 'readCompletedOnlyIds(o.uid)', 'settledForSession(leftId)',
            "'closed-tab recovery history'", 'readHistory(probe.page, leftId, probe.replacementId)', "'closed-tab recovery rows'"].map((t) => judge.indexOf(t));
        expect(order.every((at) => at > 0), 'every judge step is present').toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        const rowsStep = judge.slice(judge.indexOf("'closed-tab recovery rows'"));
        expect(rowsStep).toContain("rows.row('left take recovered once, as interrupted, after the tab closed', outcome.status, outcome.detail, outcome.evidence);");
        expect(rowsStep).toContain("rows.row('late Retry Save after the keep saves its take once', late.status, late.detail, late.evidence);");
        expect(rowsStep).toContain("rows.row('never-return take keeps nothing past its keep', never.status, never.detail, never.evidence);");
        expect(rowsStep, 'the separate checks are never judged from this journey').toContain('lateRetrySaveVerdict(null)');
        expect(rowsStep).toContain('neverReturnVerdict(null)');
        expect(LATE_RETRY_SAVE_ROW).toBe('late Retry Save after the keep saves its take once');
        expect(NEVER_RETURN_ROW).toBe('never-return take keeps nothing past its keep');
        // History is read where the person reads it, through the app's own link, and counts the take's own items only.
        const history = spec.slice(spec.indexOf('async function readHistory('), spec.indexOf('type RecoveryProbe'));
        expect(history).toContain("getByTestId('nav-analytics-link')");
        expect(history).toContain('`interrupted-take-item-${leftId}`');
        expect(history).toContain('session-history-item-${leftId}');
        expect(history, 'every other take shown as Interrupted is counted').toContain(`page.locator('[data-testid^="interrupted-take-item-"]').count() - interruptedItems`);
        expect(history).toContain('session-history-item-${replacementId}');
        expect(history).toContain('interrupted-take-item-${replacementId}');
        expect(spec).toContain("if (recoveryProbe && only.status === 'PASS' && nextId) recoveryProbe.replacementId = nextId;");
        expect(history).not.toContain('goto(');
    });

    it('PM 6207105255: the local tab lock and the server lease are proved separately — another DEVICE is an isolated context on the same account', () => {
        expect(spec).toContain('sameBrowserTab = await tabA.context().newPage();');
        expect(spec).toContain("otherDevice = await browser.newContext({ baseURL, permissions: ['microphone'] });");
        expect(spec).toContain('await owner.signInOn(deviceB);');
        expect(spec).toContain('const refusalShownB = deviceB.getByText(BLOCKED_COPY).first();');
        expect(spec).not.toMatch(/tabB = await tabA\.context\(\)\.newPage\(\)/);
    });

    it('#1593 case 11: on a cold device the first press IS the Start the lease decides — never the download-only setup helper', () => {
        const deviceStart = spec.indexOf('await owner.signInOn(deviceB);');
        const device = spec.slice(deviceStart, spec.indexOf("receipt.row('another device is refused by the account lease'", deviceStart));
        expect(device, 'the first control is selected at the bounded activation boundary').toContain('const coldB = await pressPrivateStartForLease(deviceB, waitForPrivateEngineReady, async () => {');
        expect(device, 'no download-only helper on device B').not.toContain('preparePrivateModelIfPrompted(deviceB');
        // Sam, #1662 RETURN: the first press is refused within a bounded window and BEFORE any model work.
        expect(device).toContain('const refusedInTime = await refusalShownB.waitFor({ timeout: 30_000 })');
        // Sam, #1662 RETURN (item 10) + case-11 window: judged on the model-work HISTORY from before the first press through
        // the whole refused window (leaseRefusalWindowVerdict applies modelWorkBeforeRefusal to it), not a frozen snapshot.
        expect(device).toContain('const refusal = leaseRefusalWindowVerdict({');
        expect(device.indexOf('await deviceB.evaluate(installModelStatusHistory);'), 'history observed before the first press').toBeGreaterThan(-1);
        expect(device.indexOf('await deviceB.evaluate(installModelStatusHistory);')).toBeGreaterThan(device.indexOf('const coldB = await pressPrivateStartForLease(deviceB, waitForPrivateEngineReady, async () => {'));
        expect(spec, 'a refusal after model work is never a PASS: the row is the whole-window verdict').toContain("receipt.row('another device is refused by the account lease', refusal.status, refusal.detail");
        expect(device, 'no 900 s wait for the first refusal').not.toMatch(/refusalShownB\.waitFor\(\{ timeout: coldB \? 900_000/);
        const takeOver = spec.slice(spec.indexOf("// The person's explicit second press is the take-over"));
        expect(takeOver, 'the take-over presses the control the refused page renders, reading consent back at its click').toContain("await pressCaptureControl(deviceB, ['mic-start', 'mic-download'], { beforeClick: () => requireGate(consentGate).confirm() });");
        expect(takeOver, 'a cold take-over gets the model budget, and a take-over that never records ends the scenario')
            .toContain("if (!(await isRecording(deviceB, coldB ? 900_000 : 60_000))) throw new Error('the explicit take-over press did not start a recording');");
        expect(takeOver.indexOf('watch.setStartRefusedAllowed(false);'), 'the expected refusal is spent before the take-over press')
            .toBeLessThan(takeOver.indexOf("await pressCaptureControl(deviceB, ['mic-start', 'mic-download'], { beforeClick: () => requireGate(consentGate).confirm() });"));
    });

    it('#1593 case 9: navigate away closes the Focus Points setup modal before using Products again', () => {
        const navStart = spec.indexOf("if (variant === 'navigate-away')");
        const nav = spec.slice(navStart, spec.indexOf("await openProductsItem(page, 'open-mic')", navStart));
        expect(nav.indexOf("await page.keyboard.press('Escape');"), 'the modal is closed').toBeGreaterThan(nav.indexOf("receipt.row('leaving mid-recording releases the microphone'"));
        expect(nav).toContain("await expect(page.getByTestId('objective-setup-dialog')).toHaveCount(0, { timeout: 10_000 });");
    });

    it('nothing is intercepted: the scenarios are the person\'s own actions', () => {
        expect(spec).not.toMatch(/\.route\(|route\.abort|route\.fulfill|setOffline/);
        expect(spec).toContain("await page.close({ runBeforeUnload: true });");
        expect(spec).toContain("if (d.type() === 'beforeunload') { leavePrompt = true; void d.accept(); }");
        // #1258 run 38876623812: navigate away ANSWERS the in-app leave prompt before pressing Products (an unanswered
        // confirm is dismissed, which keeps the person on the recording and timed the journey out).
        const navStart = spec.indexOf("if (variant === 'navigate-away')");
        const nav = spec.slice(navStart, spec.indexOf("await openProductsItem(page, 'open-mic')", navStart));
        expect(nav.indexOf("page.on('dialog', answerLeave)"), 'the prompt is answered').toBeGreaterThan(-1);
        expect(nav.indexOf("page.on('dialog', answerLeave)"), 'before the Products press').toBeLessThan(nav.indexOf("openProductsItem(page, 'focus-points')"));
        expect(nav, 'only the narrow handler decides').toContain('answerLeaveDialog(dialogs, { type: d.type(), message: d.message() })');
        expect(nav, 'the listener is removed in finally').toContain("} finally { page.off('dialog', answerLeave); }");
        expect(nav, 'a failed verdict stops the branch even if the page arrived').toContain("if (asked.status !== 'PASS') return;");
        expect(nav, 'no blanket accept').not.toMatch(/d\.type\(\) === 'confirm'\)[^\n]*accept/);
        expect(spec, 'the notice claim is classified, not matched ad hoc').toContain('...classifyRecoveryClaim(noticeText),');
        // Codex P1 r4296551963 (Sam 6219377681 option a): the OBSERVED persistence judges the notice for both variants.
        expect(spec, 'persistence is read from the server against the pre-take baseline')
            .toContain('const leftTakeSaved = priorTakeSaved(rowsBeforeFirst, rowsAtReturn);');
        // Audit Dec 23 (#8): the saved-ONCE observation still gates, and the row's duration and words are judged too.
        expect(spec, 'the gate is the saved-ONCE observation').toContain('const kept = leftTakeValuesVerdict({ savedOnce: leftTakeOnce, duration: leftRow?.duration, totalWords: leftRow?.total_words, pressToLeaveMs });');
        expect(spec, 'idempotency is read from the same complete new-row set').toContain('const leftTakeOnce = leftTakeSavedOnce(rowsBeforeFirst, rowsAtReturn);');
        expect(spec, 'the row counts are recorded as evidence').toContain('receipt.row(\'leaving saved the left take\', kept.status, kept.detail, { leftTakeOnce, leftTakeSaved, ...leftTakeRowCounts,');
        expect(spec.indexOf('const rowsAtReturn = await readRows(owner.uid);'), 'observed before the next-take baseline').toBeLessThan(spec.indexOf('const rowsBeforeNext = await readRows(owner.uid);'));
        expect(spec, 'the notice is judged against observed persistence').toContain('            priorTakeSaved: leftTakeSaved,');
        expect(spec, 'no forced close-tab value').not.toMatch(/priorTakeSaved: variant/);
        // Codex P1 r4296551953: the saved-row row is navigate-away only, from the same observation, before the next take.
        const saveRow = spec.indexOf("receipt.row('leaving saved the left take'");
        expect(saveRow).toBeGreaterThan(spec.indexOf('const leftTakeSaved = priorTakeSaved('));
        expect(saveRow).toBeLessThan(spec.indexOf('const rowsBeforeNext = await readRows(owner.uid);'));
        expect(spec.slice(spec.indexOf('const leftTakeSaved = priorTakeSaved('), saveRow)).toContain("if (variant === 'navigate-away') {");
    });
});

describe('#1593 case 11 — the lease refusal is judged over its WHOLE window (Sam 13:13 ACCEPT of PM 9fc69b51; RETURN on c8e5d59f)', () => {
    // After the take-over (the windows are read then): A displaced and B recording NOW — the cut portions are what count.
    const recA: ObservationClose = { token: 'w-a', boundary: 'time', boundaryUncertain: false, gestureAt: null, runtimeTransitions: ['RECORDING'], runtimeNow: 'RECORDING', modelTransitions: ['ready'], modelNow: 'ready', micAcquisitionsSinceOpen: 0, tracksStoppedSinceOpen: 0, liveTracksAtOpen: 1, liveTracks: 0, recorderVisible: false };
    const refusedB: ObservationClose = { token: 'w-b', boundary: 'gesture', boundaryUncertain: false, gestureAt: 1_000, runtimeTransitions: ['READY'], runtimeNow: 'READY', modelTransitions: ['download-required'], modelNow: 'download-required', micAcquisitionsSinceOpen: 0, tracksStoppedSinceOpen: 0, liveTracksAtOpen: 0, liveTracks: 1, recorderVisible: true };
    const clean: LeaseRefusalWindow = { observed: true, refusalCopyShown: true, cold: true, modelRequests: 0, a: recA, b: refusedB };
    /** The row as it stood at a81fbb97: endpoint snapshots taken after the refusal, before the hold — both looked clean then. */
    const endpointRow = (w: LeaseRefusalWindow) => (
        modelWorkBeforeRefusal({ cold: w.cold, modelRequests: 0, statusHistory: [], statusAtRefusal: 'download-required' })
            ? 'FAIL' : secondTabBlockedVerdict({ refusalCopyShown: w.refusalCopyShown,
                tabB: { runtimeState: 'READY', recorderVisible: false, liveTracks: 0 },
                tabA: { runtimeState: 'RECORDING', recorderVisible: true, liveTracks: 1 } }).status);

    it('a clean cold refusal with A recording without interruption PASSes', () => {
        expect(leaseRefusalWindowVerdict(clean).status).toBe('PASS');
        expect(leaseRefusalWindowVerdict({ ...clean, a: { ...recA, runtimeTransitions: ['RECORDING', 'RECORDING'] } }).status, 'RECORDING re-published is not an interruption').toBe('PASS');
    });

    it('PM counterexample 1: model work DURING the hold FAILs; the endpoint row passed it', () => {
        const w = { ...clean, modelRequests: 1, b: { ...refusedB, modelTransitions: ['download-required', 'loading', 'download-required'] } };
        expect(endpointRow(w), 'the frozen pre-hold snapshot saw nothing').toBe('PASS');
        expect(leaseRefusalWindowVerdict(w)).toMatchObject({ status: 'FAIL', detail: expect.stringContaining('model preparation') });
    });

    it('PM counterexample 2: a transient B microphone acquisition that ended before the endpoint FAILs; the endpoint row passed it', () => {
        const w = { ...clean, b: { ...refusedB, micAcquisitionsSinceOpen: 1 } };
        expect(endpointRow(w)).toBe('PASS');
        expect(leaseRefusalWindowVerdict(w)).toMatchObject({ status: 'FAIL', detail: expect.stringContaining('microphone') });
    });

    it('PM counterexample 3 / c8e5 #1: A stops and resumes (a transition, a stopped track, or a re-acquisition) FAILs; the endpoint row passed it', () => {
        for (const a of [{ ...recA, runtimeTransitions: ['RECORDING', 'STOPPING', 'RECORDING'] }, { ...recA, tracksStoppedSinceOpen: 1 }, { ...recA, micAcquisitionsSinceOpen: 1 }]) {
            const w = { ...clean, a };
            expect(endpointRow(w)).toBe('PASS');
            expect(leaseRefusalWindowVerdict(w)).toMatchObject({ status: 'FAIL', detail: expect.stringContaining('continuously') });
        }
    });

    it('04920bce opening state: A already STOPPING (or trackless) when the window opens, or B already loading / holding a track, FAILs', () => {
        expect(leaseRefusalWindowVerdict({ ...clean, a: { ...recA, runtimeTransitions: ['STOPPING', 'RECORDING'] } }).status, 'A was not recording at open').toBe('FAIL');
        expect(leaseRefusalWindowVerdict({ ...clean, a: { ...recA, liveTracksAtOpen: 0 } }).status, 'A had no live track at open').toBe('FAIL');
        expect(leaseRefusalWindowVerdict({ ...clean, a: { ...recA, runtimeTransitions: [] } }).status, 'no opening state is no continuity').toBe('FAIL');
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, modelTransitions: ['loading', 'download-required'] } }).status, 'B already loading at open').toBe('FAIL');
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, liveTracksAtOpen: 1, liveTracks: 0 } }).status, 'B held a track at open').toBe('FAIL');
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, runtimeTransitions: ['READY', 'RECORDING', 'READY'] } }).status, 'B recorded mid-window').toBe('FAIL');
    });

    it('c8e5 #3: a lost observation is HOLD, never zero activity — a replaced document (no window), a missing counter, or a failed open', () => {
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, token: null } }).status).toBe('HOLD');
        expect(leaseRefusalWindowVerdict({ ...clean, a: { ...recA, token: null } }).status).toBe('HOLD');
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, micAcquisitionsSinceOpen: null } }).status).toBe('HOLD');
        expect(leaseRefusalWindowVerdict({ ...clean, observed: false }).status).toBe('HOLD');
    });

    it('retained controls: no refusal copy, B recording before the gesture, model status left non-cold all FAIL', () => {
        expect(leaseRefusalWindowVerdict({ ...clean, refusalCopyShown: false }).status).toBe('FAIL');
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, runtimeTransitions: ['READY', 'RECORDING'] } }).status).toBe('FAIL');
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, modelNow: 'ready' } }).status).toBe('FAIL');
    });

    it('16:15 tail RETURN: the post-gesture take-over (A displaced, B recording NOW) is never the refusal window\'s — it PASSes', () => {
        expect(leaseRefusalWindowVerdict(clean).status).toBe('PASS');
    });

    it('16:15 tail RETURN: no marked gesture, an uncut window, or an A change at the boundary is HOLD', () => {
        expect(leaseRefusalWindowVerdict({ ...clean, b: { ...refusedB, boundary: 'none', gestureAt: null } }).status).toBe('HOLD');
        expect(leaseRefusalWindowVerdict({ ...clean, a: { ...recA, boundary: 'none' } }).status).toBe('HOLD');
        expect(leaseRefusalWindowVerdict({ ...clean, a: { ...recA, boundaryUncertain: true } }).status).toBe('HOLD');
    });

    it('the spec opens both windows before the first press and closes them just before the take-over press', () => {
        const spec = readFileSync(path.join(ROOT, 'tests/live/rwt-abandon-and-two-tabs.live.spec.ts'), 'utf8');
        const openA = spec.indexOf('await tabA.evaluate(openObservationWindow');
        const openB = spec.indexOf('await deviceB.evaluate(openObservationWindow');
        // Completion of the awaited first-press helper (its press callback is the last argument, #1835).
        const press = spec.indexOf('.then(() => undefined));', openB);
        expect(press).toBeLessThan(spec.indexOf('const refusalShownB = deviceB.getByText(BLOCKED_COPY)'));
        const arm = spec.indexOf('await deviceB.evaluate(armTakeoverGesture');
        // The take-over's own click (the return retry earlier in the file has its own revocation).
        const takeover = spec.indexOf("await pressCaptureControl(deviceB, ['mic-start', 'mic-download'], { beforeClick: () => requireGate(consentGate).confirm() });");
        const closeB = spec.indexOf('await deviceB.evaluate(closeObservationWindow');
        const closeA = spec.indexOf('await tabA.evaluate(closeObservationWindow');
        const verdict = spec.indexOf('leaseRefusalWindowVerdict({');
        expect(Math.min(openA, openB, arm, takeover)).toBeGreaterThan(-1);
        expect(Math.max(openA, openB)).toBeLessThan(press);
        // 16:15 tail: the windows stay open THROUGH the gesture — armed before it, read only after it, cut at it.
        expect(arm).toBeGreaterThan(press);
        expect(arm).toBeLessThan(takeover);
        expect(Math.min(closeA, closeB)).toBeGreaterThan(takeover);
        expect(closeB).toBeLessThan(closeA);
        // A is cut at B's gesture mapped through MEASURED realm clocks, and a missing measurement is a lost observation.
        expect(spec.slice(closeB, closeA)).toContain('crossRealmBoundary(gestureAt, clockA, clockB)');
        expect(spec).toContain('boundaryA !== null && closedA?.token');
        expect(verdict).toBeGreaterThan(closeA);
        expect(spec.slice(arm, takeover)).toContain('const modelRequestsBeforeGesture = modelRequestsB;');
        expect(spec).not.toContain('tabStateOrNull');
    });
});

describe('PO 2027-01-01: J5.b presses its first Start with a microphone that sends no sound', () => {
    afterEach(() => vi.unstubAllGlobals());
    const good = { silenced: 1, saw: 'notice', recordedWhileSilent: false, startedAfter: true, noticeGone: true } as const;
    it.each([
        ['said, held, then began by itself', good, 'PASS'],
        ['never said (the stuck page)', { ...good, saw: 'neither' }, 'FAIL'],
        ['recorded at once', { ...good, saw: 'recording' }, 'FAIL'],
        ['recorded silence after saying so', { ...good, recordedWhileSilent: true }, 'FAIL'],
        ['never began after sound returned', { ...good, startedAfter: false, noticeGone: false }, 'FAIL'],
        ['the notice stayed', { ...good, noticeGone: false }, 'FAIL'],
        ['nothing was silenced', { ...good, silenced: 0 }, 'HOLD'],
    ] as const)('%s', (_label, facts, status) => expect(silentStartVerdict(facts).status).toBe(status));

    it('silences the microphone the app holds and the one it opens next, and gives both back', async () => {
        const stream = () => { const track = { readyState: 'live', enabled: true }; return { track, getAudioTracks: () => [track] }; };
        const [held, next, later] = [stream(), stream(), stream()];
        const streams = [held];
        const opened = [next, later];
        vi.stubGlobal('window', { __rwtMicStreams__: streams });
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => { const s = opened.shift()!; streams.push(s); return s; } } });
        silenceMicInPage();
        await navigator.mediaDevices.getUserMedia({ audio: true });
        expect([held.track.enabled, next.track.enabled]).toEqual([false, false]);
        expect(endSilentMicInPage()).toBe(2);
        await navigator.mediaDevices.getUserMedia({ audio: true });
        expect([held.track.enabled, next.track.enabled, later.track.enabled]).toEqual([true, true, true]);
    });

    it('the published RECORDING state alone is not a recording: the recorder must be on the page', () => {
        const page = (state: string, recorder: boolean, text: string | null) => vi.stubGlobal('document', {
            documentElement: { getAttribute: () => state }, querySelector: () => (recorder ? {} : null), querySelectorAll: () => (text ? [{ textContent: text }] : []),
        });
        const seen = () => silentStartSeenInPage([SILENT_START_TEXT, 'recorder-bar']);
        page('RECORDING', false, `${SILENT_START_TEXT} Check that it’s on.`); expect(seen()).toBe('notice');
        page('RECORDING', false, 'Getting your mic ready…'); expect(seen()).toBe(false);
        page('RECORDING', true, null); expect(seen()).toBe('recording');
        page('READY', true, null); expect(seen()).toBe(false);
    });

    const left = { saw: 'notice', linked: true, arrived: true, recordingAfter: false, liveTracksAfter: 0, linkAfter: false, newCompletedTakes: 0, attemptHasTake: false } as const;
    it.each([
        ['left while it waited, nothing kept', left, 'PASS'],
        ['the page stayed silent about the microphone', { ...left, saw: 'neither' }, 'FAIL'],
        ['it recorded before the person left', { ...left, saw: 'recording' }, 'FAIL'],
        ['the person could not leave', { ...left, arrived: false }, 'FAIL'],
        ['it recorded after the person left', { ...left, recordingAfter: true }, 'FAIL'],
        ['the microphone stayed open', { ...left, liveTracksAfter: 1 }, 'FAIL'],
        ['the link waits for the next take', { ...left, linkAfter: true }, 'FAIL'],
        ['a take was saved', { ...left, newCompletedTakes: 1 }, 'FAIL'],
        ['the attempt got a take', { ...left, attemptHasTake: true }, 'FAIL'],
        ['the rows were not read', { ...left, newCompletedTakes: null }, 'HOLD'],
        ['there was no link to lose', { ...left, linked: false }, 'HOLD'],
    ] as const)('a cancelled repeat: %s', (_label, facts, status) => expect(cancelledRepeatVerdict(facts).status).toBe(status));

    it('the cancelled repeat is J5.b’s last step, pressed once, and reads the product’s own link', () => {
        const spec = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const step = spec.slice(spec.indexOf('async function cancelRepeatBeforeRecording('), spec.indexOf('async function startFirstPrivateTake('));
        expect(step.match(/again\.click\(/g)).toHaveLength(1);
        const order = ['gate.confirm()', 'returned.evaluate(silenceMicInPage)', 'again.click(', 'silentStartSeen(', "openProductsItem(returned, 'focus-points')", 'returned.evaluate(endSilentMicInPage)', 'CANCELLED_REPEAT_WATCH_MS', 'tabState(returned)'].map((x) => step.indexOf(x));
        expect(order.every((at, i) => at > (order[i - 1] ?? -1))).toBe(true);
        expect(spec.indexOf('await cancelRepeatBeforeRecording(')).toBeGreaterThan(spec.indexOf("receipt.row('next take saves only itself'"));
        expect(src('frontend/src/services/progress/practiceAgainIntent.ts')).toContain(`const KEY = '${REPEAT_INTENT_KEY}';`);
        expect(requiredAutomatedRows(ABANDON_NAVIGATE_SUITE)!.product).toContain(CANCELLED_REPEAT_ROW);
        expect(requiredAutomatedRows(ABANDON_CLOSE_TAB_SUITE)!.product).not.toContain(CANCELLED_REPEAT_ROW);
    });

    it('looks for the product’s own sentence, and is a required J5.b row', () => {
        expect(SILENT_START_TEXT).toBe(MIC_NO_SOUND_YET);
        expect(requiredAutomatedRows(ABANDON_NAVIGATE_SUITE)!.product).toContain(SILENT_START_ROW);
        expect(requiredAutomatedRows(ABANDON_CLOSE_TAB_SUITE)!.product).not.toContain(SILENT_START_ROW);
    });
});

describe('J5.b uses the mic presented by the Private-only product', () => {
    it('presses the one enabled cold or warm mic, preserves consent, and waits for recording without a mode check', () => {
        const spec = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const path = spec.slice(spec.indexOf('async function startJ5bFirstTake('), spec.indexOf('/** #1593 (live case 12)'));
        expect(path.match(/pressCaptureControl\(/g)).toHaveLength(1);
        expect(path).toContain("['mic-download', 'mic-start']");
        expect(path).toContain('await gate.confirm()');
        // Audit Dec 23 (#11): the cold check has its own row, and an enabled mic while loading still stops the journey.
        expect(path).toContain("if (coldTransition === 'loading-enabled') throw");
        expect(path).toContain("receipt.row('cold first press keeps the mic disabled while the model loads', cold.status, cold.detail,");
        expect(path).toContain('isRecording(page, Math.max(30_000, deadline - performance.now()))');
        // Silenced before the press; given back only after the page spoke and was watched; then it must begin by itself.
        const order = ['await page.evaluate(silenceMicInPage); beforePress();', "if (saw === 'notice') await page.waitForTimeout(SILENT_START_WATCH_MS)", 'await page.evaluate(endSilentMicInPage)', 'const startedAfter = await isRecording('].map((x) => path.indexOf(x));
        expect(order.every((at, i) => at > (order[i - 1] ?? -1))).toBe(true);
        expect(path).toContain("if (!startedAfter) throw");
        expect(path).not.toMatch(/selectBenchmarkMode|waitForPrivateEngineReady|startBenchmarkRecording/);
        expect(spec).toMatch(/if \(variant === 'navigate-away'\) \{\s*await startJ5bFirstTake/);
    });
});

describe('closed-tab replacement History evidence', () => {
    it('requires one distinct visible completion, no Interrupted duplicate, and a bound read', () => {
        const valid = { distinct: true, completed: 1, visible: true, interrupted: 0 };
        expect(closedTabReplacementHistoryVerdict(valid).status).toBe('PASS');
        expect(closedTabReplacementHistoryVerdict(null).status).toBe('HOLD');
        for (const corrupt of [{ distinct: false }, { completed: 0 }, { completed: 2 }, { visible: false }, { interrupted: 1 }]) {
            expect(closedTabReplacementHistoryVerdict({ ...valid, ...corrupt }).status).toBe('FAIL');
        }
    });
});
