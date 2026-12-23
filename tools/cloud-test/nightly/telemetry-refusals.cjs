"use strict";
/**
 * PO 2026-12-22 (evidence only): the closed labels for why an ordinary leg's independent readback did not verify
 * (ordinary-readback.cjs). Each refusal names the first check that refused; `readback-not-qualified` also carries the readback's
 * own closed cause. They are carried beside `telemetryVerified:false` and never read by a score or a verdict.
 */
const TELEMETRY_REFUSALS=Object.freeze(['input-unbound','suite-set-mismatch','receipt-unreadable','release-mismatch','binding-empty',
    'binding-missing','binding-malformed','run-header-mismatch','run-binding-mismatch','readback-threw','readback-unsettled',
    'suite-not-evaluated','readback-not-qualified']);
const READBACK_CAUSES=Object.freeze(['readback-journey-not-identified','readback-events-missing','readback-stage-unproven','readback-unqualified']);
module.exports={TELEMETRY_REFUSALS,READBACK_CAUSES};
