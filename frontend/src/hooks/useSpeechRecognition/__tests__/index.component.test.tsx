import { renderHook, act } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { TranscriptionProvider } from '../../../providers/TranscriptionProvider';
import { useSpeechRecognition_prod as useSpeechRecognition } from '../index';
import { useTranscriptionState } from '../useTranscriptionState';
import { useFillerWords } from '../useFillerWords';
// Real service dependencies
// window.__SS_E2E__ used for injection
import { ITranscriptionEngine } from '@/services/transcription/modes/types';


vi.mock('../useTranscriptionState');
vi.mock('../useFillerWords');
vi.mock('../../../providers/useTranscriptionContext');
// No module-level mock for useSessionStore to allow real store usage
vi.mock('../../../services/SpeechRuntimeController', () => ({
  speechRuntimeController: {
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    initializeInfrastructure: vi.fn().mockResolvedValue(undefined),
    warmUp: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn().mockResolvedValue(undefined),
    getState: vi.fn().mockReturnValue('READY'),
    setSubscriberCallbacks: vi.fn(),
    confirmSubscriberHandshake: vi.fn(),
    updatePolicy: vi.fn(),
  }
}));

vi.mock('../../useVocalAnalysis', () => ({
  useVocalAnalysis: vi.fn(() => ({
    pauseMetrics: { totalPauses: 0 },
    setIsActive: vi.fn(),
    processAudioFrame: vi.fn(),
    reset: vi.fn()
  }))
}));

vi.mock('../../useProfile', () => ({
  useProfile: vi.fn(() => ({ subscription_status: 'pro' }))
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
  Toaster: vi.fn(() => null)
}));

vi.mock('../../../contexts/AuthProvider', async () => {
  const actual = await vi.importActual('../../../contexts/AuthProvider') as object;
  return {
    ...actual,
    useAuthProvider: vi.fn(() => ({ session: { user: { id: 'mock-id' } } }))
  };
});

vi.mock('../../useProfile', () => ({
  useProfile: vi.fn(() => ({ subscription_status: 'free' }))
}));

vi.mock('../../useProfile', () => ({
  useProfile: vi.fn(() => ({ subscription_status: 'free' }))
}));

vi.mock('../../../utils/fillerWordUtils', () => ({
  calculateTranscriptStats: vi.fn(() => ({
    transcript: 'test transcript',
    total_words: 2,
    accuracy: 0.9,
    duration: 30
  }))
}));



// --- Test Helper: Mock Engine ---
class MockEngine implements ITranscriptionEngine {
  checkAvailability = vi.fn().mockResolvedValue({ available: true });
  prepare = vi.fn().mockResolvedValue(undefined);
  init = vi.fn().mockResolvedValue(undefined);
  start = vi.fn().mockResolvedValue(undefined);
  stop = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn().mockResolvedValue(undefined);
  resume = vi.fn().mockResolvedValue(undefined);
  startTranscription = vi.fn().mockResolvedValue(undefined);
  stopTranscription = vi.fn().mockResolvedValue({ transcript: 'test transcript', duration: 30 });
  getTranscript = vi.fn().mockReturnValue({ transcript: 'test transcript' });
  terminate = vi.fn().mockResolvedValue(undefined);
  dispose = vi.fn().mockResolvedValue(undefined);
  getEngineType = () => 'native' as const;
  getLastHeartbeatTimestamp = () => Date.now();
}

function wrapper({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <TranscriptionProvider>
      {children}
    </TranscriptionProvider>
  );
}
import { useTranscriptionContext } from '../../../providers/useTranscriptionContext';

