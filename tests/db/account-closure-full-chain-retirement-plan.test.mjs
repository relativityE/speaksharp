import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { buildMainU1ReplayPlan, parseMainProofArguments, TAKE_CROSSES_EXPIRY_MIGRATION, AT_CAP_LEASE_MIGRATION,
  AT_CAP_FIRST_COMPLETION_MIGRATION } from './account-closure-full-chain.mjs';
import { TAKE_CROSSES_EXPIRY_MIGRATION as TAKE_CROSSES_EXPIRY_GATE_PIN, AT_CAP_LEASE_MIGRATION as AT_CAP_LEASE_GATE_PIN,
  AT_CAP_FIRST_COMPLETION_MIGRATION as AT_CAP_FIRST_COMPLETION_GATE_PIN } from '../../scripts/lib/exactMigrationGate.mjs';
import { functionDefinitions } from '../../scripts/lib/c1MigrationPostflight.mjs';
import { RETIREMENT_CATALOG_DELTA } from '../../scripts/lib/retirementCatalogPins.mjs';
import { ABANDONMENT_CATALOG_DELTA } from '../../scripts/lib/abandonmentCatalogPins.mjs';
import { FEEDBACK_FENCE_CATALOG_DELTA } from '../../scripts/lib/feedbackFenceCatalogPins.mjs';
import { PAYMENT_WALL_T2_CATALOG_DELTA, PRACTICE_PRIVACY_T2_CATALOG_DELTA } from '../../scripts/lib/paymentWallPrivacyT2CatalogPins.mjs';

const directory = new URL('../../backend/supabase/migrations/', import.meta.url);
const rows = readdirSync(directory).filter(name => name.endsWith('.sql')).map(name => ({
  name, version: name.match(/^(\d{8}|\d{14})_/)?.[1] ?? null,
  sha256: createHash('sha256').update(readFileSync(new URL(name, directory))).digest('hex'),
}));
const profile = 'main-coaching-retirement-129';
const retirement = '20261110173548';
const billing = '20261027192550';
const abandonment = '20261112133000';
// #1829's refund follow-up table: outside the account-closure chain, withheld by every profile.
const refund = '20261112130000';
// #1811 AHT-02/07/08 feedback fence (ledger 11): withheld by every profile before main-feedback-fence-131.
const feedbackFence = '20261114100000';
// #1863 payment wall: withheld by every profile before main-payment-wall-132 (ledger 12).
const paymentWall = '20261114170000';
// #1835 practice privacy: withheld by every profile before main-practice-privacy-133 (ledger 13).
const practicePrivacy = '20261117105700';
// #1827 D2 repeat tip: withheld by every profile until its own reviewed stage exists.
const repeatTip = '20261119120000';
// #1643 follow-up deleted-account save-journal cleanup: repository inventory withheld by every profile.
const saveJournalCleanup = '20261119200000';
// #1977 has its own schema/ACL proof. Keep these account profiles unchanged.
const coachingReadiness = '20261126005433';
const coachingChecks = '20261127144500';
const focusPartial = '20261127210000';
// #1643 completion qualification (single use): account-deletion authority, withheld from every historical profile (own stage 137).
const qualification = '20261128220000';
// PR 2 (PO 2026-11-29): service-role-only synthetic review evidence; reviewed-unrelated inventory withheld by every profile.
const reviewEvidence = '20261129190000';
// Claude adapter (PO 2026-11-29): receipt provider widened + service-role pin/grant/spend tables; reviewed-unrelated, withheld.
const claudeProvider = '20261129230000';
const terminalEmail = '20261129233000';
// Coaching fallback (PO 2026-12-04): service-role-only override/ranking/month/spend tables + RPCs; reviewed-unrelated, withheld.
const coachingFallback = '20261204120000';
// #1900 / J1.e take crosses trial expiry: save/admission behavior, withheld by every profile but main-take-crosses-expiry-138.
const takeCrossesExpiry = '20261205030000';
// #2079 at-cap save keeps the take lease: withheld by every profile but main-at-cap-lease-139.
const atCapLease = '20261205160000';
// #2090 at-cap first completion: withheld by every profile but main-at-cap-first-completion-140.
const atCapFirstCompletion = '20261207140000';
const strictAppInstance = '20261203180000';
// J5.c closed-tab take checkpoint (local candidate): repository inventory withheld by every profile; no profile replays it.
const closedTabCheckpoint = '20261208010000';
const canaryObserver = '20261209023000';
const j6ReloadGrace = '20261215170000';
const feedbackFenceOpenLock = '20261216190000';
const runOwnedRecovery = '20261217013000';
const runOwnedRecoveryRepin = '20261217140000';
const runOwnedRecoveryRepinTyped = '20261217180000';
const canaryRefresh = '20261219020000';
const j1eRecovery = '20261219210000';
const refusedSave = '20261219235500';
// General (never-billed) account deletion activation: repository inventory withheld by every profile; no profile replays it.
const neverBilledActivation = '20261222160000';
// Deletion admission: repository inventory withheld by every profile; no profile replays it.
const deletionAdmission = '20261223020000';
const goalSync = '20261224025117';
const trialRetrySave = '20261224154000';
const oneCoachingGeneration = '20261224230000';
const coachingChargedDay = '20261225100000';
const focusDecidedBy = '20261225140000';
const transcriptPoints = '20261227180000';
const feedbackReplyEmail = '20261227181000';
const paidAccountDeletion = '20261227190000';
const serviceOnlyGrants = '20261229210000';
const finishedZeroFiller = '20261231140000';
const coachingChargeOnce = '20261231213500';
const onePaceMethod = '20270102140000';
const removeSavedTranscript = '20270102150000';

test('successor delta covers every source-defined function and changed table exactly', () => {
  const source = readFileSync(new URL('20261110173548_account_coaching_local_retirement.sql', directory), 'utf8');
  const functions = functionDefinitions(source);
  assert.equal(functions.length, 6);
  const keys = functions.map(fn => `function:${fn.signature.replaceAll(',', ', ')}`);
  keys.push('table:public.account_coaching_operations', ...[...source.matchAll(/CREATE TABLE public\.([a-z_0-9]+)/g)]
    .map(match => `table:public.${match[1]}`));
  assert.deepEqual(Object.keys(RETIREMENT_CATALOG_DELTA).sort(), keys.sort());
});

