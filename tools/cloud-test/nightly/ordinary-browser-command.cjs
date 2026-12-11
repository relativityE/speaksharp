"use strict";
const {DISPATCHES, grepFor} = require('./regression-sequence.cjs');

/** Only the zero-coaching specs use this path. The actual workflow admission is separate. */
function ordinaryBrowserCommand(dispatchId) {
    const d = DISPATCHES.find(item => item.id === dispatchId);
    if (!d || d.coaching !== 0 || d.claudeGrantFor || d.parentRunner || d.consent !== 'save_on') return null;
    return Object.freeze(['pnpm','exec','playwright','test',d.spec,'--grep',grepFor(d),
        '--config=playwright.nightly-deployed.config.ts','--project=deployed-live-chromium','--reporter=line',
        '--workers=1','--retries=0','--forbid-only']);
}

module.exports = {ordinaryBrowserCommand};
