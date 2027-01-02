import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const hash = value => createHash('sha256').update(value).digest('hex');
export const HELPER_CONTRACTS = Object.freeze([{
  helperFile: 'tests/evidence/normalization/officialNormalizer.ts',
  testFile: 'tests/evidence/normalization/__tests__/officialNormalizer.goldens.test.ts',
  callables: ['normalizeOfficialCore', 'normalizeOfficialTrackA', 'normalizeOfficialTrackB'],
},{
  // Run 47418828925: the Stripe teardown's own time budget, forced through a real Playwright timeout by its own test.
  helperFile:'tests/billing/user-journey/teardownBudget.ts', testFile:'tests/billing/user-journey/teardownBudget.test.ts',
  callables:['onceOnly','stripeTeardownFixture','withStripeTeardown'],
}, {
  helperFile: 'frontend/tests/test-utils/practicePrivacy.ts',
  testFile: 'tests/unit/practicePrivacyFixture1835.test.ts',
  callables: ['grantPracticePrivacy'],
}, {
  helperFile: 'tests/e2e/helpers.ts',
  testFile: 'tests/unit/practicePrivacyE2EFixtures1835.test.ts',
  callables: ['programmaticLoginWithRoutes'],
}, {
  helperFile: 'tests/e2e/helpers/setupE2EManifest.ts',
  testFile: 'tests/unit/practicePrivacyE2EFixtures1835.test.ts',
  callables: ['setupE2EManifest'],
}, {
  // J1.b: qualify actual request observation and take-bound feedback assembly, not live acceptance.
  helperFile: 'tests/live/helpers/coachingGenerationTap.ts',
  testFile: 'tests/unit/coachingGenerationTapSettle1474.test.ts',
  callables: ['CoachingGenerationTap#attach', 'CoachingGenerationTap#settle'],
}, {
  helperFile: 'tests/live/helpers/coachingFeedbackAdapter.ts',
  testFile: 'tests/unit/coachingFeedbackAdapter1258.test.ts',
  callables: ['feedbackDiagnosticChainRow'],
}, {
  // The support-correlation rules, incl. the two consent refusals, through the adapter test that feeds them real response shapes.
  helperFile: 'tests/live/helpers/feedbackDiagnosticContract.ts',
  testFile: 'tests/unit/coachingFeedbackAdapter1258.test.ts',
  callables: ['validateFeedbackDiagnostics'],
}, {
  helperFile: 'tests/live/helpers/rwtMarkerObserver.ts',
  testFile: 'tests/unit/rwtMarkerObserver1593.test.ts',
  callables: ['armMarkerObserverInPage', 'freezeMarkerObserverInPage', 'classifyMarkerTiming'],
}, {
  helperFile:'tests/canary/canaryStopSaveOracle.ts', testFile:'tests/unit/canaryStopSaveOracle.test.ts',
  callables:['startOwnerId','isOwnedStopSettledInPage','responseMatchesTake','verifySavedReadback','collectCanaryStopSave'],
}, {
  helperFile:'tests/e2e/canaryLanding.ts', testFile:'tests/e2e/__tests__/canaryLanding.test.ts',
  callables:['isProgressRoutePathname','isExpectedAuthLanding'],
}, {
  helperFile:'tests/live/helpers/rwtJourney.ts', testFile:'tests/unit/progressReaderUrlPredicates.test.ts',
  callables:['analyticsThroughActions','backFromProgressRestoresSession'],
}, {
  // J1.a (Sam on run 45014809858): the new account's 30-day trial, through its own unit consumer.
  helperFile:'tests/live/helpers/rwtTrialGrant.ts', testFile:'tests/unit/rwtTrialGrant.test.ts',
  callables:['trialGrantVerdict','trialGrantRow'],
}, {
  // J1 option B (Sam, 21 Nov): the save-minimum hold and its atomic Stop, through its own unit consumer.
  helperFile:'tests/live/helpers/rwtSaveHold.ts', testFile:'tests/unit/rwtSaveHold.test.ts',
  callables:['saveHoldVerdict','stopClickVerdict','holdThenStopWith','pageSaveHoldDeps','holdThenStop'],
}, {
  helperFile:'tests/live/helpers/rwtOracles.ts', testFile:'tests/unit/rwtReadbackBindingReasons1258.test.ts',
  callables:['bindReadbackJourneys'],
}, {
  helperFile:'tests/live/helpers/rwtStepDiagnostics.ts', testFile:'tests/unit/rwtStepDiagnostics1258.test.ts',
  callables:['routeClass'],
}, {
  // AHT-01 / #1812 Gate 3 budget: the interrupted-run recovery helper (its age floor is now coupled to the job limit).
  helperFile:'tests/live/helpers/rwtInterruptedRunRecovery.ts', testFile:'tests/unit/rwtInterruptedRunRecovery1258.test.ts',
  callables:['recoveryDeleteAck','deletionDomain','runOwnedDomain','ownedPrefixOf','selectInterruptedRunAccounts','recoveryAuthority',
    'listAuthUsersBounded','recoverInterruptedRuns','recoveryReportLine'],
}, {
  // Nightly take witness, the test's side: the parent-reserved address and the bounded handoff before the owned cleanup.
  helperFile:'tests/live/helpers/rwtParentWitness.ts', testFile:'tests/unit/rwtParentWitness.test.ts',
  callables:['awaitParentTakeWitness','parentReservedEmail'],
}, {
  // The run-owned disposable account a scenario starts from: holds before any write, and signs up the parent's reserved address.
  helperFile:'tests/live/helpers/rwtDisposableAccount.ts', testFile:'tests/unit/rwtDisposableAccount.test.ts',
  callables:['prepareRunOwnedAccount'],
}, {
  // Single-target nightly leg recovery: one pinned account, deleted only through the fail-closed cleanup and read back.
  helperFile:'tests/live/helpers/rwtNightlyLegRecovery.ts', testFile:'tests/unit/rwtNightlyLegRecovery.test.ts',
  callables:['nightlyLegBinding','legAccountPrefix','legAgeFloorMs','selectNightlyLegTarget','recoverNightlyLeg','legRecoveryReportLine',
    'legRecoveryVerdict','legCredentialVerdict','readNightlyClaim'],
}, {
  // Read-only run-wide nightly inventory of the pinned occurrence: counts only, three outcomes, nothing written or deleted.
  helperFile:'tests/live/helpers/rwtNightlyRunInventory.ts', testFile:'tests/unit/rwtNightlyRunInventory.test.ts',
  callables:['countRunAccounts','runInventoryStatus','inventoryNightlyRun','readRunInventoryClaim','runInventoryCredentialVerdict',
    'runInventoryVerdict','runInventoryReportLine','runInventoryTokenVerdict','spendRunKey'],
}, {
  // R8 (#2172): what may leave the browser during a Private take, and the recorder that judges it, through its own unit consumer.
  helperFile:'tests/live/helpers/privateEgressProof.ts', testFile:'frontend/src/services/__tests__/privacyNetworkBoundary.r8.test.ts',
  callables:['judgeRequest','reportOf','publicKeysIn','analyticsKeysIn','errorKeysIn','signInOf','webTransportsIn','requiredStages',
    'EgressRecorder#start','EgressRecorder#settle'],
}, {
  // The session surface's one list of mic controls, through the component test that renders each state.
  helperFile:'tests/helpers/micControls.ts', testFile:'frontend/src/components/session/__tests__/MicCard.renderedState.test.tsx',
  callables:['micControlFor'],
}, {
  helperFile:'tests/live/helpers/rwtFillerReference.ts', testFile:'tests/unit/rwtFillerReference1258.test.ts',
  callables:['fillerAnnotationsOf','referenceKeyFor','referenceCount','alignFillers','corpusWordVerdict',
    'corpusVerdicts','corpusRows','hesitationTotals','integrityVerdict','crossCheckCounts'],
}, {
  helperFile:'tests/live/helpers/returningSignInAttempt.ts', testFile:'tests/unit/returningSignInAttempt1495.test.ts',
  callables:['wireErrorCode','classifyTokenResponse','pageAttemptEvents','armPasswordSignInObserver','returningSignInVerdict',
    'deepLinkLanding','deepLinkReturnVerdict','runDeepLinkReturn'],
}, {
  helperFile:'tests/live/helpers/repeatMetricWording.ts', testFile:'tests/unit/repeatMetricWording1548.test.ts',
  callables:['normalizeLine','validRecommendation','expectedTargetLine','expectedOutcomeLine','pressLinkage','repeatMetricPrerequisites','repeatMetricWordingVerdict'],
}, {
  helperFile:'tests/db/helpers/completionEnv.ts', testFile:'tests/db/atomic-completion-retention.integration.test.ts',
  callables:['MIG','sid','buildCompletionDb','db0','closeCompletionDbs','actingAs','newSession','complete','transcriptBearingCount','row'],
}, {
  helperFile:'tests/helpers/exactMigrationWiringCases.ts', testFile:'tests/unit/progressEvaluationMigrationWiring1471.test.js',
  callables:['assertMigrationBytePin','assertStagedMigrationOrder','assertTargetOnlyDryRunCases'],
}, {
  helperFile:'tests/db/c1CatalogStages.js', testFile:'tests/unit/exactMigrationGate.test.js',
  callables:['proveC1CatalogStages'],
}, {
  helperFile:'tests/live/helpers/rwtRecoveryCapture.ts',testFile:'tests/unit/rwtRecoveryCapture1593.test.ts',
  callables:['SessionCreateBinding#onRequest','SessionCreateBinding#binding','SessionCreateBinding#readBinding',
    'SessionCreateBinding#detach','recoveryFenceRow'],
}, {
  helperFile:'tests/live/helpers/rwtRecoveryFence1593.ts',testFile:'tests/unit/rwtRecoveryCapture1593.test.ts',
  callables:['timingIndependentContradiction','recoveryFence1593Verdict'],
}, {
  helperFile:'tests/live/helpers/rwtDocumentIdentity.ts',testFile:'tests/unit/rwtWatchdog1593.test.ts',
  callables:['trackDocuments','documentTrackerOf'],
}, {
  helperFile:'tests/billing/user-journey/contract.ts',testFile:'tests/billing/user-journey/contract.test.ts',
  callables:['requireFact','assertTrialCheckoutRefused','safeFailureReason','receipt','assertTestPrice','assertInvoice',
    'isCorrelatedDelivery','assertSandboxConfiguration','historySeedFailure','retentionActive','retentionActivationFailure',
    'retentionRowsFailure','retentionViewFailure','portalClickBlocker'],
}, {
  // Disposable Stripe TEST checkout: exact invoice attribution and ownership-fenced cleanup, no live provider execution.
  helperFile:'tests/live/helpers/softLaunchTestPayment.ts',testFile:'tests/unit/softLaunchTestPayment.test.ts',
  callables:['resolveSoftLaunchTestPayment','cancelSoftLaunchTestSubscription','readSoftLaunchTestCheckoutSubscription'],
}, {
  // Run 44203911253: the hosted-Checkout email step the conversion journey calls (browser counterpart: tests/e2e spec).
  helperFile:'tests/billing/user-journey/hostedEmail.ts',testFile:'tests/billing/user-journey/hostedEmail.test.ts',
  callables:['fillHostedEmail'],
}, {
  // J9.b restore_access: the walled-then-restored history, the single $10 test-mode charge and the portal plan checks (visible text only).
  helperFile:'tests/billing/user-journey/restoreAccess.ts',testFile:'tests/billing/user-journey/restoreAccess.test.ts',
  callables:['assertTakeReadable','assertHistoryWalled','assertHistoryRestored','assertSingleCharge','portalShowsPlan','portalPlanMiss','visiblePlanChains'],
}, {
  // J5.c's isolated checks: the keep-boundary and charge statements on the real migration chain, and the receipt. The browser
  // cases run only in the protected local-stack workflow.
  helperFile:'tests/billing/user-journey/closedTabRetention.ts',testFile:'tests/db/closed-tab-take-checkpoint-j5c.integration.test.ts',
  callables:['keepBoundarySql','keepBoundaryOf','chargeSql','retentionReceipt'],
}, {
  // #2051 rehearsals (webhook_redelivery, enrollment_stop): the stripe listen / webhook log reads, the ledger, subscription and
  // refusal checks and the payments-switch failure names. The browser legs run only in the protected local-stack workflow.
  helperFile:'tests/billing/user-journey/rollbackRehearsal.ts',testFile:'tests/billing/user-journey/rollbackRehearsal.test.ts',
  callables:['listenAnswers','webhookSkips','assertFirstDeliveryOnly','redeliveryAnswered','assertLedgerUnchanged',
    'assertOneSubscription','assertPaymentsDisabled','switchFailure'],
}, {helperFile:"tests/billing/user-journey/paidValueLoop.ts",testFile:"tests/billing/user-journey/paidValueLoop.test.ts",callables:["paidValueLoopReceipt", "assertSavedTake", "assertEligibleEvaluation", "savedCoaching", "coachingShownAsSaved", "assertRecommendation", "comparisonExpectation", "assertComparisonShown"]}, {helperFile:"tests/billing/user-journey/localStackResources.mjs",testFile:"tests/billing/user-journey/localStackResources.test.ts",callables:["captureStackIdentity", "assertIdentityShape", "stackIdentitySha256", "verifyStackDestroyed"]}, {helperFile:"tests/billing/user-journey/localStackReceipt.mjs",testFile:"tests/billing/user-journey/contract.test.ts",callables:["journeyReceiptDefects", "destructionDefects", "finaliseLocalStackReceipt"]}, {helperFile:"tests/billing/user-journey/runnerPlan.mjs",testFile:"tests/billing/user-journey/fullMode.test.ts",callables:["workflowDispatch", "planRun", "finaliseModeReceipt"]}, {helperFile:"tests/billing/user-journey/runnerPreflight.mjs",testFile:"tests/billing/user-journey/runnerPreflight.test.ts",callables:["fingerprint", "assertTestKeys", "assertKeysMatchStack", "assertLocalSupabaseKeys", "probeLocalBackend", "runnerPreflight"]}, {
  // J1.f / J7.d on the disposable billing stack: the deletion link, the page's final message, the loop step, the leg receipts,
  // the retained-data verdict against the retention policy and the post-deletion sign-in outcome.
  helperFile:'tests/billing/user-journey/accountDeletionJourney.ts',testFile:'tests/unit/accountDeletionJourney.test.ts',
  callables:['deletionLink','terminalMessage','deletionLoopStep','legReceipt','scorerAccount','combinedDeletionReceipt','legScorerFile','combineLegScorerFiles','classifyRetainedData','retainedGaps','signInOutcome'],
}, {
  // J1.f / J7.d: the run's disposable deletion grant, its proposal seed and env lines, the served worker's confirmation, the
  // live-completion read and the read-only retained-data count.
  helperFile:'tests/billing/user-journey/accountDeletionLocalStack.mjs',testFile:'tests/unit/accountDeletionLocalStack.test.ts',
  callables:['buildDeletionGrant','seedSql','envFileLines','localDbUrl','closurePhaseSql','closureJournalSql','retainedDataSql','proposedActivationId',
    'liveCompletionSql','activationUrl','confirmActivation'],
}, {
  // The paid-account deletion proof: what Stripe's records and an old billing page must show. Its browser part runs only in the
  // protected local-stack workflow.
  helperFile:'tests/billing/user-journey/paidAccountDeletion.ts',testFile:'tests/billing/user-journey/paidAccountDeletion.test.ts',
  callables:['portalCanChangeBilling','issuedPortalLink','oldPortalFacts','oldPortalClass','oldPortalNote','assertDeletedCustomerRefused','moneyObjects','assertNoNewMoneyObjects','assertSameMoneyObjects','assertBillingSettledBeforeCustomerDeletion',
    'assertProviderEffectsAreTheApps','billingState','assertBillingSettled','assertBillingRefused'],
}, {
  // J1.f / J7.d scoring: each leg's deletion facts plus the stack's teardown, destruction proof and Stripe residue.
  helperFile:'tests/billing/user-journey/deletionReceipt.mjs',testFile:'tests/billing/user-journey/deletionReceipt.test.ts',
  callables:['finaliseDeletionReceipt'],
}, {
  // #1760 model comparison harness and evaluator helpers, each through its own unit consumer.
  helperFile:'tests/model-dropin/comparisonBounds.ts',testFile:'tests/model-dropin/comparisonBounds.test.ts',
  callables:['validateApproval','requireCompatibleBackend','elapsedMs','privateTimingMetrics','canonicalCaseReceipts','canonicalPopulation','caseMs','registerPackageCaseLimits',
    'ComparisonBudget#beginTake','ComparisonBudget#bindSession','ComparisonBudget#finishTake','ComparisonBudget#sessionSha256',
    'ComparisonBudget#assertExistingSessions','ComparisonBudget#finishRun'],
}, {
  helperFile:'tests/model-dropin/switchDiagnostics.ts',testFile:'tests/model-dropin/switchDiagnostics.test.ts',
  callables:['sanitizeSwitchOutcome','sanitizeSelectionFailure'],
}, {
  helperFile:'tests/model-dropin/completionObservation.ts',testFile:'tests/model-dropin/completionObservation.test.ts',
  callables:['observeCompletedSave'],
}, {
  helperFile:'tests/model-dropin/cachedModelAssets.ts',testFile:'tests/model-dropin/cachedModelAssets.test.ts',
  callables:['indexCachedAssets','startVerifiedAssetHttpServer','registeredAssetPins','closeVerifiedAssetIndex'],
}, {
  helperFile:'tests/model-dropin/qualification.mjs',testFile:'tests/model-dropin/qualification.test.ts',
  callables:['qualifyComparison','timingMetric','validatePromotionPolicy'],
}, {
  helperFile:'tests/evidence/modelEvaluator.ts',testFile:'tests/evidence/__tests__/modelEvaluator.test.ts',
  callables:['compareModelArms'],
}, {
  helperFile:'tests/evidence/corpusLane.ts',testFile:'tests/evidence/__tests__/corpusLane.test.ts',
  callables:['buildCorpusRow','summarizeLatency'],
}, {
  helperFile:'tests/evidence/qualityMetrics.ts',testFile:'tests/evidence/__tests__/qualityMetrics.test.ts',
  callables:['vocalFillerOf','fillerPrf','punctuationPlacementPrf'],
}, {
  helperFile:'tests/evidence/modelText.ts',testFile:'tests/evidence/__tests__/silenceOutcome.test.ts',
  callables:['textToScore','textForWordErrors','hiddenPhrases'],
}, {
  helperFile:'tests/evidence/silenceOutcome.ts',testFile:'tests/evidence/__tests__/silenceOutcome.test.ts',
  callables:['silenceOutcome','wordsOnSilence'],
}, {
  helperFile:'tests/evidence/fixtures/model-evaluator/offline-control-adapter.ts',testFile:'tests/evidence/__tests__/offlineControlAdapter.test.ts',
  callables:['createAdapter'],
}, {
  // Work point 2: the frozen real-speech reliability scorer (stt_reliability_v1) and its controls.
  helperFile:'tests/evidence/sttReliabilityScore.ts',testFile:'tests/evidence/__tests__/sttReliabilityScore.test.ts',
  callables:['alignTokens','alignTokensPreferringEarlyMatches','findRepetitionLoops','scoreReliabilityCorpus'],
}, {
  // J3.b (PO 2026-11-29): the bot's coaching judge — rubric verdicts, open-point questions, worker discovery, review record.
  helperFile:'tests/live/helpers/rwtCoachingJudge.ts',testFile:'tests/unit/rwtCoachingJudge.test.ts',
  callables:['inventedDetailVerdict','readDetailSources','coachingPairDigest','coachingRubricFor','judgeQuestions','phraseGrounding','unsupportedDetailCount','scoreWithServedMeaningModel','judgeFocusCoaching','focusCoachingJudgeRows','discoverMeaningWorkerUrl','meaningModelPins','coachingReviewRecord','coachingReviewMode','recordNoAnswerPacket','writeCoachingReview','exchangeProvenance','groundingQuestions','openMicAdvisoryRows','openMicReviewRubricFor','readTakeTranscript','readReviewEvidence','evidenceRunId','canonicalPairSha256'],
}, {
  helperFile:'tests/live/helpers/coachingExternal.ts',testFile:'tests/unit/rwtCoachingExternal1258.test.ts',
  callables:['provenExternalOutcome','isCoachingUnavailableHeadline','gracefulFailures','coachingParentVerdict','providerAttemptsFrom','providerAttemptsSummary','coachingAttemptsEvidence'],
}, {
  helperFile:'tests/live/helpers/runBinding.ts',testFile:'tests/unit/rwtRunBoundCleanup.test.ts',
  callables:['runBindingState','currentRunBinding','sameRunBinding'],
}, {
  helperFile:'tests/live/helpers/runOwnedCleanup.ts',testFile:'tests/unit/rwtRunBoundCleanup.test.ts',
  callables:['cleanupFailureStep','cleanupRunOwnedAccount','requireZeroResidue'],
}, {
  // Run-owned cleanup (A01): an Auth re-read proves a deletion only on the documented answers (both cleanup wrappers use it).
  helperFile:'tests/live/helpers/authDeletionRead.ts',testFile:'tests/unit/authDeletionRead.test.ts',
  callables:["authUserGoneVerdict"],
}, {
  helperFile:'tests/live/helpers/rwtAcceptance.ts',testFile:'tests/unit/rwtAcceptanceExecution1812.test.ts',
  callables:['externalParentProofGaps','receiptAcceptance','requiredAutomatedRows','validateReceipt','finalizeReceipt'],
}, {
  helperFile:'tests/live/helpers/rwtCoachingConsistency.ts',testFile:'tests/unit/rwtCoachingConsistency1258.test.ts',
  callables:['passOnResponse','characterCeilingVerdict','fillerAdviceVerdict','takesDifferVerdict','openPointReferenceVerdict','readTwoTakesCoaching','omissionClaimVerdict'],
}, {
  helperFile:'tests/live/helpers/rwtCoachingEvidence.ts',testFile:'tests/unit/rwtCoachingEvidence.test.ts',
  callables:['canonicalSuggestionSha256','coachingSessionBindingSha256','recomputeCoachingPromptSha256','buildRwtCoachingEvidenceArtifact','writeRwtCoachingEvidenceArtifact','approvedCoachingProvider','coachingTakeContractVerdict'],
}, {
  helperFile:'tests/live/helpers/rwtHarnessParity.ts',testFile:'tests/unit/rwtHarnessParityExecution1812.test.ts',
  callables:['HarnessParityTap#takeBindings','HarnessParityTap#attach','HarnessParityTap#noCloudSttRow','HarnessParityTap#startPressRow','HarnessParityTap#ownedPagesClosedRow','probeSaveIsolationRow','numericComparisonRow','readRepeatEligibility','repeatEligibilityEvidence'],
}, {
  helperFile:'tests/live/helpers/rwtNumericActive.ts',testFile:'tests/unit/rwtNumericActive.test.ts',
  callables:['matchingNumericSet','preflightActive','readPersistedNumeric','readExpectedActive','observeActive'],
}, {
  helperFile:'tests/live/helpers/rwtLateCoaching.ts',testFile:'tests/unit/rwtLateCoaching.test.ts',
  callables:['sha256Hex','answerOrder','latestAnsweredAt','lateCoachingSavedRow','accessTokenFromAuthStorage','tokenSubject','ownerSessionReader','nonblankParity','classifyTarget','ownerNewerCompletedCounter','deferredLateCoachingSink','reopenWithinCutoff'],
}, {
  helperFile:'tests/live/helpers/rwtSingleCoachingProof.ts',testFile:'tests/unit/rwtSingleCoachingProof.test.ts',
  callables:['singleCoachingProof','armOneCoachingProviderBoundary','observeWithinRepeatCutoff'],
}, {
  // J1.b (#1961): the coaching collector's hold-window witness, through the unit consumer that drives a real capture.
  helperFile:'tests/live/helpers/rwtCoachingCollector.ts',testFile:'tests/unit/rwtCoachingRetentionEvidence1593.test.ts',
  callables:['createCoachingTakeCapture','witnessShownTake'],
}, {
  // #2055 one app instance per user: the Focus journey's saved-review reads in its ONE page, bound to the take's exact card.
  helperFile:'tests/live/helpers/rwtOnePageReview.ts',testFile:'tests/unit/rwtFocusOnePageReads2055.test.ts',
  callables:['journeyDocument','journeyDocumentFence','openFreshSessionInJourneyDocument','readBoundReviewPairOnPage','routeInJourneyDocument','stillInJourneyDocumentOn','unchangedDocument'],
}, {
  // #2106 (#2055): J1's interrupted take — the in-window timing claim and the after-Stop visible claim in the admitted document.
  helperFile:'tests/live/helpers/rwtInterruptedTakeClaims.ts',testFile:'tests/unit/rwtInterruptedTakeClaims2106.test.ts',
  callables:['combineInterruptedClaims','interruptedTimingClaim','interruptedVisibleClaim','expiredNextActionBinding'],
}, {
  helperFile:'tests/live/helpers/rwtWatchdog.ts',testFile:'tests/unit/rwtCleanupExecution1812.test.ts',
  callables:['OwnedCleanup#run','OwnedCleanup#settle','finalizeOwnedCleanup'],
}, {
  helperFile:'tests/live/helpers/feedbackAttemptLedger.ts',testFile:'tests/unit/feedbackBoundedWrites.test.ts',
  callables:["stableDraftSha","capDecision","isNamedIdempotencyReplay","syntheticRejection","feedbackCapVerdict","feedbackLedgerVerdict","stickyFinalVerdict","writeFeedbackAttemptRows","feedbackLegRecovered","feedbackLegRows","finalIsolationVerdict","withoutFaultLegSubmits"],
}, {
  helperFile:'tests/live/helpers/feedbackDiagnosticRef.ts',testFile:'tests/unit/feedbackDiagnosticRef1539.test.ts',
  callables:["readStoredDiagnosticRef","noSessionBindingVerdict","olderTakeBindingVerdict","classifyInsertBody","writeNoSessionReportRows","writeOlderTakeReportRows","writeOlderTakeBindingRow"],
}, {
  helperFile:'tests/live/helpers/feedbackNoSessionCleanup.ts',testFile:'tests/unit/feedbackNoSessionCleanup.test.ts',
  callables:["noSessionWriteUncertainty"],
}, {
  // #1811: the database feedback fence the AHT-01/02/07/08 journeys write behind (#1859 RPCs), through its own unit consumer.
  helperFile:'tests/live/helpers/feedbackFence.ts',testFile:'tests/unit/feedbackFence1811.test.ts',
  callables:["fenceRunKey","verifyFeedbackFence","openFeedbackFence","closeFeedbackFence","cleanFeedbackFence","cleanAndVerifyFeedbackFence",
    "fenceCleanupVerdict","JourneyFeedbackFence#open","JourneyFeedbackFence#openRow","JourneyFeedbackFence#stopWriter",
    "JourneyFeedbackFence#close","JourneyFeedbackFence#cleanRow"],
}, {
  helperFile:'tests/live/helpers/feedbackRecoveryInventory.ts',testFile:'tests/unit/feedbackBoundedWrites.test.ts',
  callables:["verifyRecoveryStore","recoveryFileName","recordDurably","settleRecoveryInventory","readRecoveryInventory","unresolvedAttempts","recoverFromInventory"],
}, {
  helperFile:'tests/live/helpers/feedbackReportCleanup.ts',testFile:'tests/unit/feedbackBoundedWrites.test.ts',
  callables:["mergeCapture","captureRunReports","writeUncertainty","zeroResidueVerdict","cleanupRunReports","zeroResidueNotRun"],
}, {
  helperFile:'tests/live/helpers/rwtAdverseRecovery.ts',testFile:'tests/unit/rwtAdverseRecovery.test.ts',
  callables:["isRecoveryControl","retrySetupOutcome","recoverySavedVerdict","savedTranscriptDigest","reopenProgressTake","reviewReopenVerdict","betweenFilesFailureVerdict",
    "bytesCounted","betweenFilesGate","attemptPhase","phaseAcrossPendingStart","runBetweenFilesFault","offlineNotExercisedVerdict","coldTakeSettledVerdict","unprovenRestoreVerdict","faultUnprovenRecoveryVerdict",
    "shownFailureVerdict","shownFailureSettled","pollShownFailure","worstVerdict"],
}, {
  // AHT-14 (#1868; J7.c option B): the attempt's model files and the held next file behind the offline gate, through the same unit consumer.
  helperFile:'tests/live/helpers/rwtAdverse.ts',testFile:'tests/unit/rwtAdverseRecovery.test.ts',
  callables:["downloadFailureVerdict","ModelTransferTracker#startAttempt","ModelTransferTracker#armFault","ModelTransferTracker#disarm",
    "ModelTransferTracker#onRequest","ModelTransferTracker#onFinished","ModelTransferTracker#onFailed","ModelTransferTracker#stateOf",
    "ModelTransferTracker#snapshot","ModelTransferTracker#onResponse","ModelTransferTracker#finishedForNext","BetweenFilesHold#startAttempt","BetweenFilesHold#onRoute","BetweenFilesHold#held","BetweenFilesHold#release",
    "BetweenFilesHold#releaseAll"],
}, {
  // J7.a same-page microphone recovery (PO 2026-12-05): the recovery gates G1–G7, through their own unit consumer.
  helperFile:'tests/live/helpers/rwtMicRecovery.ts',testFile:'tests/unit/rwtMicDeniedJ7a.test.ts',
  callables:["micRecoveryPlan","recoveryAcquisition","samePageRecoveryState","micRecoverySavedVerdict","sameDocument"],
}, {
  // J7.c option B (#1941): the isolated build's refusal of repo-root dotenv files, through its own unit consumer.
  helperFile:'tests/e2e/helpers/isolatedBuildDotenv.ts',testFile:'tests/unit/j7cIsolatedBuildDotenv.test.ts',
  callables:["rootDotenvFiles","assertNoRootDotenv"],
}, {
  // J8 (#1870): the same-account feedback journey's pure rules, through their own unit consumer.
  helperFile:'tests/live/helpers/rwtJ8Journey.ts',testFile:'tests/unit/rwtJ8Journey.test.ts',
  callables:["j8ReviewFeedbackType","matchesJ8ReviewFeedback","legSink","legReceipt","legReadback","mergeLegReadback","takeDigest","readTakeDigests","takesReadComplete","takesUnchangedVerdict","writerDrainedVerdict","j8RunnerAdmission","j8ParentPreflight","j8BackendApiKey","j8OwnerToken","j8OwnerChoiceClient",
    "startPressSnapshot","legStartPressVerdict","j8bFinalSentFeedbackVerdict","j8cSessionChoices",
    "J8WriteGate#open","J8WriteGate#close","J8WriteGate#enter","J8WriteGate#settle","J8WriteGate#keysOf"],
}, {
  // J8 (Sam, 23 Nov): the spec's client for the parent's four named operations (the spec holds no key), through its own unit consumer
  // against the real served operations.
  helperFile:'tests/live/helpers/j8ParentOpsClient.ts',testFile:'tests/unit/rwtJ8ParentOps.test.ts',
  callables:["j8ParentOpsFromEnv","parentIdentityAndClaim","parentFenceClient","parentReportReader","parentReportsByKeys","parentFeedbackReview","parentTakeRows"],
}, {
  // J1.d (#1883): the returning sign-out leg's pure rules, its sign-out recorder, and the browser leg (driven offline, fail-closed).
  helperFile:'tests/live/helpers/rwtJ1dJourney.ts',testFile:'tests/unit/rwtJ1dJourney.test.ts',
  callables:["j1dRunnerAdmission","historyPreservedVerdict","returnOwnerPreservedVerdict","noRecordingOrSessionWriteVerdict",
    "deepLinkExactReturnVerdict","deepLinkRenderedOwnDetailVerdict","j1dVerdicts","j1dCaseAssertions","classifyJourneyWrite",
    "loadedReviewSessionId","pollUntil","digestOf","j1dKnownTakes","isOwnerHistoryRead","historyResponseIds",
    // Nightly audit Dec 23 (#7, #8): the saved values before sign-out and the values shown after the return.
    "savedTakeFactsOf","readSavedTakeFacts","savedValuesShownVerdict",
    // Nightly audit Dec 24 (M7): the newest saved take's product for the Progress header.
    "newestSavedProduct",
    // Independent review Dec 29: the public pages read after the final sign-out.
    "publicPagesVerdict","statesThePrice","hasRetiredPlanWords"],
}, {
  // Nightly audit Dec 24 (M2): the Open Mic review's Pace, Fillers (at least) and length against the saved row.
  helperFile:'tests/live/helpers/rwtReviewNumbers.ts',testFile:'tests/unit/rwtAdverseRecovery.test.ts',
  callables:["readReviewNumbersInPage","formatTimerOf","expectedReviewNumbers","reviewNumbersVerdict","liveReadInPage","livePaceVerdict"],
}, {
  // Nightly audit Dec 24 (M4): J5.c's reopened detail shows no default clarity score (Sam's ruling).
  helperFile:'tests/live/helpers/rwtLegacyClarityDetail.ts',testFile:'tests/unit/rwtLegacyClarityDetail.test.ts',
  callables:["clarityDetailInPage","legacyClarityDetailVerdict"],
}, {
  // Nightly audit Dec 24 (M3): "Read full transcript" lifts the cap and the whole visible transcript is the saved one.
  helperFile:'tests/live/helpers/rwtFullTranscript.ts',testFile:'tests/unit/rwtOrdinaryAuditStrengthen1223.test.ts',
  callables:["fullTranscriptInPage","fullTranscriptVerdict"],
}, {
  // Nightly audit Dec 24 (M7, #19, #21/#22/#41): J1.d's Progress overview header, default focus and controls.
  helperFile:'tests/live/helpers/rwtProgressOverview.ts',testFile:'tests/unit/rwtProgressOverview.test.ts',
  callables:["readProgressOverviewInPage","visibleLabelOf","progressHeaderVerdict","defaultFocusVerdict","cardValuesVerdict","keptFocusVerdict","worstOf","chooseTrackProgress","progressControlsVerdict","exerciseProgressControls"],
}, {
  // Nightly audit Dec 24 (M5): J4.b's next-take Open Mic start shows no clarity score or unkept comparison (Sam's ruling).
  helperFile:'tests/live/helpers/rwtOpenMicProgressCard.ts',testFile:'tests/unit/rwtOpenMicProgressCard.test.ts',
  callables:["progressCardInPage","progressCardVerdict"],
}, {
  // Nightly audit Dec 24 (M9): J5.c's Interrupted item shows the recovered numbers and the Progress header leaves it out.
  helperFile:'tests/live/helpers/rwtInterruptedShown.ts',testFile:'tests/unit/rwtInterruptedShown.test.ts',
  callables:["interruptedItemInPage","interruptedShownVerdict"],
}, {
  // Nightly audit Dec 24 (M11): Home's "From your last session" band against the newest saved take.
  helperFile:'tests/live/helpers/rwtHomeResume.ts',testFile:'tests/unit/rwtHomeResume.test.ts',
  callables:["homeResumeInPage","homeResumeVerdict"],
}, {
  // Nightly audit Dec 24 (M6): J1.d's reopened repeat states its saved target, the original tip and measured signals, no clarity.
  helperFile:'tests/live/helpers/rwtRepeatOrigin.ts',testFile:'tests/unit/rwtRepeatOrigin.test.ts',
  callables:["repeatOriginInPage","readRepeatSavedInPage","repeatOriginVerdict","fillerMapSaved"],
}, {
  // Nightly audit Dec 24 (M15): J7.b's coaching-off link opens Privacy & data showing the saved choice.
  helperFile:'tests/live/helpers/rwtCoachingOffLink.ts',testFile:'tests/unit/rwtAdverse1258.test.ts',
  callables:["privacyCardInPage","readPrivacyCard","coachingOffLinkVerdict"],
}, {
  // Nightly audit Dec 24 (#23): the "AI coaching" label on "What went well" only for saved AI text (J1.a wiring: Elon's hunk).
  helperFile:'tests/live/helpers/rwtPraiseSource.ts',testFile:'tests/unit/rwtJ1aReviewChecks.test.ts',
  callables:["praiseInPage","praiseSourceVerdict"],
}, {
  // Nightly audit Dec 24 (M8): a session PDF prints only measured values and the counted fillers (Sam's ruling; J9.a wiring: Sam's hunk).
  helperFile:'tests/live/helpers/rwtPdfTruth.ts',testFile:'tests/unit/rwtPdfTruth.test.ts',
  callables:["pdfValueOf","pdfFillerTableOf","pdfTruthVerdict","pdfFileNameIsPlain"],
}, {
  // Nightly audit Dec 23 (#36): J1.a's "known script retained" row against the pinned OPEN_MIC script.
  helperFile:'tests/live/helpers/rwtScriptRetention.ts',testFile:'tests/unit/rwtScriptRetention.test.ts',
  callables:["pinnedScriptFor","retentionWords","alignScriptWords","keptScriptWords","anchorStart","scriptRetentionVerdict","reopenedTranscriptOf"],
}, {
  // Nightly audit Dec 24 (M12): J3.a/J3.b's review shows no dead "Add your filler words" (Sam's ruling).
  helperFile:'tests/live/helpers/rwtFocusAddFillers.ts',testFile:'tests/unit/rwtFocusAddFillers.test.ts',
  callables:["armAddFillersObserverInPage","readAddFillersRecordInPage","armAddFillersWatch","focusAddFillersVerdict"],
}, {
  // Nightly audit Dec 23 (M1/M2, pending PM): J1's "coaching visible = saved" proves each phrase is shown whole on screen.
  helperFile:'tests/live/helpers/rwtCoachingClip.ts',testFile:'tests/unit/rwtCoachingClip.test.ts',
  callables:["collectCoachingClipInPage","readCoachingClip","coachingClipVerdict","cutShortOf"],
}, {
  // PO human test 2026-12-27: Progress after a short take (J1.d), and Open Mic from a finished Focus Points take (J3.a).
  helperFile:'tests/live/helpers/rwtLatestScored.ts',testFile:'tests/unit/rwtHumanTestReturn.test.ts',
  callables:["readLatestScoredInPage","latestScoredVerdict"],
}, {
  // PO 2027-01-01: J1.d's "What changed" on each repeat, right after recording and reopened.
  helperFile:'tests/live/helpers/rwtRepeatChange.ts',testFile:'tests/unit/rwtRepeatChange.test.ts',
  callables:["readRepeatChangeInPage","readRepeatChange","repeatChangeVerdict"],
}, {
  helperFile:'tests/live/helpers/rwtFocusToOpenMic.ts',testFile:'tests/unit/rwtHumanTestReturn.test.ts',
  callables:["readProductScreenInPage","openMicAfterFocus","focusToOpenMicVerdict"],
}, {
  // PO human test 2026-12-27: J1.a's screen between Stop and the final transcript.
  helperFile:'tests/live/helpers/rwtAfterStop.ts',testFile:'tests/unit/rwtAfterStop.test.ts',
  callables:["armAfterStopInPage","readAfterStopInPage","armAfterStopWatch","afterStopVerdict"],
}, {
  // Nightly audit Dec 24 (M13): J4.a's Open Mic start states the fillers the app counts (Sam's ruling).
  helperFile:'tests/live/helpers/rwtTrackedFillerCount.ts',testFile:'tests/unit/rwtPrAReviewChecks.test.ts',
  callables:["trackedCountInPage","trackedCountVerdict"],
}, {
  // Nightly audit Dec 23 (#5, #8, #37, #40): J1 review values against the saved row, and the next-step rules.
  helperFile:'tests/live/helpers/rwtJ1aReviewChecks.ts',testFile:'tests/unit/rwtJ1aReviewChecks.test.ts',
  callables:["afterStatsWordCount","afterStatsWordsVerdict","reviewHighlightCounts","savedKeyCounts","reviewHighlightsVerdict",
    "fillerHeadlineVerdict","paceDirectionOf","nextStepRuleVerdict","worstOf"],
}, {
  // Nightly audit Dec 23 J1 #2 #6, over #2300's review markers.
  helperFile:'tests/live/helpers/rwtPrAReviewChecks.ts',testFile:'tests/unit/rwtPrAReviewChecks.test.ts',
  callables:["countedFillerTotal","savedRatePerMinute","savedPauseCount","shownNumber","markerValueVerdict","fillerRateVerdict","thisRunPausesVerdict","runShapeLegendVerdict","worstDraft"],
}, {
  helperFile:'tests/live/helpers/rwtSignOutRecorder.ts',testFile:'tests/unit/rwtSignOutRecorder.test.ts',
  callables:["routeOf","signOutUnauthorizedReadVerdict","signOutStaleRequestVerdict","SignOutRecorder#onRequest","SignOutRecorder#onResponse",
    "SignOutRecorder#onFailed","SignOutRecorder#onFinished","SignOutRecorder#markClick","SignOutRecorder#designateProbe","SignOutRecorder#recordOwnerRead",
    "SignOutRecorder#recordProbe","SignOutRecorder#markWindowEnd","SignOutRecorder#observeAtLeast","SignOutRecorder#settled","SignOutRecorder#snapshot"],
}, {
  helperFile:'tests/live/helpers/rwtJ1dLeg.ts',testFile:'tests/unit/rwtJ1dLeg.test.ts',
  callables:["runJ1dLeg","rankedGoals","pageUid","micState","compareRecentRows"],
}, {
  // Elon's UI review Dec 24, finding 51: after-recording Session improvement = the reopened saved session = the app's calculation.
  helperFile:'tests/live/helpers/rwtSessionImprovementShown.ts',testFile:'tests/unit/rwtSessionImprovementShown.test.ts',
  callables:["readImprovementBlocksInPage","shownImprovementOf","expectedSessionImprovement","evaluationWritten","readImprovementScreen",
    "authStorageEntriesInPage","readAfterRecordingImprovement","improvementAfterRecordingVerdict","loadCalc","openBreakdownInPage","readBreakdownInPage","breakdownProblem",
    "digest","transcriptPointsSaved","outOf100Verdict"],
}, {
  // Elon's UI review Dec 24, findings 44/45/49/50: J1.d's Progress page as a returning person reads it.
  helperFile:'tests/live/helpers/rwtProgressPageChecks.ts',testFile:'tests/unit/rwtProgressPageChecks.test.ts',
  callables:["readRuleMethodInPage","ruleMethodVerdict","readCompareDialogInPage","compareMeasuresVerdict","readGoalCardInPage","goalsVerdict",
    "readPracticeSpellingInPage","practiceSpellingVerdict"],
}, {
  helperFile:'tests/live/helpers/rwtFocusEditCancel.ts',testFile:'tests/unit/rwtFocusEditCancel.test.ts',
  callables:["editCancelVerdict"],
}, {
  // #1882: the Focus switch take held on the page's live clock, and the rail settled on actual rows.
  helperFile:'tests/live/helpers/rwtLiveTimedTake.ts',testFile:'tests/unit/rwtFocusSwitchLiveClock1882.test.ts',
  callables:["readRailRowCount","railSettled"],
}, {
  // #1882 live timing (Nov 18): the take measured live on the page through the actual Stop, bound to its saved row.
  helperFile:'tests/live/helpers/rwtLiveTakeMonitor.ts',testFile:'tests/unit/rwtLiveTakeMonitor1882.test.ts',
  callables:["installTakeMonitor","readTakeMonitorInPage","disposeTakeMonitorInPage","armTakeMonitor","readTakeMonitor","disposeTakeMonitor","firstLiveEdge","firstBreakAfter","holdMeasuredLiveTake","stopGuardVerdict","guardedStopInPage","guardedStopClick","stopMeasuredTake","stopMonitoredTake","awaitTakeOutcome","takeOutcomeOf","liveTakeVerdict","savedTakeBinding","takeEvidenceRows"],
}, {
  // #1897 (Sam, f2bb1ae HOLD): the post-click half of Stop, after the take monitor's own atomic check-and-click.
  helperFile:'tests/live/helpers/benchmark-utils.ts',testFile:'tests/unit/rwtStopClickCallback1258.test.ts',
  callables:["confirmBenchmarkStopped"],
}, {
  // #1882 on the post-#1835 build: the run's consent settled before any take, and each saved take read back against it.
  helperFile:'tests/live/helpers/rwtPracticeConsent.ts',testFile:'tests/unit/rwtPracticeConsent1882.test.ts',
  callables:["consentModeFrom","privacyBuildOf","privacyChoiceVerdict","aiControlsVerdict","answerPracticePrivacyPrompt","consentReadbackVerdict","readPracticeChoice","probePrivacyTable","settlePracticeConsent","fixedConsentBeforeStartVerdict","settleFixedConsentOnPractice","captureConsentGate","promptPreStateVerdict"],
}, {
  // #1897 review 4: with coaching off or saving off on a #1835 build, the Focus review checks use affirmative evidence.
  helperFile:'tests/live/helpers/rwtCoachingOff.ts',testFile:'tests/unit/rwtCoachingOff1897.test.ts',
  callables:["reviewModeOf","expectedSavedFocus","savedFocusMatches","coachingOffVerdict","offBackReloadVerdict","offAnalyticsRows","readSavedFocusStatuses","readCoachingOffAfterStop","readOffRestoredView","analyticsOffThroughActions","offNoCoachingVerdict","offRepeatVerdict"],
}, {
  helperFile:'tests/live/helpers/rwtFocusNextMarker.ts',testFile:'tests/unit/rwtFocusNextMarker.test.ts',
  callables:["expectedNextMarker","nextPointMarkedVerdict","sampleFocusRail"],
}, {
  helperFile:'tests/live/helpers/rwtFocusOpenMicIsolation.ts',testFile:'tests/unit/rwtFocusOpenMicIsolation.test.ts',
  callables:["openMicIsolationVerdict"],
}, {
  helperFile:'tests/live/helpers/rwtFocusPresentation.ts',testFile:'tests/unit/rwtFocusPresentation.test.ts',
  callables:["focusPresentationRow","focusSignInRow"],
}, {
  // #2187: the one shown next step (the AI's step or the take's saved action), classified once for every live reader.
  helperFile:'tests/live/helpers/rwtShownNext.ts',testFile:'tests/unit/rwtShownNext.test.ts',
  callables:["classifyShownNext","expectedOpenMicNext","expectedFocusNext","expectedLiveFocusNext","expectedLiveFocusWell","shownNextAgrees","nextStepShownFor","renderedCoachingOf","collectShownNextInPage"],
}, {
  // #2187: the e2e reader of that one next step, driven on a stand-in page with strict matchers.
  helperFile:'tests/e2e/helpers/shownNextStep.ts',testFile:'tests/unit/shownNextStep2187.test.ts',
  callables:["expectShownNextStep","nextStepLocator","persistedSessionId"],
}, {
  helperFile:'tests/live/helpers/rwtFocusSameTarget.ts',testFile:'tests/unit/rwtFocusSameTarget.test.ts',
  callables:["instructionHash","focusSetHash","expectedSavedAction","focusSameTargetVerdict","readTargetInPage","readReviewStepInPage","readDeviceCheckInPage","readCueInPage"],
}, {
  helperFile:'tests/live/helpers/rwtFocusSaveIsolation.ts',testFile:'tests/unit/rwtFocusSaveIsolation.test.ts',
  callables:["focusDesignedSaves","focusCapturedTakes"],
}, {
  helperFile:'tests/live/helpers/rwtFocusTakesDiffer.ts',testFile:'tests/unit/rwtFocusTakesDiffer.test.ts',
  callables:["focusTakesDifferRow"],
}, {
  helperFile:'tests/live/helpers/rwtLeaveDestinationReady.ts',testFile:'tests/unit/rwtLeaveDestinationReady.test.ts',
  callables:["onFocusDestination","leaveDestinationReady","waitForLeaveDestinationReady"],
}, {
  helperFile:'tests/live/helpers/rwtNavigationRows.ts',testFile:'tests/unit/rwtNavigationRows.test.ts',
  callables:["sessionFactsFromRows","sessionWritesVerdict","historyPreservedVerdict","deepLinkTarget","listedOwnTarget","returnEntryMicVerdict","renderedOwnDetailVerdict","renderedOwnDetailRow"],
}, {
  helperFile:'tests/live/helpers/rwtPendingStartRecovery.ts',testFile:'tests/unit/rwtPendingStartRecovery.test.ts',
  callables:["recoveryTakePlan","recoveryTakeVerdict"],
}, {
  helperFile:'tests/live/helpers/rwtSaveRetryAttempts.ts',testFile:'tests/unit/rwtSaveRetryAttempts.test.ts',
  callables:["parseCompletionAttempt","attemptEvidence","completionAttemptsVerdict","exactRetrySaveVerdict","reviewReopenVerdict","transcriptDigest"],
}, {
  // J1.b D2 (PO 2026-12-20): retention succession, the scripted-change precondition and the repeat's audio source.
  helperFile:'tests/live/helpers/rwtRetentionSuccession.ts',testFile:'tests/unit/rwtRetentionSuccession.test.ts',
  callables:["observeRetention","retentionSuccessionVerdict","observeCompletions","coachableFillerTotal","coachingNamesFillers","scriptedChangeVerdict","paceChangeVerdict","savedEndingHeard"],
}, {
  helperFile:'tests/live/helpers/rwtRepeatMicSource.ts',testFile:'tests/unit/rwtRetentionSuccession.test.ts',
  callables:["armRepeatMicSource","disarmRepeatMicSource","repeatAudioOf"],
}, {
  // J3.b (Sam): the interrupted repeat's coaching request origin, bounded to its own take window, through its own unit consumer.
  helperFile:'tests/live/helpers/rwtInterruptedCoachingOrigin.ts',testFile:'tests/unit/rwtInterruptedCoachingOrigin.test.ts',
  callables:["interruptedCoachingRequestOrigin"],
}, {
  // J8 (PO option B): the per-family analytics diagnostic, pure counting over tap events, through its own unit consumer.
  helperFile:'tests/live/helpers/j8TelemetryDiagnostic.ts',testFile:'tests/unit/j8TelemetryDiagnostic.test.ts',
  callables:["legDiagnostic","lastSend2xxAt","legBindingValid","j8TelemetryDiagnostic"],
}, {
  helperFile:'tests/live/helpers/rwtJ3Evidence.ts',testFile:'tests/unit/rwtJ3Evidence.test.ts',
  callables:["focusRepeatChangeVerdict","focusAcceptancePrivacyVerdict","focusSavedTimingVerdict","averagePerPointVerdict","fullyCoveredCountExpected","paceAvailabilityVerdict","paceBasisOf","j3bRepeatReopenVerdict","repeatReviewCard","j3bUpstreamStatus","armJ3bFailureObserver","readJ3bFailureObserver","j3bFallbackStatus","readJ3bSavedPanel"],
}, {
  helperFile:'tests/live/helpers/rwtSavedFocusIdentity.ts',testFile:'tests/unit/rwtJ3Evidence.test.ts',
  callables:["savedFocusIdentityVerdict"],
}, {
  helperFile:'tests/live/helpers/rwtJ4aEvidence.ts',testFile:'tests/unit/rwtJ4aEvidence.test.ts',
  callables:["j4aRequestNeverReachedVerdict","j4aOneSaveForAccountVerdict","saveRetryPrivacyVerdict","j4aNoSecondTakeVerdict","j4aPrivacyCleanupVerdict","j4aCoachingGuard","j4aCoachingBlockedVerdict","j4aCoachingBlockedRow"],
}, {
  // G10 (Dec 25): J1.c and J1.d on their own run-owned accounts: the fixture verdicts and the not-reached rows of their journeys.
  helperFile:'tests/live/helpers/rwtJ1OwnAccount.ts',testFile:'tests/unit/rwtJ1OwnAccount.test.ts',
  callables:["firstTakeVerdict","j1dFixtureVerdict","j1dRowsNotReached","j1dPracticeAgainOptions","newSavedId","j1dOwnInventoryHold"],
}, {
  // J1.c: the short Stop that saves nothing, its probe, save tap, rows reader and oracle row, through its own unit consumer.
  helperFile:'tests/live/helpers/rwtShortStop.ts',testFile:'tests/unit/rwtShortStop.test.ts',
  callables:["emptyShortStopObservation","armShortStopProbe","readShortStopProbe","stopFacts","awaitStopUsable","shownFacts","awaitShortStopSettled",
    "sessionRowsReader","shortStopInput","shortStopRow","shortStopTakeOf","ShortStopSaveTap#attach","ShortStopSaveTap#detach",
    "readPersistedId","sentFrom","sessionSavedSince"],
}, {
  helperFile:'tests/live/helpers/rwtTwoPlaces.ts',testFile:'tests/unit/rwtTwoPlaces.test.ts',
  callables:["sameBrowserRefusedVerdict","displacedFenceVerdict"],
}, {
  // #2055 strict J6: the one-instance gates (G0-G4c) and their response readers, through their own unit consumer.
  helperFile:'tests/live/helpers/rwtOneInstance.ts',testFile:'tests/unit/rwtOneInstance.test.ts',
  callables:["enforcementOf","enforcementVerdict","sameBrowserTabVerdict","refusedAtBoundaryVerdict","admittedAfterCloseVerdict",
    "staysSignedInVerdict","revokedCodeOf","serverSignOutVerdict","readRpc","requestInstance"],
}, {
  // #2272: the Private warm-failure observation line (bounded count + closed readiness category), through its own unit consumer.
  helperFile:'tests/live/helpers/privateWarmObservation.ts',testFile:'tests/unit/privateWarmObservation.test.ts',
  callables:["warmObservationLine"],
}, {
  // #1835 (J5.b/c, J6): the lease press reads consent back at the click; its verdicts and that press run offline.
  helperFile:'tests/live/helpers/rwtAbandonTakeover.ts',testFile:'tests/unit/rwtAbandonTakeover1258.test.ts',
  callables:["pressPrivateStartForLease","releasedVerdict","answerLeaveDialog","leavePromptVerdict","returnStartVerdict","classifyRecoveryClaim","newRowsSince","priorTakeSaved","leftTakeSavedOnce","leftTakeSavedVerdict","recoveryNoticeVerdict","nextTakeOnlyItselfVerdict","modelWorkBeforeRefusal","secondTabBlockedVerdict","leaseRefusalWindowVerdict","takeOverVerdict","noCloudVerdict","takeOverRowsVerdict","toldAtOnceVerdict","mutedMicVerdict","setMicMutedInPage","silentStartSeenInPage","silentStartVerdict","cancelledRepeatVerdict","silenceMicInPage","endSilentMicInPage"],
}, {
  helperFile:'tests/live/helpers/servedReleaseBinding.ts', testFile:'tests/unit/servedReleaseBinding.test.ts',
  callables:['servedReleaseVerdict','requiresReleaseBinding'],
}, {
  // J3: the coaching fallback row, read from the review card and never pressed, through its own unit consumer.
  helperFile:'tests/live/helpers/rwtCoachingFallback.ts',testFile:'tests/unit/rwtCoachingFallback.test.tsx',
  callables:["readCoachingFallback","coachingFallbackVerdict","coachingFallbackRow"],
}, {
  // #1995: the fake meaning-model worker and in-memory cache the MeaningMatcher unit test drives.
  helperFile:'frontend/src/services/objective/meaning/__tests__/fakeMeaningWorker.ts',
  testFile:'frontend/src/services/objective/meaning/__tests__/MeaningMatcher.test.ts',
  callables:['createFakeMeaningWorker','memoryStore'],
}, {
  // #1995: the test session store mirrors the real store's Focus Points detection field.
  helperFile:'frontend/tests/unit/factories/storeFactory.ts',
  testFile:'frontend/tests/unit/factories/storeFactory.objectiveDetection.test.ts',
  callables:['createTestSessionStore'],
}, {
  // Nightly audit Dec 23 (W20): the ten helpers the audit series changes and the new #14 reader, each through the unit test
  // that calls it. Without these the full-evidence job reports them UNCOVERED (no executionRoute).
  // J9.a #24: each Progress row's shown numbers against its saved row.
  helperFile:'tests/billing/user-journey/progressRowValues.ts',testFile:'tests/unit/nightlySandboxStrengthen.test.ts',
  callables:["progressRowValuesFailure"],
}, {
  // J5.c C1 (#8, #36): the accepted late Retry Save is the lost save, and the saved row keeps it.
  helperFile:'tests/billing/user-journey/retryBodyIdentity.ts',testFile:'tests/unit/nightlySandboxStrengthen.test.ts',
  callables:["sameJson","retryBodyIdentity"],
}, {
  // J1.e / J2: the shared payment wall reader, executed on a stub page.
  helperFile:'tests/live/helpers/paymentWallRead.ts',testFile:'tests/unit/nightlySandboxStrengthen.test.ts',
  callables:["readWall","readSavedDetailWall","withSavedDetail"],
}, {
  // J1.e #8: the saved word count and pace are the saved transcript's.
  helperFile:'tests/live/helpers/savedMetricsConsistency.ts',testFile:'tests/unit/nightlySandboxStrengthen.test.ts',
  callables:["countTranscriptWords","calculateWpm","savedMetricsConsistency"],
}, {
  // J3 #17 and J9.a #2/#24/#25/#26: delivery markers = shown = saved; the Focus read only after this take's confirmed save (A21).
  helperFile:'tests/live/helpers/rwtDeliveryMarkers.ts',testFile:'tests/unit/rwtDeliveryMarkers.test.ts',
  callables:["savedFillerRate","savedDeliverySignals","deliveryMarkerVerdict","deliverySignalsVerdict","deliverySaveConfirmed","focusDeliveryAfterSaveVerdict","readSessionRowMarkersInPage"],
}, {
  // J1 #5/#8: the filler breakdown and the review's filler marks, read within their bound.
  helperFile:'tests/live/helpers/rwtFillerBreakdown.ts',testFile:'tests/unit/rwtFillerBreakdown1550.test.ts',
  callables:["readFillerBreakdown","readReviewFillerMarks"],
}, {
  // J3 P1: the Focus coaching shown whole and equal to the saved pair.
  helperFile:'tests/live/helpers/rwtFocusCoachingIntegrity.ts',testFile:'tests/unit/rwtFocusCoachingIntegrity.test.ts',
  callables:["focusCoachingIntegrityVerdict"],
}, {
  // J3 #14: one ordered focus_points_decided event for the first take, against #2302's contract; a silent take is never counted as observed.
  helperFile:'tests/live/helpers/rwtFocusDecidedEvent.ts',testFile:'tests/unit/rwtFocusDecidedEvent.test.ts',
  callables:["savedResultOf","focusDecidedFieldsOf","savedVerdictsByPosition","focusDecidedEventVerdict","focusDecidedEvidence","focusDecidedDetail"],
}, {
  // J3 #9/#13/#16/R5: the detection note's engine, not-detected cause, undetected praise and the speech-model reuse check.
  helperFile:'tests/live/helpers/rwtJ3Strengthen.ts',testFile:'tests/unit/rwtJ3Strengthen.test.ts',
  callables:["focusDetectionEngineVerdict","notDetectedExplainedVerdict","undetectedPraiseVerdict"],
}, {
  // Run-owned cleanup (RF): a 42501 on the leg's own journal delete is never success by itself.
  helperFile:'tests/live/helpers/saveJournalDenialVerdict.ts',testFile:'tests/unit/saveJournalDenialVerdict.test.ts',
  callables:["journalDenialSettledVerdict","canonicalRunKey"],
}, {
  // Run-owned cleanup (SW): a sweep's 42501 is never success by itself.
  helperFile:'tests/live/helpers/saveJournalSweepDenialVerdict.ts',testFile:'tests/unit/saveJournalSweepDenialVerdict.test.ts',
  callables:["sweepDenialSettledVerdict"],
}, {
  // J3 #18 (lands with the journey author's E03R): the rail before a take and the final rail, judged by the engine #2302 shows.
  helperFile:'tests/live/helpers/rwtRailByEngine.ts',testFile:'tests/unit/rwtRailByEngine.test.ts',
  callables:["legendBeforeVerdict","finalRailByEngineVerdict"],
}, {
  // #9: the witness that switching products downloads neither on-device model again.
  helperFile:'tests/live/helpers/modelReuseWitness.ts',
  testFile:'tests/unit/modelReuseWitness.test.ts',
  callables:['modelFamilyOf','judgeModelReuse','trackModelReuse','shippedModelSite','askedBeforeCacheOff'],
}, {
  // #10/#12: meaning detection ready before Start, and a reworded point marked by meaning live.
  helperFile:'tests/live/helpers/rwtFocusMeaning.ts',
  testFile:'tests/unit/rwtFocusMeaning.test.ts',
  callables:['focusDecidedPointReceipt','briefPointsFor','settleMeaningSetup','meaningReadyVerdict','paraphraseVerdict','readTakeEngine','armMeaningHoldInPage','readMeaningHoldInPage','armMeaningHold','readMeaningHold'],
}, {
  // The early stop of a selected nightly's journey.
  helperFile:'tests/live/helpers/rwtCheckpointStop.ts',testFile:'tests/unit/rwtCheckpointStop.test.ts',
  callables:['atCheckpoint','checkpointSteps','endAtCheckpoint','leaseGoneForCheckpoint','leftTakeSettledForCheckpoint','stopAtCheckpoint'],
}, {
  // F9: Open Mic first, then Focus Points for the first time (J1.a): the Cache Storage marker, the verdict and the live step.
  helperFile:'tests/live/helpers/rwtColdSwitch.ts',testFile:'tests/unit/rwtFinalization1532.test.ts',
  callables:["pinnedModelCaches","readModelCachesInPage","cacheMarkerOf","readFocusInPage","seenAcross","judgeColdSwitch","runColdSwitch","signedInAs","runtimeRedownloadIsEvidenceOnly","readOwnedBriefRows","briefWriteVerdict"],
}, {
  // PO human test 24 Dec: the download bars against the bytes received (J1.a row 3, J3.a/J3.b rows 9–10).
  helperFile:'tests/live/helpers/rwtDownloadBar.ts',testFile:'tests/unit/rwtPracticeConsent1882.test.ts',
  callables:["familyBytes","judgeDownloadBar","installBarRecorderInPage","stopBarRecorderInPage","startBarRecorder"],
}, {
  // The test label a live run puts on the public pages it opens by address, through its own unit consumer. The live fixtures that
  // attach it are source contracts only.
  helperFile:'tests/live/helpers/rwtTestVisit.ts',testFile:'tests/unit/rwtTestVisit.test.ts',
  callables:["labelledTestUrl","labelTestVisits"],
}]);
export const HELPER_CONFIG = 'scripts/efficacy-helper-vitest.config.mjs';