test('installed retirement profile replays exact128 then retirement, withholding billing129', () => {
  assert.equal(parseMainProofArguments([`--profile=${profile}`]).profile, profile);
  const plan = buildMainU1ReplayPlan(rows, profile);
  assert.equal(plan.repositoryMigrations, 174);
  assert.equal(plan.migrations, 129);
  assert.deepEqual(plan.withheld.map(row => [row.version, row.status]),
    [[billing, 'NOT REPLAYED'], [refund, 'NOT REPLAYED'], [abandonment, 'NOT REPLAYED'], [feedbackFence, 'NOT REPLAYED'],
      [paymentWall, 'NOT REPLAYED'], [practicePrivacy, 'NOT REPLAYED'], [repeatTip, 'NOT REPLAYED'], [saveJournalCleanup, 'NOT REPLAYED'], [coachingReadiness, 'NOT REPLAYED'], [coachingChecks, 'NOT REPLAYED'], [focusPartial, 'NOT REPLAYED'], [qualification, 'NOT REPLAYED'], [reviewEvidence, 'NOT REPLAYED'], [claudeProvider, 'NOT REPLAYED'], [terminalEmail, 'NOT REPLAYED'], [strictAppInstance, 'NOT REPLAYED'], [coachingFallback, 'NOT REPLAYED'], [takeCrossesExpiry, 'NOT REPLAYED'], [atCapLease, 'NOT REPLAYED'], [atCapFirstCompletion, 'NOT REPLAYED'], [closedTabCheckpoint, 'NOT REPLAYED'], [canaryObserver, 'NOT REPLAYED'], [j6ReloadGrace, 'NOT REPLAYED'], [feedbackFenceOpenLock, 'NOT REPLAYED'], [runOwnedRecovery, 'NOT REPLAYED'], [runOwnedRecoveryRepin, 'NOT REPLAYED'], [runOwnedRecoveryRepinTyped, 'NOT REPLAYED'], [canaryRefresh, 'NOT REPLAYED'], [j1eRecovery, 'NOT REPLAYED'], [refusedSave, 'NOT REPLAYED'], [neverBilledActivation, 'NOT REPLAYED'], [deletionAdmission, 'NOT REPLAYED'], [goalSync, 'NOT REPLAYED'], [trialRetrySave, 'NOT REPLAYED'], [oneCoachingGeneration, 'NOT REPLAYED'], [coachingChargedDay, 'NOT REPLAYED'], [focusDecidedBy, 'NOT REPLAYED'], [transcriptPoints, 'NOT REPLAYED'], [feedbackReplyEmail, 'NOT REPLAYED'], [paidAccountDeletion, 'NOT REPLAYED'], [serviceOnlyGrants, 'NOT REPLAYED'], [finishedZeroFiller, 'NOT REPLAYED'], [coachingChargeOnce, 'NOT REPLAYED'], [onePaceMethod, 'NOT REPLAYED'], [removeSavedTranscript, 'NOT REPLAYED']]);
  assert.equal(plan.stages.at(-1).name, 'coaching-local-retirement');
  assert.equal(plan.stages.at(-2).name, 'content-free-retention');
  assert.deepEqual(plan.stages.at(-1).versions, [...plan.stages.at(-2).versions, retirement]);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(billing)));
  assert.ok(plan.stages.slice(0, -1).every(stage => !stage.versions.includes(retirement)));
  assert.equal(plan.executed, false);
});

test('historical billing129 stays unchanged and retirement bytes remain separately withheld', () => {
  const historical = buildMainU1ReplayPlan(rows, 'main-completion-billing-129');
  assert.deepEqual(historical.withheld.map(row => row.version), [retirement, refund, abandonment, feedbackFence, paymentWall, practicePrivacy, repeatTip, saveJournalCleanup, coachingReadiness, coachingChecks, focusPartial, qualification, reviewEvidence, claudeProvider, terminalEmail, strictAppInstance, coachingFallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion, closedTabCheckpoint, canaryObserver, j6ReloadGrace, feedbackFenceOpenLock, runOwnedRecovery, runOwnedRecoveryRepin, runOwnedRecoveryRepinTyped, canaryRefresh, j1eRecovery, refusedSave, neverBilledActivation, deletionAdmission, goalSync, trialRetrySave, oneCoachingGeneration, coachingChargedDay, focusDecidedBy, transcriptPoints, feedbackReplyEmail, paidAccountDeletion, serviceOnlyGrants, finishedZeroFiller, coachingChargeOnce, onePaceMethod, removeSavedTranscript]);
  assert.equal(historical.stages.at(-1).name, 'completion-billing');
  assert.ok(historical.stages.every(stage => !stage.versions.includes(retirement)));
});

test('retirement profile refuses changed installed or withheld bytes and unknown successors', () => {
  for (const version of [retirement, billing, refund, abandonment, coachingReadiness, coachingChecks, focusPartial, qualification, reviewEvidence, claudeProvider, terminalEmail, strictAppInstance, coachingFallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion, goalSync, trialRetrySave, oneCoachingGeneration, coachingChargedDay, focusDecidedBy, '20261025021046']) {
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === version
      ? { ...row, sha256: '0'.repeat(64) } : row), profile), /digest changed/);
  }
  assert.throws(() => buildMainU1ReplayPlan([...rows, {
    name: '20261111120000_unknown.sql', version: '20261111120000', sha256: '0'.repeat(64),
  }], profile), /unreviewed migration/);
});

const abandonmentProfile = 'main-start-abandonment-130';

test('abandonment delta covers exactly its source-defined functions and created table', () => {
  const source = readFileSync(new URL('20261112133000_recording_start_abandonment_1643.sql', directory), 'utf8');
  const keys = functionDefinitions(source).map(fn => `function:${fn.signature.replaceAll(',', ', ')}`);
  assert.equal(keys.length, 3);
  keys.push(...[...source.matchAll(/CREATE TABLE public\.([a-z_0-9]+)/g)].map(match => `table:public.${match[1]}`));
  assert.deepEqual(Object.keys(ABANDONMENT_CATALOG_DELTA).sort(), keys.sort());
});

