"use strict";
const { notCounts } = require('../counts.cjs');
// Nightly AHT suite, the payment wall after the trial ends (J1.e, J1.f, J2). Product rules (Akin, 14 Nov): "No payment,
// no service or access to their past data. They have the option to delete account, not encouraged (conversion funnel),
// but available." So the wall offers paying, offers deletion without promoting it, and shows no History, PDF or export
// first (no export before deletion). The spec maps the page to a WallRead; selectors come from the payment-wall PR (#1863).
const WALL_FIELDS = Object.freeze(['wallShown', 'payActionVisible', 'deleteOffered', 'deletePromoted', 'historyVisible', 'progressVisible', 'pdfVisible', 'exportVisible', 'recordStartEnabled']);
/** Names the fields that are not an explicit boolean: a field the spec forgot to map is never read as healthy. */
const notObserved = (o, fields, type) => fields.filter((f) => typeof o?.[f] !== type);
/**
 * A violation that was observed FAILs even when another field is not observed (Sam, Dec 24 wall route: "retain known violations
 * as FAIL"); a field only counts as a violation when it is the explicit boolean that says so. With no observed violation, any
 * field that is not an explicit boolean HOLDs, never PASSes.
 */
function paymentWallVerdict(w) {
    const missing = notObserved(w, WALL_FIELDS, 'boolean');
    const problems = [];
    if (w?.wallShown === false)
        problems.push('no payment wall');
    if (w?.payActionVisible === false)
        problems.push('no way to pay');
    if (w?.deleteOffered === false)
        problems.push('deleting the account is not offered');
    if (w?.deletePromoted === true)
        problems.push('deleting the account is promoted over paying');
    if (w?.historyVisible === true)
        problems.push('History is reachable');
    if (w?.progressVisible === true)
        problems.push('Progress is reachable');
    if (w?.pdfVisible === true)
        problems.push('a PDF is offered');
    if (w?.exportVisible === true)
        problems.push('an export is offered');
    if (w?.recordStartEnabled === true)
        problems.push('recording can start');
    if (problems.length > 0)
        return { outcome: 'FAIL', detail: missing.length > 0 ? `${problems.join('; ')} (not observed: ${missing.join(', ')})` : problems.join('; ') };
    if (missing.length > 0)
        return { outcome: 'HOLD', detail: `not observed: ${missing.join(', ')}` };
    return { outcome: 'PASS', detail: 'walled: pay offered, delete available but not promoted, no past data' };
}
/**
 * The answers that mean "refused for lack of entitlement": 402 or 403. A 401 means the token itself was rejected (stale,
 * expired or malformed), so it says nothing about the wall; neither does any other 4xx (404 for a moved path, 400 for a
 * bad probe body, 429 for a rate limit). Each fails the row.
 */
