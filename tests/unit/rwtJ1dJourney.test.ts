// @vitest-environment node
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
    deepLinkExactReturnVerdict, deepLinkRenderedOwnDetailVerdict, digestOf, historyPreservedVerdict, historyResponseIds,
    isOwnerHistoryRead, J1D_ADMISSION_ENV, J1D_ROWS, J1D_SUITE, j1dCaseAssertions, j1dKnownTakes, type J1dObservations,
    j1dRunnerAdmission, j1dVerdicts, noRecordingOrSessionWriteVerdict, RECENT_SESSIONS_SHOWN, returnOwnerPreservedVerdict,
    readSavedTakeFacts, savedTakeFactsOf, savedValuesShownVerdict, type SavedTakeFacts,
} from '../live/helpers/rwtJ1dJourney';
import { DELIVERY_KEYS, type DeliveryKey, type MarkerRead } from '../live/helpers/rwtDeliveryMarkers';
import { SIGNOUT_MIN_OBSERVATION_MS, type SignOutObservation } from '../live/helpers/rwtSignOutRecorder';

const plan = createRequire(import.meta.url)('../../tools/cloud-test/nightly/journey-plan.cjs') as {
    NATIVE_LEG_ROWS: Record<string, readonly string[]>;
    JOURNEY_INVOCATIONS: Record<string, { suite: string; spec: string; account: string; worker?: string }>;
};

const TAKE_A = digestOf('take-a');
const TAKE_B = digestOf('take-b');
// Takes 3 and 4: J1 saves them after the captured pair (lease- and recorder-proven, ids not captured by J1.a).
const TAKE_C = digestOf('take-c');
const TAKE_D = digestOf('take-d');
const OWNER = digestOf('owner-1');
const OTHER = digestOf('owner-2');
const OFF = { recording: false, liveTracks: 0 };

const recorderPass = (): SignOutObservation => ({
    armedBeforeClick: true, priorSessions: 1, clickSeq: 5, logout: { requestSeq: 6, completedSeq: 7, status: 204 },
    windowClosed: true, requests: [], unreadHeaders: 0, observedAfterLogoutMs: SIGNOUT_MIN_OBSERVATION_MS,
    probe: { status: 401, dataRows: null, wellFormed: null, boundToTake: true, observed: true, anonymous: true },
    pairedControl: { ownerReadBefore: true, ownerReopenedAfter: true },
});

/** Nightly audit Dec 23: newest-only retention — take D (newest) keeps its transcript; A-C are expired. */
const NEWEST_TEXT_DIGEST = digestOf('Good morning. Today I want to explain a change.');
const PAUSED = { silencePercentage: 10, transitionPauses: 3, extendedPauses: 1, longestPause: 1.2 };
const expired = (wpm: number, duration: number, filler_counts: unknown): SavedTakeFacts => savedTakeFactsOf({ transcript_state: 'expired', wpm, duration, filler_counts, pause_metrics: PAUSED });
const SAVED: Record<string, SavedTakeFacts> = {
    [TAKE_A]: expired(169.4, 50, { um: 4, you_know: 3 }), [TAKE_B]: expired(212, 42, { ah: 7 }), [TAKE_C]: expired(141.2, 51, { um: 1, you_know: 1 }),
    [TAKE_D]: { ...savedTakeFactsOf({ transcript_state: 'available', transcript: 'x', wpm: 138, duration: 7, filler_counts: {}, pause_metrics: null }), transcriptDigest: NEWEST_TEXT_DIGEST },
};
/** The row the product shows for a saved take: a rate to one decimal, or the dash with its reason. */
const rowOf = (f: SavedTakeFacts) => ({ duration: f.duration, markers: Object.fromEntries(DELIVERY_KEYS.map((k) => {
    const s = f.signals[k];
    const value = s.state === 'measured' ? String(k === 'pace' ? s.value : Number(s.value.toFixed(1))) : null;
    return [k, value === null ? { state: 'unavailable', value: null, reason: 'not measured for this take', text: `${k}—` } : { state: 'measured', value, reason: null, text: `${k}${value}` }];
})) as Record<DeliveryKey, MarkerRead | null | undefined> });
const shows = (value: string): MarkerRead => ({ state: 'measured', value, reason: null, text: value });
/** Take `t`'s passing row with one marker replaced. */
const rowWith = (t: string, k: DeliveryKey, m: MarkerRead | null | undefined) => ({ ...rowOf(SAVED[t]), markers: { ...rowOf(SAVED[t]).markers, [k]: m } });