test('installed abandonment profile replays retirement then 20261112133000, withholding billing129 and the refund', () => {
  assert.equal(parseMainProofArguments([`--profile=${abandonmentProfile}`]).profile, abandonmentProfile);
  const plan = buildMainU1ReplayPlan(rows, abandonmentProfile);
  assert.equal(plan.migrations, 130);
  assert.deepEqual(plan.withheld.map(row => [row.version, row.status]),
    [[billing, 'NOT REPLAYED'], [refund, 'NOT REPLAYED'], [feedbackFence, 'NOT REPLAYED'], [paymentWall, 'NOT REPLAYED'],
      [practicePrivacy, 'NOT REPLAYED'], [repeatTip, 'NOT REPLAYED'], [saveJournalCleanup, 'NOT REPLAYED'], [coachingReadiness, 'NOT REPLAYED'], [coachingChecks, 'NOT REPLAYED'], [focusPartial, 'NOT REPLAYED'], [qualification, 'NOT REPLAYED'], [reviewEvidence, 'NOT REPLAYED'], [claudeProvider, 'NOT REPLAYED'], [terminalEmail, 'NOT REPLAYED'], [strictAppInstance, 'NOT REPLAYED'], [coachingFallback, 'NOT REPLAYED'], [takeCrossesExpiry, 'NOT REPLAYED'], [atCapLease, 'NOT REPLAYED'], [atCapFirstCompletion, 'NOT REPLAYED'], [closedTabCheckpoint, 'NOT REPLAYED'], [canaryObserver, 'NOT REPLAYED'], [j6ReloadGrace, 'NOT REPLAYED'], [feedbackFenceOpenLock, 'NOT REPLAYED'], [runOwnedRecovery, 'NOT REPLAYED'], [runOwnedRecoveryRepin, 'NOT REPLAYED'], [runOwnedRecoveryRepinTyped, 'NOT REPLAYED'], [canaryRefresh, 'NOT REPLAYED'], [j1eRecovery, 'NOT REPLAYED'], [refusedSave, 'NOT REPLAYED'], [neverBilledActivation, 'NOT REPLAYED'], [deletionAdmission, 'NOT REPLAYED'], [goalSync, 'NOT REPLAYED'], [trialRetrySave, 'NOT REPLAYED'], [oneCoachingGeneration, 'NOT REPLAYED'], [coachingChargedDay, 'NOT REPLAYED'], [focusDecidedBy, 'NOT REPLAYED'], [transcriptPoints, 'NOT REPLAYED'], [feedbackReplyEmail, 'NOT REPLAYED'], [paidAccountDeletion, 'NOT REPLAYED'], [serviceOnlyGrants, 'NOT REPLAYED'], [finishedZeroFiller, 'NOT REPLAYED'], [coachingChargeOnce, 'NOT REPLAYED'], [onePaceMethod, 'NOT REPLAYED'], [removeSavedTranscript, 'NOT REPLAYED']]);
  assert.equal(plan.stages.at(-1).name, 'start-abandonment');
  assert.equal(plan.stages.at(-2).name, 'coaching-local-retirement');
  assert.deepEqual(plan.stages.at(-1).versions, [...plan.stages.at(-2).versions, abandonment]);
  assert.deepEqual(plan.stages.at(-2).versions, buildMainU1ReplayPlan(rows, profile).stages.at(-1).versions);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(billing) && !stage.versions.includes(refund)));
  assert.ok(plan.stages.slice(0, -1).every(stage => !stage.versions.includes(abandonment)));
  assert.equal(plan.executed, false);
});

test('abandonment profile refuses changed installed or withheld bytes and unknown successors', () => {
  for (const version of [abandonment, retirement, billing, refund]) {
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === version
      ? { ...row, sha256: '0'.repeat(64) } : row), abandonmentProfile), /digest changed/);
  }
  assert.throws(() => buildMainU1ReplayPlan([...rows, {
    name: '20261113120000_unknown.sql', version: '20261113120000', sha256: '0'.repeat(64),
  }], abandonmentProfile), /unreviewed migration/);
});

const feedbackFenceProfile = 'main-feedback-fence-131';

test('feedback-fence delta covers exactly its source-defined functions, created table and write trigger', () => {
  const source = readFileSync(new URL('20261114100000_rwt_feedback_fence_1811.sql', directory), 'utf8');
  const keys = functionDefinitions(source).map(fn => `function:${fn.signature.replaceAll(',', ', ')}`);
  assert.equal(keys.length, 6);
  keys.push(...[...source.matchAll(/CREATE TABLE public\.([a-z_0-9]+)/g)].map(match => `table:public.${match[1]}`));
  keys.push(...[...source.matchAll(/CREATE TRIGGER ([a-z_0-9]+)\s+BEFORE INSERT ON public\.([a-z_0-9]+)/g)]
    .map(match => `trigger:public.${match[2]}.${match[1]}`));
  assert.deepEqual(Object.keys(FEEDBACK_FENCE_CATALOG_DELTA).sort(), keys.sort());
});

test('installed feedback-fence profile replays the abandonment then 20261114100000, withholding billing129 and the refund', () => {
  assert.equal(parseMainProofArguments([`--profile=${feedbackFenceProfile}`]).profile, feedbackFenceProfile);
  const plan = buildMainU1ReplayPlan(rows, feedbackFenceProfile);
  assert.equal(plan.migrations, 131);
  assert.deepEqual(plan.withheld.map(row => [row.version, row.status]), [[billing, 'NOT REPLAYED'], [refund, 'NOT REPLAYED'],
    [paymentWall, 'NOT REPLAYED'], [practicePrivacy, 'NOT REPLAYED'], [repeatTip, 'NOT REPLAYED'], [saveJournalCleanup, 'NOT REPLAYED'], [coachingReadiness, 'NOT REPLAYED'], [coachingChecks, 'NOT REPLAYED'], [focusPartial, 'NOT REPLAYED'], [qualification, 'NOT REPLAYED'], [reviewEvidence, 'NOT REPLAYED'], [claudeProvider, 'NOT REPLAYED'], [terminalEmail, 'NOT REPLAYED'], [strictAppInstance, 'NOT REPLAYED'], [coachingFallback, 'NOT REPLAYED'], [takeCrossesExpiry, 'NOT REPLAYED'], [atCapLease, 'NOT REPLAYED'], [atCapFirstCompletion, 'NOT REPLAYED'], [closedTabCheckpoint, 'NOT REPLAYED'], [canaryObserver, 'NOT REPLAYED'], [j6ReloadGrace, 'NOT REPLAYED'], [feedbackFenceOpenLock, 'NOT REPLAYED'], [runOwnedRecovery, 'NOT REPLAYED'], [runOwnedRecoveryRepin, 'NOT REPLAYED'], [runOwnedRecoveryRepinTyped, 'NOT REPLAYED'], [canaryRefresh, 'NOT REPLAYED'], [j1eRecovery, 'NOT REPLAYED'], [refusedSave, 'NOT REPLAYED'], [neverBilledActivation, 'NOT REPLAYED'], [deletionAdmission, 'NOT REPLAYED'], [goalSync, 'NOT REPLAYED'], [trialRetrySave, 'NOT REPLAYED'], [oneCoachingGeneration, 'NOT REPLAYED'], [coachingChargedDay, 'NOT REPLAYED'], [focusDecidedBy, 'NOT REPLAYED'], [transcriptPoints, 'NOT REPLAYED'], [feedbackReplyEmail, 'NOT REPLAYED'], [paidAccountDeletion, 'NOT REPLAYED'], [serviceOnlyGrants, 'NOT REPLAYED'], [finishedZeroFiller, 'NOT REPLAYED'], [coachingChargeOnce, 'NOT REPLAYED'], [onePaceMethod, 'NOT REPLAYED'], [removeSavedTranscript, 'NOT REPLAYED']]);
  assert.equal(plan.stages.at(-1).name, 'feedback-fence');
  assert.equal(plan.stages.at(-2).name, 'start-abandonment');
  assert.deepEqual(plan.stages.at(-1).versions, [...plan.stages.at(-2).versions, feedbackFence]);
  assert.deepEqual(plan.stages.at(-2).versions, buildMainU1ReplayPlan(rows, abandonmentProfile).stages.at(-1).versions);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(billing) && !stage.versions.includes(refund)));
  assert.ok(plan.stages.slice(0, -1).every(stage => !stage.versions.includes(feedbackFence)));
  assert.equal(plan.executed, false);
});

