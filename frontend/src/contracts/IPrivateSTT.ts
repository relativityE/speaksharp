import type { CandidateId, SessionModelIdentity } from '../services/transcription/candidateRegistry';
import { EngineType } from './IPrivateSTTEngine';
import { TranscriptionModeOptions, Result } from '../services/transcription/modes/types';
import { AvailabilityResult } from '../services/transcription/STTStrategy';
import type { MicStream } from '../services/transcription/utils/types';

export interface PrivateSTTInitOptions extends TranscriptionModeOptions {
    forceEngine?: EngineType;
    useWebGpu?: boolean;
    /** Internal model-only controls; never accepted as a production selection surface. */
    evaluatorCandidateId?: CandidateId;
    evaluatorBackend?: 'wasm' | 'webgpu';
}

export interface IPrivateSTT {
    checkAvailability(): Promise<AvailabilityResult>;
    init(timeoutMs?: number): Promise<Result<void, Error>>;

    /**
     * Start the underlying engine.
     *
     * TAKES THE MIC, because a streaming engine needs it to open its live session. This declared no
     * parameters and `PrivateWhisper` never called it at all, so `MoonshineStreamingEngine.start()` never
     * ran: no session stream was ever created, and every decode fell to the standalone fresh-stream path.
     * The whole finality mechanism was inert in production for want of this call.
     */
    start(mic?: MicStream, userWords?: string[]): Promise<void>;

    /**
     * Stop the underlying engine
     */
    stop(): Promise<void>;

    transcribe(audio: Float32Array, options?: { final?: boolean; spokenFillers?: boolean; budgetMs?: number }): Promise<Result<string, Error>>;
    destroy(): Promise<void>;
    getEngineType(): string;
    /**
     * Durable engine identity for the saved session row and #1033 VERIFIED attribution:
     * `engineVersion` (resolved A/B arm), `modelName`, and on-device `deviceType`. The concrete
     * PrivateSTT engine already implements this; declaring it here lets the PrivateWhisper wrapper
     * delegate so `TranscriptionService.getMetadata()` (which asks the outer strategy) returns a
     * complete tuple instead of falling back to null → Private no longer records `unverified`.
     */
    getMetadata(): {
        engineVersion: string; modelName: string; deviceType: string;
        /** The RESOLVED candidate. Absent — never guessed — when the runtime state is unrecognised. */
        candidateId?: CandidateId;
        /** Configured provenance for that candidate, separate from observed execution facts. */
        modelIdentity?: SessionModelIdentity;
    } | null;
    /** The model declared to attestation as EXPECTED (intention, never saved provenance). */
    getDeclaredModel?(): string | null;
    /**
     * Get the last heartbeat timestamp from the active engine
     */
    getLastHeartbeatTimestamp(): number;
}