export function registeredHelper(file) {
  return HELPER_CONTRACTS.find(contract => contract.helperFile === file);
}

function callableDeclarations(ts,parsed,name) {
  const declarations=[];
  const qualified=/^([A-Za-z_$][\w$]*)#([A-Za-z_$][\w$]*)$/.exec(name);
  for(const node of parsed.statements) {
    if(qualified) {
      if(ts.isClassDeclaration(node) && node.name?.text===qualified[1]) {
        for(const member of node.members) {
          if(ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)
            && member.name.text===qualified[2] && member.body
            && !member.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.StaticKeyword))declarations.push(member);
        }
      }
      continue;
    }
    if(ts.isFunctionDeclaration(node) && node.name?.text===name && node.body)declarations.push(node);
    if(ts.isVariableStatement(node))for(const item of node.declarationList.declarations) {
      if(ts.isIdentifier(item.name) && item.name.text===name && item.initializer && ts.isArrowFunction(item.initializer)) {
        declarations.push(item.initializer);
      }
    }
  }
  return declarations;
}

// Applicability selects an executable registered edge; it never grants credit.
// Unsupported baseline/partial shapes remain required, explicitly unqualified
// inputs in the producer and the independent coverage inventory.
export function helperApplicability(root,file) {
  const contract=registeredHelper(file);
  if(!contract) return {supported:false,reason:'unregistered helper'};
  try {regularFile(root,contract.helperFile);} catch {return {supported:false,reason:'helper source unavailable or aliased'};}
  try {regularFile(root,contract.testFile);} catch {return {supported:false,reason:`registered consumer unavailable: ${contract.testFile}`};}
  try {
    const ts=createRequire(path.join(root,'package.json'))('typescript');
    const parsed=ts.createSourceFile(file,fs.readFileSync(path.join(root,file),'utf8'),ts.ScriptTarget.Latest,true);
    if(parsed.parseDiagnostics.length) return {supported:false,reason:'unknown helper syntax'};
    for(const name of contract.callables) {
      const declarations=callableDeclarations(ts,parsed,name);
      if(declarations.length!==1) return {supported:false,reason:`registered callable unavailable or ambiguous: ${name}`};
    }
    return {supported:true};
  } catch {return {supported:false,reason:'helper applicability could not be established'};}
}