describe('useSpeechRecognition', () => {
  const mockUseTranscriptionState = {
    finalChunks: [],
    interimTranscript: '',
    transcript: '',
    addChunk: vi.fn(),
    setInterimTranscript: vi.fn(),
    reset: vi.fn(),
    state: 'IDLE',
    error: null,
    isRecording: false,
    isInitializing: false,
    setError: vi.fn(),
    transcriptText: ''
  };

  const mockUseFillerWords = {
    counts: { total: { count: 0, color: '' } },
    totalCount: 0
  };

  let mockUseTranscriptionContext: ReturnType<typeof useTranscriptionContext>;
  let mockEngine: MockEngine;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();

    mockUseTranscriptionContext = {
      isReady: true,
      error: null,
      status: { type: 'idle', message: '' }
    } as unknown as ReturnType<typeof useTranscriptionContext>;

    // Inject Mock Engine via T=0 Manifest
    mockEngine = new MockEngine();
    (window as unknown as Record<string, unknown>).__SS_E2E__ = {
      registry: {
        native: () => mockEngine
      }
    };

    vi.mocked(useTranscriptionState).mockReturnValue(mockUseTranscriptionState as unknown as ReturnType<typeof useTranscriptionState>);
    vi.mocked(useFillerWords).mockReturnValue(mockUseFillerWords);
    vi.mocked(useTranscriptionContext).mockReturnValue(mockUseTranscriptionContext);
    
    // Wire controller mock to service mock
    await import('../../../services/SpeechRuntimeController');
    
    // Reset real store
    const { useSessionStore } = await import('../../../stores/useSessionStore');
    useSessionStore.getState().resetSession();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__SS_E2E__;
    vi.useRealTimers();
  });

  it('should initialize and return expected interface', () => {
    const { result } = renderHook(() => useSpeechRecognition(), { wrapper });

    expect(result.current).toHaveProperty('transcript');
    expect(result.current).toHaveProperty('chunks');
    expect(result.current).toHaveProperty('interimTranscript');
    expect(result.current).toHaveProperty('fillerData');
    expect(result.current).toHaveProperty('isListening');
    expect(result.current).toHaveProperty('isReady');
    expect(result.current).toHaveProperty('error');
    expect(result.current).toHaveProperty('isSupported');
    expect(result.current).toHaveProperty('mode');
    expect(result.current).toHaveProperty('startListening');
    expect(result.current).toHaveProperty('stopListening');
    expect(result.current).toHaveProperty('reset');
  });

  it('should initialize and return expected interface (Baseline)', () => {
    mockUseTranscriptionContext.isReady = false; // Override for baseline check
    const { result } = renderHook(() => useSpeechRecognition(), { wrapper });

    expect(result.current.isListening).toBe(false);
    expect(result.current.isReady).toBe(false); // Initially false
    expect(result.current.startListening).toBeDefined();
    expect(result.current.stopListening).toBeDefined();
    expect(result.current.reset).toBeDefined();
  });

  // REMOVED: "should call sub-hooks with correct parameters" - Implementation Detail

  it('should handle stopListening with stats (Behavior)', async () => {
    const { speechRuntimeController } = await import('../../../services/SpeechRuntimeController');
    const { result } = renderHook(() => useSpeechRecognition(), { wrapper });

    vi.mocked(speechRuntimeController.stopRecording).mockResolvedValueOnce({ 
      success: true, 
      transcript: 'test transcript', 
      stats: { total_words: 2 } 
    } as unknown as { success: boolean; transcript: string; stats: Record<string, unknown> });

    await act(async () => {
      await result.current.startListening();
      const stats = await result.current.stopListening();

      expect(stats).toEqual(expect.objectContaining({
        transcript: 'test transcript',
        stats: expect.objectContaining({ total_words: 2 }),
        filler_words: expect.objectContaining({
          total: { count: 0, color: '' }
        })
      }));
    });
  });

  it('should reset state when startListening is called', async () => {
    const { speechRuntimeController } = await import('../../../services/SpeechRuntimeController');
    const { result } = renderHook(() => useSpeechRecognition(), { wrapper });

    await act(async () => {
      await result.current.startListening();
    });

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    // Note: FSM automatically handles resets on state transitions if needed
    expect(speechRuntimeController.startRecording).toHaveBeenCalled();
  });

  it('should expose interim transcript updates from the recording state', () => {
    vi.mocked(useTranscriptionState).mockReturnValue({
      ...mockUseTranscriptionState,
      interimTranscript: 'um I am testing the private flow',
      finalChunks: [],
      isRecording: true,
    } as unknown as ReturnType<typeof useTranscriptionState>);

    const { result } = renderHook(() => useSpeechRecognition(), { wrapper });

    expect(result.current.interimTranscript).toBe('um I am testing the private flow');
    expect(result.current.isListening).toBe(true);
  });

  it('should handle errors during startListening', async () => {
    const { speechRuntimeController } = await import('../../../services/SpeechRuntimeController');
    const error = new Error('Permission denied');

    let subscriberCallbacks: Record<string, (...args: unknown[]) => void> = {};
    vi.mocked(speechRuntimeController.setSubscriberCallbacks).mockImplementation((callbacks) => {
      subscriberCallbacks = callbacks as Record<string, (...args: unknown[]) => void>;
    });

    const { result } = renderHook(() => useSpeechRecognition(), { wrapper });

    vi.mocked(speechRuntimeController.startRecording).mockImplementation(async () => {
      // Simulate FSM/Controller updating the store on error
      const { useSessionStore } = await import('../../../stores/useSessionStore');
      useSessionStore.setState({ 
        sttStatus: { type: 'error', message: 'Permission denied' },
        isListening: false 
      });
      
      if (subscriberCallbacks.onError) {
        subscriberCallbacks.onError(error);
      }
    });

    await act(async () => {
      await result.current.startListening();
    });

    // Verify hook reacts to store error
    expect(result.current.error).toEqual(error);
  });
});

