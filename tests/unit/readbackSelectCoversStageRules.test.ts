// @vitest-environment node
/**
 * Nightly 51804393186, J4.a — THE READBACK MUST SELECT EVERY PROPERTY ITS STAGE RULES READ.
 *
 * The Retry Save stage requires `receipt_path: retry_full_save`, but the readback's SELECT never asked for `receipt_path`. PostHog
 * held the right receipt and the rule still saw no path, so J4.a could never pass. The rule's own tests build their rows by
 * hand, with the field present, so all of them stayed green.
 *
 * Two controls. The round trip takes stored events, keeps only what the real SELECT asks for, runs the real decoder and the
 * real stage rule. The guard reads the rules' source and fails on any property they read that the SELECT does not carry.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { buildReadbackQuery, stageEvidenceRows } from '../../frontend/src/services/telemetry/bootScopedReceipts';
import { PRE_JOURNEY_EVENT_FAMILIES, QUALIFICATION_STAGES, evaluateQualificationStage } from '../../frontend/src/services/telemetry/completenessGate';
import { READBACK_COLUMNS, READBACK_ROW_COLUMNS, readbackRowsByName, selectAliases } from '../../frontend/src/services/telemetry/readbackColumns';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TELEMETRY = 'frontend/src/services/telemetry';
const query = () => buildReadbackQuery({
    windowHours: 24, releaseSha: 'r'.repeat(40), trafficType: 'canary', qualifyingIdentity: 'fixture-identity',
    governedEvents: ['session_started', 'model_attribution_receipt'], quote: (v) => `'${v}'`,
});

const TAKE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', OTHER_TAKE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
const BOOT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', OTHER_BOOT = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const JOURNEY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
/** An event as PostHog stores it: every property the app sent, whether or not anything selects it. */
type Stored = { event: string; timestamp: string; properties: Record<string, unknown> };
const start = (over: Record<string, unknown> = {}): Stored => ({ event: 'session_started', timestamp: '2026-12-25T12:00:00Z',
    properties: { journey_id: JOURNEY, boot_id: BOOT, attempt_id: TAKE, attempt_seq: 1, ...over } });
const receipt = (over: Record<string, unknown> = {}): Stored => ({ event: 'model_attribution_receipt', timestamp: '2026-12-25T12:01:00Z',
    properties: { journey_id: JOURNEY, boot_id: BOOT, attempt_id: null, attempt_seq: 1, subject_boot_id: BOOT, subject_journey_id: JOURNEY,
        subject_attempt_id: TAKE, subject_attempt_seq: 1, attribution_status: 'verified', receipt_path: 'retry_full_save', ...over } });

/** What the query API answers: only the columns the SELECT names, each read from the property the SELECT reads it from. */
function answer(sql: string, stored: readonly Stored[]): { columns: string[]; results: unknown[][] } {
    const columns = selectAliases(sql);
    const source = new Map([...sql.matchAll(/properties\.([$\w]+) AS (\w+)/g)].map((m) => [m[2], m[1]] as const));
    const cell = (e: Stored, column: string) => (column === 'event' ? e.event : column === 'timestamp' ? e.timestamp
        : e.properties[source.get(column) ?? ''] ?? null);
    return { columns, results: stored.map((e) => columns.map((c) => cell(e, c))) };
}
const stage = QUALIFICATION_STAGES.find((s) => s.stage === 'retry_full_save_receipt')!;
/** The qualifier's own path: SELECT, answer, decode by name, scope to the journey, judge the stage. */
function readBack(stored: readonly Stored[], sql = query()): string[] {
    const wire = answer(sql, stored);
    const decoded = readbackRowsByName(wire.columns, wire.results);
    if (!decoded.ok) return [decoded.reason];
    return evaluateQualificationStage(stage, stageEvidenceRows(decoded.rows, JOURNEY, PRE_JOURNEY_EVENT_FAMILIES), { expectedAttemptIds: [TAKE] });
}

describe('J4.a: the Retry Save receipt, read back through the real SELECT, decoder and stage rule', () => {
    it('one verified retry_full_save receipt naming the declared take qualifies', () => {
        expect(readBack([start(), receipt()])).toEqual([]);
    });

    it.each([
        ['the wrong path', [start(), receipt({ receipt_path: 'first_try' })], /not the retry_full_save path/],
        ['another wrong path', [start(), receipt({ receipt_path: 'retry_attribution' })], /not the retry_full_save path/],
        ['no path at all', [start(), receipt({ receipt_path: null })], /not the retry_full_save path/],
        ['an unverified verdict', [start(), receipt({ attribution_status: 'unverified' })], /not verified/],
        ['two receipts for the take', [start(), receipt(), receipt()], /more than one/],
        ['a receipt for another take', [start(), receipt({ subject_attempt_id: OTHER_TAKE })], /names another take/],
        ['a receipt sent by another boot', [start(), receipt({ boot_id: OTHER_BOOT })], /different boot/],
        ['no receipt', [start()], /missing required family model_attribution_receipt/],
        ['no Start for the take', [receipt()], /exactly one session_started/],
    ] as const)('still HOLDs on %s', (_name, stored, reason) => {
        const reasons = readBack(stored);
        expect(reasons.length).toBeGreaterThan(0);
        expect(reasons.join('\n')).toMatch(reason);
    });
});

