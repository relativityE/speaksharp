// @vitest-environment node
/**
 * Nightly audit Dec 23, P1: offline controls for the J3 `Focus coaching length` row, which was always PASS. Each bad fixture is
 * coaching the old row passed (it wrote PASS whatever it saw); the new verdict FAILs or HOLDs it. The soft word target never
 * decides the row. The server's hard ceiling is the provider schema's maxLength, tested server-side by
 * backend/supabase/functions/get-ai-suggestions/index.test.ts ("the character ceiling is exact — 240 is served, 241 is refused").
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FOCUS_COACHING_INTEGRITY_ROW, focusCoachingIntegrityVerdict, type CoachingIntegrityObservation } from '../live/helpers/rwtFocusCoachingIntegrity';
import { COACHING_CHARACTER_CEILING } from '../live/helpers/rwtCoachingConsistency';

const WELL = 'You named the pilot team and its two-week window clearly.';
const NEXT = 'Open with the missed-deadline number before the board.';
const good = (over: Partial<CoachingIntegrityObservation> = {}): CoachingIntegrityObservation => ({
    shownWell: WELL, shownNext: NEXT, actionShown: false, savedWell: WELL, savedNext: NEXT,
    clip: { well: false, next: false }, ceiling: COACHING_CHARACTER_CEILING, ...over,
});
/**
 * The row before P1: `receipt.row('Focus coaching length', 'PASS', …)` whatever it saw. Typed as a verdict over an observation, but
 * it reads none (eslint no-unused-vars: tests/unit has no argsIgnorePattern, so no unused parameter).
 */
const oldRow: (o: CoachingIntegrityObservation) => 'PASS' = () => 'PASS';