/** A complete, passing J1.d observation. Each failing control below changes exactly one fact. */
const good = (over: Partial<J1dObservations> = {}): J1dObservations => ({
    knownTakeDigests: [TAKE_A, TAKE_B, TAKE_C, TAKE_D], knownTakesHold: null,
    ownerBefore: OWNER, ownerAfterReturn: OWNER,
    // The product's history read, newest first; Recent sessions shows its first two rows.
    historyResponse: [TAKE_D, TAKE_C, TAKE_B, TAKE_A],
    listedAfterReturn: [TAKE_D, TAKE_C], reopened: { [TAKE_A]: true, [TAKE_B]: true, [TAKE_C]: true, [TAKE_D]: true },
    micAfterSignOut: OFF,
    signOut: { logoutCompleted: true, sessionAfter: false },
    deepLink: { requested: '/session/abc?tab=review', landed: '/session/abc?tab=review' },
    rendered: { takeDigest: TAKE_A, ownerDigest: OWNER },
    requestedTakeDigest: TAKE_A,
    micAtReturnEntry: OFF, micOnDeepLink: OFF,
    writes: { recordingStarts: 0, sessionWrites: 0, windowClosed: true },
    finalSignOut: { logoutCompleted: true, sessionAfter: false },
    recorder: recorderPass(),
    savedTakes: SAVED,
    shownTranscripts: {
        [TAKE_A]: { kind: 'expired', digest: null }, [TAKE_B]: { kind: 'expired', digest: null }, [TAKE_C]: { kind: 'expired', digest: null },
        [TAKE_D]: { kind: 'available', digest: NEWEST_TEXT_DIGEST },
    },
    recentRowValues: Object.fromEntries(Object.entries(SAVED).map(([t, f]) => [t, rowOf(f)])),
    ...over,
});

describe('J1.d rows are the nightly plan\'s native J1.d rows', () => {
    it('matches journey-plan NATIVE_LEG_ROWS exactly, in order', () => {
        expect([...J1D_ROWS]).toEqual([...plan.NATIVE_LEG_ROWS['J1.d']]);
    });
    it('names the J1D suite, and runs in J1.a\'s worker, spec and account (Sam 1a)', () => {
        expect(plan.JOURNEY_INVOCATIONS.J1D.suite).toBe(J1D_SUITE);
        expect(plan.JOURNEY_INVOCATIONS.J1D.spec).toBe('tests/live/rwt-open-mic-first-session.live.spec.ts');
        expect(plan.JOURNEY_INVOCATIONS.J1D.worker).toBe('J1.a');
        expect(plan.JOURNEY_INVOCATIONS.J1D.account).toBe('reuses:J1.a');
    });
});

describe('j1dRunnerAdmission', () => {
    const env = { [J1D_ADMISSION_ENV]: '/adm.json', GITHUB_RUN_ID: '99', GITHUB_RUN_ATTEMPT: '1' };
    const doc = { suite: J1D_SUITE, runId: '99', runAttempt: '1', reusesLeg: 'J1.a', lookupRef: 'rwt-journey-abcd-1234@example.test' };
    const admit = (d: object, e: Record<string, string | undefined> = env) => j1dRunnerAdmission(e, () => JSON.stringify(d));

    it('admits a record bound to this run, reusing J1.a', () => {
        expect(admit(doc)).toEqual({ admitted: true, lookupRef: doc.lookupRef });
    });
    it('never runs standalone', () => {
        expect(admit(doc, { GITHUB_RUN_ID: '99', GITHUB_RUN_ATTEMPT: '1' }).admitted).toBe(false);
    });
    it('refuses an unreadable record', () => {
        expect(j1dRunnerAdmission(env, () => '{not json').admitted).toBe(false);
        expect(j1dRunnerAdmission(env, () => { throw new Error('missing'); }).admitted).toBe(false);
    });
    it.each([
        ['another suite', { suite: 'returning-history-j1' }],
        ['another run', { runId: '98' }],
        ['another attempt', { runAttempt: '2' }],
        ['an account-create attempt (J1.d never signs up)', { createAttempt: 1 }],
        ['an account not created by J1.a', { reusesLeg: 'J1.b' }],
        ['no lookup reference', { lookupRef: undefined }],
        ['a lookup reference that is not run-owned', { lookupRef: 'maintained-free@example.test' }],
    ])('refuses %s', (_name, over) => {
        expect(admit({ ...doc, ...over }).admitted).toBe(false);
    });
    it('refuses when the environment names no run', () => {
        expect(admit(doc, { [J1D_ADMISSION_ENV]: '/adm.json' }).admitted).toBe(false);
    });
});

describe('j1dVerdicts', () => {
    it('passes every row on complete, clean evidence', () => {
        const v = j1dVerdicts(good());
        expect(Object.keys(v)).toEqual([...J1D_ROWS]);
        for (const row of J1D_ROWS) expect([row, v[row].status]).toEqual([row, 'PASS']);
    });
    it('holds every row when nothing was observed', () => {
        const none: J1dObservations = {
            knownTakeDigests: [], knownTakesHold: null, historyResponse: null,
            ownerBefore: null, ownerAfterReturn: null, listedAfterReturn: null, reopened: null, micAfterSignOut: null,
            signOut: null, deepLink: null, rendered: null, requestedTakeDigest: null, micAtReturnEntry: null, micOnDeepLink: null, writes: null,
            finalSignOut: null, recorder: null,
            // harness author W2-1: the saved-values evidence E-0002 added is unobserved too, so this control also covers those rows.
            savedTakes: null, shownTranscripts: null, recentRowValues: null,
        };
        const v = j1dVerdicts(none);
        for (const row of J1D_ROWS) expect([row, v[row].status]).toEqual([row, 'HOLD']);
        expect(savedValuesShownVerdict(none, []).status).toBe('HOLD');
    });
});