/** Every event property `source` reads: `x.properties.name`, the same through a local alias, and names passed to a field reader. */
function propertiesRead(source: string): { read: Set<string>; unreadable: string[] } {
    const sf = ts.createSourceFile('rules.ts', source, ts.ScriptTarget.Latest, true);
    const read = new Set<string>(), unreadable: string[] = [], aliases = new Set<ts.Node>(), readers = new Map<string, number>();
    const at = (n: ts.Node) => `${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${n.getText(sf).slice(0, 80)}`;
    const bare = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) ? bare(n.expression)
        : ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ? bare(n.left) : n);
    /** The declaration a name refers to: the nearest enclosing parameter or block-level variable of that name. */
    const declared = (id: ts.Identifier): ts.Node | undefined => {
        for (let s: ts.Node | undefined = id.parent; s; s = s.parent) {
            const own = ts.isFunctionLike(s) ? s.parameters.find((p) => p.name.getText(sf) === id.text)
                : ts.isBlock(s) || ts.isSourceFile(s) ? s.statements.filter(ts.isVariableStatement).flatMap((v) => [...v.declarationList.declarations])
                    .find((d) => d.name.getText(sf) === id.text) : undefined;
            if (own) return own;
        }
        return undefined;
    };
    const isBag = (n: ts.Expression): boolean => {
        const x = bare(n);
        return (ts.isPropertyAccessExpression(x) && x.name.text === 'properties') || (ts.isIdentifier(x) && aliases.has(declared(x) ?? x));
    };
    /** `propsOf(rows, event)` itself: once mapped to something else, the callback's value is no longer a property bag. */
    const isBags = (n: ts.Expression) => ts.isCallExpression(n) && n.expression.getText(sf) === 'propsOf';
    const visit = (n: ts.Node, f: (n: ts.Node) => void): void => { f(n); ts.forEachChild(n, (c) => visit(c, f)); };
    // Aliases: `const p = row.properties ?? {}`, and the parameter of a callback over `propsOf(…)`, which returns the bags.
    visit(sf, (n) => {
        if (ts.isVariableDeclaration(n) && n.initializer && isBag(n.initializer)) {
            if (ts.isIdentifier(n.name)) aliases.add(n); else unreadable.push(at(n));
        }
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && isBags(n.expression.expression)) {
            for (const a of n.arguments) if (ts.isArrowFunction(a) && a.parameters[0] && ts.isIdentifier(a.parameters[0].name)) aliases.add(a.parameters[0]);
        }
    });
    visit(sf, (n) => {
        if (ts.isPropertyAccessExpression(n) && isBag(n.expression)) read.add(n.name.text);
        if (!ts.isElementAccessExpression(n) || !isBag(n.expression)) return;
        const key = n.argumentExpression;
        if (ts.isStringLiteral(key)) { read.add(key.text); return; }
        // `p[field]`: the field is a parameter of an enclosing named reader, whose callers name it.
        for (let f: ts.Node | undefined = n.parent; f; f = f.parent) {
            if (!ts.isArrowFunction(f) && !ts.isFunctionDeclaration(f)) continue;
            const i = f.parameters.findIndex((p) => p.name.getText(sf) === key.getText(sf));
            const name = ts.isFunctionDeclaration(f) ? f.name : ts.isVariableDeclaration(f.parent) ? f.parent.name : undefined;
            if (i >= 0 && name && ts.isIdentifier(name)) { readers.set(name.text, i); return; }
        }
        unreadable.push(at(n));
    });
    visit(sf, (n) => {
        if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !readers.has(n.expression.text)) return;
        const arg = n.arguments[readers.get(n.expression.text)!];
        if (arg && ts.isStringLiteral(arg)) read.add(arg.text); else unreadable.push(at(n));
    });
    return { read, unreadable };
}

describe('every property a stage rule reads is in the readback\'s SELECT', () => {
    const selected = new Set(selectAliases(query()));
    const missing = (source: string) => [...propertiesRead(source).read].filter((name) => !selected.has(name)).sort();
    const rules = (file: string) => readFileSync(path.join(ROOT, TELEMETRY, file), 'utf8');

    it.each(['completenessGate.ts', 'deliveryReceiptGate.ts', 'bootScopedReceipts.ts'])('%s reads nothing the SELECT leaves out', (file) => {
        expect(propertiesRead(rules(file)).unreadable, 'a read this guard cannot name').toEqual([]);
        expect(missing(rules(file))).toEqual([]);
    });

    it('the guard sees the rules\' real reads, in each way they are written', () => {
        const { read } = propertiesRead(rules('completenessGate.ts'));
        // Directly, through a local alias, through a `propsOf` callback, and through a field reader's argument.
        for (const name of ['receipt_path', 'subject_attempt_seq', 'to_state', 'acquired_candidate_id', 'origin_attempt_id', 'intent_kind']) expect({ name, read: [...read].includes(name) }).toEqual({ name, read: true });
    });

    it.each([
        ['a direct read', 'const f = (r: Row) => r.properties?.never_selected === 1;'],
        ['a read through an alias', 'const f = (r: Row) => { const p = r.properties ?? {}; return p.never_selected; };'],
        ['a field reader', 'const prop = (r: Row, key: string) => r?.properties?.[key]; const x = prop(row, "never_selected");'],
        ['a propsOf callback', 'const ok = propsOf(rows, "e").some(p => p?.never_selected === null);'],
    ])('NEGATIVE CONTROL: %s of a property nobody selects is caught', (_name, source) => {
        expect(missing(source)).toEqual(['never_selected']);
    });

    it('the SELECT and the decoder\'s declared columns are the same list', () => {
        expect([...selected]).toEqual([...READBACK_COLUMNS]);
        expect(READBACK_ROW_COLUMNS.every((c) => selected.has(c))).toBe(true);
    });
});