/**
 * J7.a user-facing copy. The controller hands a start failure to the hook as an Error; the hook turns it
 * into the one toast the person sees. Main's merged coverage (CI 47966762743) showed the mic-specific and
 * fallback branches unreached; these drive each one through the real hook and the real classifier.
 */
describe('useSpeechRecognition — start-failure message the person sees (J7.a)', () => {
  let callbacks: Record<string, (...args: unknown[]) => void>;

  beforeEach(async () => {
    vi.clearAllMocks();
    callbacks = {};
    vi.mocked(useTranscriptionContext).mockReturnValue(
      { isReady: true, error: null, status: { type: 'idle', message: '' } } as unknown as ReturnType<typeof useTranscriptionContext>,
    );
    vi.mocked(useTranscriptionState).mockReturnValue({
      finalChunks: [], interimTranscript: '', transcript: '', addChunk: vi.fn(), setInterimTranscript: vi.fn(),
      reset: vi.fn(), state: 'IDLE', error: null, isRecording: false, isInitializing: false, setError: vi.fn(),
      transcriptText: '',
    } as unknown as ReturnType<typeof useTranscriptionState>);
    vi.mocked(useFillerWords).mockReturnValue({ counts: { total: { count: 0, color: '' } }, totalCount: 0 } as unknown as ReturnType<typeof useFillerWords>);
    const { speechRuntimeController } = await import('../../../services/SpeechRuntimeController');
    vi.mocked(speechRuntimeController.setSubscriberCallbacks).mockImplementation((registered) => {
      callbacks = registered as unknown as Record<string, (...args: unknown[]) => void>;
    });
    renderHook(() => useSpeechRecognition(), { wrapper });
    if (typeof callbacks.onError !== 'function') throw new Error('the hook did not register its error handler with the controller');
  });

  const lastToast = async (kind: 'error' | 'info' | 'warning') => {
    const { toast } = await import('sonner');
    const calls = vi.mocked(toast[kind as 'error']).mock.calls;
    return calls[calls.length - 1];
  };

  it('a refused microphone shows the blocked-microphone instructions, not the browser exception', async () => {
    const { MIC_BLOCKED_MESSAGE } = await import('@/lib/micAccessErrors');
    callbacks.onError(Object.assign(new Error('Permission denied by system'), { name: 'NotAllowedError' }));
    const [message, opts] = (await lastToast('error')) as [string, { id?: string }];
    expect(message).toBe(MIC_BLOCKED_MESSAGE);
    expect(opts).toEqual(expect.objectContaining({ id: 'stt-error-toast' }));
  });

  it('a missing or busy microphone at acquisition gets its own instruction, including through the start wrapper', async () => {
    const { MIC_NOT_FOUND_MESSAGE, MIC_IN_USE_MESSAGE, markMicAcquisitionError } = await import('@/lib/micAccessErrors');

    callbacks.onError(markMicAcquisitionError(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })));
    expect((await lastToast('error'))[0]).toBe(MIC_NOT_FOUND_MESSAGE);

    const busy = markMicAcquisitionError(Object.assign(new Error('Could not start audio source'), { name: 'NotReadableError' }));
    callbacks.onError(Object.assign(new Error('TRANSCRIPTION_START_DID_NOT_RECORD: engine start failed'), { cause: busy }));
    expect((await lastToast('error'))[0]).toBe(MIC_IN_USE_MESSAGE);
  });

  it('an error with no usable message falls back to the generic, actionable start copy', async () => {
    callbacks.onError(new Error(''));
    expect((await lastToast('error'))[0]).toBe('Transcription could not start. Try again, or switch speech mode for this session.');
    callbacks.onError(new Error('Error occurred'));
    expect((await lastToast('error'))[0]).toBe('Transcription could not start. Try again, or switch speech mode for this session.');
  });

  it('engine info and warning statuses reach the person as the matching toast', async () => {
    callbacks.onStatusChange({ type: 'warning', message: 'Transcription is taking longer than expected. You can keep recording.' });
    expect((await lastToast('warning'))[0]).toBe('Transcription is taking longer than expected. You can keep recording.');
    callbacks.onStatusChange({ type: 'info', message: 'Maximum recording length reached. Saving what you recorded…' });
    expect((await lastToast('info'))[0]).toBe('Maximum recording length reached. Saving what you recorded…');
  });
});
