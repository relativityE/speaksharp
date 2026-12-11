// J6 strict one-instance (PO 2026-12-06: strict refusal for MVP; a login is valid until it is closed). Pure verdicts with their
// failing controls, plus pins of the product strings and RPC names the live spec matches against.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    ADMISSION_TEST_ID, CLOSE_RPC, OCCUPIED_COPY, SAME_BROWSER_COPY, OPEN_RPC, ONE_INSTANCE_META_KEY, ONE_INSTANCE_SUITE, STRICT_ENFORCED,
    type RefusalObservation, type RpcRead, type SameBrowserObservation, LAPSE_MARGIN_MS, SLOT_DEADLINE_MS, admittedAfterCloseVerdict, enforcementOf,
    enforcementVerdict, readRpc, refusedAtBoundaryVerdict, requestInstance, revokedCodeOf, sameBrowserTabVerdict, serverSignOutVerdict, staysSignedInVerdict,
} from '../live/helpers/rwtOneInstance';
import { APP_INSTANCE_OCCUPIED_MESSAGE } from '../../frontend/src/services/appInstance';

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

const A = '11111111-1111-4111-8111-111111111111';
const OLD = '22222222-2222-4222-8222-222222222222';
const as = (r: RpcRead, instance: string | null): RpcRead => ({ ...r, instance });
const http = (status: number, body: unknown, at: number, instance: string | null = A): RpcRead => ({ state: 'observed', status, body, at, instance });

describe('G4 entry only after a confirmed close of A\'s own instance, never on a lapse', () => {
    const held = [as(ok(true, 0), A), as(ok(true, 15_000), A)];
    const good = { held, closes: [http(401, { code: 'PGRST301' }, 19_000), http(200, true, 20_000)], opens: [ok(false, 10_000), ok(true, 21_000)], admitted: true };
    it('passes: an authenticated true close of A\'s instance (after a 401), entry after it and well before the lapse', () => {
        const v = admittedAfterCloseVerdict(good);
        expect(v.status).toBe('PASS');
        expect(v.evidence).toMatchObject({ instanceKnown: true, closeAnswers: 2, unauthenticatedCloses: 1, closeConfirmed: true, openedBeforeClose: 0, admittingOpens: 1 });
        expect(v.evidence.lapseMarginMs).toBe(15_000 + SLOT_DEADLINE_MS - 21_000);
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
    it('reads only a UUID-shaped p_instance_id', () => {
        expect(requestInstance(JSON.stringify({ p_instance_id: A }))).toBe(A);
        expect(requestInstance(JSON.stringify({ p_instance_id: 'x' }))).toBe(null);
        expect(requestInstance(null)).toBe(null);
        expect(requestInstance('not json')).toBe(null);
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
