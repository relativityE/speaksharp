// LIVE-SPEC SELECTOR CONTRACT — static guard for proofs CI can never execute.
//
// WHY THIS EXISTS. Live proofs are `workflow_dispatch`-only: they need production, real credentials
// and a real browser, so no CI run ever executes them. That makes them uniquely vulnerable to silent
// rot — a renamed `data-testid` breaks them and nothing notices until someone dispatches the proof.
//
// That is not hypothetical. Commit 043c980b (#1149 N2.3) renamed the practice cards `quick` ->
// `freeform` and `guided` -> `objective` in the app but did not update tests/live. The #1089 exact-SHA
// production proof was therefore unable to run from that day onward, and nobody knew. The #1306
// three-session proof inherited the same stale selector by being modelled on it, and its first
// production dispatch failed 28.7s in — AFTER creating a real run-owned account — on a defect that was
// fully detectable statically, for free, before any production write.
//
// CI cannot run these specs. It CAN prove their selectors still resolve, which is what this does.
//
// NIGHTLY AUDIT DEC 24 (wall anchors). The J1.e / J2 payment-wall reader asked for `history-root`, `progress-root`,
// `download-pdf-button` and `export-button` through a one-line wrapper (`visible(page, 'history-root')` around
// `page.getByTestId(id)`). No component renders any of them, so "History / Progress / PDF / export not shown" passed on
// every page, and this guard never saw them: it read only `getByTestId('x')` and `data-testid="x"` literals. The scan now
// follows every way an id reaches a selector in tests/live, tests/billing/user-journey and tests/helpers: those literals in
// either quote, prefix selectors (`[data-testid^="x"]`, getByTestId(`x${...}`)), TEST_IDS keys, named string constants and
// objects of them (also exported from a helper to a spec), and function parameters that reach getByTestId or a `[data-testid="${p}"]`
// selector, directly or through another such function, bound to the nearest definition of that name.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Selectors that are KNOWN to no longer exist and are awaiting a product-contract decision rather
 * than a mechanical rename. Each entry must name why. This list is self-expiring: a second test fails
 * if an entry starts resolving again, so a fixed selector cannot linger here and quietly weaken the
 * guard.
 */