function regularFile(root, relative) {
  if (!relative || path.isAbsolute(relative) || relative.includes('\\') || path.posix.normalize(relative) !== relative
    || relative.startsWith('../')) throw new Error('Invalid helper evidence path');
  const target = path.join(root, relative);
  if (!fs.lstatSync(target).isFile() || fs.realpathSync(target) !== target) throw new Error('Aliased helper source path');
  return target;
}

export function helperRuntimeIdentity(root) {
  const require = createRequire(path.join(root, 'package.json'));
  const packages = ['@vitest/coverage-v8', 'jsdom', '@jridgewell/trace-mapping', 'typescript','vite','esbuild','vite-node'].map(name => {
    const location = require.resolve(`${name}/package.json`);
    const bytes = fs.readFileSync(location);
    return {name, version: JSON.parse(bytes).version, packageSha256: hash(bytes),
      entrySha256: hash(fs.readFileSync(require.resolve(name)))};
  });
  if (packages[0].version !== '3.2.4') throw new Error('Unsupported helper coverage provider');
  const provider = fs.realpathSync(require.resolve('@vitest/coverage-v8/dist/provider.js'));
  const bytes = fs.readFileSync(provider);
  const code = bytes.toString('utf8');
  // In pinned 3.2.4 the legacy converter and its helpers are embedded here,
  // not an independently installed v8-to-istanbul package. Bind the actual
  // resolved implementation, including the provider's patched constructor.
  const first = 'var convertSourceMap = {};';
  const last = 'var v8ToIstanbul = /*@__PURE__*/getDefaultExportFromCjs(v8ToIstanbulExports);';
  const call = 'const converter = v8ToIstanbul(filename, wrapperLength, sources, undefined, this.options.ignoreEmptyLines);';
  const begin = code.indexOf(first);
  const end = code.indexOf(last) + last.length;
  if (begin < 0 || end <= begin || code.split(first).length !== 2 || code.split(last).length !== 2
    || code.split(call).length !== 2) throw new Error('Unsupported embedded helper converter layout');
  const converter = {kind:'embedded-legacy-v8-to-istanbul', providerModule:'@vitest/coverage-v8/dist/provider.js',
    providerVersion:packages[0].version, startByte:Buffer.byteLength(code.slice(0,begin)),
    endByte:Buffer.byteLength(code.slice(0,end)), sha256:hash(code.slice(begin,end))};
  const normalizer=rangeNormalizer(root);
  const client=fs.readFileSync(require.resolve('vite-node/client'),'utf8');
  const suffix='\n}}';
  if(packages.at(-1).version!=='3.2.4' || !client.includes('${transformed}'+JSON.stringify(suffix).slice(1,-1))) throw new Error('Unsupported helper module wrapper');
  return {packages, providerSha256: hash(bytes), converter,normalizer:normalizer.identity,
    wrapper:{package:'vite-node',version:'3.2.4',clientSha256:hash(client),suffixLength:suffix.length}};
}

