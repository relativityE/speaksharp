import { describe, it, expect, beforeEach } from 'vitest';
import { useSessionStore } from '@/stores/useSessionStore';
import {
  applyPendingProductSelection,
  chooseFocusPoints,
  chooseOpenMic,
  isTakeInFlight,
  resetProductSelectionWatcherForTests,
} from '../practiceProductSelection';

const briefA = { projectId: 'p-1', briefId: 'b-A', points: ['Budget', 'Timeline'], topic: 'Q4', paceGuideSecPerPoint: null };
const briefB = { projectId: 'p-1', briefId: 'b-B', points: ['Risks'], topic: 'Risks', paceGuideSecPerPoint: 30 };

const recording = () => useSessionStore.setState({ engineSelectionLocked: true, isListening: true, runtimeState: 'RECORDING' });
const savingAfterStop = () => useSessionStore.setState({ engineSelectionLocked: true, isListening: false, runtimeState: 'READY' });
const settled = () => useSessionStore.setState({ engineSelectionLocked: false, isListening: false, runtimeState: 'READY' });
const state = () => useSessionStore.getState();

describe('practiceProductSelection — Open Mic and Focus Points are mutually exclusive', () => {
  beforeEach(() => {
    settled();
    state().setActiveObjectiveBrief(null);
    state().setCompletedObjectiveBrief(null);
    state().setPendingProductSelection(null);
    resetProductSelectionWatcherForTests();
  });

  it('between takes, a choice applies immediately', () => {
    expect(chooseFocusPoints(briefA)).toBe('applied');
    expect(state().activeObjectiveBrief).toEqual(briefA);
    expect(chooseOpenMic()).toBe('applied');
    expect(state().activeObjectiveBrief).toBeNull();
    expect(state().pendingProductSelection).toBeNull();
  });

  it('Focus Points binds a COPY of the selected brief (a later edit of the caller object cannot change the take)', () => {
    const caller = { ...briefA, points: [...briefA.points] };
    chooseFocusPoints(caller);
    caller.points.push('Injected');
    expect(state().activeObjectiveBrief?.points).toEqual(['Budget', 'Timeline']);
  });

  it('mid-take switch attempt (Open Mic → Focus Points): the running Open Mic take is NOT relabelled', () => {
    recording();
    expect(chooseFocusPoints(briefA)).toBe('deferred');
    expect(state().activeObjectiveBrief).toBeNull();
    expect(state().pendingProductSelection).toEqual({ product: 'focus_points', brief: briefA });
  });

  it('mid-take switch attempt (Focus Points → Open Mic): the running Focus take keeps its brief', () => {
    state().setActiveObjectiveBrief(briefA);
    recording();
    expect(chooseOpenMic()).toBe('deferred');
    expect(state().activeObjectiveBrief).toEqual(briefA);
  });

  it('a deferred choice applies when the controller releases its lock — not when listening alone stops', () => {
    state().setActiveObjectiveBrief(briefA);
    recording();
    chooseOpenMic();
    savingAfterStop(); // stop pressed; save/retry still owns the lock
    expect(state().activeObjectiveBrief).toEqual(briefA);
    settled();
    expect(state().activeObjectiveBrief).toBeNull();
    expect(state().pendingProductSelection).toBeNull();
  });

  it('the LAST choice made mid-take wins, and it is exactly the brief that was chosen', () => {
    recording();
    chooseFocusPoints(briefA);
    chooseFocusPoints(briefB);
    settled();
    expect(state().activeObjectiveBrief).toEqual(briefB);
  });

  it('choosing Open Mic during an Open Mic take is a no-op and cancels a pending Focus choice', () => {
    recording();
    chooseFocusPoints(briefA);
    expect(chooseOpenMic()).toBe('applied');
    expect(state().pendingProductSelection).toBeNull();
    settled();
    expect(state().activeObjectiveBrief).toBeNull();
  });

  it('choosing a product never touches the finished take\'s review (past recordings stay readable)', () => {
    state().setCompletedObjectiveBrief(briefA);
    chooseOpenMic();
    expect(state().completedObjectiveBrief).toEqual(briefA);
  });

  it('CONTROL: applyPendingProductSelection refuses while a take is in flight', () => {
    recording();
    chooseFocusPoints(briefA);
    expect(applyPendingProductSelection()).toBe(false);
    expect(state().activeObjectiveBrief).toBeNull();
    expect(isTakeInFlight()).toBe(true);
  });

  it('the LAST explicit choice wins: Open Mic chosen after a queued Focus choice (mid Focus take) replaces it', () => {
    state().setActiveObjectiveBrief(briefA);
    recording();
    chooseFocusPoints(briefB);
    expect(chooseOpenMic()).toBe('deferred');
    expect(state().pendingProductSelection).toEqual({ product: 'open_mic' });
    settled();
    expect(state().activeObjectiveBrief).toBeNull();
  });
});
