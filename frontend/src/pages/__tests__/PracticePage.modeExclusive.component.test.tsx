import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '../../../tests/support/test-utils';
import PracticePage from '../PracticePage';
import { useSessionStore } from '@/stores/useSessionStore';

const navigateSpy = vi.fn();
vi.mock('react-router-dom', async (orig) => {
  const actual = await orig<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigateSpy };
});
vi.mock('@/services/practiceTelemetry', () => ({
  trackPracticeEntryViewed: vi.fn(),
  trackPracticeModeSelected: vi.fn(),
  trackFreeformPracticeStarted: vi.fn(),
}));
vi.mock('@/contexts/AuthProvider', async (orig) => {
  const actual = await orig<typeof import('@/contexts/AuthProvider')>();
  return { ...actual, useAuthProvider: () => ({ user: { id: 'u-1', email: 'me@example.com' } }) };
});
vi.mock('@/hooks/useUsageLimit', () => ({ useUsageLimit: () => ({ data: undefined }) }));
vi.mock('@/hooks/useRecentPracticeSummary', () => ({ useRecentPracticeSummary: () => ({ data: [], isLoading: false }) }));

const savedBrief = { projectId: 'p-1', briefId: 'b-1', points: ['Budget', 'Timeline'], topic: 'Q4 plan', paceGuideSecPerPoint: null };

describe('PracticePage — Open Mic and Focus Points are mutually exclusive', () => {
  beforeEach(() => {
    navigateSpy.mockReset();
    useSessionStore.getState().setActiveObjectiveBrief(null);
    useSessionStore.getState().setCompletedObjectiveBrief(null);
    useSessionStore.getState().setPendingProductSelection(null);
    useSessionStore.setState({ engineSelectionLocked: false, isListening: false, runtimeState: 'IDLE' });
  });

  it('choosing Open Mic from Home retires a saved Focus Points brief, so it cannot leak into the take', () => {
    useSessionStore.getState().setActiveObjectiveBrief(savedBrief);
    useSessionStore.getState().setCompletedObjectiveBrief(savedBrief);
    render(<PracticePage />);
    fireEvent.click(screen.getByTestId('practice-card-freeform'));
    expect(navigateSpy).toHaveBeenCalledWith('/session');
    expect(useSessionStore.getState().activeObjectiveBrief).toBeNull();
    // The finished take's review belongs to that take (past recordings stay readable); the next Start clears it.
    expect(useSessionStore.getState().completedObjectiveBrief).toEqual(savedBrief);
  });

  it('CONTROL: with no saved brief, choosing Open Mic still goes straight to /session', () => {
    render(<PracticePage />);
    fireEvent.click(screen.getByTestId('practice-card-freeform'));
    expect(navigateSpy).toHaveBeenCalledWith('/session');
    expect(useSessionStore.getState().activeObjectiveBrief).toBeNull();
  });

  it('direct navigation to Focus Points setup mid-take: choosing Open Mic is DEFERRED, not applied to the running take', () => {
    useSessionStore.getState().setActiveObjectiveBrief(savedBrief);
    useSessionStore.setState({ engineSelectionLocked: true, isListening: true, runtimeState: 'RECORDING' });
    render(<PracticePage />);
    fireEvent.click(screen.getByTestId('practice-card-freeform'));
    expect(useSessionStore.getState().activeObjectiveBrief).toEqual(savedBrief);
    expect(useSessionStore.getState().pendingProductSelection).toEqual({ product: 'open_mic' });
    useSessionStore.setState({ engineSelectionLocked: false, isListening: false, runtimeState: 'READY' });
    expect(useSessionStore.getState().activeObjectiveBrief).toBeNull();
    expect(useSessionStore.getState().pendingProductSelection).toBeNull();
  });
});
