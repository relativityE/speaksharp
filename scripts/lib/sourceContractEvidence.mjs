import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {WORKFLOW_CONSOLIDATION_INPUTS,inspectWorkflowConsolidationInput,workflowConsolidationInputs} from './workflowConsolidationSourceEvidence.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const SOURCE_CONSUMER='tests/unit/sourceContractEvidence.test.js';
export const SOURCE_ASSERTION='consumes registered source inputs with fault-sensitive contracts and no live credit';
export const CASE07_APPLY='product_release/evidence/retained/case07-apply.proposed.sql';
export const CASE07_ROLLBACK='product_release/evidence/retained/case07-rollback.proposed.sql';
const FIXTURE_GENERATOR='tests/fixtures/rwt/generate-rwt-tts-fixtures.sh';
export const BILLING_SPEC='tests/billing/user-journey/journey.billing.spec.ts';
export const BILLING_TARGET='tests/billing/user-journey/sandbox-target.json';
export const BILLING_README='tests/billing/user-journey/README.md';
export const NIGHTLY_JOURNEY_PLAN='tools/cloud-test/nightly/journey-plan.cjs';
export const E2E_GUIDE='tests/README.md';
export const TESTING_GUIDE='tests/TESTING.md';
export const TRIAL_EXPIRY_SPEC='tests/live/rwt-trial-expiry-crossing.live.spec.ts';
export const TRIAL_REFUSAL_BROWSER='tests/live/helpers/rwtTrialRefusalBrowser.ts';
const GUIDE_AUTHORITIES={
  [E2E_GUIDE]:{
    'tools/cloud-test/nightly/regression-run.cjs':[
      'for (const [leg, v] of scored.legs) record(leg, v.outcome, v.reason);',
      'if (scored.stop) {',
      "fault('executor', e); continue;",
      'if (!preflightMatches(releasePolicy, pre, expectedSha)) {',
    ],
    'tools/cloud-test/nightly/release-binding-policy.cjs':[
      'return preflight?.served === releaseSha && (policy === NIGHTLY || preflight.main === releaseSha);',
      "return result?.allowed === true && result.state === 'SERVED' && result.releaseSha === releaseSha;",
    ],
    'frontend/src/hooks/useUserProfile.ts':['window.__e2eProfileLoaded__ = true;'],
    'frontend/src/lib/e2e-bridge.ts':['e2eWindow.__e2eBridgeReady__ = true;'],
    'tools/cloud-test/nightly/README.md':['regression-run.cjs'],
    'product_release/QUALITY.md':['do not dump private speech, coaching or credentials.'],
  },
  [TESTING_GUIDE]:{
    'product_release/QUALITY.md':[
      'Prefer real implementations, then governed E2E configuration, then the test registry, with local mocks last',
      '**Gate 1 (Product truth):**','**Gate 5 (UX smoke):**',
    ],
    [E2E_GUIDE]:['## 🛠️ Infrastructure Layers'],
    'tests/TEST_PLAYBOOK.md':['# Test command and evidence guide'],
    'tests/CODEBASE_FIX_APPROACH.md':['# Boundary-focused debugging'],
  },
};
// Keep prose links bound to the real repository paths this reader consumes. The docs-lane
// scanner must see those exact paths, not infer a wildcard from Markdown's link delimiters.
const guideLink=(from,label,to)=>{
  const relative=path.posix.relative(path.posix.dirname(from),to);
  return `[${label}](${relative.startsWith('.')?relative:`./${relative}`})`;
};
const QUALITY_GUIDE='product_release/QUALITY.md';
const GUIDE_CLAIMS={
  [E2E_GUIDE]:[
    `The ${guideLink(E2E_GUIDE,'nightly sequence','tools/cloud-test/nightly/README.md')} records ordinary failures per leg and continues; it stops only when the release or execution can no longer be verified or a safety stop applies.`,
    '`__e2eProfileLoaded__`, `__e2eBridgeReady__`',
    'Record sanitized error codes, transitions and timings only. Do not copy transcript-bearing console text, audio or raw payloads into logs or shared artifacts.',
  ],
  [TESTING_GUIDE]:[
    `${guideLink(TESTING_GUIDE,path.posix.basename(QUALITY_GUIDE),QUALITY_GUIDE)} owns the testing strategy, mock hierarchy and acceptance gates.`,
    `${guideLink(TESTING_GUIDE,'E2E guide',E2E_GUIDE)}: Playwright infrastructure and assertions.`,
    `${guideLink(TESTING_GUIDE,'Test playbook','tests/TEST_PLAYBOOK.md')}: commands, evidence and execution boundaries.`,
    `${guideLink(TESTING_GUIDE,'Boundary-focused debugging','tests/CODEBASE_FIX_APPROACH.md')}: how to isolate a failure.`,
  ],
};

function inspectTestingGuide(root,file,source) {
  const claims=GUIDE_CLAIMS[file];
  const visible=text=>text.replace(/<!--[\s\S]*?-->/g,'').replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*/gm,'');
  const hasClaims=text=>claims.every(claim=>visible(text).split(claim).length===2);
  if(!hasClaims(source)) throw new Error('Testing guide claim contract failed');
  const authorities=Object.entries(GUIDE_AUTHORITIES[file]);
  for(const [target,required] of authorities) {
    const upstream=read(root,target);
    // Tokenize executable sources so an old line preserved in a comment cannot satisfy a claim.
    const executable=/\.(?:cjs|ts)$/.test(target);
    const claimsSource=executable?tokens(root,upstream):visible(upstream);
    const contains=fragment=>claimsSource.includes(executable?tokens(root,fragment):fragment);
    if(!required.every(contains)) throw new Error(`Testing guide authority contract failed: ${target}`);
  }
  const faults=claims.map(claim=>source.replace(claim,'CLAIM_REMOVED'));
  if(faults.some(hasClaims)) throw new Error('Testing guide fault escaped');
  return {file,sha256:hash(source),kind:'document-scope-contract',checks:claims.length,
    detectedFaults:faults.length,liveExecution:'NOT RUN',scope:'documented testing guidance and authorities only; no browser or live journey credit'};
}

const PRIVATE_BENCHMARK_SOURCES=Object.freeze([
  "tests/helpers/longformCredentials.ts",
  "tests/live/private-cache.live.spec.ts",
  "tests/live/private-longform-timing.live.spec.ts",
  "tests/live/helpers/zeroHuggingFaceAudit.mjs",
  "tests/live/helpers/zeroHuggingFaceAudit.d.mts",
  "tests/live/helpers/exactSiteModelAudit.mjs",
  "tests/live/helpers/exactSiteModelAudit.d.mts",
  "tests/fixtures/stt-isomorphic/washington-speeches.ts"
]);

export const SOURCE_CONTRACTS=Object.freeze([
  'tests/canary/smoke.canary.spec.ts',
  'tests/live/rwt-open-mic-first-session.live.spec.ts',
  'tests/fixtures/rwt/rwt-fixtures.manifest.json',
  // #1548 route contracts (#1724): the canonical /progress destinations, as wiring only.
  'tests/live/rwt-products-navigation.live.spec.ts',
  'tests/live/private-recording-proof.live.spec.ts',
  'tests/live/report-page-context.live.spec.ts',
  // #1712 (A3-3.a under #1643): the Account page offers Delete account, read-only, as wiring only.
  'tests/live/account-delete-entry-a3-3.live.spec.ts',
  CASE07_APPLY,
  CASE07_ROLLBACK,
  BILLING_SPEC,
  BILLING_TARGET,
  BILLING_README,
  E2E_GUIDE,
  TESTING_GUIDE,
  "tests/billing/user-journey/paid-value-loop.billing.spec.ts",
  "tests/billing/user-journey/closed-tab-retention.billing.spec.ts",
  // J1.f / J7.d (#1953): the disposable-stack deletion journeys, as wiring only; the browser legs run in their protected workflow.
  'tests/billing/user-journey/account-deletion.billing.spec.ts',
  "tests/billing/user-journey/journeySteps.mjs",
  "tests/billing/user-journey/paidLoopSteps.mjs",
  "tests/billing/user-journey/sandbox-target.local.json",
  "tests/billing/user-journey/journeySteps.d.mts",
  "tests/billing/user-journey/localStackReceipt.d.mts",
  "tests/billing/user-journey/localStackResources.d.mts",
  "tests/billing/user-journey/paidLoopSteps.d.mts",
  "tests/billing/user-journey/runnerPlan.d.mts",
  "tests/billing/user-journey/runnerPreflight.d.mts",
  // #2051 enrollment_stop: the local payments switch, as its refusal and single-line-edit statements only; it runs in the
  // protected local-stack workflow, and its refusal exits run in rollbackRehearsal.test.ts.
  "tests/billing/user-journey/localPaymentsSwitch.sh",

  // #1760 model comparison: operator-run harness and evaluator inputs with no unit execution of their own. Wiring, text and
  // data contracts only; the live in-app comparison, the standalone evaluator, browsers and models are NOT RUN.
  'tests/model-dropin/inAppComparison.live.spec.ts',
  'tests/model-dropin/playwright.in-app.config.ts',
  'tests/model-dropin/run-bounded-comparison.mjs',
  'tests/model-dropin/run-bounded-comparison.d.mts',
  'tests/model-dropin/qualification.d.mts',
  'tests/model-dropin/transportBoundary.ts',
  'tests/model-dropin/EXECUTION.md',
  'tests/evidence/fixtures/model-evaluator/baseline-shared-v2.json',
  'tests/evidence/fixtures/model-evaluator/candidate-parakeet-tdt-v3.json',
  'tests/evidence/fixtures/model-evaluator/candidate-granite-turboctc.json',
  'tests/evidence/fixtures/model-evaluator/candidate-kirinki-110m-int8.json',
  'tests/evidence/fixtures/model-evaluator/candidate-parakeet-tdt-110m-int8.json',
  'tests/evidence/fixtures/model-evaluator/device-local-registered.json',
  'tests/evidence/fixtures/model-evaluator/corpus-synthetic-degraded.json',
  'tests/evidence/fixtures/model-evaluator/corpus-fixture-001-paired.json',
  'tests/evidence/fixtures/model-evaluator/product-campaign.json',
  'tests/evidence/fixtures/model-evaluator/product-campaign.parakeet-fixture-001.json',
  'tests/evidence/fixtures/model-evaluator/corpus-meaning.json',
  'tests/evidence/fixtures/model-evaluator/meaning-shipped.json',
  'tests/evidence/fixtures/model-evaluator/filler-gap-check-only.json',
  FIXTURE_GENERATOR,
  // #1811: source consumption only. These browser drivers are never executed by this consumer.
  'tests/live/rwt-abandon-and-two-tabs.live.spec.ts',
  'tests/live/rwt-adverse-mic-denied.live.spec.ts',
  'tests/live/rwt-adverse-mic-model.live.spec.ts',
  'tests/live/rwt-feedback-association-boundaries.live.spec.ts',
  'tests/live/rwt-pending-start-navigation.live.spec.ts',
  'tests/live/rwt-save-retry-recovery.live.spec.ts',
  'tests/live/helpers/rwtFocusPointsJourney.ts',
  'tests/live/helpers/rwtAdverseJourney.ts',
  'tests/live/auth.live.spec.ts',
  // Single-target nightly leg recovery: entry-point wiring only. Never executed here; no account is read or removed.
  'tests/live/nightly-leg-recovery.live.spec.ts',
  'tests/live/nightly-j1e-recovery.live.spec.ts',
  'tests/live/nightly-j1-recovery.live.spec.ts',
  // G10 (Dec 25): J1.c and J1.d on their own run-owned accounts: entry-point wiring only. Never executed here; the journeys run in
  // the protected nightly, and their helpers' pure verdicts run in tests/unit/rwtJ1OwnAccount.test.ts.
  'tests/live/rwt-j1-own-account.live.spec.ts',
  // Read-only run-wide nightly inventory: entry-point wiring only. Never executed here; nothing is read from Production.
  'tests/live/nightly-run-inventory.live.spec.ts',
  // #2187 (R3): the Practice Loop journey's 1+1 count reads the AI step under "Coach’s note" first. Wiring only; never run here.
  'tests/live/practice-loop-journey.live.spec.ts',
  // Stripe LIVE/TEST separation: the signed no-op event's stated mode and the runtime accounts' server-side test marker, as wiring
  // only. Never run here; deployed readiness needs its own approved run. The webhook's own answer to this event runs in
  // stripe-webhook/mode-isolation.test.ts, and what the marker refuses in _shared/billingAccount.test.ts.
  'tests/live/stripe-webhook-readiness.live.spec.ts',
  'tests/live/stripe-paid-soft-launch-runtime.live.spec.ts',
  // Protected J1.e browser wiring only. No deployed-path or verdict credit.
  TRIAL_EXPIRY_SPEC,
  TRIAL_REFUSAL_BROWSER,
  'tests/e2e/helpers/feedbackDiagnosticsJourney.ts',
  // PO 2026-12-26: the real ten-minute take, run on one computer only (about 15 minutes of real time), and the isolated app it shares
  // with the turn-key STT browser proof. Wiring only: this consumer records nothing and never runs either file.
  'tests/local/ten-minute-take.spec.ts',
  'tests/e2e/helpers/isolatedRealWorkerApp.ts',
  // The test label on live runs' public pages: where each live test base attaches it, and the dispatch-only three-session proof's
  // label before it opens sign-up. Wiring only: no browser opens here and no live run is claimed. What the label does to an
  // address runs in tests/unit/rwtTestVisit.test.ts; a popup's own first navigation is not covered by either.
  'tests/live/helpers/deployedLiveTest.ts',
  'tests/live/helpers/rwtProductionTest.ts',
  'tests/live/three-session-retention-proof.live.spec.ts',
  // What every browser test's page fails on. Wiring only: the browser tests that use it run in their own CI jobs.
  'tests/e2e/fixtures.ts',
  ...WORKFLOW_CONSOLIDATION_INPUTS,
  ...PRIVATE_BENCHMARK_SOURCES,
]);
const MODEL_ADAPTER='./scripts/model-evaluator/adapters/candidate-browser.ts';
const arm=(candidateId,engine,modelId,assetDigest,runtime,backend)=>Object.freeze({kind:'json',pins:[
  [['version'],1],[['adapterModule'],MODEL_ADAPTER],[['adapterOptions','candidateId'],candidateId],
  [['adapterOptions','consentToDownload'],false],[['identity','engine'],engine],[['identity','modelId'],modelId],
  [['identity','assetDigest'],assetDigest],[['identity','runtime'],runtime],[['identity','backend'],backend]]});
