import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {HELPER_CONTRACTS, registeredHelper, helperRuntimeIdentity, helperSourceBinding, helperCoverageOptions, validateHelperCoverage,normalizedHelperWorkerFunctions,validateRawHelperFunctions} from '../../scripts/lib/helperExecutionEvidence.mjs';
import {runVitestHelperExecution,runVitestExecution,dependencyPaths} from '../../scripts/run-test-efficacy.mjs';
import {executionContext, validateVitestExecution,executionRoute,executionCoverage,changedEvidencePaths,readCurrentQuality,selectExecutionContracts} from '../../scripts/lib/testExecutionEvidence.mjs';
import {TEST_EFFICACY_CONTRACTS,MEANINGFUL_COVERAGE_MANIFEST} from '../../scripts/lib/softwareQualityEvidenceQualification.mjs';
const {test} = process.env.NODE_TEST_CONTEXT ? await import('node:test') : await import('vitest');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// This synthetic consumer imports rwtMarkerObserver; unrelated registry entries may move.
const contract = registeredHelper('tests/live/helpers/rwtMarkerObserver.ts');
assert.ok(contract, 'Synthetic fixture requires the registered rwtMarkerObserver helper');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

const AHT1811_HELPERS=[
  ['tests/live/helpers/rwtSingleCoachingProof.ts','tests/unit/rwtSingleCoachingProof.test.ts',['singleCoachingProof','armOneCoachingProviderBoundary','observeWithinRepeatCutoff']],
  ['tests/live/helpers/feedbackAttemptLedger.ts','tests/unit/feedbackBoundedWrites.test.ts',["stableDraftSha","capDecision","isNamedIdempotencyReplay","syntheticRejection","feedbackCapVerdict","feedbackLedgerVerdict","stickyFinalVerdict","writeFeedbackAttemptRows","feedbackLegRecovered","feedbackLegRows","finalIsolationVerdict","withoutFaultLegSubmits"]],
  ['tests/live/helpers/feedbackFence.ts','tests/unit/feedbackFence1811.test.ts',["fenceRunKey","verifyFeedbackFence","openFeedbackFence","closeFeedbackFence","cleanFeedbackFence","cleanAndVerifyFeedbackFence","fenceCleanupVerdict","JourneyFeedbackFence#open","JourneyFeedbackFence#openRow","JourneyFeedbackFence#stopWriter","JourneyFeedbackFence#close","JourneyFeedbackFence#cleanRow"]],
  ['tests/live/helpers/feedbackDiagnosticRef.ts','tests/unit/feedbackDiagnosticRef1539.test.ts',["readStoredDiagnosticRef","noSessionBindingVerdict","olderTakeBindingVerdict","classifyInsertBody","writeNoSessionReportRows","writeOlderTakeReportRows","writeOlderTakeBindingRow"]],
  ['tests/live/helpers/feedbackNoSessionCleanup.ts','tests/unit/feedbackNoSessionCleanup.test.ts',["noSessionWriteUncertainty"]],
  ['tests/live/helpers/feedbackRecoveryInventory.ts','tests/unit/feedbackBoundedWrites.test.ts',["verifyRecoveryStore","recoveryFileName","recordDurably","settleRecoveryInventory","readRecoveryInventory","unresolvedAttempts","recoverFromInventory"]],
  ['tests/live/helpers/feedbackReportCleanup.ts','tests/unit/feedbackBoundedWrites.test.ts',["mergeCapture","captureRunReports","writeUncertainty","zeroResidueVerdict","cleanupRunReports","zeroResidueNotRun"]],
  ['tests/live/helpers/rwtAdverseRecovery.ts','tests/unit/rwtAdverseRecovery.test.ts',["isRecoveryControl","retrySetupOutcome","recoverySavedVerdict","savedTranscriptDigest","reopenProgressTake","reviewReopenVerdict","betweenFilesFailureVerdict",
    "bytesCounted","betweenFilesGate","attemptPhase","phaseAcrossPendingStart","runBetweenFilesFault","offlineNotExercisedVerdict","coldTakeSettledVerdict","unprovenRestoreVerdict","faultUnprovenRecoveryVerdict",
    "shownFailureVerdict","shownFailureSettled","pollShownFailure","worstVerdict"]],
  // AHT-14 (#1868; J7.c option B): the attempt's model files and the held next file behind the offline gate.
  ['tests/live/helpers/rwtAdverse.ts','tests/unit/rwtAdverseRecovery.test.ts',["downloadFailureVerdict","ModelTransferTracker#startAttempt","ModelTransferTracker#armFault","ModelTransferTracker#disarm",
    "ModelTransferTracker#onRequest","ModelTransferTracker#onFinished","ModelTransferTracker#onFailed","ModelTransferTracker#stateOf",
    "ModelTransferTracker#snapshot","ModelTransferTracker#onResponse","ModelTransferTracker#finishedForNext","BetweenFilesHold#startAttempt","BetweenFilesHold#onRoute","BetweenFilesHold#held","BetweenFilesHold#release",
    "BetweenFilesHold#releaseAll"]],
  // J7.c option B (#1941): the isolated build refuses while a repo-root dotenv file exists.
  ['tests/e2e/helpers/isolatedBuildDotenv.ts','tests/unit/j7cIsolatedBuildDotenv.test.ts',["rootDotenvFiles","assertNoRootDotenv"]],
  ['tests/live/helpers/rwtFocusEditCancel.ts','tests/unit/rwtFocusEditCancel.test.ts',["editCancelVerdict"]],
  // #1882: the Focus switch take on the live clock and the rail settled on actual rows.
  ['tests/live/helpers/rwtLiveTimedTake.ts','tests/unit/rwtFocusSwitchLiveClock1882.test.ts',["readRailRowCount","railSettled"]],
  ['tests/live/helpers/rwtLiveTakeMonitor.ts','tests/unit/rwtLiveTakeMonitor1882.test.ts',["installTakeMonitor","readTakeMonitorInPage","disposeTakeMonitorInPage","armTakeMonitor","readTakeMonitor","disposeTakeMonitor","firstLiveEdge","firstBreakAfter","holdMeasuredLiveTake","stopGuardVerdict","guardedStopInPage","guardedStopClick","stopMeasuredTake","stopMonitoredTake","awaitTakeOutcome","takeOutcomeOf","liveTakeVerdict","savedTakeBinding","takeEvidenceRows"]],
  ['tests/live/helpers/benchmark-utils.ts','tests/unit/rwtStopClickCallback1258.test.ts',["confirmBenchmarkStopped"]],
  ['tests/live/helpers/rwtPracticeConsent.ts','tests/unit/rwtPracticeConsent1882.test.ts',["consentModeFrom","privacyBuildOf","privacyChoiceVerdict","aiControlsVerdict","answerPracticePrivacyPrompt","consentReadbackVerdict","readPracticeChoice","probePrivacyTable","settlePracticeConsent","fixedConsentBeforeStartVerdict","settleFixedConsentOnPractice","captureConsentGate","promptPreStateVerdict"]],
  ['tests/live/helpers/rwtCoachingOff.ts','tests/unit/rwtCoachingOff1897.test.ts',["reviewModeOf","expectedSavedFocus","savedFocusMatches","coachingOffVerdict","offBackReloadVerdict","offAnalyticsRows","readSavedFocusStatuses","readCoachingOffAfterStop","readOffRestoredView","analyticsOffThroughActions","offNoCoachingVerdict","offRepeatVerdict"]],
  ['tests/live/helpers/rwtFocusNextMarker.ts','tests/unit/rwtFocusNextMarker.test.ts',["expectedNextMarker","nextPointMarkedVerdict","sampleFocusRail"]],
  ['tests/live/helpers/rwtFocusOpenMicIsolation.ts','tests/unit/rwtFocusOpenMicIsolation.test.ts',["openMicIsolationVerdict"]],
  ['tests/live/helpers/rwtFocusPresentation.ts','tests/unit/rwtFocusPresentation.test.ts',["focusPresentationRow","focusSignInRow"]],
  ['tests/live/helpers/rwtFocusSameTarget.ts','tests/unit/rwtFocusSameTarget.test.ts',["instructionHash","focusSetHash","expectedSavedAction","focusSameTargetVerdict","readTargetInPage","readReviewStepInPage","readDeviceCheckInPage","readCueInPage"]],
  ['tests/live/helpers/rwtRecoveryFence1593.ts','tests/unit/rwtRecoveryCapture1593.test.ts',['timingIndependentContradiction','recoveryFence1593Verdict']],
  ['tests/live/helpers/rwtFocusSaveIsolation.ts','tests/unit/rwtFocusSaveIsolation.test.ts',["focusDesignedSaves","focusCapturedTakes"]],
  ['tests/live/helpers/rwtFocusTakesDiffer.ts','tests/unit/rwtFocusTakesDiffer.test.ts',["focusTakesDifferRow"]],
  ['tests/live/helpers/rwtLeaveDestinationReady.ts','tests/unit/rwtLeaveDestinationReady.test.ts',["onFocusDestination","leaveDestinationReady","waitForLeaveDestinationReady"]],
  ['tests/live/helpers/rwtNavigationRows.ts','tests/unit/rwtNavigationRows.test.ts',["sessionFactsFromRows","sessionWritesVerdict","historyPreservedVerdict","deepLinkTarget","listedOwnTarget","returnEntryMicVerdict","renderedOwnDetailVerdict","renderedOwnDetailRow"]],
  ['tests/live/helpers/rwtPendingStartRecovery.ts','tests/unit/rwtPendingStartRecovery.test.ts',["recoveryTakePlan","recoveryTakeVerdict"]],
  ['tests/live/helpers/rwtSaveRetryAttempts.ts','tests/unit/rwtSaveRetryAttempts.test.ts',["parseCompletionAttempt","attemptEvidence","completionAttemptsVerdict","exactRetrySaveVerdict","reviewReopenVerdict","transcriptDigest"]],
  ['tests/live/helpers/rwtJ3Evidence.ts','tests/unit/rwtJ3Evidence.test.ts',["focusRepeatChangeVerdict","focusAcceptancePrivacyVerdict","focusSavedTimingVerdict","averagePerPointVerdict","fullyCoveredCountExpected","paceAvailabilityVerdict","paceBasisOf","j3bRepeatReopenVerdict","repeatReviewCard","j3bUpstreamStatus","armJ3bFailureObserver","readJ3bFailureObserver","j3bFallbackStatus","readJ3bSavedPanel"]],
  ['tests/live/helpers/rwtSavedFocusIdentity.ts','tests/unit/rwtJ3Evidence.test.ts',["savedFocusIdentityVerdict"]],
  ['tests/live/helpers/rwtJ4aEvidence.ts','tests/unit/rwtJ4aEvidence.test.ts',["j4aRequestNeverReachedVerdict","j4aOneSaveForAccountVerdict","saveRetryPrivacyVerdict","j4aNoSecondTakeVerdict","j4aPrivacyCleanupVerdict","j4aCoachingGuard","j4aCoachingBlockedVerdict","j4aCoachingBlockedRow"]],
  ['tests/live/helpers/rwtTwoPlaces.ts','tests/unit/rwtTwoPlaces.test.ts',["sameBrowserRefusedVerdict","displacedFenceVerdict"]],
  ['tests/live/helpers/rwtAbandonTakeover.ts','tests/unit/rwtAbandonTakeover1258.test.ts',["pressPrivateStartForLease","releasedVerdict","answerLeaveDialog","leavePromptVerdict","returnStartVerdict","classifyRecoveryClaim","newRowsSince","priorTakeSaved","leftTakeSavedOnce","leftTakeSavedVerdict","recoveryNoticeVerdict","nextTakeOnlyItselfVerdict","modelWorkBeforeRefusal","secondTabBlockedVerdict","leaseRefusalWindowVerdict","takeOverVerdict","noCloudVerdict","takeOverRowsVerdict","toldAtOnceVerdict","mutedMicVerdict","setMicMutedInPage","silentStartSeenInPage","silentStartVerdict","cancelledRepeatVerdict","silenceMicInPage","endSilentMicInPage"]],
  // J1.b D2 (PO 2026-12-20): retention succession and the repeat's audio source, through one unit consumer.
  ['tests/live/helpers/rwtRetentionSuccession.ts','tests/unit/rwtRetentionSuccession.test.ts',["observeRetention","retentionSuccessionVerdict","observeCompletions","coachableFillerTotal","coachingNamesFillers","scriptedChangeVerdict","paceChangeVerdict","savedEndingHeard"]],
  ['tests/live/helpers/rwtRepeatMicSource.ts','tests/unit/rwtRetentionSuccession.test.ts',["armRepeatMicSource","disarmRepeatMicSource","repeatAudioOf"]],
  // J3.b (Sam): the interrupted repeat's coaching request origin and its own unit consumer.
  ['tests/live/helpers/rwtInterruptedCoachingOrigin.ts','tests/unit/rwtInterruptedCoachingOrigin.test.ts',["interruptedCoachingRequestOrigin"]],
  // J8 (PO option B): the per-family analytics diagnostic and its own unit consumer.
  ['tests/live/helpers/j8TelemetryDiagnostic.ts','tests/unit/j8TelemetryDiagnostic.test.ts',["legDiagnostic","lastSend2xxAt","legBindingValid","j8TelemetryDiagnostic"]],
  // Run-owned cleanup (A01): what an Auth re-read proves, through its own unit consumer.
  ['tests/live/helpers/authDeletionRead.ts','tests/unit/authDeletionRead.test.ts',["authUserGoneVerdict"]],
  // Nightly audit Dec 23 (W20): the audit series' changed helpers, each through the unit test that calls it (never UNCOVERED).
  ['tests/billing/user-journey/progressRowValues.ts','tests/unit/nightlySandboxStrengthen.test.ts',["progressRowValuesFailure"]],
  ['tests/billing/user-journey/retryBodyIdentity.ts','tests/unit/nightlySandboxStrengthen.test.ts',["sameJson","retryBodyIdentity"]],
  ['tests/live/helpers/paymentWallRead.ts','tests/unit/nightlySandboxStrengthen.test.ts',["readWall","readSavedDetailWall","withSavedDetail"]],
  ['tests/live/helpers/savedMetricsConsistency.ts','tests/unit/nightlySandboxStrengthen.test.ts',["countTranscriptWords","calculateWpm","savedMetricsConsistency"]],
  ['tests/live/helpers/rwtDeliveryMarkers.ts','tests/unit/rwtDeliveryMarkers.test.ts',["savedFillerRate","savedDeliverySignals","deliveryMarkerVerdict","deliverySignalsVerdict","deliverySaveConfirmed","focusDeliveryAfterSaveVerdict","readSessionRowMarkersInPage"]],
  ['tests/live/helpers/rwtFillerBreakdown.ts','tests/unit/rwtFillerBreakdown1550.test.ts',["readFillerBreakdown","readReviewFillerMarks"]],
  ['tests/live/helpers/rwtFocusCoachingIntegrity.ts','tests/unit/rwtFocusCoachingIntegrity.test.ts',["focusCoachingIntegrityVerdict"]],
  ['tests/live/helpers/rwtFocusDecidedEvent.ts','tests/unit/rwtFocusDecidedEvent.test.ts',["savedResultOf","focusDecidedFieldsOf","savedVerdictsByPosition","focusDecidedEventVerdict","focusDecidedEvidence","focusDecidedDetail"]],
  ['tests/live/helpers/rwtJ3Strengthen.ts','tests/unit/rwtJ3Strengthen.test.ts',["focusDetectionEngineVerdict","notDetectedExplainedVerdict","undetectedPraiseVerdict"]],
  ['tests/live/helpers/rwtFocusAddFillers.ts','tests/unit/rwtFocusAddFillers.test.ts',["armAddFillersObserverInPage","readAddFillersRecordInPage","armAddFillersWatch","focusAddFillersVerdict"]],
  ['tests/live/helpers/saveJournalDenialVerdict.ts','tests/unit/saveJournalDenialVerdict.test.ts',["journalDenialSettledVerdict","canonicalRunKey"]],
  ['tests/live/helpers/saveJournalSweepDenialVerdict.ts','tests/unit/saveJournalSweepDenialVerdict.test.ts',["sweepDenialSettledVerdict"]],
  ['tests/live/helpers/rwtRailByEngine.ts','tests/unit/rwtRailByEngine.test.ts',["legendBeforeVerdict","finalRailByEngineVerdict"]],
  ['tests/live/helpers/rwtLatestScored.ts','tests/unit/rwtHumanTestReturn.test.ts',["readLatestScoredInPage","latestScoredVerdict"]],
  ['tests/live/helpers/rwtRepeatChange.ts','tests/unit/rwtRepeatChange.test.ts',["readRepeatChangeInPage","readRepeatChange","repeatChangeVerdict"]],
  ['tests/live/helpers/rwtFocusToOpenMic.ts','tests/unit/rwtHumanTestReturn.test.ts',["readProductScreenInPage","openMicAfterFocus","focusToOpenMicVerdict"]],
  ['tests/live/helpers/rwtAfterStop.ts','tests/unit/rwtAfterStop.test.ts',["armAfterStopInPage","readAfterStopInPage","armAfterStopWatch","afterStopVerdict"]],
  ['tests/live/helpers/rwtTrackedFillerCount.ts','tests/unit/rwtPrAReviewChecks.test.ts',["trackedCountInPage","trackedCountVerdict"]],
  // Elon's UI review Dec 24 (findings 43-51): each new helper through the unit test that calls it.
  ['tests/live/helpers/rwtSessionImprovementShown.ts','tests/unit/rwtSessionImprovementShown.test.ts',["readImprovementBlocksInPage","shownImprovementOf","expectedSessionImprovement","evaluationWritten","readImprovementScreen",
    "authStorageEntriesInPage","readAfterRecordingImprovement","improvementAfterRecordingVerdict","loadCalc","openBreakdownInPage","readBreakdownInPage","breakdownProblem",
    "digest","transcriptPointsSaved","outOf100Verdict"]],
  ['tests/live/helpers/rwtPdfTruth.ts','tests/unit/rwtPdfTruth.test.ts',["pdfValueOf","pdfFillerTableOf","pdfTruthVerdict","pdfFileNameIsPlain"]],
  ['tests/live/helpers/rwtProgressPageChecks.ts','tests/unit/rwtProgressPageChecks.test.ts',["readRuleMethodInPage","ruleMethodVerdict","readCompareDialogInPage","compareMeasuresVerdict","readGoalCardInPage","goalsVerdict",
    "readPracticeSpellingInPage","practiceSpellingVerdict"]],
  // Nightly audit Dec 24 (human-experience checks): each new helper through the unit test that calls it.
  ['tests/live/helpers/rwtReviewNumbers.ts','tests/unit/rwtAdverseRecovery.test.ts',["readReviewNumbersInPage","formatTimerOf","expectedReviewNumbers","reviewNumbersVerdict","liveReadInPage","livePaceVerdict"]],
  ['tests/live/helpers/rwtLegacyClarityDetail.ts','tests/unit/rwtLegacyClarityDetail.test.ts',["clarityDetailInPage","legacyClarityDetailVerdict"]],
  ['tests/live/helpers/rwtFullTranscript.ts','tests/unit/rwtOrdinaryAuditStrengthen1223.test.ts',["fullTranscriptInPage","fullTranscriptVerdict"]],
  ['tests/live/helpers/rwtProgressOverview.ts','tests/unit/rwtProgressOverview.test.ts',["readProgressOverviewInPage","visibleLabelOf","progressHeaderVerdict","defaultFocusVerdict","cardValuesVerdict","keptFocusVerdict","worstOf","chooseTrackProgress","progressControlsVerdict","exerciseProgressControls"]],
  ['tests/live/helpers/rwtInterruptedShown.ts','tests/unit/rwtInterruptedShown.test.ts',["interruptedItemInPage","interruptedShownVerdict"]],
  ['tests/live/helpers/rwtOpenMicProgressCard.ts','tests/unit/rwtOpenMicProgressCard.test.ts',["progressCardInPage","progressCardVerdict"]],
  ['tests/live/helpers/rwtHomeResume.ts','tests/unit/rwtHomeResume.test.ts',["homeResumeInPage","homeResumeVerdict"]],
  ['tests/live/helpers/rwtCoachingOffLink.ts','tests/unit/rwtAdverse1258.test.ts',["privacyCardInPage","readPrivacyCard","coachingOffLinkVerdict"]],
  ['tests/live/helpers/rwtPraiseSource.ts','tests/unit/rwtJ1aReviewChecks.test.ts',["praiseInPage","praiseSourceVerdict"]],
  ['tests/live/helpers/rwtRepeatOrigin.ts','tests/unit/rwtRepeatOrigin.test.ts',["repeatOriginInPage","readRepeatSavedInPage","repeatOriginVerdict","fillerMapSaved"]],
  // F9 (PO human test Dec 24): Open Mic then Focus Points downloads no model again, through the unit test that calls it.
  ['tests/live/helpers/rwtCheckpointStop.ts','tests/unit/rwtCheckpointStop.test.ts',["atCheckpoint","checkpointSteps","endAtCheckpoint","leaseGoneForCheckpoint","leftTakeSettledForCheckpoint","stopAtCheckpoint"]],
  ['tests/live/helpers/rwtColdSwitch.ts','tests/unit/rwtFinalization1532.test.ts',["pinnedModelCaches","readModelCachesInPage","cacheMarkerOf","readFocusInPage","seenAcross","judgeColdSwitch","runColdSwitch","signedInAs","runtimeRedownloadIsEvidenceOnly","readOwnedBriefRows","briefWriteVerdict"]],
  // PO human test Dec 24: the download bars against the bytes, through the unit test that calls them.
  ['tests/live/helpers/rwtDownloadBar.ts','tests/unit/rwtPracticeConsent1882.test.ts',["familyBytes","judgeDownloadBar","installBarRecorderInPage","stopBarRecorderInPage","startBarRecorder"]],
];
test('AHT-02 through AHT-15 helpers select exact offline callable consumers on helper-only changes',()=>{
  for(const [helperFile,testFile,callables] of AHT1811_HELPERS) {
    const contract=HELPER_CONTRACTS.find(item=>item.helperFile===helperFile);
    assert.deepEqual(contract,{helperFile,testFile,callables});
    assert.equal(executionRoute(helperFile,root).runner,'vitest-helper');
    assert.equal(executionRoute(helperFile,root).applicable,true);
    const selected=selectExecutionContracts(root,[helperFile],{helpersOnly:true});
    assert.equal(selected.length,1);
    assert.equal(selected[0].testFile,testFile);
    assert.deepEqual(selected[0].callables,callables);
  }
  assert.equal(HELPER_CONTRACTS.some(item=>item.helperFile==='tests/live/helpers/rwtFocusPointsJourney.ts'),false,
    'source-reviewed journey must not acquire live execution credit');
  assert.equal(HELPER_CONTRACTS.some(item=>item.helperFile==='tests/live/helpers/rwtAdverseJourney.ts'),false,
    'source-reviewed journey must not acquire live execution credit');
});
test('disposable Stripe TEST payment helper has an executable, not live, evidence route',()=>{
  const helperFile='tests/live/helpers/softLaunchTestPayment.ts';
  const testFile='tests/unit/softLaunchTestPayment.test.ts';
  const callables=['resolveSoftLaunchTestPayment','cancelSoftLaunchTestSubscription','readSoftLaunchTestCheckoutSubscription'];
  assert.deepEqual(registeredHelper(helperFile),{helperFile,testFile,callables});
  const route=executionRoute(helperFile,root);
  assert.equal(route.runner,'vitest-helper');
  assert.equal(route.applicable,true);
  const selected=selectExecutionContracts(root,[helperFile]);
  assert.equal(selected.length,1);
  assert.equal(selected[0].testFile,testFile);
  assert.deepEqual(selected[0].callables,callables);
});
test('J1.b coaching collector routes to its real unit consumer, never UNCOVERED',()=>{
  // Run 45253840361 attempt 2: full-evidence reported this helper UNCOVERED because it had no registered consumer.
  const helperFile='tests/live/helpers/rwtCoachingCollector.ts',testFile='tests/unit/rwtCoachingRetentionEvidence1593.test.ts';
  const callables=['createCoachingTakeCapture','witnessShownTake'];
  assert.deepEqual(HELPER_CONTRACTS.find(item=>item.helperFile===helperFile),{helperFile,testFile,callables});
  const route=executionRoute(helperFile,root);
  assert.equal(route.runner,'vitest-helper');
  assert.equal(route.applicable,true);
  const selected=selectExecutionContracts(root,[helperFile],{helpersOnly:true});
  assert.equal(selected.length,1);
  assert.equal(selected[0].testFile,testFile);
  assert.deepEqual(selected[0].callables,callables);
  const consumer=fs.readFileSync(path.join(root,testFile),'utf8');
  for(const name of callables)assert.match(consumer,new RegExp(`\\b${name}\\(`),`${testFile} must call ${name}`);
});
test('AHT helper qualification refuses missing consumer and missing callable for every added edge',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'aht-helper-routes-'));
  try {
    fs.writeFileSync(path.join(directory,'package.json'),'{"type":"module"}');
    fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');
    for(const [helperFile,testFile,callables] of AHT1811_HELPERS) {
      const helper=path.join(directory,helperFile),consumer=path.join(directory,testFile);
      fs.mkdirSync(path.dirname(helper),{recursive:true});fs.mkdirSync(path.dirname(consumer),{recursive:true});
      const source=fs.readFileSync(path.join(root,helperFile),'utf8');
      fs.writeFileSync(helper,source);fs.writeFileSync(consumer,fs.readFileSync(path.join(root,testFile)));
      assert.equal(executionRoute(helperFile,directory).applicable,true);
      fs.unlinkSync(consumer);
      assert.equal(executionRoute(helperFile,directory).applicable,false);
      fs.writeFileSync(consumer,fs.readFileSync(path.join(root,testFile)));
      const name=callables[0];
      const mutant=source.replaceAll(name,name+'Removed');
      assert.notEqual(mutant,source);
      fs.writeFileSync(helper,mutant);
      assert.equal(executionRoute(helperFile,directory).applicable,false);
    }
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});


