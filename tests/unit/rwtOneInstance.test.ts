// J6 strict one-instance (PO 2026-12-06: strict refusal for MVP; a login is valid until it is closed). Pure verdicts with their
// failing controls, plus pins of the product strings and RPC names the live spec matches against.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
    ADMISSION_TEST_ID, CLOSE_RPC, OCCUPIED_COPY, SAME_BROWSER_COPY, OPEN_RPC, ONE_INSTANCE_META_KEY, ONE_INSTANCE_SUITE, STRICT_ENFORCED,
    type RefusalObservation, type RpcRead, type SameBrowserObservation, LAPSE_MARGIN_MS, SLOT_DEADLINE_MS, admittedAfterCloseVerdict, enforcementOf,
    CLOSE_OBSERVATIONS, SLOT_ANSWER_OBSERVATIONS, lastSlotAnswerObservation,
    enforcementVerdict, readRpc, REQUEST_FAILED, refusedAtBoundaryVerdict, requestInstance, revokedCodeOf, sameBrowserTabVerdict, serverSignOutVerdict, staysSignedInVerdict,
    type G0View, type G0ViewFacts, type InstanceCall, G0_REFUSAL_KINDS, classifyG0View, INSTANCE_TRACE_CAP, encodeInstanceTrace, g0Evidence, g0HandoffAdmitted, g0RefusalKind, g0UiReady,
    bodyTimedOut, openLedger, captureG0Decision, g0Looks, type G0Wait, g0Verdict, newestOpen, settleG0Trace, settleWithin, instanceTrace, requestLogin,
    G0_PAGE_KINDS, g0PageKind, g0UnansweredLeave, type AdmissionScreen, otherDeviceEntersAfterClose,
} from '../live/helpers/rwtOneInstance';
import { admittedInstance, observeOwnedExpiryRefusals } from '../live/helpers/rwtTrialRefusalBrowser';
import { APP_INSTANCE_OCCUPIED_MESSAGE } from '../../frontend/src/services/appInstance';