describe('history-preserved: values shown after the return = saved before sign-out (nightly audit Dec 23, #7/#8)', () => {
    it('before: ids alone passed even with every value wrong; now each differing value FAILs history-preserved', () => {
        expect(historyPreservedVerdict(good()).status).toBe('PASS');
        // The newest take reopened blank-or-different text.
        expect(historyPreservedVerdict(good({ shownTranscripts: { ...good().shownTranscripts, [TAKE_D]: { kind: 'available', digest: digestOf('other') } } })).status).toBe('FAIL');
        // The newest take reopened as expired although it was saved available, and an older one reopened its text.
        expect(historyPreservedVerdict(good({ shownTranscripts: { ...good().shownTranscripts, [TAKE_D]: { kind: 'expired', digest: null } } })).status).toBe('FAIL');
        expect(historyPreservedVerdict(good({ shownTranscripts: { ...good().shownTranscripts, [TAKE_A]: { kind: 'available', digest: NEWEST_TEXT_DIGEST } } })).status).toBe('FAIL');
        expect(historyPreservedVerdict(good({ shownTranscripts: { ...good().shownTranscripts, [TAKE_B]: { kind: 'several', digest: null } } })).status).toBe('FAIL');
        // A Recent row's pace, pauses, fillers or duration drifted from the saved value, or its marker is gone.
        for (const k of DELIVERY_KEYS) for (const m of [shows('99.9'), null]) {
            const v = historyPreservedVerdict(good({ recentRowValues: { ...good().recentRowValues, [TAKE_C]: rowWith(TAKE_C, k, m) } }));
            expect([k, v.status]).toEqual([k, 'FAIL']);
            expect(v.detail).toContain(`${k}:`);
        }
        const late = { ...good().recentRowValues, [TAKE_D]: { ...rowOf(SAVED[TAKE_D]), duration: '9:99' } };
        expect(historyPreservedVerdict(good({ recentRowValues: late })).status).toBe('FAIL');
    });
    it('fillers are the shown per-minute rate over um, uh, ah and you know: the old raw um/uh/ah count FAILs, and nothing measured is never a 0', () => {
        // Take C saved um 1 + you know 1 in 51 s = 2.4 a minute; the old rule expected "1", and the raw count of all four is "2".
        expect(rowOf(SAVED[TAKE_C]).markers.fillers?.value).toBe('2.4');
        expect(historyPreservedVerdict(good()).status).toBe('PASS');
        for (const raw of ['1', '2']) expect(historyPreservedVerdict(good({ recentRowValues: { ...good().recentRowValues, [TAKE_C]: rowWith(TAKE_C, 'fillers', shows(raw)) } })).status).toBe('FAIL');
        expect(historyPreservedVerdict(good({ recentRowValues: { ...good().recentRowValues, [TAKE_D]: rowWith(TAKE_D, 'fillers', shows('0')) } })).status).toBe('FAIL');
    });
    it('only the two Recent rows are compared (older takes are not rows)', () => {
        const rows = { ...good().recentRowValues, [TAKE_A]: { ...rowWith(TAKE_A, 'pace', shows('1')), duration: '0:01' } };
        expect(historyPreservedVerdict(good({ recentRowValues: rows })).status).toBe('PASS');
    });
    it('unread evidence → HOLD, never PASS', () => {
        expect(historyPreservedVerdict(good({ savedTakes: null })).status).toBe('HOLD');
        expect(historyPreservedVerdict(good({ shownTranscripts: null })).status).toBe('HOLD');
        expect(historyPreservedVerdict(good({ recentRowValues: null })).status).toBe('HOLD');
        expect(historyPreservedVerdict(good({ shownTranscripts: { [TAKE_D]: { kind: 'available', digest: NEWEST_TEXT_DIGEST } } })).status).toBe('HOLD');
        expect(historyPreservedVerdict(good({ recentRowValues: { ...good().recentRowValues, [TAKE_D]: rowWith(TAKE_D, 'pace', undefined) } })).status).toBe('HOLD');
        const noC = Object.fromEntries(Object.entries(SAVED).filter(([t]) => t !== TAKE_C));
        expect(historyPreservedVerdict(good({ savedTakes: noC })).status).toBe('HOLD');
        // A saved row the product itself cannot show (available with no text) cannot be compared.
        expect(savedValuesShownVerdict(good({ savedTakes: { ...SAVED, [TAKE_A]: { ...SAVED[TAKE_A], transcriptState: 'unavailable' } } }), [TAKE_D, TAKE_C]).status).toBe('HOLD');
    });
    it('savedTakeFactsOf follows the product\'s display rules', () => {
        expect(savedTakeFactsOf({ transcript_state: 'available', transcript: '  hello there \n', wpm: 169.4, duration: 48, filler_counts: { um: 4, ah: 3, you_know: 1 }, pause_metrics: PAUSED }))
            .toMatchObject({ transcriptState: 'available', transcriptDigest: digestOf('hello there'), duration: '0:48',
                signals: { pace: { state: 'measured', value: 169.4 }, pauses: { state: 'measured', value: 5 }, fillers: { state: 'measured', value: 10 } } });
        // Expired suppresses text; no counted filler, no wpm and no pause data are unavailable (never a 0).
        expect(savedTakeFactsOf({ transcript_state: 'expired', transcript: 'leftover', wpm: null, duration: 7, filler_counts: { so: 2 } }))
            .toMatchObject({ transcriptState: 'expired', transcriptDigest: null, duration: '0:07',
                signals: { pace: { state: 'unavailable' }, pauses: { state: 'unavailable' }, fillers: { state: 'unavailable' } } });
        expect(savedTakeFactsOf({ transcript_state: 'available', transcript: '   ', wpm: 140, duration: 60, filler_counts: null }))
            .toMatchObject({ transcriptState: 'unavailable', signals: { fillers: { state: 'unavailable' } }, duration: '1:00' });
        expect(savedTakeFactsOf({ transcript_state: null, filler_counts: { um: 'x' }, duration: undefined }))
            .toMatchObject({ transcriptState: 'unavailable', signals: { fillers: { state: 'unavailable' } }, duration: null });
    });
    it('readSavedTakeFacts: one owner-scoped read, every known take present, foreign or missing rows → null', async () => {
        const admin = (data: unknown, error: unknown = null) => ({ from: () => ({ select: () => ({ eq: (_c: string, uid: string) => ({ in: async () => ({ data: typeof data === 'function' ? (data as (u: string) => unknown)(uid) : data, error }) }) }) }) });
        const rows = [{ id: 'a', user_id: 'u', transcript_state: 'expired', wpm: 150, duration: 50, filler_counts: { um: 1 } },
            { id: 'b', user_id: 'u', transcript_state: 'available', transcript: 'x', wpm: 140, duration: 40, filler_counts: {} }];
        const out = await readSavedTakeFacts(admin(rows) as never, 'u', ['a', 'b']);
        expect(out?.b).toMatchObject({ transcriptState: 'available', transcriptDigest: digestOf('x') });
        expect(await readSavedTakeFacts(admin(rows.slice(0, 1)) as never, 'u', ['a', 'b'])).toBeNull();
        expect(await readSavedTakeFacts(admin([{ ...rows[0], user_id: 'v' }, rows[1]]) as never, 'u', ['a', 'b'])).toBeNull();
        expect(await readSavedTakeFacts(admin(null, { code: '500' }) as never, 'u', ['a', 'b'])).toBeNull();
        expect(await readSavedTakeFacts(null, 'u', ['a'])).toBeNull();
        const hang = { from: () => ({ select: () => ({ eq: () => ({ in: () => new Promise(() => {}) }) }) }) };
        expect(await readSavedTakeFacts(hang as never, 'u', ['a'], 20)).toBeNull();
    });
});

