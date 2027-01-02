/** A6 — the page's real pause detector and store: zeros are a measurement only when this take's audio was heard. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/useSessionStore';
import { useVocalAnalysis } from '../useVocalAnalysis';

const speech = () => new Float32Array(160).fill(0.2);
/** Half a second of talk: a single frame is as short as a click, which is not speech, and a level that never dips is a hum. */
const talk = (play: (frame: Float32Array) => void) => { for (let i = 0; i < 5; i += 1) { play(i % 2 ? new Float32Array(160).fill(0.005) : speech()); vi.advanceTimersByTime(100); } };

describe('pause witness from the page detector', () => {
    beforeEach(() => { vi.useFakeTimers(); useSessionStore.getState().beginPauseTake(); });
    afterEach(() => { vi.useRealTimers(); });

    it('continuous speech with no pauses is a measured zero for this take', () => {
        const { result } = renderHook(() => useVocalAnalysis());
        act(() => { result.current.setIsActive(true); });
        act(() => { talk(result.current.processAudioFrame); });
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

    it('the wait on a microphone that sent no sound is not the speaker’s silence', () => {
        const take = (waitSeconds: number) => {
            const { result } = renderHook(() => useVocalAnalysis());
            act(() => { useSessionStore.setState({ micNoSound: waitSeconds > 0, captureLive: waitSeconds === 0 }); result.current.setIsActive(true); });
            const play = (seconds: number, frame: () => Float32Array) => {
                for (let s = 0; s < seconds; s += 1) act(() => { result.current.processAudioFrame(frame()); vi.advanceTimersByTime(1000); });
            };
            play(waitSeconds, () => new Float32Array(160));
            act(() => { useSessionStore.setState({ micNoSound: false, captureLive: true }); });
            play(6, speech); play(3, () => new Float32Array(160)); play(6, speech);
            act(() => { result.current.setIsActive(false); });
            useSessionStore.setState({ captureLive: false });
            return result.current.pauseMetrics;
        };
        const plain = take(0);
        expect(plain.totalPauses).toBeGreaterThan(0);
        expect(take(20)).toEqual(plain);
    });

    it('CASUALTY: a detector left over from an earlier take cannot vouch for the next one', () => {
        const { result } = renderHook(() => useVocalAnalysis());
        act(() => { result.current.setIsActive(true); });
        act(() => { talk(result.current.processAudioFrame); });
        act(() => { useSessionStore.getState().beginPauseTake(); });
        act(() => { result.current.setIsActive(false); });
        useSessionStore.getState().setPauseMetrics({ ...result.current.pauseMetrics, totalPauses: 9 }, result.current.pauseMeasuredTake);
        expect(useSessionStore.getState()).toMatchObject({ pauseMeasuredTake: null, pauseMetrics: { totalPauses: 0 } });
    });
});