test('registers explicit canary and reader callable consumers without a generic helper exemption',()=>{
  for(const [helperFile,testFile] of [
    ['tests/canary/canaryStopSaveOracle.ts','tests/unit/canaryStopSaveOracle.test.ts'],
    ['tests/e2e/canaryLanding.ts','tests/e2e/__tests__/canaryLanding.test.ts'],
    ['tests/live/helpers/rwtJourney.ts','tests/unit/progressReaderUrlPredicates.test.ts'],
    ['tests/live/helpers/rwtOracles.ts','tests/unit/rwtReadbackBindingReasons1258.test.ts'],
    ['tests/live/helpers/rwtStepDiagnostics.ts','tests/unit/rwtStepDiagnostics1258.test.ts'],
    ['tests/live/helpers/rwtFillerReference.ts','tests/unit/rwtFillerReference1258.test.ts'],
    ['tests/live/helpers/rwtInterruptedRunRecovery.ts','tests/unit/rwtInterruptedRunRecovery1258.test.ts'],
    ['tests/live/helpers/returningSignInAttempt.ts','tests/unit/returningSignInAttempt1495.test.ts'],
    ['tests/live/helpers/repeatMetricWording.ts','tests/unit/repeatMetricWording1548.test.ts'],
    ['tests/db/c1CatalogStages.js','tests/unit/exactMigrationGate.test.js'],
    ['tests/live/helpers/rwtDocumentIdentity.ts','tests/unit/rwtWatchdog1593.test.ts'],
    ['tests/live/helpers/privateEgressProof.ts','frontend/src/services/__tests__/privacyNetworkBoundary.r8.test.ts'],
    ['tests/helpers/micControls.ts','frontend/src/components/session/__tests__/MicCard.renderedState.test.tsx'],
    ['tests/evidence/sttReliabilityScore.ts','tests/evidence/__tests__/sttReliabilityScore.test.ts'],
  ]) {
    const found=HELPER_CONTRACTS.find(item=>item.helperFile===helperFile);
    assert.equal(found?.testFile,testFile,`${helperFile} requires its actual consumer`);
    assert.ok(found.callables.length>0);
  }
  assert.equal(HELPER_CONTRACTS.some(item=>item.helperFile==='tests/live/helpers/unregistered.ts'),false);
});
test('completion environment requires its real PGlite consumer and callable execution route',()=>{
  const helperFile='tests/db/helpers/completionEnv.ts';
  const testFile='tests/db/atomic-completion-retention.integration.test.ts';
  const callables=['MIG','sid','buildCompletionDb','db0','closeCompletionDbs','actingAs','newSession','complete','transcriptBearingCount','row'];
  assert.deepEqual(registeredHelper(helperFile),{helperFile,testFile,callables});
  assert.equal(executionRoute(helperFile,root).runner,'vitest-helper');
  assert.equal(executionRoute(helperFile,root).applicable,true);
  const selected=selectExecutionContracts(root,[helperFile],{helpersOnly:true});
  assert.deepEqual(selected.map(item=>[item.helperFile,item.testFile]),[[helperFile,testFile]]);
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'completion-env-helper-route-')));
  try {
    fs.mkdirSync(path.join(directory,'tests/db/helpers'),{recursive:true});
    fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');
    const source=fs.readFileSync(path.join(root,helperFile),'utf8');
    fs.writeFileSync(path.join(directory,helperFile),source);
    assert.equal(executionRoute(helperFile,directory).applicable,false,'missing exact consumer cannot qualify');
    fs.copyFileSync(path.join(root,testFile),path.join(directory,testFile));
    assert.equal(executionRoute(helperFile,directory).applicable,true);
    const broken=source.replace('function db0(', 'function renamedDb0(');
    assert.notEqual(source,broken);
    fs.writeFileSync(path.join(directory,helperFile),broken);
    assert.equal(executionRoute(helperFile,directory).applicable,false,'missing registered callable cannot qualify');
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});
test('replays the provider normalizer on raw equal-count adjacent ranges without changing call counts',()=>{
  const raw=[{scriptId:'1',url:'file:///independent-helper.js',functions:[{functionName:'loop',isBlockCoverage:true,ranges:[
    {startOffset:0,endOffset:100,count:3},
    {startOffset:10,endOffset:30,count:8},
    {startOffset:30,endOffset:60,count:8},
  ]}]}];
  const before=structuredClone(raw);
  const normalized=normalizedHelperWorkerFunctions(root,raw);
  assert.deepEqual(raw,before,'normalization must not mutate retained worker evidence');
  assert.deepEqual(normalized[0].ranges,[{startOffset:0,endOffset:100,count:3},{startOffset:10,endOffset:60,count:8}]);
  const altered=structuredClone(raw);altered[0].functions[0].ranges[0].count=4;
  assert.notDeepEqual(normalizedHelperWorkerFunctions(root,altered),normalized);
  const identity=helperRuntimeIdentity(root).normalizer;
  assert.equal(identity.version,'1.0.2');
  assert.ok(identity.sources.some(file=>file.file==='merge.js' && /^[a-f0-9]{64}$/.test(file.sha256)));
  assert.ok(identity.sources.some(file=>file.file==='normalize.js'));
});