test('feedback-fence profile refuses changed installed or withheld bytes and unknown successors', () => {
  for (const version of [feedbackFence, abandonment, retirement, billing, refund]) {
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === version
      ? { ...row, sha256: '0'.repeat(64) } : row), feedbackFenceProfile), /digest changed/);
  }
  assert.throws(() => buildMainU1ReplayPlan([...rows, {
    name: '20261115120000_unknown.sql', version: '20261115120000', sha256: '0'.repeat(64),
  }], feedbackFenceProfile), /unreviewed migration/);
});

// #1863 payment wall (ledger 12) and #1835 practice privacy (ledger 13): each stages after its predecessor and is observed
// against the same release contract; the full-chain run retains the native catalog the pending T2 pins are taken from.
const paymentWallProfile = 'main-payment-wall-132';
const practicePrivacyProfile = 'main-practice-privacy-133';

test('payment-wall and practice-privacy T2 deltas name only existing ledger-11 objects the migrations alter', () => {
  const wall = readFileSync(new URL('20261114170000_payment_wall_product_access_1863.sql', directory), 'utf8');
  const privacy = readFileSync(new URL('20261117105700_practice_privacy_choices_1835.sql', directory), 'utf8');
  assert.deepEqual(Object.keys(PAYMENT_WALL_T2_CATALOG_DELTA).sort(),
    ['function:public.get_analytics_summary(uuid)', 'table:public.recording_start_abandonments']);
  assert.match(wall, /ALTER FUNCTION public\.get_analytics_summary\(p_user_id uuid\) RENAME TO get_analytics_summary__unguarded;/);
  assert.match(wall, /ALTER TABLE public\.recording_start_abandonments ADD CONSTRAINT recording_start_abandonments_outcome_check/);
  assert.deepEqual(Object.keys(PRACTICE_PRIVACY_T2_CATALOG_DELTA),
    ['function:public.persist_account_coaching_v1(uuid, boolean, uuid, uuid, jsonb, text, text, text, date, integer, integer)']);
  assert.match(privacy, /REVOKE EXECUTE ON FUNCTION public\.persist_account_coaching_v1\(uuid,boolean,uuid,uuid,jsonb,text,text,text,date,integer,integer\)\s+FROM PUBLIC, anon, authenticated, service_role;/);
});

test('the practice-privacy native proof restores the revoked legacy service_role grant as a rollback-only refusal control', () => {
  const driver = readFileSync(new URL('./account-closure-full-chain.mjs', import.meta.url), 'utf8');
  const observer = driver.slice(driver.indexOf('export function observePracticePrivacyReleaseCatalog'));
  assert.match(observer.slice(0, observer.indexOf('\n}\n')),
    /'GRANT EXECUTE ON FUNCTION public\.persist_account_coaching_v1\(uuid,boolean,uuid,uuid,jsonb,text,text,text,date,integer,integer\) TO service_role;'/);
  // Each control runs inside BEGIN ... ROLLBACK and must be refused before the restored catalog is re-verified.
  assert.ok(driver.includes('sql(`BEGIN; ${mutation}\\n${snapshot}\\nROLLBACK;`)'));
});

test('installed payment-wall profile replays the feedback fence then 20261114170000, withholding billing129, the refund and #1835', () => {
  assert.equal(parseMainProofArguments([`--profile=${paymentWallProfile}`]).profile, paymentWallProfile);
  const plan = buildMainU1ReplayPlan(rows, paymentWallProfile);
  assert.equal(plan.migrations, 132);
  assert.deepEqual(plan.withheld.map(row => [row.version, row.status]), [[billing, 'NOT REPLAYED'], [refund, 'NOT REPLAYED'],
    [practicePrivacy, 'NOT REPLAYED'], [repeatTip, 'NOT REPLAYED'], [saveJournalCleanup, 'NOT REPLAYED'], [coachingReadiness, 'NOT REPLAYED'], [coachingChecks, 'NOT REPLAYED'], [focusPartial, 'NOT REPLAYED'], [qualification, 'NOT REPLAYED'], [reviewEvidence, 'NOT REPLAYED'], [claudeProvider, 'NOT REPLAYED'], [terminalEmail, 'NOT REPLAYED'], [strictAppInstance, 'NOT REPLAYED'], [coachingFallback, 'NOT REPLAYED'], [takeCrossesExpiry, 'NOT REPLAYED'], [atCapLease, 'NOT REPLAYED'], [atCapFirstCompletion, 'NOT REPLAYED'], [closedTabCheckpoint, 'NOT REPLAYED'], [canaryObserver, 'NOT REPLAYED'], [j6ReloadGrace, 'NOT REPLAYED'], [feedbackFenceOpenLock, 'NOT REPLAYED'], [runOwnedRecovery, 'NOT REPLAYED'], [runOwnedRecoveryRepin, 'NOT REPLAYED'], [runOwnedRecoveryRepinTyped, 'NOT REPLAYED'], [canaryRefresh, 'NOT REPLAYED'], [j1eRecovery, 'NOT REPLAYED'], [refusedSave, 'NOT REPLAYED'], [neverBilledActivation, 'NOT REPLAYED'], [deletionAdmission, 'NOT REPLAYED'], [goalSync, 'NOT REPLAYED'], [trialRetrySave, 'NOT REPLAYED'], [oneCoachingGeneration, 'NOT REPLAYED'], [coachingChargedDay, 'NOT REPLAYED'], [focusDecidedBy, 'NOT REPLAYED'], [transcriptPoints, 'NOT REPLAYED'], [feedbackReplyEmail, 'NOT REPLAYED'], [paidAccountDeletion, 'NOT REPLAYED'], [serviceOnlyGrants, 'NOT REPLAYED'], [finishedZeroFiller, 'NOT REPLAYED'], [coachingChargeOnce, 'NOT REPLAYED'], [onePaceMethod, 'NOT REPLAYED'], [removeSavedTranscript, 'NOT REPLAYED']]);
  assert.deepEqual(plan.stages.slice(-3).map(stage => stage.name), ['start-abandonment', 'feedback-fence', 'payment-wall']);
  assert.deepEqual(plan.stages.at(-1).versions, [...plan.stages.at(-2).versions, paymentWall]);
  assert.deepEqual(plan.stages.at(-2).versions, buildMainU1ReplayPlan(rows, feedbackFenceProfile).stages.at(-1).versions);
  assert.ok(plan.stages.every(stage => ![billing, refund, practicePrivacy, saveJournalCleanup].some(v => stage.versions.includes(v))));
  assert.ok(plan.stages.slice(0, -1).every(stage => !stage.versions.includes(paymentWall)));
  assert.equal(plan.executed, false);
});

