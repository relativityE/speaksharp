/**
 * #1262 — the SINGLE coverage-threshold authority.
 *
 * Both consumers import from here so the numbers can never drift apart:
 *   - frontend/vitest.config.mjs (local, non-shard runs) via {@link toVitestThresholds};
 *   - scripts/merge-coverage.mjs (CI, sharded runs — the sole gate there, because vitest thresholds
 *     are disabled under CI_SHARD_MODE) via {@link COVERAGE_THRESHOLDS} directly.
 *
 * Keep the shape stable: `global` holds the four repo-wide floors; `files` maps a repo-relative path
 * (matched as a substring of the coverage-summary key) to its own four floors.
 */

/** @typedef {{ statements: number, branches: number, functions: number, lines: number }} ThresholdSet */

/** The four coverage metrics enforced everywhere, in a fixed order. */
export const COVERAGE_METRICS = /** @type {const} */ (['statements', 'branches', 'functions', 'lines']);

/**
 * @type {{ global: ThresholdSet, files: Record<string, ThresholdSet> }}
 *
 * Floor raised 60 -> 75 to lock in current actual coverage so regressions are caught. Branches held at
 * 75 (not 80) for headroom. Per-file floors carry the historically-agreed values for the STT surfaces.
 */
export const COVERAGE_THRESHOLDS = {
  global: {
    statements: 75,
    branches: 75,
    functions: 75,
    lines: 75,
  },
  files: {
    'frontend/src/services/transcription/ModelManager.ts': { statements: 75, branches: 75, functions: 70, lines: 75 },
    'frontend/src/services/transcription/engines/transformers-js.worker.ts': { statements: 80, branches: 60, functions: 75, lines: 80 },
    'frontend/src/services/transcription/utils/AudioProcessor.ts': { statements: 65, branches: 85, functions: 75, lines: 65 },
    'frontend/src/services/transcription/utils/audio-processor.worker.ts': { statements: 60, branches: 80, functions: 75, lines: 60 },
    'frontend/src/utils/sessionAnalysis.ts': { statements: 80, branches: 65, functions: 70, lines: 80 },
    'frontend/src/utils/fillerWordUtils.ts': { statements: 75, branches: 90, functions: 65, lines: 75 },
    // Core J1–J9 journey files. Each floor is main's merged value (CI 47966762743, ab7ab1ca) less about
    // three points of headroom, so a file can no longer fall far while the repo-wide average stays green.
    // Recording: Start/Stop, one engine per take, save and recovery (J1, J3, J4, J5, J7).
    'frontend/src/services/transcription/TranscriptionService.ts': { statements: 80, branches: 82, functions: 72, lines: 80 },
    'frontend/src/services/transcription/modes/PrivateWhisper.ts': { statements: 84, branches: 84, functions: 85, lines: 84 },
    'frontend/src/services/SpeechRuntimeController.ts': { statements: 90, branches: 89, functions: 92, lines: 90 },
    'frontend/src/hooks/useSessionLifecycle.ts': { statements: 90, branches: 87, functions: 93, lines: 90 },
    'frontend/src/hooks/useSpeechRecognition/useSpeechRecognition_prod.ts': { statements: 89, branches: 80, functions: 77, lines: 89 },
    'frontend/src/services/sessionRecoveryDraft.ts': { statements: 94, branches: 80, functions: 95, lines: 94 },
    'frontend/src/lib/storage.ts': { statements: 79, branches: 88, functions: 83, lines: 79 },
    'frontend/src/services/audio/pauseDetector.ts': { statements: 93, branches: 91, functions: 84, lines: 93 },
    // One recording per account and one app instance per user (J5, J6).
    'frontend/src/services/recordingLease.ts': { statements: 95, branches: 90, functions: 95, lines: 95 },
    'frontend/src/services/appInstance.ts': { statements: 95, branches: 81, functions: 95, lines: 95 },
    // Sign-up, sign-in and the trial wall (J1, J2, J9).
    'frontend/src/contexts/AuthProvider.tsx': { statements: 90, branches: 80, functions: 95, lines: 90 },
    'frontend/src/pages/AuthPage.tsx': { statements: 88, branches: 91, functions: 88, lines: 88 },
    'frontend/src/components/TrialServiceBoundary.tsx': { statements: 94, branches: 93, functions: 95, lines: 94 },
    // Review, coaching, PDF and Focus Points (J1, J3).
    'frontend/src/components/session/AISuggestions.tsx': { statements: 95, branches: 93, functions: 90, lines: 95 },
    'frontend/src/lib/pdfGenerator.ts': { statements: 94, branches: 80, functions: 95, lines: 94 },
    'frontend/src/services/objective/savedFocusPointsCoverage.ts': { statements: 95, branches: 91, functions: 95, lines: 95 },
    'frontend/src/components/session/FocusPointsRail.tsx': { statements: 95, branches: 95, functions: 95, lines: 95 },
    // Account deletion (J1.f, J7.d) and Submit Feedback (J8).
    'frontend/src/pages/AccountDeletionPage.tsx': { statements: 95, branches: 94, functions: 95, lines: 95 },
    'frontend/src/services/accountCompletionExecution.ts': { statements: 95, branches: 94, functions: 95, lines: 95 },
    'frontend/src/components/IssueReportDialog.tsx': { statements: 94, branches: 91, functions: 90, lines: 94 },
  },
};

/**
 * Flatten the shared authority into Vitest's `coverage.thresholds` shape: the four global floors at the
 * top level, plus one per-file entry keyed by path. Produced from the SAME object the merge validator
 * uses, so the local gate and the CI gate can never disagree.
 *
 * @returns {Record<string, number | ThresholdSet>}
 */
export function toVitestThresholds() {
  return {
    ...COVERAGE_THRESHOLDS.global,
    ...COVERAGE_THRESHOLDS.files,
  };
}
