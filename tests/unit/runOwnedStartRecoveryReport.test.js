// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
    authLookupStatus,
    buildRunOwnedStartRecoveryReport,
    collectRunOwnedStartRecovery,
    collectRunOwnedStartRecoveryFromAdmin,
    J7C_REPIN_TARGET,
    runOwnedStartRecoveryLine,
    runOwnedAccountDigest,
} from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';
import { isNotFoundError } from '../live/helpers/proofAuthority';

// J7.c recovery adapter: two linked facts (the exact committed receipt AND an independent Auth not-found for the same account)
// or no CLEARED report. Already-absent, swapped target, lost response, holds and Auth doubt never clear.
const target = { key: '2026-12-16-run-49809044924/J7.c', runId: '49809044924', attempt: 1, leg: 'J7.c' };
const userId = '3f1c2a9e-5b7d-4e2a-9c1b-0a2b3c4d5e6f';
const pin = runOwnedAccountDigest({ ...target, userId });
const receipt = { status: 'CLEARED', target: target.key, runId: target.runId, attempt: 1, leg: 'J7.c', pinned: true,
    found: 1, deleted: 1, remaining: 0, completedAt: '2026-12-17T02:00:00.000Z' };
const report = { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0, runId: target.runId, attempt: 1, leg: 'J7.c' };
const gone = { status: 'not_found' };

describe('runOwnedAccountDigest', () => {
    it('is legAccountDigest v1 over run, attempt, leg and the lowercase account id', () => {
        expect(pin).toMatch(/^[0-9a-f]{64}$/);
        expect(runOwnedAccountDigest({ ...target, userId: userId.toUpperCase() })).toBe(pin);
        for (const other of [{ attempt: 2 }, { leg: 'J7.b' }, { runId: '49809044925' }])
            expect(runOwnedAccountDigest({ ...target, userId, ...other })).not.toBe(pin);
    });
});

describe('buildRunOwnedStartRecoveryReport', () => {
    it('clears only with the exact committed receipt AND an independent not-found', () => {
        expect(buildRunOwnedStartRecoveryReport({ target, receipt, account: gone })).toEqual({ cleared: true, report });
        // A repeat or a lost-response read carries the same committed receipt.
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, repeated: true }, account: gone }))
            .toEqual({ cleared: true, report });
    });

    it('already absent (NOTHING_FOUND) never clears, whatever Auth says', () => {
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: { status: 'NOTHING_FOUND', found: 0 }, account: gone }))
            .toEqual({ cleared: false, reason: 'nothing-found' });
    });

    it('a swapped target, run, attempt or leg never clears', () => {
        for (const swap of [{ target: '2026-12-16-run-1/J7.c' }, { runId: '1' }, { attempt: 2 }, { leg: 'J7.b' }])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, ...swap }, account: gone }))
                .toEqual({ cleared: false, reason: 'receipt-target-mismatch' });
        expect(buildRunOwnedStartRecoveryReport({ target: { ...target, leg: 'J7.b' }, receipt, account: gone }))
            .toEqual({ cleared: false, reason: 'receipt-target-mismatch' });
    });

    it('holds, unrecovered and malformed receipts never clear', () => {
        for (const [status, reason] of [['HOLD_SHAPE', 'hold-shape'], ['HOLD_IDENTITY_MISMATCH', 'hold-identity-mismatch'],
            ['HOLD_IDENTITY_UNPINNED', 'hold-identity-unpinned'], ['NOT_RECOVERED', 'not-recovered'], ['OK', 'receipt-status-unknown']])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, status }, account: gone })).toEqual({ cleared: false, reason });
        for (const bad of [{ found: 0 }, { deleted: 0 }, { remaining: 1 }, { pinned: false }, { found: '1' }])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, ...bad }, account: gone }))
                .toEqual({ cleared: false, reason: 'receipt-counts-invalid' });
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, completedAt: null }, account: gone }))
            .toEqual({ cleared: false, reason: 'receipt-uncommitted' });
        expect(buildRunOwnedStartRecoveryReport({ target, receipt: null, account: gone })).toEqual({ cleared: false, reason: 'receipt-absent' });
    });

    it('the receipt alone never clears: Auth must say not found for the same account', () => {
        expect(buildRunOwnedStartRecoveryReport({ target, receipt, account: { status: 'found' } }))
            .toEqual({ cleared: false, reason: 'account-still-present' });
        for (const account of [{ status: 'error' }, undefined, {}])
            expect(buildRunOwnedStartRecoveryReport({ target, receipt, account })).toEqual({ cleared: false, reason: 'account-unverified' });
    });

    it('never puts the pin in its answer', () => {
        const all = [buildRunOwnedStartRecoveryReport({ target, receipt, account: gone }),
            buildRunOwnedStartRecoveryReport({ target, receipt: { ...receipt, status: 'HOLD_SHAPE' }, account: gone })];
        expect(JSON.stringify(all)).not.toContain(pin);
    });
});

