/**
 * Whether the Focus Points meaning model is ready, readable at the moment a take is started.
 *
 * PO 2026-12-24: "No use should start until both are available." Start is decided synchronously (the button, the press and
 * the controller's own entry), but the matcher is loaded lazily so that Open Mic and a flag-off build never load it. This
 * module holds only a reference to the page's matcher: importing it pulls in no worker, no model and no download.
 */
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import type { MeaningMatcher, MeaningMatcherStatus } from './MeaningMatcher';

type StatusSource = Pick<MeaningMatcher, 'getStatus' | 'subscribe'>;

/** The app could not load its own code for the matcher, so there is no matcher to ask. */
const MODULE_UNAVAILABLE: MeaningMatcherStatus = { kind: 'failed', code: 'MEANING_MODULE_UNAVAILABLE' };

let source: StatusSource | null = null;
let stopWatchingSource: () => void = () => {};
let moduleUnavailable = false;
const listeners = new Set<() => void>();
const notify = (): void => { [...listeners].forEach((listener) => listener()); };

/** Called by `MeaningMatcher.ts` when the page's one matcher is created or replaced. */
export function registerMeaningMatcher(next: StatusSource | null): void {
    stopWatchingSource();
    source = next;
    moduleUnavailable = false;
    stopWatchingSource = next ? next.subscribe(notify) : () => {};
    // The matcher can be created while a component renders, so readers hear of it just after.
    queueMicrotask(notify);
}

export function noteMeaningModuleUnavailable(unavailable: boolean): void {
    if (moduleUnavailable === unavailable) return;
    moduleUnavailable = unavailable;
    notify();
}

/** The model's status, or null when nothing has asked for it on this page yet. */
export function meaningStatus(): MeaningMatcherStatus | null {
    return moduleUnavailable ? MODULE_UNAVAILABLE : source?.getStatus() ?? null;
}

/**
 * TEST BUILDS ONLY (unit tests and the end-to-end build), and only where the feature is off: a stand-in for a ready model, so
 * tests about other things can still record a Focus Points take. A test of the refusal removes it by setting the global to
 * false. `MODE` is folded in every other build, which removes this. It changes only whether Start is held: nothing is judged
 * by meaning, so points stay unverified.
 */
const hasStandInForTests = (): boolean => import.meta.env.MODE === 'test'
    && (globalThis as { __SS_TEST_MEANING_MODEL_STAND_IN__?: unknown }).__SS_TEST_MEANING_MODEL_STAND_IN__ !== false;

export function subscribeToMeaningStatus(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/**
 * Why a Focus Points take may not start: the model is still being prepared, it failed and waits for Try again, or this build has
 * the feature switched off, where a take could only be judged by keywords.
 */
export type FocusStartBlock = 'preparing' | 'failed' | 'unavailable';

/** Null when a take may start as far as the meaning model is concerned. Always null for Open Mic. */
export function focusStartBlock(focusPoints: boolean): FocusStartBlock | null {
    if (!focusPoints) return null;
    if (!isFocusMeaningMatcherEnabled()) return hasStandInForTests() ? null : 'unavailable';
    const kind = meaningStatus()?.kind;
    if (kind === 'ready') return null;
    return kind === 'failed' ? 'failed' : 'preparing';
}

export const FOCUS_START_COPY: Record<FocusStartBlock, { label: string; reason: string }> = {
    preparing: {
        label: 'Getting Focus Points ready',
        reason: 'Start unlocks when meaning-based detection is ready.',
    },
    failed: {
        label: 'Focus Points needs another try',
        reason: 'Meaning-based detection couldn’t be set up. Press Try again under your points.',
    },
    unavailable: {
        label: 'Focus Points isn’t available',
        reason: 'Focus Points isn’t available right now. Open Mic still works.',
    },
};

/**
 * What the page says beside the bar while the model is prepared. At 100% every file is here but the model has still to start and
 * Start is still held, so it says that instead of looking finished.
 */
export function meaningProgressCopy({ pct, fromCache }: Extract<MeaningMatcherStatus, { kind: 'downloading' }>): string {
    if (pct >= 100) return `${fromCache ? 'Loaded' : 'Downloaded'} 100%. Starting meaning-based detection…`;
    return `${fromCache ? 'Loading' : 'Downloading'} meaning-based detection… ${pct}%`;
}
