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
export const WARM_START_BUCKETS = ['lt8s', '8to20s', '20to40s', 'over40s'] as const;
export const WARM_START_ENABLED_AFTER = [...WARM_START_BUCKETS, 'never', 'expired', 'unavailable'] as const;
export const WARM_START_PRESS_TO_FAIL = [...WARM_START_BUCKETS, 'none', 'unavailable'] as const;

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

/**
 * The in-page probe's own record, read in the same evaluate as the snapshot. All times are `performance.now()` of the warm
 * document, so they count from that document's start (the reload). null means the probe was not installed or not readable.
 */
export interface WarmStartProbe {
  /** When a pressable Start or Download control (or the recorder) was first seen; null = never seen. */
  firstEnabledMs: number | null;
  /** When the Start or Download control was pressed (capture-phase click); null = never pressed. */
  pressedMs: number | null;
  /** When the observer stopped watching without seeing a pressable control; null = still watching (or it was seen). */
  expiredMs: number | null;
  /** When this observation was read. */
  nowMs: number;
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

const validMs = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const bucket = (ms: number): typeof WARM_START_BUCKETS[number] =>
  ms < 8_000 ? 'lt8s' : ms < 20_000 ? '8to20s' : ms < 40_000 ? '20to40s' : 'over40s';

/**
 * From the warm document's start until a pressable Start/Download was first seen. `never` only when the probe was read and
 * was still watching the whole time; `expired` when it stopped watching before the read without seeing one.
 */
export function warmStartEnabledAfter(probe: WarmStartProbe | null): typeof WARM_START_ENABLED_AFTER[number] {
  if (!probeReadable(probe)) return 'unavailable';
  if (probe.firstEnabledMs !== null) return bucket(probe.firstEnabledMs);
  return probe.expiredMs === null ? 'never' : 'expired';
}

/** The warm-start stage timed from the Start press itself until the failure was read; `none` when nothing was pressed. */
export function warmStartPressToFail(probe: WarmStartProbe | null): typeof WARM_START_PRESS_TO_FAIL[number] {
  if (!probeReadable(probe)) return 'unavailable';
  if (probe.pressedMs === null) return 'none';
  return probe.nowMs >= probe.pressedMs ? bucket(probe.nowMs - probe.pressedMs) : 'unavailable';
}

function probeReadable(probe: WarmStartProbe | null): probe is WarmStartProbe {
  return probe !== null && validMs(probe.nowMs) && (probe.firstEnabledMs === null || validMs(probe.firstEnabledMs))
    && (probe.pressedMs === null || validMs(probe.pressedMs)) && (probe.expiredMs === null || validMs(probe.expiredMs));
}

/** How long the probe watches: past the warm stage's own longest wait (180 s readiness plus app readiness and the take). */
export const WARM_START_WATCH_MS = 600_000;

/**
 * Report-only: install the passive observer with addInitScript BEFORE the warm reload, so it runs from the warm document's
 * start (top frame only). It notes when a pressable Start or Download control (or the recorder) first appears, when that
 * control is pressed (a capture-phase listener that never prevents or changes the click), and, if it stops watching first,
 * when. It never clicks and never feeds a wait or an assertion. An install failure is swallowed: the read then reports
 * probe=unavailable, and the test goes on exactly as it would without the probe.
 */
export async function installWarmStartProbe(page: { addInitScript: (fn: (arg: { stopId: string; watchMs: number }) => void, arg: { stopId: string; watchMs: number }) => Promise<unknown> },
  stopId: string): Promise<boolean> {
  try {
    await page.addInitScript(({ stopId: stop, watchMs }) => {
      if (window !== window.top) return;
      const probe = { firstEnabledMs: null as number | null, pressedMs: null as number | null, expiredMs: null as number | null };
      (window as unknown as { __warmStartProbe?: typeof probe }).__warmStartProbe = probe;
      const CONTROL = '[data-testid="mic-card"] [data-testid="mic-start"], [data-testid="mic-card"] [data-testid="mic-download"]';
      const check = () => {
        if (probe.firstEnabledMs !== null) return;
        const control = document.querySelector<HTMLButtonElement>(CONTROL);
        if (document.querySelector(`[data-testid="${stop}"]`) || (control && !control.disabled)) {
          probe.firstEnabledMs = performance.now();
          observer.disconnect();
        }
      };
      const observer = new MutationObserver(check);
      observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'data-testid'] });
      setTimeout(() => {
        if (probe.firstEnabledMs !== null) return;
        observer.disconnect();
        probe.expiredMs = performance.now();
      }, watchMs);
      document.addEventListener('click', (event) => {
        if (probe.pressedMs === null && event.target instanceof Element && event.target.closest(CONTROL)) probe.pressedMs = performance.now();
      }, { capture: true, passive: true });
    }, { stopId, watchMs: WARM_START_WATCH_MS });
    return true;
  } catch {
    return false;
  }
}

export function warmStartObservationLine(atFailure: WarmStartSnapshot, probe: WarmStartProbe | null): string {
  const enabled = atFailure.disabled === null ? 'none' : atFailure.disabled ? 'no' : 'yes';
  const readable = probeReadable(probe);
  return `PRIVATE_WARM_START_OBSERVATION probe=${readable ? 'ok' : 'unavailable'} control=${warmStartControl(atFailure)}`
    + ` enabled=${enabled} notice=${warmStartNotice(atFailure.statusLabel)} enabled_after=${warmStartEnabledAfter(probe)}`
    + ` pressed=${probeReadable(probe) && probe.pressedMs !== null ? 'yes' : 'no'} press_to_fail=${warmStartPressToFail(probe)}`
    + ` recording=${atFailure.recording ? 'yes' : 'no'}`;
}
