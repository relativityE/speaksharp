// @vitest-environment node
/**
 * Nightly audit Dec 23 — patch set 1 ("strengthen"), ordinary lane J4.a–J7.c. Each verdict below is pure and judged with a
 * BAD fixture (the unfixed product: must not PASS) and a GOOD one (must PASS); where a check replaced an older one, the older
 * verdict is run on the same bad fixture to show it passed (the defect). The in-page readers run against a minimal fake DOM.
 * Source pins tie each verdict to its row in the journey.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
    normalizedWords, wordSequenceDigest, shownTranscriptVerdict, savedFillerHeadline, savedStatsShownVerdict, reviewShownValuesVerdict,
    shownReviewTranscriptInPage, savedStatCardsInPage, reviewCardRowsInPage, type SavedRow, savedRowForTake, savedTranscriptForTake,
    type CardRowRead, type StatRead,
} from '../live/helpers/rwtSaveRetryAttempts';
import {
    abandonedStartCancelledVerdict, coldPendingVerdict, leaveStateInPage, loadingControlsVerdict, micControlsInPage, type CancellationEvidence, type MicControlsRead,
} from '../live/helpers/rwtPendingStartRecovery';
import {
    closeTabReleaseVerdict, coldFirstPressVerdict, enabledCaptureControlInPage, leftTakeSavedVerdict, leftTakeValuesVerdict, liveDraftInPage,
    midTakeReached, MID_TAKE_MIN_MS, returnControlProbeVerdict, returnStartVerdict, worseVerdict,
} from '../live/helpers/rwtAbandonTakeover';
import { OTHER_WINDOW_ROW, otherWindowKeepsChoiceVerdict, signOutLanded } from '../live/helpers/rwtOneInstance';
import { MODEL_SETUP_FAILED_COPY, falseReadyRead, recoverySavedVerdict, shownFailureVerdict, worstVerdict } from '../live/helpers/rwtAdverseRecovery';
import { downloadFailureVerdict } from '../live/helpers/rwtAdverse';
import { FULL_TRANSCRIPT_ROW_J4A, type FullTranscriptRead, fullTranscriptInPage, fullTranscriptVerdict } from '../live/helpers/rwtFullTranscript';

const src = (f: string) => readFileSync(f, 'utf8');
const SAVED_TEXT = 'Um, so today I want to talk about, uh, our plan. You know, it\'s simple.';
/** What the review renders for SAVED_TEXT: the renderer's tokens joined by single spaces (punctuation split off). */
const RENDERED = 'Um , so today I want to talk about , uh , our plan . You know , it\'s simple .';
const ID = '11111111-1111-4111-8111-111111111111';
const row = (over: Partial<SavedRow> = {}): SavedRow => ({
    id: ID, status: 'completed', duration: 46, total_words: 121, wpm: 81, filler_counts: { um: 4, uh: 3, like: 2, you_know: 1 },
    transcript: SAVED_TEXT, transcript_state: 'available', ...over,
});

// --- a minimal fake DOM for the in-page readers (each runs with nothing outside itself) ---
type FakeEl = { attrs?: Record<string, string>; text?: string; disabled?: boolean; rects?: number; children?: Record<string, FakeEl> };
function installDom(bySelector: Record<string, FakeEl | undefined>, root: Record<string, string> = {}) {
    const wrap = (e: FakeEl) => ({
        textContent: e.text ?? '', disabled: e.disabled ?? false,
        getAttribute: (k: string) => e.attrs?.[k] ?? null,
        getClientRects: () => ({ length: e.rects ?? 1 }),
        querySelector: (sel: string) => (e.children?.[sel] ? wrap(e.children[sel]!) : null),
    });
    (globalThis as Record<string, unknown>).document = {
        documentElement: { getAttribute: (k: string) => root[k] ?? null },
        querySelector: (sel: string) => (bySelector[sel] ? wrap(bySelector[sel]!) : null),
    };
}
afterEach(() => { delete (globalThis as Record<string, unknown>).document; });

describe('J4.a #36 / J7 #7 — the shown transcript holds the saved words', () => {
    it('the renderer\'s token spacing is not a difference; a dropped, changed or blank transcript is', () => {
        expect(normalizedWords(RENDERED)).toBe(normalizedWords(SAVED_TEXT));
        expect(wordSequenceDigest(RENDERED)).toBe(wordSequenceDigest(SAVED_TEXT));
        expect(wordSequenceDigest(RENDERED.replace(' our plan', ''))).not.toBe(wordSequenceDigest(SAVED_TEXT));
        expect(wordSequenceDigest('   ,  . ')).toBeNull();
    });
    const verdict = (shown: { surface: string | null; text: string | null } | null, over: Partial<SavedRow> = {}) =>
        shownTranscriptVerdict({ savedState: row(over).transcript_state, savedText: row(over).transcript, shown, where: 'the review' });
    it('GOOD: the rendered saved review PASSes', () => expect(verdict({ surface: 'review-transcript', text: RENDERED }).status).toBe('PASS'));
    it('BAD: live or rewritten text, a blank review, or no transcript at all FAILs', () => {
        expect(verdict({ surface: 'review-transcript', text: RENDERED.replace('our plan', 'a plan') })).toMatchObject({ status: 'FAIL', reason: 'words_differ' });
        expect(verdict({ surface: 'review-transcript', text: RENDERED.split(' . ')[0] })).toMatchObject({ status: 'FAIL', reason: 'words_differ' });
        expect(verdict({ surface: 'review-transcript', text: ' ' })).toMatchObject({ status: 'FAIL', reason: 'blank_transcript_shown' });
        expect(verdict({ surface: null, text: null })).toMatchObject({ status: 'FAIL', reason: 'no_transcript_shown' });
    });
    it('missing evidence HOLDs, never PASSes: an unavailable saved transcript, or an unreadable page', () => {
        expect(verdict({ surface: 'review-transcript', text: RENDERED }, { transcript_state: 'expired' }).status).toBe('HOLD');
        expect(verdict({ surface: 'review-transcript', text: RENDERED }, { transcript: '' }).status).toBe('HOLD');
        expect(verdict(null).status).toBe('HOLD');
    });
    it('the in-page reader prefers the saved review, falls back to the local review\'s text line, else reports no surface', () => {
        installDom({ '[data-testid="review-transcript"]': { text: RENDERED } });
        expect(shownReviewTranscriptInPage()).toEqual({ surface: 'review-transcript', text: RENDERED });
        installDom({ '[data-testid="local-review-transcript"] p:last-of-type': { text: SAVED_TEXT } });
        expect(shownReviewTranscriptInPage()).toEqual({ surface: 'local-review-transcript', text: SAVED_TEXT });
        installDom({ '[data-testid="review-transcript"]': { text: '  ' } });
        expect(shownReviewTranscriptInPage()).toEqual({ surface: null, text: null });
    });
});