function recoveryClassFixture() {
  const f=fixture();
  const helper='tests/live/helpers/rwtRecoveryCapture.ts';
  const consumer='tests/unit/rwtRecoveryCapture1593.test.ts';
  const source=`export class SessionCreateBinding {
    onRequest() { return 5; }
    binding() { return this.readBinding(); }
    private readBinding() { return 5; }
    detach() { return 5; }
  }
  export function recoveryFenceRow() { return 5; }\n`;
  const testSource=`import {test,expect} from 'vitest';
    import {SessionCreateBinding,recoveryFenceRow} from '../live/helpers/rwtRecoveryCapture';
    test('named recovery callables compute the independent expected value',()=>{
      const binding=new SessionCreateBinding();
      expect(binding.onRequest()).toBe(5);expect(binding.binding()).toBe(5);
      expect(binding.detach()).toBe(5);expect(recoveryFenceRow()).toBe(5);
    });\n`;
  f.write(helper,source);f.write(consumer,testSource);
  return {...f,helper,consumer,source,testSource};
}

test('recovery registration requires the exact class methods and actual named consumer',()=>{
  const selected=HELPER_CONTRACTS.find(item=>item.helperFile==='tests/live/helpers/rwtRecoveryCapture.ts');
  assert.equal(selected?.testFile,'tests/unit/rwtRecoveryCapture1593.test.ts');
  assert.deepEqual(selected?.callables,['SessionCreateBinding#onRequest','SessionCreateBinding#binding',
    'SessionCreateBinding#readBinding','SessionCreateBinding#detach','recoveryFenceRow']);
  const f=recoveryClassFixture();
  try {
    assert.equal(executionRoute(f.helper,f.directory).applicable,true);
    for(const edit of [
      source=>source.replace('class SessionCreateBinding','class AnotherBinding'),
      source=>source.replace('private readBinding()','private otherBinding()'),
      source=>source.replace('private readBinding()','static readBinding()'),
      source=>source.replace('private readBinding()','get readBinding()'),
      source=>source.replace('private readBinding()','private ["readBinding"]()'),
      source=>source+'\nexport class SessionCreateBinding { readBinding() { return 5; } }',
    ]) {
      f.write(f.helper,edit(f.source));
      const route=executionRoute(f.helper,f.directory);
      assert.equal(route.applicable,false,'a neighboring/renamed/static/ambiguous method cannot borrow the edge');
    }
    f.write(f.helper,f.source);fs.rmSync(path.join(f.directory,f.consumer));
    assert.equal(executionRoute(f.helper,f.directory).applicable,false,'consumer presence is mandatory');
  } finally {f.clean();}
});