function rangeNormalizer(root) {
  const require=createRequire(path.join(root,'package.json'));
  const provider=fs.realpathSync(require.resolve('@vitest/coverage-v8/dist/provider.js'));
  const providerRequire=createRequire(provider);
  const entry=fs.realpathSync(providerRequire.resolve('@bcoe/v8-coverage'));
  const packageFile=providerRequire.resolve('@bcoe/v8-coverage/package.json');
  const metadata=fs.readFileSync(packageFile);
  if(JSON.parse(metadata).version!=='1.0.2') throw new Error('Unsupported helper range normalizer');
  const directory=path.dirname(entry);
  const sources=fs.readdirSync(directory).filter(file=>file.endsWith('.js')).sort().map(file=>{
    const target=path.join(directory,file);
    if(!fs.lstatSync(target).isFile() || fs.realpathSync(target)!==target) throw new Error('Aliased helper normalizer');
    return {file,sha256:hash(fs.readFileSync(target))};
  });
  return {merge:providerRequire('@bcoe/v8-coverage').mergeProcessCovs,
    identity:{name:'@bcoe/v8-coverage',version:'1.0.2',packageSha256:hash(metadata),sources}};
}

export function validateRawHelperFunctions(functions,maxOffset=Number.MAX_SAFE_INTEGER) {
  if(!Array.isArray(functions) || !functions.length || !Number.isSafeInteger(maxOffset) || maxOffset<1) throw new Error('Malformed raw helper function inventory');
  const roots=new Map();
  for(const fn of functions) {
    if(typeof fn?.functionName!=='string' || typeof fn.isBlockCoverage!=='boolean'
      || !Array.isArray(fn.ranges) || !fn.ranges.length || !fn.isBlockCoverage && fn.ranges.length!==1) throw new Error('Malformed raw helper function');
    const seen=new Set(),stack=[];
    let previousStart=-1;
    for(const range of fn.ranges) {
      const {startOffset:start,endOffset:end,count}=range;
      if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(count)
        || start<0 || end<=start || end>maxOffset || count<0 || start<previousStart) throw new Error('Malformed raw helper range/count');
      const key=`${start}:${end}`;
      if(seen.has(key)) throw new Error('Duplicate raw helper span');
      if(stack.length) {
        while(stack.length && start>=stack.at(-1).endOffset) stack.pop();
        const parent=stack.at(-1);
        if(!parent || start<parent.startOffset || end>parent.endOffset
          || parent.count===0 && count!==0) throw new Error('Malformed raw helper nesting/count');
      } else if(seen.size) throw new Error('Malformed raw helper root ordering');
      seen.add(key);stack.push(range);previousStart=start;
    }
    const top=fn.ranges[0],key=`${top.startOffset}:${top.endOffset}`;
    if(roots.has(key)) throw new Error('Duplicate raw helper function span');
    roots.set(key,{name:fn.functionName,count:top.count});
  }
  return roots;
}