describe('J4.b / J5.c #8 — the reopened detail shows the saved pace and um/uh/ah/you_know headline', () => {
    const stat = (text: string, evidence = 'present') => ({ absent: false as const, evidence, text });
    const read = (pace: string, fillers: string) => ({ pace: stat(pace), fillers: stat(fillers) });
    it('the headline is um+uh+ah+you_know of a valid map (discourse excluded, #38, #2300); malformed or total-only is unavailable', () => {
        expect(savedFillerHeadline({ um: 4, uh: 3, ah: 1, like: 2, you_know: 1 }, 121)).toEqual({ kind: 'measured', value: 9 });
        expect(savedFillerHeadline({ you_know: 2, so: 5 }, 121)).toEqual({ kind: 'measured', value: 2 });
        expect(savedFillerHeadline({ like: 2 }, 121)).toEqual({ kind: 'zero' });
        expect(savedFillerHeadline({ total: 7 }, 121)).toEqual({ kind: 'unavailable' });
        expect(savedFillerHeadline({ um: -1 }, 121)).toEqual({ kind: 'unavailable' });
        expect(savedFillerHeadline(null, 121)).toEqual({ kind: 'unavailable' });
        expect(savedFillerHeadline({ um: 2 }, 0)).toEqual({ kind: 'unavailable' });
    });
    it('GOOD: the saved pace (as stored or rounded) and the headline, on both reads, PASS', () => {
        expect(savedStatsShownVerdict({ row: row(), reads: [read('81', '8'), read('81', '8')] }).status).toBe('PASS');
        expect(savedStatsShownVerdict({ row: row({ wpm: 80.6 }), reads: [read('81', '8')] }).status).toBe('PASS');
        expect(savedStatsShownVerdict({ row: row({ wpm: 80.6 }), reads: [read('80.6', '8')] }).status).toBe('PASS');
    });
    it('BAD: the PO\'s live pace (92 vs saved 81), a different filler count, "Not enough data" for a saved value, or a missing card FAILs', () => {
        expect(savedStatsShownVerdict({ row: row(), reads: [read('92', '8')] })).toMatchObject({ status: 'FAIL', reason: 'pace_differs' });
        expect(savedStatsShownVerdict({ row: row(), reads: [read('81', '8'), read('92', '8')] })).toMatchObject({ status: 'FAIL', reason: 'pace_differs' });
        expect(savedStatsShownVerdict({ row: row(), reads: [read('81', '10')] })).toMatchObject({ status: 'FAIL', reason: 'fillers_differ' });
        expect(savedStatsShownVerdict({ row: row(), reads: [{ pace: stat('Not enough data', 'missing'), fillers: stat('8') }] })).toMatchObject({ status: 'FAIL' });
        expect(savedStatsShownVerdict({ row: row(), reads: [{ pace: { absent: true }, fillers: stat('8') }] })).toMatchObject({ status: 'FAIL', reason: 'card_missing' });
        // #5: a number shown for a row whose headline is not measured is an invented zero/number.
        expect(savedStatsShownVerdict({ row: row({ filler_counts: null }), reads: [read('81', '0')] })).toMatchObject({ status: 'FAIL', reason: 'fillers_without_saved' });
    });
    it('a zero or unavailable headline must show "Not enough data": compared (PASS), never skipped', () => {
        const ned = { pace: stat('81'), fillers: stat('Not enough data', 'missing') };
        expect(savedStatsShownVerdict({ row: row({ filler_counts: { like: 3 } }), reads: [ned] }).status).toBe('PASS');
        expect(savedStatsShownVerdict({ row: row({ filler_counts: null }), reads: [ned] }).status).toBe('PASS');
        expect(savedStatsShownVerdict({ row: row({ filler_counts: { like: 3 } }), reads: [read('81', '0')] }).status).toBe('FAIL');
    });
    it('missing evidence HOLDs: no read, an unreadable card, no saved pace, or no row', () => {
        expect(savedStatsShownVerdict({ row: row(), reads: [] }).status).toBe('HOLD');
        expect(savedStatsShownVerdict({ row: row(), reads: [{ pace: null, fillers: stat('8') }] }).status).toBe('HOLD');
        expect(savedStatsShownVerdict({ row: row({ wpm: null }), reads: [{ pace: stat('Not enough data', 'missing'), fillers: stat('8') }] }).status).toBe('HOLD');
        expect(savedStatsShownVerdict({ row: null, reads: [read('81', '8')] }).status).toBe('HOLD');
        // harness author S2-1 (type narrowing): a stat read without its fields is unreadable, as before the narrowing change.
        expect(savedStatsShownVerdict({ row: row(), reads: [{ pace: { absent: false } as unknown as StatRead, fillers: stat('8') }] })).toMatchObject({ status: 'HOLD', reason: 'card_unreadable' });
    });
    it('the in-page reader reads the stat card\'s value span only (never the breakdown card\'s own filler-count span)', () => {
        installDom({
            '[data-testid="stat-card-speaking_pace"] [data-evidence]': { attrs: { 'data-evidence': 'present' }, text: '81' },
            '[data-testid="filler-count-value"] [data-evidence]': { attrs: { 'data-evidence': 'present' }, text: ' 7 ' },
        });
        expect(savedStatCardsInPage()).toEqual({ pace: { absent: false, evidence: 'present', text: '81' }, fillers: { absent: false, evidence: 'present', text: '7' } });
        installDom({ '[data-testid="filler-count-value"]': { text: '(7)' } });
        expect(savedStatCardsInPage()).toEqual({ pace: { absent: true }, fillers: { absent: false, evidence: null, text: null } });
    });
});

describe('J5.c / J6 #8 — the review right after Stop shows the saved words and pace', () => {
    const shown = (words: string, pace: string) => ({ words: { absent: false as const, text: words }, pace: { absent: false as const, text: pace } });
    it('GOOD: 121 words and 81 wpm against the saved row PASS', () => expect(reviewShownValuesVerdict({ row: row(), ...shown('121', '81') }).status).toBe('PASS'));
    it('BAD: the PO\'s live numbers (135 words / 92 wpm), or a row omitted while saved, FAIL', () => {
        expect(reviewShownValuesVerdict({ row: row(), ...shown('135', '81') })).toMatchObject({ status: 'FAIL', reason: 'words_differ' });
        expect(reviewShownValuesVerdict({ row: row(), ...shown('121', '92') })).toMatchObject({ status: 'FAIL', reason: 'pace_differs' });
        expect(reviewShownValuesVerdict({ row: row(), words: { absent: true }, pace: { absent: false, text: '81' } })).toMatchObject({ status: 'FAIL', reason: 'value_omitted' });
    });
    it('HOLD on missing evidence', () => {
        expect(reviewShownValuesVerdict({ row: row({ wpm: null }), ...shown('121', '81') }).status).toBe('HOLD');
        expect(reviewShownValuesVerdict({ row: row(), words: null, pace: null }).status).toBe('HOLD');
        // harness author S2-1 (type narrowing): a read that lacks its text is unreadable (HOLD), never omitted (FAIL) or equal (PASS).
        const noText = { absent: false } as unknown as CardRowRead;
        expect(reviewShownValuesVerdict({ row: row(), words: noText, pace: { absent: false, text: '81' } })).toMatchObject({ status: 'HOLD', reason: 'review_unreadable' });
    });
    it('the in-page reader returns each ThisRunCard row or its absence', () => {
        installDom({ '[data-testid="this-run-card-words"]': { text: '121' } });
        expect(reviewCardRowsInPage()).toEqual({ words: { absent: false, text: '121' }, pace: { absent: true } });
    });
});

