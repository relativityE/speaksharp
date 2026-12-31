**Status:** Authoritative (SSOT for quality evidence taxonomy, engineering test protocol, general SLOs, and the RC test inventory)
**Owner:** Engineering / Quality (relativityE)
**Last Reviewed:** 2026-12-29 (source reconciliation; independent review pending)
**Last Verified:** 2026-12-29 (bounded source reconciliation at `7ac19e0c`; deployed status and actual evidence remain in RELEASE_STATUS.md).
**Applies To:** The SpeakSharp beta platform — how software quality is measured, what evidence closes it, and which tests count for a controlled tester release.
**Class:** Procedure / SLO.
**Authority:** The source for the evidence chain, quality evidence sources & targets, general (non-STT) service-level objectives, the RC test inventory and gate map, engineering acceptance criteria, the manual hardware-validation protocol, and interpretation/closure rules.
**Not Authoritative For:** current release/go-no-go posture, run IDs & SHAs (→ `RELEASE_STATUS.md`); the gate *definitions* and release workflow (→ `RELEASE_PROCESS.md`); STT-specific baselines, accuracy, latency & STT SLOs (→ `STT.md`); env/secrets/security controls (→ `OPERATIONS_AND_SECURITY.md`); tester-facing copy (→ `TESTER_GUIDE.md`); internal tester administration & run logs (→ `TESTER_OPERATIONS.md`); dated proof artifacts (→ `EVIDENCE_INDEX.md`); tier/entitlement mechanics (→ `ENTITLEMENTS_AND_BILLING.md`).
**Supersedes:** `SOFTWARE_QUALITY.operational.md`, `QUALITY_METRICS.md`, the general (non-STT) content of `SERVICE_LEVELS.operational.md`, and `RC_TEST_INVENTORY.md` (interim sources; archived at documentation closeout per `DOC_MIGRATION_LEDGER.md`).
**Evidence Sources:** `DOC_MIGRATION_LEDGER.md` §3.E extraction mapping; the CI workflows and `frontend/`/`backend/`/`tests/` paths cited inline; CI-generated evidence under `product_release/evidence/` (indexed by `EVIDENCE_INDEX.md`).

## Current qualification model — 29 December 2026 (source)

CI uses one full engineering lane for core PRs, including documentation; the two unused partial draft jobs are retired. Exact prior successful engineering receipts may be reused for an unchanged reopened PR only when head, base and integration tree are proven identical, or carried to main right after an ordinary squash merge under the rule in section 7; the current exact-head reviews and protected gate remain mandatory. A cancelled CI run initiates no review qualification. The isolated J1.d/J1.e/J1.f disposable smoke is manually dispatchable and has its own exact execution and destruction receipt; it is not a hosted nightly or automatic CI pass. Ordinary CI records affected, recognized manual smoke checks as **NOT RUN (MANUAL)** rather than awarding execution credit, and still requires every other applicable automated check. The main-only hosted origin readback is retained.

The qualifying automated regression is one **unattended 23-leg nightly**, not a 24-leg historical ledger or a nine-row rollup masquerading as individual results. All selected required legs must actually execute and pass, cleanup must be verified, and total elapsed time must be under 60 minutes. No human click, manual screenshot, quality vote or per-leg approval inside the run; launch authority is separate. J2 and J9.a use isolated Stripe TEST snapshots with the same updated CLI and $10 contract. Paid-account deletion is a standalone pre-release TEST proof, not a 24th leg. No LIVE charge in regression.

J1/J3 functional coaching PASS requires the proper bound response, not a human satisfaction score. Content-free fixed quality observations (unsupported claim, duplicate advice, conflicting signal, missing open point, unable to judge) are advisory follow-up; a wrong take or absent required result is not a pass. Human evaluation of wording, acoustic fillers and focus accuracy remains separate, after the exact candidate qualifies. Correct live green after the 10s observation target is timing information; a point not green before Stop, early/wrong green, credit for partial/unspoken points or missing required evidence fails. No exception or manufactured pass.

Proof layers: exact-head CI and protected review; isolated TEST commercial behavior; verified publication and actual deployed identity/effective configuration; exact full nightly; then focused human acceptance and explicit pilot decision. A test-only correction may reuse unaffected verified behavior with documented identical relevant inputs, never relabel the old run or bypass a required exact-identity gate. No unapproved retries, live probes, quotas or additional regressions. #2326 and #2328 retired unused tooling and evidence; Knip and source-contract checks enforce live consumer coverage. See [release status](./RELEASE_STATUS.md) for the latest evidence; the historical 23/23 on earlier served source is not current-candidate acceptance.



**Model evaluation and current release boundaries.** Private v2 may complete MVP. Model evaluation and fallback work require a separate current selection and acknowledged file ownership. Preserved #1567/#1568 source and unresolved model obligations remain provenance, not an active writer assignment or a prerequisite for v2 MVP acceptance. Evaluation is not promotion: v4 and any fallback configuration require comparable real evidence and explicit Product Owner selection. One producer remains locked for a take; full useful Open Mic/Focus and applicable device acceptance remain required for the selected customer configuration. This document grants no model acquisition, live execution or activation authority. A fallback is not "second-lowest WER"; it must be dependable across more devices and fail differently from the primary.

# SpeakSharp Quality (v1)

Canonical statement of how SpeakSharp measures software quality: the evidence chain that turns tests into release confidence, the sources and targets of that evidence, the general service-level objectives, the release-candidate (RC) test inventory and gate map, the engineering acceptance criteria and manual hardware-validation protocol, and the rules for interpreting and closing evidence.

This is a **documentation** artifact. It defines how quality is judged; it does not change any application code, test, CI workflow, threshold, or product behavior. It is a *stable interpretation* document, not a dynamic metrics dump — current run artifacts and pass/fail posture live in CI artifacts and in `RELEASE_STATUS.md`.