// A model the evaluator runs under Node: its files are fetched on request, so the manifest's own inventory digest is the pin.
const nodeArm=(modelId,revision,assetDigest,assetDirectory)=>Object.freeze({kind:'json',pins:[
  [['version'],1],[['adapterModule'],'./scripts/model-evaluator/adapters/nemo-tdt-onnx.ts'],[['identity','engine'],'nemo-tdt-onnx'],
  [['identity','modelId'],modelId],[['identity','revision'],revision],[['identity','assetDigest'],assetDigest],
  [['identity','runtime'],'onnxruntime-node@1.30.0'],[['identity','backend'],'node-cpu'],[['adapterOptions','assetDirectory'],assetDirectory]]});
const WAV={'fixture-001':'500dc7ab81937cab98f6b3ef4da9b29ee1093b583e1a677840ea8458b92ef247'};
// Pinned evaluator inputs: every pin must hold exactly, and a corpus consumes each referenced WAV by digest (as the evaluator does).
const DATA_CONTRACTS=Object.freeze({
"tests/billing/user-journey/sandbox-target.local.json":Object.freeze({kind:"json",pins:[[["status"], "LOCAL_DISPOSABLE_STACK"], [["appOrigin"], "http://localhost:5173"], [["apiOrigin"], "http://127.0.0.1:54321"], [["productionApiOrigin"], "https://yxlapjuovrsvjswkwnrk.supabase.co"]]}),

  'tests/evidence/fixtures/model-evaluator/baseline-shared-v2.json':arm('v2:base.en','private-v2','Xenova/whisper-base.en',
    'c7eaa6a9f8ccacbdafce2092d8e03752e2540acf0d4d87b01aebb05f6ba1d110','@xenova/transformers@2.17.2','wasm'),
  'tests/evidence/fixtures/model-evaluator/candidate-parakeet-tdt-v3.json':arm('parakeet:tdt-v3:int8','parakeet-tdt','nvidia/parakeet-tdt-0.6b-v3',
    'a4646f1dac9191a8b65634526bda1c6619e148d1e1b58e2c60b1522fba7536fe','parakeet.js@1.4.4','wasm'),
  'tests/evidence/fixtures/model-evaluator/candidate-granite-turboctc.json':arm('granite:turboctc-q4f16','granite-ctc',
    'ibm-granite/granite-speech-5.0-470m-turboctc','3d20c877a2764c504ed79c38598579f47cdb1f57b004af4b76ee0b4af3944d62','onnxruntime-web@1.26.0','webgpu'),
  'tests/evidence/fixtures/model-evaluator/candidate-kirinki-110m-int8.json':nodeArm('FeanorLabs/Kirinki-110M','1235d822bffaca1bba101d70e9e6ca458c9191cf',
    '4a5b7ef5da52867ffda75a5149fd4cde4138a66518a395b9946ea054ba6221a3','.cache/model-evaluator/kirinki-110m-int8'),
  'tests/evidence/fixtures/model-evaluator/candidate-parakeet-tdt-110m-int8.json':nodeArm('akm9191/sherpa-onnx-parakeet-tdt-110m-int8','c15c8bf5d4d9b189fb45b423b285a2dffae39064',
    '0c7ba92dd2fa870feb1f51c5cc186893820d85730815a12e9c46d6f7bce5b0fa','.cache/model-evaluator/parakeet-tdt-110m-int8'),
  'tests/evidence/fixtures/model-evaluator/device-local-registered.json':Object.freeze({kind:'json',pins:[[['version'],1],
    [['baseUrl'],'http://127.0.0.1:5173'],[['backend'],'registered'],[['headless'],false],[['expectedGpuVendor'],'apple']]}),
  'tests/evidence/fixtures/model-evaluator/corpus-synthetic-degraded.json':Object.freeze({kind:'json',corpus:true,pins:[[['version'],1],[['trials'],2],
    [['clips','length'],3],[['clips',0,'id'],'fixture-001-mute'],[['clips',0,'control','kind'],'mute'],
    [['clips',1,'id'],'fixture-002-prefix-250ms'],[['clips',1,'control','kind'],'prefix-250ms'],
    [['clips',2,'id'],'fixture-003-mute'],[['clips',2,'control','kind'],'mute']]}),
  'tests/evidence/fixtures/model-evaluator/corpus-fixture-001-paired.json':Object.freeze({kind:'json',corpus:true,pins:[[['version'],1],[['trials'],3],
    [['clips','length'],1],[['clips',0,'id'],'fixture-001'],[['clips',0,'wavSha256'],WAV['fixture-001']]]}),
  'tests/evidence/fixtures/model-evaluator/product-campaign.json':Object.freeze({kind:'json',pins:[[['schemaVersion'],1],[['mode'],'product-lifecycle'],
    [['candidates'],['v2:base.en','parakeet:tdt-v3:int8','granite:turboctc-q4f16']],
    [['corpus'],'tests/evidence/fixtures/model-evaluator/corpus-synthetic-smoke.json'],[['maximumTakes'],18]]}),
  'tests/evidence/fixtures/model-evaluator/product-campaign.parakeet-fixture-001.json':Object.freeze({kind:'json',pins:[[['schemaVersion'],1],
    [['mode'],'product-lifecycle'],[['candidates'],['v2:base.en','parakeet:tdt-v3:int8']],
    [['corpus'],'tests/evidence/fixtures/model-evaluator/corpus-fixture-001-paired.json'],[['maximumTakes'],6]]}),
  // Data only: the frozen Focus Points sentences, the shipped meaning model, and the shipped speech model with its last filler step alone.
  'tests/evidence/fixtures/model-evaluator/corpus-meaning.json':Object.freeze({kind:'json',pins:[[['version'],1],[['kind'],'meaning'],[['trials'],2],
    [['frozenSha256'],'23a228c55c60348a1d276b654e8990b59e173df30edf0dd6b425aab77a9166f1']]}),
  'tests/evidence/fixtures/model-evaluator/meaning-shipped.json':Object.freeze({kind:'json',pins:[[['version'],1],[['kind'],'meaning'],[['shipped'],true]]}),
  'tests/evidence/fixtures/model-evaluator/filler-gap-check-only.json':Object.freeze({kind:'json',pins:[[['version'],1],[['adapterOptions','candidateId'],'v2:base.en'],
    [['adapterOptions','fillerSteps'],'gap_check_only']]}),
});
// Operator documentation: each required statement must appear exactly once (a raw-text wiring contract).
const TEXT_CONTRACTS=Object.freeze({
"tests/billing/user-journey/localPaymentsSwitch.sh":Object.freeze(["[ \"${BILLING_PAYMENTS_SWITCH:-}\" = 'ISOLATED-TEST-MODE-ONLY' ] || exit 3", "[ \"${BILLING_SANDBOX_TARGET:-}\" = 'local-disposable-stack' ] || exit 3", "case \"${LOCAL_API_URL:-}\" in http://127.0.0.1:54321|http://localhost:54321) ;; *) exit 3 ;; esac", "[[ \"${LOCAL_STACK_PROJECT:-}\" =~ ^billing-local-stack-[0-9]{1,20}-[0-9]{1,6}$ ]] || exit 3", "[ \"$(grep -c '^PAYMENTS_ENABLED=' \"$env_file\")\" = '1' ] || exit 5", "sed -i \"s/^PAYMENTS_ENABLED=.*/PAYMENTS_ENABLED=$value/\" \"$env_file\"", "grep -qx \"PAYMENTS_ENABLED=$value\" \"$env_file\" || exit 5", "[ -n \"$(docker ps -q --filter \"name=^/${edge}\\$\" --filter status=running)\" ] || exit 9"]),
"tests/billing/user-journey/journeySteps.mjs":Object.freeze(["// The billing journeys and the steps each must prove. One source for the spec (via contract.ts), the workflow's\n// combined-receipt finalizer (localStackReceipt.mjs) and the runner plan (runnerPlan.mjs), so they can't drift.\nimport { PAID_LOOP_STEPS } from './paidLoopSteps.mjs';\n\n/** The three lifecycle journeys a run without a mode collects (unchanged). */\nexport const BILLING_JOURNEYS = Object.freeze(['conversion', 'renewal_recovery', 'portal_expiry']);\n/**\n * Branches only the Stripe test-mode runner's full mode adds. Each has its own fixture, test and receipt.\n * `paid_account_kept` is J9.a: a seeded test-mode proof, never evidence of calendar-time longevity.\n */\nexport const FULL_MODE_JOURNEYS = Object.freeze(['failed_checkout', 'portal_recovery', 'refund_period_end', 'restore_access', 'paid_account_kept',\n  'webhook_redelivery', 'enrollment_stop']);\nexport const RUNNER_JOURNEYS = Object.freeze([...BILLING_JOURNEYS, ...FULL_MODE_JOURNEYS]);\n/**\n * The outcome 8 paid value loop (#1822). It has its own spec, Playwright config and runner mode (`paid_loop`), so the\n * lifecycle spec never collects it and billing's verdict never depends on it, but it runs on the same disposable\n * local stack and goes through the same receipt path.\n */\nexport const PAID_LOOP_JOURNEYS = Object.freeze(['paid_value_loop']);\n/**\n * A release proof, dispatched on its own and in no runner mode, so no nightly or plan counts it: a paying account deletes itself\n * on this stack with payments on, and a billing page opened before the deletion can change nothing afterwards.\n */\nexport const RELEASE_PROOF_JOURNEYS = Object.freeze(['paid_account_deletion']);\n/**\n * Proofs about the runner itself, never billing evidence, and in no runner mode. `teardown_timeout` (run 47418828925): a journey\n * that makes its own Stripe test fixture, then stalls past a short test timeout, so the workflow's own Stripe residue check shows\n * the teardown still ran. It can never pass: its stall step is never reached.\n */\nexport const PROOF_JOURNEYS = Object.freeze(['teardown_timeout']);\n/** Every journey the local-stack workflow may dispatch, and so every journey its combined receipt accepts. */\nexport const LOCAL_STACK_JOURNEYS = Object.freeze([...RUNNER_JOURNEYS, ...PAID_LOOP_JOURNEYS, ...RELEASE_PROOF_JOURNEYS, ...PROOF_JOURNEYS]);\nexport const RUNNER_MODES = Object.freeze(['smoke', 'full']);\n\nconst PAID = ['hosted_checkout', 'first_invoice', 'stripe_delivery', 'paid_entitlement'];\n/** The nightly's shared checks for a journey that records: its Start presses, no Cloud speech request, and every page it opened closed. */\nconst SHARED_CHECKS = ['owned_pages_closed', 'no_cloud_speech_request', 'start_presses_within_budget'];\nexport const REQUIRED_STEPS = Object.freeze({\n  // J2: each planned check has its own step, so one failed step never stands for another (Sam, 30 Dec).\n  conversion: Object.freeze(['trial_granted', 'trial_expired', 'owner_bound', 'paid_wall_before_payment', 'repeated_click_one_session',\n    'checkout_opened', 'checkout_cancelled', 'abandoned_checkout_stays_walled',\n    'checkout_retried', ...PAID, 'returned_to_app', 'paid_ui', 'reload', 'sign_in_again', 'next_recording', ...SHARED_CHECKS, 'cleanup']),\n  renewal_recovery: Object.freeze([...PAID,\n    'renewal_paid', 'renewal_delivery', 'failure_observed', 'failure_delivery', 'access_revoked',\n    'recovery_paid', 'recovery_delivery', 'access_restored', 'cleanup']),\n  portal_expiry: Object.freeze([...PAID,\n    'portal_opened', 'portal_cancelled', 'cancellation_delivery', 'paid_until_period_end',\n    'expiry_delivery', 'account_retained', 'access_expired', 'history_retained', 'cleanup']),\n  // Walking away from an open Checkout, a declined card and an abandoned session grant nothing; a retry then converts to\n  // exactly one subscription.\n  failed_checkout: Object.freeze(['trial_expired', 'walked_away_from_checkout', 'no_access_while_session_open',\n    'checkout_return_reused_session', 'declined_checkout', 'no_access_after_decline', 'abandoned_checkout',\n    'no_access_after_abandon', ...PAID, 'single_subscription', 'cleanup']),\n  // Recovery is the customer's own act in Manage billing (the Stripe portal), not an API payment.\n  portal_recovery: Object.freeze([...PAID,\n    'failure_observed', 'failure_delivery', 'access_revoked', 'portal_opened', 'portal_payment_method_updated',\n    'recovery_paid', 'recovery_delivery', 'access_restored', 'cleanup']),\n  // Akin, 2026-11-12: refunds are full only, and \"the customer uses the balance days/time of the monthly\n  // subscription\": Pro until the period ends, then no second charge.\n  refund_period_end: Object.freeze([...PAID,\n    'refund_issued', 'refund_cancellation_scheduled', 'cancellation_delivery', 'paid_until_period_end',\n    'expiry_delivery', 'no_second_charge', 'account_retained', 'access_expired', 'history_retained', 'cleanup']),\n  // J9.b (Akin, 2026-11-21): \"There will be no \"real charge\". Test charge is the success criteria. Period.\" A take saved during\n  // the trial is listed on Progress; after the trial ends the member is walled from the app and from that take; one Stripe\n  // test-mode payment restores both, the same take comes back unchanged, Manage billing shows the plan, and one more take saves.\n  restore_access: Object.freeze(['trial_granted', 'pre_expiry_take', 'pre_expiry_progress', 'trial_expired', 'history_walled',\n    ...PAID, 'returned_to_app', 'single_charge', 'paid_ui', 'history_restored', 'portal_plan', 'next_recording', 'cleanup']),\n  // J9.a: earlier sessions seeded during the trial, then paid once by test card. A fresh sign-in keeps Pro, finds the\n  // sessions and Progress, asks for no new coaching, and sees the $10 monthly plan as current in Manage billing.\n  paid_account_kept: Object.freeze(['history_seeded', 'trial_expired', ...PAID, 'sign_in_again', 'owner_bound', 'entitlement_kept',\n    'history_opens', 'progress_opens', 'no_new_coaching', 'portal_plan_shown', ...SHARED_CHECKS, 'cleanup']),\n  // #2051 rehearsal: Stripe delivers the same granting event twice (the Stripe CLI's resend through this run's own listener). The\n  // second delivery is answered, the webhook skips it, and the ledger row, the one subscription, the one charge and access are unchanged.\n  webhook_redelivery: Object.freeze([...PAID, 'redelivery_sent', 'redelivery_answered', 'redelivery_skipped', 'ledger_unchanged',\n    'single_subscription', 'single_charge', 'entitlement_unchanged', 'cleanup']),\n  // #2051 rehearsal of stopping new enrollment with the production lever (the Edge PAYMENTS_ENABLED switch), local stack only:\n  // off refuses a member with no subscription and creates no Checkout; on again lets the same member pay; off again keeps the paying\n  // subscriber's access and portal, and a renewal's webhook still applies.\n  enrollment_stop: Object.freeze(['trial_expired', 'enrollment_stopped', 'new_checkout_refused', 'no_checkout_created',\n    'enrollment_reopened', ...PAID, 'stopped_with_subscriber', 'subscriber_access_kept', 'portal_still_opens', 'renewal_paid',\n    'renewal_delivery', 'cleanup']),\n  // Outcome 8 (#1822) owns this list in paidLoopSteps.mjs; this file only lists it.\n  paid_value_loop: PAID_LOOP_STEPS,\n  // One paying account: billing page opened, account deleted from the Account page, then Stripe's own test records, the old page, and\n  // one new subscription asked for on the deleted test customer, which Stripe must refuse.\n  paid_account_deletion: Object.freeze([...PAID, 'take_saved', 'portal_opened', 'deletion_confirmed', 'subscription_ended_first', 'customer_deleted',\n    'account_deleted', 'take_removed', 'sign_in_refused', 'no_new_billing', 'old_page_held', 'old_link_changed_nothing', 'deleted_customer_refused', 'cleanup']),\n  // Its own fixture is made, then the test times out on purpose: `stalled_past_timeout` is never recorded, so it never passes.\n  teardown_timeout: Object.freeze(['fixture_ready', 'stalled_past_timeout', 'cleanup']),\n});\n\n/**\n * Steps held until a product policy is confirmed: each receipt shows them as PENDING_POLICY, and a journey holding\n * one cannot pass. None is held now. The end-of-access policy that held access_expired and history_retained\n * (Sam, 2026-11-12) is Akin's 2026-11-14 rule, \"No payment, no service or access to their past data\", which the\n * #1863 payment wall enforces; both steps are now asserted after the paid period ends.\n */\nexport const PENDING_POLICY = 'PENDING_POLICY';\nexport const POLICY_PENDING_STEPS = Object.freeze({});"]),
"tests/billing/user-journey/paidLoopSteps.mjs":Object.freeze(["// The outcome 8 paid value loop's step list (#1822). Outcome 8 owns this list; journeySteps.mjs only lists it, so\n// the spec, the workflow's combined receipt and the runner plan all read the same 17 steps.\n\n/** The four steps every paid journey proves first (the same four as the billing journeys, in the same order). */\nexport const PAID_LOOP_PAID_STEPS = Object.freeze(['hosted_checkout', 'first_invoice', 'stripe_delivery', 'paid_entitlement']);\n\n/** One paid account gets coaching, a linked repeat, a comparison and a returning sign-in. */\nexport const PAID_LOOP_STEPS = Object.freeze(['trial_expired', ...PAID_LOOP_PAID_STEPS,\n  'first_take_saved', 'first_take_eligible', 'coaching_saved', 'coaching_rendered', 'recommendation_recorded',\n  'linked_repeat_started', 'repeat_take_saved', 'repeat_resolved', 'comparison_shown',\n  'sign_in_again', 'readback', 'cleanup']);"]),
"tests/billing/user-journey/journeySteps.d.mts":Object.freeze(["export declare const BILLING_JOURNEYS: readonly ['conversion', 'renewal_recovery', 'portal_expiry'];\nexport type BillingJourney = typeof BILLING_JOURNEYS[number];\nexport declare const FULL_MODE_JOURNEYS: readonly ['failed_checkout', 'portal_recovery', 'refund_period_end', 'restore_access', 'paid_account_kept', 'webhook_redelivery', 'enrollment_stop'];\nexport declare const RUNNER_JOURNEYS: readonly [...typeof BILLING_JOURNEYS, ...typeof FULL_MODE_JOURNEYS];\nexport type RunnerJourney = typeof RUNNER_JOURNEYS[number];\nexport declare const PAID_LOOP_JOURNEYS: readonly ['paid_value_loop'];\nexport declare const RELEASE_PROOF_JOURNEYS: readonly ['paid_account_deletion'];\nexport declare const PROOF_JOURNEYS: readonly ['teardown_timeout'];\nexport declare const LOCAL_STACK_JOURNEYS: readonly [...typeof RUNNER_JOURNEYS, ...typeof PAID_LOOP_JOURNEYS, ...typeof RELEASE_PROOF_JOURNEYS, ...typeof PROOF_JOURNEYS];\nexport type LocalStackJourney = typeof LOCAL_STACK_JOURNEYS[number];\nexport declare const RUNNER_MODES: readonly ['smoke', 'full'];\nexport type RunnerMode = typeof RUNNER_MODES[number];\nexport declare const REQUIRED_STEPS: Readonly<Record<LocalStackJourney, readonly string[]>>;\nexport declare const PENDING_POLICY: 'PENDING_POLICY';\nexport declare const POLICY_PENDING_STEPS: Readonly<Partial<Record<LocalStackJourney, readonly string[]>>>;"]),
"tests/billing/user-journey/localStackReceipt.d.mts":Object.freeze(["export declare const PENDING: 'PENDING_STACK_DESTRUCTION';\nexport declare const RECEIPT_KEYS: readonly string[];\nexport interface LocalStackChecks { stackStopped?: string; stackDestroyed?: string; stripeClean?: string }\nexport interface LocalStackExpected { journey?: string; release?: string; stackRun?: string; receiptSha256?: string; destruction?: unknown; identity?: unknown }\nexport interface CombinedLocalStackReceipt {\n  schema: 'billing-local-stack-combined/v4';\n  journey: string | null;\n  release: string | null;\n  stackRun: string | null;\n  rawReceiptSha256: string | null;\n  stackIdentitySha256: string | null;\n  journeyReceipt: 'PENDING_STACK_DESTRUCTION' | 'NOT_PROVEN';\n  stackStopped: 'PASSED' | 'NOT_PROVEN';\n  stackDestroyed: 'PASSED' | 'NOT_PROVEN';\n  stripeFixturesRemoved: 'PASSED' | 'NOT_PROVEN';\n  billingRowResidue: 'NOT_READ_DATABASE_DESTROYED' | 'NOT_READ_NOT_PROVEN';\n  testAccount: 'REMOVED_BY_VERIFIED_STACK_DESTRUCTION' | 'NOT_PROVEN';\n  authDelete: 'NOT_RUN';\n  defects: string[];\n  result: 'PASSED' | 'NOT_PROVEN';\n}\nexport declare function journeyReceiptDefects(receipt: unknown, expected: LocalStackExpected): string[];\nexport declare function destructionDefects(destruction: unknown, stackRun: string | null | undefined, identity: unknown): string[];\nexport declare function finaliseLocalStackReceipt(journeyReceipts: unknown, checks: LocalStackChecks, expected?: LocalStackExpected): CombinedLocalStackReceipt;"]),
"tests/billing/user-journey/localStackResources.d.mts":Object.freeze(["export declare const IDENTITY_SCHEMA: 'billing-local-stack-identity/v1';\nexport declare const DESTROYED_SCHEMA: 'billing-local-stack-destroyed/v2';\nexport declare const PROJECT_PATTERN: RegExp;\nexport interface DockerAnswer { code: number; stdout: string; stderr: string }\nexport type DockerRunner = (args: string[]) => DockerAnswer;\nexport declare class StackProofError extends Error { code: string }\nexport interface StackIdentity {\n  schema: 'billing-local-stack-identity/v1'; project: string;\n  database: { container: string; volume: string; systemIdentifier: string };\n  containers: string[]; volumes: string[]; networks: string[];\n}\nexport interface StackDestroyed {\n  schema: 'billing-local-stack-destroyed/v2'; project: string; databaseSystemIdentifier: string; identitySha256: string;\n  containers: number; volumes: number; networks: number; destroyed: true;\n}\nexport declare function runDocker(args: string[]): DockerAnswer;\nexport declare function captureStackIdentity(project: string, docker?: DockerRunner): StackIdentity;\nexport declare function assertIdentityShape(identity: unknown, project: string): void;\nexport declare function stackIdentitySha256(identity: unknown, project: string): string;\nexport declare function verifyStackDestroyed(identity: unknown, project: string, docker?: DockerRunner): StackDestroyed;"]),
"tests/billing/user-journey/paidLoopSteps.d.mts":Object.freeze(["export declare const PAID_LOOP_PAID_STEPS: readonly ['hosted_checkout', 'first_invoice', 'stripe_delivery', 'paid_entitlement'];\nexport declare const PAID_LOOP_STEPS: readonly string[];"]),
"tests/billing/user-journey/runnerPlan.d.mts":Object.freeze(["export type RunnerPlanMode = 'smoke' | 'full' | 'paid_loop';\nexport const MODES: RunnerPlanMode[];\nexport const STRIPE_WRITE_ALLOWLIST: string[];\nexport type Reader = (path: string) => string | null;\nexport const PREREQUISITES: Record<string, { what: string; check: (read: Reader) => boolean }>;\nexport type Phase = {\n  id: string; kind: 'browser_branch'; modes: RunnerPlanMode[]; config: string; grep: string;\n  requires: string[]; steps: readonly string[]; pendingPolicySteps: readonly string[]; stripeWrites: string[];\n  testCards: string[]; events: string[]; proves: string; runtimeNeeds?: string[];\n};\nexport const PHASES: Phase[];\nexport const OPEN_QUESTIONS: string[];\nexport function readRepoFile(path: string): string | null;\nexport function workflowDispatch(read: Reader): { options: string[]; configs: Record<string, boolean> };\nexport type PlannedPhase = {\n  id: string; kind: Phase['kind']; status: 'READY' | 'BLOCKED_PREREQUISITE';\n  blockedBy: { prerequisite: string; what: string }[];\n  dispatch: { workflow: string; journey: string; config: string; grep: string; env: { BILLING_RUNNER_MODE?: string } };\n  pendingPolicySteps: readonly string[]; stripeWrites: string[]; testCards: string[]; events: string[];\n  proves: string; runtimeNeeds: string[];\n};\nexport function planRun(mode: string, read?: Reader): {\n  schema: 'billing-runner-plan/v1'; mode: RunnerPlanMode; dryRun: true; stripeCalls: 0; authorizesExecution: false;\n  result: 'READY' | 'READY_WITH_PENDING_POLICY' | 'BLOCKED_PREREQUISITE'; phases: PlannedPhase[]; openQuestions: string[];\n};\nexport type ModeEvidence = { phase: string; combined?: unknown; rawReceipt?: string | Uint8Array; destruction?: unknown; identity?: unknown };\nexport function finaliseModeReceipt(mode: string, entries: unknown, expected?: { release?: string }): {\n  schema: 'billing-runner-mode/v2'; mode: RunnerPlanMode; release: string | null; problems: string[];\n  phases: { phase: string; result: 'PASSED' | 'PENDING_POLICY' | 'NOT_PROVEN'; why: string[] }[];\n  result: 'PASSED' | 'PENDING_POLICY' | 'NOT_PROVEN';\n};"]),
"tests/billing/user-journey/runnerPreflight.d.mts":Object.freeze(["export declare class PreflightError extends Error { code: string }\nexport declare const LOCAL_API_ORIGINS: readonly string[];\nexport declare function fingerprint(value: unknown): string;\ntype Env = Record<string, string | undefined>;\nexport declare function assertTestKeys(env: Env): void;\nexport declare function assertKeysMatchStack(env: Env): void;\nexport declare function assertLocalSupabaseKeys(env: Env): string;\nexport declare function probeLocalBackend(origin: string, anonKey: string | undefined,\n  fetchImpl: (url: string, init?: RequestInit) => Promise<{ status: number }>): Promise<void>;\nexport declare function runnerPreflight(env: Env,\n  fetchImpl?: (url: string, init?: RequestInit) => Promise<{ status: number }>): Promise<{\n  api: string; keyClass: 'test'; keysMatchStack: true; backend: 'loopback' }>;"]),

  'tests/model-dropin/EXECUTION.md':Object.freeze([
    'No account/session deletion or cleanup command is implemented.',
    'Evaluator binding: the collector binds take, capture and candidate identity from the',
    "CDP-installed comparison authorization; a public Production page never defines it.",
    'Approve this normal server retention effect explicitly for the 18 synthetic takes.',
  ]),
});
const pinValue=(doc,keys)=>keys.reduce((value,key)=>value==null?undefined:key==='length'&&Array.isArray(value)?value.length:value[key],doc);
function dataProblems(root,file,source) {
  const contract=DATA_CONTRACTS[file];let doc;
  try{doc=JSON.parse(source);}catch{return ['invalid JSON'];}
  const problems=contract.pins.filter(([keys,expected])=>JSON.stringify(pinValue(doc,keys))!==JSON.stringify(expected))
    .map(([keys])=>`pin ${keys.join('.')}`);
  if(contract.corpus) {
    for(const clip of Array.isArray(doc.clips)?doc.clips:[]) {
      const wav=typeof clip?.path==='string'?path.posix.normalize(path.posix.join(path.posix.dirname(file),clip.path)):null;
      if(!wav || wav.startsWith('../') || !/^[a-f0-9]{64}$/.test(clip.wavSha256 || '')) {problems.push(`clip ${clip?.id}`);continue;}
      try{if(createHash('sha256').update(fs.readFileSync(path.join(root,wav))).digest('hex')!==clip.wavSha256)problems.push(`wav digest ${clip.id}`);}
      catch{problems.push(`wav missing ${clip.id}`);}
    }
  }
  return problems;
}
const corpusAudio=(root,file)=>{try{return (JSON.parse(read(root,file)).clips || []).map(clip=>path.posix.normalize(path.posix.join(path.posix.dirname(file),clip.path)));}catch{return [];}};
const CASE07_SQL=Object.freeze({
  [CASE07_APPLY]:Object.freeze({
    operation:'grant',
    sha256:'153c3140f6b5da3f80b315fe00d5f41f566f9552603de586de5df3e6d5358ab7',
    required:Object.freeze([
      "SET LOCAL lock_timeout='3s';",
      "SET LOCAL statement_timeout='10s';",
      'LOCK TABLE public.user_goals IN SHARE ROW EXCLUSIVE MODE;',
      "relkind='r' AND relrowsecurity AND NOT relforcerowsecurity",
      "pg_get_userbyid(relowner)='postgres'",
      "relacl::text='{postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}'",
      "IS DISTINCT FROM ARRAY['id','user_id','weekly_goal','clarity_goal','created_at','updated_at']",
      "has_schema_privilege('authenticated','public','USAGE')",
      "rolname='authenticated' AND (rolsuper OR rolbypassrls)",
      "polname='Users can view own goals'",
      "polname='Users can insert own goals'",
      "polname='Users can update own goals'",
      'GRANT SELECT (id,user_id,weekly_goal,clarity_goal,created_at,updated_at) ON public.user_goals TO authenticated;',
      'GRANT INSERT (user_id,weekly_goal,clarity_goal), UPDATE (user_id,weekly_goal,clarity_goal) ON public.user_goals TO authenticated;',
    ]),
  }),
  [CASE07_ROLLBACK]:Object.freeze({
    operation:'revoke',
    sha256:'0e217dcde39415b41eb947595fb2dda3a0c448c87d7f86ca7bd7d43f06344a2a',
    required:Object.freeze([
      "SET LOCAL lock_timeout='3s';",
      "SET LOCAL statement_timeout='10s';",
      'LOCK TABLE public.user_goals IN SHARE ROW EXCLUSIVE MODE;',
      "relacl::text='{postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}'",
      "IS DISTINCT FROM ARRAY['id','user_id','weekly_goal','clarity_goal','created_at','updated_at']",
      'IF EXISTS(SELECT 1 FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x',
      "x.grantee<>(SELECT oid FROM pg_roles WHERE rolname='authenticated')",
      "x.grantor<>(SELECT oid FROM pg_roles WHERE rolname='postgres') OR x.is_grantable",
      "x.privilege_type NOT IN ('SELECT','INSERT','UPDATE')",
      "a.attname IN ('id','created_at','updated_at') AND x.privilege_type<>'SELECT'",
      'WHERE a.attrelid=\'public.user_goals\'::regclass AND a.attnum>0 AND NOT a.attisdropped)<>12',
      'REVOKE SELECT (id,user_id,weekly_goal,clarity_goal,created_at,updated_at) ON public.user_goals FROM authenticated;',
      'REVOKE INSERT (user_id,weekly_goal,clarity_goal), UPDATE (user_id,weekly_goal,clarity_goal) ON public.user_goals FROM authenticated;',
    ]),
  }),
});
// Real (non-type, unrenamed) imports a wiring contract requires; route contracts require none.
const REQUIRED_IMPORTS=Object.freeze({
  "tests/live/private-cache.live.spec.ts":{module:"./helpers/zeroHuggingFaceAudit.mjs",names:["blockPrivateModelNetwork"]},
  "tests/live/private-longform-timing.live.spec.ts":{module:"../fixtures/stt-isomorphic/washington-speeches",names:["washingtonLongformEvidence"]},
  "tests/fixtures/stt-isomorphic/washington-speeches.ts":{module:"../../evidence/werMetric",names:["wordErrorRate"]},
'tests/billing/user-journey/account-deletion.billing.spec.ts':{module:'./accountDeletionJourney',names:['ENTRY_ROUTE','classifyRetainedData','combinedDeletionReceipt','deletionLink','deletionLoopStep','legReceipt','scorerAccount','signInOutcome','terminalMessage']},
"tests/billing/user-journey/closed-tab-retention.billing.spec.ts":{module:"./closedTabRetention",names:["ENFORCE_SQL","chargeSql","keepBoundaryOf","keepBoundarySql","retentionReceipt"]},
"tests/billing/user-journey/paid-value-loop.billing.spec.ts":{module:"./paidValueLoop",names:["paidValueLoopReceipt", "assertSavedTake", "assertEligibleEvaluation", "savedCoaching", "coachingShownAsSaved", "assertRecommendation", "comparisonExpectation", "assertComparisonShown"]},

  'tests/live/rwt-abandon-and-two-tabs.live.spec.ts':{module:'./helpers/rwtTwoPlaces',names:['displacedFenceVerdict','sameBrowserRefusedVerdict']},
  'tests/live/rwt-adverse-mic-denied.live.spec.ts':{module:'./helpers/rwtAdverseJourney',names:['finalizer','fixture','runVariant']},
  'tests/live/rwt-adverse-mic-model.live.spec.ts':{module:'./helpers/rwtAdverseJourney',names:['finalizer','fixture','runVariant']},
  'tests/live/rwt-feedback-association-boundaries.live.spec.ts':{module:'./helpers/feedbackFence',names:['JourneyFeedbackFence']},
  'tests/live/rwt-pending-start-navigation.live.spec.ts':{module:'./helpers/rwtPendingStartRecovery',names:['recoveryTakePlan','recoveryTakeVerdict','driveRecoveryPress','recoveryPressVerdict','armRecoveryClickGuard','disarmRecoveryClickGuard']},
  'tests/live/rwt-save-retry-recovery.live.spec.ts':{module:'./helpers/rwtSaveRetryAttempts',names:['completionAttemptsVerdict']},
  'tests/live/helpers/rwtFocusPointsJourney.ts':{module:'./rwtHarnessParity',names:['HarnessParityTap','probeSaveIsolationRow']},
  'tests/live/helpers/rwtAdverseJourney.ts':{module:'./rwtAdverseRecovery',names:['recoverySavedVerdict','reviewReopenVerdict']},
  "tests/live/auth.live.spec.ts":{module:"./helpers/servedReleaseBinding",names:["requiresReleaseBinding","servedReleaseVerdict"]},
  'tests/live/nightly-j1e-recovery.live.spec.ts':{module:'./helpers/rwtNightlyRunInventory',names:['runInventoryTokenVerdict']},
  'tests/live/nightly-j1-recovery.live.spec.ts':{module:'./helpers/rwtNightlyLegRecovery',names:['j1abRecoveryInput','legRecoveryReportLine','legRecoveryVerdict','readNightlyClaim','recoverNightlyLeg','stateWriterReport']},
  'tests/live/rwt-j1-own-account.live.spec.ts':{module:'./helpers/rwtJ1OwnAccount',names:['finalizer','fixture','runJ1cOwnAccount','runJ1dOwnAccount']},
  'tests/live/nightly-leg-recovery.live.spec.ts':{module:'./helpers/rwtNightlyLegRecovery',names:['j7cRepairInput','legCredentialVerdict','legRecoveryReportLine','legRecoveryVerdict','readNightlyClaim','recoverNightlyLeg']},
  'tests/live/nightly-run-inventory.live.spec.ts':{module:'./helpers/rwtNightlyRunInventory',names:['inventoryNightlyRun','readRunInventoryClaim','runInventoryCredentialVerdict','runInventoryReportLine','runInventoryTokenVerdict','runInventoryVerdict']},
  'tests/live/helpers/deployedLiveTest.ts':{module:'./rwtTestVisit',names:['labelTestVisits']},
  'tests/live/helpers/rwtProductionTest.ts':{module:'./rwtTestVisit',names:['labelTestVisits']},
  'tests/live/three-session-retention-proof.live.spec.ts':{module:'./helpers/rwtTestVisit',names:['labelTestVisits']},
  'tests/live/practice-loop-journey.live.spec.ts':{module:'./helpers/practiceLoopJourney',names:['practiceLoopJourneyFailures']},
  [TRIAL_EXPIRY_SPEC]:{module:'./helpers/rwtTrialRefusalBrowser',names:['admittedInstance','observeOwnedExpiryRefusals']},
  [SOURCE_CONTRACTS[0]]:{module:'./canaryStopSaveOracle',names:['collectCanaryStopSave','isOwnedStopSettledInPage','startOwnerId']},
  // R2 (nightly audit Dec 23, journey author E-0003R): the product-vs-reference counter cross-check is a unit test
  // (tests/unit/rwtFillerReference1258.test.ts), no longer a live row, so the J1 spec no longer imports crossCheckCounts.
  [SOURCE_CONTRACTS[1]]:{module:'./helpers/rwtFillerReference',names:['corpusRows','fillerAnnotationsOf','hesitationTotals']},
  [BILLING_SPEC]:{module:'./contract',names:['BILLING_JOURNEYS','receipt','requireFact','assertSandboxConfiguration',
    'assertTestPrice','assertInvoice','isCorrelatedDelivery','safeFailureReason']},
});
const importsMissing=(ts,parsed,file)=>{
  const required=REQUIRED_IMPORTS[file];
  if(!required) return false;
  const imports=parsed.statements.filter(node=>ts.isImportDeclaration(node) && node.moduleSpecifier.text===required.module)
    .flatMap(node=>node.importClause?.namedBindings?.elements || [])
    .filter(node=>!node.isTypeOnly && !node.parent.parent.isTypeOnly && (!node.propertyName || node.propertyName.text===node.name.text))
    .map(node=>node.name.text);
  return required.names.some(name=>imports.filter(value=>value===name).length!==1);
};
export const registeredSourceContract=file=>SOURCE_CONTRACTS.includes(file);