export function normalizedHelperWorkerFunctions(root,result,maxOffset=Number.MAX_SAFE_INTEGER) {
  // Replay the provider's real pre-remap merge on an untouched single-worker
  // payload. Adjacent equal-count branches may coalesce; counts may not change.
  if(!Array.isArray(result) || result.length!==1) throw new Error('Malformed raw helper script inventory');
  const roots=validateRawHelperFunctions(result[0]?.functions,maxOffset);
  const normalized=rangeNormalizer(root).merge([{result:[]},{result:structuredClone(result)}]);
  if(normalized.result.length!==1) throw new Error('Wrong helper normalization input');
  const functions=normalized.result[0].functions;
  if(functions.length!==roots.size || functions.some(fn=>{
    const top=fn.ranges[0],raw=roots.get(`${top.startOffset}:${top.endOffset}`);
    return !raw || raw.name!==fn.functionName || raw.count!==top.count;
  })) throw new Error('Normalized helper call count differs from raw root');
  return functions;
}

export function helperSourceBinding(root, contract) {
  const files = [contract.helperFile, contract.testFile, HELPER_CONFIG,
    'frontend/vitest.config.mjs', 'scripts/coverage-thresholds.mjs',
    'scripts/lib/helperExecutionEvidence.mjs', 'pnpm-lock.yaml'];
  const setupFiles = fs.existsSync(path.join(root,'frontend/tests/setup.ts')) ? ['frontend/tests/setup.ts'] : [];
  files.push(...setupFiles);
  const sources = files.map(file => ({file, sha256: hash(fs.readFileSync(regularFile(root, file)))}));
  const source = fs.readFileSync(regularFile(root, contract.helperFile), 'utf8');
  // V8 remapping can set ignored function counters to 1 without a call.
  if (/\b(?:c8|v8|istanbul)\s+ignore\b/.test(source)) throw new Error('Coverage-ignore helper source is not supported');
  return {sources, runtime: helperRuntimeIdentity(root), callables: contract.callables, setupFiles};
}