const KNOWN_STALE = {
  'guided-unavailable-notice':
    'report-page-context §C (#1018 Issue-Report proof) asserts a "guided rehearsal unavailable" flow '
    + 'that no longer exists: the objective card now renders WITHOUT the soon badge and starts a session. '
    + 'Superseded PRODUCT contract needing a #1018 decision, not a rename.',

  // ---- #1184 removed the STT mode selector from the product (commit edb31d3c, "Private-only STT —
  // resolution defanged + selector removed"). The testId CONSTANTS survive; nothing renders them. ----
  'stt-mode-select':
    'Removed from the product by #1184 (Private-only STT). benchmark-utils no longer BLOCKS on it — it '
    + 'verifies the resolved runtime mode instead — but driver-dependent/private-stt still references it '
    + 'and needs its own Private-only reconciliation. Post-MVP; does not block the #1306 proof.',
  'stt-mode-private':
    'Same #1184 selector removal; referenced only by driver-dependent/private-stt. Post-MVP.',
  'private-first-run-note':
    'Not rendered, but every use is TOLERANT (isVisible().catch(() => false) and a diagnostic '
    + 'querySelector), so it cannot block a run. Dead reference to clean up post-MVP.',

  // ---- Referenced by live proofs outside the #1306 path; each needs its own owner. ----
  'session-start-stop-button':
    'RENDERED BY NOTHING, on any viewport. #1222/#1231 SPLIT the combined toggle into MicCard '
    + '(mic-download / mic-retry / mic-start) and RecorderBar (recorder-stop); MobileActionBar renders '
    + 'the SUFFIXED `-mobile` id only. The #1306 proof path has been fully corrected to the real '
    + 'desktop controls and is covered by EXECUTED helper tests (benchmarkHarnessControls) plus '
    + 'rendered-component tests (MicCard/RecorderBar). The ~14 OTHER live specs still using it are '
    + 'separately owned and each needs its own journey correction — tracked, not fixed here.',

  'take-over-recording': 'account-wide-recording-mutex proof; selector not rendered. Post-MVP.',
  'account-lease-take-over': 'account-wide-recording-mutex proof; selector not rendered. Post-MVP.',
  'lease-take-over': 'account-wide-recording-mutex proof; selector not rendered. Post-MVP.',

  // ---- Nightly audit Dec 24 (wall anchors): ids that are absent ON PURPOSE. Each read below must stay a NEGATIVE read
  // (absent = healthy, present = the old bug back), never evidence that something is shown. ----
  'review-try-next':
    'Removed by #2300 (one next step on the review, PO 2026-12-23 #40). Every read is an absence read: an AI step that '
    + 'must not show (rwtShownNext.ts:145, rwtCoachingCollector.ts:338/:619, rwtInterruptedTakeClaims.ts:123/:148, '
    + 'rwtFocusCoachingIntegrity.ts:95) or coaching words proved absent (rwtJourney.ts:2893 coachingWordsAbsent).',
  'goal-tick':
    'Removed by the finding 49 fix (GoalsSection.tsx, v5). rwtProgressPageChecks.ts:182 reads it so that a marker coming '
    + 'back unexplained FAILs tick_unexplained (:217); absent is the fixed state.',
  'goal-tick-label':
    'Same finding 49 negative read as goal-tick (rwtProgressPageChecks.ts:183): only explains a tick that should not exist.',
  // ---- Drafts series v6b2 (M5, M6, M12): retired by Elon's v6b2; each read is an absence read (present = the old bug back). ----
  'clarity-vs-last-session':
    "Removed by v6b2 (ClarityVsLastSessionCard.tsx deleted; SessionOverhaulView's Open Mic rail is the tracked-filler card alone). "
    + 'rwtOpenMicProgressCard.ts reads it only so a returning legacy clarity card FAILs clarity_score_shown / promise_not_kept.',
  'repeat-clarity-comparison':
    "Removed by v6b2 (RepeatOriginSection.tsx shows measured pace, fillers and pauses only). rwtRepeatOrigin.ts reads it "
    + '(REPEAT_SIGNAL_TESTIDS.retiredClarity) only so a returning clarity block FAILs clarity_shown_as_progress.',
  'after-add-fillers':
    "Removed by v6b2 (SessionAfterState.tsx's fallback footer is after-stats alone). rwtFocusAddFillers.ts watches for it only "
    + 'so a returning dead "Add your filler words" FAILs control_does_nothing; absent is the fixed state.',
  // ---- Ids on Stripe's own hosted pages (billing.stripe.com / checkout.stripe.com), never rendered by frontend/src. ----
  'content-section':
    "Stripe's billing portal card (restoreAccess.ts:617/:626/:780, read on https://billing.stripe.com only). Third-party markup.",
  'payment-form-submit-button':
    "Stripe's hosted Checkout Subscribe button (contract.ts:225 HOSTED_SELECTORS.submit, read from Stripe's own markup). Third-party markup.",
  // ---- Never present by design. ----
  'teardown-timeout-proof-never-present':
    'journey.billing.spec.ts:1450 clicks it with no timeout so the Stripe teardown fixture proves its own time budget '
    + '(teardownBudget.ts); it must never resolve.',
};

const ID = '[a-zA-Z0-9_-]+';
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry) && !/\.test\./.test(entry)) acc.push(full);
  }
  return acc;
}
/** The scanned test sources, comments blanked (a selector in a comment selects nothing). */
const testSources = (dirs) => new Map(dirs.flatMap((d) => walk(d)).map((f) => [f, stripComments(readFileSync(f, 'utf8'))]));