function fixture() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helper-evidence-')));
  const write = (name, content) => {fs.mkdirSync(path.dirname(path.join(directory,name)),{recursive:true}); fs.writeFileSync(path.join(directory,name),content);};
  const files = ['scripts/lib/helperExecutionEvidence.mjs','scripts/lib/sourceContractEvidence.mjs','scripts/lib/workflowConsolidationSourceEvidence.mjs','scripts/efficacy-helper-vitest.config.mjs',
    'scripts/lib/testExecutionEvidence.mjs','scripts/j1d-smoke/ciEvidence.mjs','scripts/j1d-smoke/smokeEvidence.mjs','scripts/lib/nativeTestExecutionEvidence.mjs','scripts/lib/nativeEvidenceHandoff.mjs','scripts/lib/pythonTestExecutionEvidence.mjs','scripts/lib/python-unittest-reporter.py','scripts/lib/playwrightExecutionEvidence.mjs','scripts/lib/softwareQualityEvidenceQualification.mjs',
    'scripts/run-test-efficacy.mjs','scripts/efficacy-reporter.mjs','scripts/write-software-quality-evidence.mjs','scripts/coverage-thresholds.mjs',
    'pnpm-lock.yaml','package.json',...dependencyPaths(root,TEST_EFFICACY_CONTRACTS[0].testFile)];
  for (const file of files) write(file,fs.readFileSync(path.join(root,file)));
  write('.gitignore','node_modules\ntest-results/\nproduct_release/evidence/\n');
  write('frontend/vitest.config.mjs',`export default {test:{environment:'node',include:['tests/unit/**/*.test.ts'],pool:'forks',maxWorkers:1,minWorkers:1}};\n`);
  write(contract.helperFile,contract.callables.map(name=>`export function ${name}(a = 2, b = 3) { return a + b; }`).join('\n')+'\n');
  write(contract.testFile,`import {test,expect} from 'vitest';\nimport {${contract.callables.join(',')}} from '../live/helpers/rwtMarkerObserver';\n`
    +contract.callables.map(name=>`test('${name} computes the independently expected sum',()=>expect(${name}(2,3)).toBe(5));`).join('\n')+'\n');
  fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');
  const git = args => execFileSync('git',args,{cwd:directory,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git(['init']);git(['add','.']);git(['-c','user.name=Helper fixture','-c','user.email=helper@example.invalid','commit','--no-gpg-sign','-m','fixture']);
  return {directory,write,git,clean:()=>fs.rmSync(directory,{recursive:true,force:true})};
}

test('baseline landing with no receiving callable remains explicitly unsupported',()=>{
  const f=fixture();
  try {
    f.write('tests/e2e/canaryLanding.ts','export function isExpectedAuthLanding(actual,expected) { return actual===expected; }\n');
    f.write('tests/e2e/__tests__/canaryLanding.test.ts','// baseline consumer, no receiving callable\n');
    const route=executionRoute('tests/e2e/canaryLanding.ts',f.directory);
    assert.equal(route.applicable,false);assert.match(route.unavailableReason,/isProgressRoutePathname/);
  } finally {f.clean();}
});

test('baseline journey without its registered consumer remains explicitly unsupported',()=>{
  const f=fixture();
  try {
    f.write('tests/live/helpers/rwtJourney.ts','export async function analyticsThroughActions() {}\nexport async function backFromProgressRestoresSession() {}\n');
    const route=executionRoute('tests/live/helpers/rwtJourney.ts',f.directory);
    assert.equal(route.applicable,false);assert.match(route.unavailableReason,/consumer/);
  } finally {f.clean();}
});

test('unsupported-only producer retains required paths and independently refuses empty-success or stale inventory',()=>{
  const f=fixture();
  try {
    const base=f.git(['rev-parse','HEAD']);
    const file='tests/e2e/canaryLanding.ts';
    f.write(file,'export function isExpectedAuthLanding() { return true; }\n');
    const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
    const receipt=runVitestExecution({root:f.directory,base,provenance:expected});
    assert.equal(receipt.status,'incomplete');assert.deepEqual(receipt.tests,[]);
    assert.deepEqual(receipt.unavailable.map(item=>item.file),[file]);
    assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)],[]);
    const files=changedEvidencePaths(f.directory,base);
    const coverage=executionCoverage(files,{root:f.directory,base,expected,execution:receipt});
    assert.equal(coverage.status,'INCOMPLETE');assert.equal(coverage.rows[0].status,'NOT RUN');
    const output=path.join(f.directory,'test-results/forged-quality.json');
    fs.mkdirSync(path.dirname(output),{recursive:true});
    fs.writeFileSync(output,JSON.stringify({provenance:expected,overallStatus:'QUALIFIED',testExecution:receipt,executionCoverage:coverage}));
    assert.throws(()=>readCurrentQuality(output,expected,f.directory,base),/UNCOVERED\/NOT RUN/);
    for(const corrupt of [r=>{r.status='executed';},r=>{r.unavailable=[];},r=>{r.unavailable[0].reason='other';},
      r=>{r.executionKind='unknown';},r=>{r.provenance={...r.provenance,runAttempt:'wrong'};}]) {
      const candidate=structuredClone(receipt);corrupt(candidate);
      assert.throws(()=>validateVitestExecution(candidate,expected,f.directory));
    }
    // Restoring the receiving callable changes the real snapshot; its old
    // refusal receipt cannot be reused as proof for that changed source.
    f.write(file,'export function isExpectedAuthLanding() { return true; }\nexport function isProgressRoutePathname() { return true; }\n');
    assert.throws(()=>validateVitestExecution(receipt,expected,f.directory),/snapshot changed/);
  } finally {f.clean();}
});

