"use strict";
// Shared by the coaching and ordinary nightly dispositions, which are uploaded.
// Only the launchers' own reason codes (run-owned-browser, the coaching browser port, the J8 launcher). A slug pattern
// is not enough: lowercase-and-hyphen text such as a key or a name would pass it. A test keeps this set equal to the
// codes those modules can return.
const LAUNCH_REASONS=new Set([
    'run-owned-browser-admission-unreadable','run-owned-browser-admission-unverified','run-owned-browser-capability-missing',
    'run-owned-browser-checkout-not-fresh','run-owned-browser-checkout-unreadable','run-owned-browser-ended-without-proof',
    'run-owned-browser-input-unverified','run-owned-browser-process-tree-unverified','run-owned-browser-receipt-set-mismatch',
    'run-owned-browser-receipt-unreadable','run-owned-browser-receipt-unverified','run-owned-browser-reservation-refused',
    'run-owned-browser-serving-drift','run-owned-coaching-boundary-unverified',
    'coaching-port-checkpoint-steps-invalid','coaching-port-clock-invalid','coaching-port-email-domain-invalid','coaching-port-grant-unverified','coaching-port-fallback-grant-unverified',
    'coaching-port-plan-unverified','coaching-port-runner-temp-invalid',
    'j8-checkout-not-fresh','j8-checkout-unreadable','j8-interrupted-run-recovery-not-verified','j8-parent-process-not-proven-drained','j8-parent-result-missing',
    'j8-parent-runtime-unreadable','j8-parent-summary-unverified','j8-private-directory-unverified',
    'j8-protected-launch-inputs-unverified','j8-receipt-binding-unverified','j8-receipt-directory-missing',
    'j8-receipt-set-unverified','j8-receipt-size-unverified','j8-receipt-type-unverified',
]);
const OUTPUT_CLASSES=new Set(['blocked-setup','no-tests-found','browser-launch-failed','timeout','config-or-module-error',
    'test-failed','test-passed','no-output','unclassified']);
/**
 * Why a launch gave no exact proof, in content-free form: the launcher's own refusal code and, if Playwright spawned,
 * its exit code, timeout, duration and output category. Anything else (free text, unknown keys) is dropped, because
 * this disposition is uploaded. It never changes the stop decision or the top-level reason.
 */
function launchDiagnosis(launched){
    const launchReason=LAUNCH_REASONS.has(launched?.reason)?launched.reason:'unreported';
    const l=launched?.launch;
    if(!l||typeof l!=='object')return {launchReason};
    return {launchReason,launch:{
        spawned:l.spawned===true,
        exitCode:Number.isInteger(l.exitCode)?l.exitCode:null,
        timedOut:l.timedOut===true,
        ms:Number.isInteger(l.ms)&&l.ms>=0?l.ms:null,
        outputClass:OUTPUT_CLASSES.has(l.outputClass)?l.outputClass:'unclassified',
    }};
}

module.exports={launchDiagnosis,LAUNCH_REASONS};