export function helperCoverageOptions(root, binding) {
  if (!binding?.helper || !path.isAbsolute(binding.coverageDirectory || '')
    || !binding.coverageDirectory.startsWith(`${root}${path.sep}`)) throw new Error('Missing helper phase coverage directory');
  return {enabled: true, provider: 'custom',
    customProviderModule: path.join(root, 'scripts/lib/helperExecutionEvidence.mjs'),
    include: [binding.helper.helperFile], exclude: [], extension: ['.ts', '.js', '.mjs'],
    reporter: ['json'], reportsDirectory: binding.coverageDirectory,
    reportOnFailure: true, clean: true, cleanOnRerun: true, all: false,
    allowExternal: false, excludeAfterRemap: true, ignoreEmptyLines: false,
    ignoreClassMethods: [], experimentalAstAwareRemapping: false,
    // This dedicated callable-evidence phase is not the global percentage gate.
    // Its positive callable and provenance requirements are enforced by the consumer.
    thresholds: undefined};
}

const phaseBinding = () => {
  const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING || 'null');
  if (!binding?.helper || !binding.phaseId) throw new Error('Missing bound helper coverage phase');
  return binding;
};

// Wrap the installed V8 provider rather than implementing a second test harness.
// The worker hook tags its actual inspector result; the main provider hook retains
// that RPC payload and the exact pre-remap code/map/functions from the same phase.
export default {
  async startCoverage(options) {
    const {default: v8} = await import('@vitest/coverage-v8');
    return v8.startCoverage(options);
  },
  async stopCoverage(options) {
    const {default: v8} = await import('@vitest/coverage-v8');
    return v8.stopCoverage(options);
  },
  async takeCoverage(options) {
    const {default: v8} = await import('@vitest/coverage-v8');
    const binding = phaseBinding();
    const coverage = await v8.takeCoverage(options);
    return {...coverage, helperProducer: {workerPid: process.pid,
      phaseId: binding.phaseId, bindingSha256: hash(JSON.stringify(binding))}};
  },
  async getProvider() {
    const {default: v8} = await import('@vitest/coverage-v8');
    const provider = await v8.getProvider();
    // Vitest sends resolveOptions().provider to workers. Leaving the delegate's
    // name as 'v8' would silently select its unwrapped worker module.
    provider.name = 'custom';
    const binding = phaseBinding();
    const actualRuntime = helperRuntimeIdentity(binding.cwd);
    if (JSON.stringify(actualRuntime) !== JSON.stringify(binding.helper.sourceBinding.runtime)) throw new Error('Helper converter runtime changed');
    const frames = [];
    const conversions = [];
    const originalSuite = provider.onAfterSuiteRun.bind(provider);
    provider.onAfterSuiteRun = meta => {
      if (!meta.coverage?.helperProducer) throw new Error('Helper coverage did not originate in the bound worker');
      const expected = path.join(binding.cwd, binding.helper.testFile);
      if (meta.testFiles?.length !== 1 || ![expected,binding.helper.testFile].includes(meta.testFiles[0])
        || fs.realpathSync(meta.testFiles[0]) !== expected) throw new Error('Wrong helper worker consumer');
      frames.push({testFiles: [expected], rawTestFiles: meta.testFiles, transformMode: meta.transformMode,
        producer: meta.coverage.helperProducer,
        result: structuredClone(meta.coverage.result.filter(item => item.url === new URL(`file://${path.join(binding.cwd, binding.helper.helperFile)}`).href))});
      return originalSuite(meta);
    };
    const originalConvert = provider.v8ToIstanbul.bind(provider);
    provider.v8ToIstanbul = async (filename, wrapperLength, sources, functions) => {
      if (fileURLToPath(filename) === path.join(binding.cwd, binding.helper.helperFile)) {
        const input = {filename, wrapperLength, sources: structuredClone(sources), functions: structuredClone(functions)};
        input.beforeRemap = {originalSourceSha256:hash(sources.originalSource),generatedSourceSha256:hash(sources.source),
          sourceMapSha256:hash(JSON.stringify(sources.sourceMap)),functionsSha256:hash(JSON.stringify(functions))};
        // Capture bytes before the provider remaps them; never reconstruct a map
        // later from expected output or a neighboring test's coverage summary.
        const converted = await originalConvert(filename, wrapperLength, sources, functions);
        conversions.push({...input, converted});
        return converted;
      }
      return originalConvert(filename, wrapperLength, sources, functions);
    };
    const originalReports = provider.generateReports.bind(provider);
    provider.generateReports = async (...args) => {
      await originalReports(...args);
      const payload = {schemaVersion: 1, bindingSha256: hash(JSON.stringify(binding)),
        phaseId: binding.phaseId, frames, conversions,
        report: JSON.parse(fs.readFileSync(path.join(binding.coverageDirectory,'coverage-final.json'),'utf8')),
        options: {include: provider.options.include, exclude: provider.options.exclude,
          reporter: provider.options.reporter, reportsDirectory: provider.options.reportsDirectory,
          reportOnFailure: provider.options.reportOnFailure, ignoreClassMethods: provider.options.ignoreClassMethods,
          experimentalAstAwareRemapping: provider.options.experimentalAstAwareRemapping,
          converter:actualRuntime,remappingMode:'legacy-v8-to-istanbul'}};
      fs.writeFileSync(path.join(binding.coverageDirectory, 'helper-raw.json'), JSON.stringify(payload));
    };
    return provider;
  },
};