const { makeTrialRefusalPlan } = createRequire(import.meta.url)('../../tools/cloud-test/nightly/trial-refusal-call-plan.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(here, '../..', rel), 'utf8');

const ok = (body: unknown, at = 0): RpcRead => ({ state: 'observed', status: 200, body, at });
const lost: RpcRead = { state: 'unobserved', reason: 'the response body could not be read' };
const call = (op: InstanceCall['op'], body: unknown, instance: string, login: string | null): InstanceCall =>
    ({ op, read: { state: 'observed', status: 200, body, at: 0, instance }, login });

describe('G0 enforcement: only an exact true from the first browser\'s own open', () => {
    it('true is STRICT_ENFORCED and PASS', () => {
        expect(enforcementOf(ok(true))).toBe('STRICT_ENFORCED');
        expect(enforcementVerdict(ok(true))).toMatchObject({ mode: STRICT_ENFORCED, status: 'PASS' });
    });
    it('null is the server saying OFF: HOLD, never PASS', () => {
        expect(enforcementVerdict(ok(null))).toMatchObject({ mode: 'OFF', status: 'HOLD' });
    });
    it('false on a fresh account is FAIL, and its trace names one fixed refusal class with no ids (Sam, 12-18)', async () => {
        expect(enforcementVerdict(ok(false))).toMatchObject({ mode: 'REFUSED', status: 'FAIL' });
        const I1 = '11111111-1111-4111-8111-111111111111';
        const I2 = '22222222-2222-4222-8222-222222222222';
        // The sign-in race: the first document's admission is never closed, then a successor document of the same login is refused.
        const race = [call('open', true, I1, 'L1'), call('open', false, I2, 'L1')];
        expect(g0RefusalKind(race)).toBe('g0-refused-held-same-login-other-document');
        expect(instanceTrace(race)).toEqual([
            { op: 'open', status: 200, result: 'true', doc: 'first', login: 'new' },
            { op: 'open', status: 200, result: 'false', doc: 'later', login: 'same' },
        ]);
        expect(JSON.stringify(instanceTrace(race))).not.toMatch(/1111|2222|L1/);
        // A confirmed close of that document clears it; the refusal is then not the race.
        expect(g0RefusalKind([race[0], call('close', true, I1, 'L1'), race[1]])).toBe('g0-refused-unclassified');
        // Sign-out/sign-in: the old login held the slot.
        expect(g0RefusalKind([call('open', true, I1, 'L1'), call('open', false, I2, 'L2')])).toBe('g0-refused-held-prior-login');
        // The refused open itself was sent under an earlier login of this page.
        expect(g0RefusalKind([call('open', true, I1, 'L1'), call('open', true, I2, 'L2'), call('open', false, I2, 'L1')])).toBe('g0-refused-stale-login');
        // Nothing on this page was ever admitted.
        expect(g0RefusalKind([call('open', false, I1, 'L1')])).toBe('g0-refused-held-unseen');
        // No 200 false open: no class. Unknown logins never invent one.
        expect(g0RefusalKind([call('open', true, I1, 'L1')])).toBeNull();
        expect(g0RefusalKind([call('open', true, I1, null), call('open', false, I2, null)])).toBe('g0-refused-unclassified');
        // Sam, 12-18: the sign-in handoff, the app's actual admission path. Exact current login + same target + an ordered true
        // handoff after the refused open + the stable ready view is an admission (PASS, STRICT_ENFORCED); nothing weaker counts.
        const I3 = '33333333-3333-4333-8333-333333333333';
        const handoff = [call('open', true, I1, 'L1'), call('open', false, I2, 'L2'), call('release', true, I1, 'L2'), call('handoff', true, I2, 'L2')];
        const refusedOpen = handoff[1].read;
        expect(g0HandoffAdmitted(handoff, true)).toBe(true);
        expect(g0Verdict(refusedOpen, handoff, true, true)).toMatchObject({ mode: STRICT_ENFORCED, status: 'PASS', admittedBy: 'handoff' });
        expect(g0Verdict(refusedOpen, [...handoff, call('renew', true, I2, 'L2')], true, true)).toMatchObject({ status: 'PASS' });
        // Same handoff, view not ready (blocked, unknown, or one look only): FAIL with its own class, never a refusal class.
        for (const looks of [['ready', 'blocked'], ['unknown', 'ready'], ['ready']] as G0View[][]) {
            expect(g0UiReady(looks)).toBe(false);
            expect(g0Verdict(refusedOpen, handoff, true, g0UiReady(looks))).toMatchObject({ mode: 'REFUSED', status: 'FAIL', admittedBy: null });
        }
        expect(g0UiReady(['ready', 'ready'])).toBe(true);
        expect(g0UiReady(['checking', 'checking'])).toBe(false);
        // Sam, 12-18: a look is ready only on /session with the app's ready marker AND a visible Open Mic mic control. The global
        // Products menu (nav only, on every page) is not evidence; the transient Checking… shell is not terminal; a terminal
        // admission screen or the tab lock is blocked even if a control is also shown.
        const READY: G0ViewFacts = { onSession: true, appVisibleReady: true, sessionControl: true, admission: 'none', tabLock: false };
        expect(classifyG0View(READY)).toBe('ready');
        expect(classifyG0View({ ...READY, sessionControl: false })).toBe('unknown'); // nav only: Practice or another page
        expect(classifyG0View({ ...READY, onSession: false })).toBe('unknown');
        expect(classifyG0View({ ...READY, appVisibleReady: false })).toBe('unknown');
        expect(classifyG0View({ ...READY, sessionControl: false, admission: 'checking' })).toBe('checking');
        expect(classifyG0View({ ...READY, admission: 'terminal' })).toBe('blocked');
        expect(classifyG0View({ ...READY, tabLock: true })).toBe('blocked');
        expect(classifyG0View(null)).toBe('unknown');
        // AGENTS.md readiness contract: the live look's `appVisibleReady` is the shared `waitForAppVisibleReady` barrier (app boot,
        // the visible-ready marker, a shell with rendered text), never a private read of the marker alone.
        const spec = read('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const looks = spec.slice(spec.indexOf('async function readG0Views('), spec.indexOf('async function openOpenMic('));
        expect(spec).toContain("import { waitForAppVisibleReady } from '../e2e/helpers';");
        expect(looks).toContain('await waitForAppVisibleReady(page, 15_000).then(() => true, () => false)');
        expect(looks).not.toContain('data-app-visible-ready');
        // The barrier's own bound: Playwright's waitForFunction takes (predicate, arg, options), so the shell-text wait passes
        // `undefined` as its arg; `{ timeout }` in the arg slot would leave it unbounded (both markers, empty shell).
        const helpers = read('tests/e2e/helpers.ts');
        const barrier = helpers.slice(helpers.indexOf('export async function waitForAppVisibleReady('), helpers.indexOf('/** @deprecated Use waitForAppVisibleReady. */'));
        expect(barrier).toContain('return Boolean(shell) && visibleText.length > 0;\n  }, undefined, { timeout });');
        expect(barrier).not.toMatch(/\n {2}\}, \{ timeout \}\);/);
        expect(g0Verdict(refusedOpen, handoff, true, g0UiReady([classifyG0View({ ...READY, sessionControl: false }), classifyG0View(READY)])))
            .toMatchObject({ status: 'FAIL', admittedBy: null });
        expect(g0RefusalKind(handoff)).toBe('g0-handoff-not-ready');
        expect(instanceTrace(handoff).slice(-2)).toEqual([
            { op: 'release', status: 200, result: 'true', doc: 'first', login: 'same' },
            { op: 'handoff', status: 200, result: 'true', doc: 'later', login: 'same' },
        ]);
        // Each of these must not count, even with the ready view: it stays the refusal it was.
        const notAdmitted: InstanceCall[][] = [
            [...handoff.slice(0, 3), call('handoff', true, I2, 'L3')], // changed login
            [...handoff.slice(0, 3), call('handoff', true, I2, null)], // unreadable login
            [...handoff.slice(0, 3), call('handoff', true, I3, 'L2')], // other target
            [...handoff.slice(0, 3), call('handoff', true, I1, 'L2')], // stale target (the predecessor)
            [...handoff.slice(0, 3), call('handoff', false, I2, 'L2')], // refused handoff
            [...handoff.slice(0, 3), call('handoff', null, I2, 'L2')], // not an exact boolean
            [...handoff, call('renew', false, I2, 'L2')], // a later refusal
            [...handoff, call('handoff', true, I2, 'L2')], // a second handoff
            [handoff[0], handoff[1], call('release', false, I1, 'L2'), handoff[3]], // refused release
            [handoff[0], handoff[1], call('renew', true, I2, 'L2'), handoff[3]], // anything else between
            [handoff[0], call('open', false, I2, 'L1'), call('release', true, I1, 'L1'), call('handoff', true, I2, 'L1'), call('renew', true, I1, 'L2')], // not the current login
            [call('handoff', true, I2, 'L2'), call('open', false, I2, 'L2')], // handoff before the refusal
        ];
        for (const calls of notAdmitted) {
            expect(g0HandoffAdmitted(calls, true)).toBe(false);
            expect(g0Verdict(calls[calls.findLastIndex((c) => c.op === 'open')]?.read ?? refusedOpen, calls, true, true).status).not.toBe('PASS');
            expect(g0RefusalKind(calls)).not.toBe('g0-handoff-not-ready');
        }
        // An incomplete capture (dropped at the cap, or an unanswered call) cannot prove the handoff.
        expect(g0HandoffAdmitted(handoff, false)).toBe(false);
        expect(g0Verdict(refusedOpen, handoff, false, true)).toMatchObject({ status: 'FAIL', admittedBy: null });
        // The plain path is unchanged: an exact true admits without the view; null stays OFF/HOLD whatever the trace says.
        expect(g0Verdict(ok(true), [], false, null)).toMatchObject({ mode: STRICT_ENFORCED, status: 'PASS', admittedBy: 'open' });
        expect(g0Verdict(ok(null), handoff, true, true)).toMatchObject({ mode: 'OFF', status: 'HOLD', admittedBy: null });
        expect(g0RefusalKind(handoff, false)).toBe('g0-trace-incomplete');
        expect(g0RefusalKind([...handoff.slice(0, 2), call('release', true, I2, 'L2'), handoff[3]])).toBe('g0-pre-handoff-mismatch');
        expect(g0RefusalKind([...handoff.slice(0, 3), call('handoff', true, I3, 'L2')])).toBe('g0-handoff-target-mismatch');
        expect(g0RefusalKind([...handoff, call('renew', false, I2, 'L2')])).toBe('g0-post-handoff-mismatch');
        expect(G0_REFUSAL_KINDS).toHaveLength(10);
        let current = { latestOpen: refusedOpen, calls: handoff, complete: true };
        const snapshot = () => current;
        const settle = async () => {};
        expect((await captureG0Decision(settle, snapshot, async () => ['ready', 'ready'])).verdict.status).toBe('PASS');
        expect((await captureG0Decision(settle, snapshot, async () => null)).verdict).toMatchObject({ status: 'HOLD', mode: 'UNVERIFIED', admittedBy: null });
        // A page that answered, but without the view, is the product's own failure: FAIL, not HOLD. Neither presses Start.
        for (const views of [['unknown', 'unknown'], ['ready', 'unknown'], ['checking', 'checking'], ['blocked', 'blocked']] as const) {
            expect((await captureG0Decision(settle, snapshot, async () => views)).verdict).toMatchObject({ status: 'FAIL', mode: 'REFUSED', admittedBy: null });
        }
        // An initial timeout can latch even when all requests clear before the final drain.
        let clock = 0;
        let timedOut = false;
        const phases: string[] = [];
        const drain = async (phase: 'first' | 'final') => {
            const drained = await settleG0Trace(() => clock < 65, 60, () => clock, async ms => { clock += ms; });
            timedOut ||= !drained;
            phases.push(`${phase}:${drained ? 'settled' : 'timeout'}`);
        };
        const timedOutThenCleared = await captureG0Decision(drain,
            () => ({...snapshot(), complete: clock >= 65 && !timedOut}), async () => ['ready', 'ready']);
        expect(phases).toEqual(['first:timeout', 'final:settled']);
        expect(timedOutThenCleared.verdict).toMatchObject({status: 'FAIL', admittedBy: null});
        expect(timedOutThenCleared.evidence.g0RefusalKind).toBe('g0-trace-incomplete');
        const strict = read('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        const decided = strict.indexOf('await captureG0Decision('), stops = strict.indexOf("if (g0.mode !== 'STRICT_ENFORCED') return;");
        expect(decided).toBeGreaterThan(-1);
        expect(stops).toBeGreaterThan(decided);
        expect(strict.slice(decided, stops)).not.toMatch(/startFirstPrivateTake|\.click\(/);
        const late = call('open', false, I3, 'L2');
        const newHandoff = [...handoff, late, call('release', true, I2, 'L2'), call('handoff', true, I3, 'L2')];
        expect(g0HandoffAdmitted(newHandoff, true)).toBe(true);
        const shifted = await captureG0Decision(settle, snapshot, async () => {
            current = { latestOpen: late.read, calls: newHandoff, complete: true };
            return ['ready', 'ready'];
        });
        expect(shifted.verdict).toMatchObject({ status: 'FAIL', admittedBy: null });
        expect(shifted.evidence.g0RefusalKind).toBe('g0-handoff-not-ready');
        // Bounds and omission (Sam, 12-18): nothing on PASS; the last 12 calls otherwise; the class on FAIL only.
        const many = Array.from({ length: 20 }, (_, i) => call(i % 2 ? 'renew' : 'open', true, I1, 'L1')).concat(race[1]);
        expect(g0Evidence('PASS', many)).toEqual({});
        const failed = g0Evidence('FAIL', many);
        expect(INSTANCE_TRACE_CAP).toBe(12);
        expect(failed.traceA?.split(',')).toHaveLength(12);
        expect(failed.traceA?.split(',').at(-1)).toBe('open:200:false:later:same');
        expect(failed.traceA).not.toMatch(/1111|2222|L1/);
        expect(failed.g0RefusalKind).toBe('g0-refused-held-same-login-other-document');
        expect(g0Evidence('HOLD', many)).toEqual({ traceA: encodeInstanceTrace(instanceTrace(many)) });
        expect(encodeInstanceTrace([{ op: 'close', status: null, result: 'unobserved', doc: 'unknown', login: 'unknown' }]))
            .toBe('close:-:unobserved:unknown:unknown');
    });
    it.each([
        ['missing', null],
        ['unobserved', lost],
        ['string "true"', ok('true')],
        ['number 1', ok(1)],
        ['error body', ok({ code: '42501' })],
        ['true with a 201', { state: 'observed', status: 201, body: true, at: 0 } as RpcRead],
        ['true with a 500', { state: 'observed', status: 500, body: true, at: 0 } as RpcRead],
    ])('%s is UNVERIFIED and HOLD', (_label, r) => {
        expect(enforcementVerdict(r)).toMatchObject({ mode: 'UNVERIFIED', status: 'HOLD' });
    });
});

const refused = (over: Partial<RefusalObservation> = {}): RefusalObservation => ({
    opens: [ok(false)], admissionShown: true, occupiedCopyShown: true, appContentShown: false,
    micAcquisitions: 0, modelRequests: 0, a: { recording: true, liveTracks: 1 }, ...over,
});

const tab = (over: Partial<SameBrowserObservation> = {}): SameBrowserObservation => ({
    opens: [], localCopyShown: true, appContentShown: false, micAcquisitions: 0, modelRequests: 0, a: { recording: true, liveTracks: 1 }, ...over,
});

describe('G1 same-browser tab refused by this browser\'s own tab lock', () => {
    it('passes with the local wording, no admitted open, nothing started, A still recording', () => {
        expect(sameBrowserTabVerdict(tab()).status).toBe('PASS');
        expect(sameBrowserTabVerdict(tab({ opens: [ok(false)] })).status).toBe('PASS');
    });
    it.each<[string, Partial<SameBrowserObservation>, 'FAIL' | 'HOLD']>([
        ['the server admitted it', { opens: [ok(true)] }, 'FAIL'],
        ['an open unobserved', { opens: [lost] }, 'HOLD'],
        ['local wording missing', { localCopyShown: false }, 'FAIL'],
        ['page unreadable', { localCopyShown: null }, 'HOLD'],
        ['app controls rendered', { appContentShown: true }, 'FAIL'],
        ['microphone acquired', { micAcquisitions: 1 }, 'FAIL'],
        ['model requested', { modelRequests: 1 }, 'FAIL'],
        ['A stopped recording', { a: { recording: false, liveTracks: 0 } }, 'FAIL'],
    ])('negative control: %s', (_label, over, status) => {
        expect(sameBrowserTabVerdict(tab(over)).status).toBe(status);
    });
});

describe('G2 another device refused at the app boundary', () => {
    it('passes only with every open false, the occupied screen, nothing started, and A still recording', () => {
        expect(refusedAtBoundaryVerdict('another device', refused()).status).toBe('PASS');
        expect(refusedAtBoundaryVerdict('Try again', refused({ opens: [ok(false), ok(false)] })).status).toBe('PASS');
    });
    it.each<[string, Partial<RefusalObservation>, 'FAIL' | 'HOLD']>([
        ['one open admitted (true) among refusals', { opens: [ok(false), ok(true)] }, 'FAIL'],
        ['admitted after a lost answer', { opens: [lost, ok(true)] }, 'FAIL'],
        ['admitted before a lost answer', { opens: [ok(true), lost] }, 'FAIL'],
        ['admitted after an OFF answer', { opens: [ok(null), ok(true)] }, 'FAIL'],
        ['admitted before an OFF answer', { opens: [ok(true), ok(null)] }, 'FAIL'],
        ['no open observed', { opens: [] }, 'HOLD'],
        ['an open answered OFF (null)', { opens: [ok(null)] }, 'HOLD'],
        ['an open unobserved', { opens: [ok(false), lost] }, 'HOLD'],
        ['admission screen missing', { admissionShown: false }, 'FAIL'],
        ['occupied copy missing', { occupiedCopyShown: false }, 'FAIL'],
        ['app controls rendered behind the refusal', { appContentShown: true }, 'FAIL'],
        ['page unreadable', { admissionShown: null }, 'HOLD'],
        ['microphone acquired', { micAcquisitions: 1 }, 'FAIL'],
        ['model requested', { modelRequests: 2 }, 'FAIL'],
        ['mic activity unobserved', { micAcquisitions: null }, 'HOLD'],
        ['A stopped recording', { a: { recording: false, liveTracks: 0 } }, 'FAIL'],
        ['A recording with no live track', { a: { recording: true, liveTracks: 0 } }, 'FAIL'],
        ['A unreadable', { a: { recording: null, liveTracks: null } }, 'HOLD'],
    ])('negative control: %s', (_label, over, status) => {
        expect(refusedAtBoundaryVerdict('another device', refused(over)).status).toBe(status);
    });
});

// Nightly 52581830652: both second-device rows held and the published result named no cause.
describe('a refusal row that does not pass says why, and a lost answer is never a refusal', () => {
    const gone = (reason: string): RpcRead => ({ state: 'unobserved', reason });
    it.each<[string, Partial<RefusalObservation>, 'FAIL' | 'HOLD', string]>([
        ['request cut off', { opens: [gone(REQUEST_FAILED), ok(false)] }, 'HOLD', 'request_failed'],
        ['body unreadable', { opens: [ok(false), gone('the response body could not be read')] }, 'HOLD', 'answer_body_unread'],
        ['body late', { opens: [gone('the response body did not arrive in time')] }, 'HOLD', 'answer_body_late'],
        ['no answer at all', { opens: [] }, 'HOLD', 'no_answer_seen'],
        ['server error body', { opens: [{ state: 'observed', status: 500, body: { message: 'x' }, at: 1 }] }, 'HOLD', 'answer_not_boolean'],
        ['enforcement off', { opens: [ok(null)] }, 'HOLD', 'enforcement_off'],
        ['admitted', { opens: [ok(true)] }, 'FAIL', 'admitted'],
        ['screen missing', { admissionShown: false }, 'FAIL', 'refusal_screen_missing'],
        ['first browser stopped', { a: { recording: false, liveTracks: 0 } }, 'FAIL', 'first_browser_stopped'],
    ])('%s', (_label, over, status, reason) => {
        expect(refusedAtBoundaryVerdict('another device', refused(over))).toMatchObject({ status, reason });
    });
    it('a pass names no reason', () => expect(refusedAtBoundaryVerdict('another device', refused())).not.toHaveProperty('reason'));
    it('the second device sees its first answer before it is sent to another page', () => {
        const spec = readFileSync(path.resolve(__dirname, '../live/rwt-abandon-and-two-tabs.live.spec.ts'), 'utf8');
        const step = spec.slice(spec.indexOf('// G2: another device, signed in normally'), spec.indexOf("const g2 = refusedAtBoundaryVerdict('another device'"));
        const at = ['const rpcB = recordInstanceRpc(deviceB);', 'await owner.signInOn(deviceB);', 'getByText(OCCUPIED_COPY, { exact: true }).waitFor(', 'await rpcB.settle();', "await deviceB.goto('/session'"].map((t) => step.indexOf(t));
        expect(at.every((x) => x > 0)).toBe(true);
        expect([...at].sort((x, y) => x - y)).toEqual(at);
    });
});

// Sam, 12-29: the two phases are told apart by the request each one sent, not by when an answer arrives.
describe('each refusal phase is judged by its own requests', () => {
    const RETRY = 100;
    const verdict = (ledger: ReturnType<typeof openLedger>, from: number) => refusedAtBoundaryVerdict('Try again', refused({ opens: ledger.reads(from) }));
    it('a late answer to the first load is not a fresh Try again refusal', () => {
        const ledger = openLedger(); const first = {}; const retry = {};
        ledger.sent(first, 10); ledger.sent(retry, 101);
        ledger.answered(first, ok(false, 150));
        expect(ledger.complete(RETRY)).toBe(false);
        expect(verdict(ledger, RETRY)).toMatchObject({ status: 'HOLD', reason: 'no_answer_seen' });
        ledger.answered(retry, ok(false, 160));
        expect(ledger.complete(RETRY)).toBe(true);
        expect(verdict(ledger, RETRY).status).toBe('PASS');
    });
    it('a Try again that sent nothing holds, even with an earlier refusal arriving late', () => {
        const ledger = openLedger(); const first = {};
        ledger.sent(first, 10); ledger.answered(first, ok(false, 150));
        expect(ledger.complete(RETRY)).toBe(false);
        expect(verdict(ledger, RETRY)).toMatchObject({ status: 'HOLD', reason: 'no_answer_seen' });
    });
    it('a first request that failed belongs to the first phase only, and an admission in either phase fails it', () => {
        const ledger = openLedger(); const first = {}; const retry = {};
        ledger.sent(first, 10); ledger.answered(first, { state: 'unobserved', reason: REQUEST_FAILED });
        expect(verdict(ledger, 0)).toMatchObject({ status: 'HOLD', reason: 'request_failed' });
        ledger.sent(retry, 101); ledger.answered(retry, ok(true, 160));
        expect(verdict(ledger, RETRY)).toMatchObject({ status: 'FAIL', reason: 'admitted' });
        expect(verdict(ledger, 0)).toMatchObject({ status: 'FAIL', reason: 'admitted' });
    });
    it('the live check records each request as it is sent and reads the phase from that record', () => {
        const spec = read('tests/live/rwt-abandon-and-two-tabs.live.spec.ts');
        expect(spec).toContain('if (into === log.opens) openRequests.sent(request, Date.now());');
        expect(spec).toContain('openRequests.answered(response.request(), read);');
        expect(spec).toContain('openRequests.answered(request, read);');
        expect(spec).toContain('opens: rpc.openRequests.reads(from),');
    });
});

const A = '11111111-1111-4111-8111-111111111111';
const OLD = '22222222-2222-4222-8222-222222222222';
const as = (r: RpcRead, instance: string | null): RpcRead => ({ ...r, instance });
const http = (status: number, body: unknown, at: number, instance: string | null = A): RpcRead => ({ state: 'observed', status, body, at, instance });

describe('G4 entry only after a confirmed close of A\'s own instance, never on a lapse', () => {
    const held = [as(ok(true, 0), A), as(ok(true, 15_000), A)];
    const good = { held, handoffs: [] as RpcRead[], closes: [http(401, { code: 'PGRST301' }, 19_000), http(200, true, 20_000)], opens: [ok(false, 10_000), ok(true, 21_000)], admitted: true };
    it('passes: an authenticated true close of A\'s instance (after a 401), entry after it and well before the lapse', () => {
        const v = admittedAfterCloseVerdict(good);
        expect(v.status).toBe('PASS');
        expect(v.evidence).toMatchObject({ instanceKnown: true, closeAnswers: 2, unauthenticatedCloses: 1, closeConfirmed: true, openedBeforeClose: 0, admittingOpens: 1 });
        expect(v.evidence.lapseMarginMs).toBe(15_000 + SLOT_DEADLINE_MS - 21_000);
    });
    // Hosted J6 run 50745118765 on 2d64f091: the reopen-by-id reload gave A a new instance, refused on open while its
    // predecessor held the slot and then admitted by A's own same-login handoff. A's sign-out closed that CURRENT instance.
    describe('after a reload, the handoff names A\'s current instance', () => {
        const NEW = '33333333-3333-4333-8333-333333333333';
        const reloaded = {
            held: [as(ok(true, 0), A), as(ok(true, 15_000), A), as(ok(false, 30_000), NEW)],
            handoffs: [as(ok(true, 30_500), NEW)],
            closes: [http(200, true, 40_000, NEW)], opens: [ok(false, 10_000), ok(true, 41_000)], admitted: true,
        };
        it('passes: A\'s close of the handed-off instance is the release', () => {
            const v = admittedAfterCloseVerdict(reloaded);
            expect(v.status).toBe('PASS');
            expect(v.evidence).toMatchObject({ closeAnswers: 1, closeConfirmed: true, openedBeforeClose: 0, firstBrowserLastSlotAnswer: 'verified', firstBrowserClose: 'verified' });
            expect(v.evidence.lapseMarginMs).toBe(30_500 + SLOT_DEADLINE_MS - 41_000);
        });
        it('control: ignoring the handoff reproduces the hosted HOLD exactly', () => {
            const v = admittedAfterCloseVerdict({ ...reloaded, handoffs: [] });
            expect(v.status).toBe('HOLD');
            expect(v.evidence).toMatchObject({ instanceKnown: true, closeAnswers: 0, unauthenticatedCloses: 0, closeConfirmed: false,
                openedBeforeClose: 1, admittingOpens: 1, lapseMarginMs: -1, firstBrowserLastSlotAnswer: 'refused', firstBrowserClose: 'unverified' });
        });
        it('control: a refused handoff does not move the slot, and a close of the predecessor alone still does not count', () => {
            expect(admittedAfterCloseVerdict({ ...reloaded, handoffs: [as(ok(false, 30_500), NEW)] }).status).toBe('HOLD');
            expect(admittedAfterCloseVerdict({ ...reloaded, closes: [http(200, true, 40_000, A)] }).status).toBe('HOLD');
        });
        it('control: entry before the close of the handed-off instance is still FAIL', () => {
            expect(admittedAfterCloseVerdict({ ...reloaded, opens: [ok(true, 39_999)] }).status).toBe('FAIL');
        });
    });
    it('FAIL: admitted before the close was confirmed', () => {
        expect(admittedAfterCloseVerdict({ ...good, opens: [ok(true, 19_999)] }).status).toBe('FAIL');
    });
    it('HOLD: a true close of ANOTHER instance does not count', () => {
        expect(admittedAfterCloseVerdict({ ...good, closes: [http(200, true, 20_000, OLD)] }).status).toBe('HOLD');
    });
    it('HOLD: A\'s admitted instance unknown', () => {
        expect(admittedAfterCloseVerdict({ ...good, held: [as(ok(true, 0), null)] }).status).toBe('HOLD');
        expect(admittedAfterCloseVerdict({ ...good, held: [] }).status).toBe('HOLD');
    });
    it('HOLD: no close observed', () => {
        expect(admittedAfterCloseVerdict({ ...good, closes: [] }).status).toBe('HOLD');
    });
    it.each([
        ['only a 401', http(401, { code: 'PGRST301' }, 20_000)],
        ['false (refused while recording)', http(200, false, 20_000)],
        ['null', http(200, null, 20_000)],
        ['true with a 500', http(500, true, 20_000)],
        ['unobserved', { state: 'unobserved', reason: 'gone', instance: A } as RpcRead],
    ])('HOLD: close answered %s is not a confirmed close', (_label, close) => {
        expect(admittedAfterCloseVerdict({ ...good, closes: [close] }).status).toBe('HOLD');
    });
    it('HOLD: entry too near the slot\'s own deadline (could be a lapse, not the close)', () => {
        const late = 15_000 + SLOT_DEADLINE_MS - LAPSE_MARGIN_MS + 1;
        expect(admittedAfterCloseVerdict({ ...good, opens: [ok(true, late)] }).status).toBe('HOLD');
    });
    it('FAIL: confirmed close but Try again still refused', () => {
        expect(admittedAfterCloseVerdict({ ...good, opens: [ok(false, 21_000)], admitted: false }).status).toBe('FAIL');
    });
    it('FAIL: server admitted but the page stayed on the admission screen; HOLD if unreadable', () => {
        expect(admittedAfterCloseVerdict({ ...good, admitted: false }).status).toBe('FAIL');
        expect(admittedAfterCloseVerdict({ ...good, admitted: null }).status).toBe('HOLD');
    });
});

describe('G4 report-only observation categories (#2272 item 4): never a verdict input, no instance/timing detail', () => {
    const held = [as(ok(true, 0), A), as(ok(true, 15_000), A)];
    const good = { held, handoffs: [] as RpcRead[], closes: [http(401, { code: 'PGRST301' }, 19_000), http(200, true, 20_000)], opens: [ok(false, 10_000), ok(true, 21_000)], admitted: true };
    const verdictOnly = (v: ReturnType<typeof admittedAfterCloseVerdict>) => {
        const rest: Partial<typeof v.evidence> = { ...v.evidence };
        delete rest.firstBrowserLastSlotAnswer;
        delete rest.firstBrowserClose;
        return { status: v.status, detail: v.detail, evidence: rest };
    };

    it.each([
        ['missing: no slot answer observed', [] as RpcRead[], 'missing'],
        ['verified: the last observed answer is an exact 200 true', held, 'verified'],
        ['refused: the last observed answer is an exact 200 false', [...held, http(200, false, 16_000)], 'refused'],
        ['unverified: the last observed answer was a 401', [...held, http(401, { code: 'PGRST301' }, 16_000)], 'unverified'],
        ['unverified: the last observed answer was a string "true"', [...held, http(200, 'true', 16_000)], 'unverified'],
        ['unverified: the last answer arrived without its body', [...held, { state: 'unobserved', reason: 'gone', instance: A, at: 16_000 } as RpcRead], 'unverified'],
        ['the LAST observed answer decides, not the order received', [http(200, false, 16_000), ...held], 'refused'],
    ])('slot answer %s', (_label, h, expected) => {
        expect(lastSlotAnswerObservation(h)).toBe(expected);
        expect(admittedAfterCloseVerdict({ ...good, held: h }).evidence.firstBrowserLastSlotAnswer).toBe(expected);
    });

    it('an unreadable later answer (readRpc\'s untimed result) makes the last answer unverified, never an earlier verified', async () => {
        const unreadable = await readRpc({ status: () => 200, text: async () => { throw new Error('gone'); } }, () => 16_000, A);
        expect(unreadable.state).toBe('unobserved');
        for (const h of [[...held, unreadable], [unreadable, ...held], [as(ok(false, 0), A), unreadable]]) {
            expect(lastSlotAnswerObservation(h)).toBe('unverified');
            expect(admittedAfterCloseVerdict({ ...good, held: h }).evidence.firstBrowserLastSlotAnswer).toBe('unverified');
        }
        const notJson = await readRpc({ status: () => 200, text: async () => 'not json' }, () => 16_000, A);
        expect(lastSlotAnswerObservation([...held, notJson])).toBe('unverified');
    });

    it.each([
        ['verified: the first browser\'s own close confirmed', good.closes, 'verified'],
        ['unverified: only a 401 close observed', [http(401, { code: 'PGRST301' }, 20_000)], 'unverified'],
        ['unverified: a true close of ANOTHER instance', [http(200, true, 20_000, OLD)], 'unverified'],
        ['missing: no close observed', [] as RpcRead[], 'missing'],
    ])('close %s', (_label, closes, expected) => {
        expect(admittedAfterCloseVerdict({ ...good, closes }).evidence.firstBrowserClose).toBe(expected);
    });

    it('negative control: a later refused/unverified slot answer changes ONLY the report field; status, detail and every prior evidence field are identical', () => {
        for (const base of [good, { ...good, closes: [] }, { ...good, opens: [ok(true, 19_999)] }, { ...good, held: [as(ok(true, 0), null)] }]) {
            const before = admittedAfterCloseVerdict(base);
            for (const extra of [http(200, false, 16_000), http(401, { code: 'PGRST301' }, 16_000), http(500, true, 16_000)]) {
                const after = admittedAfterCloseVerdict({ ...base, held: [...base.held, extra] });
                expect(verdictOnly(after)).toEqual(verdictOnly(before));
            }
        }
    });

    it('negative control: missing/unverified observations never turn a HOLD into a FAIL or a PASS', () => {
        const noClose = admittedAfterCloseVerdict({ ...good, closes: [], held: [...held, http(200, false, 16_000)] });
        expect(noClose.status).toBe('HOLD');
        expect(noClose.evidence).toMatchObject({ firstBrowserLastSlotAnswer: 'refused', firstBrowserClose: 'missing' });
    });

    it('the receipt carries only the fixed category words: no instance id, timestamp or body', () => {
        const v = admittedAfterCloseVerdict({ ...good, held: [...held, http(200, false, 16_000)] });
        expect(SLOT_ANSWER_OBSERVATIONS).toContain(v.evidence.firstBrowserLastSlotAnswer);
        expect(CLOSE_OBSERVATIONS).toContain(v.evidence.firstBrowserClose);
        const text = JSON.stringify({ a: v.evidence.firstBrowserLastSlotAnswer, c: v.evidence.firstBrowserClose });
        expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
        expect(text).not.toMatch(/\d/);
    });
});

describe('G4b the other device stays signed in through one normal refresh', () => {
    it('passes on a 200 refresh, a kept session and the app reached', () => {
        expect(staysSignedInVerdict({ refreshes: [200], signedIn: true, reachesApp: true }).status).toBe('PASS');
    });
    it.each<[string, Parameters<typeof staysSignedInVerdict>[0], 'FAIL' | 'HOLD']>([
        ['refresh refused (revoked by A\'s global sign-out)', { refreshes: [400], signedIn: false, reachesApp: false }, 'FAIL'],
        ['no refresh sent', { refreshes: [], signedIn: true, reachesApp: true }, 'HOLD'],
        ['refresh unobserved', { refreshes: null, signedIn: true, reachesApp: true }, 'HOLD'],
        ['session lost after a 200', { refreshes: [200], signedIn: false, reachesApp: true }, 'FAIL'],
        ['app not reached after a 200', { refreshes: [200], signedIn: true, reachesApp: false }, 'FAIL'],
        ['unreadable after refresh', { refreshes: [200], signedIn: null, reachesApp: true }, 'HOLD'],
    ])('negative control: %s', (_label, o, status) => {
        expect(staysSignedInVerdict(o).status).toBe(status);
    });
});

describe('G4c A\'s login revoked on the server, scoped to it alone', () => {
    const local = { status: 204, scope: 'local' };
    const revoked = { status: 400, code: 'refresh_token_not_found' } as const;
    it('passes on an accepted local-scope logout and an explicit revoked-session rejection', () => {
        expect(serverSignOutVerdict({ logouts: [local], priorRefresh: revoked }).status).toBe('PASS');
        expect(serverSignOutVerdict({ logouts: [{ status: 401, scope: 'local' }, local], priorRefresh: { status: 403, code: 'session_not_found' } }).status).toBe('PASS');
    });
    it.each<[string, Parameters<typeof serverSignOutVerdict>[0], 'FAIL' | 'HOLD']>([
        ['no logout reached the server (storage cleared first)', { logouts: [], priorRefresh: { status: 200, code: 'none' } }, 'FAIL'],
        ['logout refused', { logouts: [{ status: 401, scope: 'local' }], priorRefresh: revoked }, 'FAIL'],
        ['logout scoped global (signs every device out)', { logouts: [{ status: 204, scope: 'global' }], priorRefresh: revoked }, 'FAIL'],
        ['logout with no scope', { logouts: [{ status: 204, scope: null }], priorRefresh: revoked }, 'FAIL'],
        ['2xx logout but the old login still refreshes', { logouts: [local], priorRefresh: { status: 200, code: 'none' } }, 'FAIL'],
        ['probe could not run / no answer', { logouts: [local], priorRefresh: null }, 'HOLD'],
        ['rate limited (429)', { logouts: [local], priorRefresh: { status: 429, code: 'other' } }, 'HOLD'],
        ['generic 400 with another code', { logouts: [local], priorRefresh: { status: 400, code: 'other' } }, 'HOLD'],
        ['400 with no code', { logouts: [local], priorRefresh: { status: 400, code: 'none' } }, 'HOLD'],
        ['server error', { logouts: [local], priorRefresh: { status: 500, code: 'none' } }, 'HOLD'],
        ['logouts unobserved', { logouts: null, priorRefresh: revoked }, 'HOLD'],
    ])('negative control: %s', (_label, o, status) => {
        expect(serverSignOutVerdict(o).status).toBe(status);
    });
    it('revokedCodeOf keeps only the two explicit codes; everything else is other/none', () => {
        expect(revokedCodeOf({ error_code: 'refresh_token_not_found' })).toBe('refresh_token_not_found');
        expect(revokedCodeOf({ error_code: 'session_not_found' })).toBe('session_not_found');
        expect(revokedCodeOf({ error_code: 'over_request_rate_limit' })).toBe('other');
        expect(revokedCodeOf({ error_code: 'refresh_token_already_used' })).toBe('other');
        expect(revokedCodeOf({ msg: 'x' })).toBe('none');
        expect(revokedCodeOf(null)).toBe('none');
    });
});

describe('requestInstance', () => {
    it('reads only a UUID-shaped p_instance_id; requestLogin reads only the bearer session_id claim; J1.e names the page\'s own admitted instance', async () => {
        const jwt = (claims: object) => `Bearer h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
        expect(requestLogin(jwt({ session_id: 'abc', sub: 'u' }))).toBe('abc');
        for (const bad of [undefined, '', 'Bearer x', jwt({ sub: 'u' }), jwt({ session_id: 7 }), 'Bearer a.!!!.c']) expect(requestLogin(bad)).toBeNull();
        expect(requestInstance(JSON.stringify({ p_instance_id: A }))).toBe(A);
        expect(requestInstance(JSON.stringify({ p_instance_id: 'x' }))).toBe(null);
        expect(requestInstance(null)).toBe(null);
        expect(requestInstance('not json')).toBe(null);
        const OTHER = '22222222-2222-4222-8222-222222222222';
        // J1.e: the page's own instance comes from a renewal the server answered true, never a refused one or an open.
        const answer = (rpc: string, instance: string, body: unknown, status = 200) => ({ url: () => `https://p.example/rest/v1/rpc/${rpc}`,
            status: () => status, json: async () => body, request: () => ({ postData: () => JSON.stringify({ p_instance_id: instance }) }) });
        const pageOf = (answers: ReturnType<typeof answer>[]) => ({ waitForResponse: async (matches: (r: never) => Promise<boolean>) => {
            for (const a of answers) if (await matches(a as never)) return a;
            throw new Error('timeout');
        } }) as never;
        const refused = [answer('open_app_instance', OTHER, true), answer('renew_app_instance', OTHER, false), answer('renew_app_instance', OTHER, true, 403)];
        expect(await admittedInstance(pageOf(refused))).toBeNull();
        expect(await admittedInstance(pageOf([...refused, answer('renew_app_instance', A, true)]))).toBe(A);
        // The save and coaching calls carry it; the start check does not need it; with none, neither call is sent.
        const plan = makeTrialRefusalPlan({ origin: 'https://yxlapjuovrsvjswkwnrk.supabase.co', expectedRelease: 'a'.repeat(40), ownedAccount: A,
            saveRequestId: randomUUID(), coachingRequestId: randomUUID(), ownedSavedTake: randomUUID() });
        const sent: [string, string | undefined][] = [];
        let answered = 'session_not_found';
        vi.stubGlobal('location', { origin: 'https://speaksharp-public.vercel.app' });
        vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ access_token: 't', user: { id: A } }) });
        vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string> }) => {
            sent.push([url.split('/').pop()!, init.headers['x-speaksharp-app-instance']]);
            return { status: 200, json: async () => ({ can_start: false, error: 'trial_expired', code: answered }) };
        });
        const page = { evaluate: (run: (arg: unknown) => unknown, arg: unknown) => run(arg) } as never;
        const observe = (appInstance: string | null) => observeOwnedExpiryRefusals({ page, plan, anonKey: 'k', appInstance,
            saveAuthorized: true, coachingAuthorized: true });
        try {
            expect(await observe(null)).toMatchObject({ start: { status: 200 }, save: null, coaching: null });
            // PO 12-20: the wall's "session not found" keeps its own code; any other code stays unnamed.
            expect(await observe(OTHER)).toMatchObject({ save: { status: 200 }, coaching: { status: 200, body: { code: 'session_not_found' } } });
            answered = 'a planted code';
            expect(await observe(OTHER)).toMatchObject({ coaching: { body: { code: 'other' } } });
        } finally { vi.unstubAllGlobals(); }
        expect(sent).toEqual([['check_usage_limit', undefined], ['check_usage_limit', undefined],
            ['create_session_and_update_usage', OTHER], ['get-ai-suggestions', OTHER], ['check_usage_limit', undefined],
            ['create_session_and_update_usage', OTHER], ['get-ai-suggestions', OTHER]]);
    });
});

