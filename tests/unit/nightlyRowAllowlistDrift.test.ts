// @vitest-environment node
/**
 * Nightly failing-step ids (shakeout 49002004878): the hosted dispositions name a non-passing row of J3 and of the
 * ordinary journeys J4–J7 by a fixed id from tools/cloud-test/nightly/coaching-row-allowlist.cjs. This is the two-way guard
 * between that map and the reviewed acceptance rows: every required or product row a suite must record has an id, and
 * every mapped step is a row that suite still records. J6 strict has no acceptance entry, so its side is its own writer.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';
import { ONE_INSTANCE_SUITE } from '../live/helpers/rwtOneInstance';

type Row = { id: string; leg: string };
type Allowlist = Map<string, Map<string, Row>>;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const nightly = (f: string) => createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly', f));
const { ROW_ALLOWLIST, ORDINARY_ROW_ALLOWLIST } = nightly('coaching-row-allowlist.cjs') as { ROW_ALLOWLIST: Allowlist; ORDINARY_ROW_ALLOWLIST: Allowlist };
const { DISPATCHES } = nightly('regression-sequence.cjs') as { DISPATCHES: { id: string; suites: Record<string, string[]> }[] };

/** The suites this guard owns: J3.a, J3.b and every ordinary dispatch. J1's map predates it and has its own source guard. */
const GUARDED = ['J3.a', 'J3.b', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c'];
const mapOf = (suite: string) => ROW_ALLOWLIST.get(suite) ?? ORDINARY_ROW_ALLOWLIST.get(suite);
const reviewed = (suite: string): string[] | null => {
    const rows = requiredAutomatedRows(suite);
    return rows ? [...new Set([...rows.required, ...rows.product])] : null;
};
/** Both directions for one suite: reviewed rows with no id, and mapped steps the suite no longer records. */
const drift = (mapped: Iterable<string>, rows: readonly string[]) => {
    const have = new Set(mapped);
    return { unnamed: rows.filter((r) => !have.has(r)), stale: [...have].filter((s) => !rows.includes(s)) };
};
/** The rows the J6 strict test records itself: every `receipt.row('…'` literal inside that one test. */
const strictWriterRows = (source: string): string[] => {
    const start = source.indexOf("test('one account, one open app: a second tab and another device are refused until the first is closed'");
    const end = source.indexOf('\n    });', start);
    if (start < 0 || end < 0) return [];
    return [...source.slice(start, end).matchAll(/receipt\.row\('((?:[^'\\]|\\.)+)'/g)].map((m) => m[1].replace(/\\'/g, "'"));
};
const SPEC = readFileSync(path.join(ROOT, 'tests/live/rwt-abandon-and-two-tabs.live.spec.ts'), 'utf8');

describe('nightly failing-step ids stay in step with the reviewed acceptance rows', () => {
    it('guards exactly the J3 and ordinary dispatches, one suite each', () => {
        const suites = GUARDED.map((id) => Object.keys(DISPATCHES.find((d) => d.id === id)!.suites));
        expect(suites.every((s) => s.length === 1 && mapOf(s[0]) instanceof Map)).toBe(true);
        expect([...ROW_ALLOWLIST.keys(), ...ORDINARY_ROW_ALLOWLIST.keys()].filter((s) => !suites.flat().includes(s)).sort())
            .toEqual(['open-mic-first-session', 'returning-signout-j1d']);
    });

    it('every reviewed row has an id and every mapped step is a reviewed row', () => {
        for (const id of GUARDED.filter((g) => g !== 'J6')) {
            const [suite] = Object.keys(DISPATCHES.find((d) => d.id === id)!.suites);
            const rows = reviewed(suite);
            // The suite is carried in the compared value so a failure names it.
            expect({ suite, reviewed: rows !== null, ...drift(mapOf(suite)!.keys(), rows ?? []) }).toEqual({ suite, reviewed: true, unnamed: [], stale: [] });
        }
    });

    it('negative control: a reviewed row without an id, and a mapped step no suite records, are both reported', () => {
        const suite = 'pending-start-navigation';
        const rows = reviewed(suite)!;
        const steps = [...mapOf(suite)!.keys()];
        expect(drift(steps.filter((s) => s !== 'cold Start is pending'), rows)).toEqual({ unnamed: ['cold Start is pending'], stale: [] });
        expect(drift([...steps, 'a step nobody records'], rows)).toEqual({ unnamed: [], stale: ['a step nobody records'] });
        expect(drift(steps, [...rows, 'a new reviewed row'])).toEqual({ unnamed: ['a new reviewed row'], stale: [] });
    });

    it('J6 maps the strict writer: every row that test records has an id, under the strict suite only', () => {
        expect(ONE_INSTANCE_SUITE).toBe('one-instance-strict');
        // J6 strict has no acceptance entry; its writer is the reviewed source.
        expect(requiredAutomatedRows(ONE_INSTANCE_SUITE)).toBeNull();
        const written = strictWriterRows(SPEC);
        expect(written.length).toBeGreaterThanOrEqual(10);
        expect(written).toContain("the first browser's take saved once");
        const map = mapOf(ONE_INSTANCE_SUITE)!;
        expect(written.filter((r) => !map.has(r))).toEqual([]);
        expect([...map.values()].every((r) => r.leg === 'J6')).toBe(true);
        // The legacy take-over suite is not a J6 result.
        expect(mapOf('abandon-and-two-tabs-take-over')).toBeUndefined();
        // Negative control: a row the strict test starts recording without an id is reported.
        const anchor = "receipt.row('one-instance enforcement is on for this run'";
        expect(SPEC.split(anchor).length).toBe(2);
        const grown = SPEC.replace(anchor, `receipt.row('a new strict row', 'PASS', '');\n            ${anchor}`);
        expect(strictWriterRows(grown).filter((r) => !map.has(r))).toEqual(['a new strict row']);
    });
});
