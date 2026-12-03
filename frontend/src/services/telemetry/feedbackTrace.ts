/** Report correlation is not the database delivery key and contains no account or session data. */
import { currentBootId, currentJourneyId } from './journeyIdentity';
import type { RecordingFailureContext } from './recordingFailureContext';
import { authEpoch } from '../loginSessionLog';

const DELIVERY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let lastStartFailure: { owner: string; loginEpoch: number; context: RecordingFailureContext } | null = null;

/** Set only from the failed intent, not from an ambient attempt at feedback time. */
export function rememberFeedbackStartFailure(owner: string | undefined, context: RecordingFailureContext | null, loginEpoch = authEpoch()): void {
    if (loginEpoch === authEpoch() && owner && context?.boot_id && context.journey_id && context.attempt_id) {
        lastStartFailure = { owner, loginEpoch, context };
    }
}

export function clearFeedbackStartFailure(): void {
    lastStartFailure = null;
}

export function feedbackStartFailure(owner: string | null | undefined): RecordingFailureContext | null {
    const found = lastStartFailure;
    return found && owner === found.owner && found.loginEpoch === authEpoch() && found.context.boot_id === currentBootId()
        && found.context.journey_id === currentJourneyId() ? found.context : null;
}

/** One-way, purpose-separated and stable across lost-response retries or restoring the same draft. */
export async function feedbackTraceRef(deliveryKey: string): Promise<string | null> {
    if (!DELIVERY_UUID.test(deliveryKey)) return null;
    try {
        const input = new TextEncoder().encode(`speaksharp:feedback-trace:v1:${deliveryKey.toLowerCase()}`);
        const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
        return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    } catch {
        // Diagnostic availability must never block writing a user's feedback.
        return null;
    }
}