describe('readRpc', () => {
    it('stamps the time before awaiting the body, and parses exact JSON', async () => {
        let clock = 10;
        const r = await readRpc({ status: () => 200, text: async () => { clock = 99; return 'true'; } }, () => clock);
        expect(r).toEqual({ state: 'observed', status: 200, body: true, at: 10, instance: null });
        expect(await readRpc({ status: () => 200, text: async () => 'null' })).toMatchObject({ body: null });
    });
    it('an unreadable or non-JSON body is unobserved, never a value', async () => {
        expect((await readRpc({ status: () => 200, text: async () => { throw new Error('gone'); } })).state).toBe('unobserved');
        expect((await readRpc({ status: () => 200, text: async () => 'not json' })).state).toBe('unobserved');
        // A body that never arrives ends the read, keeps when its answer came, and proves nothing.
        const never = await readRpc({ status: () => 200, text: () => new Promise<string>(() => undefined) }, () => 7, 'I', 5);
        expect(never).toEqual({ state: 'unobserved', reason: 'the response body did not arrive in time', instance: 'I', at: 7 });
        expect(bodyTimedOut(never)).toBe(true);
        // The newest answer decides even while unread, so an older accepted open never stands in for it; nor does a read that lands later.
        const newest: { at: number; instance: string | null; read?: RpcRead } = { at: 9, instance: 'I' };
        const answered = [{ at: 1, instance: 'I', read: ok(true, 1) }, newest];
        const handedOff = [['open', true, 'I1', 'L1'], ['open', false, 'I2', 'L2'], ['release', true, 'I1', 'L2'], ['handoff', true, 'I2', 'L2']].map(([op, body, instance, login]) => call(op as InstanceCall['op'], body, instance as string, login as string));
        const decide = () => captureG0Decision(async () => { await settleWithin([new Promise(() => undefined)], 5); },
            () => ({ latestOpen: newestOpen(answered, []), calls: [], complete: true }), async () => ['ready', 'ready']);
        const held = await decide();
        expect(held.verdict).toMatchObject({ status: 'HOLD', admittedBy: null });
        newest.read = ok(true, 9);
        expect(held.verdict.status).toBe('HOLD');
        newest.read = never;
        expect((await decide()).verdict.status).toBe('HOLD');
        expect(newestOpen([answered[0]!], [lost])).toEqual(ok(true, 1));
        // A page that never answered leaves its view unread: HOLD, and only where the strict handoff would otherwise have decided.
        expect(await captureG0Decision(async () => undefined, () => ({ latestOpen: ok(false), calls: [], complete: true }), async () => null)).toMatchObject({ verdict: { status: 'FAIL' } });
        // Each look keeps its last ANSWER: a page that answered without the view and then hung is FAIL; one with no answer is HOLD.
        const noView: G0ViewFacts = { onSession: true, appVisibleReady: true, sessionControl: false, admission: 'none', tabLock: false };
        const shown: G0ViewFacts = { ...noView, sessionControl: true };
        const looked = async (...answers: Array<G0ViewFacts | null | 'hangs'>) => {
            const waits = new Set<G0Wait>(); let i = 0;
            const read = () => { const a = answers[Math.min(i, answers.length - 1)]; i += 1; return a === 'hangs' ? new Promise<null>(() => undefined) : Promise.resolve(a); };
            const views = await g0Looks({ appReady: async () => true, read, pause: () => new Promise((r) => setTimeout(r, 1)) }, waits, 60);
            const status = g0Verdict(ok(false), handedOff, true, views === null ? 'unread' : g0UiReady(views)).status;
            return { views, status, waits: [...waits] };
        };
        expect(await looked(shown)).toEqual({ views: ['ready', 'ready'], status: 'PASS', waits: [] });
        expect(await looked(noView, 'hangs')).toMatchObject({ views: null, status: 'HOLD' }); // the second look was wholly unread
        expect(await looked(noView, 'hangs', noView, 'hangs')).toEqual({ views: ['unknown', 'unknown'], status: 'FAIL', waits: [] });
        expect(await looked(shown, null, noView, 'hangs')).toEqual({ views: ['ready', 'unknown'], status: 'FAIL', waits: [] });
        expect(await looked('hangs')).toEqual({ views: null, status: 'HOLD', waits: ['g0-page-read-timeout'] });
        expect(await looked(null)).toEqual({ views: null, status: 'HOLD', waits: [] });
        expect([await settleWithin([new Promise(() => undefined)], 5), await settleWithin([Promise.reject(new Error('x'))], 5_000)]).toEqual([false, true]);
    });
});