describe('history-preserved', () => {
    // Run 47440480848 (7f5c307d): J1 saved four takes and Recent sessions shows the two most recent (AnalyticsDashboard,
    // #G4 §5). The captured pair (takes 1-2) is therefore never a visible row; it is still in the owner's history and reopens.
    it('passes the four-save shape: all four in the owner\'s history, the two most recent shown, all four reopen', () => {
        const v = historyPreservedVerdict(good());
        expect(v.status).toBe('PASS');
        expect(RECENT_SESSIONS_SHOWN).toBe(2);
        // The captured pair is not among the visible rows, by design.
        expect(good().listedAfterReturn).not.toContain(TAKE_A);
        expect(good().listedAfterReturn).not.toContain(TAKE_B);
    });
    it('fails when a known take is missing from the owner\'s history response', () => {
        const v = historyPreservedVerdict(good({ historyResponse: [TAKE_D, TAKE_C, TAKE_B] }));
        expect(v).toEqual({ status: 'FAIL', detail: "1 known take(s) missing from the owner's history response after the return" });
    });
    it('fails when one of the two most recent takes is not shown in Recent sessions', () => {
        expect(historyPreservedVerdict(good({ listedAfterReturn: [TAKE_D] })).status).toBe('FAIL');
    });
    it('the recent rows follow the product\'s own order, not the journey\'s', () => {
        // If the history read put take 1 first, take 1 must be a visible row.
        expect(historyPreservedVerdict(good({ historyResponse: [TAKE_A, TAKE_D, TAKE_C, TAKE_B] })).status).toBe('FAIL');
        expect(historyPreservedVerdict(good({ historyResponse: [TAKE_A, TAKE_D, TAKE_C, TAKE_B], listedAfterReturn: [TAKE_A, TAKE_D] })).status)
            .toBe('PASS');
    });
    it('fails when a known take does not reopen', () => {
        expect(historyPreservedVerdict(good({ reopened: { [TAKE_A]: false, [TAKE_B]: true, [TAKE_C]: true, [TAKE_D]: true } })).status).toBe('FAIL');
        expect(historyPreservedVerdict(good({ reopened: { [TAKE_A]: true, [TAKE_B]: true, [TAKE_C]: false, [TAKE_D]: true } })).status).toBe('FAIL');
    });
    it('holds when not every known take was reopened', () => {
        expect(historyPreservedVerdict(good({ reopened: { [TAKE_A]: true, [TAKE_B]: true, [TAKE_C]: true } })).status).toBe('HOLD');
    });
    it('an arbitrary nonempty history is not proof', () => {
        expect(historyPreservedVerdict(good({ historyResponse: [digestOf('someone-else')], listedAfterReturn: [digestOf('someone-else')] })).status)
            .toBe('FAIL');
    });
    it.each([
        ['the history response was not observed', { historyResponse: null }],
        ['the Recent sessions rows were not observed', { listedAfterReturn: null }],
        ['the reopen was not observed', { reopened: null }],
        ['the owner\'s saved takes were not established before sign-out', { knownTakesHold: 'the owner\'s saved takes could not be read before sign-out' }],
        ['no known take', { knownTakeDigests: [] }],
    ])('holds when %s', (_name, over) => {
        expect(historyPreservedVerdict(good(over as Partial<J1dObservations>)).status).toBe('HOLD');
    });
});

