import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveTranscriptView } from '@/lib/storage';
import { COACHING_TRANSCRIPT_CHARS, coachingReadsFirstPartOnly } from '../coachingReach';

describe('PO 2026-12-26: whether coaching read only the first part of a long recording', () => {
    const over = (row: { transcript?: string | null; transcript_state?: string | null } | null) => coachingReadsFirstPartOnly(resolveTranscriptView(row));
    const long = 'w'.repeat(COACHING_TRANSCRIPT_CHARS + 1);

    it('the limit here is the one the coaching function cuts at', () => {
        const edge = readFileSync(resolve(__dirname, '../../../../../backend/supabase/functions/get-ai-suggestions/index.ts'), 'utf8');
        expect(edge).toContain(`const MAX_TRANSCRIPT_CHARS = ${COACHING_TRANSCRIPT_CHARS};`);
        expect(edge).toContain('session.transcript.slice(0, MAX_TRANSCRIPT_CHARS)');
    });
    it('one character over the limit is a first-part review', () => {
        expect(over({ transcript: long, transcript_state: 'available' })).toBe(true);
    });
    it('NEGATIVE CONTROL: at the limit, no longer kept, not captured or not loaded: nothing is said', () => {
        for (const row of [{ transcript: long.slice(1), transcript_state: 'available' }, { transcript: null, transcript_state: 'available' },
            { transcript: long, transcript_state: 'expired' }, { transcript: long, transcript_state: 'not_captured' }, { transcript: long }, null]) expect(over(row)).toBe(false);
    });
});