const REFUSAL_STATUSES = Object.freeze([402, 403]);
/** `trial-expired-server-refuses`: every named deployed endpoint refuses the expired account's own token. */
function serverRefusesVerdict(probes, required) {
    const missing = required.filter((n) => !probes.some((p) => p.name === n));
    if (required.length === 0 || missing.length > 0)
        return { outcome: 'FAIL', detail: `not probed: ${missing.join(', ') || 'nothing required'}` };
    const unobserved = probes.filter((p) => typeof p.providerWorkObserved !== 'boolean');
    if (unobserved.length > 0)
        return { outcome: 'HOLD', detail: `provider work not observed for ${unobserved.map((p) => p.name).join(', ')}` };
    const bad = probes.filter((p) => !REFUSAL_STATUSES.includes(p.status) || p.providerWorkObserved);
    if (bad.length > 0) {
        return { outcome: 'FAIL', detail: bad.map((p) => `${p.name} ${p.status}${p.providerWorkObserved ? ' with provider work' : ''}`).join(', ') };
    }
    return { outcome: 'PASS', detail: `${probes.length} endpoint(s) refused the expired account` };
}
/**
 * J1.c `short-stop-no-save` (G5): a Stop pressed too early saves no take and says nothing was saved.
 *
 * Discarding a short take is not "no row". The take's row may already exist when Stop is pressed (Start creates it), or
 * be created late, and #1861 settles the discard by marking that row `failed` through the save path. So the spec reads
 * every session row of the account, with its status, before the take and after the page settles, and counts the
 * accepted save requests by the status they asked for. Then, for each row that is new or whose status changed:
 *   - `completed` is a saved take: FAIL.
 *   - `failed` is the confirmed settlement of the discard: allowed.
 *   - any row left in another state (still `active`, null, unknown), new or not, is a discard that has not settled:
 *     HOLD, never PASS.
 * The only allowed settlement is a new row, or a placeholder (active, pending, null), now `failed`, and one short Stop
 * settles at most one row. An earlier saved take that changed FAILs. A read listing a row twice, a row that was there
 * before and is gone after, or any other change is not explained by a discard: HOLD. An accepted request that asked to
 * complete the take is a save: FAIL. The page's own "not settled" warning (#1861) means the discard is unresolved: HOLD,
 * and so does an accepted request to mark the take failed that no row reflects.
 *
 * The leg must show it exercised the case: `stopPressedWhileRecording` true (recording started and Stop was pressed
 * before the minimum length), or nothing happened and the row is HOLD, never PASS. The page must also tell the user
 * nothing was saved (`notSavedShown`); a page that says neither that nor "not settled" FAILs.
 *
 * Nightly audit Dec 23 (J1.c, finding #8): what the step already observes is judged too. A discarded take asks for no
 * coaching (`coachingRequests`), leaves no live microphone track (`liveTracksAfterStop`), sends no `session_saved`
 * after its Start (`sessionSavedSent`, no false success receipt), and the page does not bind a persisted session id it
 * did not have before Start (`persistedIdBefore` / `persistedIdAfter`, each `{ id }` with the attribute's value or null):
 * a new id after the Stop is a save, or the previous take's review shown for the discarded one. Each is FAIL when seen;
 * any of them not observed is HOLD, never PASS.
 */
const SETTLED_DISCARD = 'failed';
const SAVED_TAKE = 'completed';
/** A take still being recorded or not yet settled: the only states a discard may move to failed. */
const PLACEHOLDER = new Set(['active', 'pending', null]);
const isRow = (r) => typeof r?.id === 'string' && r.id.length > 0 && (r.status === null || typeof r.status === 'string');
const uniqueIds = (rows) => new Set(rows.map((x) => x.id)).size === rows.length;
/** One read of `html[data-session-persisted-id]`: `{ id }` with the id, or null when the attribute was absent. */
const isIdRead = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1
    && (v.id === null || (typeof v.id === 'string' && v.id.length > 0));
/**
 * Review, 25 Dec: what fails an exercised short Stop whether or not the page has settled, and whether or not every other fact was
 * read, from the facts already observed. A completed save, a live microphone track or a coaching request is a failure even while
 * the page is still finalizing or another field is unread; an unread fact adds nothing.
 */
function hardFailures(r) {
    const codes = [];
    const problems = [];
    const flag = (code, text) => { codes.push(code); problems.push(text); };
    if (Number.isInteger(r?.acceptedCompletingSaves) && r.acceptedCompletingSaves > 0)
        flag('complete-request-accepted', `${r.acceptedCompletingSaves} request(s) to complete the take accepted`);
    if (r?.savedConfirmationShown === true)
        flag('saved-confirmation-shown', 'the page said the take was saved');
    if (Number.isInteger(r?.sessionSavedSent) && r.sessionSavedSent > 0)
        flag('session-saved-sent', `${r.sessionSavedSent} session_saved event(s) sent for the discarded take`);
    if (Number.isInteger(r?.coachingRequests) && r.coachingRequests > 0)
        flag('coaching-request-sent', `${r.coachingRequests} coaching request(s) sent for the discarded take`);
    if (Number.isInteger(r?.liveTracksAfterStop) && r.liveTracksAfterStop > 0)
        flag('mic-live-after-stop', `${r.liveTracksAfterStop} microphone track(s) still live after Stop`);
    if (Array.isArray(r?.rowsBefore) && Array.isArray(r?.rowsAfter) && r.rowsBefore.every(isRow) && r.rowsAfter.every(isRow)
        && uniqueIds(r.rowsBefore) && uniqueIds(r.rowsAfter)) {
        const before = new Map(r.rowsBefore.map((x) => [x.id, x.status]));
        const after = new Map(r.rowsAfter.map((x) => [x.id, x.status]));
        const saved = [...after].filter(([id, status]) => status === SAVED_TAKE && before.get(id) !== SAVED_TAKE).length;
        if (saved > 0) flag('take-saved', `${saved} take(s) saved as completed`);
        const changedSaved = [...before].filter(([id, status]) => status === SAVED_TAKE && after.has(id) && after.get(id) !== SAVED_TAKE).length;
        if (changedSaved > 0) flag('earlier-saved-take-changed', `${changedSaved} earlier saved take(s) changed`);
    }
    if (isIdRead(r?.persistedIdBefore) && isIdRead(r?.persistedIdAfter) && r.persistedIdAfter.id !== null && r.persistedIdAfter.id !== r.persistedIdBefore.id)
        flag('persisted-id-bound', 'the page bound a persisted session id after the short Stop');
    return { codes, problems };
}

