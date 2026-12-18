"use strict";
const {DISPATCHES}=require('./regression-sequence.cjs');

/**
 * Sam 12-17: the REVIEWED configuration of specs that declare no provider-readback stage (rwt-pending-start-navigation,
 * rwt-abandon-and-two-tabs, and the rwtAdverseJourney specs). Telemetry `not-declared` comes only from this list, never
 * from an empty receipt alone: a suite outside it whose bindings are empty stays `unverified`. J4.a's suite is not here.
 */
const NO_READBACK_STAGE_SPECS=Object.freeze(['tests/live/rwt-pending-start-navigation.live.spec.ts',
    'tests/live/rwt-abandon-and-two-tabs.live.spec.ts','tests/live/rwt-adverse-mic-denied.live.spec.ts',
    'tests/live/rwt-adverse-mic-model.live.spec.ts']);
const configured=DISPATCHES.filter(d=>NO_READBACK_STAGE_SPECS.includes(d.spec));
const NO_READBACK_STAGE_SUITES=Object.freeze(configured.flatMap(d=>Object.keys(d.suites??{})).sort());
const NO_READBACK_STAGE_LEGS=Object.freeze(configured.flatMap(d=>Object.values(d.suites??{}).flat()).sort());
module.exports={NO_READBACK_STAGE_SPECS,NO_READBACK_STAGE_SUITES,NO_READBACK_STAGE_LEGS};