describe('pins against the product', () => {
    const component = read('frontend/src/components/AccountAppInstance.tsx');
    const service = read('frontend/src/services/appInstance.ts');
    it('the admission screen test id and occupied wording are the component\'s own', () => {
        expect(component).toContain(`data-testid="${ADMISSION_TEST_ID}"`);
        // J5.c: the occupied wording lives in appInstance.ts and the screen renders it whole.
        expect(component).toContain('<p>{APP_INSTANCE_OCCUPIED_MESSAGE}</p>');
        expect(APP_INSTANCE_OCCUPIED_MESSAGE).toBe(OCCUPIED_COPY);
    });
    it('J5.c: the occupied wording is truthful for a place still open and a tab just closed, names no place, and offers no take-over', () => {
        expect(OCCUPIED_COPY).toMatch(/open elsewhere on your account, or was just closed/);
        // J1.e (#2119): the first refusal keeps asking, so a just-closed tab clears with no press; a place still open needs
        // closing there, and Try again asks at once.
        expect(OCCUPIED_COPY).toMatch(/If it was just closed, this page opens by itself once it clears, usually within about 90 seconds\./);
        expect(OCCUPIED_COPY).toMatch(/If it’s still open, close it there, then press Try again\.$/);
        expect(OCCUPIED_COPY).not.toMatch(/wait about 90 seconds, then try again/);
        expect(OCCUPIED_COPY).not.toMatch(/another device|this browser|take over|takeover/i);
        // The wait it names covers the server's own bound: a closed tab's slot clears at its deadline.
        expect(SLOT_DEADLINE_MS).toBe(90_000);
    });
    it('the same-browser wording is the browser tab lock\'s own', () => {
        expect(read('frontend/src/components/SingleBrowserInstance.tsx')).toContain(`<p>${SAME_BROWSER_COPY}</p>`);
    });
    it('the RPC patterns match the operations the client sends', () => {
        for (const op of ['open_app_instance', 'close_app_instance']) expect(service).toContain(`'${op}'`);
        expect(OPEN_RPC.test('https://x.supabase.co/rest/v1/rpc/open_app_instance')).toBe(true);
        expect(OPEN_RPC.test('https://x.supabase.co/rest/v1/rpc/renew_app_instance')).toBe(false);
        expect(CLOSE_RPC.test('https://x.supabase.co/rest/v1/rpc/close_app_instance')).toBe(true);
        expect(CLOSE_RPC.test('https://x.supabase.co/rest/v1/rpc/close_app_instance?x=1')).toBe(false);
    });
    it('the suite and meta names are the ones the runner binds', () => {
        const sequence = read('tools/cloud-test/nightly/regression-sequence.cjs');
        expect(sequence).toContain(`'${ONE_INSTANCE_SUITE}': ['J6']`);
        expect(sequence).toContain(`key: '${ONE_INSTANCE_META_KEY}', value: '${STRICT_ENFORCED}'`);
    });
});

