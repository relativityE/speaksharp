import type { TranscriptView } from '@/lib/storage';

/** How much of a transcript the coaching function reads (`MAX_TRANSCRIPT_CHARS` in get-ai-suggestions; a test holds them equal). */
export const COACHING_TRANSCRIPT_CHARS = 8000;

/**
 * PO 2026-12-26: whether coaching read only the first part of this take. Judged from the saved transcript the page already shows, so
 * nothing more is read: a page that shows no transcript (the Progress overview) says nothing.
 */
export const coachingReadsFirstPartOnly = (transcript: TranscriptView): boolean =>
    transcript.kind === 'available' && transcript.text.length > COACHING_TRANSCRIPT_CHARS;
