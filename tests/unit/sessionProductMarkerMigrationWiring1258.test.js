import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
    EXACT_MIGRATION_ALLOWLIST,
    TARGET_POSTFLIGHT_GATES,
    assertAfterApply,
    assertTerminalOutcome,
    assertBeforeApply,
    assertExactDryRun,
    expectedAuthorizationPhrase,
    ledgerAwareConfig,
    prepareExactMigrationWorkspace,
    resolveExactMigrationConfig,
} from '../../scripts/lib/exactMigrationGate.mjs';
import { assertMigrationBytePin, assertStagedMigrationOrder, assertTargetOnlyDryRunCases } from '../helpers/exactMigrationWiringCases.ts';

/**
 * #1258 — the durable session product marker is applied through the exact allowlisted path, AFTER #1471, never through the
 * whole-queue `supabase db push`, and before any client that reads `sessions.product` ships. Allowlisting is
 * implementation, not authorization: the PO still dispatches with the derived phrase.
 * Read-only: no database, no network; the workspace is built in a temporary directory and removed.
 */
const VERSION = '20260926190000';
const FILE = `${VERSION}_session_product_marker_1258.sql`;
const PREVIOUS = '20260924150000'; // #1471 (itself after #1476)
/** Focus Points trial capability, allowlisted after this target: one later, pending entry. */
const TRIAL = '20260928120000';
/** #1258 P0 retention-expiry fix, allowlisted after the trial capability: one more later, pending entry here. */
const EXPIRY_FIX = '20261013120000';
/** #1258 P0 typed-expiry follow-up, allowlisted after the retention-expiry fix: one more later, pending entry here. */
const TYPED_FIX = '20261013140000';
const CLOSURE = '20261013180000'; // later disabled deletion schema; never apply it with this target
const DRAIN = '20261016090000'; // later drain prerequisite; excluded from this target
const ENFORCEMENT = '20261016180000'; // later guarded-runtime prerequisite; also excluded
const REJECTION_RECOVERY = '20261017200000'; // later checkout-rejection recovery; excluded from this target
/** The six reviewed T2 targets, allowlisted after checkout-rejection recovery in their reviewed order: Analytics, pending
 *  checkout, U1 heartbeat, recording admission, coaching admission, completion journal. All later; excluded from this target. */
const T2_TARGETS = ['20261018090000', '20261018170000', '20261019010000', '20261019055102', '20261019202856', '20261020230653'];
// C1 follows the T2 queue; these later targets must remain pending and isolated.
// C1 and its exact local-retirement successor must remain pending for this earlier target.
const C1_TARGETS = ['20261024083000', '20261025021046', '20261110173548', '20261112133000', '20261114100000', '20261114170000', '20261117105700', '20261119120000', '20261119200000', '20261027192550', '20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261128220000', '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261209023000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000', '20261219020000', '20261219210000', '20261219235500', '20261222160000', '20261223020000', '20261224025117', '20261224154000', '20261224230000', '20261225100000', '20261225140000', '20261227180000', '20261227181000', '20261227190000', '20261112130000', '20261229210000', '20261231140000', '20261231213500', '20270102140000', '20270102150000'];
const ROOT = resolve(import.meta.dirname, '..', '..');
const SUPABASE = resolve(ROOT, 'backend/supabase');
const WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/apply-exact-allowlisted-migration.yml'), 'utf8');
const config = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: VERSION });
const ACTIVATION = EXACT_MIGRATION_ALLOWLIST.find((e) => e.classification === 'commercial-activation');

