"use strict";
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const result = (outcome, reason) => ({ outcome, reason });
const unresolved = () => result('HOLD', 'exact-server-observation-unavailable');
const coachHold = reason => result('HOLD', reason); // Closed names: hold-codes.cjs REFUSAL_HOLD_CODES.
const good = () => result('PASS', 'expected-expired-trial-refusal');
const bad = () => result('FAIL', 'wrong-expired-trial-response');
const safeStatus = (r, accepted) => plain(r) && Number.isInteger(r.status) && accepted.includes(r.status) && plain(r.body);

// Evaluates response observations only. Never reads authentication, invokes a provider, or writes product data.
function judgeTrialRefusalReceipts({ binding, start, save, coaching } = {}) {
    const b = binding ?? {};
    if (b.ownedIdentityVerified !== true || b.freshSignInVerified !== true ||
        !SHA.test(b.expectedRelease ?? '') || b.beforeRelease !== b.expectedRelease || b.afterRelease !== b.expectedRelease)
        return { start: unresolved(), save: unresolved(), coaching: unresolved() };

    const startVerdict = !safeStatus(start, [200]) ? unresolved()
        : start.body.can_start === false && start.body.error === 'trial_expired' ? good() : bad();
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const saveVerdict = !safeStatus(save, [200]) || !count(save.ownedTakeCountBefore) || !count(save.ownedTakeCountAfter)
        ? unresolved()
        : save.body.new_session === null && save.body.usage_exceeded === true && save.body.error === 'trial_expired' &&
            save.ownedTakeCountBefore === save.ownedTakeCountAfter ? good() : bad();

    // PO 12-20: the payment wall hides an expired account's saved work from that account (migration 20261114170000), so the server
    // answers a coaching request for it with 404 "session not found" before any entitlement read. That refuses coaching only when
    // the run proves the take is still there (read with the service role), no provider ran and no coaching was saved.
    let coachVerdict = coachHold(!plain(coaching) ? 'coaching-answer-unobserved' : 'coaching-answer-unexpected-status');
    if (safeStatus(coaching, [200, 402, 403, 404])) {
        coachVerdict = coachHold('coaching-answer-unbound');
        const d = coaching.body.diagnostics;
        if (plain(d) && d.schema_version === 'coaching_diagnostic_v1' && d.status === coaching.status &&
            d.client_release_id === b.expectedRelease && ID.test(coaching.requestId ?? '') &&
            d.request_id === coaching.requestId && count(d.provider_attempts)) {
            const closed = d.provider === 'none' && d.outcome === 'failure';
            coachVerdict = d.provider_attempts > 0 ? result('FAIL', 'provider-ran-for-expired-trial')
                : coaching.status === 404 ? coaching.body.code !== 'session_not_found' || d.reason !== 'session_not_found' || d.phase !== 'auth' || !closed ? bad()
                    : coaching.coachingSaved === true ? bad()
                        : coaching.savedTakePresent === true && coaching.coachingSaved === false ? good() : coachHold('coaching-take-unproven')
                : coaching.status === 403 && coaching.body.code === 'access_denied' && d.reason === 'access_denied' &&
                    d.phase === 'entitlement' && closed ? good() : bad();
        }
    }
    return { start: startVerdict, save: saveVerdict, coaching: coachVerdict };
}
module.exports = { judgeTrialRefusalReceipts };