test('renamed callable or removed consumer cannot borrow an available helper route',()=>{
  const f=fixture();
  try {
    assert.equal(executionRoute(contract.helperFile,f.directory).applicable,true);
    const original=fs.readFileSync(path.join(f.directory,contract.helperFile),'utf8');
    f.write(contract.helperFile,original.replace(contract.callables[0],`renamed_${contract.callables[0]}`));
    assert.equal(executionRoute(contract.helperFile,f.directory).applicable,false);
    f.write(contract.helperFile,original);fs.unlinkSync(path.join(f.directory,contract.testFile));
    assert.equal(executionRoute(contract.helperFile,f.directory).applicable,false);
  } finally {f.clean();}
});

// Explicitly synthetic: these fixtures test the validation boundary, never prove
// a real worker ran. Installed-runtime controls below retain genuine provider output.
function synthetic(prepare = () => {}) {
  const f = fixture();
  prepare(f);
  const cwd = f.directory;
  const source = fs.readFileSync(path.join(cwd,contract.helperFile),'utf8');
  const filename = path.join(cwd,contract.helperFile);
  const url = pathToFileURL(filename).href;
  const binding = {phaseId:randomUUID(),cwd,coverageDirectory:path.join(cwd,'.helper-coverage-fixture'),
    helper:{...contract,sourceBinding:helperSourceBinding(cwd,contract)}};
  const functions=contract.callables.map(name=>{const start=source.indexOf(`function ${name}`);return {functionName:name,isBlockCoverage:true,
    ranges:[{startOffset:start,endOffset:source.indexOf('\n',start),count:1}]};});
  const fnMap=Object.fromEntries(contract.callables.map((name,i)=>[String(i),{name,loc:{start:{line:i+1,column:7},end:{line:i+1,column:source.split('\n')[i].length}}}]));
  const {TraceMap,encodedMappings}=createRequire(path.join(root,'package.json'))('@jridgewell/trace-mapping');
  const map={version:3,sources:[url],sourcesContent:[source],names:[],mappings:source.split('\n')
    .map((line,row)=>Array.from({length:line.length+1},(_,column)=>[column,0,row,column]))};
  map.mappings=encodedMappings(new TraceMap(map));
  const conversion={filename:url,wrapperLength:0,sources:{originalSource:source,source,
    sourceMap:{sourcemap:map}},functions,
    converted:{[filename]:{path:filename,fnMap,f:{0:1,1:1,2:1}}}};
  conversion.beforeRemap={originalSourceSha256:hash(source),generatedSourceSha256:hash(source),
    sourceMapSha256:hash(JSON.stringify(conversion.sources.sourceMap)),functionsSha256:hash(JSON.stringify(functions))};
  const raw={schemaVersion:1,phaseId:binding.phaseId,bindingSha256:hash(JSON.stringify(binding)),
    options:{include:[contract.helperFile],exclude:[contract.testFile],reporter:[['json',{}]],reportsDirectory:binding.coverageDirectory,
      reportOnFailure:true,ignoreClassMethods:[],experimentalAstAwareRemapping:false,
      converter:binding.helper.sourceBinding.runtime,remappingMode:'legacy-v8-to-istanbul'},
    report:structuredClone(conversion.converted),
    frames:[{testFiles:[path.join(cwd,contract.testFile)],rawTestFiles:[contract.testFile],transformMode:'ssr',producer:{workerPid:123,
      phaseId:binding.phaseId,bindingSha256:hash(JSON.stringify(binding))},result:[{url,functions:structuredClone(functions)}]}],
    conversions:[conversion]};
  return {...f,binding,raw};
}

test('raw duplicate full-span ranges cannot normalize zero-call worker evidence into called credit',()=>{
  const f=synthetic();
  try {
    const raw=structuredClone(f.raw);
    const range=raw.frames[0].result[0].functions[0].ranges[0];
    raw.frames[0].result[0].functions[0].ranges=[{...range,count:0},{...range,count:1}];
    assert.throws(()=>validateHelperCoverage(raw,f.binding,f.directory),/raw helper/);
  } finally {f.clean();}
});

test('raw span validation rejects invalid counts, crossings, ordering and duplicate functions before normalization',()=>{
  const fn={functionName:'independentLoop',isBlockCoverage:true,ranges:[
    {startOffset:0,endOffset:100,count:2},
    {startOffset:10,endOffset:40,count:7},
    {startOffset:15,endOffset:20,count:3},
    {startOffset:40,endOffset:70,count:7},
  ]};
  assert.equal(validateRawHelperFunctions([fn],100).get('0:100').count,2);
  for(const change of [
    x=>{x[0].ranges[1].count=-1;},x=>{x[0].ranges[1].count=NaN;},
    x=>{x[0].ranges[1].count=Infinity;},x=>{x[0].ranges[1].count=1.5;},
    x=>{x[0].ranges[1].endOffset=101;},x=>{x[0].ranges[1].startOffset=-1;},
    x=>{x[0].ranges[1].startOffset=10.5;},x=>{x[0].ranges[1].endOffset=10;},
    x=>{x[0].ranges[2].endOffset=50;},x=>{x[0].ranges[3].startOffset=5;},
    x=>{x[0].ranges[0].count=0;},x=>{x[0].ranges[1].count=0;},
    x=>{x[0].isBlockCoverage=false;},x=>{x.push(structuredClone(x[0]));},
    x=>{x[0].ranges.splice(1,0,{...x[0].ranges[0]});},
  ]) {
    const invalid=[structuredClone(fn)];change(invalid);
    assert.throws(()=>validateRawHelperFunctions(invalid,100),/raw helper/);
    assert.throws(()=>normalizedHelperWorkerFunctions(root,[{url:'file:///loop.js',functions:invalid}],100),/raw helper/);
  }
});