const FILLER_REFERENCE='tests/live/helpers/rwtFillerReference.ts';
// #1720 keeps annotations in reviewed executable code, not the manifest. Parse literals only;
// never import/execute a live helper, and bind its exact bytes into the source witness.
function fixtureReference(root,entry) {
  const source=read(root,FILLER_REFERENCE);
  const ts=createRequire(path.join(root,'package.json'))('typescript');
  const parsed=ts.createSourceFile(FILLER_REFERENCE,source,ts.ScriptTarget.Latest,true);
  if(parsed.parseDiagnostics.length) throw new Error('Invalid fixture reference source');
  const declarations=parsed.statements.filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations]);
  const initializer=name=>{
    const matches=declarations.filter(d=>ts.isIdentifier(d.name)&&d.name.text===name);
    if(matches.length!==1) throw new Error('Missing/duplicate fixture reference declaration');
    return matches[0].initializer;
  };
  const frozen=n=>{
    if(!n||!ts.isCallExpression(n)||n.expression.getText(parsed)!=='Object.freeze'||n.arguments.length!==1) throw new Error('Unreviewed fixture reference expression');
    return n.arguments[0];
  };
  const object=(n,keys)=>{
    if(!ts.isObjectLiteralExpression(n)||n.properties.length!==keys.length) throw new Error('Invalid fixture reference literal');
    const result={};
    for(const p of n.properties) {
      if(!ts.isPropertyAssignment(p)||!ts.isIdentifier(p.name)||!keys.includes(p.name.text)||Object.hasOwn(result,p.name.text)||!ts.isStringLiteral(p.initializer)) throw new Error('Invalid fixture reference property');
      result[p.name.text]=p.initializer.text;
    }
    return result;
  };
  const identity=object(frozen(initializer('OPEN_MIC_TTS_IDENTITY')),['file','sha256','kind']);
  if(!entry||Object.hasOwn(entry,'fillerAnnotations')||identity.kind!=='synthetic'||identity.file!=='open_mic_tts.wav'
    || !/^[a-f0-9]{64}$/.test(identity.sha256)||Object.entries(identity).some(([k,v])=>entry[k]!==v)) throw new Error('Fixture reference identity mismatch');
  const mapped=frozen(initializer('OPEN_MIC_TTS_ANNOTATIONS'));
  if(!ts.isCallExpression(mapped)||!ts.isPropertyAccessExpression(mapped.expression)||mapped.expression.name.text!=='map'
    ||!ts.isArrayLiteralExpression(mapped.expression.expression)||mapped.arguments.length!==1
    ||tokens(root,mapped.arguments[0].getText(parsed))!==tokens(root,'(a) => Object.freeze(a)')) throw new Error('Invalid fixture annotation table');
  const resolver=initializer('fillerAnnotationsOf');
  const expected=`(entry: unknown): FillerAnnotation[] => {
    const e = entry as { file?: unknown; sha256?: unknown; kind?: unknown } | null;
    if (!e || e.file !== OPEN_MIC_TTS_IDENTITY.file || e.sha256 !== OPEN_MIC_TTS_IDENTITY.sha256 || e.kind !== OPEN_MIC_TTS_IDENTITY.kind) return [];
    return OPEN_MIC_TTS_ANNOTATIONS.map((a) => ({ ...a }));
  }`;
  if(tokens(root,resolver.getText(parsed))!==tokens(root,expected)) throw new Error('Fixture reference resolver wiring changed');
  return {items:mapped.expression.expression.elements.map(n=>object(n,['word','anchor'])),sourceSha256:hash(source)};
}