**Precedence reminder (from `README.md` §1).** Tests and CI are **Level-6 evidence** — they sit *below* runtime truth (L2) and the Level-1/3/4 obligations. A green suite never overrides a user-trust, data-integrity, or security reality; a high quality score never overrides a red or stale release gate.

---

## 1. Scope & boundaries

This document owns the **quality-evidence taxonomy**, the **general SLOs**, the **engineering test protocol / RC test inventory**, and **interpretation & closure rules**. It deliberately routes:

- Gate *definitions*, the release workflow, freshness rules, and recovery → `RELEASE_PROCESS.md` (this doc references gates but does not define them).
- STT accuracy/latency baselines and STT-specific SLOs → `STT.md`.
- Environment variables, secrets, and security controls → `OPERATIONS_AND_SECURITY.md`.
- Open coverage gaps and waste candidates → `ROADMAP.md`.
- Dated proof artifacts (quality digests, hardware logs) → `EVIDENCE_INDEX.md`.

---

## 2. Evidence chain

Quality evidence flows one direction; each layer is subordinate to the one above it:

```text
tests produce facts
scripts summarize facts
workflows run them authoritatively
artifacts preserve evidence
docs interpret the evidence
```

**GitHub Actions is authoritative for release evidence** because it provides controlled runners, repository secrets, stable run IDs, and uploaded artifacts. Local runs are useful for debugging and fast feedback, but local-only output does not close release evidence unless a release document explicitly says so.

The ordinary four-shard E2E lane runs the cross-page progress specification, including its responsive and accessibility assertions. Its existing UX artifact uploader includes the five surfaces across three viewports. The former standalone U3 jobs repeated these same assertions and are retired; the artifact represents the tested integration candidate, not a separately asserted bare PR head.

---

## 3. Quality evidence sources

| Evidence type | Source | Current use |
|---|---|---|
| Unit correctness | Vitest unit/component tests inside CI | Required baseline correctness. |
| Browser flow correctness | Playwright E2E tests inside CI | Required baseline UX/runtime correctness. |
| Live deployed behavior | Live Playwright workflows | Release-time evidence for deployed boundaries. |
| Production smoke | Production smoke workflow (`canary.yml`) | Required quick proof after `main` deploys. |
| Backend stress | `test:stress:backend` | Advisory unless backend durability is a release risk. |
| Browser endurance | `test:endurance:browser` | Advisory unless browser stability is a release risk. |
| API stack health | Ops-health workflow and hosted ops status view | Operational go/no-go snapshot (see `OPERATIONS_AND_SECURITY.md`). |
| Security/dependency posture | Edge tests, SAST, SCA, audit gates | Release-gate evidence where explicitly named (see `RELEASE_PROCESS.md`). |
| Software quality | Coverage, Lighthouse, bundle metrics, flaky count | Advisory quality and risk-trend evidence. |

### Generated evidence files

CI writes these generated files when quality-evidence generation is enabled. They are **generated artifacts, not source-of-truth product requirements**, are ignored locally to prevent noisy commits, and are uploaded with the CI metrics artifacts so each run has stable evidence tied to a commit and run ID. They are indexed by `EVIDENCE_INDEX.md`.

| File (CI-generated artifact; not committed) | Purpose |
|---|---|
| `product_release/evidence/software-quality.latest.json` | Machine-readable quality evidence: test counts, coverage, Lighthouse, bundle/runtime metrics, GitHub run metadata. |
| `product_release/evidence/software-quality-summary.latest.md` | Human-readable summary of the same evidence. |
| `product_release/evidence/service-levels.latest.json` | Machine-readable SLO/SLC evidence. |
| `product_release/evidence/service-levels-summary.latest.md` | Target-vs-measured service-level summary. |

---

## 4. Quality targets (release floors)

Use these targets unless a release owner explicitly overrides them in `RELEASE_PROCESS.md` gate definitions or `RELEASE_STATUS.md`. **Release floor** is the enforced/blocking bar; **industry target** is the aspirational bar (advisory unless promoted).

| Area | Release floor | Industry target | Interpretation |
|---|---:|---:|---|
| Unit tests | 0 unexpected failures | 100% pass for non-skipped tests | Required. Any failure in `CI - Test Audit` returns the gate to red. |
| Browser E2E | 0 unexpected failures | 100% pass for non-skipped tests | Required. Flakes are named concerns, not silent green. |
| Skipped / disabled release-path tests | 0 | 0 | Any skipped startup, auth, session, save, analytics, STT, billing, quota, or PDF test needs explicit review. |
| Statements coverage | 75% enforced CI floor | 80% | Floor raised 60→75 in `frontend/vitest.config.mjs` to lock in current actuals and catch regressions. |
| Branch coverage | 75% enforced CI floor | 80% | Prioritize STT, session lifecycle, quota/billing, PDF, analytics truth, and failure handling before vanity coverage. |
| Function coverage | 75% enforced CI floor | 80% | Same interpretation as coverage above. |
| Line coverage | 75% enforced CI floor | 80% | Same interpretation as coverage above. |
| Lighthouse performance | 90 | 90+ | Advisory unless UX or load-time regressions affect tester launch. |
| Lighthouse accessibility | 90 | 90+ | Required when a flow is being claimed accessible; otherwise advisory. |
| Lighthouse best practices | 90 | 90+ | Advisory unless it indicates a security/runtime issue. |
| Lighthouse SEO | 90 | 90+ | Advisory for controlled soft release. |
| Code bloat index | < 20% | < 20% | Advisory unless load time becomes a tester issue. |
| Total CI runtime | ≤ 15 minutes | ≤ 15 minutes | Keeps release evidence fast enough for practical iteration; material increases need explanation. |
| Initial chunk size | ≤ 500 KB | ≤ 500 KB | Industry-informed web-app budget for the main boot path; material jumps need reviewer explanation. |
| Total source size | ≤ 60 MB | ≤ 60 MB | Internal bloat guard for maintained source and assets, excluding dependency caches. |
| Total project size | ≤ 4 GB | ≤ 4 GB | Workspace hygiene guard for stale outputs, generated artifacts, and accidental cache bloat. |
| Backend auth / usage-Edge / session-save RPC p95 | < 2000 ms | < 1000 ms | Backend stress evidence; state exact concurrency tested. |
| Backend stress failure rate | 0% | 0% | At the tested concurrency; do not generalize beyond it. |
| Browser endurance heap growth | ≤ 50 MB (when memory API available) | ≤ 50 MB | Plus no functional endurance failure. |

