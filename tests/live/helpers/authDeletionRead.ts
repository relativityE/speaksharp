// Pure (one pure relative import): what one Auth re-read (`auth.admin.getUserById`) of a deleted account proves.
//
// A01 (PM, on set-claim-bind): both run-owned cleanup wrappers hand their 42501 verdict a deletion proof taken from an Auth
// re-read, and both read it as `data?.user ?? null`. That reads a malformed "success" ({data: undefined, error: null},
// {data: {}}, {data: {user: undefined}}) as not-found. With a zero journal, that unproven deletion was the whole proof a 42501
// acceptance needed. This is the missing-evidence boundary, not a new policy: only the two documented answers prove the deletion.
//
//   PROVEN    the recognized not-found error (`isNotFoundError`: status 404 and a not-found code or message), or no error with an
//             explicit `data.user === null` (`{ data: { user: null }, error: null }`);
//   PRESENT   no error and a user object;
//   UNPROVEN  anything else, with a closed reason: no answer at all (`auth_read_missing`), another error (`auth_error_not_not_found`:
//             a 500, a 404 that is not the not-found answer, a non-object error), or a "success" whose body does not say the user
//             is null (`auth_read_malformed`: no data, no `user` key, `user: undefined` or a non-object, no `error` field).
//
// Used by runOwnedCleanup.ts: the sweep's re-read (UNPROVEN -> no deletion proof -> sweep_hold=deletion_unproven) and the own path's
// post-delete verify (UNPROVEN -> post_delete_verify, before any journal delete). Content-free: closed codes only.
import { isNotFoundError } from './proofAuthority';

export type AuthUserGoneUnproven = 'auth_read_missing' | 'auth_error_not_not_found' | 'auth_read_malformed';
export type AuthUserGoneVerdict =
    | { verdict: 'PROVEN'; via: 'not_found_error' | 'explicit_null_user' }
    | { verdict: 'PRESENT' }
    | { verdict: 'UNPROVEN'; reason: AuthUserGoneUnproven };

const plain = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function authUserGoneVerdict(read: unknown): AuthUserGoneVerdict {
    const unproven = (reason: AuthUserGoneUnproven): AuthUserGoneVerdict => ({ verdict: 'UNPROVEN', reason });
    if (!plain(read)) return unproven('auth_read_missing');
    const { data, error } = read;
    if (error !== null && error !== undefined) {
        return plain(error) && isNotFoundError(error as { status?: number; code?: string; message?: string })
            ? { verdict: 'PROVEN', via: 'not_found_error' } : unproven('auth_error_not_not_found');
    }
    // No error: only an explicit `{ data: { user: null }, error: null }` says the user is gone.
    if (error !== null || !plain(data) || !Object.prototype.hasOwnProperty.call(data, 'user')) return unproven('auth_read_malformed');
    if (data.user === null) return { verdict: 'PROVEN', via: 'explicit_null_user' };
    return plain(data.user) ? { verdict: 'PRESENT' } : unproven('auth_read_malformed');
}