describe('j1dKnownTakes: the owner\'s saved takes before sign-out', () => {
    const rows = [
        { id: 'take-b', status: 'completed' }, { id: 'take-c', status: 'completed' }, { id: 'take-a', status: 'completed' },
        { id: 'take-d', status: null }, { id: 'take-e', status: 'failed' }, { id: 'take-f', status: 'recording' },
    ];
    const FOUR = 4;
    it('keeps the captured pair first (the deep link\'s take stays take 1), then the other designed saved takes', () => {
        expect(j1dKnownTakes(['take-a', 'take-b'], rows, FOUR)).toEqual({ takeIds: ['take-a', 'take-b', 'take-c', 'take-d'], hold: null });
    });
    it('holds when the owner\'s rows could not be read (never narrows to the captured pair silently)', () => {
        expect(j1dKnownTakes(['take-a', 'take-b'], null, FOUR)).toEqual({ takeIds: ['take-a', 'take-b'], hold: "the owner's saved takes could not be read before sign-out" });
    });
    it('holds when a captured take is not among the owner\'s saved takes', () => {
        expect(j1dKnownTakes(['take-a', 'take-x'], rows, FOUR).hold).toBe("a captured take was not among the owner's saved takes before sign-out");
    });
    // Sam (5 Dec, #2076 at 5fcc62d2): an inventory holding only the captured pair would let every later check PASS without testing
    // takes 3-4. The inventory must be exactly the designed saved takes: distinct, both captured ids, nothing missing or extra.
    it('control: a two-take inventory (only the captured pair) holds, it never passes the history checks', () => {
        const two = [{ id: 'take-a', status: 'completed' }, { id: 'take-b', status: 'completed' }];
        expect(j1dKnownTakes(['take-a', 'take-b'], two, FOUR)).toEqual({ takeIds: ['take-a', 'take-b'],
            hold: "the owner had 2 saved take(s) before sign-out, not the journey's 4 designed saves" });
    });
    it('holds on an extra saved take (ambiguous: J1.c\'s short Stop may have saved)', () => {
        expect(j1dKnownTakes(['take-a', 'take-b'], [...rows, { id: 'take-g', status: 'completed' }], FOUR).hold)
            .toBe("the owner had 5 saved take(s) before sign-out, not the journey's 4 designed saves");
    });
    it('counts distinct takes: a duplicated row does not stand in for a missing take', () => {
        const dup = [{ id: 'take-a', status: 'completed' }, { id: 'take-b', status: 'completed' }, { id: 'take-c', status: 'completed' },
            { id: 'take-c', status: 'completed' }];
        expect(j1dKnownTakes(['take-a', 'take-b'], dup, FOUR).hold).toBe("the owner had 3 saved take(s) before sign-out, not the journey's 4 designed saves");
    });
    it('holds when the captured pair is incomplete or not distinct', () => {
        expect(j1dKnownTakes(['take-a', ''], rows, FOUR).hold).toBe("J1.a's captured pair is incomplete");
        expect(j1dKnownTakes(['take-a'], rows, FOUR).hold).toBe("J1.a's captured pair is incomplete");
        expect(j1dKnownTakes(['take-a', 'take-a'], rows, FOUR).hold).toBe("J1.a's captured pair is incomplete");
    });
});

