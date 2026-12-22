import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MISSING_FAMILY_SCOPES, missingFamilyScope } from '../../scripts/lib/readbackMissingFamilyScope';

/** Sam's J8 read-back GO (2026-12-22): where a missing family appeared among the rows already fetched, closed labels only. */
const GOVERNED = ['account_identified', 'telemetry_positive_control', 'feedback_dialog_opened', 'feedback_field', 'feedback_submit'];
const PRE = ['telemetry_positive_control', 'account_identified'];
const SELECTED = { journeyId: 'journey-PLANTED-1', bootId: 'boot-PLANTED-1' };

describe('missingFamilyScope (diagnostic only)', () => {
    it('names a journey-binding gap, another page load, or nothing seen', () => {
        const rows = [
            { event: 'feedback_submit', journeyId: 'journey-PLANTED-2', bootId: 'boot-PLANTED-1' },
            { event: 'feedback_field', journeyId: 'journey-PLANTED-3', bootId: 'boot-PLANTED-2' },
            { event: 'account_identified', journeyId: 'journey-PLANTED-0', bootId: 'boot-PLANTED-2' },
        ];
        expect(missingFamilyScope(rows, SELECTED, ['feedback_submit', 'feedback_field', 'account_identified', 'feedback_dialog_opened'], GOVERNED, PRE))
            .toEqual({ account_identified: 'other-boot', feedback_dialog_opened: 'not-seen', feedback_field: 'other-boot', feedback_submit: 'other-journey-same-boot' });
    });

    it('a pre-journey family is boot-scoped: another journey of the same boot is never a binding gap for it', () => {
        const rows = [{ event: 'account_identified', journeyId: 'journey-PLANTED-0', bootId: 'boot-PLANTED-1' }];
        expect(missingFamilyScope(rows, SELECTED, ['account_identified'], GOVERNED, PRE)).toEqual({ account_identified: 'not-seen' });
    });

    it('same boot and another journey wins over another boot; a row with no boot is never evidence of either', () => {
        const rows = [
            { event: 'feedback_submit', journeyId: 'journey-PLANTED-9', bootId: 'boot-PLANTED-9' },
            { event: 'feedback_submit', journeyId: 'journey-PLANTED-2', bootId: 'boot-PLANTED-1' },
            { event: 'feedback_field', journeyId: 'journey-PLANTED-2', bootId: null },
            { event: 'feedback_field', journeyId: 'journey-PLANTED-2', bootId: '  ' },
        ];
        expect(missingFamilyScope(rows, SELECTED, ['feedback_submit', 'feedback_field'], GOVERNED, PRE))
            .toEqual({ feedback_field: 'not-seen', feedback_submit: 'other-journey-same-boot' });
    });

    it('negative controls: only governed names become keys, nothing missing gives nothing, and no id ever leaves', () => {
        const rows = [{ event: 'feedback_submit', journeyId: 'journey-PLANTED-2', bootId: 'boot-PLANTED-1' }];
        expect(missingFamilyScope(rows, SELECTED, ['PLANTED_family', 'feedback_submit'], GOVERNED, PRE)).toEqual({ feedback_submit: 'other-journey-same-boot' });
        expect(missingFamilyScope(rows, SELECTED, [], GOVERNED, PRE)).toEqual({});
        // A row on the selected journey itself is not "elsewhere" (the family would not have been missing).
        expect(missingFamilyScope([{ event: 'feedback_submit', ...SELECTED }], SELECTED, ['feedback_submit'], GOVERNED, PRE)).toEqual({ feedback_submit: 'not-seen' });
        const out = missingFamilyScope(rows, SELECTED, ['feedback_submit', 'feedback_field'], GOVERNED, PRE);
        expect(JSON.stringify(out)).not.toContain('PLANTED');
        expect(Object.values(out).every((v) => (MISSING_FAMILY_SCOPES as readonly string[]).includes(v))).toBe(true);
    });

    it('the readback CLI reports it beside `missing` and never feeds it to a verdict', () => {
        const cli = readFileSync('scripts/telemetry-readback-qualification.mts', 'utf8');
        expect(cli).toContain("missing_family_scope: missingFamilyScope(readback, { journeyId, bootId: boot.bootId },");
        expect(cli.match(/missingFamilyScope\(/g)?.length).toBe(1);
        const verdictLine = cli.slice(cli.indexOf('const verdict: ReadbackVerdict ='), cli.indexOf('const evidence: Evidence ='));
        expect(verdictLine).not.toContain('missingFamilyScope');
        expect(verdictLine).not.toContain('missing_family_scope');
    });
});
