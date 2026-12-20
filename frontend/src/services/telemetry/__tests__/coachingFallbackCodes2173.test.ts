/**
 * R9 #2173 — the client's fallback vocabularies are exactly the Edge's. A code the Edge can send that the client does not
 * know would be dropped (a real move would vanish from the receipt); a code the client accepts that the Edge never sends is
 * a gap a forged value could use. Both lists are read from the Edge source here.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    FALLBACK_CLAUDE_OUTCOMES, FALLBACK_OVERRIDE_EDGE_OUTCOMES, FALLBACK_OVERRIDE_LEGACY_OUTCOMES, FALLBACK_OVERRIDE_OUTCOMES, FALLBACK_PATHS,
    FALLBACK_STEPS, coachingFallbackFields,
} from '../coachingFallbackCodes';

const EDGE_DIR = path.resolve(__dirname, '../../../../../backend/supabase/functions/get-ai-suggestions');
const edgeIndex = readFileSync(path.join(EDGE_DIR, 'index.ts'), 'utf8');
const edgeSelections = readFileSync(path.join(EDGE_DIR, 'providers/approvedSelections.ts'), 'utf8');

/** The string values the Edge assigns to `fallbackDiagnostic.<field>`: a literal, or both arms of a ternary. */
const assigned = (field: 'claude' | 'override'): string[] => {
    const values = new Set<string>();
    for (const m of edgeIndex.matchAll(new RegExp(`fallbackDiagnostic!?\\.${field} = ([^;]+);`, 'g'))) {
        const rhs = m[1].trim();
        const arms = /\?\s*'([a-z_]+)'\s*:\s*'([a-z_]+)'\s*$/.exec(rhs);
        if (arms) { values.add(arms[1]); values.add(arms[2]); continue; }
        const literal = /^'([a-z_]+)'$/.exec(rhs);
        if (!literal) throw new Error(`unrecognised fallbackDiagnostic.${field} assignment: ${rhs}`);
        values.add(literal[1]);
    }
    // The initial record: `{ path: [], claude: '…', override: … ? '…' : '…' }`.
    const init = /fallbackDiagnostic = \{ path: \[\], claude: '([a-z_]+)', override: [^?]+\? '([a-z_]+)' : '([a-z_]+)' \}/.exec(edgeIndex);
    if (!init) throw new Error('initial fallbackDiagnostic record not found');
    if (field === 'claude') values.add(init[1]); else { values.add(init[2]); values.add(init[3]); }
    return [...values].sort();
};

describe('R9 #2173: fallback vocabularies match the Edge', () => {
    it('the Auto steps are the Edge AutoStep union', () => {
        const union = /export type AutoStep = ([^;]+);/.exec(edgeSelections)?.[1];
        expect(union).toBeTruthy();
        expect([...union!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()).toEqual([...FALLBACK_STEPS].sort());
    });
    it('the Claude outcomes are every value the Edge assigns, and no other', () => {
        expect(assigned('claude')).toEqual([...FALLBACK_CLAUDE_OUTCOMES].sort());
    });
    it('the override outcomes are every value the Edge assigns plus exactly the two documented legacy codes, and no other', () => {
        expect(assigned('override')).toEqual([...FALLBACK_OVERRIDE_EDGE_OUTCOMES].sort());
        // #2234: the legacy codes stay readable (an Edge rollback keeps records whole), but the current producer never sends them.
        expect([...FALLBACK_OVERRIDE_LEGACY_OUTCOMES]).toEqual(['set', 'not_set']);
        for (const legacy of FALLBACK_OVERRIDE_LEGACY_OUTCOMES) expect(edgeIndex).not.toContain(`'${legacy}'`);
        expect([...FALLBACK_OVERRIDE_OUTCOMES].sort()).toEqual([...FALLBACK_OVERRIDE_EDGE_OUTCOMES, ...FALLBACK_OVERRIDE_LEGACY_OUTCOMES].sort());
    });
    it('the diagnostic still reports these five fields, joined by ">"', () => {
        expect(edgeIndex).toContain("fallback_mode: 'auto',");
        expect(edgeIndex).toContain("fallback_path: fallbackDiagnostic.path.join('>') || null,");
        expect(edgeIndex).toContain('fallback_moved: fallbackDiagnostic.path.length > 1,');
        expect(edgeIndex).toContain('fallback_claude: fallbackDiagnostic.claude,');
        expect(edgeIndex).toContain('fallback_override: fallbackDiagnostic.override,');
    });
    it('every path is one to three distinct steps (15 in all)', () => {
        expect(FALLBACK_PATHS).toHaveLength(15);
        for (const p of FALLBACK_PATHS) {
            const steps = p.split('>');
            expect({ p, distinct: new Set(steps).size }).toEqual({ p, distinct: steps.length });
        }
    });
});

describe('R9 #2173: a fallback record is forwarded whole or not at all', () => {
    const MOVED = { fallback_mode: 'auto', fallback_path: 'selected_gemini>claude', fallback_moved: true, fallback_claude: 'reserved', fallback_override: 'set' };
    it('a coherent move is forwarded as itself', () => {
        expect(coachingFallbackFields(MOVED)).toEqual(MOVED);
    });
    it.each([
        ['moved disagrees with a one-step path', { ...MOVED, fallback_path: 'claude' }],
        ['not moved but the path has two steps', { ...MOVED, fallback_moved: false }],
        ['an empty path (the Edge sends null before any step)', { ...MOVED, fallback_path: null, fallback_moved: false }],
        ['one field missing', { ...MOVED, fallback_override: undefined }],
        ['a mode other than Auto', { ...MOVED, fallback_mode: 'fixed' }],
    ])('%s: nothing is forwarded', (_label, srv) => {
        expect(coachingFallbackFields(srv)).toEqual({});
    });
    it('no diagnostic, or one with no fallback facts, forwards nothing', () => {
        expect(coachingFallbackFields(null)).toEqual({});
        expect(coachingFallbackFields({ source: 'cache' })).toEqual({});
    });
});
