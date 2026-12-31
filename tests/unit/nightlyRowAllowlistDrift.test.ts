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
import { requiredAutomatedRows, requiredHumanObservations } from '../live/helpers/rwtAcceptance';
import { ONE_INSTANCE_SUITE } from '../live/helpers/rwtOneInstance';

type Row = { id: string; leg: string };
type Allowlist = Map<string, Map<string, Row>>;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const nightly = (f: string) => createRequire(import.meta.url)(path.join(ROOT, 'tools/cloud-test/nightly', f));
const { ROW_ALLOWLIST, ORDINARY_ROW_ALLOWLIST, HARNESS_STEPS } = nightly('coaching-row-allowlist.cjs') as {
    ROW_ALLOWLIST: Allowlist; ORDINARY_ROW_ALLOWLIST: Allowlist;
    HARNESS_STEPS: { all: readonly string[]; ordinary: readonly string[]; focus: readonly string[] };
};
const { NO_READBACK_CONTRACT } = nightly('no-readback-stage.cjs') as { NO_READBACK_CONTRACT: Readonly<Record<string, readonly string[]>> };
const { DISPATCHES } = nightly('regression-sequence.cjs') as { DISPATCHES: { id: string; suites: Record<string, string[]> }[] };

/** The suites this guard owns: J3.a, J3.b and every ordinary dispatch. J1's map predates it and has its own source guard. */
const GUARDED = ['J3.a', 'J3.b', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c'];
const mapOf = (suite: string) => ROW_ALLOWLIST.get(suite) ?? ORDINARY_ROW_ALLOWLIST.get(suite);
const reviewed = (suite: string): string[] | null => {
    const rows = requiredAutomatedRows(suite);
    return rows ? [...new Set([...rows.required, ...rows.product, ...(rows.conditional ?? [])])] : null;
};
/** The questions for a person a suite records: each `humanObservation(…)` its journey writes under an id the finalizer requires. */
const JOURNEY = readFileSync(path.join(ROOT, 'tests/live/helpers/rwtJourney.ts'), 'utf8');
const questionsOf = (suite: string): string[] => [...new Set((requiredHumanObservations({ suite, meta: {} } as never) ?? []).flatMap((id) =>
    [...JOURNEY.matchAll(/humanObservation\(receipt, '([a-z_]+)', '[^']*', '([^']+)'/g)].filter((m) => m[1] === id).map((m) => `human: ${m[2]}`)))];
const ANY_HARNESS = [...HARNESS_STEPS.all, ...HARNESS_STEPS.ordinary, ...HARNESS_STEPS.focus];
/** Both directions for one suite: reviewed rows with no id, and mapped steps the suite no longer records. A harness row is
 * recorded by the shared harness, not the acceptance list, so its own guard below keeps it current instead. */
const drift = (mapped: Iterable<string>, rows: readonly string[]) => {
    const have = new Set(mapped);
    return { unnamed: rows.filter((r) => !have.has(r)), stale: [...have].filter((s) => !rows.includes(s) && !ANY_HARNESS.includes(s)) };
};
/** Every literal row step a source records: `.row('…'` on any receipt or sink. */
const literalRows = (source: string): string[] =>
    [...source.matchAll(/\.row\(\s*'((?:[^'\\]|\\.)+)'/g)].map((m) => m[1].replace(/\\'/g, "'"));
/** The shared writers every J3–J7 journey runs: each literal row they record is a harness row or excluded for a reason. */
const HARNESS_WRITERS = ['tests/live/helpers/rwtWatchdog.ts', 'tests/live/helpers/rwtHarnessParity.ts'];
const HARNESS_EXCLUDED: Readonly<Record<string, string>> = {
    'saved and displayed comparison numbers match': 'only J1.b, J3.a and J3.b record it, each under its own map: no other journey makes a comparable linked repeat',
};
const unmappedHarness = (sources: readonly string[]) =>
    [...new Set(sources.flatMap(literalRows))].filter((s) => !ANY_HARNESS.includes(s) && !Object.hasOwn(HARNESS_EXCLUDED, s));
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
/** The journey sources per kind: the Focus journey (J3), and the ordinary specs and their shared adverse writer (J4–J7). */
const FOCUS_SOURCES = ['tests/live/helpers/rwtFocusPointsJourney.ts'];
const ORDINARY_SOURCES = ['tests/live/rwt-save-retry-recovery.live.spec.ts', 'tests/live/rwt-pending-start-navigation.live.spec.ts',
    'tests/live/rwt-abandon-and-two-tabs.live.spec.ts', 'tests/live/helpers/rwtAdverseJourney.ts'];
const LIVE_SOURCES = [...HARNESS_WRITERS, 'tests/live/helpers/rwtJourney.ts', 'tests/live/helpers/feedbackFence.ts',
    ...FOCUS_SOURCES, ...ORDINARY_SOURCES].map(read);
/** What a journey source records for a kind-scoped harness row: its literal row, or a call to the shared writer that records it. */
const KIND_WRITERS: Readonly<Record<string, RegExp>> = {
    'scenario execution': /row\(\s*'scenario execution'/,
    'probe saves isolated': /probeSaveIsolationRow\(|row\(\s*'probe saves isolated'/,
    analytics: /row\(\s*'analytics'/,
    'feedback fence open': /FeedbackFence|feedbackFence/,
    'feedback fence close': /FeedbackFence|feedbackFence/,
};
const emits = (sources: readonly string[], step: string) => sources.some((s) => KIND_WRITERS[step].test(s));
/** The rows the J6 strict test records itself: every `receipt.row('…'` literal inside that one test. */
const strictWriterRows = (source: string): string[] => {
    const start = source.indexOf("test('one account, one open app: a second tab and another device are refused until the first is closed'");
    const end = source.indexOf('\n    });', start);
    if (start < 0 || end < 0) return [];
    return [...source.slice(start, end).matchAll(/receipt\.row\('((?:[^'\\]|\\.)+)'/g)].map((m) => m[1].replace(/\\'/g, "'"));
};
/**
 * FAIL-only writers: rows a contract needs as PASS whose every literal writer records FAIL. It proves nothing about a row with
 * no writer here, or one whose verdict is a variable: those may still never PASS. Nightly 51804393186: J6 needs `scenario-execution`,
 * its strict test wrote it only in its `catch`, so a clean run left it out and J6 could never pass. J6 is read from its own test,
 * because its file's other tests record the same row for other legs.
 */
const failOnlyRows = (sourceOf: (leg: string) => readonly string[]): string[] => Object.entries(NO_READBACK_CONTRACT).flatMap(([leg, ids]) => {
    const [suite] = Object.keys(DISPATCHES.find((d) => d.id === leg)!.suites);
    return [...mapOf(suite)!].filter(([, row]) => ids.includes(row.id)).filter(([step]) => {
        const verdicts = sourceOf(leg).flatMap((s) => [...s.matchAll(/\.row\(\s*'((?:[^'\\]|\\.)+)',\s*('[A-Z]+'|[^,]+)/g)])
            .filter((m) => m[1].replace(/\\'/g, "'") === step).map((m) => m[2]);
        return verdicts.length > 0 && verdicts.every((v) => v === "'FAIL'");
    }).map(([, row]) => `${leg}: ${row.id}`);
});
const strictTest = (source: string) => source.slice(source.indexOf("test('one account, one open app: a second tab and another device are refused until the first is closed'"));
const SPEC = readFileSync(path.join(ROOT, 'tests/live/rwt-abandon-and-two-tabs.live.spec.ts'), 'utf8');

describe('nightly failing-step ids stay in step with the reviewed acceptance rows', () => {
    it('guards exactly the J3 and ordinary dispatches, one suite each', () => {
        const suites = GUARDED.map((id) => Object.keys(DISPATCHES.find((d) => d.id === id)!.suites));
        expect(suites.every((s) => s.length === 1 && mapOf(s[0]) instanceof Map)).toBe(true);
        expect([...ROW_ALLOWLIST.keys(), ...ORDINARY_ROW_ALLOWLIST.keys()].filter((s) => !suites.flat().includes(s)).sort())
            // G10: J1.c's and J1.d's own suites are ordinary rows of their own dispatches, which the J3/ordinary guard does not cover.
            .toEqual(['open-mic-first-session', 'returning-signout-j1d', 'short-stop-own-account-j1c']);
    });

    it('every reviewed row has an id and every mapped step is a reviewed row', () => {
        for (const id of GUARDED.filter((g) => g !== 'J6')) {
            const [suite] = Object.keys(DISPATCHES.find((d) => d.id === id)!.suites);
            const rows = reviewed(suite);
            // The suite is carried in the compared value so a failure names it.
            expect({ suite, reviewed: rows !== null, ...drift(mapOf(suite)!.keys(), rows ?? []) }).toEqual({ suite, reviewed: true, unnamed: [], stale: questionsOf(suite) });
        }
        // J3.a's one question is named, so the report can list it as reviewed separately; it is never one of the automated rows.
        expect(questionsOf('focus-points-session')).toEqual(['human: Focus coaching helps cover the chosen points']);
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

    it('no row a contract needs as PASS has only FAIL writers', () => {
        const from = (spec: string) => (leg: string) => leg === 'J6' ? [strictTest(spec)] : LIVE_SOURCES;
        expect(failOnlyRows(from(SPEC))).toEqual([]);
        // The PASS is the strict test's last step: after every other row, before its `catch`, so a throw or an early return never writes it.
        const strict = strictTest(SPEC), pass = strict.indexOf("receipt.row('scenario execution', 'PASS'");
        expect(pass).toBeGreaterThan(strict.indexOf("receipt.row('another window keeps the privacy choice and the saved take'"));
        expect(strict.slice(pass)).toMatch(/^receipt\.row\([^\n]+\);\n {8}\} catch \(error\) \{\n {12}\/\/[^\n]+\n {12}if \(error instanceof CheckpointReached\) return;\n {12}receipt\.row\('scenario execution', 'FAIL'/);
        // Negative control: without it, the row can only ever fail.
        expect(failOnlyRows(from(SPEC.replace(/ *receipt\.row\('scenario execution', 'PASS'[^\n]+\n/, '')))).toEqual(['J6: scenario-execution']);
    });

    it('every literal row the shared harness writers record is named, and each suite admits only rows its own writer emits', () => {
        const writers = HARNESS_WRITERS.map(read);
        expect(writers.flatMap(literalRows).length).toBeGreaterThanOrEqual(5);
        expect(unmappedHarness(writers)).toEqual([]);
        const focus = FOCUS_SOURCES.map(read), ordinary = ORDINARY_SOURCES.map(read);
        // The kind split is the writers' own: J3 alone emits the Focus rows, the ordinary specs alone emit the scenario row.
        for (const step of HARNESS_STEPS.focus) expect({ step, focus: emits(focus, step), ordinary: emits(ordinary, step) }).toEqual({ step, focus: true, ordinary: false });
        for (const step of HARNESS_STEPS.ordinary) expect({ step, focus: emits(focus, step), ordinary: ORDINARY_SOURCES.every((f) => emits([read(f)], step)) })
            .toEqual({ step, focus: false, ordinary: true });
        for (const id of GUARDED) {
            const [suite] = Object.keys(DISPATCHES.find((d) => d.id === id)!.suites);
            const map = mapOf(suite)!;
            const own = id.startsWith('J3') ? HARNESS_STEPS.focus : HARNESS_STEPS.ordinary;
            const foreign = id.startsWith('J3') ? HARNESS_STEPS.ordinary : HARNESS_STEPS.focus;
            expect({ suite, missing: [...HARNESS_STEPS.all, ...own].filter((s) => !map.has(s)), foreign: foreign.filter((s) => map.has(s)) })
                .toEqual({ suite, missing: [], foreign: [] });
        }
        // Each harness step is still a row some journey source records, so no id outlives its writer.
        const recorded = new Set(LIVE_SOURCES.flatMap(literalRows));
        expect(ANY_HARNESS.filter((s) => !recorded.has(s))).toEqual([]);
    });

    it('negative control: a new literal harness row with no id, and a harness id with no writer, are both reported', () => {
        const [watchdog, parity] = HARNESS_WRITERS.map(read);
        const grown = watchdog.replace("receipt.row('journey finalization'", "receipt.row('a new watchdog row', 'HOLD', '');\n        receipt.row('journey finalization'");
        expect(grown).not.toBe(watchdog);
        expect(unmappedHarness([grown, parity])).toEqual(['a new watchdog row']);
        const gone = LIVE_SOURCES.map((s) => s.split("row('probe saves isolated'").join("row('renamed probe row'"));
        const recorded = new Set(gone.flatMap(literalRows));
        expect(ANY_HARNESS.filter((s) => !recorded.has(s))).toEqual(['probe saves isolated']);
    });
});