describe('J5.a #11 — the cold and loading states offer no false Start and no false "ready"', () => {
    const r = (over: Partial<NonNullable<MicControlsRead>> = {}): MicControlsRead =>
        ({ status: 'download-required', start: 'absent', download: 'enabled', micStatus: 'One-time download needed', ...over });
    it('GOOD cold: Download & start is the one enabled action; Start absent or disabled; no ready claim', () => {
        expect(coldPendingVerdict(r()).status).toBe('PASS');
        expect(coldPendingVerdict(r({ start: 'disabled' })).status).toBe('PASS');
    });
    it('BAD cold: an enabled Start, no enabled Download, a "Mic ready" claim, or a non-cold status FAILs; unreadable HOLDs', () => {
        expect(coldPendingVerdict(r({ start: 'enabled' })).status).toBe('FAIL');
        expect(coldPendingVerdict(r({ download: 'disabled' })).status).toBe('FAIL');
        expect(coldPendingVerdict(r({ micStatus: 'Mic ready on this device' })).status).toBe('FAIL');
        expect(coldPendingVerdict(r({ status: 'ready' })).status).toBe('FAIL');
        expect(coldPendingVerdict(null).status).toBe('HOLD');
    });
    it('loading: no enabled control and no ready claim PASSes; either FAILs; unobserved loading stays HOLD as before', () => {
        const loading = r({ status: 'loading', download: 'disabled', micStatus: 'Downloading private transcription… 12%' });
        expect(loadingControlsVerdict(true, loading).status).toBe('PASS');
        expect(loadingControlsVerdict(true, { ...loading!, start: 'enabled' }).status).toBe('FAIL');
        expect(loadingControlsVerdict(true, { ...loading!, download: 'enabled' }).status).toBe('FAIL');
        expect(loadingControlsVerdict(true, { ...loading!, micStatus: 'Mic ready on this device' }).status).toBe('FAIL');
        expect(loadingControlsVerdict(false, null).status).toBe('HOLD');
    });
    it('the in-page read is one task: status, both controls, the status line', () => {
        installDom({
            '[data-testid="mic-download"]': { disabled: false }, '[data-testid="mic-status"]': { text: ' One-time download needed ' },
        }, { 'data-model-status': 'download-required' });
        expect(micControlsInPage()).toEqual({ status: 'download-required', start: 'absent', download: 'enabled', micStatus: 'One-time download needed', sttReady: null });
        installDom({ '[data-testid="mic-start"]': { attrs: { 'aria-disabled': 'true' } } }, { 'data-model-status': 'loading' });
        expect(micControlsInPage()).toMatchObject({ status: 'loading', start: 'disabled', download: 'absent' });
    });
    it('pins: the cold row and the loading row are judged by these verdicts, from one atomic read each', () => {
        const ps = src('tests/live/rwt-pending-start-navigation.live.spec.ts');
        expect(ps).not.toContain("receipt.row('cold Start is pending', 'PASS'");
        expect(ps).toContain("receipt.row('cold Start is pending', coldVerdict.status, coldVerdict.detail,");
        expect(ps).toContain("receipt.row('Start transition observed', loadingVerdict.status, loadingVerdict.detail,");
        expect(ps).toContain("if (read?.status === 'loading') return read;");
        expect(ps).toContain('settledStatus');
    });
});