test('installed practice-privacy profile replays the payment wall then 20261117105700, withholding billing129 and the refund', () => {
  assert.equal(parseMainProofArguments([`--profile=${practicePrivacyProfile}`]).profile, practicePrivacyProfile);
  const plan = buildMainU1ReplayPlan(rows, practicePrivacyProfile);
  assert.equal(plan.migrations, 133);
  assert.deepEqual(plan.withheld.map(row => [row.version, row.status]), [[billing, 'NOT REPLAYED'], [refund, 'NOT REPLAYED'],
    [repeatTip, 'NOT REPLAYED'], [saveJournalCleanup, 'NOT REPLAYED'], [coachingReadiness, 'NOT REPLAYED'], [coachingChecks, 'NOT REPLAYED'], [focusPartial, 'NOT REPLAYED'], [qualification, 'NOT REPLAYED'], [reviewEvidence, 'NOT REPLAYED'], [claudeProvider, 'NOT REPLAYED'], [terminalEmail, 'NOT REPLAYED'], [strictAppInstance, 'NOT REPLAYED'], [coachingFallback, 'NOT REPLAYED'], [takeCrossesExpiry, 'NOT REPLAYED'], [atCapLease, 'NOT REPLAYED'], [atCapFirstCompletion, 'NOT REPLAYED'], [closedTabCheckpoint, 'NOT REPLAYED'], [canaryObserver, 'NOT REPLAYED'], [j6ReloadGrace, 'NOT REPLAYED'], [feedbackFenceOpenLock, 'NOT REPLAYED'], [runOwnedRecovery, 'NOT REPLAYED'], [runOwnedRecoveryRepin, 'NOT REPLAYED'], [runOwnedRecoveryRepinTyped, 'NOT REPLAYED'], [canaryRefresh, 'NOT REPLAYED'], [j1eRecovery, 'NOT REPLAYED'], [refusedSave, 'NOT REPLAYED'], [neverBilledActivation, 'NOT REPLAYED'], [deletionAdmission, 'NOT REPLAYED'], [goalSync, 'NOT REPLAYED'], [trialRetrySave, 'NOT REPLAYED'], [oneCoachingGeneration, 'NOT REPLAYED'], [coachingChargedDay, 'NOT REPLAYED'], [focusDecidedBy, 'NOT REPLAYED'], [transcriptPoints, 'NOT REPLAYED'], [feedbackReplyEmail, 'NOT REPLAYED'], [paidAccountDeletion, 'NOT REPLAYED'], [serviceOnlyGrants, 'NOT REPLAYED'], [finishedZeroFiller, 'NOT REPLAYED'], [coachingChargeOnce, 'NOT REPLAYED'], [onePaceMethod, 'NOT REPLAYED'], [removeSavedTranscript, 'NOT REPLAYED']]);
  assert.ok(plan.stages.every(stage => ![repeatTip, saveJournalCleanup].some(v => stage.versions.includes(v))));
  assert.deepEqual(plan.stages.slice(-3).map(stage => stage.name), ['feedback-fence', 'payment-wall', 'practice-privacy']);
  assert.deepEqual(plan.stages.at(-1).versions, [...plan.stages.at(-2).versions, practicePrivacy]);
  assert.deepEqual(plan.stages.at(-2).versions, buildMainU1ReplayPlan(rows, paymentWallProfile).stages.at(-1).versions);
  assert.ok(plan.stages.slice(0, -1).every(stage => !stage.versions.includes(practicePrivacy)));
  assert.equal(plan.executed, false);
});

test('payment-wall and practice-privacy profiles refuse changed installed or withheld bytes and unknown successors', () => {
  for (const [profile, versions] of [[paymentWallProfile, [paymentWall, feedbackFence, billing, refund, practicePrivacy, saveJournalCleanup]],
    [practicePrivacyProfile, [practicePrivacy, paymentWall, feedbackFence, billing, refund, saveJournalCleanup]]]) {
    for (const version of versions) {
      assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === version
        ? { ...row, sha256: '0'.repeat(64) } : row), profile), /digest changed/, `${profile} ${version}`);
    }
    assert.throws(() => buildMainU1ReplayPlan([...rows, {
      name: '20261118120000_unknown.sql', version: '20261118120000', sha256: '0'.repeat(64),
    }], profile), /unreviewed migration/);
  }
});

// #1827 outcome 4 D2 (ledger 14): stages after practice privacy; its objects are outside the T2 inventory (empty delta).
const repeatTipProfile = 'main-repeat-tip-134';

test('installed repeat-tip profile replays practice privacy then 20261119120000, withholding billing129 and the refund', () => {
  assert.equal(parseMainProofArguments([`--profile=${repeatTipProfile}`]).profile, repeatTipProfile);
  const plan = buildMainU1ReplayPlan(rows, repeatTipProfile);
  assert.equal(plan.migrations, 134);
  assert.deepEqual(plan.withheld.map(row => [row.version, row.status]), [[billing, 'NOT REPLAYED'], [refund, 'NOT REPLAYED'],
    [saveJournalCleanup, 'NOT REPLAYED'], [coachingReadiness, 'NOT REPLAYED'], [coachingChecks, 'NOT REPLAYED'], [focusPartial, 'NOT REPLAYED'], [qualification, 'NOT REPLAYED'], [reviewEvidence, 'NOT REPLAYED'], [claudeProvider, 'NOT REPLAYED'], [terminalEmail, 'NOT REPLAYED'], [strictAppInstance, 'NOT REPLAYED'], [coachingFallback, 'NOT REPLAYED'], [takeCrossesExpiry, 'NOT REPLAYED'], [atCapLease, 'NOT REPLAYED'], [atCapFirstCompletion, 'NOT REPLAYED'], [closedTabCheckpoint, 'NOT REPLAYED'], [canaryObserver, 'NOT REPLAYED'], [j6ReloadGrace, 'NOT REPLAYED'], [feedbackFenceOpenLock, 'NOT REPLAYED'], [runOwnedRecovery, 'NOT REPLAYED'], [runOwnedRecoveryRepin, 'NOT REPLAYED'], [runOwnedRecoveryRepinTyped, 'NOT REPLAYED'], [canaryRefresh, 'NOT REPLAYED'], [j1eRecovery, 'NOT REPLAYED'], [refusedSave, 'NOT REPLAYED'], [neverBilledActivation, 'NOT REPLAYED'], [deletionAdmission, 'NOT REPLAYED'], [goalSync, 'NOT REPLAYED'], [trialRetrySave, 'NOT REPLAYED'], [oneCoachingGeneration, 'NOT REPLAYED'], [coachingChargedDay, 'NOT REPLAYED'], [focusDecidedBy, 'NOT REPLAYED'], [transcriptPoints, 'NOT REPLAYED'], [feedbackReplyEmail, 'NOT REPLAYED'], [paidAccountDeletion, 'NOT REPLAYED'], [serviceOnlyGrants, 'NOT REPLAYED'], [finishedZeroFiller, 'NOT REPLAYED'], [coachingChargeOnce, 'NOT REPLAYED'], [onePaceMethod, 'NOT REPLAYED'], [removeSavedTranscript, 'NOT REPLAYED']]);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(saveJournalCleanup)));
  assert.deepEqual(plan.stages.slice(-3).map(stage => stage.name), ['payment-wall', 'practice-privacy', 'repeat-tip']);
  assert.deepEqual(plan.stages.at(-1).versions, [...plan.stages.at(-2).versions, repeatTip]);
  assert.deepEqual(plan.stages.at(-2).versions, buildMainU1ReplayPlan(rows, practicePrivacyProfile).stages.at(-1).versions);
  assert.ok(plan.stages.slice(0, -1).every(stage => !stage.versions.includes(repeatTip)));
  assert.equal(plan.executed, false);
});