describe('isOwnerHistoryRead: the product\'s own history read', () => {
    const ORIGIN = 'https://proj.supabase.co';
    const url = (q: string) => `${ORIGIN}/rest/v1/sessions?${q}`;
    const HISTORY = 'select=id%2Ccreated_at&user_id=eq.owner-1&or=%28status.is.null%2Cstatus.eq.completed%29&order=created_at.desc&offset=0&limit=50';
    it('matches the history list read (getSessionHistory: owner, listable statuses, newest first, ranged)', () => {
        expect(isOwnerHistoryRead('GET', url(HISTORY), ORIGIN, 'owner-1')).toBe(true);
    });
    it.each([
        ['a write', 'POST', url(HISTORY), 'owner-1'],
        ['another owner', 'GET', url(HISTORY), 'owner-2'],
        ['another origin', 'GET', `https://other.supabase.co/rest/v1/sessions?${HISTORY}`, 'owner-1'],
        ['another table', 'GET', `${ORIGIN}/rest/v1/profiles?${HISTORY}`, 'owner-1'],
        ['the narrow continuity read (limit 1, no range)', 'GET',
            url('select=id%2Ccreated_at&user_id=eq.owner-1&or=%28status.is.null%2Cstatus.eq.completed%29&order=created_at.desc&limit=1'), 'owner-1'],
        ['a single-take detail read', 'GET', url('select=*&id=eq.take-a'), 'owner-1'],
        ['an unordered read', 'GET', url('select=id&user_id=eq.owner-1&or=%28status.is.null%2Cstatus.eq.completed%29&offset=0&limit=50'), 'owner-1'],
        ['a read including failed takes', 'GET', url('select=id&user_id=eq.owner-1&order=created_at.desc&offset=0&limit=50'), 'owner-1'],
        ['not a URL', 'GET', 'not a url', 'owner-1'],
    ])('does not match %s', (_name, method, u, uid) => {
        expect(isOwnerHistoryRead(method, u, ORIGIN, uid)).toBe(false);
    });
});

describe('historyResponseIds', () => {
    it('reads ids in the response order', () => {
        expect(historyResponseIds([{ id: 'd', x: 1 }, { id: 'c' }])).toEqual(['d', 'c']);
        expect(historyResponseIds([])).toEqual([]);
    });
    it.each([['not an array', { id: 'a' }], ['an element without an id', [{ id: 'a' }, {}]], ['an empty id', [{ id: '' }]],
        ['undefined', undefined]])('is null (not observed) for %s', (_name, body) => {
        expect(historyResponseIds(body)).toBeNull();
    });
});

describe('mic rows', () => {
    it.each([
        ['switches-mic-off', 'micAfterSignOut'], ['return-entry-mic-off', 'micAtReturnEntry'], ['deep-link-mic-off', 'micOnDeepLink'],
    ] as const)('%s fails on a live track or recording, holds when unread', (row, field) => {
        expect(j1dVerdicts(good({ [field]: { recording: false, liveTracks: 1 } }))[row].status).toBe('FAIL');
        expect(j1dVerdicts(good({ [field]: { recording: true, liveTracks: 0 } }))[row].status).toBe('FAIL');
        expect(j1dVerdicts(good({ [field]: { recording: null, liveTracks: 0 } }))[row].status).toBe('HOLD');
        expect(j1dVerdicts(good({ [field]: null }))[row].status).toBe('HOLD');
    });
});

describe('sign-out rows', () => {
    it.each([['signed-out', 'signOut'], ['return-signed-out', 'finalSignOut']] as const)('%s fails on a remaining session or failed logout', (row, field) => {
        expect(j1dVerdicts(good({ [field]: { logoutCompleted: true, sessionAfter: true } }))[row].status).toBe('FAIL');
        expect(j1dVerdicts(good({ [field]: { logoutCompleted: false, sessionAfter: false } }))[row].status).toBe('FAIL');
        expect(j1dVerdicts(good({ [field]: { logoutCompleted: true, sessionAfter: null } }))[row].status).toBe('HOLD');
    });
});

describe('return-owner-preserved', () => {
    it('fails on another owner and holds when unobserved', () => {
        expect(returnOwnerPreservedVerdict(good({ ownerAfterReturn: OTHER })).status).toBe('FAIL');
        expect(returnOwnerPreservedVerdict(good({ ownerAfterReturn: null })).status).toBe('HOLD');
    });
});

describe('no-recording-or-session-write', () => {
    it('fails on a recording start or a session write, even in an open window', () => {
        expect(noRecordingOrSessionWriteVerdict(good({ writes: { recordingStarts: 1, sessionWrites: 0, windowClosed: true } })).status).toBe('FAIL');
        expect(noRecordingOrSessionWriteVerdict(good({ writes: { recordingStarts: 0, sessionWrites: 1, windowClosed: false } })).status).toBe('FAIL');
    });
    it('holds when the window was never closed', () => {
        expect(noRecordingOrSessionWriteVerdict(good({ writes: { recordingStarts: 0, sessionWrites: 0, windowClosed: false } })).status).toBe('HOLD');
    });
});