describe('J5.a round 2 — "ready" after leaving is not cancellation proof (PM)', () => {
    const LEASE = '22222222-2222-4222-8222-222222222222';
    const OTHER = '33333333-3333-4333-8333-333333333333';
    /** A correctly cancelled abandoned Start that settled on a cached `ready` model. */
    const good = (over: Partial<CancellationEvidence> = {}): CancellationEvidence => ({
        settledStatus: 'ready', leave: { runtimeState: 'READY', persistedId: null }, persistedIdBefore: null,
        recorderVisible: false, liveTracks: 0, lateAcquisition: false, sessionsUnchanged: true, leases: [], abandonedLeaseIds: [LEASE], ...over,
    });
    /** The row's old verdict (spec before round 2): PASS on any readable status but `loading`. */
    const oldSettleVerdict = (settledStatus: string | null) => (settledStatus !== null ? 'PASS' : 'HOLD');
    const v = (over: Partial<CancellationEvidence>) => abandonedStartCancelledVerdict(good(over)).status;
    it('BEFORE (the defect): the old row PASSed a `ready` settle whose lease, intent, track or save was still alive', () => {
        expect(oldSettleVerdict('ready')).toBe('PASS');
        expect(v({ leases: [{ lease_id: LEASE }] })).toBe('FAIL');
    });
    it('GOOD: a cached `ready` (or `idle`) with intent and lease retired, no track, recording or save PASSes; ready alone is named as no proof', () => {
        const ready = abandonedStartCancelledVerdict(good());
        expect(ready.status).toBe('PASS');
        expect(ready.detail).toContain('not proof by itself');
        expect(v({ settledStatus: 'idle', leave: { runtimeState: 'IDLE', persistedId: null } })).toBe('PASS');
        expect(v({ settledStatus: 'download-required', leave: { runtimeState: 'DOWNLOAD_REQUIRED', persistedId: null } })).toBe('PASS');
        // A cleared saved-take identity (the start-of-take removeAttribute) is not a save.
        expect(v({ persistedIdBefore: ID, leave: { runtimeState: 'READY', persistedId: null } })).toBe('PASS');
    });
    it('BAD: the abandoned lease or any lease still held FAILs', () => {
        expect(abandonedStartCancelledVerdict(good({ leases: [{ lease_id: LEASE.toUpperCase() }] })).detail).toContain('abandoned Start\'s recording lease');
        expect(v({ leases: [{ lease_id: OTHER }] })).toBe('FAIL');
        expect(v({ abandonedLeaseIds: [], leases: [{ lease_id: OTHER }] })).toBe('FAIL');
    });
    it('BAD: a live Start intent, a recording, a live or late microphone, or a save FAILs', () => {
        for (const runtimeState of ['INITIATING', 'ENGINE_INITIALIZING', 'RECORDING', 'STOPPING']) expect(v({ leave: { runtimeState, persistedId: null } })).toBe('FAIL');
        expect(v({ recorderVisible: true })).toBe('FAIL');
        expect(v({ liveTracks: 1 })).toBe('FAIL');
        expect(v({ lateAcquisition: true })).toBe('FAIL');
        expect(v({ sessionsUnchanged: false })).toBe('FAIL');
        expect(v({ leave: { runtimeState: 'READY', persistedId: ID } })).toBe('FAIL');
    });
    it('missing evidence HOLDs, never PASSes: no settle, unreadable runtime or lease read, an unknown runtime state', () => {
        expect(v({ settledStatus: null })).toBe('HOLD');
        expect(v({ leave: null })).toBe('HOLD');
        expect(v({ leave: { runtimeState: null, persistedId: null } })).toBe('HOLD');
        expect(v({ leave: { runtimeState: 'SOMETHING_NEW', persistedId: null } })).toBe('HOLD');
        expect(v({ leases: null })).toBe('HOLD');
        expect(v({ sessionsUnchanged: null })).toBe('HOLD');
        // A FAIL is never hidden by a missing read.
        expect(v({ leases: null, liveTracks: 1 })).toBe('FAIL');
    });
    it('the in-page read takes the runtime state and saved-take identity from the root in one task', () => {
        installDom({}, { 'data-runtime-state': 'READY', 'data-session-persisted-id': ID });
        expect(leaveStateInPage()).toEqual({ runtimeState: 'READY', persistedId: ID });
        installDom({}, {});
        expect(leaveStateInPage()).toEqual({ runtimeState: null, persistedId: null });
    });
    it('pins: the row is judged by the cancellation verdict after the mic and session reads, with no new wait', () => {
        const ps = src('tests/live/rwt-pending-start-navigation.live.spec.ts');
        expect(ps).not.toContain("receipt.row('abandoned Start settles after leaving', startSettledAfterLeave ? 'PASS' : 'HOLD'");
        const at = (needle: string) => { const i = ps.indexOf(needle); expect([needle, i > 0]).toEqual([needle, true]); return i; };
        const settle = at("status !== null && status !== 'loading' ? status : false;");
        const leaseIds = at('const abandonedLeaseIds = [...parity.leaseIds];');
        const mic = at('const micAfterLeave = await readMicEvidence(page);');
        const sessions = at('const sessionIdsAfterLeave = await readSessionIds(uid);');
        const leave = at('const leave = await page.evaluate(leaveStateInPage).catch(() => null);');
        const lease = at("await admin!.from('active_recording_lease').select('lease_id').eq('user_id', uid)");
        const row = at("receipt.row('abandoned Start settles after leaving', cancelled.status, cancelled.detail, {");
        const back = at("await openProductsItem(page, 'open-mic');\n        await page.waitForURL(/\\/session/, { timeout: 45_000 });\n        await expect(page.getByTestId('mic-card'))");
        expect(settle < leaseIds && leaseIds < mic && mic < sessions && sessions < leave && leave < lease && lease < row && row < back).toBe(true);
        expect(ps.split("'abandoned Start settles after leaving'").length).toBe(2);
        expect(ps.match(/waitForTimeout\(/g)?.length).toBe(3);
        expect(ps.slice(leave, row)).not.toMatch(/waitFor|setTimeout|poll/);
    });
});

describe('J5.b #11 / #8 — the cold first press row, the left take\'s values, the return press', () => {
    it('cold first press: loading-enabled FAILs, loading-disabled PASSes, unexercised HOLDs', () => {
        expect(coldFirstPressVerdict({ pressed: 'mic-download', transition: 'loading-enabled' }).status).toBe('FAIL');
        expect(coldFirstPressVerdict({ pressed: 'mic-download', transition: 'loading-disabled' }).status).toBe('PASS');
        expect(coldFirstPressVerdict({ pressed: 'mic-download', transition: 'recording' }).status).toBe('HOLD');
        expect(coldFirstPressVerdict({ pressed: 'mic-start', transition: null }).status).toBe('HOLD');
    });
    it('left take: BEFORE, a 0-word or too-long completed row PASSed; NOW it FAILs; good values PASS', () => {
        expect(leftTakeSavedVerdict(true).status).toBe('PASS');
        expect(leftTakeValuesVerdict({ savedOnce: true, duration: 9, totalWords: 0, pressToLeaveMs: 40_000 }).status).toBe('FAIL');
        expect(leftTakeValuesVerdict({ savedOnce: true, duration: 45, totalWords: 20, pressToLeaveMs: 40_000 }).status).toBe('FAIL');
        expect(leftTakeValuesVerdict({ savedOnce: true, duration: 4, totalWords: 20, pressToLeaveMs: 40_000 }).status).toBe('FAIL');
        expect(leftTakeValuesVerdict({ savedOnce: true, duration: null, totalWords: 20, pressToLeaveMs: 40_000 }).status).toBe('FAIL');
        expect(leftTakeValuesVerdict({ savedOnce: false, duration: 9, totalWords: 20, pressToLeaveMs: 40_000 }).status).toBe('FAIL');
        expect(leftTakeValuesVerdict({ savedOnce: true, duration: 9, totalWords: 20, pressToLeaveMs: null }).status).toBe('HOLD');
        expect(leftTakeValuesVerdict({ savedOnce: true, duration: 9, totalWords: 20, pressToLeaveMs: 8_200 }).status).toBe('PASS');
    });
    it('return press: BEFORE, a Start enabled while loading was never pressed (readiness wait first), so it PASSed; NOW it FAILs', () => {
        const before = returnStartVerdict({ entry: null, firstPressRecorded: true, refusal: 'none', boundedPressRecorded: null });
        expect(before.status).toBe('PASS');
        const probe = returnControlProbeVerdict({ control: 'mic-start', status: 'loading' });
        expect(probe.status).toBe('FAIL');
        expect(worseVerdict(before, probe).status).toBe('FAIL');
        expect(returnControlProbeVerdict({ control: 'mic-start', status: 'ready' }).status).toBe('PASS');
        expect(returnControlProbeVerdict(null).status).toBe('FAIL');
        expect(worseVerdict({ status: 'HOLD', detail: 'h' }, { status: 'PASS', detail: 'p' }).status).toBe('HOLD');
    });
    it('the return probe catches the first enabled control with ITS status, and ignores hidden or disabled ones', () => {
        installDom({ '[data-testid="mic-start"]': { disabled: false } }, { 'data-model-status': 'loading' });
        expect(enabledCaptureControlInPage()).toEqual({ control: 'mic-start', status: 'loading' });
        installDom({ '[data-testid="mic-start"]': { disabled: true }, '[data-testid="mic-download"]': { rects: 0 } }, { 'data-model-status': 'ready' });
        expect(enabledCaptureControlInPage()).toBe(false);
    });
    it('pins: the cold row, the left-take values, and no readiness wait before the return press', () => {
        const ab = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        expect(ab).toContain("receipt.row('cold first press keeps the mic disabled while the model loads', cold.status, cold.detail,");
        expect(ab).toContain('const kept = leftTakeValuesVerdict({ savedOnce: leftTakeOnce, duration: leftRow?.duration, totalWords: leftRow?.total_words, pressToLeaveMs });');
        expect(ab).not.toContain('await waitForPrivateEngineReady(returned, 600_000);');
        const ret = ab.slice(ab.indexOf('fence.beforeSuccessor = await readBaselineRows(recoveryDb, owner.uid);'), ab.indexOf('const firstPressRecorded = await isRecording(returned, 30_000);'));
        expect(ret.indexOf('waitForFunction(enabledCaptureControlInPage')).toBeGreaterThan(-1);
        expect(ret.indexOf('waitForFunction(enabledCaptureControlInPage')).toBeLessThan(ret.indexOf("await pressCaptureControl(returned, ['mic-start']"));
        expect(ab).toContain('const start = worseVerdict(returnStartVerdict({ entry, firstPressRecorded, refusal, boundedPressRecorded }), probeVerdict);');
    });
});

describe('J5.c — leave prompt, replay base, mid-take condition, successor rows', () => {
    it('BEFORE: a close with no leave prompt PASSed (tab close only); NOW it FAILs', () => {
        const before = (tabClosed: boolean) => (tabClosed ? 'PASS' : 'FAIL');
        expect(before(true)).toBe('PASS');
        expect(closeTabReleaseVerdict({ tabClosed: true, leavePrompt: false }).status).toBe('FAIL');
        expect(closeTabReleaseVerdict({ tabClosed: false, leavePrompt: true }).status).toBe('FAIL');
        expect(closeTabReleaseVerdict({ tabClosed: true, leavePrompt: true }).status).toBe('PASS');
    });
    it('mid-take: recording + a draft word + 5.5 s since recording; any part missing keeps waiting', () => {
        expect(midTakeReached({ runtimeState: 'RECORDING', draftHasWord: true, sinceRecordingMs: MID_TAKE_MIN_MS })).toBe(true);
        expect(midTakeReached({ runtimeState: 'RECORDING', draftHasWord: true, sinceRecordingMs: 5_000 })).toBe(false);
        expect(midTakeReached({ runtimeState: 'RECORDING', draftHasWord: false, sinceRecordingMs: 9_000 })).toBe(false);
        expect(midTakeReached({ runtimeState: 'READY', draftHasWord: true, sinceRecordingMs: 9_000 })).toBe(false);
        installDom({ '[data-testid="live-transcript"]': { text: ' um so ' } }, { 'data-runtime-state': 'RECORDING' });
        expect(liveDraftInPage()).toEqual({ runtimeState: 'RECORDING', draftHasWord: true });
        installDom({}, { 'data-runtime-state': 'RECORDING' });
        expect(liveDraftInPage().draftHasWord).toBe(false);
    });
    it('pins: leavePrompt is judged, the replay counts from the original leave, mid-take is a condition, the successor rows exist', () => {
        const ab = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        expect(ab).toContain('const release = closeTabReleaseVerdict({ tabClosed, leavePrompt });');
        expect(ab).toContain('const entry = await enterAfterClose(probe.page, probe.leftAt);');
        expect(ab).not.toContain('enterAfterClose(probe.page, Date.now())');
        expect(ab).not.toContain('MID_TAKE_MS');
        expect(ab).toContain('const midTakeAt = await waitForMidTake(page, recordingSeenAt, MID_TAKE_CAP_MS);');
        expect(ab).toContain("receipt.row('the review of the next take shows its saved words and pace', review.status,");
        expect(ab).toContain("receipt.row('the next take reopens with its saved transcript, pace and fillers', reopened.status,");
        expect(ab).toContain("const successorReview = variant === 'close-tab' ? await readReviewCardRows(returned) : null;");
    });
});

describe('J6 — #34 another window, the first browser\'s review, and conditions for the fixed waits', () => {
    const PASS = { status: 'PASS' as const, detail: 'reopened' };
    const chose = { verdict: 'PASS' as const, reason: 'recorded' };
    it('GOOD: no prompt, the choice unchanged, the take reopens — PASS', () => {
        expect(otherWindowKeepsChoiceVerdict({ promptShown: false, choice: chose, reopen: PASS }).status).toBe('PASS');
    });
    it('BAD: a consent prompt, a reset or changed choice, or a lost take on the other window FAILs', () => {
        expect(otherWindowKeepsChoiceVerdict({ promptShown: true, choice: chose, reopen: PASS }).status).toBe('FAIL');
        expect(otherWindowKeepsChoiceVerdict({ promptShown: false, choice: { verdict: 'FAIL', reason: 'missing' }, reopen: PASS }).status).toBe('FAIL');
        expect(otherWindowKeepsChoiceVerdict({ promptShown: false, choice: { verdict: 'FAIL', reason: 'differs' }, reopen: PASS }).status).toBe('FAIL');
        expect(otherWindowKeepsChoiceVerdict({ promptShown: false, choice: chose, reopen: { status: 'FAIL', detail: 'Analytics does not list the saved take' } }).status).toBe('FAIL');
    });
    it('HOLD on unread parts', () => {
        expect(otherWindowKeepsChoiceVerdict({ promptShown: null, choice: chose, reopen: PASS }).status).toBe('HOLD');
        expect(otherWindowKeepsChoiceVerdict({ promptShown: false, choice: { verdict: 'FAIL', reason: 'unreadable' }, reopen: PASS }).status).toBe('HOLD');
        expect(otherWindowKeepsChoiceVerdict({ promptShown: false, choice: null, reopen: PASS }).status).toBe('HOLD');
    });
    it('sign-out landed: a 2xx close since the sign-out began AND a new logout; an older close or no logout keeps waiting', () => {
        const close = (at: number, status = 200) => ({ state: 'observed' as const, status, body: true, at });
        expect(signOutLanded({ closes: [close(1_000)], closedFrom: 900, logoutsBefore: 0, logoutsNow: 1 })).toBe(true);
        expect(signOutLanded({ closes: [close(800)], closedFrom: 900, logoutsBefore: 0, logoutsNow: 1 })).toBe(false);
        expect(signOutLanded({ closes: [close(1_000, 500)], closedFrom: 900, logoutsBefore: 0, logoutsNow: 1 })).toBe(false);
        expect(signOutLanded({ closes: [close(1_000)], closedFrom: 900, logoutsBefore: 1, logoutsNow: 1 })).toBe(false);
    });
    it('pins: the strict test writes both new rows literally; the three fixed waits are conditions; the absence waits stay', () => {
        const ab = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const strict = ab.slice(ab.indexOf("test('one account, one open app"), ab.length);
        expect(OTHER_WINDOW_ROW).toBe('another window keeps the privacy choice and the saved take');
        expect(strict).toContain("receipt.row('another window keeps the privacy choice and the saved take', other.status,");
        expect(strict).toContain("receipt.row('the first browser\\'s review shows its saved words and pace', reviewValues.status,");
        expect(strict).not.toContain('await tabA.waitForTimeout(3_000);');
        expect(strict).not.toContain('await tabA.waitForTimeout(2_000);');
        expect(strict).not.toContain('await deviceB.waitForTimeout(3_000);\n            const appB');
        // Kept: the refused tab's 2 s absence window and Try again's absence hold.
        expect(strict).toContain('await sameBrowserTab.waitForTimeout(2_000);');
        expect(strict).toContain("await deviceB.waitForTimeout(3_000);\n            const g2b = refusedAtBoundaryVerdict('Try again while the first records'");
        expect(ab).toContain('await page.waitForTimeout(3_000);\n            const afterLeaving = await tabState(page);');
        expect(ab).toContain("await returned.waitForTimeout(3_000);\n        const back = await tabState(returned);");
    });
});

describe('J7 — J7.b shown failure, false ready in the Retry poll, immediate review row', () => {
    const shown = { sameAttempt: true, cardText: `Private transcription needs another try ${MODEL_SETUP_FAILED_COPY}`, toastTexts: [], retryVisible: true, retryEnabled: true };
    const facts = { exercised: true, observed: true, statuses: ['download-required', 'loading', 'error'], finalStatus: 'error', retryOffered: true, mode: 'private' };
    it('J7.b BEFORE: a visible-but-disabled Retry or "not supported" copy PASSed (copy never read); NOW the shown read FAILs it', () => {
        expect(downloadFailureVerdict(facts).status).toBe('PASS');
        expect(worstVerdict(downloadFailureVerdict(facts), shownFailureVerdict({ ...shown, retryEnabled: false })).status).toBe('FAIL');
        expect(worstVerdict(downloadFailureVerdict(facts), shownFailureVerdict({ ...shown, toastTexts: ['This browser is not supported'] })).status).toBe('FAIL');
        expect(worstVerdict(downloadFailureVerdict(facts), shownFailureVerdict({ ...shown, cardText: 'Something went wrong' })).status).toBe('FAIL');
        expect(worstVerdict(downloadFailureVerdict(facts), shownFailureVerdict(shown)).status).toBe('PASS');
    });
    it('false ready: Start or Download enabled while the status is not ready is a false ready; ready with Start is not', () => {
        expect(falseReadyRead({ status: 'loading', start: 'enabled', download: 'absent' })).toBe(true);
        expect(falseReadyRead({ status: 'error', start: 'absent', download: 'enabled' })).toBe(true);
        expect(falseReadyRead({ status: 'ready', start: 'enabled', download: 'absent' })).toBe(false);
        expect(falseReadyRead({ status: 'loading', start: 'disabled', download: 'absent' })).toBe(false);
        expect(falseReadyRead(null)).toBe(false);
    });
    it('false ready (PM, set 2 review): the cold Download & start and the failed-setup Retry are designed controls, not false ready', () => {
        // Cold: the model is not on the device and the one action is the enabled Download & start (MicCard isColdStart). Retry can land
        // here again. FAILED on the old rule, which counted any enabled download outside `ready`.
        expect(falseReadyRead({ status: 'download-required', start: 'absent', download: 'enabled' })).toBe(false);
        expect(falseReadyRead({ status: 'download-required', start: 'absent', download: 'disabled' })).toBe(false);
        // Retry: the failed setup offers mic-retry (never read as a capture control); nothing else is enabled.
        expect(falseReadyRead({ status: 'error', start: 'absent', download: 'absent' })).toBe(false);
        expect(falseReadyRead({ status: 'init-failed', start: 'absent', download: 'absent' })).toBe(false);
        // Ready: Start is the designed control.
        expect(falseReadyRead({ status: 'ready', start: 'enabled', download: 'absent' })).toBe(false);
        // Null / unreadable: no evidence either way.
        expect(falseReadyRead(null)).toBe(false);
    });
    it('false ready (PM, set 2 review): an unready Start, or a Download & start outside download-required, stays a false ready', () => {
        // Each list names the statuses that were NOT read as a false ready, so a failure says which one.
        const startMissed = ['loading', 'idle', 'error', 'init-failed', 'download-required', null]
            .filter((status) => falseReadyRead({ status, start: 'enabled', download: 'absent' }) !== true);
        expect(startMissed).toEqual([]);
        const downloadMissed = ['loading', 'idle', 'error', 'init-failed', null]
            .filter((status) => falseReadyRead({ status, start: 'absent', download: 'enabled' }) !== true);
        expect(downloadMissed).toEqual([]);
        // A cold page that also offers Start is still a false ready.
        expect(falseReadyRead({ status: 'download-required', start: 'enabled', download: 'enabled' })).toBe(true);
        expect(falseReadyRead({ status: 'loading', start: 'disabled', download: 'disabled' })).toBe(false);
    });
    it('recovery verdict: BEFORE (no falseReady) a recovered take PASSes; with a false ready seen in the poll it FAILs', () => {
        const rows = [{ id: ID, status: 'completed', hasIdempotencyKey: true, transcriptState: 'available', transcriptLength: 40 }];
        const attempt = { offered: 'mic-retry' as const, retry: 'ready' as const, startEnabled: true, recorded: true };
        expect(recoverySavedVerdict({ variant: 'download-fails', preconditionEstablished: true, attempt, savedId: ID, rows }).status).toBe('PASS');
        expect(recoverySavedVerdict({ variant: 'download-fails', preconditionEstablished: true, attempt: { ...attempt, falseReady: false }, savedId: ID, rows }).status).toBe('PASS');
        expect(recoverySavedVerdict({ variant: 'download-fails', preconditionEstablished: true, attempt: { ...attempt, falseReady: true }, savedId: ID, rows }).status).toBe('FAIL');
    });
    it('pins: J7.b reads the shown failure on its own attempt; the poll reads the controls; every path writes the immediate row', () => {
        const aj = src('tests/live/helpers/rwtAdverseJourney.ts');
        const b = aj.slice(aj.indexOf("if (variant === 'download-fails') {\n                // Codex P1"), aj.indexOf('// J7.c option B (PO, 2026-11-22'));
        expect(b.indexOf('pressIndex = coldLog.states.length;')).toBeLessThan(b.indexOf("await pressCaptureControl(page, ['mic-download']"));
        expect(b.indexOf('shown = await readShownFailure(page, pressIndex);')).toBeGreaterThan(b.indexOf('await failedState(page, 300_000);'));
        expect(aj).toContain(': worstVerdict(downloadFailureVerdict(failureFacts), shownFailureVerdict(shown));');
        expect(aj).toContain('if (controls) { seen.reads += 1; if (falseReadyRead(controls)) seen.falseReady = true; }');
        expect(aj).toContain('receipt.row(IMMEDIATE_REVIEW_ROW, review.status, review.detail,');
        expect(aj).toContain('export const IMMEDIATE_REVIEW_ROW = "the recovered take\'s review shows its saved transcript";');
        // Unchanged on purpose: J7.b's full-navigation reopen is the #2292 check, and the two spaced stability reads stay.
        expect(aj).toContain("? await (useProgressAction ? reopenMicRecoveryTake : reopenSavedTake)(page, recovered.savedId)");
        expect(aj).toContain("await page.goto('/analytics', { waitUntil: 'domcontentloaded', timeout: 45_000 });");
    });
});

describe('J4 pins — the after-Retry transcript row and both reopen stat rows', () => {
    it('J4.a writes its #36 row inside its own block; J4.b writes both #8 rows from the reopened details', () => {
        const sr = src('tests/live/rwt-save-retry-recovery.live.spec.ts');
        expect(sr).toContain("receipt.row('J4.a: the review after Retry Save shows the saved transcript', shown.status, shown.detail,");
        expect(sr.indexOf('const shownAfterRetry = await readShownReviewTranscript(page);')).toBeLessThan(sr.indexOf('const rowsAfterRetry = await readSessionRows(owner.uid);'));
        expect(sr).toContain("receipt.row('review reopens the saved take with its saved pace and fillers', nextStats.status, nextStats.detail,");
        expect(sr).toContain("receipt.row('review reopens the Retry Save take with its saved pace and fillers', retryStats.status, retryStats.detail,");
        expect(sr.split('if (j4a) {').length).toBe(6);
    });
});

describe('set 2 review (PM): every shown-vs-saved comparison is bound to the exact owner and take, on the saved row itself', () => {
    const OWNER = '22222222-2222-4222-8222-222222222222';
    const OTHER = '33333333-3333-4333-8333-333333333333';
    const TAKE = ID;
    const NEXT = '44444444-4444-4444-8444-444444444444';
    const mine = (over: Partial<SavedRow> = {}) => row({ user_id: OWNER, ...over });
    it('binds exactly one row with the take id and the owner\'s user_id; anything else binds nothing', () => {
        expect(savedRowForTake([mine(), mine({ id: NEXT })], OWNER, TAKE)).toEqual({ row: mine(), reason: 'bound' });
        expect(savedRowForTake(null, OWNER, TAKE)).toEqual({ row: null, reason: 'unread' });
        expect(savedRowForTake([mine()], OWNER, null)).toEqual({ row: null, reason: 'no_take' });
        expect(savedRowForTake([mine()], null, TAKE)).toEqual({ row: null, reason: 'no_take' });
        expect(savedRowForTake([mine({ id: NEXT })], OWNER, TAKE)).toEqual({ row: null, reason: 'missing' });
        expect(savedRowForTake([mine(), mine()], OWNER, TAKE)).toEqual({ row: null, reason: 'duplicate' });
        expect(savedRowForTake([row({ user_id: OTHER })], OWNER, TAKE)).toEqual({ row: null, reason: 'wrong_owner' });
        // A read that never selected user_id cannot prove the owner.
        expect(savedRowForTake([row()], OWNER, TAKE)).toEqual({ row: null, reason: 'wrong_owner' });
        expect(savedTranscriptForTake([mine()], OWNER, TAKE)).toEqual({ state: 'available', text: SAVED_TEXT });
        expect(savedTranscriptForTake([row({ user_id: OTHER })], OWNER, TAKE)).toBeNull();
    });
    const stat = (text: string) => ({ absent: false as const, evidence: 'present', text });
    const reads = [{ pace: stat('81'), fillers: stat('8') }];
    const card = { words: { absent: false as const, text: '121' }, pace: { absent: false as const, text: '81' } };
    const shownT = { surface: 'review-transcript', text: RENDERED };
    it('NEGATIVE: another owner\'s row or another take\'s row, with the very same numbers and words, never PASSes', () => {
        // BEFORE: a row picked by id alone (rows.find(r => r.id === take)) PASSed whoever owned it.
        const byIdAlone = [row({ user_id: OTHER })].find((r) => r.id === TAKE) ?? null;
        expect(savedStatsShownVerdict({ row: byIdAlone, reads }).status).toBe('PASS');
        for (const [rows, take] of [[[row({ user_id: OTHER })], TAKE], [[mine({ id: NEXT })], TAKE], [[mine(), mine()], TAKE], [[mine()], NEXT]] as const) {
            const bound = savedRowForTake(rows, OWNER, take).row;
            expect(savedStatsShownVerdict({ row: bound, reads }).status).toBe('HOLD');
            expect(reviewShownValuesVerdict({ row: bound, ...card }).status).toBe('HOLD');
            const t = savedTranscriptForTake(rows, OWNER, take);
            expect(shownTranscriptVerdict({ savedState: t?.state, savedText: t?.text, shown: shownT, where: 'the review' }).status).toBe('HOLD');
        }
        // GOOD: the owner's own row for this take.
        const good = savedRowForTake([mine(), row({ id: NEXT, user_id: OTHER })], OWNER, TAKE).row;
        expect(savedStatsShownVerdict({ row: good, reads }).status).toBe('PASS');
        expect(reviewShownValuesVerdict({ row: good, ...card }).status).toBe('PASS');
        const t = savedTranscriptForTake([mine()], OWNER, TAKE);
        expect(shownTranscriptVerdict({ savedState: t?.state, savedText: t?.text, shown: shownT, where: 'the review' }).status).toBe('PASS');
    });
    it('pins: J4.a, J4.b, J5.c, J6, J7.b and J7.c take their saved row through the binder, and each read selects user_id', () => {
        const sr = src('tests/live/rwt-save-retry-recovery.live.spec.ts');
        expect(sr).toContain('const savedRow = savedRowForTake(ownerRows, owner.uid, savedId).row;');
        expect(sr).toContain('const retryRow = savedId ? savedRowForTake(await readSavedRows(owner.uid), owner.uid, savedId).row : null;');
        expect(sr).toContain('const nextTranscript = savedRowForTake(nextRows, owner.uid, nextId).row?.transcript;');
        expect(sr).toContain('const nextRow = savedRowForTake(nextRows, owner.uid, nextId).row;');
        expect(sr).not.toMatch(/\.find\(\(r\) => r\.id === (savedId|nextId)\)/);
        expect(sr).toContain(".from('sessions').select(SAVED_ROW_COLUMNS).eq('user_id', uid);");
        expect(src('tests/live/helpers/rwtSaveRetryAttempts.ts')).toMatch(/export const SAVED_ROW_COLUMNS = 'id,user_id,/);
        const ab = src('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const values = ab.slice(ab.indexOf('async function readSavedValues('), ab.indexOf('async function readReviewCardRows('));
        expect(values).toContain(".select('id,user_id,status,duration,total_words,wpm,filler_counts,transcript,transcript_state')");
        expect(values).toContain('return error ? null : savedRowForTake(data as SavedRow[] | null, uid, id).row;');
        expect(ab).toContain('const successorRow = await readSavedValues(owner.uid, nextId);');
        expect(ab).toContain('const savedRowA = await readSavedValues(owner.uid, savedId);');
        const aj = src('tests/live/helpers/rwtAdverseJourney.ts');
        // Audit Dec 24 (M2): the same read carries the review numbers' saved values (wpm, duration, filler_counts).
        expect(aj).toContain(".select('id,user_id,status,idempotency_key,transcript_state,transcript,created_at,wpm,duration,filler_counts').eq('user_id', uid)");
        expect(aj).toContain('immediate: { shown, saved: savedTranscriptForTake(read.saved, owner.uid, savedId), numbers, savedRow: savedRowForTake(read.saved, owner.uid, savedId).row },');
        expect(aj).toContain('immediate: { shown: immediateShown, saved: savedTranscriptForTake(fresh.saved, owner.uid, savedId),\n                    numbers: immediateNumbers, savedRow: savedRowForTake(fresh.saved, owner.uid, savedId).row } }, true);');
        expect(aj).not.toContain('saved.get(savedId)');
    });
});

describe('#38 (#2300): four counted keys; a legacy map, an unknown key or a lone total is unavailable, never 0', () => {
    const stat = (text: string, evidence = 'present') => ({ absent: false as const, evidence, text });
    const read = (pace: string, fillers: string) => ({ pace: stat(pace), fillers: stat(fillers) });
    const ned = { pace: stat('81'), fillers: stat('Not enough data', 'missing') };
    it('NEGATIVE: a headline that drops "you know" (um+uh+ah only) FAILs', () => {
        expect(savedStatsShownVerdict({ row: row(), reads: [read('81', '7')] })).toMatchObject({ status: 'FAIL', reason: 'fillers_differ' });
        expect(savedStatsShownVerdict({ row: row(), reads: [read('81', '8')] }).status).toBe('PASS');
    });
    it('NEGATIVE: legacy maps (nested counts, display-cased keys, a total) and unknown keys are unavailable as a whole map', () => {
        for (const legacy of [
            { um: { count: 4 }, uh: { count: 3 }, total: { count: 7 } },
            { um: 4, uh: 3, total: { count: 7 } },
            { 'You Know': 1, um: 2 },
            { Um: 2 },
            { you_know: 1, um: 2, total: 3 },
        ]) expect([legacy, savedFillerHeadline(legacy, 121)]).toEqual([legacy, { kind: 'unavailable' }]);
        for (const unknown of [{ um: 2, hmm: 1 }, { um: 2, 'confidential phrase': 1 }, { um: 2, you_know: 1, er: 1 }]) {
            expect([unknown, savedFillerHeadline(unknown, 121)]).toEqual([unknown, { kind: 'unavailable' }]);
        }
    });
    it('NEGATIVE: never a legacy 0 — missing, malformed and total-only (zero or not) are unavailable; a shown 0 FAILs', () => {
        for (const bad of [null, undefined, [], 'um', { total: 0 }, { total: { count: 0 } }, { total: 7 }, { um: '4' }, { um: 1.5 }, { you_know: -1 }]) {
            expect([bad, savedFillerHeadline(bad, 121)]).toEqual([bad, { kind: 'unavailable' }]);
            expect(savedStatsShownVerdict({ row: row({ filler_counts: bad }), reads: [read('81', '0')] })).toMatchObject({ status: 'FAIL', reason: 'fillers_without_saved' });
            expect(savedStatsShownVerdict({ row: row({ filler_counts: bad }), reads: [ned] }).status).toBe('PASS');
        }
        // A valid map with no counted filler is a measured zero: shown as "Not enough data", never as 0.
        for (const zero of [{}, { like: 3, so: 2 }, { um: 0, uh: 0, ah: 0, you_know: 0, like: 1 }]) {
            expect(savedFillerHeadline(zero, 121)).toEqual({ kind: 'zero' });
            expect(savedStatsShownVerdict({ row: row({ filler_counts: zero }), reads: [read('81', '0')] }).status).toBe('FAIL');
        }
    });
});

// Moved from tests/unit/rwtFullTranscript.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtFullTranscript.ts's helper contract runs this file, with the other shown-vs-saved comparisons.
describe('rwtFullTranscript.ts (M3): the whole visible transcript is the saved one', () => {
    const SAVED_TEXT = 'Good morning everyone. Today I want to walk you through the change we made to the onboarding flow, and why it matters.';
    const SAVED = { state: 'available', text: SAVED_TEXT };

    /** TranscriptCard's after-state, as a fake document: the card, its review text and (when offered) the expand control. */
    const page = (o: { capped: 'true' | 'false'; scrollHeight: number; clientHeight: number; button: boolean; text?: string; cards?: number }) => {
        const review = { innerText: o.text ?? SAVED_TEXT };
        const card = { getAttribute: (n: string) => (n === 'data-transcript-capped' ? o.capped : null), scrollHeight: o.scrollHeight, clientHeight: o.clientHeight,
            querySelector: (sel: string) => (sel === '[data-testid="review-transcript"]' ? review : null) };
        return {
            querySelectorAll: (sel: string) => (sel === '[data-testid="transcript-content"]' ? Array.from({ length: o.cards ?? 1 }, () => card)
                : sel === '[data-testid="read-full-transcript"]' && o.button ? [{}] : []),
        } as unknown as Pick<Document, 'querySelectorAll'>;
    };
    const CLIPPED = fullTranscriptInPage(page({ capped: 'true', scrollHeight: 640, clientHeight: 280, button: true }));
    const LIFTED = fullTranscriptInPage(page({ capped: 'false', scrollHeight: 640, clientHeight: 640, button: false }));
    const FITS = fullTranscriptInPage(page({ capped: 'true', scrollHeight: 180, clientHeight: 180, button: false }));

    describe('the review\'s full transcript as a person reads it (nightly audit Dec 24, M3)', () => {
        it('names the J4.a row and reads the card in the page', () => {
            expect(FULL_TRANSCRIPT_ROW_J4A).toBe('J4.a: the full transcript opens on the review and holds the saved words');
            // The J4 spec writes this row by its literal name (rwtSaveRetry1258 requires literals), inside the J4.a-only block.
            expect(readFileSync('tests/live/rwt-save-retry-recovery.live.spec.ts', 'utf8')).toContain(`receipt.row('${FULL_TRANSCRIPT_ROW_J4A}', full.status,`);
            expect(CLIPPED).toEqual({ content: 1, capped: 'true', overflows: true, button: 1, text: SAVED_TEXT });
            expect(fullTranscriptInPage(page({ capped: 'true', scrollHeight: 1, clientHeight: 1, button: false, cards: 0 }))).toMatchObject({ content: 0, capped: null, overflows: null, text: null });
        });
        it('PASS: a clipped card lifts its cap on "Read full transcript" and shows the saved words; a card that fits needs no control', () => {
            expect(fullTranscriptVerdict({ before: CLIPPED, pressed: true, after: LIFTED, saved: SAVED })).toMatchObject({ status: 'PASS', reason: 'expanded_words_equal' });
            expect(fullTranscriptVerdict({ before: FITS, pressed: false, after: FITS, saved: SAVED })).toMatchObject({ status: 'PASS', reason: 'fits_words_equal' });
        });
        it('fail-before: a "Read full transcript" press that does nothing FAILs (the old DOM-text digest passed it)', () => {
            expect(fullTranscriptVerdict({ before: CLIPPED, pressed: true, after: CLIPPED, saved: SAVED })).toMatchObject({ status: 'FAIL', reason: 'expand_did_not_lift_cap' });
        });
        it.each<[string, FullTranscriptRead, boolean, FullTranscriptRead, string]>([
            ['clipped with no control to read the rest', { ...CLIPPED, button: 0 }, false, { ...CLIPPED, button: 0 }, 'clipped_without_expand'],
            ['the cap lifted but the content still overflows', CLIPPED, true, { ...LIFTED, overflows: true }, 'expand_did_not_lift_cap'],
            ['the control still shown after the press', CLIPPED, true, { ...LIFTED, button: 1 }, 'expand_did_not_lift_cap'],
            ['the expanded text is not the saved words', CLIPPED, true, { ...LIFTED, text: `${SAVED_TEXT} extra words` }, 'words_differ'],
            ['the expanded text dropped the end', CLIPPED, true, { ...LIFTED, text: SAVED_TEXT.slice(0, 40) }, 'words_differ'],
            ['the expanded card is blank', CLIPPED, true, { ...LIFTED, text: '  ' }, 'blank_transcript_shown'],
            ['a control offered when nothing is clipped', { ...FITS, button: 1 }, false, FITS, 'expand_offered_without_clip'],
            ['content that overflows without a cap', { ...FITS, capped: 'false', overflows: true }, false, FITS, 'clipped_uncapped'],
            ['two transcript cards', { ...FITS, content: 2 }, false, FITS, 'several_cards'],
            ['no transcript card although one was saved', { ...FITS, content: 0, capped: null, overflows: null, text: null }, false, FITS, 'no_transcript_shown'],
        ])('FAILs %s', (_n, before, pressed, after, reason) => {
            expect(fullTranscriptVerdict({ before, pressed, after, saved: SAVED })).toMatchObject({ status: 'FAIL', reason });
        });
        it('HOLDs, never PASSes, on missing evidence', () => {
            expect(fullTranscriptVerdict({ before: CLIPPED, pressed: false, after: CLIPPED, saved: SAVED }).reason).toBe('expand_not_pressed');
            expect(fullTranscriptVerdict({ before: CLIPPED, pressed: true, after: null, saved: SAVED }).reason).toBe('after_unread');
            expect(fullTranscriptVerdict({ before: null, pressed: false, after: null, saved: SAVED }).reason).toBe('card_unread');
            expect(fullTranscriptVerdict({ before: CLIPPED, pressed: true, after: LIFTED, saved: null }).reason).toBe('saved_unread');
            expect(fullTranscriptVerdict({ before: CLIPPED, pressed: true, after: LIFTED, saved: { state: 'expired', text: null } })).toMatchObject({ status: 'HOLD', reason: 'saved_unavailable' });
            expect(fullTranscriptVerdict({ before: { ...FITS, overflows: null }, pressed: false, after: FITS, saved: SAVED }).reason).toBe('overflow_unread');
        });
    });
});
