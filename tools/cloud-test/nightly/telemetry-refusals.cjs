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
/**
 * Run 51690450753 (evidence only): which declared stage held and which required family was missing or duplicated. Closed
 * vocabularies only (review, 25 Dec): the governed qualification stages and event families of
 * frontend/src/services/telemetry/completenessGate.ts and deliveryReceiptGate.ts, pinned to those sources by a test. Never an
 * id, a count or a reason's text.
 */
const READBACK_STAGES=Object.freeze([
    'analytics_inventory', 'session_pdf_export', 'retry_full_save_receipt', 'share_feedback', 'practice_again',
    'session_during', 'session_after_open_mic', 'session_interrupted_repeat', 'session_after_focus_points']);
const READBACK_FAMILIES=Object.freeze([
    'telemetry_positive_control', 'account_identified', 'recording_intent', 'recording_state', 'session_started',
    'session_saved', 'transcript_authority', 'practice_loop', 'journey_step', 'stage_latency', 'products_menu_opened',
    'saved_review_revisited', 'session_pdf_downloaded', 'model_attribution_receipt', 'feedback_dialog_opened',
    'feedback_field', 'feedback_submit', 'saved_review_practice_action', 'private_model_acquisition_start',
    'private_model_acquisition_success', 'transcript_stability', 'mic_observability', 'filler_measurement',
    'retention_observation', 'ai_coaching_lifecycle', 'coverage_evaluation', 'coverage_point']);
const EXACTLY_ONCE_FAMILIES=Object.freeze(['telemetry_positive_control', 'session_started', 'session_saved']);
const READBACK_CODES_MAX=12;
const STAGE_SET=new Set(READBACK_STAGES),FAMILY_SET=new Set(READBACK_FAMILIES),ONCE_SET=new Set(EXACTLY_ONCE_FAMILIES);
/** One code, checked against the closed vocabularies: `stage:<stage>:missing-family|invariant`, `family:<family>`, `duplicate:<once>`. */
function readbackCode(c){
    if(typeof c!=='string')return false;
    const parts=c.split(':');
    if(parts[0]==='stage')return parts.length===3&&STAGE_SET.has(parts[1])&&(parts[2]==='missing-family'||parts[2]==='invariant');
    if(parts.length!==2)return false;
    return parts[0]==='family'?FAMILY_SET.has(parts[1]):parts[0]==='duplicate'?ONCE_SET.has(parts[1]):false;
}
/** A list of such codes, re-checked: at most twelve, distinct, each in the closed vocabulary; anything else is null. */
const readbackCodes=v=>Array.isArray(v)&&v.length>0&&v.length<=READBACK_CODES_MAX&&new Set(v).size===v.length
    &&v.every(readbackCode)?[...v]:null;
module.exports={TELEMETRY_REFUSALS,READBACK_CAUSES,READBACK_STAGES,READBACK_FAMILIES,EXACTLY_ONCE_FAMILIES,READBACK_CODES_MAX,readbackCode,readbackCodes};
