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

/** Sound between two pauses. `loudMs` leaves out the short gaps inside it. */
interface Sound { start: number; end: number; loudMs: number }
/** A mouse click, a key or a knock is over sooner than this. */
const MIN_SPEECH_MS = 200;
/** Below this there is no telling a voice from the room. */
const LOWEST_CUT = 0.002;
/** Soft syllables are still speech down to this fraction of the speaker's own loud speech. */
const SOFT_SPEECH = 1 / 15;
/** When the room, or a very faint voice, puts the cut above this fraction, soft syllables are lost in it and nothing is measured. */
const TOO_CLOSE = 1 / 10;
/** The level below which `share` of the sorted levels fall. */
const levelAt = (sorted: Float64Array, share: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

export class PauseDetector {
    private baseThreshold: number;
    private silenceThreshold: number;
    private minPauseDuration: number;
    private pauses: { start: number; end: number }[] = [];
    private currentPauseStart: number | null = null;
    private isSilent: boolean = false;
    /** Every usable frame of the take: when, and how loud. */
    private heard: { at: number; level: number }[] = [];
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
        if (Number.isFinite(rms)) { this.measuredFrames += 1; this.heard.push({ at: now, level: rms }); } // an empty or corrupt frame measures nothing

        // Always track noise floor candidates
        this.updateNoiseFloor(rms);

        if (rms < this.silenceThreshold) {
            // Audio is silent relative to threshold
            if (!this.isSilent) {
                // Silence just started
                this.isSilent = true;
                this.currentPauseStart = now;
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
        }
    }

    /**
     * Criterion 6: the level that separates this take's speech from its quiet. A fixed level finds more silence in the same talk when the
     * voice is quieter or the microphone further away, so the cut follows the speaker's own level.
     * Null when the speaker can't be told from the room well enough to measure. It never touches the live threshold above.
     */
    private speechCut(): number | null {
        const levels = Float64Array.from(this.heard, (frame) => frame.level).sort();
        const room = levelAt(levels, 0.05) * 1.5;
        const lowest = Math.max(LOWEST_CUT, room);
        const voice = levelAt(levels.filter((level) => level >= lowest), 0.9);
        const cut = Math.max(lowest, voice * SOFT_SPEECH);
        return cut <= voice * TOO_CLOSE ? cut : null;
    }

    /** From the first speech to the last, and the pauses inside it. A click is too short to be speech. Null when no speech was measured. */
    private speechSpan(now: number): { start: number; end: number; pauses: { start: number; end: number }[] } | null {
        const cut = this.speechCut();
        if (cut === null) return null;
        const sounds: Sound[] = [];
        let loudSince: number | null = null;
        for (const { at, level } of [...this.heard, { at: now, level: 0 }]) {
            const last = sounds[sounds.length - 1];
            if (level < cut) {
                if (loudSince !== null) { last.loudMs += at - loudSince; last.end = at; loudSince = null; }
            } else if (loudSince === null) {
                loudSince = at;
                // A gap too short to be a pause is inside speech, not between two sounds.
                if (!last || at - last.end >= this.minPauseDuration) sounds.push({ start: at, end: at, loudMs: 0 });
            }
        }
        const isSpeech = (sound: Sound) => sound.loudMs >= MIN_SPEECH_MS;
        const first = sounds.findIndex(isSpeech);
        if (first < 0) return null;
        const inside = sounds.slice(first, sounds.length - [...sounds].reverse().findIndex(isSpeech));
        return { start: inside[0].start, end: inside[inside.length - 1].end, pauses: inside.slice(1).map((sound, i) => ({ start: inside[i].end, end: sound.start })) };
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
        return { ...this.summarize(span.pauses, seconds), speechSpanSeconds: seconds, speechStartSeconds: (span.start - this.sessionStartTime) / 1000, wholeRecording };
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
        this.heard = [];
        this.currentPauseStart = null;
        this.isSilent = false;
        this.sessionStartTime = startTime ?? Date.now();
    }
}
