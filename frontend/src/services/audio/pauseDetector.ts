// Pause detection via audio amplitude analysis
// Detects silence gaps > 500ms as pauses

import { SESSION_PAUSE } from '../transcription/sttConstants';

export interface PauseMetrics {
    totalPauses: number;
    averagePauseDuration: number; // in seconds
    longestPause: number; // in seconds
    pausesPerMinute: number;
    silencePercentage: number;
    transitionPauses: number; // 0.5s - 1.5s
    extendedPauses: number;   // > 1.5s
    /** Criterion 6: seconds from the first speech to the last, which everything above is measured over. Absent when no speech was found. */
    speechSpanSeconds?: number;
    /** Seconds from the start of recording to the first speech. Used only while recording; never saved. */
    speechStartSeconds?: number;
    /** The same numbers over the whole recording, as every take was measured before. Only a closed-tab checkpoint saves these. */
    wholeRecording?: Omit<PauseMetrics, 'speechSpanSeconds' | 'speechStartSeconds' | 'wholeRecording'>;
}

/** Sound between two pauses. `loudMs` leaves out the short gaps inside it; `peak` is its loudest frame. */
interface Sound { start: number; end: number; loudMs: number; peak: number }
/** A mouse click, a key or a knock is over sooner than this. */
const MIN_SPEECH_MS = 200;

export class PauseDetector {
    private baseThreshold: number;
    private silenceThreshold: number;
    private minPauseDuration: number;
    private pauses: { start: number; end: number }[] = [];
    private currentPauseStart: number | null = null;
    private isSilent: boolean = false;
    private sounds: Sound[] = [];
    private loudSince: number | null = null;
    private sessionStartTime: number;
    private noiseFloor: number = 0.001; // Initial floor
    private rollingRMS: number[] = [];
    /** A6: usable frames measured since the last reset, so "no pauses" can be told from "nothing was heard". */
    private measuredFrames = 0;
    private readonly MAX_ROLLING_SAMPLES = 50; // ~5 seconds at 100ms updates

    constructor(
        silenceThreshold: number = SESSION_PAUSE.SILENCE_RMS_THRESHOLD,
        minPauseDuration: number = SESSION_PAUSE.MIN_SILENCE_MS,
        startTime?: number,
    ) {
        this.baseThreshold = silenceThreshold;
        this.silenceThreshold = silenceThreshold;
        this.minPauseDuration = minPauseDuration;
        this.sessionStartTime = startTime ?? Date.now();
    }

    /**
     * Process audio frame and detect pauses.
     * `nowMs` lets callers drive timing deterministically (e.g. from a telemetry event timestamp);
     * it defaults to `Date.now()` so existing callers are unaffected.
     */
    public processAudioFrame(audioData: Float32Array, nowMs?: number): void {
        const rms = this.calculateRMS(audioData);
        const now = nowMs ?? Date.now();
        if (Number.isFinite(rms)) this.measuredFrames += 1; // an empty or corrupt frame measures nothing

        // Always track noise floor candidates
        this.updateNoiseFloor(rms);

        if (rms < this.silenceThreshold) {
            // Audio is silent relative to threshold
            if (!this.isSilent) {
                // Silence just started
                this.isSilent = true;
                this.currentPauseStart = now;
                this.endLoud(now);
            }
        } else {
            // Audio is not silent (person is speaking)
            if (this.isSilent && this.currentPauseStart !== null) {
                // Silence just ended - check if it was long enough to be a pause
                const pauseDuration = now - this.currentPauseStart;
                if (pauseDuration >= this.minPauseDuration) {
                    this.pauses.push({
                        start: this.currentPauseStart,
                        end: now,
                    });
                }
                this.isSilent = false;
                this.currentPauseStart = null;
            }
            this.hearLoud(rms, now);
        }
    }

    private hearLoud(rms: number, now: number): void {
        if (!Number.isFinite(rms)) return;
        const last = this.sounds[this.sounds.length - 1];
        if (this.loudSince !== null && last) { last.end = now; last.peak = Math.max(last.peak, rms); return; }
        this.loudSince = now;
        // A gap too short to be a pause is inside speech, not between two sounds.
        if (last && now - last.end < this.minPauseDuration) { last.end = now; last.peak = Math.max(last.peak, rms); return; }
        this.sounds.push({ start: now, end: now, loudMs: 0, peak: rms });
    }

    private endLoud(now: number): void {
        const last = this.sounds[this.sounds.length - 1];
        if (this.loudSince !== null && last) { last.loudMs += now - this.loudSince; last.end = now; }
        this.loudSince = null;
    }

    /**
     * From the first speech to the last. A click is too short to be speech. A steady hum is loud only until the threshold has learned it,
     * so a sound that never rose above the level learned since is not speech either.
     */
    private speechSpan(now: number): { start: number; end: number } | null {
        const speech = this.sounds.map((sound, i) => (this.loudSince !== null && i === this.sounds.length - 1
            ? { ...sound, end: now, loudMs: sound.loudMs + now - this.loudSince } : sound))
            .filter((sound) => sound.loudMs >= MIN_SPEECH_MS && sound.peak >= this.silenceThreshold);
        return speech.length > 0 ? { start: speech[0].start, end: speech[speech.length - 1].end } : null;
    }