describe('#1258 product-marker migration is wired into the exact allowlisted apply path, after #1471', () => {
    const entry = EXACT_MIGRATION_ALLOWLIST.find((item) => item.version === VERSION);

    it.each(C1_TARGETS)('refuses an earlier-target ledger missing later C1 migration %s', (version) => {
        const incomplete = ledger([PREVIOUS]).split('\n').filter((line) => !line.includes(version)).join('\n');
        expect(() => assertBeforeApply(incomplete, config)).toThrow(`later allowlisted migration ${version} is absent`);
    });

    it('is allowlisted as staged, directly after #1471, before the held commercial-activation entry', () => {
        expect.assertions(3);
        assertStagedMigrationOrder(FILE, VERSION, PREVIOUS, ACTIVATION, EXACT_MIGRATION_ALLOWLIST);
    });

    it('pins the FINAL byte hash of the file in the tree', () => {
        expect.assertions(1);
        assertMigrationBytePin(resolve(SUPABASE, 'migrations', FILE), entry.sha256);
    });

    it('is selectable as a dispatch target, and the phrase binds its filename, hash and the exact main SHA', () => {
        expect(WORKFLOW).toContain(`- '${VERSION}'`);
        const head = 'b'.repeat(40);
        expect(expectedAuthorizationPhrase(head, config)).toBe(`APPLY ${VERSION} ${FILE} SHA256 ${entry.sha256} AT ${head}`);
        expect(config.excludedMigrations.map(({ version }) => version)).toEqual([TRIAL, EXPIRY_FIX, TYPED_FIX, CLOSURE, DRAIN, ENFORCEMENT, REJECTION_RECOVERY, ...T2_TARGETS, ...C1_TARGETS, ACTIVATION.version]);
    });

    it('a dry-run is accepted only when it would push this target alone', () => {
        expect.assertions(2);
        assertTargetOnlyDryRunCases(FILE, ACTIVATION.file, output => assertExactDryRun(output, config));
    });

    // The real Production ledger fixture (2026-09-23), advanced to the state after #1432, #1469 and #1476 were applied;
    // #1471 is the row before this target.
    const REAL = readFileSync(resolve(ROOT, 'tests/fixtures/production-migration-ledger-2026-09-23.txt'), 'utf8');
    const ledger = (applied = []) => [
        ...REAL.split('\n').map((line) => {
            const m = line.match(/^\s*(\d{14})\s*\|\s*\|/);
            return m && ['20260910193000', '20260914214307', ...applied].includes(m[1]) ? ` ${m[1]} | ${m[1]} | x` : line;
        }),
        ` 20260923120000 | 20260923120000 | x`,
        applied.includes(PREVIOUS) ? ` ${PREVIOUS} | ${PREVIOUS} | x` : ` ${PREVIOUS} |                | x`,
        ` ${VERSION} |                | x`,
        ` ${TRIAL} |                | x`,
        ` ${EXPIRY_FIX} |                | x`,
        ` ${TYPED_FIX} |                | x`,
        ` ${CLOSURE} |                | x`,
        ` ${DRAIN} |                | x`,
        ` ${ENFORCEMENT} |                | x`,
        ` ${REJECTION_RECOVERY} |                | x`,
        ...T2_TARGETS.map((v) => ` ${v} |                | x`),
        ...C1_TARGETS.map((v) => ` ${v} |                | x`),
    ].join('\n');

    it('ORDERED QUEUE: REFUSED while #1471 is still pending — named, not hidden', () => {
        expect(() => assertBeforeApply(ledger(), config)).toThrow(new RegExp(PREVIOUS));
    });

    it('EXECUTABLE once #1471 is applied: target-only; applied activation stays and all later targets remain pending', () => {
        const before = ledger([PREVIOUS]);
        expect(assertBeforeApply(before, config)).toEqual({ pending: [VERSION, TRIAL, EXPIRY_FIX, TYPED_FIX, CLOSURE, DRAIN, ENFORCEMENT, REJECTION_RECOVERY, ...T2_TARGETS, ...C1_TARGETS], excludedVersions: [TRIAL, EXPIRY_FIX, TYPED_FIX, CLOSURE, DRAIN, ENFORCEMENT, REJECTION_RECOVERY, ...T2_TARGETS, ...C1_TARGETS] });
        const root = mkdtempSync(join(tmpdir(), 'exact-1258-'));
        try {
            prepareExactMigrationWorkspace(SUPABASE, root, ledgerAwareConfig(before, config));
            const isolated = readdirSync(join(root, 'exact-backend', 'supabase', 'migrations'));
            expect(isolated).toContain(FILE);
            expect(isolated).toContain(ACTIVATION.file);
            expect(isolated.some((f) => f.startsWith(CLOSURE)), 'the later disabled deletion schema is excluded').toBe(false);
            expect(isolated.some((f) => f.startsWith(DRAIN)), 'the later drain prerequisite is excluded').toBe(false);
            expect(isolated.some((f) => f.startsWith(ENFORCEMENT)), 'the later enforcement prerequisite is excluded').toBe(false);
            expect(isolated.some((f) => f.startsWith(REJECTION_RECOVERY)), 'the later checkout-rejection recovery is excluded').toBe(false);
            for (const v of T2_TARGETS) expect(isolated.some((f) => f.startsWith(v)), `the later T2 target ${v} is excluded`).toBe(false);
            for (const v of C1_TARGETS) expect(isolated.some((f) => f.startsWith(v)), `the later C1 target ${v} is excluded`).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
        const after = before.replace(new RegExp(`^\\s*${VERSION}\\s*\\|\\s*\\|.*$`, 'm'), ` ${VERSION} | ${VERSION} | x`);
        expect(assertAfterApply(before, after, config).pending).toEqual([TRIAL, EXPIRY_FIX, TYPED_FIX, CLOSURE, DRAIN, ENFORCEMENT, REJECTION_RECOVERY, ...T2_TARGETS, ...C1_TARGETS]);
    });
});

/**
 * #1537 (Codex P1 r4112619095, PM RETURN 5849624832) — generic history + lint can report success while PostgREST still
 * cannot serve `sessions.product`, and the #1535 reader would then silently fall back to the legacy read. So this target
 * carries a MANDATORY postflight: credentials and the DB path proven BEFORE the irreversible apply; after it, a PostgREST
 * reload and a bounded, no-row, fail-closed read of `sessions.product` through the client's REST API; and the outcome
 * passed BY NAME to the terminal authority, so a missing, skipped or failed postflight can never read as success.
 */
describe('#1537 product-marker target has a mandatory PostgREST postflight', () => {
    const GATE = 'postflight_20260926190000';
    const base = { apply: 'success', verify: 'success', lint: 'success', targetFile: FILE };
    const step = (marker) => {
        const start = WORKFLOW.indexOf(marker);
        if (start === -1) throw new Error(`workflow step not found: ${marker}`);
        const next = WORKFLOW.indexOf('\n      - name:', start + 1);
        return WORKFLOW.slice(start, next === -1 ? undefined : next);
    };

    it('CASUALTY (missing registration): the gate is registered for exactly this target file', () => {
        expect(TARGET_POSTFLIGHT_GATES.filter((g) => g.id === GATE)).toEqual([{ id: GATE, targetFile: FILE.replace(/\.sql$/, '') }]);
    });

    it.each([['missing', {}], ['skipped', { [GATE]: 'skipped' }], ['failure', { [GATE]: 'failure' }], ['cancelled', { [GATE]: 'cancelled' }]])(
        'CASUALTY: a %s postflight can never yield terminal success', (_label, postflights) => {
            expect(() => assertTerminalOutcome({ ...base, postflights })).toThrow(new RegExp(GATE));
        });

    it('POSITIVE CONTROL: a successful postflight is reported as target-specific coverage', () => {
        expect(assertTerminalOutcome({ ...base, postflights: { [GATE]: 'success', postflight_1314: 'skipped' } })).toEqual({
            terminal: 'success', enforcedPostflights: [GATE], postflightCoverage: 'target_specific',
        });
    });

    it('the gate never applies to another target (drift is an error, absence is not)', () => {
        const other = { ...base, targetFile: '20260924150000_progress_evaluation_1471.sql' };
        expect(() => assertTerminalOutcome({ ...other, postflights: { [GATE]: 'success' } })).toThrow(/does not verify/);
        expect(assertTerminalOutcome({ ...other, postflights: { [GATE]: 'skipped' } }).terminal).toBe('success');
    });

    it('BEFORE the apply: credentials are required and the DB path is proven reachable for this target', () => {
        const pre = step(`Preflight ${VERSION} product-marker postflight`);
        expect(pre).toContain(`contains(steps.contract.outputs.target_file, '${FILE.replace(/\.sql$/, '')}')`);
        for (const name of ['SUPABASE_DB_PASSWORD', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_PROJECT_ID']) expect(pre).toContain(name);
        expect(pre).toContain('refusing to apply');
        // The API path the postflight reads through is proven BEFORE the apply, with a column that already exists.
        expect(pre).toContain('select=id&id=eq.00000000-0000-0000-0000-000000000000&limit=0');
        expect(pre).toContain('scripts/postgrest-column-readable.sh');
        const reach = step('id: connectivity_preflight');
        expect(reach).toContain(FILE.replace(/\.sql$/, ''));
        expect(WORKFLOW.indexOf(`Preflight ${VERSION} product-marker postflight`)).toBeLessThan(WORKFLOW.indexOf('- name: Apply the exact reviewed migration'));
    });

    it('AFTER the apply: reloads PostgREST, then a bounded no-row read of sessions.product decided fail-closed', () => {
        const post = step(`id: ${GATE}`);
        expect(post).toContain("steps.apply.outcome == 'success'");
        expect(post).toContain("NOTIFY pgrst, 'reload schema';");
        expect(post).toContain('export PGPASSWORD="${SUPABASE_DB_PASSWORD}"');
        expect(post).toContain('unset DB_URL');
        expect(post).toContain('/rest/v1/sessions?select=id,product&id=eq.00000000-0000-0000-0000-000000000000&limit=0');
        expect(post).toMatch(/for i in \$\(seq 1 \d+\)/);
        expect(post).toContain('--max-time');
        expect(post).toContain('bash scripts/postgrest-column-readable.sh');
        // Never logs a response body: only the HTTP status and an error code are reported on failure.
        expect(post).not.toMatch(/head -c|cat \/tmp|\$\(cat/);
        expect(post.indexOf('NOTIFY pgrst')).toBeLessThan(post.indexOf('/rest/v1/sessions'));
    });

    it('#1537 (Codex P1 r4115978885): BOTH REST probes are bound to SUPABASE_PROJECT_ID before any request is sent', () => {
        const pre = step(`Preflight ${VERSION} product-marker postflight`);
        const post = step(`id: ${GATE}`);
        for (const body of [pre, post]) {
            const bind = body.indexOf('bash scripts/assert-rest-url-bound.sh');
            expect(bind).toBeGreaterThan(-1);
            expect(bind).toBeLessThan(body.indexOf('curl '));
        }
        // Pre-apply the binding runs BEFORE the irreversible apply; post-apply BEFORE the reload and the retried read.
        expect(post.indexOf('bash scripts/assert-rest-url-bound.sh')).toBeLessThan(post.indexOf('NOTIFY pgrst'));
    });

    it('a Require step enforces it, and the terminal step and the summary receive it BY NAME', () => {
        const req = step(`Require ${VERSION} product-marker postflight when applicable`);
        expect(req).toContain(`steps.${GATE}.outcome`);
        expect(req).toContain("!= 'success'");
        expect(WORKFLOW).toContain(`"${GATE}=\${{ steps.${GATE}.outcome }}"`);
        expect(WORKFLOW.slice(WORKFLOW.indexOf('- name: Publish sanitized result'))).toContain(`steps.${GATE}.outcome`);
    });
});