test('synthetic helper receipt requires mapped callable hits, not module/import presence',()=>{
  const f=synthetic();
  try {
    const accepted=validateHelperCoverage(f.raw,f.binding,f.directory);
    assert.deepEqual(accepted.executed.map(item=>item.name),contract.callables);
    f.raw.conversions[0].functions[0].ranges[0].count=0;
    f.raw.frames[0].result[0].functions[0].ranges[0].count=0;
    f.raw.conversions[0].beforeRemap.functionsSha256=hash(JSON.stringify(f.raw.conversions[0].functions));
    assert.throws(()=>validateHelperCoverage(f.raw,f.binding,f.directory),/Uncalled helper/);
  } finally {f.clean();}
});

test('helper coverage config is dedicated, explicit and retains failing-phase output',()=>{
  const f=synthetic();
  try {
    const before=fs.readFileSync(path.join(f.directory,'frontend/vitest.config.mjs'));
    const options=helperCoverageOptions(f.directory,f.binding);
    assert.equal(options.reportOnFailure,true);assert.equal(options.clean,true);
    assert.deepEqual(options.include,[contract.helperFile]);assert.deepEqual(options.reporter,['json']);
    assert.equal(options.thresholds,undefined);
    assert.deepEqual(fs.readFileSync(path.join(f.directory,'frontend/vitest.config.mjs')),before);
  } finally {f.clean();}
});

test('rejects stale phase/worker/config/source-map identities and incomplete or aliased ranges',()=>{
  const f=synthetic();
  try {
    for (const alter of [
      raw=>{raw.phaseId=randomUUID();},raw=>{raw.bindingSha256='wrong';},raw=>{raw.frames=[];},
      raw=>{raw.frames[0].producer.phaseId=randomUUID();},raw=>{raw.frames[0].testFiles=['/other'];},
      raw=>{raw.frames[0].rawTestFiles=['./'+contract.testFile];},
      raw=>{raw.options.reportOnFailure=false;},raw=>{raw.options.ignoreClassMethods=['classifyMarkerTiming'];},
      raw=>{raw.options.converter.normalizer.sources[0].sha256='0'.repeat(64);},
      raw=>{raw.frames[0].result[0].functions[0].ranges[0].count++;},
      raw=>{raw.conversions=[];},raw=>{raw.conversions[0].filename+='?alias';},
      raw=>{raw.conversions[0].sources.sourceMap.sourcemap.sources=['file:///outside.ts'];},
      raw=>{raw.conversions[0].sources.sourceMap.sourcemap.sourcesContent=['wrong'];},
      raw=>{raw.conversions[0].sources.sourceMap.sourcemap.mappings='';},
      raw=>{raw.conversions[0].sources.sourceMap.sourcemap.ignoreList=[0];},
      raw=>{raw.conversions[0].sources.sourceMap.sourcemap.mappings=';AACA;AACA';},
      raw=>{raw.conversions[0].functions[0].ranges[0].endOffset=1e9;},
      raw=>{raw.conversions[0].converted[Object.keys(raw.conversions[0].converted)[0]].f[0]=0;},
      raw=>{raw.report={};},
    ]) {
      const raw=structuredClone(f.raw);alter(raw);
      assert.throws(()=>validateHelperCoverage(raw,f.binding,f.directory));
    }
    f.write(contract.helperFile,fs.readFileSync(path.join(f.directory,contract.helperFile),'utf8')+'// changed\n');
    assert.throws(()=>validateHelperCoverage(f.raw,f.binding,f.directory),/Stale helper/);
  } finally {f.clean();}
});

test('helper source symlinks are refused before coverage artifacts are trusted',()=>{
  const f=fixture();
  try {
    const original=path.join(f.directory,contract.helperFile);
    fs.renameSync(original,original+'.preserved');
    fs.symlinkSync(original+'.preserved',original);
    assert.throws(()=>helperSourceBinding(f.directory,contract),/Aliased helper source/);
  } finally {f.clean();}
});

test('coverage ignore directives cannot turn an uncalled function into executed credit',()=>{
  const f=synthetic();
  try {
    for(const directive of ['/* c8 ignore next */','/* v8 ignore start */','/* istanbul ignore next */']) {
      const original=fs.readFileSync(path.join(f.directory,contract.helperFile));
      f.write(contract.helperFile,directive+'\n'+original);
      assert.throws(()=>helperSourceBinding(f.directory,contract),/Coverage-ignore/);
      f.write(contract.helperFile,original);
    }
  } finally {f.clean();}
});

test('self-consistent remapped spans reject out-of-bounds, reversed, empty and wrong-body columns',()=>{
  const f=synthetic();
  try {
    for(const location of [
      {start:{line:1,column:999999},end:{line:1,column:0}},
      {start:{line:1,column:25},end:{line:1,column:7}},
      {start:{line:1,column:7},end:{line:1,column:7}},
      {start:{line:1,column:7},end:{line:1,column:20}},
      {start:{line:1,column:8},end:{line:1,column:f.raw.conversions[0].sources.originalSource.split('\n')[0].length}},
    ]) {
      const raw=structuredClone(f.raw);
      const file=Object.keys(raw.conversions[0].converted)[0];
      raw.conversions[0].converted[file].fnMap['0'].loc=location;
      raw.report=structuredClone(raw.conversions[0].converted);
      assert.throws(()=>validateHelperCoverage(raw,f.binding,f.directory),/Invalid remapped callable span/);
    }
  } finally {f.clean();}
});

test('actual embedded converter bytes are explicit and a same-lock private installed mutation is refused',()=>{
  let privateProvider;
  const f=synthetic(fixture => {
    const require=createRequire(path.join(root,'package.json'));
    const originalPackage=path.dirname(require.resolve('@vitest/coverage-v8/package.json'));
    const privateModules=path.join(fixture.directory,'private-provider/node_modules');
    privateProvider=path.join(privateModules,'@vitest/coverage-v8');
    fs.mkdirSync(path.dirname(privateProvider),{recursive:true});
    fs.cpSync(originalPackage,privateProvider,{recursive:true});
    // Resolve only this provider from private bytes; the actual installed peers
    // continue to resolve through the fixture's existing dependency tree.
    fs.unlinkSync(path.join(fixture.directory,'node_modules'));
    fs.mkdirSync(path.join(fixture.directory,'node_modules/@vitest'),{recursive:true});
    fs.symlinkSync(privateProvider,path.join(fixture.directory,'node_modules/@vitest/coverage-v8'),'dir');
    for(const name of ['jsdom','typescript','@jridgewell/trace-mapping','@bcoe/v8-coverage','vite','esbuild','vite-node']) {
      const target=path.join(fixture.directory,'node_modules',name);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.symlinkSync(path.dirname(require.resolve(`${name}/package.json`)),target,'dir');
    }
  });
  try {
    const before=helperRuntimeIdentity(f.directory);
    assert.ok(before.converter,'actual embedded converter must have its own explicit byte identity');
    assert.equal(before.converter.kind,'embedded-legacy-v8-to-istanbul');
    assert.equal(before.converter.providerModule,'@vitest/coverage-v8/dist/provider.js');
    assert.match(before.converter.sha256,/^[a-f0-9]{64}$/);
    const originalLock=fs.readFileSync(path.join(f.directory,'pnpm-lock.yaml'));
    const providerFile=path.join(privateProvider,'dist/provider.js');
    const original=fs.readFileSync(providerFile,'utf8');
    const needle='functions.f[`${index}`] = ignore ? 1 : fn.count;';
    assert.equal(original.split(needle).length,2);
    fs.writeFileSync(providerFile,original.replace(needle,'functions.f[`${index}`] = ignore ? 1 : fn.count + 1;'));
    assert.deepEqual(fs.readFileSync(path.join(f.directory,'pnpm-lock.yaml')),originalLock);
    const after=helperRuntimeIdentity(f.directory);
    assert.notEqual(after.converter.sha256,before.converter.sha256);
    assert.throws(()=>validateHelperCoverage(f.raw,f.binding,f.directory),/Stale helper source\/config\/runtime binding/);
    fs.writeFileSync(providerFile,original);
    assert.deepEqual(helperRuntimeIdentity(f.directory),before);
    assert.equal(validateHelperCoverage(f.raw,f.binding,f.directory).executed.length,3);
  } finally {f.clean();}
});

