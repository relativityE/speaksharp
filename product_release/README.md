**Status:** Authoritative (canonical portal)
**Owner:** Product Owner (relativityE)
**Last Reviewed:** 2026-09-15
**Last Verified:** 2026-12-08 (partial) — the tracked-file census and the 14-authority map were checked on main. As of 2026-09-15: the complete 142-file tree was inventoried; all 14 canonical authorities were reviewed; archived and dated evidence remained immutable.
**Applies To:** All SpeakSharp product/release documentation under `product_release/`
**Class:** Procedure (documentation portal)
**Authority:** Entry point, precedence model, and canonical-document map — the SSOT for *documentation structure and authority*.
**Not Authoritative For:** current release/deployment status (→ `RELEASE_STATUS.md`); PR/merge state (→ the PR description).
**Supersedes:** archived `content_list.md`; absorbs archived `PRECEDENCE.md` (§1).
**Evidence Sources:** the 14 canonical documents (§2) and the archived migration ledger.

<!-- pm-currentization:2026-09-15 -->
> [!IMPORTANT]
> **Portal currentized 15 Sep 2026.** The 14 root Markdown documents remain the only current authorities. The former [`BACKLOG.md`](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#historical-backlog) is retained for historical provenance; it must not be revived. **`ROADMAP.md` is the live backlog authority.**
>
> **Review census:** 142 files were inventoried: 14 canonical root files, 48 archived files, 66 evidence files, 5 historical `v4_work` files, and 9 `work_items` files. The 106 Markdown files were checked by authority class. Root authorities were currentized where facts or ownership changed; `archive/**`, dated/retained evidence, pinned SQL packets, images, JSON evidence, and the financial workbook remain point-in-time artifacts and were not rewritten. Non-root material is actionable only when an open owning issue explicitly adopts it.
<!-- /pm-currentization:2026-09-15 -->

# SpeakSharp Documentation Portal

**Historical tracked-file snapshot (8 December 2026, main):** 186 files, of which 128 are Markdown.
By area: 14 canonical root Markdown files, 56 `archive/` files (52 Markdown), 94 `evidence/` files
(48 Markdown), five historical `v4_work/` Markdown files, 13 `work_items/` files (nine Markdown),
and four JSON files in `release-records/`. These are inventory counts, not a freshness or cleanup verdict.
Any archive move from `v4_work/` or `work_items/` waits for an explicit Product Owner decision.

**Placement check (14 December 2026):** 124 Markdown files under
`product_release/`: 14 canonical root documents, 60 archive documents, 48 evidence
documents, and two work-item documents. The [archive crosswalk](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#current-homes-for-older-topics)
routes older topics to current guidance without rewriting historical evidence.
[Issue #2151](https://github.com/relativityE/speaksharp/issues/2151) separately
tracks the verification and approval required for physical archive removal.

**Reconciliation boundary.** September census figures below describe that dated
review. The current nonarchive inventory must be regenerated from the selected
source tree; old 82/92-file packets are not a current census. The
[protected-set and disposition contract](https://github.com/relativityE/speaksharp/pull/1674#issuecomment-6429303961)
retains exactly the 14 authorities below. Historical records remain evidence, not
new writer assignments. Retaining an index link alone does not complete the required
content/consumer review. Proposed removals and unresolved ownership decisions stay
approval-dependent; archives remain unchanged.

This is the entry point and authority map for SpeakSharp documentation. It defines the **precedence model** used to resolve conflicts and the **14 canonical documents**, which are the only active Markdown documents at the root of `product_release/`.

It replaces the archived [`content_list.md`](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#historical-precedence-and-contents) as the index and **absorbs archived [`PRECEDENCE.md`](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#historical-precedence-and-contents)** (its conflict-resolution rules live in §1 below). The completed source-by-source migration record is retained at [`archive/superseded-docs-2026-08-29/DOC_MIGRATION_LEDGER.md`](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#historical-migration-record).

> **Consolidation closed 2026-08-29.** Superseded contracts and runbooks were moved to `archive/superseded-docs-2026-08-29/`; dated proof that still matters was retained under `evidence/retained/`; the old top-level `docs/*.md` duplicates were removed because pinned copies already exist under `archive/legacy-docs/`. Exactly 14 active Markdown documents remain at this root. Historical source names in the “Consolidates” column below are provenance, not live links.

---

## 1. Precedence model (conflict resolution)

*(Absorbs `PRECEDENCE.md` in full — the hierarchy of truth, the canonical-release-artifact rule, and the enforcement protocol below are its durable content.)*

Documentation describes a product bound by promises. Precedence is therefore **not** "whatever the code does wins." A conflict between layers is a **release event**, not a silent pick.

### Hierarchy of truth (highest binding authority first)

| Level | Domain | Scope |
|---|---|---|
| **1** | **User Trust & Legal Promises** — the binding constraints | PRD + Billing + Privacy + Security promises (e.g. "Private STT audio never leaves the browser," "no silent switch to a paid/cloud engine," "billing fails closed") |
| **2** | **Runtime Truth** — observed behavior | Deployed code + DB schema + edge functions + env config |
| **3** | **Data Integrity Invariants** | ACID/atomicity/schema consistency |
| **4** | **Security Invariants** | RLS + JWT validation + CSRF + rate limiting |
| **5** | **Operational Survivability** | Availability + latency + error recovery |
| **6** | **Tests / CI Evidence** | E2E + unit + integration + static analysis |
| **7** | **Architecture Intent / Docs** | `ARCHITECTURE.md` + design docs |
| **8** | **Roadmap / Status / Triage** | Current status + backlog + triage |

### Durable rules (carried from `PRECEDENCE.md`)

- **Normative obligations bind.** If shipped behavior violates a Level-1 promise, the behavior is **wrong** — the promise does not bend to the code.
- **Runtime truth is observed, not exculpatory.** The system is what it *does* (Level 2), and Level-2 reality overrides stale prose (a doc that disagrees with code is **Drift**; code that violates intent is a **Vulnerability**). But **runtime truth never excuses violating a Level-1/3/4 obligation** — an obligation-vs-implementation conflict is a **release blocker requiring reconciliation** (fix the code, or change the promise through an explicit, owner-approved decision), never "the code is therefore correct."
- **Silent data corruption is categorically worse than an outage.** A feature that cannot guarantee data integrity MUST fail closed or be disabled, **even if that causes a service outage** (Level 3 > Level 5).
- **Never trade security for survivability.** A Security Invariant (Level 4) may **not** be bypassed to restore Survivability (Level 5). Establish runtime state (Level 2) before attempting recovery (Level 5); recovery must respect Data Integrity (Level 3).
- **Tests/CI are evidence, not truth.** Level-6 evidence sits **below** runtime truth and obligations; a green suite does not override a Level-1/2/3 reality.
- **Architecture drift is classified, not automatically a trust violation.** A Level-7 doc/code divergence is "launch polish" **unless** it cascades into Levels 1–4, in which case it inherits their severity.
- **Canonical release-artifact rule.** Current release status may be taken **only** from [`RELEASE_STATUS.md`](./RELEASE_STATUS.md) (SSOT). Older reports/audits are historical evidence; if they conflict with `RELEASE_STATUS.md`, current workflow results, or deployed runtime, the newer canonical source wins.

### Enforcement (Go/No-Go)

- Any violation of **Level 1 (User Trust)** or **Level 3 (Data Integrity)** is an **AUTOMATIC NO-GO**.
- Level-7 (Architecture Intent) violations are "polish" unless they cascade into Levels 1–4.

Below these layers sit **evidence** (dated proof; cite for rationale, never current status) and **archive/legacy** (historical, non-authoritative).

---

## 2. The 14 canonical documents (Product Owner-approved)

After migration, these — and only these — are the active canonical Markdown products at the root of `product_release/`:

| # | Canonical document | Owns (authority) | Primary class | Consolidates (interim sources) |
|---|---|---|---|---|
| 1 | **README.md** *(this file)* | Portal, precedence model, taxonomies, metadata schema | Procedure | `content_list.md`, `PRECEDENCE.md` |
| 2 | **PRODUCT_REQUIREMENTS.md** | User-visible guarantees, failure behavior, non-goals, feature contract | Product requirement | `PRD.operational.md`, `PRODUCT_FEATURES.operational.md`, historical `docs/PRD.md` |
| 3 | **ROADMAP.md** | Now / Next / Later / Declined — all unfinished & deferred work | Open gap / risk | `BACKLOG.md`, `ACTIVE_COORDINATION.md`, `ROADMAP.operational.md`, `RELEASE_CLOSEOUT_LEDGER.md`, historical `docs/ROADMAP.md` |
| 4 | **ARCHITECTURE.md** | Structural invariants, authoritative sources of truth, durable design decisions (ADRs), code map | Architecture invariant / ADR | `ARCHITECTURE.operational.md`, `CODEBASE_MAP.md`, historical `docs/ARCHITECTURE.md` |
| 5 | **STT.md** | STT baselines, contracts, accuracy/perf, STT-specific SLOs | Acceptance criterion / SLO | `STT_BASELINE_CONTRACTS.operational.md`, `PRIVATE_STT_ACCURACY_LEVERS.md`, `stt-perf-proof-protocol.md`, STT-specific SLOs from `SERVICE_LEVELS.operational.md` |
| 6 | **PROGRESS_AND_NEXT_ACTION.md** | Personal progress and next-action contract (comparable-session direction + one measurable action; legacy score retired) | Product requirement / decision | `SPEAKSHARP_SESSION_PROGRESS.operational.md`, scoring material in historical `docs/PRD.md` |
| 7 | **ENTITLEMENTS_AND_BILLING.md** | Trial and paid entitlements, per-recording safety cap, and billing activation rules (no accumulated usage quota) | Product requirement | entitlement/billing requirements from `PRD.operational.md`; requirements distilled from `ENTITLEMENT_PRO_LIMIT_EVIDENCE.md` (evidence stays evidence) |
| 8 | **QUALITY.md** | Quality-evidence taxonomy, general SLOs, engineering test protocol, RC test acceptance detail | Procedure / SLO | `SOFTWARE_QUALITY.operational.md`, `QUALITY_METRICS.md`, general `SERVICE_LEVELS.operational.md`, `RC_TEST_INVENTORY.md`, engineering parts of `INTERNAL_TEST_PROTOCOL.md` / `MANUAL_HARDWARE_VALIDATION.md` |
| 9 | **RELEASE_PROCESS.md** | Release-gate definitions, release workflow, recovery/rollback | Acceptance criterion / procedure | `RC_GATES.md`, `RELEASE_RECOVERY.md`, release-workflow material |
| 10 | **RELEASE_STATUS.md** | Current release/deployment posture (**SSOT**) | Runtime fact | `RELEASE_STATUS.md` (unchanged) |
| 11 | **OPERATIONS_AND_SECURITY.md** | Env/secrets/config, rotation, paid-ops hardening, ops-health, SCA exceptions, security | Procedure | `LAUNCH_ENV_CHECKLIST.md`, `ENV_INVENTORY.md`, `SECRET_ROTATION_RUNBOOK.md`, `PAID_OPS_HARDENING_RUNBOOK.md`, `OPS_HEALTH_DASHBOARD.md`, `SCA_EXCEPTIONS.md` |
| 12 | **TESTER_GUIDE.md** | Plain-language external tester-facing guide | Procedure | `SOFT_RELEASE_TESTER_INSTRUCTIONS.md` |
| 13 | **TESTER_OPERATIONS.md** | Internal tester administration, audit procedures, tester-ops protocols | Procedure | tester-ops parts of `INTERNAL_TEST_PROTOCOL.md`, tester-facing manual-hardware procedures |
| 14 | **EVIDENCE_INDEX.md** | Index of all dated evidence (launch/entitlement/STT/test) | Evidence (index) | indexes `evidence/`, `PUBLIC_LAUNCH_LEDGER.md`, `ENTITLEMENT_PRO_LIMIT_EVIDENCE.md` |

### Accountable-role map

Ownership is per-document by accountable role (Product Owner remains final approver on all). Technical verification is owned by the relevant engineering/quality/ops role, not blanket Product Owner:

| Role | Canonical documents |
|---|---|
| **Product Owner** | PRODUCT_REQUIREMENTS, ROADMAP, PROGRESS_AND_NEXT_ACTION, ENTITLEMENTS_AND_BILLING (product policy), TESTER_GUIDE |
| **Engineering** | ARCHITECTURE, STT (implementation contracts) |
| **Engineering / Quality** | QUALITY, RELEASE_PROCESS |
| **Operations / Security** | OPERATIONS_AND_SECURITY |
| **Product Operations / Quality** | TESTER_OPERATIONS, EVIDENCE_INDEX |
| **Product Owner (SSOT)** | RELEASE_STATUS, README |

**Retained by classification, NOT canonical (indexed by `EVIDENCE_INDEX.md` or kept in `archive/`):**
- **Evidence** (dated proof; cite for rationale): `evidence/**`, including permanent STT model/benchmark history under `evidence/stt/` and retained launch/security proof under `evidence/retained/`.
- **Superseded / historical**: `archive/**`, including the completed migration sources and pinned legacy docs.
- **Exploratory** (not release-path): `v4_work/**` — preserved historical source for the separately selected current model-evaluation queue; not shipped behavior or an automatic release gate.

`archive/**` is disposable after its remaining migration dependencies are removed. No STT model evaluation, benchmark protocol, raw result, or down-selection record may rely on it; those belong permanently under `evidence/stt/`.

---

## 3. Classification taxonomy

| Classification | Meaning | Canonical home |
|---|---|---|
| **Product requirement / decision** | A user-visible guarantee or product choice | PRODUCT_REQUIREMENTS / PROGRESS_AND_NEXT_ACTION / ENTITLEMENTS_AND_BILLING |
| **Runtime fact** | Current, changing state | RELEASE_STATUS |
| **Architecture invariant / ADR** | A structural rule or recorded design decision | ARCHITECTURE |
| **Acceptance criterion / SLO** | A measurable pass/fail threshold or service target | STT / QUALITY / RELEASE_PROCESS |
| **Procedure** | Repeatable operator/dev/tester steps | RELEASE_PROCESS / OPERATIONS_AND_SECURITY / TESTER_GUIDE / TESTER_OPERATIONS |
| **Evidence** | Dated proof of a past claim | EVIDENCE_INDEX → `evidence/**` |
| **Open gap / risk** | Unfinished or at-risk work | ROADMAP |
| **Superseded history** | Formerly-true, kept for provenance | `archive/**` |
| **Unverified hypothesis** | A claim not yet proven | ROADMAP (flagged) |

---

## 4. Disposition taxonomy

Two independent axes. Every ledger row carries **exactly one content disposition** *and* one source-file state — they are never combined into a single value.

**Content disposition** (what happens to the *content*):

| Disposition | Meaning |
|---|---|
| **EXTRACTED** | Durable content lifts into a canonical document (later PR). |
| **EVIDENCE_ONLY** | Kept as dated evidence; indexed, not promoted to a contract. |
| **OPEN_GAP** | Names unfinished work; routes to ROADMAP. |
| **NO_DURABLE_CONTENT** | Nothing worth carrying forward; archive/retire only. |

**Source-file state** (what happens to the *file* — this axis, not content disposition, carries the "superseded/archived" idea):

| State | Meaning |
|---|---|
| **ACTIVE** | Remains a canonical active file. |
| **RETAINED_EVIDENCE** | Kept under `evidence/`. |
| **ARCHIVE_AT_CLOSEOUT** | Moved to `archive/` after its durable content is proven-incorporated. |
| **ALREADY_ARCHIVED** | Already under `archive/`. |

A source with durable content that will be retired is therefore **content=EXTRACTED, file-state=ARCHIVE_AT_CLOSEOUT** — never "SUPERSEDED" as a content disposition. A single atomic claim that is *both* a durable requirement *and* an open gap is split into two rows (one EXTRACTED, one OPEN_GAP).

---

## 5. Metadata schema

Each canonical document carries this header:

```
**Status:** <Authoritative | Draft | ⚠️ STALE — UNDER REVISION>
**Owner:** <accountable role — see §2 role map>
**Last Reviewed:** <YYYY-MM-DD prose was last read by a human>
**Last Verified:** <YYYY-MM-DD the factual claims were last checked against current code/runtime/evidence>
**Applies To:** <scope: which product surface / release track>
**Class:** <classification from §3>
**Authority:** <what this doc is the SSOT for, one line>
**Not Authoritative For:** <what readers must NOT take from this doc — e.g. current status → RELEASE_STATUS.md>
**Supersedes:** <prior docs this replaces, if any>
**Evidence Sources:** <links to the code/tests/evidence backing the claims>
```

**`Last Reviewed` ≠ `Last Verified`.** Review means a human read the prose; **verification** means its factual claims were checked against current code, runtime, or dated evidence. A canonical doc may be recently reviewed yet unverified — the two dates make that explicit.

`RELEASE_STATUS.md` additionally carries the **Update rule** (only it receives changing status) and the **Evidence Freshness Contract**. Stale contracts are **banner-marked** (`⚠️ STALE — UNDER REVISION`), never silently trusted.

**Execution plans are not documents.** Per Product Owner decision, there is **no permanent `docs/proposals/` collection**. PR execution plans live in GitHub issues / PR descriptions; durable design decisions belong in `ARCHITECTURE.md`; superseded proposals go to `archive/`.

---

## 6. Archive & legacy docs

- [Pinned archive snapshot](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#historical-source-snapshot) — historical evidence and superseded release material. See the [archive crosswalk](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md).
- [`archive/legacy-docs/`](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#historical-source-snapshot) — **pinned, read-only** copies of the pre-consolidation `docs/*.md` sources at their exact source commit, each with a non-authoritative banner. Provenance:
  - `d31102a8/` — `ARCHITECTURE.md`, `PRD.md`, `ROADMAP.md`, `CHANGELOG.md`, `OUTLINE.md`.
  - `a21e1e52/` — `USER_GUIDE.md`, `research/pricing_analysis.md`.
  - `a247f62c/` — `Backend/edge-functions.md`.

---

## 7. Related records

- [`archive/superseded-docs-2026-08-29/DOC_MIGRATION_LEDGER.md`](./evidence/retained/MARKDOWN_ARCHIVE_INDEX.md#historical-migration-record) — completed historical source→target inventory; never current product authority.
- [`RELEASE_STATUS.md`](./RELEASE_STATUS.md) — current posture (SSOT).
- [`PRODUCT_REQUIREMENTS.md` §5 — C10 Honest Start and repeat-take readiness](./PRODUCT_REQUIREMENTS.md#c10--honest-start-and-repeat-take-readiness) — the start-up states for `Practice again?` and `Start recording`.

*This portal is navigational and structural. It records no changing release status; that lives only in `RELEASE_STATUS.md`.*

---

## Documentation reconciliation (#1367)

The dated [`DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md`](./evidence/retained/DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md) records the complete pre-consolidation Markdown audit — authority, class, staleness
exposure, correction status and canonical routing — and carries the claim-by-claim product-evaluation audit
against current code. The existing tests/config/documentationLedger.test.ts validates retained historical audit claims; it does not enumerate the present repository or reject every newly unclassified Markdown file. Current source completeness must be established by the exact-tree receiving inventory and consumer review, not inferred from that historical test passing.

It is a **procedure record, not a canonical document** — the canonical set above is unchanged. Its historical
GAP-1 is resolved: canonical #3 `ROADMAP.md` now exists. **All 14 canonical documents are present.**
