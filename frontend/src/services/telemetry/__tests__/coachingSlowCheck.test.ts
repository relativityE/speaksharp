import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diagnosticEvent } from '@/services/coachingDiagnosticEvent';
import { COACHING_CHECKS, coachingSlowCheckFields } from '../coachingSlowCheck';
import { projectEventProps } from '@/services/telemetryAllowlist';

const input = { requestId: null, attemptId: null, clientAttempt: 1, outcome: 'failure' as const, reason: 'unavailable', totalMs: 1 };

describe('the slow check before the AI budget', () => {
    it('keeps the same closed list as the Edge function', () => {
        const edge = readFileSync(resolve(process.cwd(), 'backend/supabase/functions/get-ai-suggestions/index.ts'), 'utf8');
        const listed = /export const COACHING_CHECKS = \[([^\]]+)\] as const/.exec(edge)?.[1].split(',').map((s) => s.trim().slice(1, -1));
        expect(listed).toEqual([...COACHING_CHECKS]);
    });

    it('reaches analytics with its name and time', () => {
        const event = diagnosticEvent({ slow_check: 'profile', slow_check_ms: 4003 }, input);
        expect(projectEventProps('ai_coaching_diagnostic', { ...event })).toMatchObject({ props: { slow_check: 'profile', slow_check_ms: 4003 }, dropped: [] });
    });

    it.each([
        ['nothing reported', {}],
        ['a name that is not on the list', { slow_check: 'my transcript', slow_check_ms: 4003 }],
        ['a name with no time', { slow_check: 'profile' }],
        ['a time with no name', { slow_check_ms: 4003 }],
        ['a time out of range', { slow_check: 'profile', slow_check_ms: 600_001 }],
    ])('sends neither field: %s', (_label, server) => {
        expect(coachingSlowCheckFields(server)).toEqual({});
    });
});