export function sourceContractApplicability(root,file) {
  if(!registeredSourceContract(file)) return {supported:false,reason:'unregistered source contract'};
  try {read(root,SOURCE_CONSUMER);} catch {return {supported:false,reason:'source contract consumer unavailable or aliased'};}
  try {
    const source=read(root,file);
    if(WORKFLOW_CONSOLIDATION_INPUTS.includes(file)) {
      inspectWorkflowConsolidationInput(root,file,source,target=>read(root,target));
    } else if(file===BILLING_TARGET || file===BILLING_README) {
      inspectBillingInput(root,file,source);
    } else if(GUIDE_CLAIMS[file]) {
      inspectTestingGuide(root,file,source);
    } else if(CASE07_SQL[file]) {
      inspectCase07Sql(file,source);
    } else if(DATA_CONTRACTS[file]) {
      if(dataProblems(root,file,source).length) return {supported:false,reason:'receiving evaluator input pins unavailable'};
    } else if(TEXT_CONTRACTS[file]) {
      if(TEXT_CONTRACTS[file].some(fragment=>source.split(fragment).length!==2)) return {supported:false,reason:'receiving operator statements unavailable'};
    } else if(file===FIXTURE_GENERATOR) {
      inspectFixtureGenerator(root,source);
    } else if(file===SOURCE_CONTRACTS[2]) {
      const entry=JSON.parse(source).fixtures?.open_mic_tts;
      fixtureReference(root,entry);
      read(root,'tests/fixtures/rwt/generate-rwt-tts-fixtures.sh');
    } else {
      const ts=createRequire(path.join(root,'package.json'))('typescript');
      const parsed=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
      if(parsed.parseDiagnostics.length || importsMissing(ts,parsed,file)) {
        return {supported:false,reason:'receiving source imports/schema unavailable'};
      }
      // A route contract has no import shape; its known shape is every required route wire being present at all.
      if(!REQUIRED_IMPORTS[file]) {
        const code=tokens(root,source);
        if(wiring[file].some(fragment=>!code.includes(tokens(root,fragment)))) return {supported:false,reason:'receiving route wiring unavailable'};
      }
    }
    return {supported:true};
  } catch {return {supported:false,reason:'source contract inputs unavailable, aliased or unknown'};}
}