test('repeat-tip profile refuses changed installed or withheld bytes and unknown successors', () => {
  for (const version of [repeatTip, practicePrivacy, paymentWall, billing, refund, saveJournalCleanup]) {
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === version
      ? { ...row, sha256: '0'.repeat(64) } : row), repeatTipProfile), /digest changed/, version);
  }
  assert.throws(() => buildMainU1ReplayPlan([...rows, {
    name: '20261120120000_unknown.sql', version: '20261120120000', sha256: '0'.repeat(64),
  }], repeatTipProfile), /unreviewed migration/);
});

test('completion-settlement rehearsal replays the save-journal plan and keeps 129 out of the version-sorted stages', () => {
  // 129 is applied by the proof's own exact step AFTER these stages (--include-all), as Production will receive it.
  const profile = 'main-completion-settlement-136';
  const saveJournal = buildMainU1ReplayPlan(rows, 'main-save-journal-cleanup-135');
  const plan = buildMainU1ReplayPlan(rows, profile);
  assert.equal(parseMainProofArguments([`--profile=${profile}`]).profile, profile);
  assert.deepEqual(plan.stages, saveJournal.stages);
  assert.equal(plan.migrations, saveJournal.migrations);
  assert.deepEqual(plan.withheld.map(row => row.version), [billing, refund, coachingReadiness, coachingChecks, focusPartial, qualification, reviewEvidence, claudeProvider, terminalEmail, strictAppInstance, coachingFallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion, closedTabCheckpoint, canaryObserver, j6ReloadGrace, feedbackFenceOpenLock, runOwnedRecovery, runOwnedRecoveryRepin, runOwnedRecoveryRepinTyped, canaryRefresh, j1eRecovery, refusedSave, neverBilledActivation, deletionAdmission, goalSync, trialRetrySave, oneCoachingGeneration, coachingChargedDay, focusDecidedBy, transcriptPoints, feedbackReplyEmail, paidAccountDeletion, serviceOnlyGrants, finishedZeroFiller, coachingChargeOnce, onePaceMethod, removeSavedTranscript]);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(billing)), '129 is never a version-sorted plan stage');
});

test('save-journal release stage appends exactly the reviewed cleanup to the repeat-tip ledger', () => {
  const profile = 'main-save-journal-cleanup-135';
  const before = buildMainU1ReplayPlan(rows, repeatTipProfile).stages.at(-1).versions;
  const plan = buildMainU1ReplayPlan(rows, profile);
  assert.equal(parseMainProofArguments([`--profile=${profile}`]).profile, profile);
  assert.equal(plan.migrations, 135);
  assert.deepEqual(plan.stages.at(-2).versions, before);
  assert.deepEqual(plan.stages.at(-1), { name: 'save-journal-cleanup', versions: [...before, saveJournalCleanup] });
  assert.deepEqual(plan.withheld.map(row => row.version), [billing, refund, coachingReadiness, coachingChecks, focusPartial, qualification, reviewEvidence, claudeProvider, terminalEmail, strictAppInstance, coachingFallback, takeCrossesExpiry, atCapLease, atCapFirstCompletion, closedTabCheckpoint, canaryObserver, j6ReloadGrace, feedbackFenceOpenLock, runOwnedRecovery, runOwnedRecoveryRepin, runOwnedRecoveryRepinTyped, canaryRefresh, j1eRecovery, refusedSave, neverBilledActivation, deletionAdmission, goalSync, trialRetrySave, oneCoachingGeneration, coachingChargedDay, focusDecidedBy, transcriptPoints, feedbackReplyEmail, paidAccountDeletion, serviceOnlyGrants, finishedZeroFiller, coachingChargeOnce, onePaceMethod, removeSavedTranscript]);
  assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === saveJournalCleanup
    ? { ...row, sha256: '0'.repeat(64) } : row), profile), /digest changed/);
});

const takeCrossesExpiryProfile = 'main-take-crosses-expiry-138';

test('#1900 release stage appends exactly 20261205030000 to the save-journal ledger, and no other profile replays it', () => {
  // The full-chain pin and the exact-apply allowlist pin are the same bytes.
  assert.deepEqual([TAKE_CROSSES_EXPIRY_MIGRATION.version, TAKE_CROSSES_EXPIRY_MIGRATION.sha256],
    [TAKE_CROSSES_EXPIRY_GATE_PIN.version, TAKE_CROSSES_EXPIRY_GATE_PIN.sha256]);
  assert.equal(TAKE_CROSSES_EXPIRY_MIGRATION.name, TAKE_CROSSES_EXPIRY_GATE_PIN.file);
  const saveJournal = buildMainU1ReplayPlan(rows, 'main-save-journal-cleanup-135');
  const plan = buildMainU1ReplayPlan(rows, takeCrossesExpiryProfile);
  assert.equal(parseMainProofArguments([`--profile=${takeCrossesExpiryProfile}`]).profile, takeCrossesExpiryProfile);
  assert.equal(plan.migrations, 136);
  assert.deepEqual(plan.stages.slice(0, -1), saveJournal.stages);
  assert.deepEqual(plan.stages.at(-1), { name: 'take-crosses-expiry', versions: [...saveJournal.stages.at(-1).versions, takeCrossesExpiry] });
  assert.deepEqual(plan.withheld.map(row => row.version), [billing, refund, coachingReadiness, coachingChecks, focusPartial, qualification, reviewEvidence, claudeProvider, terminalEmail, strictAppInstance, coachingFallback, atCapLease, atCapFirstCompletion, closedTabCheckpoint, canaryObserver, j6ReloadGrace, feedbackFenceOpenLock, runOwnedRecovery, runOwnedRecoveryRepin, runOwnedRecoveryRepinTyped, canaryRefresh, j1eRecovery, refusedSave, neverBilledActivation, deletionAdmission, goalSync, trialRetrySave, oneCoachingGeneration, coachingChargedDay, focusDecidedBy, transcriptPoints, feedbackReplyEmail, paidAccountDeletion, serviceOnlyGrants, finishedZeroFiller, coachingChargeOnce, onePaceMethod, removeSavedTranscript]);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(billing) && !stage.versions.includes(qualification)));
  for (const other of [profile, abandonmentProfile, feedbackFenceProfile, paymentWallProfile, practicePrivacyProfile, repeatTipProfile,
    'main-save-journal-cleanup-135', 'main-completion-settlement-136', 'main-completion-qualification-137', 'main-completion-billing-129']) {
    const historical = buildMainU1ReplayPlan(rows, other);
    assert.ok(historical.withheld.some(row => row.version === takeCrossesExpiry), other);
    assert.ok(historical.stages.every(stage => !stage.versions.includes(takeCrossesExpiry)), other);
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === takeCrossesExpiry
      ? { ...row, sha256: '0'.repeat(64) } : row), other), /withheld migration digest changed/, other);
  }
  assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === takeCrossesExpiry
    ? { ...row, sha256: '0'.repeat(64) } : row), takeCrossesExpiryProfile), /reviewed migration digest changed/);
  assert.throws(() => buildMainU1ReplayPlan(rows.filter(row => row.version !== takeCrossesExpiry), takeCrossesExpiryProfile),
    /reviewed migration missing/);
});

