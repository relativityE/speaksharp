// Documentation-contract test for the product_release/ canonical documentation system.
// Runs under `pnpm test:unit` (the CI - Test Audit gate). Deterministic; reads only committed files.
// Central purpose: prove the closed canonical documentation surface.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../product_release');
const read = (rel: string) => fs.readFileSync(path.join(DOCS, rel), 'utf8');

const README = read('README.md');
const STATUS = read('RELEASE_STATUS.md');
const PRODUCT_REQUIREMENTS = read('PRODUCT_REQUIREMENTS.md'); // canonical #2 (#1038)
const ARCHITECTURE = read('ARCHITECTURE.md'); // canonical #4 (#1039)
const ENTITLEMENTS = read('ENTITLEMENTS_AND_BILLING.md'); // canonical #7 (#1053)
const QUALITY = read('QUALITY.md'); // canonical #8 (#1049)
const RELEASE_PROCESS = read('RELEASE_PROCESS.md'); // canonical #9 (#1049)
const OPERATIONS_AND_SECURITY = read('OPERATIONS_AND_SECURITY.md'); // canonical #11 (#1049)
const TESTER_GUIDE = read('TESTER_GUIDE.md'); // canonical #12 (#1050)
const TESTER_OPERATIONS = read('TESTER_OPERATIONS.md'); // canonical #13 (#1050)
const EVIDENCE_INDEX = read('EVIDENCE_INDEX.md'); // canonical #14 (#1050)
const PROGRESS_AND_NEXT_ACTION = read('PROGRESS_AND_NEXT_ACTION.md'); // canonical #6 (#1045)

// #1045: the canonical destination formerly PLANNED as `COACHING_SCORE.md` was never created and is
// replaced by `PROGRESS_AND_NEXT_ACTION.md`. The product measures personal session-over-session progress
// plus one next action — not an absolute score — so the canonical map must not carry the old name.
// Archived/historical references are deliberately out of scope (provenance is preserved).
const RETIRED_CANONICAL_NAME = 'COACHING_SCORE.md';
const CANONICAL_14 = [
  'README.md', 'PRODUCT_REQUIREMENTS.md', 'ROADMAP.md', 'ARCHITECTURE.md', 'STT.md',
  'PROGRESS_AND_NEXT_ACTION.md', 'ENTITLEMENTS_AND_BILLING.md', 'QUALITY.md', 'RELEASE_PROCESS.md',
  'RELEASE_STATUS.md', 'OPERATIONS_AND_SECURITY.md', 'TESTER_GUIDE.md', 'TESTER_OPERATIONS.md',
  'EVIDENCE_INDEX.md',
];
const METADATA_FIELDS = [
  'Status:', 'Owner:', 'Last Reviewed:', 'Last Verified:', 'Applies To:', 'Class:',
  'Authority:', 'Not Authoritative For:', 'Supersedes:', 'Evidence Sources:',
];
const ALLOWED_SHAS = new Set(['d31102a8', 'a21e1e52', 'a247f62c']);