describe('collectRunOwnedStartRecovery', () => {
    const calls = [];
    // Answers by function name; an array is consumed in order (one answer per call).
    const rpcWith = (answers) => async (name, args) => {
        calls.push({ name, args });
        const a = answers[name];
        const answer = Array.isArray(a) ? a.shift() : a;
        if (answer instanceof Error) throw answer;
        return answer;
    };
    const auth = (status, seen = []) => async (id) => { seen.push(id); return { status }; };
    const unrecovered = { status: 'NOT_RECOVERED', target: target.key, pinned: true };
    const ref = { status: 'CLEARED', target: target.key, runId: target.runId, attempt: 1, leg: 'J7.c', accountId: userId };
    const READ = 'read_run_owned_start_recovery_v1', RECOVER = 'recover_run_owned_interrupted_start_v1',
        ACCOUNT = 'read_run_owned_start_recovery_account_v1', REGISTER = 'register_run_owned_start_recovery_pin_v1';
    const pinnedNow = { pinned: true, repeated: false };

    it('first run: reads, recovers once with the pin, reads the account id against the pin, asks Auth for it, clears', async () => {
        calls.length = 0;
        const seen = [];
        const result = await collectRunOwnedStartRecovery({ target, pin,
            rpc: rpcWith({ [READ]: unrecovered, [REGISTER]: pinnedNow, [RECOVER]: receipt, [ACCOUNT]: ref }), getUserById: auth('not_found', seen) });
        expect(result).toEqual({ cleared: true, report });
        expect(calls).toEqual([{ name: READ, args: { p_target: target.key } },
            { name: REGISTER, args: { p_target: target.key, p_owner_digest: pin } },
            { name: RECOVER, args: { p_target: target.key, p_owner_digest: pin } },
            { name: ACCOUNT, args: { p_target: target.key, p_owner_digest: pin } }]);
        expect(seen).toEqual([userId]);
        expect(JSON.stringify(result)).not.toContain(userId);
        expect(JSON.stringify(result)).not.toContain(pin);
    });

    it('fresh process after a committed recovery: only reads, never recovers again', async () => {
        calls.length = 0;
        const result = await collectRunOwnedStartRecovery({ target, pin,
            rpc: rpcWith({ [READ]: receipt, [RECOVER]: new Error('must not be called'), [ACCOUNT]: ref }), getUserById: auth('not_found') });
        expect(result).toEqual({ cleared: true, report });
        expect(calls.map(({ name }) => name)).toEqual([READ, ACCOUNT]);
    });

    it('lost recovery response: re-reads the committed receipt, never calls the recovery twice', async () => {
        calls.length = 0;
        const result = await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
            rpc: rpcWith({ [READ]: [unrecovered, receipt], [REGISTER]: pinnedNow, [RECOVER]: new Error('socket hang up'), [ACCOUNT]: ref }) });
        expect(result).toEqual({ cleared: true, report });
        expect(calls.map(({ name }) => name)).toEqual([READ, REGISTER, RECOVER, READ, ACCOUNT]);
        calls.length = 0;
        expect(await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
            rpc: rpcWith({ [READ]: [unrecovered, new Error('lost')], [REGISTER]: pinnedNow, [RECOVER]: new Error('lost') }) }))
            .toEqual({ cleared: false, reason: 'receipt-unreadable' });
        expect(await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
            rpc: rpcWith({ [READ]: new Error('down') }) })).toEqual({ cleared: false, reason: 'receipt-unreadable' });
    });

    it('an id that is not the pinned account, or a bad account read, never clears and never reaches Auth', async () => {
        const other = '3f1c2a9e-5b7d-4e2a-9c1b-0a2b3c4d5e60';
        for (const [answer, reason] of [
            [{ ...ref, accountId: other }, 'identity-input-mismatch'],
            [{ status: 'HOLD_IDENTITY_MISMATCH' }, 'account-ref-invalid'],
            [{ ...ref, leg: 'J7.b' }, 'account-ref-invalid'],
            [{ ...ref, accountId: 'not-a-uuid' }, 'account-ref-invalid'],
            [new Error('down'), 'account-ref-unreadable'],
        ]) {
            const seen = [];
            expect(await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found', seen),
                rpc: rpcWith({ [READ]: receipt, [ACCOUNT]: answer }) })).toEqual({ cleared: false, reason });
            expect(seen).toEqual([]);
        }
    });

    it('a malformed pin calls nothing; holds and already-absent never clear', async () => {
        calls.length = 0;
        expect(await collectRunOwnedStartRecovery({ target, pin: 'not-a-digest', rpc: rpcWith({}), getUserById: auth('not_found') }))
            .toEqual({ cleared: false, reason: 'identity-input-invalid' });
        expect(calls).toEqual([]);
        for (const [answer, reason] of [[{ status: 'NOTHING_FOUND', found: 0 }, 'nothing-found'],
            [{ status: 'HOLD_SHAPE', reason: 'binding_not_exact' }, 'hold-shape'], [{ status: 'HOLD_IDENTITY_MISMATCH' }, 'hold-identity-mismatch']]) {
            expect(await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: unrecovered, [REGISTER]: pinnedNow, [RECOVER]: answer }) })).toEqual({ cleared: false, reason });
        }
    });

    // PO-approved pin step (#2225 follow-up): the pin is registered in the already-authorized delete branch and must be
    // CONFIRMED for this exact target before the one recovery call. Any refusal holds with zero recovery calls.
    it('PIN: an unrecovered target is pinned with the same digest first; the same digest again (repeated) also proceeds', async () => {
        for (const answer of [pinnedNow, { pinned: true, repeated: true }]) {
            calls.length = 0;
            expect(await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: unrecovered, [REGISTER]: answer, [RECOVER]: receipt, [ACCOUNT]: ref }) })).toEqual({ cleared: true, report });
            expect(calls.map(({ name }) => name)).toEqual([READ, REGISTER, RECOVER, ACCOUNT]);
            expect(calls[1].args).toEqual({ p_target: target.key, p_owner_digest: pin });
        }
        // An unrecovered target read as not yet pinned is pinned the same way.
        calls.length = 0;
        expect(await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
            rpc: rpcWith({ [READ]: { ...unrecovered, pinned: false }, [REGISTER]: pinnedNow, [RECOVER]: receipt, [ACCOUNT]: ref }) }))
            .toEqual({ cleared: true, report });
        expect(calls.map(({ name }) => name)).toEqual([READ, REGISTER, RECOVER, ACCOUNT]);
    });

    it('CASUALTY: pin refusal (another digest already pinned, malformed, unknown target, unclear answer, or error) holds with ZERO recovery calls', async () => {
        expect.hasAssertions();
        for (const answer of [{ pinned: false, reason: 'already_pinned' }, { pinned: false, reason: 'malformed' },
            { pinned: false, reason: 'unknown_target' }, { pinned: 'true' }, {}, null, new Error('rpc-error')]) {
            calls.length = 0;
            const result = await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: unrecovered, [REGISTER]: answer, [RECOVER]: new Error('must not be called') }) });
            expect({ answer, result }).toEqual({ answer, result: { cleared: false, reason: 'pin-unconfirmed' } });
            expect(calls.map(({ name }) => name)).toEqual([READ, REGISTER]);
            expect(JSON.stringify(result)).not.toContain(pin);
        }
    });

    it('CASUALTY (Sam): an unrecovered readback for another target registers nothing and recovers nothing', async () => {
        expect.hasAssertions();
        for (const readback of [{ ...unrecovered, target: '2026-12-15-run-1/J7.c' }, { ...unrecovered, target: `${target.key} ` },
            { ...unrecovered, target: undefined }, { status: 'NOT_RECOVERED' }]) {
            calls.length = 0;
            const result = await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: readback, [REGISTER]: new Error('must not be called'), [RECOVER]: new Error('must not be called') }) });
            expect({ readback, result }).toEqual({ readback, result: { cleared: false, reason: 'receipt-target-mismatch' } });
            expect(calls.map(({ name }) => name)).toEqual([READ]);
        }
    });

    it('CASUALTY: a missing or malformed digest registers nothing and recovers nothing', async () => {
        for (const bad of ['', undefined, null, 'A'.repeat(64), pin.slice(1)]) {
            calls.length = 0;
            expect(await collectRunOwnedStartRecovery({ target, pin: bad, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: unrecovered, [REGISTER]: pinnedNow, [RECOVER]: receipt }) }))
                .toEqual({ cleared: false, reason: 'identity-input-invalid' });
            expect(calls).toEqual([]);
        }
    });

    // The one J7.c pin repair (20261217140000): the wrong pin is replaced by the database's own checked compare-and-set with a
    // pin the database derives itself; the collector holds that pin in memory only, for the existing register and recovery.
    const REPIN = 'repin_run_owned_start_recovery_j7c_v1';
    const wrong = 'e'.repeat(64);
    const IDENTIFIERS = [pin, wrong, userId];
    /** Runs `fn` with every console method recorded; returns its result and everything printed. */
    const quietly = async (fn) => {
        const printed = [];
        const saved = {};
        for (const k of ['log', 'info', 'warn', 'error', 'debug']) { saved[k] = console[k]; console[k] = (...a) => printed.push(a.map(String).join(' ')); }
        try { return { result: await fn(), printed }; } finally { Object.assign(console, saved); }
    };
    const noIdentifiers = (...texts) => { for (const t of texts) for (const id of IDENTIFIERS) expect(t).not.toContain(id); };

    it('REPIN: the derived pin from the repair is the one registered, recovered and checked; nothing is printed or reported', async () => {
        for (const answer of [{ repinned: true, pin }]) {
            calls.length = 0;
            const { result, printed } = await quietly(() => collectRunOwnedStartRecovery({ target, repinFrom: wrong, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: unrecovered, [REPIN]: answer, [REGISTER]: { pinned: true, repeated: true }, [RECOVER]: receipt,
                    [ACCOUNT]: ref }) }));
            expect(result).toEqual({ cleared: true, report });
            expect(calls.map(({ name }) => name)).toEqual([READ, REPIN, REGISTER, RECOVER, ACCOUNT]);
            expect(calls[1].args).toEqual({ p_from: wrong });
            for (const c of calls.slice(2)) expect(c.args.p_owner_digest).toBe(pin);
            expect(printed).toEqual([]);
            noIdentifiers(JSON.stringify(result), runOwnedStartRecoveryLine(result));
        }
        expect(J7C_REPIN_TARGET).toBe(target.key);
    });

    it('CASUALTY: any repin answer but repinned:true with a well-formed derived pin other than `from` holds with ZERO register or recovery calls', async () => {
        expect.hasAssertions();
        for (const answer of [{ repinned: false, reason: 'claim_owner_mismatch' }, { repinned: false, reason: 'pin_not_from' },
            { repinned: 'true', pin }, { repinned: true }, { repinned: true, pin: 'A'.repeat(64) }, { repinned: true, pin: wrong },
            { repinned: true, pin: pin.slice(1) }, { repinned: true, pin: [pin] }, { repinned: true, pin: { toString: () => pin } },
            { repinned: false, reason: 'already_repaired' }, {}, null, new Error(`rpc-error ${pin} ${userId}`)]) {
            calls.length = 0;
            const { result, printed } = await quietly(() => collectRunOwnedStartRecovery({ target, repinFrom: wrong, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: unrecovered, [REPIN]: answer, [REGISTER]: new Error('must not be called'),
                    [RECOVER]: new Error('must not be called') }) }));
            expect({ answer, result }).toEqual({ answer, result: { cleared: false, reason: 'repin-unconfirmed' } });
            expect(calls.map(({ name }) => name)).toEqual([READ, REPIN]);
            expect(printed).toEqual([]);
            noIdentifiers(JSON.stringify(result), runOwnedStartRecoveryLine(result));
        }
    });

    it('CASUALTY: a missing J7.c repair input never sends the stale pin: the wrong pin as `pin`, a supplied pin with `from`, or a bad `from` call nothing', async () => {
        const other = { ...target, key: '2026-12-15-run-1/J7.c' };
        for (const [tg, from, p] of [[other, wrong, undefined], [target, '', undefined], [target, null, undefined],
            [target, 'E'.repeat(64), undefined], [target, wrong, pin], [target, wrong, wrong]]) {
            calls.length = 0;
            expect(await collectRunOwnedStartRecovery({ target: tg, pin: p, repinFrom: from, getUserById: auth('not_found'),
                rpc: rpcWith({ [READ]: unrecovered, [REPIN]: { repinned: true, pin } }) })).toEqual({ cleared: false, reason: 'repin-unbound' });
            expect(calls).toEqual([]);
        }
        // Without the repair, the stale pin as `pin` is what the database refuses (it is not the target's digest): register
        // answers already_pinned or recovery holds on identity, and nothing clears.
        calls.length = 0;
        expect(await collectRunOwnedStartRecovery({ target, pin: wrong, getUserById: auth('not_found'),
            rpc: rpcWith({ [READ]: unrecovered, [REGISTER]: { pinned: true, repeated: true }, [RECOVER]: { status: 'HOLD_IDENTITY_MISMATCH' } }) }))
            .toEqual({ cleared: false, reason: 'hold-identity-mismatch' });
    });

    it('a committed receipt never repins: a repair-mode restart only reads, and holds because it never learned the pin', async () => {
        calls.length = 0;
        expect(await collectRunOwnedStartRecovery({ target, repinFrom: wrong, getUserById: auth('not_found'),
            rpc: rpcWith({ [READ]: receipt, [REPIN]: new Error('must not be called'), [ACCOUNT]: ref }) })).toEqual({ cleared: false, reason: 'repin-pin-unknown' });
        expect(calls.map(({ name }) => name)).toEqual([READ]);
    });

    it('FromAdmin in repair mode: a database error carrying text never reaches the result; only the generic reason does', async () => {
        const leaky = { message: `boom ${pin} ${userId}` };
        const admin = { rpc: async (name) => (name === READ ? { data: unrecovered, error: null } : { data: null, error: leaky }),
            auth: { admin: { getUserById: async () => ({ data: { user: null }, error: { status: 404, code: 'user_not_found' } }) } } };
        const { result, printed } = await quietly(() => collectRunOwnedStartRecoveryFromAdmin({ admin, repinFrom: wrong,
            target: { runId: target.runId, attempt: 1, leg: 'J7.c' }, occurrenceKey: '2026-12-16-run-49809044924' }));
        expect(result).toEqual({ cleared: false, reason: 'repin-unconfirmed' });
        expect(printed).toEqual([]);
        noIdentifiers(JSON.stringify(result), runOwnedStartRecoveryLine(result));
    });

    it('a committed receipt never re-registers the pin: a restart only reads', async () => {
        calls.length = 0;
        expect(await collectRunOwnedStartRecovery({ target, pin, getUserById: auth('not_found'),
            rpc: rpcWith({ [READ]: receipt, [REGISTER]: new Error('must not be called'), [ACCOUNT]: ref }) })).toEqual({ cleared: true, report });
        expect(calls.map(({ name }) => name)).toEqual([READ, ACCOUNT]);
    });

    it('an Auth error or a still-present account never clears', async () => {
        const rpc = () => rpcWith({ [READ]: receipt, [ACCOUNT]: ref });
        expect(await collectRunOwnedStartRecovery({ target, pin, rpc: rpc(), getUserById: async () => { throw new Error('503'); } }))
            .toEqual({ cleared: false, reason: 'account-unverified' });
        expect(await collectRunOwnedStartRecovery({ target, pin, rpc: rpc(), getUserById: auth('found') }))
            .toEqual({ cleared: false, reason: 'account-still-present' });
    });
});