function inspectCase07Sql(file,source) {
  const contract=CASE07_SQL[file];
  if(!contract) throw new Error('Unregistered Case 07 SQL review candidate');
  const sourceSha256=hash(source);
  if(sourceSha256!==contract.sha256) throw new Error(`Case 07 reviewed SQL bytes changed: ${file}`);
  const code=source.replace(/--[^\n]*/g,'').replace(/\/\*[\s\S]*?\*\//g,'');
  if(code.split('BEGIN;').length!==2 || code.split('COMMIT;').length!==2
    || !/^\s*BEGIN;/.test(code) || !/COMMIT;\s*$/.test(code)
    || contract.required.some(fragment=>code.split(fragment).length!==2)) {
    throw new Error(`Case 07 SQL contract failed: ${file}`);
  }
  const grants=code.match(/\bGRANT\b[^;]*;/g) || [],revokes=code.match(/\bREVOKE\b[^;]*;/g) || [];
  if(contract.operation==='grant') {
    if(grants.length!==2 || revokes.length || /\bWITH\s+GRANT\s+OPTION\b/i.test(code)
      || /\bTO\s+(?:anon|service_role)\b/i.test(code)) throw new Error(`Case 07 grant scope widened: ${file}`);
  } else if(revokes.length!==2 || grants.length) throw new Error(`Case 07 rollback scope widened: ${file}`);
  if(/\b(?:ALTER|CREATE|DROP|TRUNCATE)\b/i.test(code)
    || /\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+(?:public\.)?[A-Za-z_][A-Za-z0-9_]*\s+SET)\b/i.test(code)) {
    throw new Error(`Case 07 SQL contains an unreviewed operation: ${file}`);
  }
  return {file,sha256:sourceSha256,kind:'sql-review-candidate',operation:contract.operation,
    checks:contract.required.length,
    databaseExecution:'NOT RUN',productionExecution:'NOT AUTHORIZED'};
}

function read(root,file) {
  const target=path.join(root,file);
  if(!fs.lstatSync(target).isFile() || fs.realpathSync(target)!==target) throw new Error('Aliased source contract input');
  return fs.readFileSync(target,'utf8');
}

// Narrow wiring contracts, not an interpreter or a claim that a live spec ran.
// Read parsed code tokens, including nested template/regexp contexts. A raw
// scanner without the parser's rescans loses those boundaries. Comments are
// trivia and cannot masquerade as the required wiring.
function tokens(root,source) {
  const ts=createRequire(path.join(root,'package.json'))('typescript');
  const parsed=ts.createSourceFile('wiring.ts',source,ts.ScriptTarget.Latest,true);
  const result=[];
  const visit=node=>{
    const children=node.getChildren(parsed);
    if(children.length) children.forEach(visit);
    else if(node.kind!==ts.SyntaxKind.EndOfFileToken && node.getText(parsed)) result.push(node.getText(parsed));
  };
  visit(parsed);
  return result.join('\u0000');
}

