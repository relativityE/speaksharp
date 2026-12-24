/**
 * The take's own caller withheld the capture at the last moment (PO 2026-12-24: a Focus Points take whose meaning model was
 * lost after the press). It is a refusal, not an engine or microphone failure: the speech model's status is left alone, and
 * the caller closes the microphone and the engine.
 */
export class CaptureWithheldError extends Error {
    constructor(reason: string) {
        super(reason);
        this.name = 'CaptureWithheldError';
    }
}
