import { getSupabaseClient } from '@/lib/supabaseClient';
import logger from '@/lib/logger';

/**
 * Removes one session's saved transcript, and what was written from it, from the person's account (`remove_saved_transcript_v1`).
 * `removed` and `already_removed` only when the server says so for this exact session; the second means there was no text left to
 * remove. Repeating it is safe, so an `unconfirmed` answer can always be tried again.
 */
export type TranscriptRemoval = 'removed' | 'already_removed' | 'unconfirmed';
export async function removeSavedTranscript(sessionId: string): Promise<TranscriptRemoval> {
    try {
        const { data, error } = await getSupabaseClient().rpc('remove_saved_transcript_v1', { p_session_id: sessionId });
        const answer = (error ? null : data) as { session_id?: unknown; removed?: unknown } | null;
        if (answer?.session_id === sessionId && typeof answer.removed === 'boolean') return answer.removed ? 'removed' : 'already_removed';
    } catch { /* the same answer as a refusal: nothing is confirmed */ }
    // Content-free: neither the server's message nor anything about the session is logged.
    logger.warn('[removeTranscript] the server did not confirm the removal');
    return 'unconfirmed';
}