describe('P1 Focus coaching integrity (was always PASS)', () => {
    it('good: the saved pair shown whole, within the ceiling, PASSes, also outside the soft word band', () => {
        expect(focusCoachingIntegrityVerdict(good())).toEqual({ status: 'PASS', reason: 'served_whole' });
        const long = 'Lead with the customer risk and then name the two engineers you need for the pilot.';
        expect(long.split(' ').length).toBeGreaterThan(10);
        expect(focusCoachingIntegrityVerdict(good({ shownWell: long, savedWell: long })).status).toBe('PASS');
        expect(focusCoachingIntegrityVerdict(good({ shownWell: 'Clear.', savedWell: 'Clear.' })).status).toBe('PASS');
        // whitespace only differs
        expect(focusCoachingIntegrityVerdict(good({ shownWell: `  ${WELL.replace(' the ', '  the ')} ` })).status).toBe('PASS');
        // the take's saved action is shown in place of the AI step: only What went well must be whole
        expect(focusCoachingIntegrityVerdict(good({ actionShown: true, shownNext: '', clip: { well: false, next: null } })).status).toBe('PASS');
        // #2300: the AI's own step is never shown, also when the take has no measured step ("No measured next step for this take.")
        expect(focusCoachingIntegrityVerdict(good({ actionShown: false, shownNext: '', clip: { well: false, next: null } })).status).toBe('PASS');
    });
    it('#2300: with no AI step on screen, What went well still decides (cut short, clipped, missing or unread)', () => {
        const none = { actionShown: false, shownNext: '', clip: { well: false, next: null } };
        expect(focusCoachingIntegrityVerdict(good({ ...none, shownWell: 'You named the pilot team' })).reason).toBe('visible_truncated');
        expect(focusCoachingIntegrityVerdict(good({ ...none, clip: { well: true, next: null } })).reason).toBe('visible_clipped');
        expect(focusCoachingIntegrityVerdict(good({ ...none, shownWell: '' })).reason).toBe('visible_missing');
        expect(focusCoachingIntegrityVerdict(good({ ...none, clip: { well: null, next: null } })).status).toBe('HOLD');
    });
    const bad: Array<[string, Partial<CoachingIntegrityObservation>, string]> = [
        ['a visible phrase cut short', { shownNext: 'Open with the missed-deadline' }, 'visible_truncated'],
        ['a visible phrase ending in an ellipsis', { shownWell: 'You named the pilot team…' }, 'visible_truncated'],
        ['a visible phrase that is not the saved one', { shownWell: 'Great job overall.' }, 'visible_differs'],
        ['a visible phrase missing', { shownWell: '' }, 'visible_missing'],
        ['a phrase box that clips its text', { clip: { well: false, next: true } }, 'visible_clipped'],
        ['a saved phrase over the server ceiling', { savedWell: 'x'.repeat(COACHING_CHARACTER_CEILING.what_worked + 1), shownWell: 'x'.repeat(COACHING_CHARACTER_CEILING.what_worked + 1) }, 'over_server_ceiling'],
        ['no saved pair', { savedNext: '' }, 'saved_pair_missing'],
    ];
    for (const [name, over, reason] of bad) {
        it(`bad: ${name} FAILs (the old row passed it)`, () => {
            expect(oldRow(good(over))).toBe('PASS');
            expect(focusCoachingIntegrityVerdict(good(over))).toEqual({ status: 'FAIL', reason });
        });
    }
    it('#2302: a Focus review shows its results line in place of the coach sentence unless every point was made; that line decides', () => {
        // J3.b's first take: the coach's sentence is saved, but the review shows the take's own results (strengthFor).
        const RESULTS = 'You made 2 of your 4 points.';
        const live = { actionShown: false, shownNext: '', clip: { well: false, next: null }, expectedWell: RESULTS };
        expect(focusCoachingIntegrityVerdict(good({ ...live, shownWell: RESULTS }))).toEqual({ status: 'PASS', reason: 'served_whole' });
        // FAIL-before: judged against the saved sentence (no expectedWell), the same correct review FAILs.
        expect(focusCoachingIntegrityVerdict(good({ actionShown: false, shownNext: '', clip: { well: false, next: null }, shownWell: RESULTS })))
            .toEqual({ status: 'FAIL', reason: 'visible_differs' });
        // The coach's sentence shown although a point was missed, a cut-short results line, and an unread take all fail closed.
        expect(focusCoachingIntegrityVerdict(good({ ...live, shownWell: WELL })).reason).toBe('visible_differs');
        expect(focusCoachingIntegrityVerdict(good({ ...live, shownWell: 'You made 2 of your' })).reason).toBe('visible_truncated');
        expect(focusCoachingIntegrityVerdict(good({ ...live, expectedWell: null, shownWell: RESULTS }))).toEqual({ status: 'HOLD', reason: 'expected_unread' });
        // The saved sentence is still held to the server ceiling, shown or not.
        expect(focusCoachingIntegrityVerdict(good({ ...live, shownWell: RESULTS, savedWell: 'x'.repeat(COACHING_CHARACTER_CEILING.what_worked + 1) })).reason)
            .toBe('over_server_ceiling');
    });
    it('unread clip measurement HOLDs, never PASS', () => {
        expect(focusCoachingIntegrityVerdict(good({ clip: null })).status).toBe('HOLD');
        expect(focusCoachingIntegrityVerdict(good({ clip: { well: null, next: false } })).status).toBe('HOLD');
    });
    it('the ceiling is the server contract number, exact at the boundary', () => {
        const at = 'x'.repeat(COACHING_CHARACTER_CEILING.what_to_try_next);
        expect(focusCoachingIntegrityVerdict(good({ savedNext: at, shownNext: at })).status).toBe('PASS');
        expect(focusCoachingIntegrityVerdict(good({ savedNext: `${at}x`, shownNext: `${at}x` })).reason).toBe('over_server_ceiling');
    });
    it('wiring: the row is written from the verdict, never a constant PASS, and the word band is evidence only', () => {
        const rj = readFileSync('tests/live/helpers/rwtJourney.ts', 'utf8');
        expect(FOCUS_COACHING_INTEGRITY_ROW).toBe('Focus coaching length');
        expect(rj).not.toContain("receipt.row('Focus coaching length', 'PASS',");
        expect(rj).toContain('receipt.row(FOCUS_COACHING_INTEGRITY_ROW, integrity.status,');
        expect(rj).toContain('card.first().evaluate(readCoachingClipInPage');
        expect(rj).toContain('ceiling: COACHING_CHARACTER_CEILING });');
        // the soft target is only in the detail/evidence, never in the status
        expect(/integrity\.status[^;]*withinTarget\s*\?\s*'(PASS|FAIL)'/.test(rj)).toBe(false);
    });
});