/** The argument list of a call or definition whose `(` is at `open`: top-level comma split, or null when unbalanced. */
function argsAt(text, open) {
  let depth = 0, start = open + 1, quote = null; const args = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') { i++; continue; } if (c === quote) quote = null; continue; }
    if (c === '\'' || c === '"' || c === '`') { quote = c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) { args.push(text.slice(start, i).trim()); return { args, end: i }; } }
    else if (c === ',' && depth === 1) { args.push(text.slice(start, i).trim()); start = i + 1; }
  }
  return null;
}

/** The body of a definition whose header ends at `from`: a braced block, or an arrow's expression up to its statement end. */
function bodyFrom(text, from) {
  const rest = text.slice(from);
  const lead = rest.match(/^\s*(?::[^={]*?)?\s*(=>)?\s*/);
  const at = from + (lead ? lead[0].length : 0);
  if (text[at] === '{') { const b = argsAt(text, at); return b ? text.slice(at, b.end + 1) : text.slice(at, at + 2000); }
  const stop = text.slice(at).search(/;\s*\n|\n\s*\n|\n(?:export |const |let |function |async function )/);
  return text.slice(at, stop < 0 ? at + 2000 : at + stop);
}

/** A literal argument as a selector use: 'x' / "x" / `x` exact, `x${...}` a prefix. */
function literalUse(arg) {
  let m = arg.match(new RegExp(`^(['"\`])(${ID})\\1$`));
  if (m) return { kind: 'exact', tid: m[2] };
  m = arg.match(new RegExp(`^\`(${ID})\\$\\{`));
  if (m) return { kind: 'prefix', tid: m[1] };
  return null;
}

/**
 * Every test id the scanned test sources use as a selector, with where. Beyond the plain literal forms, it follows the
 * indirections that hid the payment-wall fault (`visible(page, 'history-root')` behind `page.getByTestId(id)`): a
 * function parameter that reaches getByTestId or a `[data-testid="${p}"]` selector, directly or through another such
 * function; a named string constant or an object of them; and TEST_IDS keys.
 */
function liveSelectorUses(sources, constants) {
  const uses = new Map();
  const add = (use, file, text, index) => {
    if (!use || !use.tid) return;
    const key = `${use.kind}:${use.tid}`;
    if (!uses.has(key)) uses.set(key, { ...use, where: new Set() });
    uses.get(key).where.add(`${file}:${lineOf(text, index)}`);
  };
  // Named string constants and objects of them, by name, across the scanned files (helpers export them to specs).
  const named = new Map();
  for (const [, text] of sources) {
    for (const m of text.matchAll(new RegExp(`\\b(?:const|let)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(['"])(${ID})\\2\\s*(?:as const)?\\s*[;,\\n]`, 'g'))) {
      if (!named.has(m[1])) named.set(m[1], new Map());
      named.get(m[1]).set('', m[3]);
    }
    for (const m of text.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:Object\.freeze\()?\{/g)) {
      const open = m.index + m[0].length - 1;
      const block = argsAt(text, open);
      if (!block) continue;
      const entries = new Map();
      for (const p of text.slice(open + 1, block.end).matchAll(new RegExp(`(?:^|[,{\\n])\\s*(['"]?)([\\w-]+)\\1\\s*:\\s*(['"])(${ID})\\3`, 'g'))) entries.set(p[2], p[4]);
      if (entries.size > 0) named.set(m[1], new Map([...(named.get(m[1]) ?? []), ...entries]));
    }
  }
  const fromName = (expr) => {
    const m = expr.match(/^([A-Za-z_$][\w$]*)(?:\.([\w$]+)|\[['"]([\w-]+)['"]\]|(\[.*\]))?$/);
    if (!m) return [];
    if (m[1] === 'TEST_IDS' && m[2]) return constants?.[m[2]] ? [{ kind: 'exact', tid: constants[m[2]] }] : [{ kind: 'exact', tid: `TEST_IDS.${m[2]} (no such key)` }];
    const obj = named.get(m[1]);
    if (!obj) return [];
    const key = m[2] ?? m[3];
    if (key !== undefined) return obj.has(key) ? [{ kind: 'exact', tid: obj.get(key) }] : [];
    if (m[4]) return [...obj.values()].map((tid) => ({ kind: 'exact', tid }));
    return obj.has('') ? [{ kind: 'exact', tid: obj.get('') }] : [];
  };
  // The selector sinks: getByTestId(<arg>) and a data-testid attribute selector, with what they hold.
  const sinks = (text) => {
    const out = [];
    for (const m of text.matchAll(/getByTestId\s*\(/g)) {
      const a = argsAt(text, m.index + m[0].length - 1);
      if (a && a.args[0]) out.push({ expr: a.args[0], index: m.index, op: '=' });
    }
    for (const m of text.matchAll(/data-testid([\^*$]?)=\s*(?:(['"])((?:(?!\2).)*?)\2|([\w-]+))\s*(?:i\s*)?\]/g)) {
      out.push({ expr: m[3] ?? m[4], index: m.index, op: m[1] || '=', attr: true });
    }
    return out;
  };
  const sinkUses = (s) => {
    const op = s.op;
    if (op === '*' || op === '$') return []; // contains / suffix: no anchor to check
    if (s.attr) {
      // Inside a selector string: a plain id, `${NAME}`, or `head${...}`.
      let m = s.expr.match(new RegExp(`^(${ID})$`));
      if (m) return [{ kind: op === '^' ? 'prefix' : 'exact', tid: m[1] }];
      m = s.expr.match(/^\$\{\s*([^}]+?)\s*\}$/);
      if (m) return fromName(m[1]).map((u) => (op === '^' ? { kind: 'prefix', tid: u.tid } : u));
      m = s.expr.match(new RegExp(`^(${ID})\\$\\{`));
      if (m) return [{ kind: 'prefix', tid: m[1] }];
      return [];
    }
    const lit = literalUse(s.expr);
    if (lit) return [lit];
    return fromName(s.expr);
  };
  // Functions whose parameter reaches a sink, as name -> parameter positions, to a fixpoint (wrapper of a wrapper).
  const wrappers = new Map();
  const defs = [];
  for (const [file, text] of sources) {
    const defRe = /(?:\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(|\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+?)?=\s*(?:async\s*)?\(|^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\((?=[^)]*\)\s*(?::[^{]+)?\{))/gm;
    for (const m of text.matchAll(defRe)) {
      const name = m[1] ?? m[2] ?? m[3];
      if (['if', 'for', 'while', 'switch', 'catch', 'return'].includes(name)) continue;
      const a = argsAt(text, m.index + m[0].length - 1);
      if (!a) continue;
      const params = a.args.map((p) => (p.match(/^(?:\.\.\.)?([A-Za-z_$][\w$]*)/) ?? [])[1] ?? null);
      if (m[2] && !/^\s*(?::[^=;{]*?)?\s*=>/.test(text.slice(a.end + 1, a.end + 300))) continue;
      defs.push({ file, name, params, index: m.index, body: bodyFrom(text, a.end + 1) });
    }
  }
  // The definition a call at `at` in `file` binds to: the nearest one of that name before it in the file, else the first
  // after it (hoisting), else an imported one from another scanned file. Its id positions, or null when it is no wrapper.
  const wrapperAt = (file, name, at) => {
    const local = defs.filter((d) => d.file === file && d.name === name);
    let d = local.filter((x) => x.index < at).pop() ?? local[0];
    if (!d) {
      const text = sources.get(file);
      if (!new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from`).test(text)) return null;
      const exported = defs.filter((x) => x.name === name && x.file !== file && wrappers.has(`${x.file}#${x.name}#${x.index}`));
      d = exported[0];
      if (!d) return null;
    }
    return wrappers.get(`${d.file}#${d.name}#${d.index}`) ?? null;
  };
  const paramReachesSink = (body, p) => {
    if (new RegExp(`getByTestId\\s*\\(\\s*${p}\\s*[),]`).test(body)) return true;
    if (new RegExp(`data-testid[\\^]?=\\s*(['"])\\$\\{\\s*${p}\\s*\\}\\1`).test(body)) return true;
    return false;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const d of defs) {
      d.params.forEach((p, i) => {
        if (!p || p === 'page' || p === 'locator') return;
        const key = `${d.file}#${d.name}#${d.index}`;
        const known = wrappers.get(key) ?? new Set();
        if (known.has(i)) return;
        let reaches = paramReachesSink(d.body, p);
        if (!reaches) {
          for (const m of d.body.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*\(/g)) {
            const idxs = wrapperAt(d.file, m[1], d.index);
            if (!idxs) continue;
            const a = argsAt(d.body, m.index + m[0].length - 1);
            if (a && [...idxs].some((j) => a.args[j] === p)) reaches = true;
          }
        }
        if (reaches) { known.add(i); wrappers.set(key, known); changed = true; }
      });
    }
  }
  for (const [file, text] of sources) {
    for (const s of sinks(text)) for (const u of sinkUses(s)) add(u, file, text, s.index);
    // Calls of a wrapper with a literal or a named constant where its id parameter sits. A wrapper defined in this
    // file wins; an exported one from another file counts only when this file imports that name.
    for (const m of text.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const before = text.slice(Math.max(0, m.index - 20), m.index);
      if (/function\s+$|(?:const|let)\s+$/.test(before)) continue;
      const idxs = wrapperAt(file, m[1], m.index);
      if (!idxs) continue;
      const a = argsAt(text, m.index + m[0].length - 1);
      if (!a) continue;
      for (const j of idxs) {
        const arg = a.args[j];
        if (!arg) continue;
        for (const u of [literalUse(arg), ...fromName(arg)].filter(Boolean)) add(u, file, text, m.index);
      }
    }
  }
  return uses;
}

function readRendered(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) { if (entry !== '__tests__') readRendered(full, acc); }
    else if (entry.endsWith('.tsx') && !entry.includes('.test.')) acc.push(stripComments(readFileSync(full, 'utf8')));
  }
  return acc;
}
const RENDERED = [...readRendered('frontend/src'), stripComments(readFileSync('frontend/src/config/navSections.ts', 'utf8'))].join('\n');
const CONSTANTS_SOURCE = readFileSync('frontend/src/constants/testIds.ts', 'utf8');
const CONSTANTS = Object.fromEntries([...CONSTANTS_SOURCE.matchAll(/([A-Z0-9_]+):\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
/** Ids a component composes: a template in a test-id attribute or prop, TEST_IDS keys substituted; the rest of a ${} is unknown. */
function composedIds(source = RENDERED, constants = CONSTANTS) {
  const out = [];
  for (const m of source.matchAll(/(?:data-testid|[tT]est[iI]d\w*)\s*[=:]\s*\{?\s*`([^`]*)`/g)) {
    const resolved = m[1].replace(/\$\{\s*TEST_IDS\.([A-Z0-9_]+)\s*\}/g, (_, k) => constants[k] ?? '\u0000');
    if (resolved.includes('\u0000')) continue;
    const at = resolved.indexOf('${');
    out.push(at < 0 ? { full: resolved } : { head: resolved.slice(0, at) });
  }
  return out;
}
/**
 * Is this use RENDERED by a component, or does it only survive as a constant? (`stt-mode-select` is the cautionary case:
 * #1184 removed the selector, the constant stayed, and a substring check passed.) An exact id needs a quoted literal in a
 * component, a composed id it fits (a template in a test-id attribute or prop, TEST_IDS keys substituted, with a non-empty
 * literal head: `${CONST}-mobile` renders the SUFFIXED id only), or a constant whose NAME a component uses bare. A prefix
 * use (`[data-testid^="x"]`, getByTestId(`x${...}`)) needs a rendered literal or composed id starting with it.
 */
function isRendered(use, source = RENDERED, constants = CONSTANTS, composed = composedIds(source, constants)) {
  const { tid, kind } = use;
  const esc = tid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (kind === 'prefix') {
    if (new RegExp(`['"]${esc}[\\w-]*['"]`).test(source)) return true;
    return composed.some((c) => (c.full ?? '').startsWith(tid) || (c.head && c.head.length > 0 && (c.head.startsWith(tid) || tid.startsWith(c.head))));
  }
  if (source.includes(`"${tid}"`) || source.includes(`'${tid}'`)) return true;
  if (composed.some((c) => c.full === tid || (c.head && c.head.length > 0 && tid.startsWith(c.head) && tid.length > c.head.length))) return true;
  const key = Object.keys(constants).find((k) => constants[k] === tid);
  if (!key) return false;
  const refs = source.match(new RegExp(`\\b${key}\\b`, 'g')) ?? [];
  const suffixedOnly = source.match(new RegExp('`[^`]*\\$\\{[^}]*\\b' + key + '\\b[^}]*\\}[^`]+`', 'g')) ?? [];
  return refs.length > suffixedOnly.length;
}

const SCANNED = ['tests/live', 'tests/billing/user-journey', 'tests/helpers'];

describe('live-spec selector contract', () => {
  const selectors = liveSelectorUses(testSources(SCANNED), CONSTANTS);
  const unresolved = () => [...selectors.values()].filter((u) => !(u.tid in KNOWN_STALE) && !isRendered(u));

  it('finds selectors to check at all (the scan must not be vacuous)', () => {
    expect(selectors.size).toBeGreaterThan(150);
  });

  it('every testid a live proof clicks, asserts or reads still exists in frontend/src', () => {
    // A non-empty array here means a dispatch WOULD fail against production, or a "not shown" read passes on any page.
    // The diff names each offending selector and every file:line that uses it.
    expect(unresolved().map((u) => `${u.kind} ${u.tid} (used by ${[...u.where].sort().join(', ')})`)).toEqual([]);
  });

  it('the known-stale quarantine self-expires — a resolving entry must be removed', () => {
    // Uses the SAME predicate as the main check (exact use).
    const resurrected = Object.keys(KNOWN_STALE).filter((tid) => isRendered({ kind: 'exact', tid }));
    expect(resurrected).toEqual([]);
  });

  it('every known-stale entry carries a reason, and is still used somewhere (no dead exemptions)', () => {
    const used = new Set([...selectors.values()].map((u) => u.tid));
    for (const [tid, reason] of Object.entries(KNOWN_STALE)) {
      expect(typeof reason === 'string' && reason.length > 40, `${tid} needs a real justification`).toBe(true);
      expect(used.has(tid), `${tid} is no longer used by any scanned file; delete its entry`).toBe(true);
    }
  });
});

describe('live-spec selector contract — the scan follows every way a test id reaches a selector', () => {
  const scan = (files) => [...liveSelectorUses(new Map(Object.entries(files).map(([f, t]) => [f, stripComments(t)])), CONSTANTS).values()]
    .map((u) => `${u.kind} ${u.tid}`).sort();

  it('the payment-wall fault: an id passed to a wrapper around getByTestId (paymentWallRead.ts before Dec 24)', () => {
    const before = [
      "const visible = async (page: Page, id: string) => page.getByTestId(id).first().isVisible();",
      "export async function readWall(page: Page) {",
      "    const wall = page.getByTestId('trial-payment-wall');",
      "    return {",
      "        historyVisible: await visible(page, 'history-root'),",
      "        progressVisible: await visible(page, 'progress-root'),",
      "        pdfVisible: await visible(page, 'download-pdf-button'),",
      "        exportVisible: await visible(page, 'export-button'),",
      "        recordStartEnabled: await page.getByTestId('mic-start').isVisible(),",
      "    };",
      "}",
    ].join('\n');
    const uses = scan({ 'a.ts': before });
    expect(uses).toEqual(['exact download-pdf-button', 'exact export-button', 'exact history-root', 'exact mic-start', 'exact progress-root', 'exact trial-payment-wall']);
    expect(uses.filter((u) => !isRendered({ kind: u.split(' ')[0], tid: u.split(' ')[1] }))).toEqual(
      ['exact download-pdf-button', 'exact export-button', 'exact history-root', 'exact progress-root']);
  });

  it('a wrapper of a wrapper, a selector-string wrapper, and a wrapper imported from another file', () => {
    expect(scan({
      'h.ts': [
        'export const shownCount = (page, tid) => page.locator(`[data-testid="${tid}"]`).count();',
        'export function readOne(page, label, id) {\n  return shownCount(page, id);\n}',
      ].join('\n'),
      's.ts': "import { readOne } from './h';\nawait readOne(page, 'x', 'wrapped-twice');",
    })).toEqual(['exact wrapped-twice']);
  });

  it('a named constant, an object of them (by key and by index), TEST_IDS, and the attribute forms', () => {
    expect(scan({
      'c.ts': [
        "const STOP = 'recorder-stop';",
        "export const IDS = Object.freeze({ ready: 'mic-start', 'download-required': 'mic-download' });",
        'page.getByTestId(STOP); page.getByTestId(IDS.ready); page.getByTestId(IDS[status]);',
        'page.getByTestId(TEST_IDS.APP_MAIN); page.getByTestId(TEST_IDS.NOT_A_KEY);',
        "page.locator('[data-testid^=\"session-history-item-\"]'); page.locator(`[data-testid=\"${STOP}\"]`);",
        "page.getByTestId(`focus-point-${i}`); page.getByTestId(\"double-quoted\"); page.locator('[data-testid*=\"any\"]');",
        "// page.getByTestId('in-a-comment')",
      ].join('\n'),
    })).toEqual(['exact TEST_IDS.NOT_A_KEY (no such key)', 'exact app-main', 'exact double-quoted', 'exact mic-download', 'exact mic-start',
      'exact recorder-stop', 'prefix focus-point-', 'prefix session-history-item-']);
  });

  it('a same-named local function that never reaches a selector is not a wrapper (scope by nearest definition)', () => {
    expect(scan({
      'n.ts': [
        'function text(page, id) { return page.getByTestId(id).innerText(); }',
        "await text(page, 'shown-text');",
        'export function row(identity) {',
        "  const text = (k) => identity[k];",
        "  return { engine: text('engine'), backend: text('backend') };",
        '}',
      ].join('\n'),
    })).toEqual(['exact shown-text']);
  });

  it('rendering: prefix and composed ids resolve only against a real head; the bare id of a suffixed constant does not', () => {
    expect(isRendered({ kind: 'prefix', tid: 'download-pdf-btn-' })).toBe(true);
    expect(isRendered({ kind: 'exact', tid: 'download-pdf-btn-1f0c2e5a' })).toBe(true);
    expect(isRendered({ kind: 'exact', tid: 'session-start-stop-button-mobile' })).toBe(true);
    expect(isRendered({ kind: 'exact', tid: 'session-start-stop-button' })).toBe(false);
    expect(isRendered({ kind: 'exact', tid: 'session-history-list' })).toBe(true);
    expect(isRendered({ kind: 'prefix', tid: 'history-root' })).toBe(false);
    expect(isRendered({ kind: 'exact', tid: 'history-root' })).toBe(false);
  });
});