    /**
     * Update the noise floor based on steady-state silence
     */
    private updateNoiseFloor(rms: number): void {
        this.rollingRMS.push(rms);
        if (this.rollingRMS.length > this.MAX_ROLLING_SAMPLES) {
            this.rollingRMS.shift();
        }

        // Noise floor is the minimum observed volume + a safety margin
        // We use the 10th percentile to avoid strictly following the absolute quietest spike
        const sorted = [...this.rollingRMS].sort((a, b) => a - b);
        const index = Math.floor(sorted.length * 0.1);
        const newFloor = sorted[index] || this.noiseFloor;

        // Slowly adapt 
        this.noiseFloor = this.noiseFloor * 0.9 + newFloor * 0.1;

        // Threshold is always at least the base threshold, or 50% above noise floor
        this.silenceThreshold = Math.max(this.baseThreshold, this.noiseFloor * 1.5);
    }

    /**
     * Calculate RMS (Root Mean Square) of audio signal
     */
    private calculateRMS(audioData: Float32Array): number {
        const sum = audioData.reduce((acc, val) => acc + val * val, 0);
        return Math.sqrt(sum / audioData.length);
    }

    /** A6: whether any usable audio was measured. Without it, seven zeros are a default, not a finding. */
    public hasMeasuredAudio(): boolean {
        return this.measuredFrames > 0;
    }

    /** Whether any speech was heard. Without it there is nothing to measure pauses inside. */
    public hasMeasuredSpeech(nowMs?: number): boolean {
        return this.speechSpan(nowMs ?? Date.now()) !== null;
    }

    /** The take's pauses, from its first speech to its last. Quiet before and after is not a pause in the talk. */
    public getMetrics(nowMs?: number): PauseMetrics {
        const now = nowMs ?? Date.now();
        const wholeRecording = this.wholeRecordingMetrics(now);
        const span = this.speechSpan(now);
        if (!span) return { ...this.summarize([], 0), wholeRecording };
        const seconds = (span.end - span.start) / 1000;
        const inside = this.pauses.filter((pause) => pause.start >= span.start && pause.end <= span.end);
        return { ...this.summarize(inside, seconds), speechSpanSeconds: seconds, speechStartSeconds: (span.start - this.sessionStartTime) / 1000, wholeRecording };
    }

    private wholeRecordingMetrics(now: number): NonNullable<PauseMetrics['wholeRecording']> {
        const pauses = [...this.pauses];

        if (this.isSilent && this.currentPauseStart !== null) {
            const pauseDuration = now - this.currentPauseStart;
            if (pauseDuration >= this.minPauseDuration) {
                pauses.push({
                    start: this.currentPauseStart,
                    end: now,
                });
            }
        }
        return this.summarize(pauses, (now - this.sessionStartTime) / 1000);
    }

    private summarize(pauses: ReadonlyArray<{ start: number; end: number }>, seconds: number): NonNullable<PauseMetrics['wholeRecording']> {
        if (pauses.length === 0) {
            return {
                totalPauses: 0,
                averagePauseDuration: 0,
                longestPause: 0,
                pausesPerMinute: 0,
                silencePercentage: 0,
                transitionPauses: 0,
                extendedPauses: 0,
            };
        }

        const pauseDurations = pauses.map(p => (p.end - p.start) / 1000); // convert to seconds
        const totalPauseDuration = pauseDurations.reduce((sum, duration) => sum + duration, 0);

        const transitionPauses = pauseDurations.filter(d => d >= 0.5 && d <= 1.5).length;
        const extendedPauses = pauseDurations.filter(d => d > 1.5).length;

        const silencePercentage = seconds > 0
            ? Math.min(100, (totalPauseDuration / seconds) * 100)
            : 0;

        return {
            totalPauses: pauses.length,
            averagePauseDuration: totalPauseDuration / pauses.length,
            longestPause: Math.max(...pauseDurations),
            pausesPerMinute: seconds > 0 ? pauses.length / (seconds / 60) : 0,
            silencePercentage,
            transitionPauses,
            extendedPauses,
        };
    }

    /**
     * Get the duration of the current silence gap (if active) in seconds.
     */
    public getCurrentSilenceDurationSeconds(nowMs?: number): number {
        if (!this.isSilent || this.currentPauseStart === null) return 0;
        return ((nowMs ?? Date.now()) - this.currentPauseStart) / 1000;
    }

    /**
     * PARETO FIX: Determine if the current silence is long enough to be a real gap.
     * This avoids chopping speech mid-sentence due to micro-pauses.
     */
    public isMeaningfullySilent(nowMs?: number): boolean {
        if (!this.isSilent || this.currentPauseStart === null) return false;
        const silenceDurationMs = (nowMs ?? Date.now()) - this.currentPauseStart;
        return silenceDurationMs >= this.minPauseDuration;
    }

    /**
     * Reset detector state. `startTime` defaults to `Date.now()` for existing callers.
     */
    public reset(startTime?: number): void {
        this.measuredFrames = 0;
        this.pauses = [];
        this.sounds = [];
        this.loudSince = null;
        this.currentPauseStart = null;
        this.isSilent = false;
        this.sessionStartTime = startTime ?? Date.now();
    }
}
