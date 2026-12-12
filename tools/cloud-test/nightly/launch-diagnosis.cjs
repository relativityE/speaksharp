"use strict";
// Shared by the coaching and ordinary nightly dispositions, which are uploaded.
const SLUG=/^[a-z][a-z0-9-]{0,79}$/;
const OUTPUT_CLASSES=new Set(['blocked-setup','no-tests-found','browser-launch-failed','timeout','config-or-module-error',
    'test-failed','test-passed','no-output','unclassified']);
/**
 * Why a launch gave no exact proof, in content-free form: the launcher's own refusal slug and, if Playwright spawned,
 * its exit code, timeout, duration and output category. Anything else (free text, unknown keys) is dropped, because
 * this disposition is uploaded. It never changes the stop decision or the top-level reason.
 */
function launchDiagnosis(launched){
    const launchReason=typeof launched?.reason==='string'&&SLUG.test(launched.reason)?launched.reason:'unreported';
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

module.exports={launchDiagnosis};