Exact current measured values live in the latest CI `software-quality.latest.json` / `service-levels.latest.json` artifacts, not here.

---

## 5. Service levels (general, non-STT SLOs)

> Internal target and evidence document, **not** an external customer contract. Do not publish SLA language until SpeakSharp intentionally accepts external obligations. STT-specific SLOs (Private/Cloud WER, finalize latency) live in `STT.md`.

### Definitions

| Term | Meaning for SpeakSharp |
|---|---|
| SLO | Service Level Objective. Internal target (e.g. "95% of auth requests complete under 2 s"). |
| SLA | Service Level Agreement. External, often contractual promise. SpeakSharp avoids external SLA language for controlled soft release. |
| SLC | Service Level Commitment. A controlled promise shown publicly only when supported by evidence. |
| Stress test | Increases concurrency/load to find bottlenecks, failure limits, p95 latency, and locking/contention. |
| Soak / endurance test | Runs a realistic scenario for a sustained period to catch memory leaks, stale sessions, resource exhaustion, long-tail bugs. |

### Historical soft-release planning targets — not admitted thresholds

The [accepted #1383 receiving contract](https://github.com/relativityE/speaksharp/pull/1674#issuecomment-6459908560)
keeps setup, capture-start, finalization, persistence and whole-loop baselines
**UNVERIFIED** and numeric thresholds **UNSET** until admissible population evidence
and owner decisions exist. The table and comparison prose below preserve earlier
planning context; they are not current numeric acceptance gates or measured service
levels. Required population, exclusion, failure and recovery controls remain open.

| Claim | Target | Classification | Current evidence | Gap / next evidence |
|---|---:|---|---|---|
| Primary recording-path availability | 99.5% internal target | SLO, aspirational | Canary, RC gates, live STT paths | Not uptime monitoring; controlled-test evidence only. |
| Auth p95 latency | < 2 s floor; < 1 s industry target | SLO | Backend stress measures p50/p95 auth latency | Needs fresh GitHub artifact from the `service-level-evidence` selection in `specialized-release-proofs.yml`. |
| Usage-limit Edge Function p95 | < 2 s floor; < 1 s target | SLO | `check-usage-limit` tests + backend stress path | Needs fresh GitHub stress artifact. |
| Session-save RPC p95 | < 2 s floor; < 1 s target | SLO | RPC used by backend stress path | Needs fresh GitHub stress artifact with p50/p95 and counts. |
| Stress failure rate | 0% floor and target | SLO | Stress script checks auth, usage-Edge, session RPC success counts | State exact concurrency tested; do not generalize. |
| Browser endurance | ≤ 50 MB max JS-heap growth (when memory API available) + no functional failure | SLO | Private browser journey emits memory-growth evidence when exposed | Needs fresh artifact with duration/memory growth or explicit memory-unavailable note. |
| PDF export durability | 99.9% aspirational from valid state | SLC candidate | PDF unit/e2e/live artifact evidence | Too aggressive for external claim until repeated export evidence exists. |
| Session restoration | 95% aspirational | SLC candidate | Product intent exists | Evidence weak; needs targeted restoration proof before public claim. |

> STT WER targets (Private < 10%, Cloud < 8% on controlled fixtures) are **quality targets tied to controlled fixtures only, not generic SLAs** — the canonical statement lives in `STT.md`.

### Industry reality check (context — flagged as unverified comparison, not a measured SLO)

Availability 99.9% is common for mature paid SaaS; 99.5% is realistic for early controlled release → use 99.5% internal target only, promise no credits. Auth/API p95 < 1–2 s is reasonable → track p50/p95 via backend stress. Export durability 99.9%+ needs repeated evidence + monitoring → keep aspirational. Browser endurance durations vary by risk → shorter CI endurance regularly, longer before broad launch or after recording-path changes. STT accuracy varies by hardware/accent/environment/model/browser → tie WER to controlled fixtures only.

### Evidence mapping

| Question | Evidence source |
|---|---|
| Can real Supabase auth/users survive concurrent traffic? | `test:stress:backend`, auth phase. |
| Can `check-usage-limit` respond under load? | `test:stress:backend`, usage-edge phase. |
| Can `create_session_and_update_usage` handle concurrent writes/locking? | `test:stress:backend`, session-rpc phase. |
| Can the browser run an extended Private flow without UI/state/memory problems? | `test:endurance:browser`. |
| Are core workflows correct in normal CI? | `CI - Test Audit`. |
| Are deployed boundaries healthy? | Production smoke/canary, live release matrix, ops-health status. |

### Release-gate fit

Do not add redundant SLA-specific tests by default; prefer making existing tests produce better-structured evidence. CI correctness = required baseline; production smoke = required after `main` deploy; ops health = required operational snapshot before a release decision; backend stress + browser endurance + benchmarks/WER = advisory unless the relevant durability/stability/STT dimension is the current release concern.

### Evidence artifact expectations

Stress/endurance artifacts should include: concurrency tested; success/failure counts per phase; p50/p95 latency per phase; throughput; browser memory growth where available; run ID, timestamp, commit SHA, actor; a release-evidence verdict (`pass` / `fail` / `invalid`); `countsAsReleaseEvidence`; `criticalFailures[]`; `ignoredRequestFailures[]`; `invalidEvidenceReasons[]`. Missing fields → useful for debugging, not for service-level claims.

**Request-failure classification.** `pass` = functional journey + memory + backend stress + required artifacts passed (known read-only teardown aborts may be recorded under `ignoredRequestFailures[]`). `fail` = a product/system target failed (auth, recording start, token issuance, quota, save/write path, unexpected 4xx/5xx, memory target, backend target, artifact parseability). `invalid` = environment/tooling prevented trustworthy measurement (EPERM bind, missing secrets, sandbox launch failure) — cannot close an RC gate. A request abort may be ignored **only** when `errorText` is `net::ERR_ABORTED` and one of: (a) it is an **allowlisted read/poll** endpoint (session-history / usage-poll / filler-words) aborted in any phase **except active recording before the functional proof** — an abort during active recording stays critical; or (b) it is a **dev-server module/asset fetch** on localhost (`/src/`, `/@vite/`, `/@id/`, `/@fs/`, `/assets/`, `/@react-refresh`, `.vite`), a harness artifact absent from production builds. Any non-abort error, any aborted write/non-read, and any abort of an unlisted endpoint remain critical; it is never auth/token/checkout/STT-critical/session-save/other write path.

### Production journey observability (#1259)

#1259 is reopened. One governed content-safe boundary must reconstruct each Open Mic and Focus Points journey with a `journey_id`, ordered authority timestamps, release/schema identity, and attempt identity where relevant. Required families cover intent/preparation, recording control, Focus transition, interim stability, transcript authority, coverage, Practice Loop, completion/navigation, Share feedback, newest-one retention, runtime downselection, acquisition, and observer integrity. Retention qualification must reject `newest_two_v1` and prove that only the newest eligible transcript remains available while older session history and metrics survive.

Real PostHog readback is required per family. Positive transport controls prove only transport; negative controls must show each failure reason is distinguishable. Direct PostHog side channels, content-bearing properties, raw identities, and inference from UI text are prohibited. Controlled PO/Dev test traffic must be distinguishable from ordinary customer traffic without a separate build or URL.

The 4 Sep session proved some legacy events existed—setup timing, session start/save, model arm, filler/clarity values—but could not explain transcript disappearance, coverage, Practice Loop, navigation, provisional churn, or form validity. Those are mandatory gaps, not optional analytics.

## 6. Test inventory & gate map (engineering test protocol)

The goal is not to count every test equally. It is to make clear which tests **close RC gates**, which are advisory, which are benchmark/probe-only, and where the gaps or redundant spend are. RC gates are stricter than everyday CI: everyday CI says the codebase is broadly healthy; RC gates say a controlled tester release is defensible. Gate *definitions* live in `RELEASE_PROCESS.md`; this section maps the test estate into those gates.

### Inventory by bucket

Test-file counts are regenerated from the repository (last regenerated 2026-07-20 on the private-first `main` line; re-count from the tree rather than trusting a pinned number):

| Bucket | Location (glob) | Counts toward RC gate? |
|---|---|---|
| Frontend unit/component | `frontend/src/**/*.{test,spec}.{ts,tsx}` (excl. e2e) | Yes, selectively |
| Frontend unit harness | `frontend/tests/**/*.{test,spec}.*` | Yes |
| Supabase Edge (Deno) tests | `backend/supabase/functions/**/*.test.ts` | Yes |
| E2E (mocked + diagnostics) | `tests/e2e/**/*.spec.ts` | Yes, selectively |
| Live / deployed tests | `tests/live/**/*.spec.ts` | Yes, selectively |
| DB migrations (schema surface) | `backend/supabase/migrations/*.sql` | Deploy gate (`Deploy Supabase`) |

### Per-file triage status

The inventory is complete for release-candidate purposes: every RC-counted file is named in a ledger with a contract source, and every unlisted test/spec is advisory, diagnostic, or refactor-confidence only until explicitly promoted. Workflows and maintained scripts are bucket-triaged; Edge Deno tests are gate-triaged (Gate 2/3 security/product-rule evidence); STT worker/Private-engine/ModelManager and analytics math are contract-triaged; mocked E2E/live/canary have their RC-counted files named; non-ledger frontend unit/component tests remain advisory/refactor-confidence; diagnostics/benchmarks/soak/WER-baseline are bucket-triaged advisory.

### Contract-source requirement

Every RC-counted test must identify the **independent source of truth** it enforces. Coverage from implementation-mirroring tests is not RC confidence. Contract sources: **Math** (RMS, WPM, filler count, duration); **State machine** (browser/STT/session lifecycle); **Message protocol** (workers, engines, Edge Functions); **Security/product rule** (tiering, quota, auth, CORS, Stripe); **Human journey** (UX smoke, live tester paths). Tests whose expected values were copied from current implementation output are **suspect** and must not be promoted to RC-counted evidence until reviewed against a contract source.

### Test efficacy and CI audit

Use this checklist for the test-suite audit tracked in [#1539](https://github.com/relativityE/speaksharp/issues/1539). It is guidance for choosing and improving tests, not a new CI gate or release dependency. The code follow-up to [#1905](https://github.com/relativityE/speaksharp/pull/1905) is tracked separately in [#1921](https://github.com/relativityE/speaksharp/pull/1921).

#### Standard for new and changed tests

For unit, browser/live, Python, Deno and workflow tests, record the following in the test or its PR:

1. **Claim and assertion:** name the journey, feature or guard and the harm it prevents. Assert the externally observable behavior using an expectation independent of the implementation.
2. **Runner and evidence:** name the maintained command, discovery route and target. Show the named test executed at the claimed layer. A mocked or disposable result is not live evidence.
3. **Fixtures and failure controls:** state what the mocks replace and what they cannot prove. For a critical path, show a deliberate break fails for the intended reason and the restored path passes.
4. **Skips, overlap and cost:** link each skip or exception to a reason, accountable owner and review point. Record observed runtime for expensive additions, and justify coverage that overlaps an existing test.

CI and quality engineering own calibration in existing CI. Start report-only; automate runner/admission checks, unaccounted skips and measurable runtime or duplicate signals. Reviewers judge whether assertions, mocks and purported duplicates prove the intended behavior. Graduate an individual mechanical check only after a labelled sample across every affected runner has zero false positives, the check detects known violations, and exceptions have a recorded scope, reason, owner and review date. Use existing CI checks, not a new release gate. This standard documents the expected evidence and rollout; automated enforcement has not shipped.

#### Audit workstreams

| Review area | What to verify | Accountable role |
| --- | --- | --- |
| Runner and journey coverage | Confirm discovery and actual execution across unit, Node, Python, Deno/Edge, database, browser, disposable and live lanes. Map J1–J9 legs and feature claims to reproducible commands, targets and artifacts. Keep live, disposable and diagnostic claims distinct; list gaps explicitly. | Test engineering |
| New or changed tests | Name the independent product contract, the observable result and a control that fails for the intended break. Check that the maintained runner executes it. Start assertion and coverage scans in report-only mode and calibrate them by reading representative tests: zero `expect` calls does not mean zero assertions. | Feature engineering and quality |
| Tooling and workflow overlap | Inventory all workflows, their triggers, commands, inputs, environments and consumers. Verify which duplicate jobs actually prove the same thing before removing them. Triage hanging, weak and duplicate diagnostics; verify migration tests are wired to the intended database lane and do not infer hosted migration proof from local runs. | CI and database engineering |
| Runtime, repeatability and cost | Baseline per-job and per-shard timings. Start with one bounded disposable database pilot; verify cleanup, comparable inputs and evidence parity before scaling. Track retries, flakes and skips by owner and cause; fix, consolidate or retire them without hiding unexecuted coverage. | CI and database engineering |
| Product usefulness | Check that tests catch user-visible failures. Distinguish deterministic STT fixtures from real-device proof; exercise Focus Points false positives and challenge mocks that could let broken permissions, state or integration behavior pass. | Feature engineering and quality |

Record completion by theme with an owner, the command and target actually run, before/after evidence, any remaining gap, and a follow-up decision. Use observed durations and verified outcomes; do not treat scan counts, estimated savings or green jobs without execution evidence as completed work.

### How tests are decided into gates

A test folds into an RC gate when it proves one of that gate's release-blocking claims; it stays outside RC when it is diagnostic, exploratory, benchmarking-only, utility-only, or too environment-specific to run as a normal blocker. Does it prove a claim a tester/customer relies on → Gate 1 or 5. Does it prove users cannot bypass entitlement/quota/auth/CORS/Stripe/token → Gate 2 or 3. Does it need a deployed app/real secrets/live Edge behavior → Gate 3 or live matrix. Does it check known vulnerable deps / supply-chain risk → Gate 4. Does it measure a speed/quality ceiling but not pass/fail → benchmark/advisory. Is it a one-incident probe → diagnostic until it becomes a maintained regression.

### STT corpus gate layers

STT correctness has two release layers because they catch different failure classes. **Fake-device corpus** (Chrome fake media device plus checked-in WAV fixtures) is deterministic code-correctness proof for chunking, buffering, RMS gates, worker messages, WER, transcript output, and filler analytics. **Real-mic corpus** plays controlled speech through a real supported device and proves permission, hardware input, Private runtime behavior, transcript, save/History, and analytics. The fake-device layer is not a shortcut around real-device testing. Detailed accuracy, journey, filler-value, and provenance rules live in `RELEASE_PROCESS.md` and `STT.md`.

### RC-counted ledgers

The named browser/live/canary files and unit/component files that currently close RC gates are enumerated in `RELEASE_PROCESS.md` (Gate 1–5 required evidence) and in the RC-counted ledgers migrated from `RC_TEST_INVENTORY.md`. Files outside those ledgers may still run in CI but do not close an RC gate unless promoted with a contract source and counted claim. **UX review screenshots** (`test-results/mode-selector/*`, `test-results/post-save-consolidation/*`, uploaded as `ux-review-screenshots-shard-*`, `retention-days: 1`) are short-lived layout/PR review aids — **never** cite them as STT accuracy or transcript-fidelity proof; the counted signal is the spec assertions.

### Gate coverage map (summary)

- **Gate 1 (Product truth):** `CI - Test Audit`; Private-only product-contract guard; exact public-copy contracts; active-trial and paid-continuation journeys; Open Mic/Focus Points isolation; analytics truth; Progress chronology; Private setup/finalize/save; first-time tester; and tester instructions.
- **Gate 2 (SAST / code review):** `pnpm quality`; secret scan; production hardening; Edge tests; entitlement/webhook/CORS tests; environment/lifecycle tests; race/zombie protection; and filler-regex safety.
- **Gate 3 (DAST / running app):** `pnpm rc:dast:local` / `:live`; Private-only entitlement and provider-token denial; Stripe checkout/webhook readiness; exact expiry and retained-permission proofs; live persistence; migration preflight/apply verification; and canary.
- **Gate 4 (SCA / dependency review):** `node scripts/sca-osv-gate.mjs` (`osv-scanner` over the root `pnpm-lock.yaml`, failing on any distinct un-ignored CRITICAL) + Actions/runtime warning review. A critical runtime exploit with a safe fix blocks release; non-critical advisories/deprecations are P2 unless they break CI/deploy or expose secrets. (The current SCA suppression — and the historical migration off the retired pnpm-audit endpoint — are documented in `OPERATIONS_AND_SECURITY.md`.)
- **Gate 5 (UX smoke):** `pnpm rc:ux:smoke`; error states; user-facing regressions; tester instructions; Private setup/record/finalize states; mobile/desktop session layout; Focus Points isolation; and canary.

### Where workflows fit

`ci.yml` = Gate 1 baseline plus partial Gate 2/5 and Lighthouse advisory. `canary.yml` = deployed Gate 1/5 active-trial smoke; its Monday Stripe test-mode billing lane does not prove paid-continuation Private Practice. Required paid-continuation evidence remains separate under [the release gates](RELEASE_PROCESS.md#3-the-five-rc-gates). Database/migration workflows count only for the exact separately authorized migration and deployed verification. `rc-gates.yml` is the umbrella release gate. The explicitly selected `ingest-proof` in `ops-health.yml` is counted for launch-readiness only with a sanitized baseline. The dormant [v4 Node smoke](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/workflows/private-model-smoke.yml) and [v4 browser proof](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/workflows/v4-browser-proof.yml) are archived; the shipping v2 safety checks remain active. Benchmarks and stress/endurance remain advisory unless explicitly promoted for the current risk. Test-account setup is utility, never proof by itself.

### Script inventory (buckets)

Scripts are maintained only when invoked by package scripts, workflows, or documented release/operator procedures. Buckets: **Gate runners / CI orchestration** (test-audit, run-ci, aggregators, reporters, verify-*); **Gate 2 security / hardening** (secret scan, production hardening, secret-digest, eslint-disable, environment, and package-manager checks); **Gate 3 / live utilities** (test-account setup, canary, soak, observability, Stripe price audit); **build / local serving**; **Private STT/model/audio benchmark utilities** (advisory unless an STT SLO changes); and **developer recovery / impact tooling**. Destructive recovery requires explicit approval and never counts as release evidence.

### Confidence tiers

**Highest signal:** active-trial and paid-continuation Private journeys; exact-expiry/retained-permission tests; user-facing regressions; analytics truth; Edge access-control/entitlement/CORS/webhook tests; Private setup/finalize/save; first-time tester; and deployed canary smoke. **Important but not sufficient alone:** component/unit tests, Lighthouse, and aggregate coverage. **Advisory by default:** diagnostic dumps, benchmark probes, WER baselines, and soak runs unless explicitly promoted for the release risk.

### Release posture (engineering, non-volatile)

Changing posture—signoff SHA, payment/activation state, deployed identities, and gate colors—lives only in `RELEASE_STATUS.md`. Every merge to `main` resets the signoff clock. Commercial qualification requires the complete identity/price contract in `ENTITLEMENTS_AND_BILLING.md`; neither a profile status nor green CI is sufficient.

### Recommended RC reporting format

Each RC gate should report: **Gate ID** (1–5); **Definition of green** (binary pass/fail); **Latest artifact** (run ID, trace/report/screenshot/log path); **Last updated by/date**; **Scope** (mocked / live / production / manual / benchmark); **Counted?** (RC-counted / advisory / diagnostic / utility). The release rule stays simple: the latest evidence for each blocking RC gate must be green; if one blocking gate is red or stale after relevant code changed, RC is not green.

---

## 7. Interpretation & closure rules

- **Raw artifacts win when summaries disagree.** Coverage JSON, Playwright reports, Vitest output, Lighthouse JSON, workflow logs, stress/endurance JSON, and browser traces are the source of truth until the aggregator is fixed and rerun on the same commit.
- **Diagnosis does not waive required qualification.** Green shard jobs or manually interpreted raw artifacts do not establish a required aggregate/report PASS. Correct the aggregation, count or collector defect and obtain the required exact-head qualification result. Preserve each failed/cancelled attempt separately; neither a later rerun nor a high quality score rewrites the earlier evidence.
- **A lost CI test shard is rerun, not reinterpreted.** For a lost shard (runner loss, timeout or failed artifact upload), use **Re-run failed jobs** on the same GitHub Actions run and exact head while its artifacts are retained. This keeps the successful shards and reruns the lost shard and its dependent evidence jobs. Coverage still has to pass the complete shard inventory and the usual thresholds. A real assertion or coverage failure is not infrastructure loss. If a successful shard uploaded bad evidence, do not assume this procedure can repair it.
- **Main may carry a merged PR's own evidence; carried is not executed.** On its first push run, main skips the unit, browser, Edge and evidence jobs only when GitHub's records prove that the PR's newest run executed every required job on the identical tree and finished before the merge (`scripts/lib/ciMergedEvidence.mjs`). Build, scans, hosted-origin, review and merge qualification always run on main. Main's own run names the exact source run, and release qualification must re-derive the same one or hold. Release records mark those jobs `carried`. Any doubt, a direct or forced push, or a change to a script, tool, workflow, configuration, dependency manifest or migration runs everything. When evidence must be executed on the main commit itself (a specialized proof's metrics or a history squash), use an authorized **Re-run all jobs** on that same main run, which GitHub allows for 30 days. **Re-run failed jobs** cannot qualify a carried main.
- **Quality score cannot override red release gates.** A high quality/coverage number does not prove STT quality, billing safety, quota enforcement, or privacy behavior.
- **Advisory metrics become blocking only when explicitly promoted** for a release in `RELEASE_PROCESS.md` gate definitions or `RELEASE_STATUS.md`.
- **Local generated output helps debugging; GitHub-generated artifacts close release evidence.**
- **Evidence closure for RC signoff** requires the simple final row:

| Gate | Required result |
|---|---|
| CI / Test Audit | Green on the latest commit SHA. |
| Production canary | Green on the latest commit SHA. |
| Supabase deploy | Green on the latest commit SHA when backend/Edge files changed. |
| Service-Level Evidence | `countsAsReleaseEvidence=true`, no critical failures, backend stress present, browser endurance present, artifacts parseable. |
| STT proof | Active-trial and paid-continuation Private evidence labeled by account class, device/runtime/model, deployed SHA, transcript/save/reopen result, and content-safe artifact. |

### 7a. J1–J9 journey acceptance (Product Owner decisions)

The current journey ledger lives in `RELEASE_STATUS.md`. These rules decide what a journey row may be credited with:

- **Functional scoring (PO, 23 November 2026).** A row passes when the requested action completed and was verified. A
  quality shortfall in an action that did happen is recorded separately as **Needs improvement**, with its evidence. It is
  not a pass when the action didn't happen, the wrong take was shown, the test never reached the action, or a runner or
  setup failure ended the run (that proves nothing).
- **Where a row may pass (PO, 23 November and 4 December 2026).** A row built for CI or the disposable/sandbox stack passes
  on that run; every other row needs a run on the released build. Until post-MVP, Stripe test mode and the disposable stack
  are acceptable, and that evidence is always labelled sandbox, never live. A lost take still counts as a failure. The legacy 24 legs mapped onto nine tracked journey rows; the current automated qualification has 23 legs. Real-user LIVE readiness is separate.
- **External provider limits (PO, 14 October and 27 November 2026).** A coaching-provider 5xx, free-tier 429 or provider
  timeout is a recorded non-fail, with counts, when the app handled it honestly: the take saved, and a clear "not
  available" message offered Retry. A provider outage can explain missing evidence, but it never turns a required check
  into a PASS: that check stays unproven until a run actually exercises it. A missing required proof is HOLD, never PASS.
  Provider trouble is distinguished from a product FAIL only where it was independently diagnosed. App-side faults still fail: no provider attempt, wrong-take binding, an unsaved take,
  no Retry, accepted contract-invalid output, or a persist failure.
- **Historical model-only exception (PO, 7 December 2026; not a current PASS or nightly waiver).** The J1 "uh" written as "Ah" by the shipping model is an
  explicit exception, never a PASS (`STT.md` §7). It covers nothing else.
- **Current release sequencing (PO, 29 December 2026).** The 23-leg nightly is unattended; the focused human and real-device retest follows the exact release/nightly before real-user invitations. The November free-pilot deferral is historical; see `PRODUCT_REQUIREMENTS.md` §11.

---

## 8. Engineering acceptance criteria & manual hardware validation

These are the **engineering** acceptance definitions and the manual hardware **protocol**. The tester-facing walkthrough lives in `TESTER_GUIDE.md`; the operator **run** procedures and dated hardware run logs live in `TESTER_OPERATIONS.md` and `EVIDENCE_INDEX.md`.

### What a "successful session" means (acceptance criteria)

- **Save/history/detail:** after stopping, the session must persist to History and re-open to the saved analytics/session detail. A transcript without persisted history is **not** a successful session.
- **Custom words:** an added custom word said during recording must show the expected analytics count after save.
- **PDF export:** the exported file must contain session metadata, transcript, Private attribution, and the analytics summary with consistent SpeakSharp branding.
- **Private recording fidelity:** check the persisted History transcript, not only the live draft. The opening clause is preserved in immediate-speech cases; no repeated verbatim loop or hallucinated prefix appears; trailing words survive; History/detail matches the saved record; finalization shows honest progress; and stop-to-final latency is recorded for representative durations up to the 10-minute technical cap. An observed duration is not a percentile; see `STT.md`.

### Session UI truth (what the deployed session screen shows)

The session has no customer engine selector. Private is the sole recording path and carries the accurate “Stays local” privacy signal. The setup/status UI is one coherent surface; internal model/provider/debug terms do not appear as customer choices. On mobile, the shell stacks in mic → transcript → Progress → coaching order with no horizontal overflow. Post-save uses one consolidated status surface with persistent review action and no completion toast or duplicate overlay. Focus Points state never survives into a fresh Open Mic take.

### Data provenance / observability truth

**Supabase is authoritative** for saved sessions and submitted issue reports — verify persistence there, not in analytics. **PostHog is observability only**; a missing PostHog event does **not** imply data loss — confirm the Supabase row before concluding a session did not save. **Sentry** carries failures and sanitized alerts only — no transcript/audio/raw model output. **Report Issue** is the feedback channel but does **not** yet generate a real-time owner notification (that path is DRAFT #1006, not deployed). Keep provenance terms separate: distinguish automated / seed / owner / tester accounts; do not call active accounts "testers" without correlating them to an authoritative invitation roster.

### Device-support wording

Describe only the browsers/devices qualified for the current Private runtime. Never offer a browser-vendor speech engine as a fallback. When a device is unsupported, show an accurate Private setup/failure message and route the gap to qualification rather than silently switching producers.

### Manual hardware-validation protocol

CI does not validate real microphone hardware; this protocol is run on real devices, real browser permissions, and a real authenticated user before general launch. For MVP and the free pilot, the PO moved all human and real-device testing to post-MVP (30 November 2026; §7a) (execution and dated logs → `TESTER_OPERATIONS.md` / `EVIDENCE_INDEX.md`):

- **Desktop Chrome:** grant/deny mic; Private cold/warm setup; immediate and delayed speech; stop/finalize/save/reopen; refresh/recovery; and 1024/1280/1440px layout.
- **Desktop Safari and Firefox:** exercise the documented Private support path; if unsupported, prove accurate failure messaging and no alternate producer.
- **iPhone Safari:** authenticate, grant/deny mic, exercise Private where supported, verify background recovery, and validate 320/375/390px layout without overflow.
- **Bluetooth / external mic:** built-in/external start, disconnect during recording, and recoverable error behavior.
- **Stress / degraded:** rapid start/stop ×10, backgrounded active tab, model/network setup interruption, hardware mute, and representative long recording within the 10-minute cap.
- **On any failure:** capture content-safe screen/trace/log evidence and exact hardware. Fake-audio CI is readiness and code-correctness evidence, not real-microphone qualification.

<!-- clause-closeout:2026-10-28 -->
## Consolidated predecessor controls and interpretation

### Open Mic and returning-user acceptance controls

Retain separate assertions for real signup/admission and authoritative account/plan binding; Products navigation with no microphone activation; truthful acquisition versus initialization timing and observed runtime; navigating away before Start completes without a later microphone start; live and saved filler agreement; exactly-once automatic save at Stop; two distinct speech-relevant coaching suggestions and one next action; review without reload; exact-session History/detail, reload and PDF equality; revisit without coaching regeneration; feedback acknowledgement, stored row and independently received telemetry; next Start without false finalizing debt; ended microphone tracks and exactly one Progress evaluation. The inherited next-Start ≤15-second control must remain identifiable until the receiver explicitly reconciles its bound, not silently disappear. Returning-user proof uses existing credentials and preserves plan, history and account state; navigation must write nothing and must not delete a maintained account. Prior mocked/CI successes do not close these deployed or human assertions.

### Focus Points acceptance controls

Preserve separate full and partial Focus journeys: topic and four points visible beside the transcript while pending, no microphone before Start, correct product/runtime identity, ordered speech-bound marker judgments, timing relative to the actual spoken point, no premature negative verdict before Stop, honest paraphrase handling and an unspoken point remaining missing. Preserve the inherited ≤5-second marker control separately from human timing perception until its bound is explicitly reconciled. Final coverage, per-point verdicts, average time per point, not-detected explanation and coaching must agree with the saved record and exact-session Analytics after reload. A partial fixture's 3/4 is not the full fixture's 4/4. The next-point selector chooses the first uncovered point; an unchanged index while that point remains pending is not by itself a failure or a PASS. A repeat take and a fresh Open Mic take must not inherit the wrong session or Focus state.

### Feedback storage and request-binding controls

Keep separate controls for successful coaching followed by feedback; unavailable/provider error; transport failure or timeout; delayed answer with total/provider latency; storage transport failure; explicit server rejection; stored row with lost reply; feedback about an older take; feedback with no session; and feedback from a repeat take. Acknowledgement follows confirmed storage. A failed/rejected write keeps the draft and reports the failure; retries must create one stored row, including when the first reply was lost. Older-take feedback must not acquire the current attempt; no-session feedback has no invented association; repeat feedback binds the repeat. Missing evidence is HOLD and contradictory evidence is FAIL, never an inferred successful diagnostic chain.

### Independent coaching diagnostic binding

Bind diagnostic_request_id and diagnostic_attempt_id at the outgoing invocation boundary to the verified saved session, and independently match the received diagnostic record. The stored report reference is metadata.coaching_diagnostic_ref; the feedback event carries coaching_diagnostic_id. UI tap order or the report alone does not bind a request. Keep endpoint HTTP class, provider HTTP class, product failureCategory and closed serverReason distinct; unknown source is acceptable only for a validated pre-provider failure. Independently recompute the server prompt digest from the actual outgoing inputs before calling prompt binding qualified; a recorded digest alone is not proof. Missing original request receipts or an authorized failure-injection mechanism remain explicit evidence gaps. Scoped support lookup, fault injection and account cleanup require their own authority; this control grants none.

### Human evidence and coaching-copy boundaries

Real microphone permission/copy, visible mobile Stop confirmation, acoustically realized uh, relevance of Open Mic coaching and whether Focus coaching addresses the spoken points require human observations. Synthetic speech, pre-granted permission, viewport emulation and a rendered coaching pair do not replace them. Keep the about 8–10-word coaching target soft; the retired six-word cap must not return and longer valid phrases are not rejected solely for length. Preserve the source distinction between the old What to improve heading and later What to improve / What to try next wording; current product-copy acceptance, not a label alias in a test, decides equivalence. Receipt rows, requirements, journeys and human observations keep separate denominators.

### Boundary debugging and test execution reference

Prefer real implementations, then governed E2E configuration, then the test registry, with local mocks last; use real stores with explicit reset where practical. Reproduce the responsible boundary and confirm the original counterexample with meaningful positive and negative controls. Use actual service payloads, observable readiness and document/attempt identity; a selector or sent event proves only its own boundary. Report trace source, observation window, loss and settlement. Registered development commands include pnpm quality, pnpm test:unit, pnpm test:full, pnpm test:infra, pnpm test:e2e and pnpm ci:local; inspect current package scripts and host interlocks before execution. A focused pass is not full quality/CI, and rc:gates includes live work. Mocked paths do not prove hosted RLS, providers, hardware or customer acceptance. Preserve exact source/config, commands, named assertions, failures, unavailable observations and limits; do not dump private speech, coaching or credentials.
<!-- /clause-closeout:2026-10-28 -->

Historical [Stress and Endurance workflow](./evidence/retained/workflow-contracts/stress-endurance.yml): disabled and retained for evidence; it no longer dispatches. Its [tracked endurance incident](https://github.com/relativityE/speaksharp/issues/1259#issuecomment-5832458625) remains open for evidence classification.