// #2225 (PO 12-16; Sam's review 3): the real Auth admin answer, mapped once and strictly. Only GoTrue's explicit
// user-not-found answer proves the id is gone: HTTP 404 with code `user_not_found`, or the exact legacy user-specific
// 404 `User not found` with no code. A generic 404 (a proxy or a wrong route), any other code, or a user AND an error is
// never not_found. Stricter than the live helpers' isNotFoundError, never looser.
describe('authLookupStatus', () => {
    const ID = '0f0e0d0c-aaaa-4bbb-8ccc-0123456789ab';
    const NOT_FOUND = [
        { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } },
        { data: null, error: { status: 404, code: 'user_not_found' } },
        { data: { user: null }, error: { status: 404, message: 'User not found' } },
    ];
    const NEVER = [
        { data: null, error: { status: 404, message: 'Not Found' } },                 // generic route/proxy 404
        { data: null, error: { status: 404, message: 'not found' } },
        { data: null, error: { status: 404, code: 'not_found', message: 'Not Found' } },
        { data: null, error: { status: 404, message: 'route missing' } },
        { data: null, error: { status: 404, message: 'User not found.' } },            // not the exact legacy text
        { data: null, error: { status: 404, code: 'user_not_found_v2', message: 'User not found' } },
        { data: null, error: { status: 404, code: 'session_not_found', message: 'User not found' } },
        { data: { user: { id: ID } }, error: { status: 404, code: 'user_not_found' } }, // user AND error: conflicting
        { data: null, error: { status: 500, code: 'user_not_found', message: 'User not found' } },
        { data: null, error: { status: 401, code: 'not_admin' } },
        { data: null, error: { status: 429, message: 'rate limited' } },
        { data: { user: null }, error: null },
        { data: { user: { id: '0f0e0d0c-aaaa-4bbb-8ccc-0123456789ac' } }, error: null },
        undefined, null, 'x',
    ];
    it('maps only the explicit user-not-found answer to not_found', () => {
        for (const answer of NOT_FOUND) expect({ answer, mapped: authLookupStatus(answer, ID) }).toEqual({ answer, mapped: { status: 'not_found' } });
    });
    it('maps the same user back to found, and every other answer to error (never a clear)', () => {
        expect(authLookupStatus({ data: { user: { id: ID.toUpperCase() } }, error: null }, ID)).toEqual({ status: 'found' });
        for (const answer of NEVER) expect({ answer, mapped: authLookupStatus(answer, ID) }).toEqual({ answer, mapped: { status: 'error' } });
    });
    it('is never looser than the live helpers\' isNotFoundError', () => {
        const accepted = [...NOT_FOUND, ...NEVER].filter(answer => authLookupStatus(answer, ID).status === 'not_found');
        expect(accepted).toEqual(NOT_FOUND);
        expect(accepted.map(answer => isNotFoundError(answer.error))).toEqual(NOT_FOUND.map(() => true));
    });
    it('a lookup answer that is not-found drives a clear; found or error never does', () => {
        const t = { key: '2026-12-16-run-49809044924/J7.c', runId: '49809044924', attempt: 1, leg: 'J7.c' };
        const r = { status: 'CLEARED', target: t.key, runId: t.runId, attempt: 1, leg: 'J7.c', pinned: true,
            found: 1, deleted: 1, remaining: 0, completedAt: '2026-12-17T03:00:00Z' };
        const build = (answer) => buildRunOwnedStartRecoveryReport({ target: t, receipt: r, account: authLookupStatus(answer, ID) });
        expect(build(NOT_FOUND[0]).cleared).toBe(true);
        expect(build({ data: { user: { id: ID } }, error: null })).toEqual({ cleared: false, reason: 'account-still-present' });
        expect(build({ data: null, error: { status: 404, message: 'Not Found' } })).toEqual({ cleared: false, reason: 'account-unverified' });
    });
});