test('#1900 native stage runs the exact pre/post verifier and the T2 release verifier after the save-journal cleanup', () => {
  const driver = readFileSync(new URL('./account-closure-full-chain.mjs', import.meta.url), 'utf8');
  const saveJournal = driver.indexOf('if(saveJournalT2) {');
  const stage = driver.indexOf('if(takeCrossesExpiryT2) {');
  const settlement = driver.indexOf('if(settlementT2) {');
  assert.ok(saveJournal > 0 && stage > saveJournal && settlement > stage);
  const block = driver.slice(stage, settlement);
  for (const token of ["takeCrossesExpiryContract(sourceRoot,'before',version)", "takeCrossesExpiryContract(sourceRoot,'after',version)",
    'assertTakeCrossesExpirySnapshot(afterContract,afterSnapshot,beforeSnapshot)',
    "from: 'post-1906-save-journal-cleanup', to: 'post-1906-save-journal-cleanup'", "cli(['migration','up','--local'])",
    "plan.stages.find(row=>row.name==='take-crosses-expiry').versions", 'TAKE_CROSSES_EXPIRY_CATALOG_DELTA',
    'access-helper-authenticated-execute', 'admission-helper-extra-overload', 'complete-session-search-path',
    /helper executable by an API role/.source, /replaced function ACL changed/.source, /another overload changed/.source,
    'take-crosses-expiry negative controls did not restore', 'TAKE CROSSES TRIAL EXPIRY FULL-CHAIN CATALOG PASSED']) {
    assert.ok(block.includes(token), token);
  }
  assert.ok(driver.includes("if(!takeCrossesExpiryT2) assert.equal(sql(`SELECT NOT EXISTS("), 'withheld helpers must be checked absent');
});

const atCapLeaseProfile = 'main-at-cap-lease-139';

test('#2079 release stage appends exactly 20261205160000 to the #1900 ledger, and no other profile replays it', () => {
  // The full-chain pin and the exact-apply allowlist pin are the same bytes.
  assert.deepEqual([AT_CAP_LEASE_MIGRATION.version, AT_CAP_LEASE_MIGRATION.sha256],
    [AT_CAP_LEASE_GATE_PIN.version, AT_CAP_LEASE_GATE_PIN.sha256]);
  assert.equal(AT_CAP_LEASE_MIGRATION.name, AT_CAP_LEASE_GATE_PIN.file);
  const take = buildMainU1ReplayPlan(rows, takeCrossesExpiryProfile);
  const plan = buildMainU1ReplayPlan(rows, atCapLeaseProfile);
  assert.equal(parseMainProofArguments([`--profile=${atCapLeaseProfile}`]).profile, atCapLeaseProfile);
  assert.equal(plan.migrations, take.migrations + 1);
  assert.deepEqual(plan.stages.slice(0, -1), take.stages);
  assert.deepEqual(plan.stages.at(-1), { name: 'at-cap-lease', versions: [...take.stages.at(-1).versions, atCapLease] });
  assert.deepEqual(plan.withheld.map(row => row.version), [billing, refund, coachingReadiness, coachingChecks, focusPartial, qualification, reviewEvidence, claudeProvider, terminalEmail, strictAppInstance, coachingFallback, atCapFirstCompletion, closedTabCheckpoint, canaryObserver, j6ReloadGrace, feedbackFenceOpenLock, runOwnedRecovery, runOwnedRecoveryRepin, runOwnedRecoveryRepinTyped, canaryRefresh, j1eRecovery, refusedSave, neverBilledActivation, deletionAdmission, goalSync, trialRetrySave, oneCoachingGeneration, coachingChargedDay, focusDecidedBy, transcriptPoints, feedbackReplyEmail, paidAccountDeletion, serviceOnlyGrants, finishedZeroFiller, coachingChargeOnce, onePaceMethod, removeSavedTranscript]);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(billing) && !stage.versions.includes(qualification)));
  for (const other of [profile, abandonmentProfile, feedbackFenceProfile, paymentWallProfile, practicePrivacyProfile, repeatTipProfile,
    'main-save-journal-cleanup-135', 'main-completion-settlement-136', 'main-completion-qualification-137', 'main-completion-billing-129',
    takeCrossesExpiryProfile]) {
    const historical = buildMainU1ReplayPlan(rows, other);
    assert.ok(historical.withheld.some(row => row.version === atCapLease), other);
    assert.ok(historical.stages.every(stage => !stage.versions.includes(atCapLease)), other);
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === atCapLease
      ? { ...row, sha256: '0'.repeat(64) } : row), other), /withheld migration digest changed/, other);
  }
  assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === atCapLease
    ? { ...row, sha256: '0'.repeat(64) } : row), atCapLeaseProfile), /reviewed migration digest changed/);
  assert.throws(() => buildMainU1ReplayPlan(rows.filter(row => row.version !== atCapLease), atCapLeaseProfile),
    /reviewed migration missing/);
  // #2079 replaces #1900's function, so it never replays without #1900 under it.
  assert.throws(() => buildMainU1ReplayPlan(rows.filter(row => row.version !== takeCrossesExpiry), atCapLeaseProfile),
    /reviewed migration missing/);
});

test('#2079 native stage runs the exact pre/post verifier and the T2 release verifier after #1900', () => {
  const driver = readFileSync(new URL('./account-closure-full-chain.mjs', import.meta.url), 'utf8');
  const take = driver.indexOf('if(takeCrossesExpiryT2) {');
  const stage = driver.indexOf('if(atCapLeaseT2) {');
  const settlement = driver.indexOf('if(settlementT2) {');
  assert.ok(take > 0 && stage > take && settlement > stage);
  const block = driver.slice(stage, settlement);
  for (const token of ["atCapLeaseContract(sourceRoot,'before',version)", "atCapLeaseContract(sourceRoot,'after',version)",
    'assertAtCapLeaseSnapshot(afterContract,afterSnapshot,beforeSnapshot)',
    "from: 'post-1906-save-journal-cleanup', to: 'post-1906-save-journal-cleanup'", "cli(['migration','up','--local'])",
    "plan.stages.find(row=>row.name==='at-cap-lease').versions", 'AT_CAP_LEASE_CATALOG_DELTA',
    'create-session-search-path', 'create-session-acl-changed', 'create-session-extra-overload',
    'lease-trigger-search-path', 'take-helper-search-path', 'kept-start-column-dropped', 'save-obligations-api-read',
    /content-free retention pins do not hold/.source, /replaced function ACL changed/.source, /another overload changed/.source,
    /function catalog differs from the #2079 source/.source, /kept lease start column missing or mistyped/.source,
    /save obligations open to an API role/.source,
    'at-cap-lease negative controls did not restore', 'AT-CAP SAVE KEEPS TAKE LEASE FULL-CHAIN CATALOG PASSED']) {
    assert.ok(block.includes(token), token);
  }
  assert.ok(driver.includes('if(!atCapLeaseT2) assert.equal(sql(`SELECT NOT EXISTS('), 'withheld body must be checked absent');
});