const MODEL_WIRING=Object.freeze({
  'tests/model-dropin/inAppComparison.live.spec.ts':[
    'test.setTimeout(caseMs(candidate));',
    'budget.beginTake(candidate);',
    "expect(switched.ok, 'shared product candidate switch succeeds without fallback').toBe(true);",
    "expect(product.productProof.verdict, 'existing collector must PASS with persisted verified identity').toBe('PASS');",
    'receipt.sessionSha256 = budget.sessionSha256();',
    "if (driverDigest() !== approval.driverSha256) throw Error('bounded_driver_changed_during_run');",
  ],
  'tests/model-dropin/playwright.in-app.config.ts':[
    "throw Error('bounded_loopback_app_required');",
    "if (process.env.PLAYWRIGHT_NO_COPY_PROMPT !== '1') throw Error('bounded_error_context_privacy_required');",
    'workers: 1, fullyParallel: false, retries: 0, maxFailures: 1,',
    "trace: 'off', screenshot: 'off', video: 'off',",
  ],
  'tests/model-dropin/run-bounded-comparison.mjs':[
    "if (process.version !== 'v22.23.4') throw Error('bounded_requires_frozen_node_22_23_4');",
    'validateApproval(approval, Date.now());',
    'const resumed=canonicalPopulation(priorRows,canonicalCaseReceipts(canonical),approval.resume?.retryCaseKeys??[]);',
    'browserServer=await launchOwned(ownership,()=>chromium.launchServer(',
    'await awaitOwnedCleanup(workloads,cleanupBarrier,{ownershipComplete:()=>ownership.complete});',
  ],
  'tests/model-dropin/run-bounded-comparison.d.mts':['export {};'],
  'tests/model-dropin/qualification.d.mts':[
    'export declare function validatePromotionPolicy(policy: unknown): PromotionPolicy;',
    'export declare function qualifyComparison(input: {',
  ],
  'tests/model-dropin/transportBoundary.ts':[
    "let options: Parameters<Route['fetch']>[0] = {maxRedirects:0,maxRetries:0,timeout:30_000};",
    "if(!cache?.permits(cached))return budget.rejectTransport('bounded_transport_error');",
    "if(response.status()>=300&&response.status()<400){await response.dispose();return budget.rejectTransport('bounded_redirect_refused');}",
  ],
});
const wiring={
  "tests/helpers/longformCredentials.ts":["const release = privateBenchmarkRelease()", "await signUpDisposableAccount(page, email)", "await gate.confirm()", "await parity.attach(page.context())", "await parity.ownedPagesClosedRow(", "await context.close()", "cleanupRunOwnedAccount({", "{ timeout: 150_000 }"],
  "tests/live/private-cache.live.spec.ts":["serviceWorkers: 'block'", "const coldSite = trackExactSiteModelLoad(page.context(), exactSiteInventory);\n          exactSiteTrackers.push(coldSite);\n          await clearPrivateModelStorage(page);", "} finally {\n        for (const tracker of exactSiteTrackers) tracker.stop();\n      }", "expect(exactSiteCold.ok, JSON.stringify({ exactSiteCold })).toBe(true)", "expect(exactSiteWarm.ok, JSON.stringify({ exactSiteWarm })).toBe(true)", "const offSiteControl = await runOffSiteModelControl(page)", "const warmNetwork = await blockPrivateModelNetwork(page.context(), pinnedUrls)", "await page.reload({ waitUntil: 'domcontentloaded' })", "await recordAndStopPrivateTake(page, 'private-cache-warm', account, coldTakeId)", "await warmNetwork.stop()", "expect(warmNetwork.attemptedPaths, 'warm reload through Stop must not attempt a model fetch').toEqual([])"],
  "tests/live/private-longform-timing.live.spec.ts":["serviceWorkers: 'block'", "const { score: scored, coverage } = washingtonLongformEvidence(selectedForSave)", "if (scored.wer === null)", "expect(coverage.verdict,", "await stopBenchmarkRecording(page, 'private-longform-washington', 90_000)"],
  "tests/live/helpers/zeroHuggingFaceAudit.mjs":["pinnedPaths.has(url.origin + url.pathname)", "await route.abort('blockedbyclient')", "await context.route(isModelAsset, block)", "stop: () => context.unroute(isModelAsset, block)"],
  "tests/live/helpers/zeroHuggingFaceAudit.d.mts":["blockPrivateModelNetwork(context: import('playwright').BrowserContext, pinnedAssetUrls?: readonly string[])", "attemptedPaths: string[]", "stop: () => Promise<void>"],
  "tests/live/helpers/exactSiteModelAudit.mjs":["if (MODEL_HOST.test(url.hostname)) { violations.push({ code: 'model-host-request', host: url.hostname }); continue; }", "if (MODEL_FILE.test(url.pathname)) violations.push({ code: 'off-site-model-asset', host: url.hostname, path: url.pathname });", "if (url.search) { violations.push({ code: 'model-asset-with-query', path: url.pathname }); continue; }", "if (warmModelRequests) violations.push({ code: 'warm-take-refetched-model', count: warmModelRequests });", "context.on('request', onRequest);"],
  "tests/live/helpers/exactSiteModelAudit.d.mts":["export function trackExactSiteModelLoad(context: BrowserContext, inventory: { origin: string; shipped: Map<string, string> }): {", "export function runOffSiteModelControl(page: Page): Promise<{ pageOk: boolean; workerOk: boolean }>;"],
  "tests/fixtures/stt-isomorphic/washington-speeches.ts":["const words = normalizeOfficialTrackA(text)", "score: wordErrorRate(WASHINGTON_01.transcript, text, { track: 'track_a' })", "opening[0] < middle[0] && middle[0] < tail[0]", "opening.length === 1 && middle.length === 1 && tail.length === 1"],

  [TRIAL_EXPIRY_SPEC]:[
    'raw.maxOwnedAccounts === 1 && raw.maxExpiryWrites === 1 && [0, 1].includes(raw.maxSaveRefusalProbes)',
    'saveAuthorized: raw.maxSaveRefusalProbes === 1',
    'coachingAuthorized: raw.maxCoachingProbes === 1',
    'const checks = await observeOwnedExpiryRefusals({ page: freshPage, plan, anonKey, appInstance: await admittedInstance(freshPage), saveAuthorized: admission.saveAuthorized, coachingAuthorized: admission.coachingAuthorized });',
    'const ownedTakeCountBefore = await countOwnedTakes();',
    'const ownedTakeCountAfter = await countOwnedTakes();',
    'save: checks.save && { ...checks.save, ownedTakeCountBefore, ownedTakeCountAfter }',
    'binding: { expectedRelease: admission.servedSha, beforeRelease, afterRelease, ownedIdentityVerified: true, freshSignInVerified: authenticatedFresh }',
    "receipt.row('J1.e: server refuses new save', observed.save.outcome, observed.save.reason);",
  ],
  [TRIAL_REFUSAL_BROWSER]:[
    "if (auth?.user?.id !== plan.owner || typeof auth.access_token !== 'string' || !auth.access_token) return empty;",
    "if (start?.status !== 200 || start.body.can_start !== false || start.body.error !== 'trial_expired') return { ...empty, start };",
    'if (!appInstance) return { ...empty, start };',
    "headers['x-speaksharp-app-instance'] = appInstance;",
    "const save = saveAuthorized === true ? await call(plan.save.path, plan.save.body, ['new_session', 'usage_exceeded', 'error']) : null;",
    'const coaching = coachingAuthorized === true && plan.coaching.requiresBoundProviderProbeGrant',
    "redirect: 'error'",
    '}, { plan, anonKey, appInstance, saveAuthorized, coachingAuthorized });',
  ],
'tests/billing/user-journey/account-deletion.billing.spec.ts':[
  "expect(process.env.BILLING_SANDBOX_TARGET, 'the disposable local stack only').toBe('local-disposable-stack');",
  "expect(loopbackTargets({ app: APP, api: API, mail: MAIL }), 'every target must be loopback before anything is created').toEqual({ status: 'PASS', reason: 'loopback_only' });",
  "expect(completionLive(), 'general completion is live for this stack\\'s served worker scope').toBe('live');",
  "if (step === 'stop') return terminal;",
  "facts.terminal = await confirmAndComplete(page, () => { facts.deletionConfirmed = true; });",
  "const scorer = legScorerFile(scorerAccount(facts, sha256(account.uid)), { release: RELEASE, stackRun: STACK_RUN });",
  "facts.closurePhase = readClosurePhase(account.uid);",
  "facts.retainedData = readRetainedData(account.uid, account.email);",
  "facts.signInAfterDeletion = await signInAfterDeletion(account.email, account.password);",
  "const accounts = combineLegScorerFiles(files, { release: RELEASE, stackRun: STACK_RUN });",
],
'tests/billing/user-journey/closed-tab-retention.billing.spec.ts':[
  "requireFact(env.BILLING_SANDBOX_TARGET === 'local-disposable-stack' && env.BILLING_JOURNEY_APPROVAL === 'ISOLATED-TEST-MODE-ONLY' && env.BILLING_SANDBOX_APP_URL === localStackTarget.appOrigin && env.BILLING_SANDBOX_SUPABASE_URL === localStackTarget.apiOrigin, 'local_stack_only');",
  "requireFact(sql(ENFORCE_SQL).split('\\n').includes('enforced|true'), 'enforcement_not_on');",
  "const read = keepBoundaryOf(sql(keepBoundarySql(uid, take, offline)));",
  "requireFact(read, 'keep_boundary_unread');",
  "requireFact((await settled).ok(), 'settlement_not_answered');",
  "requireFact(replay.ok(), 'replay_not_answered');",
  "const receipt = retentionReceipt(which, stage, reason, facts, judge(facts).status, env);",
],
"tests/billing/user-journey/paid-value-loop.billing.spec.ts":["readonly targets = assertSandboxConfiguration(env, committedTarget);", "if (useLocalStack) await runnerPreflight(env);", "requireFact(balance.livemode === false, 'stripe_account_not_test');", "assertEligibleEvaluation(evaluation, sessionId, this.uid);", "const result = paidValueLoopReceipt(run?.steps ?? new Set());", "result: status.result,", "requireFact(!stripeFailed && !accountFailed && stripeClean && !this.uncertainStripeCreate, 'cleanup_unproven');"],

  [BILLING_SPEC]:[
    'readonly targets = assertSandboxConfiguration(env, committedTarget);',
    "const useLocalStack = env.BILLING_SANDBOX_TARGET === 'local-disposable-stack';",
    "requireFact(balance.livemode === false, 'stripe_account_not_test');",
    "const event = await this.stripe(`events/${encodeURIComponent(candidate.id)}`) as unknown as BillingEvent;",
    ".select('event_id,event_type,processed_at').eq('event_id', event.id).maybeSingle();",
    'isCorrelatedDelivery(event, { type, objectId, customer: this.customer }, data) && extra(event)',
    "await this.delivery('checkout.session.completed', this.session);",
    "await this.delivery('invoice.payment_succeeded', renewal.id);",
    "await this.delivery('invoice.payment_failed', failedInvoice);",
    "await this.delivery('invoice.payment_succeeded', failedInvoice);",
    "await this.delivery('customer.subscription.updated', this.subscription, e => e.data.object.cancel_at_period_end === true);",
    "await this.delivery('customer.subscription.deleted', this.subscription);",
    "for (const table of ['account_billing_fences', 'account_checkout_operations', 'account_save_obligations'])",
    'if (readback.error || readback.count !== 0) accountFailed = true;',
    "requireFact(!stripeFailed && !accountFailed && stripeClean && !this.uncertainStripeCreate, failure ?? 'cleanup_unproven');",
    'for (const journey of BILLING_JOURNEYS)',
    "requireFact(!failed && !cleanupFailed && result.result === 'PASSED', 'journey_incomplete_see_sanitized_receipt');",
  ],
  "tests/live/stripe-webhook-readiness.live.spec.ts":[
    "expect(response.status(), JSON.stringify(evidence)).toBe(400);",
    "expect(body?.error?.code, JSON.stringify(evidence)).toBe('STRIPE_WEBHOOK_INVALID');",
    "if (!STRIPE_LIVE_WEBHOOK_SECRET || /mock/i.test(STRIPE_LIVE_WEBHOOK_SECRET)) { throw new Error(",
    "const payload = JSON.stringify({ id: eventId, object: 'event', api_version: '2026-12-16.endive', type: 'customer.updated', created: Math.floor(Date.now() / 1000), livemode: true, data: {",
    "const signature = createHmac('sha256', STRIPE_LIVE_WEBHOOK_SECRET) .update(`${timestamp}.${payload}`, 'utf8') .digest('hex');",
    "data: Buffer.from(payload, 'utf8'),",
    "expect(response.status(), JSON.stringify(evidence)).toBe(200);",
    "expect(body?.received, JSON.stringify(evidence)).toBe(true);",
    "expect(body?.error, JSON.stringify(evidence)).toBeUndefined();",
  ],
  "tests/live/stripe-paid-soft-launch-runtime.live.spec.ts":[
    "const IS_LIVE_MODE = STRIPE_RUNTIME_MODE === 'live';",
    "const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, app_metadata: { test_account: true }, });",
    ".toMatch(IS_LIVE_MODE ? /^sk_live_/ : /^sk_test_/)",
    "await Promise.allSettled(createdUsers.map((user) => admin.auth.admin.deleteUser(user.id)));",
  ],
  // Offline sign-in wiring only. This does not execute credentials or certify a served release.
  "tests/live/auth.live.spec.ts":[
    "test.use({ trace: 'off', video: 'off', screenshot: 'off' });",
    "const expectRelease = (process.env.EXPECT_RELEASE_SHA ?? '').trim();",
    "async ({ page, baseURL }) => {",
    "const bindRelease = requiresReleaseBinding(baseURL);",
    "if (bindRelease) { const preflight = servedReleaseVerdict(expectRelease, expectRelease);",
    "expect(preflight, 'EXPECT_RELEASE_SHA must name the full served release under test').toEqual({ ok: true, release: expectRelease });",
    "await page.waitForURL((url) => isExpectedAuthLanding(url.pathname, DEFAULT_AUTH_LANDING), { timeout: 30_000 });",
    "expect(new URL(page.url()).pathname).toBe(DEFAULT_AUTH_LANDING);",
    "await expect(page.getByTestId('nav-account-avatar')).toBeVisible({ timeout: 15000 });",
    "const observedRelease = await page.evaluate(() => (window as unknown as { __APP_RELEASE__?: string }).__APP_RELEASE__ ?? null);",
    "if (bindRelease) { expect(servedReleaseVerdict(expectRelease, observedRelease), 'the signed-in page must serve the release under test').toEqual({ ok: true, release: expectRelease }); }",
  ],
  // Offline entry-point wiring only: the authority and claim checks, the credential check that fails an acknowledged delete
  // run, the protected account pin passed to the route and never printed, and the verdict that fails a delete-mode run short
  // of a proven clear. Nothing is dispatched or deleted.
  // G10 (Dec 25): each J1 leg is its own test on its own account, with the fixture's audio, no trace, video or screenshot, and
  // the shared finalizer drained after each test. Nothing is launched here.
  'tests/live/rwt-j1-own-account.live.spec.ts':[
    "trace: 'off', video: 'off', screenshot: 'off',",
    "launchOptions: { args: rwtLaunchArgs(fixture, { webgpu: false }) },",
    "await finalizer.drain();",
    "await runJ1cOwnAccount(page, testInfo);",
    "await runJ1dOwnAccount(page, testInfo);",
  ],
  'tests/live/nightly-j1e-recovery.live.spec.ts':[
    "const pin = process.env.NIGHTLY_J1E_ACCOUNT_DIGEST ?? '';",
    "if (!authority.ok || !authority.deleteAuthorized || !/^[a-f0-9]{64}$/.test(pin) || !reportFile) throw new Error('HOLD: J1.e recovery authority or protected audit pin missing');",
    "if (!runInventoryTokenVerdict(process.env).ok) throw new Error('HOLD: recovery process holds a GitHub token');",
    "if (!occurrenceKey || !verifyClaimReceipt(receipt, dispatch, J1E_RECOVERY_TARGET).ok) throw new Error('HOLD: J1.e recovery claim mismatch');",
    "const recovered = await collectRunOwnedStartRecoveryFromAdmin({ admin, pin, target: J1E_RECOVERY_TARGET, occurrenceKey });",
    "expect(recovered.cleared, line).toBe(true);",
  ],
  // Run 51804393186's J1 recovery: its own protected pin, refusal before any credential, the one target, CLEARED only.
  'tests/live/nightly-j1-recovery.live.spec.ts':[
    "pin: process.env.NIGHTLY_J1AB_ACCOUNT_DIGEST, reportFile: process.env.NIGHTLY_RECOVERY_REPORT_FILE,",
    "if (!input.ok) throw new Error(input.message);",
    "if (!claimIsTarget(claim, J1AB_RECOVERY_TARGET)) throw new Error('HOLD: the nightly state claim is not run 51804393186; no credential was used');",
    "accountDigest: input.pin, target: J1AB_RECOVERY_TARGET,",
    "expect(verdict.ok, verdict.message).toBe(true);",
    "writeFileSync(input.reportFile, `${JSON.stringify(stateWriterReport(report))}\\n`, { flag: 'wx', mode: 0o600 });",
  ],
  'tests/live/nightly-leg-recovery.live.spec.ts':[
    "const ACK = process.env.RWT_WRITES_ACK ?? '';",
    "const ACCOUNT_DIGEST = process.env.NIGHTLY_LEG_ACCOUNT_DIGEST ?? '';",
    // #2225: the delete-mode producer: the committed-receipt route, a content-free line, CLEARED only, then the report file.
    "const REPORT_FILE = process.env.NIGHTLY_RECOVERY_REPORT_FILE ?? '';",
    "if (authority.deleteAuthorized && REPORT_FILE === '') throw new Error('HOLD: no recovery report file for the state writer; no credential was used');",
    // The one J7.c pin repair (20261217140000): in an acknowledged delete the shared value is only the repair's `from`; a
    // missing one refuses before any credential, and the database derives the pin (the collector is given none).
    "const repair = j7cRepairInput({ shared: ACCOUNT_DIGEST });",
    "if (authority.deleteAuthorized && !repair.ok) throw new Error(repair.message);",
    "if (!repair.ok) throw new Error(repair.message);",
    "const recovered = await collectRunOwnedStartRecoveryFromAdmin({ admin, repinFrom: repair.repinFrom, target: NIGHTLY_LEG_RECOVERY_TARGET, occurrenceKey: targetKey() });",
    "console.log(runOwnedStartRecoveryLine(recovered));",
    "expect(recovered.cleared, runOwnedStartRecoveryLine(recovered)).toBe(true);",
    "writeFileSync(REPORT_FILE, `${JSON.stringify(recovered.report)}\\n`, { flag: 'wx', mode: 0o600 });",
    "const authority = recoveryAuthority({ ref: process.env.GITHUB_REF ?? '', sha, head: checkoutHead(), defaultBranch: PROTECTED_DEFAULT_BRANCH, ack: ACK, attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', });",
    "if (!authority.ok) throw new Error(`HOLD: nightly leg recovery authority refused (${authority.reason}); no credential was used`);",
    "const claim = await readNightlyClaim();",
    "if (!claimIsTarget(claim)) throw new Error('HOLD: the nightly state claim is not the pinned occurrence; no credential was used');",
    "const credentials = legCredentialVerdict({ deleteAuthorized: authority.deleteAuthorized, hasUrl: SUPABASE_URL !== '', hasServiceRole: SERVICE_ROLE !== '' });",
    "if (credentials.action === 'fail') throw new Error(credentials.message);",
    "test.skip(credentials.action !== 'run', credentials.message);",
    "const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });",
    "const report = await recoverNightlyLeg({ admin: admin as never, nowMs: Date.now(), ack: authority.deleteAuthorized ? ACK : '', sha, domain: runOwnedDomain(process.env), claim, accountDigest: ACCOUNT_DIGEST || null, });",
    "console.log(legRecoveryReportLine(report));",
    "const verdict = legRecoveryVerdict(report);",
    "expect(verdict.ok, verdict.message).toBe(true);",
  ],
  // Offline entry-point wiring only: the authority and claim checks before any credential, the credential check that fails
  // (never skips), the read-only inventory of the pinned occurrence, its one content-safe line and the verdict that passes
  // only on CLEARED. Nothing is dispatched, read or written.
  'tests/live/nightly-run-inventory.live.spec.ts':[
    "const authority = recoveryAuthority({ ref: process.env.GITHUB_REF ?? '', sha, head: checkoutHead(), defaultBranch: PROTECTED_DEFAULT_BRANCH, ack: '', attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', });",
    "if (!authority.ok) throw new Error(`HOLD: nightly run inventory authority refused (${authority.reason}); no credential was used`);",
    "const tokens = runInventoryTokenVerdict(process.env);",
    "if (!tokens.ok) throw new Error(`HOLD: this process holds a GitHub token (${tokens.reason}); no credential was used`);",
    "const run = { runId: process.env.GITHUB_RUN_ID ?? '', attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', sha };",
    "const verified = readRunInventoryClaim(process.env.NIGHTLY_RUN_INVENTORY_CLAIM_FILE ?? '', run, target);",
    "if (!verified.ok) throw new Error(`HOLD: the nightly state claim was not verified (${verified.reason}); no credential was used`);",
    "const claim = verified.claim;",
    "if (!claimIsInventoryTarget(claim, target)) throw new Error('HOLD: the nightly state claim is not the pinned occurrence; no credential was used');",
    "const credentials = runInventoryCredentialVerdict({ hasUrl: SUPABASE_URL !== '', hasServiceRole: SERVICE_ROLE !== '' });",
    "if (!credentials.ok) throw new Error(credentials.message);",
    "const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });",
    "const report = await inventoryNightlyRun({ admin: admin as never, claim, target });",
    "console.log(runInventoryReportLine(report, run));",
    "const verdict = runInventoryVerdict(report);",
    "expect(verdict.ok, verdict.message).toBe(true);",
  ],
  // #2187 (R3): the one fix counted for the 1+1 contract is the AI step under "Coach’s note" when the take also shows its saved
  // action under "What to improve", and the heading it had before R3 otherwise; both counts reach the verdict.
  'tests/live/practice-loop-journey.live.spec.ts':[
    "const whatWentWell = await visibleNonEmptyPhrase('What went well');",
    "const whatToImprove = (await visibleNonEmptyPhrase('Coach’s note')) || (await visibleNonEmptyPhrase('What to improve'));",
    'renderedPhraseCounts: { whatWentWell, whatToImprove },',
    'const failures = practiceLoopJourneyFailures(evidence);',
  ],
  ...MODEL_WIRING,
  'tests/live/rwt-abandon-and-two-tabs.live.spec.ts':[
    "const oldOwnerFence = displacedFenceVerdict({ read: await readDisplacedFence(displacedId), displacedId, takeOverId, ownerId: owner.uid });",
    "receipt.row('displaced take is permanently fenced', oldOwnerFence.status, oldOwnerFence.detail, { ...oldOwnerFence.evidence });",
    "receipt.row('same-browser tab is refused', local.status, local.detail,",
  ],
  'tests/live/rwt-adverse-mic-denied.live.spec.ts':[
    "import { finalizer, fixture, runVariant } from './helpers/rwtAdverseJourney';",
    "await runVariant(page, browser, testInfo, 'mic-denied');",
    'await finalizer.drain();',
  ],
  'tests/live/rwt-adverse-mic-model.live.spec.ts':[
    "import { finalizer, fixture, runVariant } from './helpers/rwtAdverseJourney';",
    "await runVariant(page, browser, testInfo, 'download-fails');",
    "await runVariant(page, browser, testInfo, 'offline-mid-download');",
    'await finalizer.drain();',
  ],
  'tests/e2e/helpers/feedbackDiagnosticsJourney.ts':[
    'feedbackType: row.metadata?.feedback_type ?? null, description: row.description ?? null',
    "s.record.storedReports.some((r) => r.idempotencyKey === entry.idempotencyKey)",
    "s.record.storedReports.push({ ...entry,",
  ],
  'tests/local/ten-minute-take.spec.ts':[
    'const LIMIT_SECONDS = 600;',
    'await isolate(page, blocked);',
    "await expect(stop, 'stops by itself at the limit').toBeHidden({ timeout: 60_000 });",
    "expect(found.filter((m) => m.word < 0).map((m) => m.says), 'every part of the talk was saved').toEqual([]);",
    "expect(blocked, 'nothing left this computer').toEqual([]);",
  ],
  // Each wire holds its neighbours too, so a label that is removed, or attached after the page is handed over, is refused.
  'tests/live/helpers/deployedLiveTest.ts':[
    "if (bypassSecret && baseHost) {",
    "(url) => { try { return url.host === baseHost; } catch { return false; } },",
    "await routeVercelBypass(context, baseURL);\n    context.on('page', labelTestVisits);\n    await use(context);",
  ],
  'tests/live/helpers/rwtProductionTest.ts':[
    'await routeVercelBypass(context, baseURL);',
    "context.on('page', labelTestVisits);\n        context.setDefaultTimeout(RWT_ACTION_TIMEOUT_MS);\n        context.setDefaultNavigationTimeout(RWT_ACTION_TIMEOUT_MS);\n        await use(context);",
    'await applyRwtIdentity(context, page, await rwtIdentityFor(browser));\n        labelTestVisits(page);\n        const release = applyHumanReflex(page, resolveHumanReflexMs());\n        try {\n            await use(page);',
  ],
  'tests/live/three-session-retention-proof.live.spec.ts':[
    "labelTestVisits(page);\n            await page.goto('/auth/signup');",
    "expect(surface.release, `deployed __APP_RELEASE__ must equal EXPECT_RELEASE_SHA (${EXPECT_RELEASE_SHA})`).toBe(EXPECT_RELEASE_SHA);",
    "expect(surface.injected, 'no test/mock injection surfaces on production').toBe(false);",
  ],
  'tests/e2e/fixtures.ts':[
    "if (upperText.includes('CONTENT SECURITY POLICY')) throw new Error(`[E2E_CONTENT_SECURITY_POLICY] ${text}`);",
    'throw new Error(`[E2E_FATAL_CONSOLE_ERROR] ${text}`);',
    "page.on('pageerror', error => {",
  ],
  'tests/e2e/helpers/isolatedRealWorkerApp.ts':[
    'assertNoRootDotenv(process.cwd(), BUILD_MODE);',
    'assertIsolatedBundle(out);',
    'if (isFakedSupabase(url) || isLoopback(url)) return route.fallback();',
    "return route.abort('blockedbyclient');",
    'transcript_save: true, ai_coaching: false, consent_version: 1, choice_revision: 1',
  ],
  'tests/live/rwt-feedback-association-boundaries.live.spec.ts':[
    // #1811 (Sam, #1859 review): the database feedback fence gates every feedback write and owns the cleanup.
    "feedbackFence = new JourneyFeedbackFence(admin as never, 'AHT-07', AHT07_FENCE_KEY_CAP);",
    "feedbackFence = new JourneyFeedbackFence(admin as never, 'AHT-08', 1);",
    // The AHT-07 ledger gate and the J8 route's own forward gate: each sends nothing while the fence is not writable.
    'if (!fence.writable) { ledger.settle(attempt, { status: null, forwarded: false }); outcome = \'aborted-unsent\';',
    'if (!fence.writable) { outcome = \'aborted-unsent\'; return await route.abort(\'failed\'); }',
    'await installFeedbackWriteRoute(page, ledger, feedbackFence);',
    'await runFeedbackFaultLeg(page, tap, ledger, leg, olderId, owner.uid, legJourneys)',
    "recordJ8PrivateReview(a, 'confused', storedA.reviewMatched);",
    "recordJ8PrivateReview(b, 'broke', storedB.reviewMatched);",
    "recordJ8PrivateReview(c, 'idea', storedC.reviewMatched);",
    "const reviewType = leg === 'stored-response-lost' ? 'praise' : undefined;",
    "if (reviewType) recordJ8PrivateReview(b, reviewType, observation.reviewMatched);",
  ],
  'tests/live/rwt-pending-start-navigation.live.spec.ts':[
    'const plan = recoveryTakePlan(returned.settled, last?.expectedControl ?? null);',
    'const recovered = recoveryTakeVerdict(priorIds, rows, recoveryId);',
    "receipt.row('deliberate recovery take saved', recovered.status, recovered.detail,",
  ],
  'tests/live/rwt-save-retry-recovery.live.spec.ts':[
    'const attemptsVerdict = completionAttemptsVerdict(attempts);',
    "aliveReceipt(receipt, alive).row('completion attempts are the fault and one Retry', attemptsVerdict.status, attemptsVerdict.detail,",
    "await runVariant(page, testInfo, 'request-lost');",
    "await runVariant(page, testInfo, 'response-lost');",
  ],
  'tests/live/helpers/rwtFocusPointsJourney.ts':[
    'await probeSaveIsolationRow(aliveReceipt(receipt, alive), admin as never, owner.uid, captured, parity.takeBindings(), parity.leaseIds, designed.length, designed)',
    'receipt.row(NO_COMPARISON_ROW, verdict.verdict, verdict.detail, verdict.evidence);',
    'receipt.row(FOCUS_SAME_TARGET_ROW, sameTarget.verdict, sameTarget.detail, sameTarget.evidence);',
  ],
  'tests/live/helpers/rwtAdverseJourney.ts':[
    'const verdict = recoverySavedVerdict({ variant, preconditionEstablished, attempt, savedId, rows: read.rows });',
    'const verdict = reviewReopenVerdict({ ...seen, savedId: recovered.savedId, savedDigest: recovered.savedDigest });',
    "receipt.row('the recovered take reopens from Analytics', verdict.status, verdict.detail,",
  ],
  [SOURCE_CONTRACTS[0]]:[
    'const savedId = startOutcome.sessionId;',
    'const outcome = await collectCanaryStopSave(page, {',
    'sessionId: savedId,',
    'waitForSettledTake: () => page.waitForFunction(isOwnedStopSettledInPage, savedId, { timeout: remainingMs() })',
    'reloadSavedTake: () => page.reload({ timeout: remainingMs() })',
  ],
  [SOURCE_CONTRACTS[1]]:[
    'hesitationTotals(transcript, corpus)',
    'corpusRows(corpus, transcript, fillerAnnotationsOf(fixture.entry), fixture.entry.kind)',
    'row.verdict, row.detail,',
    "humanObservation(receipt, 'open_mic_uh_detected'",
    // #1548: "Back to Dashboard" lands on exactly the canonical /progress list.
    "page.waitForURL((url) => url.pathname === '/progress', { timeout: 30_000 })",
  ],
  [SOURCE_CONTRACTS[3]]:[
    "page.waitForURL((url) => url.pathname === '/progress', { timeout: 30_000 })",
  ],
  [SOURCE_CONTRACTS[4]]:[
    'await page.goto(`/analytics/${persistedId}`);',
    'await expect(page).toHaveURL((url) => url.pathname === `/progress/${persistedId}`, { timeout: 45_000 });',
  ],
  [SOURCE_CONTRACTS[5]]:[
    "expect(analytics.metadata.canonicalRoute).toBe('/progress');",
    "expect(owned.metadata.canonicalRoute).toBe('/progress/:sessionId');",
    "expect(owned.page_url).toBe('/progress/:sessionId');",
  ],
  [SOURCE_CONTRACTS[6]]:[
    "if (request.url().includes('account-closure')) closureCalls.push(request.method());",
    "await page.waitForURL((url) => url.pathname === '/practice', { timeout: 30_000 });",
    "await page.goto('/account');",
    "const link = page.getByTestId('account-delete-link');",
    "await expect(link, 'the Delete account link is on the Account page').toBeVisible({ timeout: 20_000 });",
    "await expect(link).toHaveText('Delete account');",
    "await expect(link).toHaveAttribute('href', '/account/delete');",
    "expect(closureCalls, 'opening Account issues no account-closure request').toEqual([]);",
  ],
};

