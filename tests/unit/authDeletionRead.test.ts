// @vitest-environment node
/**
 * A01 (PM, on set-claim-bind): the pure rule for what one Auth re-read proves. Its wiring (both cleanup wrappers, with a zero journal
 * and a 42501) is in runOwnedCleanupJournalSweepRace.test.ts A01 and tests/db/save-journal-run-sweep-race-realpg.test.mjs A01.
 */
import { describe, expect, it } from 'vitest';
import { authUserGoneVerdict } from '../live/helpers/authDeletionRead';

/**
 * What one Auth re-read proves. `data?.user ?? null` read a malformed success as not-found; only the
 * recognized not-found error or an explicit `data.user === null` proves the deletion. The wrappers turn everything else into
 * `deletion_unproven` (sweep) or a failed post-delete verify (own path); see runOwnedCleanupJournalSweepRace.test.ts A01.
 */
describe('authUserGoneVerdict: only the documented answers prove an Auth deletion', () => {
    const NOT_FOUND = { status: 404, code: 'user_not_found', message: 'User not found' };
    it('malformed, missing or wrong-error answers are UNPROVEN with a closed reason; a user is PRESENT', () => {
        const cases: ReadonlyArray<readonly [string, unknown]> = [
            ['{data: undefined, error: null}', { data: undefined, error: null }],
            ['{data: {}, error: null}', { data: {}, error: null }],
            ['{data: {user: undefined}, error: null}', { data: { user: undefined }, error: null }],
            ['{data: null, error: null}', { data: null, error: null }],
            ['{data: {user: null}} without an error field', { data: { user: null } }],
            ['{data: {user: null}, error: undefined}', { data: { user: null }, error: undefined }],
            ['{data: {user: false}, error: null}', { data: { user: false }, error: null }],
            ['{data: [], error: null}', { data: [], error: null }],
            ['no answer', undefined],
            ['null answer', null],
            ['a string', 'ok'],
            ['500 error', { data: { user: null }, error: { status: 500, code: 'unexpected_failure', message: 'x' } }],
            ['404 that is not the not-found answer', { data: { user: null }, error: { status: 404, code: 'route_missing', message: 'gateway' } }],
            ['user_not_found code without the 404 status', { data: { user: null }, error: { code: 'user_not_found', message: 'User not found' } }],
            ['wrong error code (403 not_admin)', { data: { user: null }, error: { status: 403, code: 'not_admin', message: 'User not allowed' } }],
            ['a non-object error', { data: { user: null }, error: 'User not found' }],
            ['a user came back', { data: { user: { id: 'u', email: 'x' } }, error: null }],
        ];
        expect(cases.map(([label, read]) => [label, authUserGoneVerdict(read)])).toEqual([
            ['{data: undefined, error: null}', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['{data: {}, error: null}', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['{data: {user: undefined}, error: null}', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['{data: null, error: null}', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['{data: {user: null}} without an error field', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['{data: {user: null}, error: undefined}', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['{data: {user: false}, error: null}', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['{data: [], error: null}', { verdict: 'UNPROVEN', reason: 'auth_read_malformed' }],
            ['no answer', { verdict: 'UNPROVEN', reason: 'auth_read_missing' }],
            ['null answer', { verdict: 'UNPROVEN', reason: 'auth_read_missing' }],
            ['a string', { verdict: 'UNPROVEN', reason: 'auth_read_missing' }],
            ['500 error', { verdict: 'UNPROVEN', reason: 'auth_error_not_not_found' }],
            ['404 that is not the not-found answer', { verdict: 'UNPROVEN', reason: 'auth_error_not_not_found' }],
            ['user_not_found code without the 404 status', { verdict: 'UNPROVEN', reason: 'auth_error_not_not_found' }],
            ['wrong error code (403 not_admin)', { verdict: 'UNPROVEN', reason: 'auth_error_not_not_found' }],
            ['a non-object error', { verdict: 'UNPROVEN', reason: 'auth_error_not_not_found' }],
            ['a user came back', { verdict: 'PRESENT' }],
        ]);
    });

    it('PROVEN only on an explicit {data: {user: null}, error: null} or the recognized not-found error', () => {
        expect([
            authUserGoneVerdict({ data: { user: null }, error: null }),
            authUserGoneVerdict({ data: null, error: NOT_FOUND }),
            authUserGoneVerdict({ data: { user: null }, error: NOT_FOUND }),
            authUserGoneVerdict({ data: undefined, error: { status: 404, message: 'User not found' } }),
        ]).toEqual([
            { verdict: 'PROVEN', via: 'explicit_null_user' },
            { verdict: 'PROVEN', via: 'not_found_error' },
            { verdict: 'PROVEN', via: 'not_found_error' },
            { verdict: 'PROVEN', via: 'not_found_error' },
        ]);
    });

    it('the restated old rule (`!error && (data?.user ?? null) === null`) accepted the malformed successes this one refuses', () => {
        const oldRule = (r: { data?: { user?: unknown } | null; error?: unknown }) => !r.error && (r.data?.user ?? null) === null;
        const malformed = [{ data: undefined, error: null }, { data: {}, error: null }, { data: { user: undefined }, error: null }];
        expect(malformed.map((r) => [oldRule(r as never), authUserGoneVerdict(r).verdict])).toEqual([[true, 'UNPROVEN'], [true, 'UNPROVEN'], [true, 'UNPROVEN']]);
    });
});