describe('G0 trace drain', () => {
    const testClock = () => {
        let time = 0;
        const sleeps: number[] = [];
        return { now: () => time, sleeps, pause: async (ms: number) => { time += ms; sleeps.push(ms); } };
    };
    it('does not wait for an already complete trace', async () => {
        const { now, sleeps, pause } = testClock();
        expect(await settleG0Trace(() => false, 100, now, pause)).toBe(true);
        expect(sleeps).toEqual([]);
    });
    it('drains an unanswered request and its body, including work arriving during the drain', async () => {
        const { now, pause } = testClock();
        const pending = () => now() < 50 || (now() >= 25 && now() < 75) || (now() >= 50 && now() < 125);
        expect(await settleG0Trace(pending, 150, now, pause)).toBe(true);
        expect(now()).toBe(125);
    });
    it('does not extend its deadline for a request that does not settle', async () => {
        const { now, sleeps, pause } = testClock();
        expect(await settleG0Trace(() => true, 60, now, pause)).toBe(false);
        expect(sleeps).toEqual([25, 25, 10]);
    });
    it('refuses a clock overshoot even when the final request then appears settled', async () => {
        let time = 0;
        expect(await settleG0Trace(() => time < 65, 60, () => time, async ms => { time += ms + 50; })).toBe(false);
        expect(time).toBe(75);
    });
});