// Explicit data/document contracts for the dormant sandbox draft, not exclusions from execution.
// They consume the exact selected bytes; their witness can never grant browser/payment credit.
const BILLING_SCOPE_STATEMENTS=Object.freeze([
  'The committed `sandbox-target.json` is deliberately UNCONFIGURED.',
  'This draft does not implement that privileged cleanup path.',
  'This sandbox family is not full `PAID-01` or `PAID-04` acceptance.',
  'Test-mode Stripe is not Production paid proof.',
  'Both broader requirements remain NOT PROVEN by this draft, regardless of any future sandbox-family PASSED receipts.',
  'No webhook signing secret is accepted.',
]);
// Parse and bind the canonical plan as data; never execute it to qualify a documentation claim.
function nightlyJourneyScopeStatement(root) {
  const ts=createRequire(path.join(root,'package.json'))('typescript');
  const parsed=ts.createSourceFile(NIGHTLY_JOURNEY_PLAN,read(root,NIGHTLY_JOURNEY_PLAN),ts.ScriptTarget.Latest,true);
  const declarations=parsed.statements.filter(ts.isVariableStatement).flatMap(node=>[...node.declarationList.declarations])
    .filter(node=>ts.isIdentifier(node.name)&&node.name.text==='JOURNEY_IDS');
  const value=declarations[0]?.initializer;
  if(parsed.parseDiagnostics.length||declarations.length!==1||!value||!ts.isCallExpression(value)
    ||value.expression.getText(parsed)!=='Object.freeze'||value.arguments.length!==1
    ||!ts.isArrayLiteralExpression(value.arguments[0])) throw new Error('Invalid nightly journey inventory');
  const ids=value.arguments[0].elements;
  if(!ids.length||!ids.every((node,index)=>ts.isStringLiteral(node)&&node.text===`J${index+1}`))
    throw new Error('Invalid nightly journey inventory');
  return `These billing tests are separate from ${ids[0].text}–${ids.at(-1).text} (${ids.length} nightly journeys).`;
}

function inspectBillingInput(root,file,source) {
  if(file===BILLING_TARGET) {
    const target=JSON.parse(source);
    const expected={status:'UNCONFIGURED',appOrigin:null,apiOrigin:null,productionApiOrigin:null};
    const valid=value=>value && Object.keys(value).sort().join(',')===Object.keys(expected).sort().join(',')
      && Object.entries(expected).every(([key,want])=>value[key]===want);
    if(!valid(target)) throw new Error('Billing target must remain explicitly unconfigured until separately reviewed');
    const faults=Object.keys(expected).map(key=>({...target,[key]:key==='status'?'REVIEWED_ISOLATED_SANDBOX':'https://unreviewed.example.invalid'}));
    if(faults.some(valid)) throw new Error('Billing target fault escaped');
    return {file,sha256:hash(source),kind:'dormant-sandbox-target',checks:4,detectedFaults:faults.length,
      liveExecution:'NOT RUN',scope:'closed unconfigured target only; no admission or credential use'};
  }
  if(file===BILLING_README) {
    const statements=[nightlyJourneyScopeStatement(root),...BILLING_SCOPE_STATEMENTS];
    const prose=source.replace(/<!--[\s\S]*?-->/g,'').replace(/\s+/g,' ').trim();
    if(statements.some(statement=>prose.split(statement).length!==2)) throw new Error('Billing documentation scope contract failed');
    const faults=statements.map(statement=>prose.replace(statement,'SCOPE_REMOVED'));
    if(faults.some(text=>statements.every(statement=>text.split(statement).length===2))) throw new Error('Billing documentation fault escaped');
    return {file,sha256:hash(source),kind:'document-scope-contract',checks:statements.length,
      detectedFaults:faults.length,liveExecution:'NOT RUN',scope:'documented limits only; not billing acceptance'};
  }
  throw new Error('Unregistered billing input');
}

function savedMatchers(ts,parsed) {
  const matches=[];
  const visit=node=>{
    if(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length===1
      && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text==='saved'
      && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
      && node.expression.name.text==='toBe') {
      const assertion=node.expression.expression;
      if(ts.isCallExpression(assertion) && !assertion.questionDotToken
        && ts.isIdentifier(assertion.expression) && assertion.expression.text==='expect'
        && [1,2].includes(assertion.arguments.length)) {
        const actual=assertion.arguments[0];
        if(ts.isPropertyAccessExpression(actual) && !actual.questionDotToken && actual.name.text==='kind'
          && ts.isIdentifier(actual.expression) && actual.expression.text==='outcome'
          && ts.isExpressionStatement(node.parent)) {
          const statements=node.parent.parent?.statements;
          const assertionIndex=statements?.indexOf(node.parent) ?? -1;
          const owners=statements?.filter((statement,index)=>index<assertionIndex && ts.isVariableStatement(statement)
            && (statement.declarationList.flags & ts.NodeFlags.Const)
            && statement.declarationList.declarations.some(item=>ts.isIdentifier(item.name) && item.name.text==='outcome'
              && item.initializer && ts.isAwaitExpression(item.initializer) && ts.isCallExpression(item.initializer.expression)
              && ts.isIdentifier(item.initializer.expression.expression) && item.initializer.expression.expression.text==='collectCanaryStopSave')) || [];
          if(owners.length===1) matches.push(node);
        }
      }
    }
    ts.forEachChild(node,visit);
  };
  visit(parsed);return matches;
}

