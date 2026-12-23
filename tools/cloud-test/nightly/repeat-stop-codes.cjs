"use strict";
/**
 * PO 2026-12-22 (evidence only): the repeated take's closed Stop/hold codes, in the order rwtSaveHold.ts REPEAT_STOP_FAILURES
 * lists them (a unit test keeps the two identical). `none` marks a passing row; every other code names the predicate that failed.
 */
const REPEAT_STOP_CODES=Object.freeze(['none','hold-never-observed','hold-replaced','hold-not-stoppable','hold-below-minimum',
    'stop-replaced','stop-not-stoppable','stop-unreadable','stop-not-confirmed','mic-live-after-stop','unlisted']);
/** The codes a FAIL row can publish as its kind. */
const REPEAT_STOP_FAIL_CODES=Object.freeze(REPEAT_STOP_CODES.filter(c=>c!=='none'));
module.exports={REPEAT_STOP_CODES,REPEAT_STOP_FAIL_CODES};
