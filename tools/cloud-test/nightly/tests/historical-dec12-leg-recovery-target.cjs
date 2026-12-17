"use strict";
/**
 * The Dec 12 J7.a leg-recovery target, frozen as reviewed (Sam, 12-13). The active NIGHTLY_LEG_RECOVERY_TARGET moved to
 * J7.c of manual occurrence 2026-12-16-run-49809044924; these values keep the Dec 12 assertions binding to exactly the
 * target they were written for. A scheduled occurrence: bound under its date key.
 */
module.exports = Object.freeze({
    slot: '2026-12-12T03:00:00Z',
    runId: '49002004878',
    attempt: 1,
    leg: 'J7.a',
    sourceSha: '3310f665e7095f63b893414060b7a8f21842646d',
    servedSha: '3d0680d0edba3153ff3d24445d17c4a492101381',
    accountLabel: 'adverse-mic-denied',
});