export function inspectSourceContract(root,file,source=read(root,file)) {
  if(!registeredSourceContract(file)) throw new Error('Unregistered source contract');
  if(WORKFLOW_CONSOLIDATION_INPUTS.includes(file)) return inspectWorkflowConsolidationInput(root,file,source,target=>read(root,target));
  if(file===FIXTURE_GENERATOR) return inspectFixtureGenerator(root,source);
  if(file===BILLING_TARGET || file===BILLING_README) return inspectBillingInput(root,file,source);
  if(GUIDE_CLAIMS[file]) return inspectTestingGuide(root,file,source);
  if(CASE07_SQL[file]) return inspectCase07Sql(file,source);
  if(DATA_CONTRACTS[file]) {
    const problems=dataProblems(root,file,source);
    if(problems.length) throw new Error(`Data contract failed: ${file}; ${problems.join(', ')}`);
    // Negative control per pin, against the consumed bytes: each pinned value, changed, must be refused.
    const doc=JSON.parse(source);
    const escaped=DATA_CONTRACTS[file].pins.filter(([keys])=>{
      const mutant=structuredClone(doc);const parent=keys.slice(0,-1).reduce((value,key)=>value[key],mutant);const last=keys.at(-1);
      if(last==='length'&&Array.isArray(parent)) parent.push(null); else parent[last]=null;
      return !dataProblems(root,file,JSON.stringify(mutant)).length;
    });
    if(escaped.length) throw new Error('Data contract fault escaped');
    return {file,sha256:hash(source),kind:'data-contract',checks:DATA_CONTRACTS[file].pins.length,
      detectedFaults:DATA_CONTRACTS[file].pins.length,...(DATA_CONTRACTS[file].corpus?{audioDigestsChecked:doc.clips.length}:{}),
      evaluatorExecution:'NOT RUN',liveExecution:'NOT RUN'};
  }
  if(TEXT_CONTRACTS[file]) {
    const required=TEXT_CONTRACTS[file];
    if(required.some(fragment=>source.split(fragment).length!==2)) throw new Error(`Text contract failed: ${file}`);
    const controls=required.map(fragment=>source.replace(fragment,'BROKEN_STATEMENT'));
    if(controls.some(mutant=>required.every(fragment=>mutant.split(fragment).length===2))) throw new Error('Text contract fault escaped');
    return {file,sha256:hash(source),kind:'text-contract',checks:required.length,detectedFaults:controls.length,liveExecution:'NOT RUN'};
  }
  if(wiring[file]) {
    const ts=createRequire(path.join(root,'package.json'))('typescript');
    const parsed=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    if(parsed.parseDiagnostics.length || importsMissing(ts,parsed,file)) throw new Error(`Source wiring contract failed: ${file}; missing real imports or invalid syntax`);
    let savedMatcher=null;
    if(file===SOURCE_CONTRACTS[0]) {
      const matches=savedMatchers(ts,parsed);
      if(matches.length!==1) throw new Error(`Source wiring contract failed: ${file}; missing unique direct positive saved matcher`);
      const match=matches[0];
      const receiver=match.expression.expression.getText(parsed);
      const variants=[`${receiver}.not.toBe('saved')`,`${receiver}; expect(unrelated).toBe('saved')`];
      for(const replacement of variants) {
        const mutant=source.slice(0,match.getStart(parsed))+replacement+source.slice(match.end);
        if(savedMatchers(ts,ts.createSourceFile(file,mutant,ts.ScriptTarget.Latest,true)).length!==0) throw new Error('Saved matcher fault escaped');
      }
      savedMatcher={receiver:'outcome.kind',matcher:'toBe',expected:'saved',
        start:match.getStart(parsed),end:match.end,detectedFaults:variants.length};
    }
    const code=tokens(root,source);
    const required=wiring[file].map(fragment=>tokens(root,fragment));
    if(required.some(fragment=>code.split(fragment).length!==2)) throw new Error(`Source wiring contract failed: ${file}; wire counts ${required.map(fragment=>code.split(fragment).length-1).join(',')}`);
    // Each required wire has a corresponding negative control evaluated against
    // the exact consumed bytes. Never mutate or execute the live spec itself.
    const controls=required.map(fragment=>code.replace(fragment,'BROKEN_WIRE'));
    if(controls.some(mutant=>required.every(fragment=>mutant.split(fragment).length===2))) throw new Error('Source wiring fault escaped');
    return {file,sha256:hash(source),kind:'wiring-contract',checks:required.length+(savedMatcher?1:0),
      detectedFaults:controls.length+(savedMatcher?.detectedFaults || 0),...(savedMatcher?{savedMatcher}:{}),
      liveExecution:'NOT RUN',scope:'registered wiring only; live test body not executed'};
  }
  return inspectFixture(root,source,read(root,FIXTURE_GENERATOR));
}

function inspectFixture(root,source,generatorSource) {
  const file=SOURCE_CONTRACTS[2];
  const manifest=JSON.parse(source);
  const entry=manifest.fixtures?.open_mic_tts;
  const script=generatorSource.match(/^OPEN_MIC="([^"\n]+)"$/m)?.[1];
  if(!script || entry?.kind!=='synthetic' || !/^[a-f0-9]{64}$/.test(entry.sha256 || '')
    || !entry.knownFixtureLimits?.some(value=>/human recording/i.test(value))) throw new Error('Missing fixture scope/identity');
  const {items,sourceSha256:referenceSha256}=fixtureReference(root,entry);
  if(!Array.isArray(items) || items.length!==8) throw new Error('Missing fixture annotations');
  const counts={};let cursor=0;
  for(const {word,anchor} of items) {
    if(!['um','uh','you know'].includes(word) || typeof anchor!=='string' || !anchor) throw new Error('Invalid fixture annotation');
    const needle=`${word}, ${anchor}`.toLowerCase();
    const at=script.toLowerCase().indexOf(needle,cursor);
    if(at<0) throw new Error('Fixture annotation not consumed from generator script');
    cursor=at+needle.length;counts[word]=(counts[word] || 0)+1;
  }
  if(JSON.stringify(Object.entries(counts).sort())!==JSON.stringify(Object.entries(entry.groundTruthFillers || {}).sort())) throw new Error('Fixture count/reference disagreement');
  return {file,sha256:hash(source),generatorSha256:hash(generatorSource),
    referenceSha256,kind:'fixture-consumption',annotationSource:'reviewed code; script-derived, not audio-bound',annotationCount:items.length,counts,liveExecution:'NOT RUN',audioExecution:'NOT RUN'};
}

// Explicit source consumption, not shell execution. Reject additional commands and altered
// generation settings rather than treating arbitrary .sh files as qualified.
const GENERATOR_COMMANDS=[
  "set -euo pipefail",
  "cd \"$(dirname \"$0\")\"",
  "VOICE=Samantha",
  "RATE=150",
  "TRAILING_SILENCE_S=15",
  "OPEN_MIC=\"<script>\"",
  "FOCUS_POINTS=\"<script>\"",
  "FOCUS_POINTS_PARTIAL=\"<script>\"",
  "make() { # name text",
  "say -v \"$VOICE\" -r \"$RATE\" -o \"$1.aiff\" \"$2\"",
  "ffmpeg -loglevel error -y -i \"$1.aiff\" -af \"apad=pad_dur=${TRAILING_SILENCE_S}\" -ar 16000 -ac 1 -sample_fmt s16 -bitexact -map_metadata -1 \"$1.wav\"",
  "rm -f \"$1.aiff\"",
  "printf '%s  %s  speech+silence=%ss\\n' \"$(shasum -a 256 \"$1.wav\" | cut -c1-64)\" \"$1.wav\" \"$(ffprobe -v error -show_entries format=duration -of csv=p=0 \"$1.wav\")\"",
  "}",
  "make open_mic_tts \"$OPEN_MIC\"",
  "make focus_points_tts \"$FOCUS_POINTS\"",
  "make focus_points_partial_tts \"$FOCUS_POINTS_PARTIAL\""
];
// Reviewed public TTS input texts, not audio digests. A script change requires explicit re-review.
const GENERATOR_SCRIPT_SHA256={
  "OPEN_MIC": "8e08aa6cdb6d45d2af3b282c318a6fb9872effd8eac2da77e6e24b27d55d4462",
  "FOCUS_POINTS": "e5ff1ab61be4c09ab36fd8cb3e18e32ba69ad3788a63ad8ea635f787c974e95b",
  "FOCUS_POINTS_PARTIAL": "759904ca27a16d9e5530c1a1eda86b01e4a3377852f17160765a70321187a1ed"
};
function inspectFixtureGenerator(root,source) {
  const names=['OPEN_MIC','FOCUS_POINTS','FOCUS_POINTS_PARTIAL'];
  const declarations={};
  const lines=source.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#')).map(line=>{
    const name=names.find(n=>line.startsWith(`${n}=`));
    if(!name) return line;
    const match=new RegExp(`^${name}="([^"\\n]+)"$`).exec(line);
    if(!match||/[\x24`\\]/.test(match[1])||Object.hasOwn(declarations,name)) throw new Error('Unsafe/duplicate generator declaration');
    declarations[name]=match[1];return `${name}="<script>"`;
  });
  if(JSON.stringify(lines)!==JSON.stringify(GENERATOR_COMMANDS)||names.some(n=>!declarations[n])) throw new Error('Generator command/settings contract failed');
  if(names.some(name=>hash(declarations[name])!==GENERATOR_SCRIPT_SHA256[name])) throw new Error('Generator script text differs from reviewed input');
  const manifestSource=read(root,SOURCE_CONTRACTS[2]);
  const manifest=JSON.parse(manifestSource);
  for(const key of ['open_mic_tts','focus_points_tts','focus_points_partial_tts']) {
    const entry=manifest.fixtures?.[key];
    if(entry?.file!==`${key}.wav`||entry.kind!=='synthetic'||!/^[a-f0-9]{64}$/.test(entry.sha256||'')) throw new Error('Generator manifest target mismatch');
  }
  const proof=inspectFixture(root,manifestSource,source);
  return {...proof,file:FIXTURE_GENERATOR,sha256:hash(source),manifestSha256:hash(manifestSource),
    kind:'generator-source-consumption',scriptSha256:{...GENERATOR_SCRIPT_SHA256},scriptExecution:'NOT RUN',
    scope:'declared synthesis commands/settings and script-to-reference wiring only; macOS TTS/ffmpeg and audio not executed'};
}

export function sourceContractBinding(root,files) {
  if(!Array.isArray(files) || !files.length || new Set(files).size!==files.length || files.some(file=>!registeredSourceContract(file))) throw new Error('Unknown/duplicate source contract input');
  if(files.some(file=>!sourceContractApplicability(root,file).supported)) throw new Error('Unsupported source contract input or consumer');
  const dependencies=[...files,SOURCE_CONSUMER,'scripts/lib/sourceContractEvidence.mjs'];
  if(files.includes(SOURCE_CONTRACTS[2])||files.includes(FIXTURE_GENERATOR)) dependencies.push(SOURCE_CONTRACTS[2],FIXTURE_GENERATOR,FILLER_REFERENCE);
  if(files.includes(BILLING_README)) dependencies.push(NIGHTLY_JOURNEY_PLAN);
  if(files.some(file=>PRIVATE_BENCHMARK_SOURCES.includes(file))) dependencies.push(...PRIVATE_BENCHMARK_SOURCES,
    "tests/evidence/werMetric.ts","tests/evidence/normalization/officialNormalizer.ts",
    "tests/live/helpers/benchmark-utils.ts","tests/live/helpers/rwtSaveHold.ts","frontend/src/services/transcription/candidateRegistry.ts",
    "frontend/src/config/private-stt.config.json","tests/fixtures/hf-asset-pins.json",
    "tests/release/longform-credential-pairing.test.ts","tests/evidence/__tests__/werMetric.test.ts","frontend/src/components/session/__tests__/benchmarkHarnessSurface.test.tsx");
  for(const file of files) {
    if(GUIDE_AUTHORITIES[file]) dependencies.push(...Object.keys(GUIDE_AUTHORITIES[file]));
    dependencies.push(...workflowConsolidationInputs(file));
    if(DATA_CONTRACTS[file]?.corpus) dependencies.push(...corpusAudio(root,file));
  }
  return [...new Set(dependencies)].map(file=>({file,sha256:hash(read(root,file))}));
}

export function consumeSourceContracts(root,binding) {
  const selected=binding?.sourceContract;
  if(!selected || binding.testFile!==path.join(binding.cwd,SOURCE_CONSUMER)
    || JSON.stringify(selected.sourceBinding)!==JSON.stringify(sourceContractBinding(root,selected.files))) throw new Error('Stale or missing source contract consumer');
  return {schemaVersion:1,phaseId:binding.phaseId,bindingSha256:hash(JSON.stringify(binding)),
    assertion:SOURCE_ASSERTION,liveExecution:'NOT RUN',proofs:selected.files.map(file=>inspectSourceContract(root,file))};
}

export function validateSourceContractWitness(raw,binding,root,report,envelope) {
  if(binding?.sourceContract?.witnessFile!==path.join(binding.cwd,`.source-contract-${binding.phaseId}.json`)
    || JSON.stringify(raw)!==JSON.stringify(consumeSourceContracts(root,binding))) throw new Error('Wrong source contract witness/identity or fake live credit');
  const assertions=report?.testResults?.flatMap(file=>file.assertionResults || []) || [];
  const tasks=envelope?.finished?.files?.flatMap(file=>file.tasks || []) || [];
  if(assertions.filter(item=>item.fullName===SOURCE_ASSERTION && item.status==='passed').length!==1
    || tasks.filter(item=>item.type==='test' && item.name===SOURCE_ASSERTION && item.result?.state==='pass').length!==1) throw new Error('Source contract consumer did not execute');
  return binding.sourceContract.files;
}
