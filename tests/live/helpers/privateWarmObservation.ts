// #2272 report-only Private warm-failure observation. Content-free by construction: a bounded count of attempted (blocked)
// model downloads and one closed readiness category. Printed only when the warm stage has already failed; it never feeds a
// verdict or an assertion, and carries no URL, path, identifier or text.
export const WARM_MODEL_STATUSES = ['ready', 'idle', 'loading', 'download-required', 'init-failed', 'error'] as const;

export function warmObservationLine(attempted: number, status: string | null): string {
  const count = Number.isSafeInteger(attempted) && attempted >= 0 ? String(Math.min(attempted, 999)) : 'unknown';
  const readiness = status === null ? 'missing' : (WARM_MODEL_STATUSES as readonly string[]).includes(status) ? status : 'other';
  return `PRIVATE_WARM_OBSERVATION attempted=${count} readiness=${readiness}`;
}

// Report-only cached-Start capture (Private readback, Dec 22): what the warm Start offered the person when the warm stage
// failed. Closed values only, read from the rendered mic card and the recorder; no text, URL, id or timing beyond a bucket.
// Printed only after the warm stage has failed, never read by an assertion, and the original error is rethrown unchanged.
export const WARM_START_CONTROLS = ['start', 'download', 'checking', 'retry', 'recording', 'none', 'other'] as const;
export const WARM_START_NOTICES = ['gate', 'checking', 'none', 'other'] as const;
export const WARM_START_ENABLED_AFTER = ['lt8s', '8to20s', '20to40s', 'never'] as const;

export interface WarmStartSnapshot {
  /** The mic card's primary control test id, or null when none is rendered. */
  controlTestId: string | null;
  /** The control's disabled flag; null when there is no control. */
  disabled: boolean | null;
  /** The mic card's status label, compared against two closed labels only and never printed. */
  statusLabel: string | null;
  /** Whether the recorder's Stop control is present (recording began). */
  recording: boolean;
}

const CONTROL_BY_TEST_ID: Readonly<Record<string, typeof WARM_START_CONTROLS[number]>> = {
  'mic-start': 'start', 'mic-download': 'download', 'mic-checking': 'checking', 'mic-retry': 'retry',
};

export function warmStartControl(s: WarmStartSnapshot): typeof WARM_START_CONTROLS[number] {
  if (s.recording) return 'recording';
  if (s.controlTestId === null) return 'none';
  return CONTROL_BY_TEST_ID[s.controlTestId] ?? 'other';
}

export function warmStartNotice(label: string | null): typeof WARM_START_NOTICES[number] {
  if (label === null || label.trim() === '') return 'none';
  if (label.trim() === 'Finishing your last session') return 'gate';
  if (label.trim() === 'Checking private transcription…') return 'checking';
  return 'other';
}

/** `firstEnabledMs` = ms from the warm Start attempt until a pressable Start/Download control was first seen; null = never. */
export function warmStartEnabledAfter(firstEnabledMs: number | null): typeof WARM_START_ENABLED_AFTER[number] {
  if (firstEnabledMs === null || !Number.isFinite(firstEnabledMs) || firstEnabledMs < 0) return 'never';
  if (firstEnabledMs < 8_000) return 'lt8s';
  if (firstEnabledMs < 20_000) return '8to20s';
  if (firstEnabledMs < 40_000) return '20to40s';
  return 'never';
}

export function warmStartObservationLine(atFailure: WarmStartSnapshot, firstEnabledMs: number | null): string {
  const enabled = atFailure.disabled === null ? 'none' : atFailure.disabled ? 'no' : 'yes';
  return `PRIVATE_WARM_START_OBSERVATION control=${warmStartControl(atFailure)} enabled=${enabled}`
    + ` notice=${warmStartNotice(atFailure.statusLabel)} enabled_after=${warmStartEnabledAfter(firstEnabledMs)}`
    + ` recording=${atFailure.recording ? 'yes' : 'no'}`;
}
