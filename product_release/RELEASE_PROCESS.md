**Status:** Authoritative (SSOT for release-gate definitions, release workflow, freshness rules, and recovery)
**Owner:** Engineering / Quality (relativityE)
**Last Reviewed:** 2026-09-15
**Last Verified:** 2026-12-07 (partial) — §5 workflow table and merge path checked against `.github/workflows/` and `scripts/pre-merge-gate.mjs` on main `8deef902` (three merge/migration-path workflows added). Other sections keep their 2026-09-16 verification: the closure-first lane, one active implementation lane against one merge token with a narrow temporary RWT-closure exception, exact-action authorities, incomplete RWT, and the then-current two-candidate entry gates (v4 provisional primary against v2 fallback) were reconciled. Those historical gates do not authorize a new v4 comparison.
**Applies To:** The SpeakSharp controlled-tester release process — the five RC gates, evidence freshness, the release workflow & commands, and emergency recovery/rollback.
**Class:** Acceptance criterion / procedure.
**Authority:** The source for the definition of each RC gate (what "green" means), the gate evidence rules, evidence freshness & same-SHA rules, the release workflow/commands and observability readback, and the forward-fix/rollback/recovery playbook.
**Not Authoritative For:** current ship posture, blockers, run IDs & SHAs (→ `RELEASE_STATUS.md`); the test inventory that maps files into these gates, the quality targets & SLOs (→ `QUALITY.md`); STT accuracy/latency baselines & named STT proof detail (→ `STT.md`); env/secrets/security controls & SCA exceptions (→ `OPERATIONS_AND_SECURITY.md`); tier/entitlement mechanics (→ `ENTITLEMENTS_AND_BILLING.md`).
**Supersedes:** `RC_GATES.md`, `RELEASE_RECOVERY.md`, and the release-workflow material of `RC_TEST_INVENTORY.md` (interim sources; archived at documentation closeout per `DOC_MIGRATION_LEDGER.md`).
**Evidence Sources:** `DOC_MIGRATION_LEDGER.md` §3.F extraction mapping; the `.github/workflows/*` and `backend/supabase/*` paths cited inline; the release-identity mechanism (#1027); `tests/release/private-launch-playbook-contract.test.ts`; `evidence/ISSUE_1267_PRIVATE_LAUNCH_REHEARSAL.md`.

<!-- pm-currentization:2026-09-15 -->
> [!CAUTION]
> **Currentized 16 Sep 2026.** Use **one merge token**, **one active implementation lane** as the standing rule, and exact-head review evidence. Review or CI waiting does not block unrelated executable work; only the merge token is serialized.
>
> **Deconflicted assigned work may proceed during review/CI waits.** Use the current coordination record for selected owners and queue order; dated ticket sequences are not standing assignments. Preserve isolated branch/file ownership, complete each selected increment's exact-head review before handoff, and keep merges serial on the one token. Any Product Owner exception to the default implementation-lane rule remains scoped to its named work; it does not become standing policy. Resume a held RWT only with an exact qualified deployed candidate and the applicable Product Owner authority. **Moonshine activation remains deferred pending qualification and is not required for the current RWT**, and its repetition failure is never something to sanitize. Merge, deployment, database migration, Edge/config change, credential repair, payment action, and Production RWT remain separate exact-action authorizations.
<!-- /pm-currentization:2026-09-15 -->

**Model evaluation and current release boundaries.** Private v2 may complete MVP. Model evaluation and fallback work require a separate current selection and acknowledged file ownership. Preserved #1567/#1568 source and unresolved model obligations remain provenance, not an active writer assignment or a prerequisite for v2 MVP acceptance. Evaluation is not promotion: v4 and any fallback configuration require comparable real evidence and explicit Product Owner selection. One producer remains locked for a take; full useful Open Mic/Focus and applicable device acceptance remain required for the selected customer configuration. This document grants no model acquisition, live execution or activation authority. A fallback is not "second-lowest WER"; it must be dependable across more devices and fail differently from the primary.

# SpeakSharp Release Process (v1)

Canonical statement of how a SpeakSharp build is judged release-ready and how the team recovers when a release goes wrong: the five release-candidate (RC) gates and what makes each one green, the rules that keep gate evidence honest and fresh, the workflows and commands that run them, and the forward-fix / rollback / data-integrity recovery playbook.

This is a **documentation** artifact — gate *definitions*, not release *status*. Current ship posture, blockers, and latest run IDs live only in `RELEASE_STATUS.md`. This is a controlled tester-release process, **not** an enterprise certification audit: a gate is green only when it has a named test, workflow, artifact, or manual checklist with recorded evidence.

**Precedence reminder (from `README.md` §1).** Any violation of **Level 1 (User Trust)** or **Level 3 (Data Integrity)** is an **automatic NO-GO**. Level-7 (architecture-intent) divergences are "polish" unless they cascade into Levels 1–4. Recovery must never trade a Security Invariant (L4) for Survivability (L5), and must respect Data Integrity (L3).

---

## 1. Scope & boundaries

This document owns the **gate definitions**, the **release workflow**, **freshness rules**, and **recovery**. It routes: which specific test files close each gate and the quality targets/SLOs → `QUALITY.md`; STT accuracy/latency baselines and the STT sub-gate thresholds → `STT.md`; environment/secret/security controls and the SCA-exception detail → `OPERATIONS_AND_SECURITY.md`; changing run IDs/SHAs/posture → `RELEASE_STATUS.md`.

---

## 2. Gate evidence rules

RC gates are **contract gates, not coverage gates**. A counted test must prove an independent requirement, not preserve the current implementation.

- **Contract-first test rule.** Before a test enters an RC-counted path, its contract source must be clear: mathematical definition; state-machine contract; message protocol; security/product rule; or human-journey requirement. A test whose expected value was copied from current implementation output is **suspect** and must not be used as RC evidence until reviewed. (The contract-source taxonomy lives in `QUALITY.md`.)
- **Exact-build deployment evidence.** Deployment authorization reads the latest complete GitHub Actions primary CI attempt for the exact current `main` commit, including each required job. The deploy still needs explicit authorization and rechecks the exact build before a production write. A stale Markdown status or roadmap does not block merges or deploys; the docs summarize evidence and do not confer authorization or live acceptance.
- **Artifact freshness rule.** An artifact is **stale** if any file in that gate item's dependency surface changed after capture. A stale artifact does not count as green. Examples: Private real-device proof depends on the Private worker/model, audio utilities, lifecycle, session UI/copy, and persistence path; commercial journeys depend on entitlement, checkout, webhook, migrations, and retained-permission routes; canary evidence depends on its workflow/spec plus every path it exercises.
- **Private saved-transcript fidelity.** Real-mic liveness and metadata are insufficient. The persisted History/detail transcript—not only the live draft—must preserve opening and trailing content across immediate-speech and silence cases, avoid verbatim loops and hallucinated prefixes, match the saved record, and show honest finalization progress. Capture real-device evidence after any Private audio/buffer/trim/finalization change. Observed latency is not a percentile or SLA; metric rules live in `STT.md`. Private v4 remains OFF.
- **Ship-signal rule.** RC gate status is the ship/no-ship signal. Quality score, coverage, Lighthouse, benchmarks, backend stress, and browser endurance are advisory unless explicitly named as a blocking gate item. A high quality score cannot override a red or stale RC gate item.
- **Same-SHA release-candidate rule.** A release candidate must pass full CI, production canary, and Service-Level Evidence on the **same integrated source SHA**. The canary must read the deployed release identity and prove exact equality with the intended merge SHA; a run merely associated with a commit or started after a deployment is insufficient.
- **Raw-artifact source rule.** When generated summaries disagree with raw CI/browser artifacts, the raw artifact wins until the aggregator is fixed and rerun on the same commit.
- **Commercial test-account rule.** Gate 3 requires one authoritative active-trial account and one authoritative paid-continuation account. The paid account must have exact Stripe customer/subscription/approved-price/database identity; a visual status, stale profile flag, comped shortcut, or arbitrary metadata does not count. No real-money operation is required as release proof; any optional live payment operation requires explicit authorization.

---

## 3. The five RC gates

The everyday CI workflow (`.github/workflows/ci.yml`) is intentionally **not** the full release-certification suite. RC gates are release-time controls. Run the automated suite with `pnpm run audit` or the manually dispatched `Release Candidate Gates` workflow; run one gate with `pnpm rc:gate:1:product` / `:2:sast` / `:3:dast` / `:4:sca` / `:5:ux`. Gate 1 includes external workflow and manual evidence recorded in the release matrix (not all launched by `pnpm run audit`). Do not add these full gates to the push/PR CI path unless a gate graduates into everyday correctness.

**Scope of the five RC gates:** The general release evidence below includes paid-continuation and real-device qualification. For the [approved free pilot](./PRODUCT_REQUIREMENTS.md#11-release-qualification), those move to post-MVP; the approved active-trial-only canary on the exact selected setup and explicit owner GO still apply. This scope note authorizes no production action, real-user charging, or Claude spend.

Glossary: **SAST** = static application security testing (lint/typecheck, secret scanning, production hardening, entitlement/quota unit tests, Edge Function tests). **DAST** = dynamic application security testing (running-app checks against the deployed app, local mocked Playwright flows and live deployed flows). **SCA** = software composition analysis (dependency & runtime supply-chain review; distinct critical advisories via `node scripts/sca-osv-gate.mjs` — `osv-scanner` over `pnpm-lock.yaml` — plus runtime warning review).

| RC gate | Name | Blocks tester release? | Maintained regression evidence |
|---|---|---|---|
| Gate 1 | Product truth | Yes | `pnpm rc:gate:1:product`, `CI - Test Audit`, Private-only contract tests, active-trial and paid-continuation journeys, real-device Private proof, deployed canary |
| Gate 2 | SAST / code review | Yes if P0 found | `pnpm rc:gate:2:sast`, `pnpm quality`, `pnpm test:edge`, entitlement/webhook/provider-denial tests, env/test-mode tests, secret scan, production hardening |
| Gate 3 | DAST / running app | Yes if P0 found | `pnpm rc:gate:3:dast`, live Playwright against production URLs and Supabase Edge Functions |
| Gate 4 | SCA / dependency review | Yes only for critical exploitable risk | `node scripts/sca-osv-gate.mjs` (`osv-scanner` over `pnpm-lock.yaml`) + GitHub Actions/runtime warning review |
| Gate 5 | UX smoke | Yes if onboarding/core flow is unusable | Canary, primary/user-feature/error-state E2E, Private setup and real-device/mobile layout proof |

### Gate 1 — Product truth

Prove the product promises one Private Practice product: active-trial and paid users receive identical Private capabilities; exact expiry closes the product and saved work (History/Progress/export) while account, billing, payment and deletion stay reachable; no alternate customer engine or retired sample/quota gate exists; Open Mic is primary and Focus Points is isolated; transcript/save/History/Progress/export agree; and all customer, tester, legal, and marketing copy matches.

**STT corpus policy.** Deterministic fake-device fixtures prove code correctness for the Private pipeline. Controlled real-microphone/device runs prove product readiness. Neither substitutes for the other. Accuracy, opening/tail, finalization, persistence, and filler-value evidence must use the provenance and comparability rules in `STT.md`.

### Gate 2 — SAST / code review

Prove code-level controls are fail-closed and secrets/test branches do not leak into production. Required evidence includes: provider-token customer denial before any provider call; Private-only production allow-list; retired sample/usage values cannot authorize or deny; entitlement uncertainty denies creation/analysis; exact checkout identity and approved-price validation; webhook replay, collision, terminal convergence, and least-privilege database access; test/E2E policy cannot compile into production; exact-origin CORS; secret scanning; race/zombie protection; custom-word regex safety; and denied microphone permission. Gate command set:

```bash
pnpm quality
pnpm rc:sast:secrets
node scripts/rc-production-hardening.mjs
pnpm test:edge
pnpm exec vitest run --config frontend/vitest.config.mjs --coverage.enabled=false \
  frontend/src/config/__tests__/env.test.ts \
  frontend/src/constants/__tests__/subscriptionTiers.test.ts \
  frontend/src/hooks/__tests__/useSessionLifecycle.test.tsx \
  frontend/src/services/transcription/__tests__/TranscriptionPolicy.test.ts \
  frontend/src/services/transcription/__tests__/TranscriptionService.race.test.ts \
  frontend/src/services/transcription/__tests__/TranscriptionService.zombie.test.ts \
  frontend/src/utils/__tests__/fillerWordUtils.test.ts \
  frontend/src/hooks/useSpeechRecognition/__tests__/integration.test.tsx
```

### Gate 3 — DAST / running app

Prove the deployed/running app behaves correctly against real Edge Functions, auth, Stripe, entitlement state, and live persistence. Required live evidence: primary active-trial and secondary paid-continuation Private journeys; exact server-authoritative trial start/expiry boundaries and client-clock tampering negative; expired create/record/save/analyze denial and closed history/progress/export, with account/billing-management/payment/deletion retained and paying restoring the same saved work; customer engine allow-list exactly `private`; provider-token denial without a provider call; exhausted legacy sample fields and usage beyond former thresholds cannot deny an entitled user; **exact-origin CORS** (`cors-exact-origin.live.spec.ts`, in `pnpm rc:dast:live`) — approved origins echo exactly while hostile lookalikes, wrong protocols, unapproved ports, and localhost lookalikes receive 403 with no `Access-Control-Allow-Origin`; non-skipping/fail-closed configuration; Stripe checkout/webhook identity, approved-price, idempotency, terminal convergence, and retry behavior; custom-filler persistence; account-wide recording mutex; denied mic permission; refresh/recovery with saved History/Progress intact; and deployed merge-SHA canary equality. Gate command set:

```bash
pnpm rc:dast:local
pnpm rc:dast:live
```

### Gate 4 — SCA / dependency review

Prove no known critical exploitable dependency/runtime risk blocks release: `node scripts/sca-osv-gate.mjs` (`osv-scanner` over `pnpm-lock.yaml`, failing on any distinct un-ignored CRITICAL). Release rule: a critical runtime exploit with an available safe fix blocks tester release; non-critical advisories and GitHub Actions runtime deprecation warnings are P2 unless they break CI/deploy or expose secrets; do not churn dependency majors during the final release window unless it is a real P0/P1. The current documented SCA suppression (GHSA-5xrq, Vitest UI) and the history of migrating this gate off the retired `pnpm audit` endpoint — with the `osv-scanner` scan proving zero distinct un-ignored criticals — are recorded in `OPERATIONS_AND_SECURITY.md`.

### Gate 5 — UX smoke

Prove a normal human tester can understand the Private Practice path, start recording, see meaningful states, recover from common failures, and understand the saved result. Required evidence: reachable Practice entry; Open Mic primary and Focus Points optional; no customer engine selector, sample countdown, quota upsell, or Pro-as-a-different-product copy; actionable errors; understandable Private first-use setup; responsive single-column session shell at 320/375/390px and desktop at 1024/1280/1440px with no horizontal overflow; correct mic → transcript → Progress → coaching order; Focus Points → Open Mic isolation; and one post-save status surface with persistent review action and no duplicate toast. Automated UX smoke is green when `pnpm rc:gate:5:ux` passes; subjective copy polish stays P2 unless it makes onboarding or the core loop unusable. **UX review screenshots are ephemeral layout aids (`retention-days: 1`), never STT/product-truth evidence.**

### Named STT gate artifacts

The STT binary gates fold into their parent RC gates with named content-safe artifacts (current posture lives in `RELEASE_STATUS.md`; stable requirements live here and in `STT.md`): active-trial Private journey; paid-continuation Private journey; Private lifecycle/setup/finalization evidence; exact-session save/reopen/History/Progress proof; custom-word analytics proof; PDF export parity; and Session Status UX. Every artifact records the source and deployed SHA, account class, device/browser, model/runtime, recording duration, sanitized lifecycle timings, and pass/fail. No alternate-engine or provider-token artifact can substitute for either customer journey.

---

## 4. Observability API readback

The manual `ops-health.yml` selection `mode=ingest-proof` and proof script `scripts/live-observability-proof.mjs` prove the observability providers are reachable and correctly credentialed. Required GitHub repository **secret names** (values live only in the secret stores; scopes catalogued in `OPERATIONS_AND_SECURITY.md`): `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `POSTHOG_PROJECT_API_KEY`, `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID`, optional `POSTHOG_API_HOST` / `POSTHOG_INGEST_HOST`, and `OBSERVABILITY_SMOKE_SECRET`. Required Supabase Edge Function secret names: `SENTRY_DSN` and `OBSERVABILITY_SMOKE_SECRET` (must match the GitHub repository secret). The Sentry token must read project events; the PostHog personal token must run project queries; the `observability-smoke` function must be deployed. Green evidence:

```text
LIVE_OBSERVABILITY_API_EVIDENCE {
  frontendSentry.apiConfirmed: true,
  edgeSentry.apiConfirmed: true,
  posthog.apiConfirmed: true
}
```

Current run IDs and pass/fail live only in `RELEASE_STATUS.md`.

---

## 5. Release workflows & commands

| Workflow | Trigger | RC role | Keep? |
|---|---|---|---|
| `ci.yml` / CI - Test Audit | Push, PR, manual | Everyday correctness: prepare, unit shards, unit coverage, Edge tests, build, health, E2E shards, Lighthouse advisory, report. | Required baseline. |
| `production-release.yml` → reusable `deploy-supabase-migrations.yml` for Edge | Deliberate manual dispatch on `main` | Separately authorized frontend or Edge promotion requires `deploy_production=true`, the exact qualified current-main SHA, passing release-policy checks, and `RELEASE <operation> AT <exact SHA>` confirmation. A **frontend-only** release runs in the `production-frontend` environment (main only, no required reviewer; PO 2026-11-29 "I do not want any clicks"), after a fail-closed check of that environment's branch policy; every Edge, account-closure, readiness and migration operation stays on the reviewer-gated `production-db`. The Product Owner's approval is still required before dispatch. The environment's main-only branch rule is **not** machine verification of that approval; a machine-checkable approval record is the named follow-up. | Production promotion route. |
| `deploy-supabase-migrations.yml` | Manual or reusable call | Separately confirmed migrations/secrets operations; migration apply remains forward-only and requires the `DEPLOY` confirmation input. Its direct manual dispatch also exposes an Edge route: `operation` defaults to `edge-functions`, which needs neither `DEPLOY` nor the typed `RELEASE edge-functions AT <SHA>` (that confirmation belongs to the `production-release.yml` wrapper). The direct Edge route still requires dispatch from `main`, `deploy_production=true`, the exact qualified green current-main SHA, and its `production-db`-environment prerequisite jobs: the T2 release verification and deletion-drain authority invalidation before any deploy. It is not the selected promotion route: its availability grants no permission, and any use needs separate Product Owner authorization. | Yes. |
| `canary.yml` | Daily schedule, Monday billing schedule, manual active-trial diagnostic; no push trigger | Binds to the served release and checks read-only database readiness without a reviewer click before the active-trial smoke. Database changes still use the protected apply workflow. Monday also runs Stripe test-mode billing qualification; this is not live paid continuity. | Yes. |
| `rc-gates.yml` | Manual | Runs the five explicit RC gates; existing model-comparison authorization remains separate from specialist evidence. | Yes. |
| `specialized-release-proofs.yml` | Manual | Select exact-release Private recording/sign-in, the live matrix, or service-level evidence. No default proof and no RC comparison authority. | Explicit release-time proof only. |
| `ops-health.yml` (`mode=ingest-proof`) | Manual | Independent Sentry/PostHog API readback; no canary-result reuse. | Release-time / advisory by launch scope. |
| [Archived v4 smoke](./archive/workflows/private-model-smoke.yml) and [browser proof](./archive/workflows/v4-browser-proof.yml) | None | Historical dormant-v4 proof; no scheduled or manual GitHub Action remains. | Not release evidence. |
| `model-downselection-authority.yml` | Manual, separately authorized evidence readback | Attests the readback for a completed, commit-bound evidence packet. It does not run benchmarks, select a model or activate production. | Not a substitute for model comparison, release qualification or activation. |
| Archived Stress and Endurance | None | Historical backend stress and browser endurance evidence; use the current Quality commands for investigation. | Not a scheduled release signal. |
| `setup-test-users.yml` | Manual | Test-user provisioning. | Utility, not a gate. |
| `review-qualification.yml` (fed by `review-event.yml`) | `workflow_run` after CI - Test Audit or Review Event; PR comments | Re-qualifies the exact PR head after review activity without restarting CI (#1573). `review-event.yml` only marks that review activity happened: no permissions, no checkout, and nothing trusts its result. | Required merge qualification. |
| `apply-exact-allowlisted-migration.yml` | Manual | Requires an explicit operation selector. Applies one checked-in, allowlisted migration target or runs one guarded legacy operation per dispatch, with `deploy_production` off by default. Ordering, hashes and classification keep every unselected pending migration invisible to apply. A source merge never authorizes a dispatch. | Production migration path; each dispatch separately authorized. |
| `diagnostics.yml` (`merge-train-plan`) | Manual | Read-only pilot of a serial merge train (PO approval 2026-12-05). Reports what a train would do next for PRs labelled `merge-train`; its token has no write scope, and its approval input is hypothetical, not authenticated approval. | Pilot; not a merge path. |

**Merging.** A Product Owner-approved merge runs through `scripts/pre-merge-gate.mjs` (procedure: `.agent/workflows/pr-merge-workflow.md`). At the moment of merge it re-reads live review-thread state and the age of the review receipt, and invokes the merge only if both hold. When both hold, it **does** merge, so it is never a dry check.

The test files that each gate/workflow enforces (RC-counted ledgers) and the script inventory live in `QUALITY.md`. Deployment mechanics: an Edge-path push to `main` can trigger `deploy-supabase-edge-release.yml`, but its deployment job is disabled; source integration does not authorize or perform an Edge deployment. A frontend- or docs-only merge does not trigger this caller. Deliberate production promotion uses `production-release.yml` with separate Product Owner authorization, `deploy_production=true`, the exact qualified current-main SHA, passing release-policy checks, and the exact operation confirmation. For a separately authorized Edge operation, the reusable workflow deploys every function in its reviewed list; disclose that complete list and verify its live readbacks; a merge receipt is not deployment evidence. Backend migrations are **forward-only** through the separately dispatched exact allowlisted migration operation after a read-only preflight. **No down-migrations exist** — consistent with the Forward-Fix doctrine. Canary execution follows the current scope in `OPERATIONS_AND_SECURITY.md`: the scheduled product lane is active-trial, weekly billing qualification is test-mode, and genuine paid-continuation proof remains separately authorized. Account email identifiers are Variables; passwords are Secrets. An unavailable migration or required observation is HOLD, never product PASS. The deployed release identity is `window.__APP_RELEASE__` (injected from `VERCEL_GIT_COMMIT_SHA`; the `__BUILD_ID__` JS define was removed in #1027 so the volatile SHA never rotates chunk hashes) — verification detail is in `OPERATIONS_AND_SECURITY.md`.

---

### 5.1 Default-off integration and served-release binding

The selected release policy separates serial source integration from production promotion.
The workflow mechanics in §5 describe the installed default-off source controls and deliberate
promotion route; they do not certify provider settings or the served-release variable.
Verify actual source and provider trigger posture before landing any PR; source controls
alone do not establish safe provider bootstrap or grant production permission.
Until the bootstrap is safe, keep landings **HOLD** and
continue independent source/tests/documentation work.

**Integration order.** Finish the increment and its new feature/regression tests; obtain
applicable runtime/test evidence and ordinary `ci.yml` full-evidence PASS on the exact
candidate head; then obtain independent review of that head. Separately verify that the
production mutation route remains OFF: `deploy_production=false` skips the production
policy/validation/deployment jobs and supplies no test or full-evidence PASS. The ordinary
CI workflow has no `deploy_production` input. Review-dependent qualification follows the
review and must also be green before merge. Land one protected, latest-main PR at a time,
verify main green, then advance the queue. A changed, rebased or conflict-resolved head
requires renewed tests and review. Documentation-only work needs applicable documentation
checks and independent review; workflow/configuration behavior is not a documentation-only
exception. A no-deploy merge is source integration, not a production release or live proof.

**Bootstrap prerequisite.** Before the first gate landing, the responsible operator must
establish an explicitly authorized way to prevent unintended production deployment under
the *existing* Actions and Vercel Git/build triggers. Adding a false-default workflow input
does not itself control Vercel's separate Git integration. Identify the exact settings or
bootstrap operation, its operator, authority and readback; missing evidence keeps landing
**HOLD**. This procedure grants no settings or production permission.

The scheduled-monitor binding is read at run time, not maintained by hand. Each canary run reads
production's `window.__APP_RELEASE__` from the canonical production page and requires exactly one
marker carrying a full lowercase 40-character SHA. Because the page is public and the canary checks
that SHA out in the job that holds the database password, the value is accepted only when GitHub
confirms it is a commit already on `main` (equal to or an ancestor of `main`). Anything else is
**HOLD** with a named reason: `production-unreadable` (page down, no marker or more than one),
`served-sha-invalid` (the marker is not a full SHA) or `served-not-on-main` (another branch or a
fork, or GitHub could not confirm it). No repository variable is involved; the former
`PRODUCTION_RELEASE_SHA` variable is retired and nothing reads it.

**Promotion and advancement.** App is the selected production release operator. For an
explicitly authorized promotion, select one exact qualified, independently reviewed,
main-green SHA and the bounded operation. `deploy_production=true` expresses that selection;
it does not replace separate frontend/Edge/migration/secrets/provider/account permissions,
existing confirmations, drain invalidation or mandatory operation readbacks.

1. Record the intended candidate SHA, operation, authorizations and prior verified binding.
   Check current main/qualification and reject drift before any production action.
2. Execute only the separately authorized promotion scope through the installed gated route.
   Preserve the workflow/run attempt, source identity and terminal results.
3. For a frontend promotion, independently observe the served frontend identity; require exact
   equality to the intended SHA and successful readbacks for every selected operation. A frontend
   SHA alone does not prove Edge generation/configuration, database state or account outcomes.
   A backend-only operation requires its own exact-source/runtime readbacks and does not advance
   the frontend binding to an unserved commit.
4. No binding needs advancing: the next scheduled canary reads the newly served release itself.
5. Record the UTC observations, intended/observed SHA and linked run/receipts in
   `RELEASE_STATUS.md`. Scheduled monitoring binds to the release production actually serves;
   unserved later main commits retain their own CI evidence and are never canaried in its place.

**Failure and recovery.** Failed, cancelled, partial or uncertain promotion, or a failed/mismatched
served readback, yields **HOLD** for the release. The canary keeps testing whatever production
actually serves, so a partial promotion is visible as the old (or unexpected) served SHA rather
than hidden behind a stale variable. Preserve failure history and request the precise authorized
recovery step; no automatic retry, rollback or permission bypass is implied.
An unreadable, malformed or off-main served identity must never silently use latest main or
produce green qualification. Preserve daily/weekly health visibility and mark unavailable
product evidence unexecuted. Serving the expected SHA does not close live/human acceptance.

---

## 6. Evidence freshness & Same-SHA rules

Each release gate is green only when its definition of green is backed by a **named artifact a reviewer can inspect without relying on operator memory**. The active artifact is always the latest complete passing run; if a newer run fails any required criterion, the parent gate returns to red until a later complete run passes every criterion. Every artifact update must record `Last updated by: [initials] [date] [artifact path]`. Combined with the same-SHA rule (§2), the practical release rule is: the latest evidence for each blocking gate must be green on the same commit SHA, and **every merge to `main` resets the signoff clock** (final-SHA freshness).

---

## 7. Private-only launch support, GO/HOLD, and recovery

> **Conditional procedure — not the current release gate.** This section applies only to a
> Private-only release candidate after all of these prerequisites are recorded: #1254 / PR #1269
> is independently accepted, merged, and deployed; the canonical product authorities and tester
> contract are reconciled to that deployed behavior through their owning work; and
> `RELEASE_STATUS.md` records the resulting deployed/main identities and product posture. Until
> then, this section must not be used to GO or HOLD the current product. It does not duplicate or
> authorize #1254 implementation or authority changes.
>
> Current posture, release-window names, run IDs, intended SHA, deployed SHA, prerequisite
> dispositions, and the final GO/HOLD decision live only in `RELEASE_STATUS.md` and the
> release-window record. Nothing in this section authorizes a merge, deploy, migration,
> configuration change, data write, tester invitation, or production rollback.

### 7.1 Non-negotiable operating rules

1. **Private is the only customer transcription path.** Browser, Native, Cloud, Guided, and a Private sample are not recovery paths. Do not expose, enable, recommend, or
   silently select a retired engine or product mode to contain an incident. If Private cannot
   support a trustworthy take, stop the affected journey and HOLD the launch.
2. **Establish identity before diagnosis.** Read the canonical production host from
   `RELEASE_STATUS.md`; read the deployed commit from the live page's `window.__APP_RELEASE__`;
   read the intended commit from GitHub `main`. Unknown or unequal identities mean HOLD. A merge,
   successful Vercel job, or green historical run is not deployed-SHA proof.
3. **Preserve user work and privacy.** Never ask for, copy, log, or attach speech audio or transcript
   text during ordinary triage. Never discard a recovery draft or saved session to make an error
   disappear. A suspected wrong-account read, speech-content leak, or save loss is S1 until disproved.
4. **Forward-fix migrations.** Production migrations are forward-only. Never treat `migration
   repair`, a down migration, a restored old function body, or an ad-hoc data edit as routine
   rollback. A corrective migration and any production application each require separate Product
   Owner authorization and their own dry-run, rollback/containment note, and exact-scope evidence.
5. **Every production mutation is separately authorized.** This includes frontend or Edge rollback,
   config/flag changes, secret changes, scaling, connection termination, data repair, refund, and
   retention cleanup. Diagnosis and read-only verification do not authorize the write.
6. **Billing response is phase-aware.** Before separately authorized commercial activation,
   checkout and paid entitlement remain fail-closed; unexpected reachability is S1/HOLD. After
   activation, the validated $10/month checkout and paid continuation are expected. HOLD for an
   unauthorized activation, wrong or uncertain price, identity mismatch, entitlement drift, trial
   extension, failed expiry enforcement, or a customer entitlement outside Private—not merely
   because the authorized paid path is reachable.

### 7.2 Release authority and ownership

The release-window record must name a primary, backup, acknowledgement channel, and handoff time for
every row before GO. One person may fill multiple roles, but no role may be implicit.

| Role | Owns | May decide without additional authorization |
|---|---|---|
| Product Owner | final GO/HOLD; each production mutation; customer promise changes | HOLD, or authorize one precisely scoped action |
| Release commander | cadence, decision log, exact-SHA ledger, handoffs | HOLD and convene owners; never infer GO |
| Engineering owner | code diagnosis; forward-fix or rollback proposal; verification plan | read-only diagnosis and source changes |
| Operations/Security owner | Vercel/Supabase/config/runtime readback; security containment advice | read-only inspection and recommendation |
| Support/Privacy owner | sanitized Report Issue queue; affected-user communications; privacy escalation | redact/restrict an incident record; escalate to S1 |
| Quality/device owner | exact-head gates; real-device before/during/after checks; regression reproduction | return evidence or recommend HOLD |

### 7.3 Severity and stop-launch thresholds

| Severity | Definition | Initial acknowledgement | Required launch action |
|---|---|---:|---|
| **S1** | Trust, privacy, authorization, or data-integrity risk; cross-account data; speech-content exposure; confirmed save loss; unauthorized or contract-invalid billing/entitlement | 5 minutes | Immediate HOLD; contain read-only while the Product Owner selects any mutation |
| **S2** | Core Private Practice Loop broadly unavailable or materially wrong: auth, setup, record, finalize, save, History/Progress/PDF, or supported mobile layout | 15 minutes | HOLD the affected cohort; no workaround through a retired product path |
| **S3** | Narrow degradation with a safe, Private-only workaround and no trust/data risk | 1 business hour | Record owner and deadline; GO only if the Product Owner explicitly accepts the residual risk |
| **S4** | Cosmetic or low-impact defect outside the core journey | Triage in release window | Queue a forward fix; does not independently force HOLD |

HOLD immediately when any of these is true:

- intended `main` SHA, deployed `window.__APP_RELEASE__`, or the SHA covered by terminal gate evidence
  is missing or unequal;
- any S1 exists, or any S2 affects the launch cohort;
- any retired transcription path, rehearsal variant, or time-limited preview promise is customer-visible or reachable; or
  checkout/paid entitlement is reachable before activation or violates the approved commercial contract;
- Private setup/record/finalize/save cannot complete without losing recoverable work;
- auth isolation, History ownership, Progress comparability, PDF truth, or retention behavior is
  unverified or contradicts the shipped contract;
- the session shell has horizontal overflow, hidden controls, or the wrong mic → transcript → progress
  → coaching order on a required 320/375/390px device;
- a required exact-head gate is red, skipped, absent, stale, or still running;
- a release role, backup, communication path, rollback target, or authorization owner is blank.

### 7.4 Sanitized Report Issue triage

The report row deliberately contains user-written title/description and optional transcript/audio
fields. Treat those columns as restricted content, even when the submitter opted in. Start with the
structured, content-free envelope only:

- report row id; category; severity; created timestamp;
- canonical route/page key/practice surface/issue-area slug;
- release id, runtime state, Private engine token, viewport, and Sentry event id;
- session id only inside the access-controlled source system when ownership-safe linkage is necessary.

Do not include `title`, `description`, `transcript_excerpt`, `audio_attachment_note`, raw `user_id`, raw
email, raw URL/query/fragment, or user-agent strings in tickets, chat, dashboards, screenshots, or
shared artifacts. Do not claim a report or telemetry identity is pseudonymous unless the deployed
implementation has separately proven that property. If free text must be inspected to resolve the
speaker's request, the Support/Privacy owner does so in the restricted source, records only a redacted
error category externally, and never copies speech content.

Triage sequence:

1. Pin the report to the deployed release and sanitized route. SHA mismatch → HOLD and classify as
   release identity/configuration, not a user-content problem.
2. Correlate by Sentry event id, release, route, error code/fingerprint, and bounded timestamp. Query
   Edge logs by request id/status only. Do not search providers by email, transcript, or audio.
3. If a database read is necessary, select the minimum non-content columns and keep raw identifiers
   inside the authorized query surface. Never select transcript text for ordinary support triage.
4. Choose the matching decision tree below, assign severity, and record the evidence source, owner,
   containment state, and next decision time.
5. Respond with status and a Private-only safe next step. Never ask the speaker to submit speech
   content to make diagnosis easier.

### 7.5 Private Practice Loop decision trees

Each tree is **symptom → content-free checks → safe containment → decision**.

| Surface | Content-free checks | Safe containment | GO/HOLD rule |
|---|---|---|---|
| Frontend/release identity | canonical host; live `window.__APP_RELEASE__`; intended `main`; Sentry release; asset/preload error | ask affected user to stop the take; preserve any recovery draft; propose an authorized known-good frontend rollback or forward fix | unknown/mismatched SHA, blank screen, or stale incompatible assets → HOLD |
| Authentication | provider health; response/error class; route/release; ownership-safe synthetic account proof | pause new invitations; preserve existing sessions; do not bypass auth or alter entitlement | broad sign-in failure, account enumeration, or cross-account access → HOLD (S1 for isolation risk) |
| Private setup | model asset HTTP status; setup state; device/browser class; release; no audio | show an honest unavailable/retry state; stop new takes on affected devices | no trustworthy Private path → HOLD; never offer Browser/Cloud |
| Record | permission state; recorder/runtime state; duration/heartbeat; viewport; error code | keep the recovery draft; allow a clean Private retry only after the recorder is idle | widespread start/stop failure or concurrent-capture risk → HOLD |
| Finalize | state transition timestamps; bounded processing state; error code; release | keep the local recovery draft and honest Finalizing state; do not fabricate completion | stuck or false-complete finalization for cohort → HOLD |
| Save | session id/status, save response, recovery-draft presence; never transcript text | preserve retryable work; retry the same save path without creating duplicate truth | confirmed loss, wrong-owner row, or duplicate terminal record → HOLD/S1 |
| History / Progress / PDF | owned session ids; attribution/comparability status; stored recommendation id; PDF generation status | withhold the derived claim that cannot be proven; retain the saved source session | wrong-account data → S1; invented comparison/action or materially false PDF → HOLD |
| Retention | deployed migration history; function/trigger definitions; row counts/states without content | stop cleanup and new retention mutations; preserve evidence; use only the actually deployed contract | unexpected deletion/exposure or an unverified retention promise → HOLD/S1 |
| Mobile | 320/375/390px before/during/after; horizontal overflow; focus order; mic → transcript → progress → coaching | pause affected device cohort and give status only | core control hidden, clipped, reordered, or horizontally unreachable → HOLD |

### 7.6 Containment and rollback matrix

Prefer the smallest forward fix that preserves data and product truth. Before requesting a mutation,
record: exact current identity, exact proposed target, file/config/data scope, expected automatic side
effects, verification, abort condition, and owner authorization.

| Lever | Preparation (read-only/source-only) | Authorized execution | Required readback |
|---|---|---|---|
| Frontend | resolve an immutable prior Vercel deployment already proven compatible; compare its commit and config contract | Product Owner authorizes Vercel rollback/redeployment | canonical host serves expected `window.__APP_RELEASE__`; auth and one Private setup→record→finalize→save smoke pass |
| Edge | diff every affected function and shared dependency against the exact qualified current-main target; disclose the complete reviewed function list; the push caller's deployment job is disabled | Product Owner separately authorizes the exact Edge operation through `production-release.yml` with `deploy_production=true`, `expected_head_sha`, passing release-policy checks, and `RELEASE edge-functions AT <exact SHA>` confirmation; never bypass auth/JWT/CORS to restore service | function versions/logs, denied unauthenticated requests, exact-origin CORS, and affected Private/save contract pass |
| Migration/database | produce an additive corrective migration; run dry-run and PostgreSQL-version proofs; document data scope and rollback/containment SQL | Product Owner separately authorizes application; never use migration-history repair as data rollback | production migration history, definition/ACL/search-path checks, positive/negative behavior, scoped row-integrity proof |
| Config/secret/flag | identify the authoritative storage home and exact old/new value class without printing a secret | Product Owner authorizes one named mutation; frontend build-time flags require a separately authorized deploy | runtime reports intended safe state; Private-only, billing-closed, v4-off, exact-origin behavior rechecked |
| Billing | identify the authorized commercial phase; inspect sanitized checkout, price, identity, trial, subscription, and entitlement status/counts | before activation, keep checkout closed; after activation, repair only through an authorized Stripe-authoritative path; no charge, refund, entitlement edit, or activation without written Product Owner authorization | before activation the endpoint remains fail-closed; after activation exact $10/month identity, paid continuation, cancellation/lapse, trial expiry, and Private-only entitlement agree |
| User data/retention | define the smallest ownership-safe query and reversible containment; exclude speech content | Product Owner authorizes any write or deletion | exact marked scope changed, unaffected rows unchanged, and no orphan/over-delete remains |
| Communications | prepare status, affected surface, safe next step, and next update time | Release/Support owner sends approved content-free notice | decision log links the sent notice and timestamp |

There is no routine emergency command that skips evidence or authorization. In particular, do not
deploy an improvised hard-coded Edge function, revert a migration body, terminate database sessions,
or change a production flag merely because the incident is severe. Severity shortens the decision
clock; it does not remove the safety boundary.

### 7.7 GO/HOLD checklist

The release-window record copies this checklist and records evidence links, not just checkmarks.

**Before GO**

- [ ] #1254 / PR #1269 is accepted, merged, deployed, and its Private-only behavior is reconciled
      across the canonical product authorities and tester contract; `RELEASE_STATUS.md` records the
      actual deployed/main identities and posture.
- [ ] Canonical host, intended `main` SHA, live `window.__APP_RELEASE__`, and exact-head terminal gate
      SHA are present and equal.
- [ ] Release commander, Product Owner, Engineering, Operations/Security, Support/Privacy, and
      Quality/device primary + backup + acknowledgement channel are filled.
- [ ] Signup, Practice, Pricing, Analytics, Terms/Privacy, and tester copy agree on one complete
      Private-only product: 30 days free, then $10/month for the same product; retired engine,
      preview-entitlement, and usage-quota product claims are absent.
- [ ] Auth and one Private setup → record → finalize → save → History/Progress/PDF journey pass on
      the deployed release without inspecting real speech content.
- [ ] Required mobile before/during/after checks pass at 320, 375, and 390px; desktop checks pass at
      the release-required widths.
- [ ] The commercial phase is explicit: before activation billing remains fail-closed; after
      activation the exact $10/month checkout and paid continuation pass. Private v4 remains off;
      CORS and database privileges match their separately reviewed security contracts.
- [ ] Actual deployed retention behavior and user-facing retention wording agree; source-only,
      unapplied migrations are not presented as production policy.
- [ ] One tabletop and one non-destructive rollback drill are recorded; proposed rollback targets,
      owners, abort conditions, and verification are explicit. For the free pilot this read-only
      drill is the rollback gate; the live rehearsal in §7.9 is post-MVP.
- [ ] Required telemetry/ops-health evidence is sanitized and green; no claim of pseudonymous identity
      is made without proof.

**During the window**

- [ ] Report Issue, Sentry, ops-health, Edge, auth, and save signals are checked on the release SHA at
      the agreed cadence using content-free fields.
- [ ] Each incident has severity, owner, acknowledgement, next decision time, and GO/HOLD effect.
- [ ] No production mutation or tester expansion occurs without its separately recorded authorization.

**After the observation window**

- [ ] One deployed Private Practice Loop and its owned History/Progress/PDF readback remain truthful.
- [ ] No S1/S2 is open; no release-identity, auth, retention, security, billing, or privacy anomaly is
      unexplained.
- [ ] Product Owner records GO, HOLD, or rollback as an explicit decision. Unchecked means HOLD.

### 7.8 Rehearsal and evidence

Rehearse at least: deployed-SHA mismatch, Private setup outage, save/recovery failure, wrong-account
History read, retention anomaly, mobile clipping, and an unexpected paid/retired-product surface. The
non-destructive rollback drill must resolve and inspect an immutable target, enumerate changed
frontend/Edge/migration/config surfaces, state the exact authorized command or dashboard action, and
stop before mutation. Record the drill and tabletop under `product_release/evidence/`; a source-only
exercise proves operator readiness, not that production was changed or that the release is GO. The
later live rehearsal that does change production is defined in §7.9.

Communication cadence for S1/S2: acknowledge internally at the severity target; publish an approved
content-free investigating notice by 15 minutes if customer impact continues; record the next update
time; at 60 minutes without safe mitigation, remain HOLD and explicitly postpone expansion. Never
promise a recovery time that the Engineering and Operations owners have not accepted.

### 7.9 Live rollback rehearsal (post-MVP)

Product Owner decision, 12 December 2026: for the free pilot, the non-destructive drill in §7.7/§7.8
satisfies the rollback gate. A live rehearsal that actually changes production is required after MVP
and is tracked in [#2040](https://github.com/relativityE/speaksharp/issues/2040). This section defines
it; it does not authorize it. Each execution needs its own Product Owner authorization naming the exact
current and target deployments, plus Release owner sequencing.

1. **Prepare (read-only).** Resolve the current served frontend and an immutable prior Vercel deployment
   already proven compatible, per the Frontend row of §7.6. Confirm no Edge, migration, or flag change
   lies between them; if one does, stop, because this rehearsal covers the frontend only. Record both
   identities, the expected readback, the abort condition, and who executes.
2. **Roll back (timed).** Start the clock and promote the prior deployment through the authorized
   control. Read back the canonical host until it serves the prior `window.__APP_RELEASE__`, then check
   sign-in and one Private practice page load.
3. **Roll forward (timed).** Promote the original deployment again and repeat the same readback against
   the original identity.
4. **Record.** Log each leg's duration, both readbacks, and any deviation under
   `product_release/evidence/`, linked from #2040. Record the result as PASS, PARTIAL, or FAIL; a
   rehearsal is never a GO.

**Abort:** if the rollback target's readback does not match within the agreed window, or sign-in or the
Private page fails on it, restore the original deployment, verify it with the same readback, and record a
FAIL. If restoring or verifying the original itself fails, do not attempt another promotion: record a
FAIL, stop all further promotions, and escalate to the Release owner. When Vercel Instant Rollback is
used, also verify that normal production-domain assignment was restored, not only that the page loads.
Do not attempt Edge, database, or flag changes during this rehearsal.
