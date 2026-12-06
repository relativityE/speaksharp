// J6 strict one-instance (PO 2026-12-06: strict refusal for MVP; a login is valid until it is closed). Pure verdicts with their
// failing controls, plus pins of the product strings and RPC names the live spec matches against.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    ADMISSION_TEST_ID, CLOSE_RPC, OCCUPIED_COPY, SAME_BROWSER_COPY, OPEN_RPC, ONE_INSTANCE_META_KEY, ONE_INSTANCE_SUITE, STRICT_ENFORCED,
    type RefusalObservation, type RpcRead, type SameBrowserObservation, admittedAfterCloseVerdict, enforcementOf, enforcementVerdict, readRpc, refusedAtBoundaryVerdict,
    sameBrowserTabVerdict,
} from '../live/helpers/rwtOneInstance';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(here, '../..', rel), 'utf8');

const ok = (body: unknown, at = 0): RpcRead => ({ state: 'observed', status: 200, body, at });
const lost: RpcRead = { state: 'unobserved', reason: 'the response body could not be read' };

describe('G0 enforcement: only an exact true from the first browser\'s own open', () => {
    it('true is STRICT_ENFORCED and PASS', () => {
        expect(enforcementOf(ok(true))).toBe('STRICT_ENFORCED');
        expect(enforcementVerdict(ok(true))).toMatchObject({ mode: STRICT_ENFORCED, status: 'PASS' });
    });
    it('null is the server saying OFF: HOLD, never PASS', () => {
        expect(enforcementVerdict(ok(null))).toMatchObject({ mode: 'OFF', status: 'HOLD' });
    });
    it('false on a fresh account is FAIL', () => {
        expect(enforcementVerdict(ok(false))).toMatchObject({ mode: 'REFUSED', status: 'FAIL' });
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

describe('G4 entry only after a confirmed close, never on a timer', () => {
    it('passes when the only admitting open comes at or after the confirmed close', () => {
        const v = admittedAfterCloseVerdict({ closes: [ok(true, 100)], opens: [ok(false, 50), ok(true, 100)], admitted: true });
        expect(v.status).toBe('PASS');
        expect(v.evidence).toEqual({ closeConfirmed: true, openedBeforeClose: 0, admittingOpens: 1 });
    });
    it('FAIL: admitted before the close was confirmed', () => {
        expect(admittedAfterCloseVerdict({ closes: [ok(true, 100)], opens: [ok(true, 99)], admitted: true }).status).toBe('FAIL');
    });
    it('HOLD: no close observed — an entry could rest on the slot lapsing', () => {
        const v = admittedAfterCloseVerdict({ closes: [], opens: [ok(true, 200)], admitted: true });
        expect(v.status).toBe('HOLD');
        expect(v.evidence.closeConfirmed).toBe(false);
    });
    it.each([
        ['false (refused while recording)', ok(false, 100)],
        ['null', ok(null, 100)],
        ['unobserved', lost],
        ['true with a 500', { state: 'observed', status: 500, body: true, at: 100 } as RpcRead],
    ])('HOLD: close answered %s is not a confirmed close', (_label, close) => {
        expect(admittedAfterCloseVerdict({ closes: [close], opens: [ok(true, 200)], admitted: true }).status).toBe('HOLD');
    });
    it('FAIL: confirmed close but Try again still refused', () => {
        expect(admittedAfterCloseVerdict({ closes: [ok(true, 100)], opens: [ok(false, 150)], admitted: false }).status).toBe('FAIL');
    });
    it('FAIL: server admitted but the page stayed on the admission screen', () => {
        expect(admittedAfterCloseVerdict({ closes: [ok(true, 100)], opens: [ok(true, 150)], admitted: false }).status).toBe('FAIL');
    });
    it('HOLD: page unreadable after admission', () => {
        expect(admittedAfterCloseVerdict({ closes: [ok(true, 100)], opens: [ok(true, 150)], admitted: null }).status).toBe('HOLD');
    });
});

describe('readRpc', () => {
    it('stamps the time before awaiting the body, and parses exact JSON', async () => {
        let clock = 10;
        const r = await readRpc({ status: () => 200, text: async () => { clock = 99; return 'true'; } }, () => clock);
        expect(r).toEqual({ state: 'observed', status: 200, body: true, at: 10 });
        expect(await readRpc({ status: () => 200, text: async () => 'null' })).toMatchObject({ body: null });
    });
    it('an unreadable or non-JSON body is unobserved, never a value', async () => {
        expect((await readRpc({ status: () => 200, text: async () => { throw new Error('gone'); } })).state).toBe('unobserved');
        expect((await readRpc({ status: () => 200, text: async () => 'not json' })).state).toBe('unobserved');
    });
});

describe('pins against the product', () => {
    const component = read('frontend/src/components/AccountAppInstance.tsx');
    const service = read('frontend/src/services/appInstance.ts');
    it('the admission screen test id and occupied wording are the component\'s own', () => {
        expect(component).toContain(`data-testid="${ADMISSION_TEST_ID}"`);
        expect(component).toContain(`<p>${OCCUPIED_COPY}</p>`);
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