describe('deep-link rows', () => {
    it('exact return fails on a different landing (path or query) and holds when unobserved', () => {
        expect(deepLinkExactReturnVerdict(good({ deepLink: { requested: '/session/abc?tab=review', landed: '/session/abc' } })).status).toBe('FAIL');
        expect(deepLinkExactReturnVerdict(good({ deepLink: { requested: '/session/abc', landed: '/history' } })).status).toBe('FAIL');
        expect(deepLinkExactReturnVerdict(good({ deepLink: { requested: '/session/abc', landed: null } })).status).toBe('HOLD');
    });
    it('rendered detail fails on another take or another owner', () => {
        expect(deepLinkRenderedOwnDetailVerdict(good({ rendered: { takeDigest: TAKE_B, ownerDigest: OWNER } })).status).toBe('FAIL');
        expect(deepLinkRenderedOwnDetailVerdict(good({ rendered: { takeDigest: TAKE_A, ownerDigest: OTHER } })).status).toBe('FAIL');
    });
    it('a generic detail or an unknown requested take is not proof', () => {
        expect(deepLinkRenderedOwnDetailVerdict(good({ rendered: { takeDigest: null, ownerDigest: OWNER } })).status).toBe('HOLD');
        expect(deepLinkRenderedOwnDetailVerdict(good({ requestedTakeDigest: digestOf('unknown') })).status).toBe('HOLD');
    });
});

describe('recorder rows come from the sign-out recorder', () => {
    it('hold when the recorder did not observe', () => {
        const v = j1dVerdicts(good({ recorder: null }));
        expect(v['signout-no-unauthorized-read'].status).toBe('HOLD');
        expect(v['signout-no-stale-request'].status).toBe('HOLD');
    });
    it('Sam 2b: an anonymous 200 [] on the exact take passes only with the paired control', () => {
        const empty = { status: 200, dataRows: 0, wellFormed: true, boundToTake: true, observed: true, anonymous: true };
        const row = (r: SignOutObservation) => j1dVerdicts(good({ recorder: r }))['signout-no-unauthorized-read'].status;
        expect(row({ ...recorderPass(), probe: empty })).toBe('PASS');
        expect(row({ ...recorderPass(), probe: empty, pairedControl: { ownerReadBefore: false, ownerReopenedAfter: true } })).toBe('HOLD');
        expect(row({ ...recorderPass(), probe: { ...empty, anonymous: false } })).toBe('HOLD');
        expect(row({ ...recorderPass(), probe: { ...empty, dataRows: 1 } })).toBe('FAIL');
    });
    it('a stale request with the signed-out session fails', () => {
        // harness author W2-1: a full SignOutRequestFact (deliveredSeq null: its body was not seen to finish). It fails on its answer after
        // the sign-out (answeredSeq), exactly as before.
        const stale = { sentSeq: 8, answeredSeq: 9, deliveredSeq: null, method: 'GET', path: '/rest/v1/sessions', oldSession: true, status: 401, failed: false };
        expect(j1dVerdicts(good({ recorder: { ...recorderPass(), requests: [stale] } }))['signout-no-stale-request'].status).toBe('FAIL');
    });
});

describe('j1dCaseAssertions', () => {
    it('emits one native J1.d row per row, outcomes only', () => {
        const rows = j1dCaseAssertions(j1dVerdicts(good()));
        expect(rows.map((r) => r.id)).toEqual(J1D_ROWS.map((r) => `J1.d:${r}`));
        expect(rows.every((r) => r.leg === 'J1.d' && r.result === 'PASS' && Object.keys(r).length === 3)).toBe(true);
    });
});