export function validateHelperCoverage(raw, binding, root) {
  const contract = registeredHelper(binding?.helper?.helperFile);
  if (!contract || contract.testFile !== binding.helper.testFile) throw new Error('Unregistered helper/consumer edge');
  if(!helperApplicability(root,contract.helperFile).supported) throw new Error('Unavailable helper execution route');
  if (!path.isAbsolute(binding.cwd || '') || path.normalize(binding.cwd) !== binding.cwd
    || path.dirname(binding.coverageDirectory || '') !== binding.cwd
    || !path.basename(binding.coverageDirectory).startsWith('.helper-coverage-')) throw new Error('Aliased helper phase path');
  const expected = helperSourceBinding(root, contract);
  if (JSON.stringify(binding.helper.sourceBinding) !== JSON.stringify(expected)) throw new Error('Stale helper source/config/runtime binding');
  if (raw?.schemaVersion !== 1 || raw.phaseId !== binding.phaseId
    || raw.bindingSha256 !== hash(JSON.stringify(binding))) throw new Error('Wrong helper phase identity');
  const options = raw.options;
  if (!options || JSON.stringify(options.include) !== JSON.stringify([contract.helperFile])
    // Vitest excludes its selected test include from coverage automatically.
    || JSON.stringify(options.exclude) !== JSON.stringify([...expected.setupFiles,contract.testFile]) || JSON.stringify(options.reporter) !== '[["json",{}]]'
    || options.reportsDirectory !== binding.coverageDirectory || options.reportOnFailure !== true
    || JSON.stringify(options.ignoreClassMethods) !== '[]' || options.experimentalAstAwareRemapping !== false
    || JSON.stringify(options.converter) !== JSON.stringify(expected.runtime) || options.remappingMode !== 'legacy-v8-to-istanbul') {
    throw new Error('Wrong resolved helper coverage configuration');
  }
  if (raw.frames?.length !== 1 || raw.conversions?.length !== 1) throw new Error('Missing/duplicate helper worker or map');
  const frame = raw.frames[0];
  const producer = frame.producer;
  if (!Number.isInteger(producer?.workerPid) || producer.workerPid <= 0 || producer.phaseId !== binding.phaseId
    || producer.bindingSha256 !== raw.bindingSha256
    || JSON.stringify(frame.testFiles) !== JSON.stringify([path.join(binding.cwd, contract.testFile)])
    || frame.rawTestFiles?.length !== 1 || ![contract.testFile,path.join(binding.cwd,contract.testFile)].includes(frame.rawTestFiles[0])
    || !['web', 'ssr'].includes(frame.transformMode) || frame.result?.length !== 1) throw new Error('Wrong helper worker provenance');
  const conversion = raw.conversions[0];
  const filename = path.join(binding.cwd, contract.helperFile);
  if (conversion.filename !== new URL(`file://${filename}`).href || frame.result[0].url !== conversion.filename
    || !Number.isInteger(conversion.wrapperLength) || conversion.wrapperLength < 0
    || (frame.result[0].startOffset ?? 0)!==conversion.wrapperLength
    || typeof conversion.sources?.source!=='string') throw new Error('Helper raw range/worker mismatch');
  const rawMaximum=conversion.sources.source.length+conversion.wrapperLength
    +(conversion.wrapperLength?expected.runtime.wrapper.suffixLength:0);
  if(JSON.stringify(conversion.functions)!==JSON.stringify(normalizedHelperWorkerFunctions(root,frame.result,rawMaximum))) throw new Error('Helper raw range/worker mismatch');
  const source = fs.readFileSync(regularFile(root, contract.helperFile), 'utf8');
  const sources = conversion.sources;
  const map = sources?.sourceMap?.sourcemap;
  if (sources?.originalSource !== source || typeof sources?.source !== 'string' || !sources.source
    || map?.version !== 3 || typeof map.mappings !== 'string' || !map.mappings || (map.ignoreList?.length ?? 0) > 0
    || JSON.stringify(map.sources) !== JSON.stringify([conversion.filename])
    || JSON.stringify(map.sourcesContent) !== JSON.stringify([source])) throw new Error('Invalid/incomplete helper source map');
  if (JSON.stringify(conversion.beforeRemap) !== JSON.stringify({originalSourceSha256:hash(source),generatedSourceSha256:hash(sources.source),
    sourceMapSha256:hash(JSON.stringify(sources.sourceMap)),functionsSha256:hash(JSON.stringify(conversion.functions))})) {
    throw new Error('Helper source/map identity changed after pre-remap capture');
  }
  const require = createRequire(path.join(root, 'package.json'));
  const ts = require('typescript');
  const {TraceMap, originalPositionFor,generatedPositionFor,GREATEST_LOWER_BOUND,LEAST_UPPER_BOUND} = require('@jridgewell/trace-mapping');
  const parsed = ts.createSourceFile(contract.helperFile, source, ts.ScriptTarget.Latest, true);
  const trace = new TraceMap(map);
  const mapped = conversion.converted?.[filename];
  if (!mapped || mapped.path !== filename) throw new Error('Wrong remapped helper path');
  if (JSON.stringify(raw.report) !== JSON.stringify(conversion.converted)) throw new Error('Helper JSON reporter differs from captured remapping');
  const originalAt = offset => {
    const prefix = sources.source.slice(0, offset).split('\n');
    return originalPositionFor(trace, {line: prefix.length, column: prefix.at(-1).length});
  };
  const sourceLines = source.split('\n');
  const generatedPoint=offset=>{
    const lines=sources.source.slice(0,Math.max(0,Math.min(offset,sources.source.trimEnd().length))).split('\n');
    return {line:lines.length,column:lines.at(-1).length};
  };
  const tryBoth=point=>{
    let result=originalPositionFor(trace,{...point,bias:GREATEST_LOWER_BOUND});
    if(result.line===null) result=originalPositionFor(trace,{...point,bias:LEAST_UPPER_BOUND});
    const minimum=originalPositionFor(trace,{line:point.line,column:0,bias:GREATEST_LOWER_BOUND});
    return minimum.line>result.line?minimum:result;
  };
  // Replay the pinned legacy converter's original-start/original-end mapping.
  // AST bounds below remain independent checks; an alternate plausible AST
  // column cannot replace the exact column established by this raw V8 range.
  const mappedSpan=range=>{
    const startPoint=generatedPoint(range.startOffset-conversion.wrapperLength);
    const endPoint=generatedPoint(range.endOffset-conversion.wrapperLength);
    const start=tryBoth(startPoint);
    const beforeEnd=tryBoth({line:endPoint.line,column:Math.max(endPoint.column-1,1)});
    if(start.source!==conversion.filename || beforeEnd.source!==conversion.filename) throw new Error('Unmapped helper callable boundary');
    const afterEnd=generatedPositionFor(trace,{source:beforeEnd.source,line:beforeEnd.line,column:beforeEnd.column+1,bias:LEAST_UPPER_BOUND});
    let end=afterEnd.line===null || originalPositionFor(trace,afterEnd).line!==beforeEnd.line
      ? {...beforeEnd,column:Infinity}:originalPositionFor(trace,afterEnd);
    if(start.line===end.line && start.column===end.column) {
      end=originalPositionFor(trace,{...endPoint,bias:LEAST_UPPER_BOUND});end.column--;
    }
    const clamp=point=>({line:point.line,column:Math.min(point.column,sourceLines[point.line-1]?.length ?? -1)});
    return {start:clamp(start),end:clamp(end)};
  };
  const before = (a,b) => a.line < b.line || (a.line === b.line && a.column < b.column);
  const executed = [];
  for (const name of contract.callables) {
    const declarations=callableDeclarations(ts,parsed,name);
    const declaration=declarations.length===1?declarations[0]:null;
    const runtimeName=name.includes('#')?name.split('#')[1]:name;
    const start = declaration && parsed.getLineAndCharacterOfPosition(declaration.getStart(parsed));
    const end = declaration && parsed.getLineAndCharacterOfPosition(declaration.end);
    // A class-qualified contract cannot borrow a same-named method from another class.
    // Disambiguate only with the retained raw range's independently replayed source map.
    const insideDeclaration = span => start && end && span.start.line >= start.line+1
      && span.end.line <= end.line+1
      && (span.start.line !== start.line+1 || span.start.column >= start.character)
      && (span.end.line !== end.line+1 || span.end.column <= end.character);
    const functions = conversion.functions.filter(fn => fn.functionName === runtimeName
      && (!name.includes('#') || fn.ranges?.length && insideDeclaration(mappedSpan(fn.ranges[0]))));
    if (!declaration?.body || functions.length !== 1) throw new Error(`Missing/ambiguous helper callable: ${name}`);
    const fn = functions[0];
    if (fn.isBlockCoverage !== true || !fn.ranges?.length || fn.ranges[0].count <= 0) throw new Error(`Uncalled helper: ${name}`);
    for (const range of fn.ranges) {
      if (!Number.isInteger(range.count) || range.count < 0 || !Number.isInteger(range.startOffset)
        || !Number.isInteger(range.endOffset) || range.startOffset < conversion.wrapperLength
        || range.endOffset <= range.startOffset || range.endOffset - conversion.wrapperLength > sources.source.length) {
        throw new Error('Invalid helper executable range');
      }
      if (range.startOffset < fn.ranges[0].startOffset || range.endOffset > fn.ranges[0].endOffset) {
        throw new Error('Helper nested range escapes its callable');
      }
    }
    for (const range of fn.ranges) {
      for (const offset of [range.startOffset, range.endOffset - 1]) {
        const original = originalAt(offset - conversion.wrapperLength);
        if (original.source !== conversion.filename || original.line === null || original.column === null
          || original.line < start.line + 1 || original.line > end.line + 1
          || original.column < 0 || original.column > (source.split('\n')[original.line - 1]?.length ?? -1)) {
          throw new Error('Helper callable source-map range mismatch');
        }
      }
    }
    const entries = Object.entries(mapped.fnMap || {}).filter(([, value]) => value.name === runtimeName
      && (!name.includes('#') || value.loc && insideDeclaration(value.loc)));
    if (entries.length !== 1 || !(mapped.f?.[entries[0][0]] > 0)) throw new Error(`Helper remapped callable not executed: ${name}`);
    if (mapped.f[entries[0][0]] !== fn.ranges[0].count) throw new Error('Remapped helper count contradicts raw worker count');
    const location = entries[0][1].loc;
    const expectedLocation=mappedSpan(fn.ranges[0]);
    const keyword = declaration.getChildren(parsed).find(node => node.kind === ts.SyntaxKind.FunctionKeyword);
    const bodyStart = parsed.getLineAndCharacterOfPosition(declaration.body.getStart(parsed));
    const bodyEnd = parsed.getLineAndCharacterOfPosition(declaration.body.end);
    // The pinned legacy converter maps transformed async declarations to the
    // declaration start (including export), not the inner function keyword.
    // Accept that exact AST boundary only for an actual async declaration.
    const asyncDeclaration=(ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration))
      && declaration.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.AsyncKeyword);
    const functionStart = keyword ? parsed.getLineAndCharacterOfPosition(asyncDeclaration?declaration.getStart(parsed):keyword.getStart(parsed))
      : declaration && ts.isArrowFunction(declaration) ? parsed.getLineAndCharacterOfPosition(declaration.getStart(parsed))
        : ts.isMethodDeclaration(declaration) ? parsed.getLineAndCharacterOfPosition(asyncDeclaration?declaration.getStart(parsed):declaration.name.getStart(parsed)) : null;
    const typedArrow=ts.isArrowFunction(declaration) && (declaration.type || declaration.parameters.some(parameter=>parameter.type));
    const parameterStart=typedArrow && declaration.parameters[0]
      ? parsed.getLineAndCharacterOfPosition(declaration.parameters[0].getStart(parsed)):null;
    // The pinned converter can end any arrow initializer at its statement's terminal ';' (typed or not, e.g. a
    // variable-annotated `const f:Factory=a=>{...};`). Only that single exact character is admitted, and the span must
    // still equal the replayed raw V8 range (expectedLocation) below.
    const statement=ts.isArrowFunction(declaration) && declaration.parent?.parent?.parent;
    const statementEnd=statement && ts.isVariableStatement(statement)
      && source.slice(declaration.end,statement.end)===';'
      ? parsed.getLineAndCharacterOfPosition(statement.end):null;
    const samePoint=(point,position)=>position && point.line===position.line+1 && point.column===position.character;
    const exactStart=samePoint(location?.start || {},functionStart)
      || parameterStart?.line===functionStart?.line && samePoint(location?.start || {},parameterStart);
    const exactEnd=samePoint(location?.end || {},bodyEnd) || samePoint(location?.end || {},statementEnd);
    const validPoint = point => Number.isInteger(point?.line) && point.line >= 1 && point.line <= sourceLines.length
      && Number.isInteger(point.column) && point.column >= 0 && point.column <= sourceLines[point.line - 1].length;
    if (!location || !Number.isInteger(location.start?.line) || !Number.isInteger(location.end?.line)
      || location.start.line < start.line + 1 || location.end.line > end.line + 1 || location.end.line < location.start.line
      || !Number.isInteger(location.start?.column) || !Number.isInteger(location.end?.column)
      || !validPoint(location.start) || !validPoint(location.end) || !before(location.start,location.end)
      || JSON.stringify(location)!==JSON.stringify(expectedLocation)
      || !functionStart || !exactStart || !exactEnd
      || before({line:bodyStart.line + 1,column:bodyStart.character},location.start)) {
      throw new Error(`Invalid remapped callable span: ${name}`);
    }
    executed.push({name, rawRanges: fn.ranges, sourceRange: {start, end}, remapped: entries[0][1], count: mapped.f[entries[0][0]]});
  }
  return {helperFile: contract.helperFile, consumer: contract.testFile,
    sourceSha256: hash(source), mapSha256: hash(JSON.stringify(map)), rawSha256: hash(JSON.stringify(raw)), executed};
}
