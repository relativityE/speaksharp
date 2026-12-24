/** A6 — the page's real pause detector and store: zeros are a measurement only when this take's audio was heard. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/useSessionStore';
import { useVocalAnalysis } from '../useVocalAnalysis';

const speech = () => new Float32Array(160).fill(0.2);

describe('pause witness from the page detector', () => {
    beforeEach(() => { vi.useFakeTimers(); useSessionStore.getState().beginPauseTake(); });
    afterEach(() => { vi.useRealTimers(); });

    it('continuous speech with no pauses is a measured zero for this take', () => {
        const { result } = renderHook(() => useVocalAnalysis());
        act(() => { result.current.setIsActive(true); });
        act(() => { result.current.processAudioFrame(speech()); });
        act(() => { result.current.setIsActive(false); });
        expect(result.current.pauseMetrics.totalPauses).toBe(0);
        expect(result.current.pauseMeasuredTake).toBe(useSessionStore.getState().pauseTake);
    });

    it('CASUALTY: a take whose audio never reached the detector is not a measured zero', () => {
        const { result } = renderHook(() => useVocalAnalysis());
        act(() => { result.current.setIsActive(true); });
        act(() => { vi.advanceTimersByTime(3000); });
        act(() => { result.current.setIsActive(false); });
        expect(result.current.pauseMetrics.totalPauses).toBe(0);
        expect(result.current.pauseMeasuredTake).toBeNull();
    });

    it('CASUALTY: a detector left over from an earlier take cannot vouch for the next one', () => {
        const { result } = renderHook(() => useVocalAnalysis());
        act(() => { result.current.setIsActive(true); });
        act(() => { result.current.processAudioFrame(speech()); });
        act(() => { useSessionStore.getState().beginPauseTake(); });
        act(() => { result.current.setIsActive(false); });
        useSessionStore.getState().setPauseMetrics({ ...result.current.pauseMetrics, totalPauses: 9 }, result.current.pauseMeasuredTake);
        expect(useSessionStore.getState()).toMatchObject({ pauseMeasuredTake: null, pauseMetrics: { totalPauses: 0 } });
    });
});