describe('Codex #1883: write classification matches full RPC paths, not the truncated route', () => {
    it('counts session-writing RPCs and the recording lease, which routeOf() would collapse to /rest/v1/rpc', async () => {
        const { classifyJourneyWrite } = await import('../live/helpers/rwtJ1dJourney');
        expect(classifyJourneyWrite('POST', '/rest/v1/rpc/create_session_and_update_usage')).toBe('session-write');
        expect(classifyJourneyWrite('POST', '/rest/v1/rpc/heartbeat_session')).toBe('session-write');
        expect(classifyJourneyWrite('POST', '/rest/v1/rpc/acquire_recording_lease')).toBe('recording-start');
        expect(classifyJourneyWrite('PATCH', '/rest/v1/sessions')).toBe('session-write');
        expect(classifyJourneyWrite('DELETE', '/rest/v1/sessions/extra')).toBe('session-write');
    });
    it.each([
        'complete_session_v2', 'discard_unsaved_recordings_for_closure_v1', 'objective_start_session_v1', 'objective_finalize_evidence_v1',
    ])('Codex #1883: %s (a session completion/discard/finalize path) is a session write', async (rpc) => {
        const { classifyJourneyWrite } = await import('../live/helpers/rwtJ1dJourney');
        expect(classifyJourneyWrite('POST', `/rest/v1/rpc/${rpc}`)).toBe('session-write');
    });
    it.each(['heartbeat_recording_lease', 'abandon_recording_start_v1'])('%s is recording activity', async (rpc) => {
        const { classifyJourneyWrite } = await import('../live/helpers/rwtJ1dJourney');
        expect(classifyJourneyWrite('POST', `/rest/v1/rpc/${rpc}`)).toBe('recording-start');
    });
    it('CONTROL: a late completion alone (no new recording, no creation) FAILs the write row', async () => {
        const { classifyJourneyWrite } = await import('../live/helpers/rwtJ1dJourney');
        const sessionWrites = ['/rest/v1/rpc/complete_session_v2'].filter((p) => classifyJourneyWrite('POST', p) === 'session-write').length;
        expect(sessionWrites).toBe(1);
        expect(noRecordingOrSessionWriteVerdict(good({ writes: { recordingStarts: 0, sessionWrites, windowClosed: true } })).status).toBe('FAIL');
    });
    it('reads and unrelated RPCs are not writes', async () => {
        const { classifyJourneyWrite } = await import('../live/helpers/rwtJ1dJourney');
        expect(classifyJourneyWrite('GET', '/rest/v1/sessions')).toBeNull();
        expect(classifyJourneyWrite('POST', '/rest/v1/rpc/get_analytics_summary')).toBeNull();
        expect(classifyJourneyWrite('POST', '/rest/v1/rpc')).toBeNull();
    });
});

describe('Codex #1883: the reopened take is judged from the loaded review id, never visibility alone', () => {
    const fakePage = (ids: Array<string | null>) => {
        let i = 0;
        return {
            getByTestId: () => ({ first: () => ({ getAttribute: async () => ids[Math.min(i++, ids.length - 1)] }) }),
            waitForTimeout: async () => undefined,
        };
    };
    it('waits through the loading render (no id yet) for the loaded id', async () => {
        const { loadedReviewSessionId } = await import('../live/helpers/rwtJ1dJourney');
        expect(await loadedReviewSessionId(fakePage([null, null, 'take-a']) as never, 5_000)).toBe('take-a');
    });
    it('Codex #1883: keeps polling for the whole deadline when each read returns at once (a 30 s load still counts)', async () => {
        const { loadedReviewSessionId } = await import('../live/helpers/rwtJ1dJourney');
        let t = 0;
        let reads = 0;
        const page = {
            getByTestId: () => ({ first: () => ({ getAttribute: async () => { reads += 1; return t >= 30_000 ? 'take-a' : null; } }) }),
            waitForTimeout: async (ms: number) => { t += ms; },
        };
        expect(await loadedReviewSessionId(page as never, 45_000, () => t)).toBe('take-a');
        expect(reads).toBeGreaterThan(100);
    });
    it('stops at the deadline, not before', async () => {
        const { loadedReviewSessionId } = await import('../live/helpers/rwtJ1dJourney');
        let t = 0;
        const page = { getByTestId: () => ({ first: () => ({ getAttribute: async () => null }) }), waitForTimeout: async (ms: number) => { t += ms; } };
        expect(await loadedReviewSessionId(page as never, 45_000, () => t)).toBeNull();
        expect(t).toBeGreaterThanOrEqual(45_000);
    });
    it('returns null when no id ever loads', async () => {
        const { loadedReviewSessionId } = await import('../live/helpers/rwtJ1dJourney');
        expect(await loadedReviewSessionId(fakePage([null]) as never, 50)).toBeNull();
    });
});

describe('Codex #1883: sign-out is judged only after the logout answer (pollUntil)', () => {
    it('waits through a delayed logout answer, then holds', async () => {
        const { pollUntil } = await import('../live/helpers/rwtJ1dJourney');
        let t = 0;
        const ok = await pollUntil(() => t >= 12_000, async (ms) => { t += ms; }, 30_000, () => t);
        expect(ok).toBe(true);
        expect(t).toBeGreaterThanOrEqual(12_000);
    });
    it('gives up at the deadline when the logout never answers, not before', async () => {
        const { pollUntil } = await import('../live/helpers/rwtJ1dJourney');
        let t = 0;
        expect(await pollUntil(() => false, async (ms) => { t += ms; }, 30_000, () => t)).toBe(false);
        expect(t).toBeGreaterThanOrEqual(30_000);
    });
    it('a frozen clock still ends (attempt cap)', async () => {
        const { pollUntil } = await import('../live/helpers/rwtJ1dJourney');
        expect(await pollUntil(() => false, async () => undefined, 1_000, () => 0)).toBe(false);
    });
});