const atCapFirstCompletionProfile = 'main-at-cap-first-completion-140';

test('#2090 release stage appends exactly 20261207140000 to the #2079 ledger, and no other profile replays it', () => {
  // The full-chain pin and the exact-apply allowlist pin are the same bytes.
  assert.deepEqual([AT_CAP_FIRST_COMPLETION_MIGRATION.version, AT_CAP_FIRST_COMPLETION_MIGRATION.sha256],
    [AT_CAP_FIRST_COMPLETION_GATE_PIN.version, AT_CAP_FIRST_COMPLETION_GATE_PIN.sha256]);
  assert.equal(AT_CAP_FIRST_COMPLETION_MIGRATION.name, AT_CAP_FIRST_COMPLETION_GATE_PIN.file);
  const lease = buildMainU1ReplayPlan(rows, atCapLeaseProfile);
  const plan = buildMainU1ReplayPlan(rows, atCapFirstCompletionProfile);
  assert.equal(parseMainProofArguments([`--profile=${atCapFirstCompletionProfile}`]).profile, atCapFirstCompletionProfile);
  assert.equal(plan.migrations, lease.migrations + 1);
  assert.deepEqual(plan.stages.slice(0, -1), lease.stages);
  assert.deepEqual(plan.stages.at(-1), { name: 'at-cap-first-completion', versions: [...lease.stages.at(-1).versions, atCapFirstCompletion] });
  assert.deepEqual(plan.withheld.map(row => row.version), [billing, refund, coachingReadiness, coachingChecks, focusPartial, qualification, reviewEvidence, claudeProvider, terminalEmail, strictAppInstance, coachingFallback, closedTabCheckpoint, canaryObserver, j6ReloadGrace, feedbackFenceOpenLock, runOwnedRecovery, runOwnedRecoveryRepin, runOwnedRecoveryRepinTyped, canaryRefresh, j1eRecovery, refusedSave, neverBilledActivation, deletionAdmission, goalSync, trialRetrySave, oneCoachingGeneration, coachingChargedDay, focusDecidedBy, transcriptPoints, feedbackReplyEmail, paidAccountDeletion, serviceOnlyGrants, finishedZeroFiller, coachingChargeOnce, onePaceMethod, removeSavedTranscript]);
  assert.ok(plan.stages.every(stage => !stage.versions.includes(billing) && !stage.versions.includes(qualification)));
  for (const other of [profile, abandonmentProfile, feedbackFenceProfile, paymentWallProfile, practicePrivacyProfile, repeatTipProfile,
    'main-save-journal-cleanup-135', 'main-completion-settlement-136', 'main-completion-qualification-137', 'main-completion-billing-129',
    takeCrossesExpiryProfile, atCapLeaseProfile]) {
    const historical = buildMainU1ReplayPlan(rows, other);
    assert.ok(historical.withheld.some(row => row.version === atCapFirstCompletion), other);
    assert.ok(historical.stages.every(stage => !stage.versions.includes(atCapFirstCompletion)), other);
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === atCapFirstCompletion
      ? { ...row, sha256: '0'.repeat(64) } : row), other), /withheld migration digest changed/, other);
  }
  assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === atCapFirstCompletion
    ? { ...row, sha256: '0'.repeat(64) } : row), atCapFirstCompletionProfile), /reviewed migration digest changed/);
  assert.throws(() => buildMainU1ReplayPlan(rows.filter(row => row.version !== atCapFirstCompletion), atCapFirstCompletionProfile),
    /reviewed migration missing/);
  // #2090 replaces #1900's complete_session_v2 and follows #2079 in the exact gate, so it never replays without either under it.
  for (const version of [takeCrossesExpiry, atCapLease]) {
    assert.throws(() => buildMainU1ReplayPlan(rows.filter(row => row.version !== version), atCapFirstCompletionProfile),
      /reviewed migration missing/, version);
  }
});

test('#2090 native stage runs the exact pre/post verifier and the T2 release verifier after #2079', () => {
  const driver = readFileSync(new URL('./account-closure-full-chain.mjs', import.meta.url), 'utf8');
  const lease = driver.indexOf('if(atCapLeaseT2) {');
  const stage = driver.indexOf('if(atCapFirstCompletionT2) {');
  const settlement = driver.indexOf('if(settlementT2) {');
  assert.ok(lease > 0 && stage > lease && settlement > stage);
  const block = driver.slice(stage, settlement);
  for (const token of ["atCapFirstCompletionContract(sourceRoot,'before',version)", "atCapFirstCompletionContract(sourceRoot,'after',version)",
    'assertAtCapFirstCompletionSnapshot(afterContract,afterSnapshot,beforeSnapshot)',
    "from: 'post-1906-save-journal-cleanup', to: 'post-1906-save-journal-cleanup'", "cli(['migration','up','--local'])",
    "plan.stages.find(row=>row.name==='at-cap-first-completion').versions", 'AT_CAP_FIRST_COMPLETION_CATALOG_DELTA',
    'complete-session-search-path', 'complete-session-acl-changed', 'complete-session-extra-overload',
    /content-free retention pins do not hold/.source, /replaced function ACL changed/.source, /another overload changed/.source,
    'at-cap-first-completion negative controls did not restore', 'AT-CAP FIRST COMPLETION FULL-CHAIN CATALOG PASSED']) {
    assert.ok(block.includes(token), token);
  }
  assert.ok(driver.includes('if(!atCapFirstCompletionT2) assert.equal(sql(`SELECT NOT EXISTS('), 'withheld body must be checked absent');
});

test('the J5.c closed-tab checkpoint migration is pinned repository inventory that no profile replays', () => {
  const profiles = [profile, 'main-save-journal-cleanup-135', 'main-completion-settlement-136', 'main-completion-qualification-137',
    'main-completion-billing-129', 'main-take-crosses-expiry-138', 'main-at-cap-lease-139', 'main-at-cap-first-completion-140'];
  for (const other of profiles) {
    const plan = buildMainU1ReplayPlan(rows, other);
    assert.ok(plan.withheld.some(row => row.version === closedTabCheckpoint && row.status === 'NOT REPLAYED'), other);
    assert.ok(plan.stages.every(stage => !stage.versions.includes(closedTabCheckpoint)), other);
    assert.throws(() => buildMainU1ReplayPlan(rows.map(row => row.version === closedTabCheckpoint
      ? { ...row, sha256: '0'.repeat(64) } : row), other), /withheld migration digest changed/, other);
  }
});