describe('documentation contract — product_release/', () => {
  it('README §2 declares exactly the approved 14 canonical documents', () => {
    const readmeSec = README.slice(README.indexOf('## 2. The 14 canonical documents'));
    const names = [...readmeSec.slice(0, readmeSec.indexOf('\n## 3')).matchAll(/^\|\s*\d+\s*\|\s*\*\*([A-Za-z_]+\.md)\*\*/gm)].map(m => m[1]);
    expect(names.length).toBe(14);
    expect(new Set(names)).toEqual(new Set(CANONICAL_14));
  });

  // ── the central check: section-level coverage is REAL ──
  it('the canonical map carries PROGRESS_AND_NEXT_ACTION.md and NOT the retired COACHING_SCORE.md (#1045)', () => {
    expect(CANONICAL_14).toContain('PROGRESS_AND_NEXT_ACTION.md');
    expect(CANONICAL_14).not.toContain(RETIRED_CANONICAL_NAME);

    // No CURRENT authority may still ROUTE to the retired name. Archived provenance is untouched and is
    // deliberately not scanned — history keeps its original wording.
    // Scan EVERY canonical document that currently exists , not a hand-picked subset,
    // so a stale pointer cannot survive in a file nobody thought to list.
    const scanned = CANONICAL_14
      .filter(n => n !== 'PROGRESS_AND_NEXT_ACTION.md')
      .filter(n => fs.existsSync(path.join(DOCS, n)));
    expect(scanned.length, 'expected several canonical docs to scan').toBeGreaterThan(5);
    for (const name of scanned) {
      expect(read(name), `${name} still references the retired ${RETIRED_CANONICAL_NAME}`)
        .not.toContain(RETIRED_CANONICAL_NAME);
    }

    // The successor may name its predecessor EXACTLY ONCE, and only as `Supersedes:` provenance — that
    // is an honest record of what it replaced, not a live route. Anywhere else would be a stale pointer.
    const successor = PROGRESS_AND_NEXT_ACTION.split('\n');
    const mentions = successor.filter(l => l.includes(RETIRED_CANONICAL_NAME));
    expect(mentions, 'the successor must name the retired doc exactly once').toHaveLength(1);
    expect(mentions[0].startsWith('**Supersedes:**'),
      'the only mention of the retired name must be the Supersedes provenance line').toBe(true);
  });

  it('PROGRESS_AND_NEXT_ACTION.md permits personal delivery assessment, not universal grades or cross-user comparison (#1045)', () => {
    const doc = read('PROGRESS_AND_NEXT_ACTION.md');
    // The prohibitions are the contract's reason for existing — they must be stated, not implied.
    for (const phrase of [
      'No universal speaking grade',
      'personal delivery assessment defined in §5b (out of 100, or 80 for Open Mic without transcript points)',
      'No grade',
      'No cross-user comparison',
      'overall speaking quality',
      'evidence input',
    ]) {
      expect(doc, `PROGRESS_AND_NEXT_ACTION.md must state: ${phrase}`).toContain(phrase);
    }
    // clarity_score is named as a legacy internal input, never as the product model.
    expect(doc).toContain('clarity_score');
    expect(doc).toContain('legacy internal implementation names');
  });

  it('the 10 metadata fields appear within the document header (first 25 lines), not merely anywhere', () => {
    for (const [label, md] of [['README', README], ['RELEASE_STATUS', STATUS], ['PRODUCT_REQUIREMENTS', PRODUCT_REQUIREMENTS], ['ARCHITECTURE', ARCHITECTURE], ['ENTITLEMENTS', ENTITLEMENTS], ['QUALITY', QUALITY], ['RELEASE_PROCESS', RELEASE_PROCESS], ['OPERATIONS_AND_SECURITY', OPERATIONS_AND_SECURITY], ['TESTER_GUIDE', TESTER_GUIDE], ['TESTER_OPERATIONS', TESTER_OPERATIONS], ['EVIDENCE_INDEX', EVIDENCE_INDEX], ['PROGRESS_AND_NEXT_ACTION', PROGRESS_AND_NEXT_ACTION]] as const) {
      const header = md.split('\n').slice(0, 25).join('\n');
      const missing = METADATA_FIELDS.filter(f => !header.includes(f));
      expect(missing, `${label} header missing fields`).toEqual([]);
    }
  });

  it('relative links in the governed docs resolve', () => {
    for (const [name, md] of [['README.md', README], ['RELEASE_STATUS.md', STATUS], ['PRODUCT_REQUIREMENTS.md', PRODUCT_REQUIREMENTS], ['ARCHITECTURE.md', ARCHITECTURE], ['ENTITLEMENTS_AND_BILLING.md', ENTITLEMENTS], ['QUALITY.md', QUALITY], ['RELEASE_PROCESS.md', RELEASE_PROCESS], ['OPERATIONS_AND_SECURITY.md', OPERATIONS_AND_SECURITY], ['TESTER_GUIDE.md', TESTER_GUIDE], ['TESTER_OPERATIONS.md', TESTER_OPERATIONS], ['EVIDENCE_INDEX.md', EVIDENCE_INDEX], ['PROGRESS_AND_NEXT_ACTION.md', PROGRESS_AND_NEXT_ACTION]] as const) {
      for (const m of md.matchAll(/\]\((\.\.?\/[^)#]+)/g)) {
        expect(fs.existsSync(path.resolve(DOCS, m[1])), `${name}: broken link ${m[1]}`).toBe(true);
      }
    }
  });

  it('#1037 evidence classes remain truthful and non-comparable in the canonical index', () => {
    for (const phrase of [
      'corpus_fixture',
      'browser_journey',
      'exactly `unverified`',
      '`audio_route_proven=false`',
      'production-worker runtime',
      'one thread requested/configured',
      'effective worker thread count is unreported',
      'no cross-lane ranking or winner',
      'retained for one day',
    ]) {
      expect(EVIDENCE_INDEX, `EVIDENCE_INDEX must preserve #1037 boundary: ${phrase}`).toContain(phrase);
    }
    expect(EVIDENCE_INDEX).toContain('Current pass/fail, deployed SHA, run IDs, and #1037 closure status belong only in `RELEASE_STATUS.md`');
  });

  it('volatile git SHAs appear only in RELEASE_STATUS (README carries only pinned provenance)', () => {
    for (const [name, md] of [['README.md', README]] as const) {
      const shas = [...md.matchAll(/\b([0-9a-f]{8})(?:[0-9a-f]{32})?\b/g)].map(m => m[1]);
      expect(shas.filter(s => !ALLOWED_SHAS.has(s)), `${name} non-pinned SHA(s)`).toEqual([]);
    }
  });

  it('closeout is real: the active product_release root contains exactly the canonical 14', () => {
    const active = fs.readdirSync(DOCS)
      .filter((name) => name.endsWith('.md'))
      .sort();
    expect(active).toEqual([...CANONICAL_14].sort());
    for (const retired of ['ACTIVE_COORDINATION.md', 'BACKLOG.md', 'RC_GATES.md',
      'RC_TEST_INVENTORY.md', 'content_list.md', 'PRECEDENCE.md']) {
      expect(active, `${retired} is still masquerading as an active root document`).not.toContain(retired);
    }
  });
});

/**
 * #1258 — THE CURRENCY GUARD.
 *
 * `AGENTS.md` sends every agent to `RELEASE_STATUS.md` and `ACTIVE_COORDINATION.md` first, so a stale
 * value here does not merely mislead a reader — it becomes wrong work. #1358 corrected a five-week
 * drift, and one day later both files were stale again: they named a superseded baseline, described
 * #1304 Task 3 and Task 4 as "not started" after both had merged, and still named the retention
 * production proof as the release blocker after the stopping rule had fired.
 *
 * A date field cannot catch that — the stale files carried a fresh date. What these assert is INTERNAL
 * CONTRADICTION: the same fact stated two ways in two places, or a task described as both merged and
 * unstarted. They read only committed files, so they run in CI without network access.
 */
/** Parse the fixed-field CURRENCY-BLOCK. Prose is deliberately not consulted. */
function currencyBlock(markdown: string): Record<string, string> {
  const match = /<!-- CURRENCY-BLOCK\n([\s\S]*?)-->/.exec(markdown);
  if (!match) return {};
  const fields: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    fields[trimmed.slice(0, colon).trim()] = trimmed.slice(colon + 1).trim();
  }
  return fields;
}

describe('#1258 currency guard — release status and roadmap must not contradict reality', () => {
  const COORDINATION = read('ROADMAP.md');
  const status = currencyBlock(STATUS);
  const coordination = currencyBlock(COORDINATION);

  it('both SSOTs carry a currency block', () => {
    expect(Object.keys(status).length, 'RELEASE_STATUS has no CURRENCY-BLOCK').toBeGreaterThan(5);
    expect(Object.keys(coordination).length, 'ROADMAP has no CURRENCY-BLOCK').toBeGreaterThan(5);
  });

  it('they agree on the baseline and the deployed release', () => {
    // Written at different times by different edits; a divergence is the first symptom of one being
    // left behind, which is exactly how the previous revision went stale.
    expect(coordination.baseline).toBe(status.baseline);
    expect(coordination['deployed-release']).toBe(status['deployed-release']);
    expect(status.baseline).toMatch(/^[0-9a-f]{40}$/);
  });

  it('the baseline SHA appears in the prose of BOTH files', () => {
    // The block is the machine-readable copy; if the human-readable text still names an older commit,
    // a reader and the guard would disagree.
    const short = status.baseline.slice(0, 8);
    expect(STATUS).toContain(short);
    expect(COORDINATION).toContain(short);
  });

  it('staleness is measured on real history by the CI scope step, not here', () => {
    // This suite is re-executed by the evidence harness in a copy with no Git history, so it must not read Git.
    // Baseline existence, ancestry to HEAD and to the explicit origin/main, and the distance (PO 2026-11-28 option A:
    // 1-4 behind warn, the 5th blocks; a PR counts its prospective squash) live in scripts/check-docs-currency.mjs,
    // proven against real temporary history in tests/unit/checkDocsCurrency.test.ts. The scope job runs it once,
    // after its fetch-depth: 0 checkout and before any unchanged-tree evidence reuse.
    const ci = fs.readFileSync(path.resolve(DOCS, '../.github/workflows/ci.yml'), 'utf8');
    const scope = ci.slice(ci.indexOf('\n  scope:\n'), ci.indexOf('\n      - name: Verify exact prior full evidence for an unchanged-tree base refresh'));
    expect(scope).toMatch(/fetch-depth: 0/);
    // P8 (PO 2026-12-04): CI only warns about staleness; the block moved to production-release.yml (release mode).
    expect(scope).toMatch(/run: node scripts\/check-docs-currency\.mjs --mode=pr\s*\n/);
    expect(scope.indexOf('fetch-depth: 0')).toBeLessThan(scope.indexOf('scripts/check-docs-currency.mjs'));
    // From `main`: the file must SAY that it cannot read the moving authorities, so a reader is
    // not misled into thinking this local guard verified GitHub or Production.
    expect(STATUS).toMatch(/cannot read a moving GitHub branch or Production deployment/i);
  });

  it('the block agrees with the CURRENT-baseline table row a reader actually consults', () => {
    // Not "appears somewhere in the file": `5f378898` is still named in RELEASE_STATUS as a worked
    // example of the product-behaviour criterion, so a mutant that set the block back to it satisfied
    // a whole-file search. The row a reader looks at is the one the block must match.
    const row = STATUS.split('\n').find((l) => l.includes('Repository `main`'));
    expect(row, 'RELEASE_STATUS has no "Repository `main`" baseline row').toBeTruthy();
    expect(row).toContain(status.baseline.slice(0, 8));

    const deployedRow = STATUS.split('\n').find((l) => l.includes('__APP_RELEASE__ ='));
    expect(deployedRow, 'RELEASE_STATUS records no verified deployed release').toBeTruthy();
    expect(deployedRow).toContain(status['deployed-release']);
  });

  it('states its own limit, rather than implying it verifies more than it can', () => {
    // This suite reads committed files and local git. It CANNOT know the tip of `origin/main`, so it
    // catches gross staleness and internal contradiction — not "written one commit ago". Saying so is
    // the difference between a guard and a false assurance.
    expect(STATUS + COORDINATION).toMatch(/currency guard/i);
  });

  it('every #1304 task state is one of the allowed values — never both merged and unstarted', () => {
    const allowed = new Set(['merged', 'open', 'not-started', 'returned', 'off-critical-path']);
    for (const [field, value] of Object.entries(coordination)) {
      if (!field.startsWith('task-') && !field.startsWith('lane-')) continue;
      expect(allowed.has(value), `${field} has unknown state "${value}"`).toBe(true);
    }
  });

  it('the merged #1304 tasks are recorded as merged', () => {
    // 3A, 3B and Task 4 were all described as NOT STARTED after merging. That is the exact regression.
    for (const task of ['task-1304-1', 'task-1304-2', 'task-1304-3a', 'task-1304-3b', 'task-1304-4']) {
      expect(coordination[task], `${task} must be merged`).toBe('merged');
    }
    expect(coordination['task-1360-recovery-copy']).toBe('merged');
  });

  it('retention is off the critical path, and is NOT the stated release blocker', () => {
    expect(status['retention-campaign']).toBe('off-critical-path');
    expect(status['release-blocker']).not.toMatch(/retention/);
    expect(status['release-blocker']).toBe('production-journey-recovery');
  });

  it('records the STT chain actually executing, including the ORT requalification', () => {
    // int8/q8 are NOT rejected candidates; a board that omits why they failed invites someone to
    // record a runtime bug as a model verdict.
    expect(COORDINATION).toMatch(/onnxruntime-web/);
    expect(COORDINATION).toMatch(/28306|28326/);
    expect(COORDINATION).toMatch(/459/);
    expect(COORDINATION).toMatch(/600/);
    expect(COORDINATION).not.toMatch(/600-word/i);
  });

  it('every parallel MVP lane has a recorded state, so none silently idles', () => {
    for (const lane of ['lane-stage-b', 'lane-telemetry', 'lane-billing', 'lane-1258-journey']) {
      expect(coordination[lane], `${lane} has no recorded state`).toBeTruthy();
    }
  });

  it('every DATED evidence report outside the archive carries a historical banner', () => {
    // Dated reports are historical evidence and must NOT be rewritten to look current — a measurement
    // edited to match today's posture stops being evidence of anything. What they need instead is a
    // banner and a pointer, so a reader cannot mistake a June measurement for current truth. Eleven of
    // them had neither.
    const evidenceDir = path.join(DOCS, 'evidence');
    const dated: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isDirectory()) { walk(full); continue; }
        if (!entry.endsWith('.md')) continue;
        const body = fs.readFileSync(full, 'utf8');
        if (!/20(25|26)-\d\d-\d\d/.test(body)) continue;
        if (!/HISTORICAL/i.test(body)) dated.push(path.relative(DOCS, full));
      }
    };
    walk(evidenceDir);
    expect(dated, `dated evidence reports without a historical banner: ${dated.join(', ')}`).toEqual([]);
  });

  it('a fallback is defined by dependability, not by second-best WER', () => {
    // The judgement most likely to be lost between documents.
    expect(STATUS).toMatch(/fallback is not "second-lowest WER"|dependable across MORE devices/i);
  });
});