describe('G0 diagnostic (Sam, 20 Dec): did tab A load a new document after an unanswered call was sent', () => {
    it('classes a document by its path only, from the closed set', () => {
        expect(g0PageKind('https://app.test/auth/signin?next=/session#x')).toBe('signin');
        expect(g0PageKind('https://app.test/auth/signup/')).toBe('signup');
        expect(g0PageKind('https://app.test/session')).toBe('session');
        expect(g0PageKind('https://app.test/')).toBe('home');
        expect(g0PageKind('https://app.test/account')).toBe('other');
        expect(g0PageKind('not a url')).toBe('other');
        for (const u of ['https://a.test/auth/signin', 'https://a.test/x/y', 'about:blank']) expect(G0_PAGE_KINDS).toContain(g0PageKind(u));
    });
    it('synthetic: two closes sent on the signed-out page, then the sign-in page loaded, are after-load-seen, to signin', () => {
        // SYNTHETIC history shaped like run 50672132865's two unanswered closes; that run's navigation history is unproven.
        // signup (1) loaded, then two closes sent on it, then /auth/signin (2) and /session (3) loaded.
        expect(g0UnansweredLeave([1, 1], 3, ['signup', 'signin', 'session']))
            .toEqual({ g0UnansweredAfterLoadSeen: 2, g0UnansweredNoLoadSeen: 0, g0LeaveTo: 'signin' });
    });
    it('control: calls sent on the document still loaded are no-load-seen, and no observed load is none', () => {
        expect(g0UnansweredLeave([3, 3], 3, ['signup', 'signin', 'session']))
            .toEqual({ g0UnansweredAfterLoadSeen: 0, g0UnansweredNoLoadSeen: 2, g0LeaveTo: 'none' });
        expect(g0UnansweredLeave([], 3, ['signup', 'signin', 'session']))
            .toEqual({ g0UnansweredAfterLoadSeen: 0, g0UnansweredNoLoadSeen: 0, g0LeaveTo: 'none' });
    });
    it('a mix counts each call once, and names the document after the EARLIEST call that saw one', () => {
        expect(g0UnansweredLeave([2, 1, 3], 3, ['signup', 'signin', 'session']))
            .toEqual({ g0UnansweredAfterLoadSeen: 2, g0UnansweredNoLoadSeen: 1, g0LeaveTo: 'signin' });
        // A document past the capped kinds list is published as other, never as a guess.
        expect(g0UnansweredLeave([5], 7, ['signup'])).toEqual({ g0UnansweredAfterLoadSeen: 1, g0UnansweredNoLoadSeen: 0, g0LeaveTo: 'other' });
    });
    it('is diagnostic only: an incomplete capture is still not an admission, whatever the leave status says', () => {
        const refused = [call('open', false, randomUUID(), 'a'), call('release', true, randomUUID(), 'a'), call('handoff', true, randomUUID(), 'a')];
        expect(g0HandoffAdmitted(refused, false)).toBe(false);
        expect(g0RefusalKind(refused, false)).toBe('g0-trace-incomplete');
        expect(g0Verdict(ok(false), refused, false, true).status).not.toBe('PASS');
    });
});