// #2225 wiring: the producer adapter over a real supabase-js client shape. Database errors never pass as answers, and the
// real Auth answer goes through the strict mapping.
describe('collectRunOwnedStartRecoveryFromAdmin', () => {
    const T = { slot: '2026-12-16T03:00:00Z', runId: '49809044924', attempt: 1, leg: 'J7.c' };
    const KEY = '2026-12-16-run-49809044924';
    const ref = { status: 'CLEARED', target: target.key, runId: target.runId, attempt: 1, leg: 'J7.c', accountId: userId };
    const adminWith = ({ rpc, auth, seen = [] }) => ({
        rpc: async (name, args) => { seen.push({ name, args }); return rpc[name]; },
        auth: { admin: { getUserById: async (id) => { seen.push({ auth: id }); return auth; } } },
    });
    const notFound = { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } };

    it('binds the database key to <occurrence key>/<leg> and clears only on a real explicit Auth not-found', async () => {
        const seen = [];
        const admin = adminWith({ seen, auth: notFound, rpc: {
            read_run_owned_start_recovery_v1: { data: receipt, error: null },
            read_run_owned_start_recovery_account_v1: { data: ref, error: null } } });
        expect(await collectRunOwnedStartRecoveryFromAdmin({ admin, pin, target: T, occurrenceKey: KEY })).toEqual({ cleared: true, report });
        expect(seen).toEqual([{ name: 'read_run_owned_start_recovery_v1', args: { p_target: target.key } },
            { name: 'read_run_owned_start_recovery_account_v1', args: { p_target: target.key, p_owner_digest: pin } }, { auth: userId }]);
    });

    it('CASUALTY: a mismatched occurrence key is an unknown target: the pin is refused and recovery is never called', async () => {
        const seen = [];
        const unrecoveredOther = { status: 'NOT_RECOVERED', target: '2026-12-15-run-1/J7.c', pinned: false };
        const admin = adminWith({ seen, auth: notFound, rpc: {
            read_run_owned_start_recovery_v1: { data: unrecoveredOther, error: null },
            register_run_owned_start_recovery_pin_v1: { data: { pinned: false, reason: 'unknown_target' }, error: null },
            recover_run_owned_interrupted_start_v1: { data: receipt, error: null } } });
        expect(await collectRunOwnedStartRecoveryFromAdmin({ admin, pin, target: T, occurrenceKey: '2026-12-15-run-1' }))
            .toEqual({ cleared: false, reason: 'pin-unconfirmed' });
        expect(seen.map((s) => s.name ?? 'auth')).toEqual(['read_run_owned_start_recovery_v1', 'register_run_owned_start_recovery_pin_v1']);
    });

    it('a generic 404, a present user or a database error never clears', async () => {
        const rpc = { read_run_owned_start_recovery_v1: { data: receipt, error: null },
            read_run_owned_start_recovery_account_v1: { data: ref, error: null } };
        const results = await Promise.all([
            collectRunOwnedStartRecoveryFromAdmin({ admin: adminWith({ rpc, auth: { data: null, error: { status: 404, message: 'Not Found' } } }), pin, target: T, occurrenceKey: KEY }),
            collectRunOwnedStartRecoveryFromAdmin({ admin: adminWith({ rpc, auth: { data: { user: { id: userId } }, error: null } }), pin, target: T, occurrenceKey: KEY }),
            collectRunOwnedStartRecoveryFromAdmin({ admin: adminWith({ auth: notFound, rpc: { read_run_owned_start_recovery_v1: { data: null, error: { message: 'down' } } } }), pin, target: T, occurrenceKey: KEY }),
            collectRunOwnedStartRecoveryFromAdmin({ admin: adminWith({ auth: notFound, rpc: { ...rpc, read_run_owned_start_recovery_account_v1: { data: ref, error: { message: 'denied' } } } }), pin, target: T, occurrenceKey: KEY }),
            collectRunOwnedStartRecoveryFromAdmin({ admin: {}, pin, target: T, occurrenceKey: KEY }),
            collectRunOwnedStartRecoveryFromAdmin({ admin: adminWith({ rpc, auth: notFound }), pin, target: T, occurrenceKey: '' }),
        ]);
        expect(results).toEqual([{ cleared: false, reason: 'account-unverified' }, { cleared: false, reason: 'account-still-present' },
            { cleared: false, reason: 'receipt-unreadable' }, { cleared: false, reason: 'account-ref-unreadable' },
            { cleared: false, reason: 'collector-unbound' }, { cleared: false, reason: 'collector-unbound' }]);
    });
});

describe('runOwnedStartRecoveryLine', () => {
    it('prints counts or a bounded reason only, never an id, a pin or free text', () => {
        expect(runOwnedStartRecoveryLine({ cleared: true, report })).toBe('nightly leg recovery: mode=delete status=CLEARED found=1 deleted=1 remaining=0');
        expect(runOwnedStartRecoveryLine({ cleared: false, reason: 'account-still-present' })).toBe('nightly leg recovery: mode=delete status=HOLD reason=account-still-present');
        for (const bad of [{ cleared: false, reason: userId }, { cleared: false, reason: pin }, { cleared: false, reason: 'a b' }, null, undefined])
            expect(runOwnedStartRecoveryLine(bad)).toBe('nightly leg recovery: mode=delete status=HOLD reason=unknown');
    });
});