function shortStopVerdict(r) {
    // Checked first for an exercised short Stop, ahead of every incomplete-evidence HOLD (not settled, still finalizing, not observed).
    const hard = r?.stopPressedWhileRecording === true ? hardFailures(r) : { codes: [], problems: [] };
    const hardFail = hard.problems.length > 0 ? { outcome: 'FAIL', detail: hard.problems.join('; '), codes: hard.codes } : null;
    if (r?.settled !== true) {
        if (hardFail) return hardFail;
        if (r?.finalizing === true)
            return { outcome: 'HOLD', detail: 'the page was still finalizing the take when the settle bound ended: its discard is not yet decided', codes: ['still-finalizing'] };
        return { outcome: 'HOLD', detail: 'the page did not settle after Stop', codes: ['page-not-settled'] };
    }
    const missing = [
        ...(Array.isArray(r.rowsBefore) && r.rowsBefore.every(isRow) ? [] : ['rowsBefore']),
        ...(Array.isArray(r.rowsAfter) && r.rowsAfter.every(isRow) ? [] : ['rowsAfter']),
        ...notCounts(r, ['acceptedCompletingSaves', 'acceptedFailedMarks']),
        ...notCounts(r, ['coachingRequests', 'liveTracksAfterStop', 'sessionSavedSent']),
        ...['persistedIdBefore', 'persistedIdAfter'].filter((f) => !isIdRead(r[f])),
        ...notObserved(r, ['stopPressedWhileRecording', 'savedConfirmationShown', 'notSavedShown', 'unsettledDiscardShown'], 'boolean'),
    ];
    if (missing.length > 0)
        return hardFail ?? { outcome: 'HOLD', detail: `not observed: ${missing.join(', ')}`, codes: ['not-observed'] };
    if (!r.stopPressedWhileRecording && r.stopTooLate === true)
        return { outcome: 'HOLD', detail: 'Stop was pressed while recording, but too late to be a short Stop', codes: ['stop-too-late'] };
    if (!r.stopPressedWhileRecording)
        return { outcome: 'HOLD', detail: 'recording never started, Stop was not pressed while recording, or how long it recorded is not proven: the short Stop was not exercised', codes: ['stop-not-exercised'] };
    // A read that names a row twice can hide one state behind the other: it can't be judged.
    if (!uniqueIds(r.rowsBefore) || !uniqueIds(r.rowsAfter))
        return { outcome: 'HOLD', detail: 'a session row is listed twice in the read', codes: ['row-listed-twice'] };
    const before = new Map(r.rowsBefore.map((x) => [x.id, x.status]));
    const after = new Map(r.rowsAfter.map((x) => [x.id, x.status]));
    const touched = [...after].filter(([id, status]) => !before.has(id) || before.get(id) !== status);
    const saved = touched.filter(([, s]) => s === SAVED_TAKE).length;
    // A row that was a saved take before and is anything else now: the short Stop changed an earlier saved take.
    const changedSaved = touched.filter(([id]) => before.get(id) === SAVED_TAKE).length;
    // The one allowed settlement: a new row, or a placeholder (active, pending, null), now marked failed.
    const settledAsFailed = touched.filter(([id, s]) => s === SETTLED_DISCARD && (!before.has(id) || PLACEHOLDER.has(before.get(id))));
    const otherChange = touched.filter(([id, s]) => s !== SAVED_TAKE && before.get(id) !== SAVED_TAKE && !settledAsFailed.some(([x]) => x === id)).length;
    // Any row still open after the page settled, new or not, is a take nobody settled.
    const unsettled = [...after.values()].filter((s) => s !== SAVED_TAKE && s !== SETTLED_DISCARD).length;
    const vanished = [...before.keys()].filter((id) => !after.has(id)).length;
    const problems = [];
    // Run 51690450753: each problem's fixed code beside its sentence, so a kept disposition can name it (fail-codes.cjs).
    const codes = [];
    const flag = (code, text) => { codes.push(code); problems.push(text); };
    if (saved > 0)
        flag('take-saved', `${saved} take(s) saved as completed`);
    if (changedSaved > 0)
        flag('earlier-saved-take-changed', `${changedSaved} earlier saved take(s) changed`);
    if (r.acceptedCompletingSaves > 0)
        flag('complete-request-accepted', `${r.acceptedCompletingSaves} request(s) to complete the take accepted`);
    if (r.savedConfirmationShown)
        flag('saved-confirmation-shown', 'the page said the take was saved');
    if (r.sessionSavedSent > 0)
        flag('session-saved-sent', `${r.sessionSavedSent} session_saved event(s) sent for the discarded take`);
    if (r.persistedIdAfter.id !== null && r.persistedIdAfter.id !== r.persistedIdBefore.id)
        flag('persisted-id-bound', 'the page bound a persisted session id after the short Stop');
    if (r.coachingRequests > 0)
        flag('coaching-request-sent', `${r.coachingRequests} coaching request(s) sent for the discarded take`);
    if (r.liveTracksAfterStop > 0)
        flag('mic-live-after-stop', `${r.liveTracksAfterStop} microphone track(s) still live after Stop`);
    if (!r.notSavedShown && !r.unsettledDiscardShown)
        flag('not-saved-not-shown', 'the page did not tell the user the take was not saved');
    if (problems.length > 0)
        return { outcome: 'FAIL', detail: problems.join('; '), codes };
    const open = [];
    const openCodes = [];
    const hold = (code, text) => { openCodes.push(code); open.push(text); };
    if (unsettled > 0)
        hold('discard-unsettled', `${unsettled} row(s) neither completed nor marked failed: the discard has not settled`);
    if (vanished > 0)
        hold('row-vanished', `${vanished} row(s) present before are gone`);
    if (otherChange > 0)
        hold('row-changed-unexplained', `${otherChange} row(s) changed in a way a discard does not explain`);
    // One short Stop discards one take, so it settles at most one row.
    if (settledAsFailed.length > 1)
        hold('several-rows-failed', `${settledAsFailed.length} rows marked failed by one short Stop`);
    if (r.unsettledDiscardShown)
        hold('page-says-discard-unsettled', 'the page says the discard has not settled');
    if (r.acceptedFailedMarks > 0 && touched.length === 0)
        hold('failed-mark-not-shown', `${r.acceptedFailedMarks} request(s) to mark the take failed accepted, but no row shows it`);
    if (open.length > 0)
        return { outcome: 'HOLD', detail: open.join('; '), codes: openCodes };
    return { outcome: 'PASS', detail: settledAsFailed.length > 0 ? 'nothing saved after a short Stop; its row settled as failed' : 'nothing saved after a short Stop' };
}

/** Every code `shortStopVerdict` can write (fail-codes.cjs carries them; a test pins this list to the function's own literals). */
const SHORT_STOP_CODES = Object.freeze(['page-not-settled', 'still-finalizing', 'not-observed', 'stop-not-exercised', 'stop-too-late', 'row-listed-twice', 'take-saved',
    'earlier-saved-take-changed', 'complete-request-accepted', 'saved-confirmation-shown', 'session-saved-sent', 'persisted-id-bound',
    'coaching-request-sent', 'mic-live-after-stop', 'not-saved-not-shown', 'discard-unsettled', 'row-vanished', 'row-changed-unexplained',
    'several-rows-failed', 'page-says-discard-unsettled', 'failed-mark-not-shown']);

module.exports = { REFUSAL_STATUSES, SHORT_STOP_CODES, paymentWallVerdict, serverRefusesVerdict, shortStopVerdict };