// Nightly 50909366995 (J6 FAIL, `scenario execution`): after A's close, B's own 15 s re-check could admit it before the spec
// clicked Try again; the button unmounted and the click timed out. The route is now read, never assumed.
describe('G4 route: B enters by its Try again or by its own re-check, and the order rule is unchanged', () => {
    const never = () => new Promise<never>(() => undefined);
    const rejectAfter = (ms: number) => new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timeout')), ms));
    // `unmounted`: the click fails and the screen then detaches. `hidden`: the click fails and the screen stays attached but hidden.
    const screen = (o: { button?: 'shown' | 'absent'; gone?: boolean; click?: 'ok' | 'unmounted' | 'hidden' | 'blocked' }): AdmissionScreen & { clicks: number } => {
        const s = {
            clicks: 0,
            waitFor: () => (o.gone || (s.clicks > 0 && o.click === 'unmounted') ? Promise.resolve() : rejectAfter(20)),
            isVisible: async () => o.click === 'blocked',
            getByRole: () => ({
                waitFor: () => (o.button === 'shown' ? Promise.resolve() : o.gone ? never() : rejectAfter(20)),
                click: async () => {
                    s.clicks += 1;
                    if (o.click && o.click !== 'ok') throw new Error('TimeoutError');
                },
            }),
        };
        return s;
    };
    it('clicks Try again while the refusal screen still offers it', async () => {
        const s = screen({ button: 'shown', click: 'ok' });
        expect(await otherDeviceEntersAfterClose(s, 50)).toBe('try-again');
        expect(s.clicks).toBe(1);
    });
    it('does not click when the device\'s own re-check already let it in (the nightly race)', async () => {
        const s = screen({ gone: true });
        expect(await otherDeviceEntersAfterClose(s, 50)).toBe('own-recheck');
        expect(s.clicks).toBe(0);
    });
    it('a button that unmounts between being seen and clicked, with the screen then detached, is the re-check winning', async () => {
        expect(await otherDeviceEntersAfterClose(screen({ button: 'shown', click: 'unmounted' }), 50)).toBe('own-recheck');
    });
    it('a failed click with the screen merely hidden (still attached) is unknown, never own-recheck', async () => {
        expect(await otherDeviceEntersAfterClose(screen({ button: 'shown', click: 'hidden' }), 50)).toBe('unknown');
    });
    it('negative control: a click that fails while the refusal screen is still up still throws', async () => {
        await expect(otherDeviceEntersAfterClose(screen({ button: 'shown', click: 'blocked' }), 50)).rejects.toThrow('TimeoutError');
    });
    it('a refusal screen with no Try again and no entry is reported, not hidden', async () => {
        expect(await otherDeviceEntersAfterClose(screen({ button: 'absent' }), 50)).toBe('no-button');
    });
    it('negative control: a re-check entry BEFORE A\'s confirmed close still FAILs the order rule', () => {
        const held = [as(ok(true, 0), A), as(ok(true, 15_000), A)];
        const v = admittedAfterCloseVerdict({ held, handoffs: [], closes: [http(200, true, 20_000)], opens: [ok(true, 18_000)], admitted: true });
        expect(v.status).toBe('FAIL');
        expect(v.evidence.openedBeforeClose).toBe(1);
    });
    it('negative control: a page that left the refusal screen with no admitting open from B is never a PASS (uncorrelated entry)', () => {
        const held = [as(ok(true, 0), A), as(ok(true, 15_000), A)];
        const v = admittedAfterCloseVerdict({ held, handoffs: [], closes: [http(200, true, 20_000)], opens: [ok(false, 10_000)], admitted: true });
        expect(v.status).toBe('FAIL');
        expect(v.evidence.admittingOpens).toBe(0);
    });
    it('negative control: an entry with no confirmed close of A\'s own instance is never a PASS, whichever path B took', () => {
        const held = [as(ok(true, 0), A), as(ok(true, 15_000), A)];
        const v = admittedAfterCloseVerdict({ held, handoffs: [], closes: [], opens: [ok(true, 21_000)], admitted: true });
        expect(v.status).not.toBe('PASS');
    });
});