if(process.env.GITHUB_ACTIONS==='true'||process.env.TEST_EFFICACY_REAL_RUNTIME==='1') {
  test('INSTALLED mjs helper uses a genuine source map and refuses an uncalled callable',()=>{
    const f=fixture();
    const base=f.git(['rev-parse','HEAD']);
    const helper=HELPER_CONTRACTS.find(item=>item.helperFile==='tests/billing/user-journey/localStackResources.mjs');
    const source=helper.callables.map(name=>`export function ${name}(a=2,b=3) { return a+b; }`).join('\n')+'\n';
    const consumer=`import {test,expect} from 'vitest';\nimport {${helper.callables.join(',')}} from './localStackResources.mjs';\n`
      +helper.callables.map(name=>`test('${name}',()=>expect(${name}(2,3)).toBe(5));`).join('\n')+'\n';
    const run=()=>runVitestExecution({root:f.directory,base});
    try {
      f.write(helper.helperFile,source);f.write(helper.testFile,consumer);
      const first=run();
      assert.deepEqual(first.tests[0].phase.helperCoverage.validated.executed.map(item=>item.name),helper.callables);
      f.write(helper.testFile,consumer.replace(`expect(${helper.callables[0]}(2,3))`,'expect(2+3)'));
      assert.throws(run,/Uncalled helper|Helper remapped callable not executed/);
      f.write(helper.testFile,consumer);
      assert.equal(run().tests[0].phase.inputSha256,first.tests[0].phase.inputSha256);
    } finally {f.clean();}
  });

  test('INSTALLED exact recovery class methods require real mapped calls, not a neighboring passing body',()=>{
    const f=recoveryClassFixture();
    const base=f.git(['rev-parse','HEAD']);
    const retain=(name,payload)=>{
      const output=process.env.TEST_EFFICACY_CONTROL_OUTDIR;
      if(!output)return;
      assert.equal(path.isAbsolute(output),true);
      fs.mkdirSync(output,{recursive:true});
      fs.writeFileSync(path.join(output,`${name}-${randomUUID()}.json`),JSON.stringify(payload),{flag:'wx'});
    };
    const run=()=>{
      const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
      const receipt=runVitestExecution({root:f.directory,base,provenance:expected});
      assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)].sort(),[f.helper,f.consumer].sort());
      return receipt;
    };
    try {
      let first;
      try {first=run();}catch(error){retain('class-positive-refusal',{message:error.message,diagnostics:error.diagnostics});throw error;}
      const executed=first.tests[0].phase.helperCoverage.validated.executed;
      assert.deepEqual(executed.map(item=>item.name),['SessionCreateBinding#onRequest','SessionCreateBinding#binding',
        'SessionCreateBinding#readBinding','SessionCreateBinding#detach','recoveryFenceRow']);
      assert.ok(executed.every(item=>item.count>0));
      retain('class-positive',{scope:'synthetic class, actual installed V8 provider and independent validator; no journey acceptance',receipt:first});
      f.write(f.consumer,f.testSource.replace('expect(binding.binding()).toBe(5);','expect(2+3).toBe(5);'));
      assert.throws(run,error=>{
        retain('class-uncalled-refusal',{message:error.message,diagnostics:error.diagnostics});
        assert.match(error.message,/Uncalled helper|Helper remapped callable not executed/);
        assert.equal(error.diagnostics.status,0,'passing consumer is insufficient when the named method was never called');
        assert.equal(error.diagnostics.report.success,true);
        return true;
      });
      f.write(f.consumer,f.testSource);
      f.write(f.helper,f.source.replace('return this.readBinding();','return 5;'));
      assert.throws(run,error=>{
        retain('class-private-method-uncalled',{message:error.message,diagnostics:error.diagnostics});
        assert.match(error.message,/Uncalled helper: SessionCreateBinding#readBinding|Helper remapped callable not executed: SessionCreateBinding#readBinding/);
        assert.equal(error.diagnostics.status,0);
        assert.equal(error.diagnostics.report.success,true,'all public calls passing must not hide an uncalled registered private method');
        return true;
      });
      f.write(f.helper,f.source);
      const restored=run();
      assert.equal(restored.tests[0].phase.inputSha256,first.tests[0].phase.inputSha256);
      retain('class-restored',{receipt:restored});
    }finally{f.clean();}
  });

  test('INSTALLED mixed helper and baseline source retain real supported execution but refuse overall qualification',()=>{
    const f=fixture();
    try {
      const base=f.git(['rev-parse','HEAD']);
      f.write(contract.helperFile,fs.readFileSync(path.join(f.directory,contract.helperFile),'utf8')+'\n');
      const landing='tests/e2e/canaryLanding.ts';
      const source='tests/canary/smoke.canary.spec.ts';
      f.write(landing,'export function isExpectedAuthLanding() { return true; }\n');
      f.write(source,"import {test} from '@playwright/test'; test('baseline',async()=>{});\n");
      const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
      for(const [run,kind,unsupported] of [[runVitestExecution,'changed-evidence',[landing,source]],
        [runVitestHelperExecution,'registered-helpers',[landing]]]) {
        const receipt=run({root:f.directory,base,provenance:expected});
        assert.equal(receipt.executionKind,kind);assert.equal(receipt.status,'incomplete');
        assert.deepEqual(receipt.unavailable.map(item=>item.file).sort(),unsupported.sort());
        assert.equal(receipt.tests.length,1);assert.equal(receipt.tests[0].helperFile,contract.helperFile);
        assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)],[contract.helperFile]);
        // Changed-test coverage binds the changed-evidence selection; a registered-helper receipt cannot stand in for it.
        if(kind==='registered-helpers') {
          assert.throws(()=>executionCoverage(changedEvidencePaths(f.directory,base),{root:f.directory,base,expected,execution:receipt}),/base\/kind/);
        } else {
          const coverage=executionCoverage(changedEvidencePaths(f.directory,base),{root:f.directory,base,expected,execution:receipt});
          assert.equal(coverage.rows.find(row=>row.file===contract.helperFile).status,'EXECUTED');
          for(const file of [landing,source]) assert.equal(coverage.rows.find(row=>row.file===file).status,'NOT RUN');
          assert.equal(coverage.status,'INCOMPLETE');
        }
        const forged=structuredClone(receipt);forged.unavailable=[];forged.status='executed';
        assert.throws(()=>validateVitestExecution(forged,expected,f.directory),/unsupported execution inventory/);
      }
    } finally {f.clean();}
  });
  test('INSTALLED .mjs helper: real calls qualify through the producer, an uncalled callable refuses',()=>{
    // qualification.mjs is a registered helper; a .js/.ts-only coverage extension list never instruments it.
    const selected=HELPER_CONTRACTS.find(item=>item.helperFile.endsWith('.mjs'));
    assert.ok(selected,'a registered .mjs helper exists');
    const f=fixture();
    const consumer=calls=>`import {test,expect} from 'vitest';\nimport {${selected.callables.join(',')}} from './${path.basename(selected.helperFile)}';\n`
      +selected.callables.map(name=>`test('${name} returns the expected sum',()=>expect(${calls.includes(name)?`${name}(2,3)`:'2+3'}).toBe(5));`).join('\n')+'\n';
    try {
      f.write(selected.helperFile,selected.callables.map(name=>`export function ${name}(a = 2, b = 3) { return a + b; }`).join('\n')+'\n');
      f.write(selected.testFile,consumer(selected.callables));
      const run=()=>{
        const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
        const receipt=runVitestHelperExecution({root:f.directory,base:f.git(['rev-parse','HEAD']),provenance:expected});
        assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)].sort(),[contract.helperFile,selected.helperFile].sort());
        return receipt;
      };
      const receipt=run();
      const phase=receipt.tests.find(item=>item.helperFile===selected.helperFile).phase;
      assert.deepEqual(phase.helperCoverage.validated.executed.map(item=>item.name),selected.callables);
      assert.ok(phase.helperCoverage.validated.executed.every(item=>item.count===1));
      f.write(selected.testFile,consumer(selected.callables.slice(1)));
      assert.throws(run,error=>{
        assert.match(error.message,new RegExp(`Uncalled helper: ${selected.callables[0]}|Helper remapped callable not executed: ${selected.callables[0]}`));
        assert.equal(error.diagnostics.status,0,'a passing consumer that never calls the helper is insufficient');
        return true;
      });
    } finally {f.clean();}
  });
  test('INSTALLED typed arrow spans bind only the parameter/declaration and terminal-semicolon boundaries',()=>{
    const f=fixture();
    try {
      f.write(contract.helperFile,contract.callables.map(name=>`export const ${name} = (a: number = 2, b: number = 3): number => {\n  return a + b;\n};`).join('\n')+'\n');
      const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
      const receipt=runVitestHelperExecution({root:f.directory,base:f.git(['rev-parse','HEAD']),provenance:expected});
      assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)],[contract.helperFile]);
      for(const alter of [loc=>{loc.start.column++;},loc=>{loc.end.column+=2;}]) {
        const raw=structuredClone(receipt.tests[0].phase.helperCoverage.raw);
        const filename=Object.keys(raw.report)[0];alter(raw.report[filename].fnMap['0'].loc);
        raw.conversions[0].converted=structuredClone(raw.report);
        assert.throws(()=>validateHelperCoverage(raw,receipt.tests[0].phase.binding,f.directory),/Invalid remapped callable span/);
      }
    } finally {f.clean();}
  });
  test('INSTALLED variable-annotated block arrows end exactly at the terminal semicolon; other ends and uncalled arrows refuse',()=>{
    // Shape of the registered offline-control-adapter: `export const createAdapter:AdapterFactory=context=>{...};`.
    const f=fixture();
    try {
      f.write(contract.helperFile,'type Sum=(a?: number,b?: number)=>number;\n'
        +contract.callables.map(name=>`export const ${name}:Sum=(a=2,b=3)=>{\n  return a + b;\n};`).join('\n')+'\n');
      const run=()=>{
        const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
        const receipt=runVitestHelperExecution({root:f.directory,base:f.git(['rev-parse','HEAD']),provenance:expected});
        assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)],[contract.helperFile]);
        return receipt;
      };
      const receipt=run();
      const executed=receipt.tests[0].phase.helperCoverage.validated.executed;
      assert.deepEqual(executed.map(item=>item.name),contract.callables);
      const source=fs.readFileSync(path.join(f.directory,contract.helperFile),'utf8').split('\n');
      for(const item of executed) assert.equal(source[item.remapped.loc.end.line-1].slice(0,item.remapped.loc.end.column),'};');
      // The body end (one column earlier) and one past the statement are both refused by the exact raw-range replay.
      for(const alter of [loc=>{loc.end.column--;},loc=>{loc.end.column++;},loc=>{loc.start.column++;}]) {
        const raw=structuredClone(receipt.tests[0].phase.helperCoverage.raw);
        const filename=Object.keys(raw.report)[0];alter(raw.report[filename].fnMap['0'].loc);
        raw.conversions[0].converted=structuredClone(raw.report);
        assert.throws(()=>validateHelperCoverage(raw,receipt.tests[0].phase.binding,f.directory),/Invalid remapped callable span/);
      }
      f.write(contract.testFile,`import {test,expect} from 'vitest';\nimport {${contract.callables.join(',')}} from '../live/helpers/rwtMarkerObserver';\n`
        +contract.callables.map((name,index)=>`test('${name}',()=>expect(${index?`${name}(2,3)`:'2+3'}).toBe(5));`).join('\n')+'\n');
      assert.throws(run,new RegExp(`Uncalled helper: ${contract.callables[0]}|Helper remapped callable not executed: ${contract.callables[0]}`));
    } finally {f.clean();}
  });
  test('INSTALLED async declarations require the exact mapped declaration boundary',()=>{
    const f=fixture();
    try {
      f.write(contract.helperFile,contract.callables.map(name=>`export async function ${name}(a = 2, b = 3) { return a + b; }`).join('\n')+'\n');
      f.write(contract.testFile,`import {test,expect} from 'vitest';\nimport {${contract.callables.join(',')}} from '../live/helpers/rwtMarkerObserver';\n`
        +contract.callables.map(name=>`test('${name} awaits the actual result',async()=>expect(await ${name}(2,3)).toBe(5));`).join('\n')+'\n');
      const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
      const receipt=runVitestHelperExecution({root:f.directory,base:f.git(['rev-parse','HEAD']),provenance:expected});
      assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)],[contract.helperFile]);
      const raw=structuredClone(receipt.tests[0].phase.helperCoverage.raw);
      const filename=Object.keys(raw.report)[0];
      raw.report[filename].fnMap['0'].loc.start.column++;
      raw.conversions[0].converted=structuredClone(raw.report);
      assert.throws(()=>validateHelperCoverage(raw,receipt.tests[0].phase.binding,f.directory),/Invalid remapped callable span/);
    } finally {f.clean();}
  });
  test('INSTALLED arrow callables retain real V8 ranges, exact mapped spans and count checks',()=>{
    const f=fixture();
    try {
      f.write(contract.helperFile,contract.callables.map(name=>`export const ${name} = (a = 2, b = 3) => a + b;`).join('\n')+'\n');
      const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
      const receipt=runVitestHelperExecution({root:f.directory,base:f.git(['rev-parse','HEAD']),provenance:expected});
      assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)],[contract.helperFile]);
      assert.equal(receipt.tests[0].phase.helperCoverage.validated.executed.length,3);
      const raw=structuredClone(receipt.tests[0].phase.helperCoverage.raw);
      const binding=receipt.tests[0].phase.binding;
      const filename=Object.keys(raw.report)[0];
      const fn=Object.keys(raw.report[filename].fnMap)[0];
      raw.report[filename].fnMap[fn].loc.start.column++;
      raw.conversions[0].converted=structuredClone(raw.report);
      assert.throws(()=>validateHelperCoverage(raw,binding,f.directory),/Invalid remapped callable span/);
    } finally {f.clean();}
  });
  test('INSTALLED helper provider: actual calls qualify, static reads/type imports/uncalled helper refuse, restoration is exact',()=>{
    const f=fixture();
    try {
      const before=fs.readFileSync(path.join(f.directory,contract.testFile));
      const run=()=>{
        const expected=executionContext(f.directory,{SOFTWARE_QUALITY_INVOCATION:randomUUID()});
        let receipt;
        try { receipt=runVitestHelperExecution({root:f.directory,base:f.git(['rev-parse','HEAD']),provenance:expected}); }
        catch(error) {throw new Error(JSON.stringify({message:error.message,diagnostics:error.diagnostics,outcomes:error.testOutcomes}));}
        assert.deepEqual([...validateVitestExecution(receipt,expected,f.directory)],[contract.helperFile]);
        return receipt;
      };
      const first=run();assert.equal(first.tests[0].phase.helperCoverage.validated.executed.length,3);
      for(const code of [
        `import {test,expect} from 'vitest';import {readFileSync} from 'node:fs';test('only reads source',()=>expect(readFileSync('${contract.helperFile}','utf8')).toContain('classifyMarkerTiming'));`,
        `import {test,expect} from 'vitest';import type {} from '../live/helpers/rwtMarkerObserver';test('type only',()=>expect(2+3).toBe(5));`,
        `import {test,expect} from 'vitest';import * as helper from '../live/helpers/rwtMarkerObserver';test('module only',()=>expect(typeof helper.classifyMarkerTiming).toBe('function'));`,
      ]) {
        f.write(contract.testFile,code+'\n');
        assert.throws(run,/Missing\/duplicate helper worker or map|Wrong helper raw range|Missing\/ambiguous helper callable|Uncalled helper|Helper raw range\/worker mismatch/);
      }
      f.write(contract.testFile,before);
      const restored=run();assert.equal(restored.tests[0].phase.inputSha256,first.tests[0].phase.inputSha256);
    } finally {f.clean();}
  });

  test('INSTALLED actual writer: helper calls qualify, source-reading replacement refuses, exact restored source qualifies',()=>{
    const f=fixture();
    const evidence=path.join(f.directory,'product_release/evidence/software-quality.latest.json');
    const original=fs.readFileSync(path.join(f.directory,contract.testFile));
    try {
      f.write('test-results/metrics.json',JSON.stringify({unit_tests:{passed:6,failed:0,skipped:0,total:6,
        testFiles:MEANINGFUL_COVERAGE_MANIFEST.map(item=>item.testFile),skippedTestFiles:[]},
        e2e_tests:{passed:1,failed:0,skipped:0,total:1},coverage:{statements:80,branches:80,functions:80,lines:80},
        performance:{initial_chunk_size:'412K'},total_runtime_seconds:120}));
      const head=f.git(['rev-parse','HEAD']);
      f.write(contract.helperFile,fs.readFileSync(path.join(f.directory,contract.helperFile),'utf8')+'\n');
      const run=()=>{
        try {
          execFileSync(process.execPath,['scripts/write-software-quality-evidence.mjs'],{cwd:f.directory,
            env:{...process.env,GITHUB_ACTIONS:'true',GITHUB_SHA:head,GITHUB_RUN_ID:'902',GITHUB_RUN_ATTEMPT:'1',
              TEST_EFFICACY_BASE:head,SOFTWARE_QUALITY_INVOCATION:randomUUID()},stdio:['ignore','pipe','pipe'],timeout:60000});
          return {status:0,stderr:''};
        } catch(error) {return {status:error.status,stderr:error.stderr?.toString() || String(error)};}
      };
      let result=run();assert.equal(result.status,0,result.stderr);
      let output=JSON.parse(fs.readFileSync(evidence,'utf8'));
      const firstSnapshot=output.provenance.snapshotSha256;
      assert.equal(output.executionCoverage.rows.find(row=>row.file===contract.helperFile)?.status,'EXECUTED');
      f.write(contract.testFile,"import {test,expect} from 'vitest';import {readFileSync} from 'node:fs';test('only reads helper source',()=>expect(readFileSync('tests/live/helpers/rwtMarkerObserver.ts','utf8')).toContain('classifyMarkerTiming'));\n");
      result=run();assert.equal(result.status,1,result.stderr);
      assert.match(result.stderr,/Missing\/duplicate helper worker or map|Uncalled helper|Wrong helper worker provenance/);
      assert.equal(fs.existsSync(evidence),false);
      f.write(contract.testFile,original);
      result=run();assert.equal(result.status,0,result.stderr);
      output=JSON.parse(fs.readFileSync(evidence,'utf8'));
      assert.equal(output.provenance.snapshotSha256,firstSnapshot,'writer restoration has identical source bytes');
      assert.equal(output.executionCoverage.rows.find(row=>row.file===contract.helperFile)?.status,'EXECUTED');
    } finally {f.clean();}
  });
}
