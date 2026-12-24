/**
 * Open Mic and Focus Points are MUTUALLY EXCLUSIVE products (PO 2026-11-30).
 *
 * The user chooses one before each take. The controller snapshots that choice at Start
 * (`snapshotProgressModeAtRecordingBoundary`) and keeps it through stop, save, retry and review. Every
 * entry point that changes the product therefore goes through here, so no surface can:
 *  - carry a saved Focus Points brief into an Open Mic take (choosing Open Mic always retires it), or
 *  - relabel a take that is still in flight (a change made mid-take is DEFERRED to the next take and
 *    applied when the controller releases its lock, whatever ended the take).
 *
 * The finished take's review (`completedObjectiveBrief`) is never touched here: it belongs to the take
 * that produced it, and the next Start clears it.
 */
import { useSessionStore } from '@/stores/useSessionStore';

export type ObjectiveBrief = NonNullable<ReturnType<typeof useSessionStore.getState>['activeObjectiveBrief']>;
export type PendingProductSelection = { product: 'open_mic' } | { product: 'focus_points'; brief: ObjectiveBrief };
export type ProductSelectionOutcome = 'applied' | 'deferred';

const IN_FLIGHT_STATES: ReadonlySet<string> = new Set(['INITIATING', 'ENGINE_INITIALIZING', 'RECORDING', 'STOPPING']);

type TakeState = Pick<ReturnType<typeof useSessionStore.getState>, 'engineSelectionLocked' | 'isListening' | 'runtimeState'>;

/** The controller's published lock is the authority; the lifecycle states are a defensive presentation guard. */
export function isTakeInFlight(state: TakeState = useSessionStore.getState()): boolean {
  return state.engineSelectionLocked || state.isListening || IN_FLIGHT_STATES.has(state.runtimeState);
}

function apply(selection: PendingProductSelection): void {
  const store = useSessionStore.getState();
  store.setActiveObjectiveBrief(selection.product === 'focus_points' ? copyBrief(selection.brief) : null);
}

function copyBrief(brief: ObjectiveBrief): ObjectiveBrief {
  return { ...brief, ...(brief.points ? { points: [...brief.points] } : {}) };
}

function select(selection: PendingProductSelection): ProductSelectionOutcome {
  ensurePendingProductSelectionWatcher();
  const store = useSessionStore.getState();
  // Choosing the product the take already is (Open Mic during an Open Mic take) changes nothing and
  // cancels any other pending choice; it must not announce a switch that is not happening.
  if (selection.product === 'open_mic' && !store.activeObjectiveBrief) {
    store.setPendingProductSelection(null);
    return 'applied';
  }
  if (isTakeInFlight(store)) {
    store.setPendingProductSelection(selection);
    return 'deferred';
  }
  store.setPendingProductSelection(null);
  apply(selection);
  return 'applied';
}

/**
 * Whether a Focus Points press no longer stands: the person has since chosen Open Mic or other points. A choice that had to be
 * deferred counts at once, because the take it was deferred for has not begun.
 */
export function focusChoiceChanged(
  pressedFor: ObjectiveBrief,
  state: Pick<ReturnType<typeof useSessionStore.getState>, 'activeObjectiveBrief' | 'pendingProductSelection'> = useSessionStore.getState(),
): boolean {
  return state.activeObjectiveBrief !== pressedFor || Boolean(state.pendingProductSelection);
}

/** Choose Open Mic for the next take: no Focus brief, markers or Focus coaching can reach it. */
export function chooseOpenMic(): ProductSelectionOutcome {
  return select({ product: 'open_mic' });
}

/** Choose Focus Points with exactly this brief for the next take. */
export function chooseFocusPoints(brief: ObjectiveBrief): ProductSelectionOutcome {
  return select({ product: 'focus_points', brief: copyBrief(brief) });
}

/**
 * Applies a deferred choice once the take has fully settled. Idempotent; safe to call from any effect.
 * Returns true when a pending choice was applied.
 */
export function applyPendingProductSelection(): boolean {
  const store = useSessionStore.getState();
  const pending = store.pendingProductSelection;
  if (!pending || isTakeInFlight(store)) return false;
  store.setPendingProductSelection(null);
  apply(pending);
  return true;
}

// Apply a deferred choice at terminal settlement even when no component that requested it is mounted
// (the user may have left the page that made the choice). Registered once per module instance.
let unsubscribe: (() => void) | null = null;
export function ensurePendingProductSelectionWatcher(): void {
  if (unsubscribe) return;
  // Partial store doubles in unrelated tests have no `subscribe`; the real store always does.
  if (typeof useSessionStore.subscribe !== 'function') return;
  unsubscribe = useSessionStore.subscribe((state, prev) => {
    if (!state.pendingProductSelection) return;
    if (isTakeInFlight(state)) return;
    if (isTakeInFlight(prev) || state.pendingProductSelection !== prev.pendingProductSelection) applyPendingProductSelection();
  });
}
ensurePendingProductSelectionWatcher();

/** Test seam only. */
export function resetProductSelectionWatcherForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  ensurePendingProductSelectionWatcher();
}
