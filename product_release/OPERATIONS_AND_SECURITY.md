## Account-exit policy boundary

See the [account-exit policy boundary](./ENTITLEMENTS_AND_BILLING.md#account-exit-policy-boundary) for the account deletion, cancellation, and settlement rules.

**Status:** Authoritative (SSOT for env/secrets/config catalog, rotation, paid-path activation controls, ops health, SCA exceptions, and security rules)
**Owner:** Operations / Security (relativityE)
**Last Reviewed:** 2026-12-29 (source reconciliation; independent review pending)
**Last Verified:** 2026-12-29 (bounded source reconciliation at `7ac19e0c`; deployed status and actual evidence remain in RELEASE_STATUS.md).
**Applies To:** The SpeakSharp beta platform's operational surface — environment configuration, secret handling, paid-path activation gating, operational health, dependency-audit exceptions, and runtime security rules.
**Class:** Procedure.
**Authority:** The source for the environment-variable catalog (names × scope × storage home), secret inventory & rotation procedures, the paid-path activation controls & gating architecture, operational-health checks & their security rules, the documented SCA suppressions, and the operational security rules.
**Not Authoritative For:** current release/ops posture, run IDs & SHAs (→ `RELEASE_STATUS.md`); the release gates & workflows (→ `RELEASE_PROCESS.md`); the quality/test estate (→ `QUALITY.md`); tier/entitlement/pricing policy (→ `ENTITLEMENTS_AND_BILLING.md`); the authoritative-source & retention ADRs and structural invariants (→ `ARCHITECTURE.md`); dated audit evidence (→ `EVIDENCE_INDEX.md`); tester administration (→ `TESTER_OPERATIONS.md`).
**Supersedes:** `LAUNCH_ENV_CHECKLIST.md`, `ENV_INVENTORY.md`, `SECRET_ROTATION_RUNBOOK.md`, `PAID_OPS_HARDENING_RUNBOOK.md`, `OPS_HEALTH_DASHBOARD.md`, `SCA_EXCEPTIONS.md` (interim sources; archived at documentation closeout per `DOC_MIGRATION_LEDGER.md`).
**Evidence Sources:** `DOC_MIGRATION_LEDGER.md` §3.G extraction mapping; the `backend/supabase/functions/*`, `frontend/src/*`, and `.github/workflows/*` paths cited inline; the live consoles (Vercel / GitHub / Supabase) which remain authoritative for actual values.

## Current operating contract — 29 December 2026 (source)

- Keep production payments OFF until the exact release passes its approved TEST proofs, and the owner verifies LIVE billing settings. Stripe LIVE is only for enrolled real users; TEST credentials, fixtures and listener are isolated. Confirm account, mode, the actual new $10 USD monthly price ID (not its default-product badge), portal cancellation and price interval before activation. The old $9.99 live price was archived; do not use it. No secret values in docs or chat.
- Stripe workers use SDK 23.4.0 and `2026-12-16.endive`. The replacement LIVE destination must be Snapshot, exact project `stripe-webhook` URL, correct mode/version, six event types: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_succeeded`, `invoice.payment_failed`, `charge.refunded`. Create disabled first, verify identity and configure its new signing secret privately, disable the old version without deleting it, verify only the intended endpoint remains active. A signed no-op directly sent to the handler verifies ingress/configuration, not genuine LIVE Stripe delivery or destination event subscriptions.
- Four billing workers must read back effective aligned mode, Price, site and switch; only PO-authorized settings/activation. Payment and deletion switches are independent; paying-customer closure is supported in source, not inferred active. Source exact publication and 15-minute worker-authority safety interval, unchanged deployment versions and one authorized activation are prerequisites. Never resume an uncertain billing opening on a different credential or after its replay bound.
- Full Edge publication in #2335 uses `scripts/publish-edge-functions.mjs`, official Management API `forceBundle=true`, serial verified exact source and metadata, all ten managed functions ACTIVE with advanced versions, provider hash/identity readback. No retries on ambiguous upload; source hashes describe provider metadata, not a locally assumed canonical bundle digest. Account deletion invalidation and four-worker readback remain hard gates.
- Auto coaching uses the reviewed Gemini-first path with bounded Claude fallback, then lower Gemini when applicable; nightly grants remain 4/4/4/2 and exact run-owned. No quota increase or spend authorization follows from the test. Provider/coaching diagnostics contain no speech or advice text. The earlier Claude synthetic-only configuration is a dated receipt, not a description of all current source paths.
- Reviewer account synchronization is distinct from release: mark only configured test identities and the specifically approved profile resets; absent accounts cannot be silently created or counted as a successful run. Verify latest actual state in [release status](./RELEASE_STATUS.md).



# SpeakSharp Operations & Security (v1)

Canonical statement of how SpeakSharp is configured, secured, and kept operationally healthy: the catalog of every environment variable and where it lives, how secrets are handled and rotated, how the paid path is gated and activated, how operational health is monitored, which dependency advisories are suppressed and why, and the runtime security rules.

This is a **documentation** artifact. It records **variable names, scopes, storage homes, and procedures — never secret values, tokens, passwords, customer data, or changing production identifiers**. The live consoles (Vercel / GitHub / Supabase) are authoritative for actual values; reconcile this catalog against them during the launch checklist. It changes no code, secret, configuration, or product behavior.

**Precedence reminder (from `README.md` §1).** **Never trade security for survivability** — a Security Invariant (Level 4) may not be bypassed to restore availability (Level 5). Silent data corruption is categorically worse than an outage (L3 > L5). Fail-closed is the default posture for every control described here.

---

## 1. Scope & boundaries

This document owns the **operational + security surface**. It routes: the *authoritative-source* and *retention* ADRs and structural invariants → `ARCHITECTURE.md`; the release gates that consume these controls (Gate 2 SAST, Gate 3 DAST, Gate 4 SCA) → `RELEASE_PROCESS.md`; tier/entitlement/quota/pricing *policy* → `ENTITLEMENTS_AND_BILLING.md`; dated audit proof → `EVIDENCE_INDEX.md`; changing run IDs/SHAs/posture → `RELEASE_STATUS.md`. **Secret-handling policy:** report a secret as present/absent only; never paste fingerprints, values, or production identifiers into docs, logs, chat, or commits.

---

## 2. Environment variables & scopes (catalog — names only)

This is the canonical catalog of every environment variable SpeakSharp uses, where each is stored, who consumes it, and its scope. Use it to add new variables, migrate/replicate config, and rotate keys. **Never paste secret values here** — treat the live consoles as authoritative for values.

### Storage homes (legend)

| Home | What lives here | Who sets it |
|---|---|---|
| A. Local root `.env*` (gitignored) | client-public `VITE_*` for local dev/test — Vite's `envDir` (repo root) | each developer |
| B. Vercel Project Env → Production scope | the real production `VITE_*` (incl. live Stripe key) + platform vars (`VERCEL_GIT_COMMIT_SHA`) | product-ops (Vercel UI) |
| C. Supabase Edge Function secrets | all server-side secrets used by edge functions | product-ops (Supabase UI / `supabase secrets set`) |
| D. GitHub Actions secrets/variables | CI/deploy credentials + the sync source that pushes some values into Home C | product-ops (GitHub repo settings) |
| E. Committed templates | root `.env.test.example` only | dev (repo) |

**Loading model (critical).** `frontend/vite.config.mjs` sets `envDir = repo root`, and there is **no root `.env.production`**. At build/dev time Vite loads `.env*` from the repo root (Home A) plus actual `process.env` `VITE_*` (Home B on Vercel). Production billing closure does **not** depend on the Stripe key being absent — Vercel may inject a live publishable key, yet checkout stays closed unless both payment switches are ON (§5). The old `frontend/.env.production` was outside `envDir`, never build-loaded, and has been removed — do not re-add it. Supabase auto-provides `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` into Edge Functions.

**`.env.*` file map.** Minimum tracked set in effect = root `.env.test.example` only. Gitignored per-dev: root `.env`, `.env.test`, `.env.local`. Removed (do not re-add): `frontend/.env.production`, `frontend/.env.test.example`, and the `frontend/.env.development` tracked symlink. `scripts/validate-env.mjs` reads root `.env` + root `.env.test`. **Decisions log:** `ORT-WASM-SAME-ORIGIN = NO` (2026-06-08 — claim boundary stays "no Hugging Face model weights"; ONNX-runtime WASM from CDN is acceptable); `ENV-PROD = REMOVE frontend/.env.production` (2026-06-08; real prod client config = Home B + this catalog).

### 2.1 Client-public `VITE_*` (NOT secrets — shipped in the browser bundle)

Build gate: `env.required` (must be set) / `env.optional` (warn-only), read by `validate-env.mjs`.

| Variable | Required? | Home | Notes |
|---|---|---|---|
| `VITE_SUPABASE_URL` | required | A | Production Supabase project URL. |
| `VITE_SUPABASE_ANON_KEY` | required | A | Public anon key (RLS-guarded). |
| `VITE_STRIPE_PUBLISHABLE_KEY` | optional | B (Vercel only) | Committed empty on purpose (fail-closed). Prod must inject the live publishable key; verify `window.__APP_RUNTIME_CONFIG__.stripeKeyClass === "live"`. Not sufficient alone — also requires `VITE_PAYMENTS_ENABLED=true`. |
| `VITE_PAYMENTS_ENABLED` | optional | B (Vercel only) | Explicit frontend payments kill-switch (P0.1). Default OFF. `arePaymentsEnabled()` is true only when this === `"true"` AND the publishable key is live. Mirrors backend `PAYMENTS_ENABLED`; both must be deliberately enabled to sell Pro. |
| `VITE_SENTRY_DSN` | optional | A | Absent → error monitoring disabled. |
| `VITE_POSTHOG_KEY` / `VITE_POSTHOG_HOST` | optional | A | Analytics; absent → disabled. |
| *(no variable)* — canary classification | n/a | n/a | `traffic_type: canary` is decided by a SERVER-ISSUED Supabase `app_metadata.canary` claim on the account, exactly like the internal-tester claim below. **`VITE_CANARY_ACCOUNT_IDS` no longer exists and configuring it does nothing** — `buildTrafficSignals()` does not read it, so an account relying on that variable falls through to `traffic_type: 'user'` and its automated runs contaminate the customer funnels this classification exists to protect. **Assigning:** service-role `auth.admin.updateUserById(id, { app_metadata: { canary: true } })`. **Removing:** set it `false` or delete the key. **Refreshing:** the claim rides the JWT, so it takes effect on the account's next token refresh or sign-in, not immediately in an open session. |
| *(no variable)* — internal-tester classification | n/a | n/a | `traffic_type: internal_test` is decided by a SERVER-ISSUED Supabase `app_metadata.internal_tester` claim on the account, never by a build-time list. A `VITE_*` list was rejected because every `VITE_*` value is compiled into the public browser bundle, which would publish the tester account ids to every visitor. Set the claim with the service role (admin API); it travels in the signed JWT and a visitor cannot set it through the normal client authentication APIs. That is a narrowing, not a guarantee — this is client-emitted telemetry, so no field in it is unforgeable by someone who controls the browser. `user_metadata` must never be used — it is user-writable, so reading it would let any visitor classify their own traffic as internal. **Assigning:** service-role `auth.admin.updateUserById(id, { app_metadata: { internal_tester: true } })`. **Removing:** set it `false` or delete the key. **Refreshing:** the claim rides the JWT, so it takes effect on the account's next token refresh or sign-in, not immediately in an open session. |
| `VITE_LOG_LEVEL` | optional | A | Client log level. |
| `VITE_ENABLE_SENTRY_TRACING` / `_REPLAY` / `_CONSOLE_CAPTURE` | optional | A/B | Sentry feature flags. |
| `VITE_AUTH_MODE` / `VITE_AUTH_TIMEOUT` | optional | A/B | Authentication configuration. |
| `VITE_ENABLE_INTERNAL_ROUTES` | must be false/absent in prod | B/E | Dev/internal-routes gate. |
| `VITE_GUIDED_WAITLIST_ENABLED` | retired | **INERT — no code reads it** | The waitlist code it gated was removed by #1221 (`4ab9eb62`); nothing in `frontend/src` reads this name. Setting it does nothing. Listed so a stale value is recognised, not re-added. |

**Dev/test-only `VITE_*` — MUST be unset/false in production** (Home E only; any reaching a prod build is a launch blocker): `VITE_TEST_MODE`, `VITE_E2E_MODE`, `VITE_USE_MOCK_AUTH`, `VITE_ALLOW_MOCK_AUTH_IN_TESTS`, `VITE_SKIP_MSW`, `VITE_USE_LIVE_DB`, `VITE_USE_REAL_DATABASE`. **Platform-provided (build time):** `VERCEL_GIT_COMMIT_SHA` (Home B, auto) → injected into `index.html` as the inline `window.__APP_RELEASE__` global → `window.__APP_RUNTIME_CONFIG__.release` + PostHog `release_sha` (PR #1027: not a `__BUILD_ID__` JS define — removed so the volatile SHA never rotates chunk hashes; Sentry release set at runtime from `window.__APP_RELEASE__`).

### 2.2 Server-side secrets (Supabase Edge Functions — Home C; names/scope only)

Rotate per §3. Never commit real values.

| Variable | Home | Consumed by |
|---|---|---|
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | C (auto) | all edge fns / create-user & admin paths |
| `ACCOUNT_CLOSURE_RUNTIME_BINDING` | Private authorized operator environment only | Read only by the manual recovery command `scripts/account-closure-recover.ts`. The deployed `account-closure` worker no longer reads it. |
| `ACCOUNT_COMPLETION_RUNTIME_BINDING` | C — written by `enable-account-deletion` in `production-release.yml`, never by hand | `account-closure`: version1 manifest with `deploymentId`, `context` (candidate SHA, configuration digest, completion schema digest, project, environment) and `scopeDigest`. Prepared only from independently agreeing identity evidence (Management API pin plus the worker's own nonce-bound report) by `scripts/lib/accountCompletionBinding.mjs`; read back from the live worker before anything is enabled. Missing, mismatched or stale makes deletion unavailable, and every redeploy **or saved Edge secret** makes it stale, because Supabase then renews every function's version; presence does not enable deletion. |
| `DENO_DEPLOYMENT_ID` | C — platform-provided, read-only | `account-closure` checks the actual executing worker against the manifest before constructing clients or forwarding bearer authentication. Never invent this value for a local operator command. |
| `ACCOUNT_CLOSURE_RECOVERY_USER_ID` / `ACCOUNT_CLOSURE_RECOVERY_REQUEST_ID` | Private authorized operator environment only | Exact-request inputs for `scripts/account-closure-recover.ts`; never frontend variables, public artifacts or broad account enumeration. Its runtime manifest, `SUPABASE_URL`, service-role credential and read-only Management API access must identify the same verified target. |
| `PAYMENTS_ENABLED` | C | `stripe-checkout` — backend payments kill-switch (P0.1), default OFF; returns `403 payments_disabled` before any Stripe call unless === `"true"` AND `STRIPE_SECRET_KEY` is live. Checkout is closed by the switch being OFF, NOT by the key being absent. |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` / `STRIPE_PRO_PRICE_ID` | C — Ops-managed in Supabase; NOT synced from GitHub | stripe-checkout / stripe-webhook / the single $10/month product checkout. The webhook endpoint must be created at the Stripe version in `backend/supabase/functions/_shared/stripeApi.ts` (an endpoint's version cannot be changed later); an event in another version's shape is refused, not guessed |
| `SITE_URL` | C — Ops-managed in Supabase; NOT synced from GitHub | stripe-checkout / stripe-billing-portal redirect base (prod-required; local-dev fallback only) |
| `ASSEMBLYAI_API_KEY` | Retired customer path; keep server-side only until separately authorized secret removal | legacy `assemblyai-token` denial endpoint must not read or use it |
| `GEMINI_API_KEY` | C (+D sync) | get-ai-suggestions |
| `ANTHROPIC_API_KEY` | C — Ops-managed in Supabase; NOT synced from GitHub | get-ai-suggestions, Claude only. Ordinary Auto routing may use this key on an admitted fallback when the fallback switch is enabled. An authorized synthetic pin uses the separate one-time grant. Effective live routing and spend require deployed readback; the synthetic grant is not ordinary spend authority. |
| `ALLOWED_ORIGIN` | C (+D sync) | `_shared/cors.ts` — APPENDS extra exact origins only (see §6) |
| `POSTHOG_PROJECT_KEY` / `POSTHOG_INGEST_HOST` | C — optional, not yet set; public write key and `https://us.i.posthog.com` or `https://eu.i.posthog.com` only | `stripe-webhook` reports each settled membership invoice as `membership_payment_settled`. Either absent → nothing is sent, billing is unchanged and paid is unmeasured. |
| `AGENT_SECRET` | C (+D sync) | agent/internal auth |
| `OBSERVABILITY_SMOKE_SECRET` | C | observability-smoke (must match the GitHub secret of the same name) |
| `SENTRY_DSN` (backend) / `LOG_LEVEL` (backend) | C | edge-fn error ingest / log level |

Deletion rollout order: land the schema-only persistence118/enforcement119 prerequisite and separately apply each exact allowlisted migration with its before/after checks. Keep deletion disabled. The full runtime release must follow verified119 application: its pre-deploy controller uses the existing service-role credential on the verified project only, reads the current drain generation, invalidates it once with compare-and-swap, and verifies the next generation before any supported backend mutation (functions, migrations or secrets). A single protected production-db guard job precedes both mutation jobs; manual non-Edge operations also require their confirmation before invalidation. Missing119 support, a lost acknowledgment or a failed readback stops deployment; no retry or activation is implied. This is an explicit Production state write, so the runtime merge/deploy packet must disclose drain invalidation and the reviewed ten-function Edge inventory. A new independently verified drain/runtime binding is required after deployment; prior authority cannot be reused.

**AI Suggestions provider pin and Claude spend grant (PO 2026-11-29; bound to authorized synthetic runs per review of #2018).** This dated synthetic-grant contract is separate from ordinary Auto routing introduced in December (see the current source reconciliation above). Ordinary traffic does not read this synthetic pin or grant; admitted Claude fallback has its own cap. Only a run-owned synthetic account whose server-issued claim carries `canary`, `rwt_evidence_run` and `rwt_claude_grant` (set by the journey's UID/email-checked service-role call, only for a checksum-verified synthetic fixture, only when the `rc-gates` dispatch passes `rwt_claude_grant`, and only as the verified journey slot `rwt_claude_journey` — J3.b for the partial Focus fixture, J1.b for the Open Mic first session) consults the single-row `coaching_model_pin` (approved pairs: `anthropic_claude` with `claude-sonnet-5-5` or `claude-haiku-5-5`). For such a run the pin beats automatic selection; an unreadable or unusable pin refuses coaching rather than switching provider, and retries stay on Claude. Before **every** outbound attempt the function reserves that attempt's worst case against exactly the named row in `provider_spend_grants` — unexpired, the exact model, the run's journey one of the grant's slots (J3.b, J1.b) and that slot bound to exactly one run and owner on first use (a second run of the same journey, or one run claiming two slots, is refused), and room left; there is no search across grants. No grant, the wrong model, an unauthorized run or owner, a replayed attempt id, an exhausted grant or an unverifiable counter means nothing is sent. Each attempt is settled in `provider_spend_attempts` with Anthropic's request id, a closed cause and the reported token usage (counts only, never text); unknown usage stays `unsettled` at its reservation. `read_provider_spend_v1(grant_id)` is the service-role cost report. A spend-cap 429 from Anthropic stops retries immediately. The grant and the run-scoped pin are created only by `production-release.yml` operation `claude-test-grant` (`production-db`; read-only migration check, then exact green main, then the write; no drain invalidation since it changes two data rows, not functions, migrations or secrets), which calls the owner-only `setup_claude_test_grant_v1(experiment, model)` with reviewed constants: one stable experiment id and the approved model; $1, the two journey slots J3.b and J1.b, and 7 days are fixed in SQL. It is idempotent — a rerun or concurrent dispatch returns the same grant without extending expiry or resetting spend — and refuses to overwrite an unrelated pin. Applying the migration, running that operation and dispatching a run with the grant are each separately approved production actions; the Edge function can only read the pin and grants.

**Historical free-pilot boundary (1 December 2026):** Claude is available in the deployed runtime for authorized synthetic journeys only. That integration is not a switch of ordinary pilot traffic or approval for user spend. Keep hosted journey credit, live checkout-off, canary teardown, privacy activation and pilot GO as distinct proofs.

**GitHub→Supabase secret sync** (`deploy-supabase-migrations.yml`, `operation=secrets`) sets **ONLY** `AGENT_SECRET`, `ALLOWED_ORIGIN`, and `GEMINI_API_KEY`. All other Home-C runtime secrets (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID`, `ASSEMBLYAI_API_KEY`, `SITE_URL`) are **Ops-managed directly in Supabase and NOT synced from GitHub** — the sync intentionally excludes them so a CI/test value can never overwrite the live production runtime. If a guarded production price sync is ever reintroduced it must be behind an explicit `confirm_live_stripe_secret_sync` input, names-only, never a default `operation=secrets`/`all` step.

### 2.3 GitHub Actions env (Home D) — secrets vs variables

Many `secrets.*` are non-secret config over-classified as Secrets; a small number of GitHub `vars.*` are also referenced (e.g. `vars.SUPABASE_PROJECT_ID`, `vars.SUPABASE_URL`, `vars.EDGE_FN_URL`) — reconcile counts against the current workflows rather than assuming "none." **Genuine secrets (keep as GitHub Secrets):** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `ASSEMBLYAI_API_KEY`, `GEMINI_API_KEY`, `SENTRY_AUTH_TOKEN`, `POSTHOG_PERSONAL_API_KEY`, `AGENT_SECRET`, `OBSERVABILITY_SMOKE_SECRET`, `PROMO_GEN_ADMIN_SECRET`, `GH_PAT`, `VERCEL_ACCESS_TOKEN`, and the real test-account passwords (`*_TEST_PASSWORD`, `CANARY_TRIAL_PASSWORD`, `CANARY_PAID_PASSWORD`, `SOAK_TEST_PASSWORD`). **Over-classified → should be GitHub Variables (non-secret config):** `SUPABASE_URL`, `SUPABASE_ANON_KEY` (owner decision: kept a Secret despite being client-public), `SUPABASE_PROJECT_ID`, publishable-key/price-ID names, `SENTRY_DSN`/`SENTRY_API_BASE`/`SENTRY_ORG`/`SENTRY_PROJECT`, `POSTHOG_PROJECT_API_KEY`/`POSTHOG_PROJECT_ID`/hosts, `EDGE_FN_URL`, `VERCEL_PROJECT_ID`, and test-account emails. **Safe migration order (CI never breaks):** product-ops creates the Variable (copy value) → dev flips the workflow ref `secrets.X → vars.X` → owner deletes the old Secret. Agents do NOT mutate the secret store; dev only edits the `.yml` refs. Same-name `secrets.X`/`vars.X` may coexist, so no rename is required. The `diagnostics.yml` selection `check=tester-evidence-audit` consumes only `SUPABASE_URL` (variable), `SUPABASE_SERVICE_ROLE_KEY` (secret), `AUDIT_EXCLUDED_EMAILS_JSON` (secret — centralized exclusion manifest; audit fails closed if absent/malformed), `AUDIT_EXCLUSION_LIST_VERSION` (variable), `AUDIT_EXCLUSION_LIST_REVIEWED_AT` (variable), plus the operator's `confirm_exclusion_manifest_complete` attestation input.

#### Served-release binding for default-off integration

| Name | Storage / consumer | Meaning / ownership |
|---|---|---|
| `PRODUCTION_RELEASE_SHA` | **Retired** (repository Actions Variable; no workflow reads it) | The scheduled canary now reads the served release from production's `window.__APP_RELEASE__` at run time and accepts it only once GitHub confirms it is a commit on `main` (RELEASE_PROCESS.md §5.1). An existing value is inert and may be deleted by an operator with repository-variable access. |

This is the required configuration contract for the selected default-off release policy,
not evidence that a variable exists or that the policy has been installed. Before use,
verify the merged workflow consumers and separately authorized bootstrap in
[RELEASE_PROCESS.md §5.1](./RELEASE_PROCESS.md#51-default-off-integration-and-served-release-binding).
Do not create a second Vercel/Supabase copy or move credentials to implement this binding.

Scheduled production monitoring must compare the observed served identity to this binding,
while qualification of an unserved candidate stays attached to that candidate's own exact SHA.
Missing, malformed or mismatched binding is **HOLD**, not fallback to `github.sha` or latest
`main`. Retain scheduled health visibility; a held or unexecuted lane produces no passing
product qualification.

Advance the variable only after successful authorized promotion and independent served-identity
readback. A failed or uncertain promotion/readback leaves the prior binding unchanged and the
release **HOLD**. The old value then means *last verified*, not proof that production remains
healthy or unchanged. Variable-update/readback failure after a successful deployment is also
**HOLD**; do not dispatch dependent qualification as though the new binding were installed.
Record changing values, UTC observations and run/receipt links only in `RELEASE_STATUS.md`.
Documentation, source acceptance, merge approval and release-operator selection do not grant
variable/settings write permission or production authority.

### 2.4 Vercel Project Env (Home B)

The real production values for the §2.1 `VITE_*` live here (Production scope) plus platform vars, all encrypted at rest in Vercel: the public `VITE_*` set (`VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY`, live `VITE_STRIPE_PUBLISHABLE_KEY`, `VITE_SENTRY_DSN`/`VITE_POSTHOG_KEY`/`VITE_POSTHOG_HOST`), `OPS_STATUS_PASSWORD` (a real secret — gates the Ops status page), and the auto-provided `VERCEL_GIT_COMMIT_SHA`. The Production candidate comparison uses no key: its authorization is one owner-dispatched `rc-gates.yml` GitHub run attempt that mints a one-use nonce (#1432).

Ops Health admin AI Suggestions Reload uses the existing Basic-auth gate and a same-origin POST.
`OPS_COACHING_CHECK_TOKEN` is a dedicated, random server-only value (at least 32 characters),
set identically in Vercel Production and the Supabase Edge function secrets. It is not a
`VITE_*` value, not the Ops password, and not a database service-role key. If unset or
mismatched, the operation fails closed. Page load reads the selection without a provider
request. The Ops report reads the serving provider and model from that same selection and
makes zero AI-provider calls on every trigger; optional live probes stay disabled until they
can reserve from a durable per-provider spend budget (PR 2, 2026-11-29).

The service-owned `public.coaching_model_selection` row owns the live model and
`user_check_interval_seconds` (default 3,600, bounded 60–86,400). That interval and any
provider-wide retry hint apply only to new user-initiated checks, never to coaching.
Admin Reload bypasses those two check limits but joins an existing check. The application
contract supplies a bootstrap default only; it is not a second writer of the live model.


### 2.5 Feature-flag & runtime vars (code-verified)

| Variable | Home | Where read (code) | Default / effect |
|---|---|---|---|
| `VITE_NATIVE_PUNCTUATION_RESTORE` | retired | **INERT — no code reads it** | `nativePunctuationRestore.ts` was removed with the Native/Web-Speech surface in #1320 (`cbe030ef`). Setting it does nothing. |
| `VITE_PRIVATE_STT_V4_DISABLED` | A/B (historical flag) | `frontend/src/services/transcription/privateV4Flags.ts` | Still read as flag state for telemetry via `SpeechRuntimeController`; it cannot select an engine. The v4 engine and worker were removed in #2326. |
| `VITE_FOCUS_MEANING_MATCHER_ENABLED` | A/B | `frontend/src/config/focusMeaningMatcher.ts` | On in production. `'true'` = the self-hosted meaning model (`frontend/public/models/nli-deberta-v3-xsmall`, pinned in `services/objective/meaning/meaningAssetPins.json`) is ON BY DEFAULT for Focus Points with no separate opt-in (PO 2026-11-29): opening Focus Points loads it from the verified cache or downloads it once, with visible progress; it runs on-device in a Web Worker during recording and after Stop. Only verified meaning results can produce affirmative or negative final marks; unavailable meaning remains neutral. Off/unset means no verified meaning result, not a final keyword-based meaning verdict. |
| `VITE_REPEAT_PACE_COMPARISON_ENABLED` | A/B | `frontend/src/config/repeatPaceComparison.ts` (read by `services/progress/loadRepeatOrigin.ts`) | Default off. Exactly `'true'` adds the Open Mic repeat pace line on a linked repeat's Progress page (one extra owner-scoped read of both takes' evaluations and product markers). Any other value or unset: page and reads unchanged. Client-public, not a secret. |
| `VITE_CONFIDENCE_CHECK_PILOT_ENABLED` | A/B | `frontend/src/config/confidenceCheckPilot.ts` (read by `SessionOverhaulView.tsx`, `SessionPage.tsx`) | Default off. Exactly `'true'` shows the optional readiness questions of the practice confidence check pilot. Answers stay in page memory for the session only: no server write, no browser storage, no telemetry. Client-public, not a secret. |
| `VITE_DEV_PREMIUM_ACCESS` | (test-only) | stubbed `'false'` in tests; **no read in `frontend/src`** | Dead/historical — no shipping code consumes it. Pro entitlement is server-driven (`subscription_status==='pro'` AND a real `stripe_subscription_id`); no env dev/owner bypass exists. |
| `VITE_SENTRY_DSN` | A/B | `frontend/src/main.tsx` | Frontend Sentry DSN; skipped if absent or `example.invalid`. Sentry `environment` = Vite build `MODE` (not a dedicated var). |
| `SENTRY_DSN` (backend) | C / D | `observability-smoke/index.ts`; `_shared/sentry.ts` | Edge/observability Sentry sender. |
| `SITE_URL` | C — Ops-managed | `stripe-checkout` / `stripe-billing-portal` | Base URL for Stripe redirect URLs. No `VITE_SITE_URL` variant exists. |
| `VITE_INTERNAL_BUILD` | E — must be false/absent in prod | `transcription/candidateSelection.ts`, `installRuntimeSwitch.ts` | Default off. `'true'` lets an internal build select a candidate that is not `activationReady` and install the runtime comparison switch. A public build's default path cannot select a non-activation-ready model (`STT.md`). |
| `VITE_COACHING_MODEL_READINESS_ENABLED` | A/B | `frontend/src/hooks/useSessionLifecycle.ts` | `'true'` starts the at-Start coaching-model readiness check, and only for an owner who opted into coaching. It pairs with the Edge `COACHING_MODEL_READINESS_ENABLED`, and it is not a global coaching on/off switch. |
| `VITE_BILLING_LOCAL_SANDBOX` | E — local billing stack only | `frontend/src/config/appRuntimeConfig.ts` | Local billing-stack acknowledgement for `isLocalBillingSandbox()`. It counts only together with the exact acknowledgement value, a Stripe **test** key, and loopback Supabase and page origins (`billing-local-stack-journey.yml`). It is inert in any hosted build and is not a production payment switch. |
| `COACHING_MODEL_READINESS_ENABLED` | C — set by `production-release.yml` | `get-ai-suggestions/index.ts` | Rollout flag for the mic-start readiness check. Off unless exactly `'true'`. |
| `COACHING_FALLBACK_ENABLED` | C | `get-ai-suggestions/index.ts` | Auto-mode coaching fallback kill switch (PO 2026-12-04). Off unless exactly `'true'`; off means today's single-selection behaviour. Turning it on is a separate PO approval, with the approved generic third-party AI service disclosure and opted-in payload. |

**Add a NEW env variable:** (1) classify client-public (`VITE_*`, shipped in bundle) or server secret (a secret must never be `VITE_*` and never committed); (2) pick the home (A–E) and add a row above; (3) client-public → root `.env*` for local + Vercel Home B for prod (`env.required` if startup must fail without it, else `env.optional`; do not create `frontend/.env.production`); (4) server secret → Supabase Home C, plus GitHub Home D + the deploy sync step only if CI must inject it; (5) add a live-value check to §4; if rotatable, add it to §3; (6) update this catalog (names only, no values). **Draft #1006 is NOT deployed** — any variables it proposes (e.g. `POSTHOG_DISTINCT_ID_HMAC_KEY`, `TELEMETRY_WORKER_ENABLED`) are not current, not consumed by shipping code, and must not be added above as live/required until #1006 merges and deploys.

---

### Browser and supply-chain safeguards

The checked-in candidate enforces narrow framing, base URI, object and same-origin form protections and restricts unused camera/location permissions while allowing first-party microphone access. It also enforces the broader script/worker/model/network Content Security Policy. The mocked browser suite is served with these exact headers and fails on any violation; mocked coaching and billing do not prove the real services. After each release that changes the policy, confirm first use, a cold local model download, coaching and test-mode billing on the deployed build. If a real service is blocked, restore the last qualified headers. The canonical Vercel headers and `securityHeaders.test.ts` define the source contract.

External GitHub Actions in active workflows and composite actions resolve to reviewed immutable upstream commits; `.github/action-pins.json` records the original tag mapping. Update the exact pin intentionally with reviewed provenance and retain existing workflow tests. Historical workflow evidence is not rewritten. Dependency fixes use verified compatible versions and an exact lockfile; advisory totals count installed dependency paths, not proven reachability. Hosted CI and product replay on the actual new lockfile are required; a local lockfile-only audit is not runtime qualification.

### 2.6 Newest-one transcript-retention activation

The `newest_one_v1` migration uses a two-stage rollout: install the reviewed schema/functions with
`activation_status=installed_inert`, then activate only through the service-role-only
`activate_transcript_retention_newest_one()` boundary after the real-world test and a green aggregate
preflight. Installation therefore cannot retire text. The original expiry design copied the transcript into a
client-inaccessible recovery table before clearing it from the user-readable session. The later content-free
retention evidence migration (`20261025021046`) clears older text and its recovery row after a successful eligible
replacement and keeps non-content evidence instead. Legacy recovery rows may persist until processed or the
account is deleted; account deletion cascades through the recovery copy. This is app-database source behavior,
not a claim about a provider backup purge or proof that every historical live recovery record has been removed.

This two-stage path is primary because the standalone read-only preflight can describe the current cohort but
cannot prevent a migration runner from applying definitions immediately afterward, cannot make a bad policy
reversible, and cannot guarantee that the inspected cohort is unchanged at activation. Keeping activation in
the schema creates an enforceable boundary: the preflight proves readiness while inert, PO/Ops explicitly
activates the exact installed policy afterward, and any scheduled reaper remains a separately authorized
post-test action. Neither installation nor the preflight authorizes activation, convergence, or a backfill.

---

### 2.7 Who LIVE Stripe serves

With a LIVE key, checkout and the billing portal serve only an account we enrolled (`live_customer`). Everyone else is refused
before any Stripe call, and a test marker always wins over enrollment. To let one invited person pay, the Product Owner runs
`scripts/enroll-live-customer.sql` after that person wrote back from their address to say they created the account. Test
accounts are created with a marker; the older reusable ones get theirs from `sync_reviewers` in `setup-test-users.yml`.

### 2.8 Account deletion: switching it on, off, and recovery

Any account can be deleted, including a paying one. Deletion cancels the subscription and removes the Stripe customer before
the account goes. It is **off** until `enable-account-deletion` in `production-release.yml` succeeds, and that needs its own
Product Owner approval.

**Order.** Verify exact green main and the isolated paid-account deletion TEST proof with cleanup; verify `20261222160000` applied. Apply and read back the five reviewed migrations sequentially: `20261223020000`, `20261227180000`, `20261227181000`, `20261227190000`, then `20261112130000`; the first and last use reviewed isolated --include-all. Publish the approved full `edge-functions` release with payments OFF, including built-in account-closure authority invalidation; never enable LIVE against old unclassified functions. Verify exact deployed identities, mark reusable QA accounts, then run the read-only LIVE preflight. Only then may the PO configure LIVE key, price, webhook secret and enabled-payment settings. Saving them renews every function's version, so publish one more approved `edge-functions` release of the exact commit afterwards; Release the exact app commit. After at least 15 minutes from Edge publication and verified old-admission cutoff/roster, use separately authorized `enable-account-deletion`, which first verifies all four workers' effective mode, price and site. Changed code, an unexplained version change or a failed readback stops activation; no automatic retry or republish.

**What the enable step checks.** Any mismatch refuses and deletion stays off:

- the Edge release record is for exactly this `main` commit, and all ten reviewed functions still have the ids, versions,
  source fingerprints and sign-in setting it published. Saving any Edge secret raises every version, so save every setting
  **before** that Edge release and none between it and this step;
- no unreviewed function is deployed. Obsolete functions must be removed first;
- each of the four workers that can touch billing or deletion (`account-closure`, `stripe-billing-portal`, `stripe-checkout`,
  `stripe-webhook`) itself reports a LIVE key, payments on, the production address, and the approved price. The operator gives
  that price as `approved_price_sha256`, the SHA-256 of its Stripe price id;
- the deletion worker receives the manifest naming itself. That is one secret write: every function must then be exactly one
  version on with the same code. If it renewed their deployment times, the job waits out the 15 minutes. Everything is
  checked again right before the proposal;
- the deletion worker confirms the one-time proposal within 10 minutes.

After deletion is on, saving any Edge secret makes it unavailable again, safely.

**Turning it back on.** One full Edge release supports one enable attempt that saves the manifest: that save, like any other saved
secret, moves every function past the versions the release recorded. So after deletion was on, or after an enable attempt that
saved the manifest, or after any secret was saved, `enable-account-deletion` refuses until there is a new release. In this order
(the release and the enable each need their own Product Owner approval):

1. run `disable-account-deletion` if deletion is on;
2. save every setting that must change;
3. run a full `edge-functions` release of the current exact green `main` commit (a coaching-only or deletion-only release is not enough);
   when no setting has to change, `edge-functions-deletion-off` does steps 1 and 3 under one approval, and `full-release` does
   steps 1, 3 and 4 and the frontend release under one approval;
4. after at least 15 minutes, run `enable-account-deletion`, with no Edge secret saved in between.

If a release or migration is refused with `earlier_frontend_upload_unsettled`, the provider never confirmed how an earlier frontend
upload ended. Run `settle-frontend-upload` within two days. An upload the provider does not list stays refused until a reviewed change
names it in `REVIEWED_ENDS` with the provider's own evidence. `disable-account-deletion` is never blocked by this.

The 15 minutes is a minimum wait, not proof that nothing is running. Checkout, billing portal and deletion exclude each other
per account in the database, and an uncertain Stripe result keeps the account closed to new billing until it is reconciled. A
billing page whose answer was lost blocks that account's deletion for as long as it is unanswered: no age clears it. The next
deletion request within 20 hours asks Stripe for the same page again under its original key, and only a definite answer clears it.
After that Stripe may have forgotten the key, so nothing is asked and the account waits for support: an operator reads the
customer and all its subscriptions in Stripe, confirms nothing changed that the account does not show, then closes that one
opening with `finish_account_portal_v1`.

**Who can be deleted with a LIVE key.** An account never linked to Stripe (no Stripe call is made), or an enrolled customer. An
older account that carries a Stripe id but is not enrolled is refused before any Stripe call; support handles it.

**After every later Edge release** the deletion worker has a new identity, so deletion answers "unavailable" until it is
turned back on as above; when that release was a full one with no secret saved since, it is the release step 3 asks for. Include
that in the release plan. The worker also checks its own settings on every request: turning
payments off, or changing the Stripe mode (LIVE or TEST), price or site address, pauses deletion until it is turned back on
as above. It does **not** notice a new key of the same mode, or a key of another Stripe account: disable deletion before changing
the key, and turn it back on as above afterwards. A billing page whose answer was lost under the old key is then never asked for again; it
stays held until an operator reconciles it as above.

**Emergency off.** `disable-account-deletion` does not depend on `main` being green. A request already acknowledged keeps its
place, and that outstanding coverage refuses the next enable until it is cleared.

**Clearing outstanding coverage.** The functions are owner-only, act on one request, and have no workflow; no manual database
repair is a reviewed substitute. An interrupted run must be at least 15 minutes past its expiry.

| Case | Reviewed path |
|---|---|
| Deletion is off and nothing began for the request | `retire_disabled_account_completion_coverage_v2`; the customer must ask again after re-enable |
| Claimed, but no stage recorded | `release_unstarted_account_completion_v2` |
| Some stages recorded | `resume_interrupted_account_completion_v2` |
| Every required stage is evidenced | `reconcile_interrupted_account_completion_v2` |
| Evidence is missing or unreadable (`held` with the reason) | None. The account stays closed to new billing; investigate before acting |

**Proof before inviting customers.** J1.f and J7.d show the journey on a disposable stack. They do not show that the deployed
exit works, or that its confirmation email reaches a customer's inbox. Both still need proof on the deployed product.

## 3. Secrets & rotation

> **Status: not an active action item.** Owner ruling (2026-06-08): the "committed secrets" were a misclassification — the tracked `.env.test` entries held mock values, and a full-tree/full-history scan found no real secret ever committed. Real provider secrets live only in the secret stores and were never exposed. This runbook is retained as reference in case a *real* exposure ever occurs.

**What must be rotated or proved fake if an exposure occurs:** Supabase legacy `SERVICE_ROLE_KEY`; Supabase anon/publishable key (if the project JWT secret is regenerated); Stripe secret key; Stripe webhook secret; AssemblyAI API key; any committed test-account passwords that map to real accounts.

**Automation reality — no clean one-button cross-provider rotation.** Stripe secret/webhook: partly automatable (owner rolls via Dashboard/API with overlap/grace, then updates GitHub/Supabase/Vercel). AssemblyAI: mostly manual (dashboard self-serve). Supabase legacy service-role/anon JWT: disruptive/manual (regenerating the project JWT secret also invalidates anon; plan a deploy window). Test passwords: automatable after Supabase rotation (via Supabase Admin API, which itself needs a valid service-role/admin credential).

**Recommended product-ops sequence:** (1) preserve old key **fingerprints, not full secrets**; (2) rotate Supabase first if a real service-role value was exposed (regenerate JWT secret → update stores → redeploy/re-run auth, canary, live DAST, and Edge checks); (3) rotate Stripe only in its authorized window and prove the exact checkout/webhook/binding contract; (4) verify the retired provider-token endpoint cannot use its legacy provider key, then remove that secret only under separate authorization; (5) reset any real test accounts/passwords found in exposed files; (6) decide history handling (fake → record proof, no purge; any real → incident record and separately authorized cleanup).

**Verification after rotation:** run `pnpm rc:sast:secrets`, `pnpm test:edge`, and `pnpm run rc:dast:live`; verify tracked environment files contain no real secret, update timestamps post-date the cleanup commit, production uses real Supabase auth with no mock/test mode, checkout obeys both payment switches, and the retired provider-token endpoint denies customers without a provider call. **Ownership:** product-ops owns provider credential rotation; dev/test own repo-side scans, app verification, and content-safe proof. Never paste secret values or fingerprints into coordination files, logs, chat, or commits.

---

## 4. Live-value verification protocol

The launch checklist verifies each variable against the **live production environment** (runtime truth is the primary release gate). Verify configuration through the approved Supabase/Stripe/Vercel readbacks and review logs for environment-load errors after deployment. Required checks include: `window.__APP_RUNTIME_CONFIG__.release` equals the deployed git SHA (`"unknown"`/absent breaks release correlation); production has source maps disabled, no auth bypass, `VITE_ENABLE_INTERNAL_ROUTES` absent/false, and no dev/test `VITE_*`; the customer transcription allow-list is exactly `['private']`; the legacy provider-token endpoint denies customer requests without contacting the provider; access uncertainty fails closed; retired sample or accumulated-usage fields cannot deny an active-trial or paid user; and exact expiry closes the product and saved work while keeping the account, billing-management, payment/upgrade and deletion permission matrix. Stripe key class is configuration validation, not authority to open checkout. Preview deployments must not be shared as tester/public URLs unless explicitly reviewed.

---

## 5. Paid-path activation controls

> The current release is a **controlled, no-billing beta** — paid checkout is intentionally NOT open, **closed by the payment switches (`VITE_PAYMENTS_ENABLED` / `PAYMENTS_ENABLED` both OFF), NOT by the key class.** The Beta-50 billing freeze is active (no live Stripe charges/subscriptions/refunds; comped-DB entitlement only for Pro QA). This section is the procedure for a **later** paid cutover — a separate, written owner-approved Ops action, not an active step. Pricing/packaging *policy* lives in `ENTITLEMENTS_AND_BILLING.md`.

### How the paid path is gated (architecture)

Checkout is closed by **two independent payment switches**, one on each side; **either switch unset/OFF keeps checkout closed.** The Stripe key class *validates configuration* but does not by itself open or close checkout.

1. **Frontend closure switch — `VITE_PAYMENTS_ENABLED`.** Frontend checkout requires it `=true` AND a valid aligned live publishable key. `classifyStripeKey(key)` (`frontend/src/config/appRuntimeConfig.ts`) → `'live' | 'test' | 'missing' | 'unknown'` validates config only; it does not open checkout. `missing` config is additionally fail-closed to `ConfigurationNeededPage` (`main.tsx`) — a broken-config safety net, not the closure control. Checkout surfaces are hidden unless the frontend switch is ON with aligned live config (every surface asks `arePaymentsEnabled()`).
2. **Backend closure switch — `PAYMENTS_ENABLED`.** Backend checkout requires it `=true` AND valid aligned live backend Stripe config (live secret key, live webhook secret, live price IDs). `stripe-checkout` returns `403 payments_disabled` before any Stripe call otherwise.
3. **Backend entitlement gate — `stripe-webhook/index.ts`.** Verifies `Stripe-Signature` via `constructStripeEvent(...)` before any mutation; only signature-verified `checkout.session.completed` / `customer.subscription.{updated,deleted}` events drive entitlement. **No Pro unlock without a verified webhook** — entitlement is server-confirmed, not client-claimed.

**Opening paid enrollment requires ALL of:** both payment switches ON, aligned live Stripe keys/webhook/prices, and entitlement verification. A key swap alone does not open enrollment.

### Four-corner live alignment (release-owner, 2026-06-18)

All four must be the SAME live mode for authorized paid activation. Supabase Edge Function secrets are the **authoritative** home for ALL live Stripe runtime config; `deploy-supabase-migrations.yml` no longer syncs the Stripe price IDs (removed to eliminate the foot-gun where a CI/test value could overwrite the live runtime price). Never place live secret/webhook values in GitHub (GitHub's Stripe secrets feed test-mode CI only).

| Corner | Variable | Storage home | How it reaches prod |
|---|---|---|---|
| Frontend pub key | `VITE_STRIPE_PUBLISHABLE_KEY` (live) | Vercel prod env | Vite build (only `VITE_*` reach the client) |
| Backend secret key | `STRIPE_SECRET_KEY` (live) | Supabase Edge secrets | set directly in Supabase (not GitHub-synced) |
| Backend webhook secret | `STRIPE_WEBHOOK_SECRET` (live) | Supabase Edge secrets | set directly in Supabase (not GitHub-synced) |
| Backend Pro price | `STRIPE_PRO_PRICE_ID` (live) | Supabase Edge secrets | set directly in Supabase (not GitHub-synced) |
| Backend site URL | `SITE_URL` (production URL) | Supabase Edge secrets | set directly in Supabase |

### Checklist — verifiable now (no live keys)

Payment switches close checkout (either OFF ⇒ closed; opening needs both ON with aligned live config; verified by `appRuntimeConfig.test.ts` `classifyStripeKey`); missing live config is fail-closed to `ConfigurationNeededPage`; no raw Stripe errors in UI (Nav checkout-fail → customer-safe toast; Pricing/Analytics catch-block copy is a queued follow-up verify); no Pro unlock without Supabase entitlement (webhook signature-verified before mutation); billing portal / cancel / refund path is clear (`PricingPage` `BillingManagementPanel` → `stripe-billing-portal`; refund copy "reviewed case by case"); a synthetic/signed test webhook is **code-path evidence only**, not a live transaction — the test-mode checkout→webhook→entitlement→portal journey is the accepted functional proof, and **no live-money charge is a required Dev/CI/QA or launch proof**. The read-only `diagnostics.yml` selection `check=billing-freeze-check` exercises the closed endpoint and also fails if any live subscription/open invoice/open checkout session exists for the audited accounts.

### Activation & optional smoke (after separately authorized activation)

**Required activation verification (the functional bar):** set BOTH payment switches ON and inject aligned live config, then validate key class `'live'`, `price.livemode === true`, a reachable webhook endpoint whose signature verifies, and the entitlement path. The key class is a config-validity check and does **not** by itself open or gate checkout — the two switches are the control. Injecting aligned live keys alone does not open enrollment; both switches must be ON.

**Optional live smoke (post-activation, separately authorized — NOT a launch gate):** only after activation is authorized and complete, Ops MAY run one controlled real checkout → live event → webhook → entitlement → refund as optional ops diligence; Dev does not run it.

**Rollback to disabled proven:** setting either switch back to false/unset restores the fail-closed state (no Upgrade control, `403 payments_disabled`) — verify this before relying on the switch.

**Guardrails honored:** v2-base default unchanged; no v4 touched; STT engine defaults untouched; no live Stripe secrets handled by Dev; no real payment; synthetic webhook never labeled live-money; no merges. Pricing and packaging are **DECIDED**: one Private Practice product — complete for 30 days, then exactly **$10/month** for the same Private-only product. There is **no Basic product** and no permanent Free tier. The authoritative contract lives in `ENTITLEMENTS_AND_BILLING.md`; commercial activation itself remains a separately authorized launch step.

---

## 6. Security rules & invariants

- **Exact-origin, fail-closed CORS (P0.3).** The product origin in the built-in exact allowlist at `backend/supabase/functions/_shared/cors.ts` (`BUILTIN_ALLOWED_ORIGINS`) is `https://speaksharp-public.vercel.app`, alongside local dev `http://localhost:5173/5174` and `http://127.0.0.1:5173/5174`. `ALLOWED_ORIGIN` (Supabase Edge secret) adds **additional exact** origins only, comma-separated. Every entry is normalized to a canonical `URL.origin` — there is **no** wildcard/suffix/substring match; malformed entries are logged and ignored. Approved origins are echoed exactly (204 with exact ACAO); hostile lookalikes/wrong-protocol/unapproved-port get **403 with NO `Access-Control-Allow-Origin`**. The legacy `https://speaksharp.vercel.app` is **not** approved and is proven rejected in production (proven live by `cors-exact-origin.live.spec.ts` in Gate 3, non-skipping).
- **Auth & entitlement fail-closed.** Missing/invalid auth returns a structured denial. The retired provider-token endpoint returns a customer-safe denial without any provider call. Active-trial and paid access require authoritative server state; unknown or mismatched identity/price fails closed. Accumulated usage cannot deny an entitled user. Paid authority requires the complete Stripe customer/subscription/approved-price binding, not a profile status alone.
- **RPC grant lockdown (#979).** Migration `20260714000000_harden_get_user_id_by_email_grant.sql` grants EXECUTE on `public.get_user_id_by_email(text)` to **service_role only** (PUBLIC/anon/authenticated = none); enforced by the read-only `diagnostics.yml` selection `check=db-grant-check`.
- **Rate limiting & transport.** There is **no** documented product-wide "N/min per IP" limiter — do not assert one. Production domain has a valid active TLS certificate.
- **Secrets server-side only.** Provider secret keys are never required as frontend `VITE_*`; the frontend uses DSN/project public keys only. No env Pro bypass in the prod build (`devBypass`/`VITE_DEV_USER`/`VITE_DEV_PREMIUM_ACCESS` grant nothing in the app path).
- **Storage / RLS.** Verify any production storage buckets still used have correct RLS policies. Audio files are **not** stored for launch; finalized session records persist transcript/analysis text needed for coaching comparison, PDF regeneration, AI suggestions, and WER-ready validation (retention-duration ADR → `ARCHITECTURE.md`).

---

### Conversion funnel: what each number counts

| Number | Event | Proof it needs |
| --- | --- | --- |
| Landing visitors | `acquisition_landed` | A signed-out visit, once per tab, that is not a labelled test visit. People whose account is older than the visit are returning customers and are left out. |
| Verified signups | `signup_verified` | The auth service says the email is confirmed. `signed_up_at` is the account's own signup time, whenever the event arrives. `confirmation = automatic` means the project confirmed it, not the mailbox owner. |
| First saved take | `session_saved` | The server confirmed the save: `duration_seconds` comes from its receipt and is absent without one. Only a save labelled `test_visit = false` counts; a save from before that label existed is unmeasured. A take saved by Retry Save counts once it is assessed. |
| First assessed take, day-7 return | `assessed_take` | A take saved in this visit, its coaching on screen and a valid score out of 100 on screen. Reopening a session, 80 and partial scores never count. |
| Comparable repeat | `assessed_take` | Two different assessed takes, where the server linked the second to the first (`repeats_take_key`), paired the two measurements (`comparisons`) and, for Focus Points, found the same points checked in both. Open Mic has no points to check, so it proves the same setup, not the same topic. `not_comparable`, `none` and `unknown` are never repeats; anything unproven after the last read stays `unknown`. |
| Paid members | `membership_payment_settled` | Stripe's signed, paid invoice for exactly the approved membership price, on a live customer account, whatever has happened to the subscription since. A return from checkout never counts. |

**Channel** is one of a closed list (`ACQUISITION_CHANNELS`); any other label is `other`, and no label is `unknown`. Link text, campaign names, page addresses and search words are not kept. Before sign-up the name stays in the page's memory and is not written to the browser; it is saved with the account when the person presses Create Account, under the line that says they agree to the Privacy Policy. It is the account's channel, else the first landing's.

**Tests.** `test_account` (browser) and `account_class = test` (billing) come from the server and remove the account, in live mode too. `test_visit` comes from the browser (only the `?utm_source=ss_test` label; the live test fixtures add it to the public page they open) and removes that landing, save or take only, so a paying customer who opens a test link still counts. `account_class = unverified` is not counted as paid.

**Windows.** Replace `2027-01-02` in the query with the day this tracking went live: accounts that signed up earlier have no earlier events, so they are left out, not counted as lost. Day 7 is an assessed take from 7 to 8 days after signup, read for accounts at least 8 days old. Paid is the first live customer payment within 37 days of signup (the 30-day trial and 7 days for card retries), read for accounts at least 37 days old. Younger accounts are `pending`, not lost; a later first payment is `paid_outside_window`. Activation, day-7 return and payment are three separate measures of the same signups. Ad blockers can hide browser events, so the browser numbers are floors.

```sql
SELECT if(signed AND signup_channel != 'unknown', signup_channel, if(landed, landing_channel, 'unknown')) AS channel,
  countIf(landed AND new_visitor) AS landing_visitors, countIf(landed AND new_visitor AND signed) AS landing_to_signup,
  countIf(signed) AS verified_signups,
  countIf(signed AND (saved OR length(take_keys) >= 1)) AS first_saved_take, countIf(signed AND length(take_keys) >= 1) AS first_assessed_take, countIf(signed AND repeated) AS comparable_repeat,
  countIf(signed AND signed_up_at <= now() - INTERVAL 8 DAY) AS day7_cohort, countIf(signed AND signed_up_at <= now() - INTERVAL 8 DAY AND day7) AS day7_returned,
  countIf(signed AND signed_up_at > now() - INTERVAL 8 DAY) AS day7_pending,
  countIf(signed AND signed_up_at <= now() - INTERVAL 37 DAY) AS trial_cohort,
  countIf(signed AND signed_up_at <= now() - INTERVAL 37 DAY AND paid_in_window) AS trial_cohort_paid,
  countIf(signed AND signed_up_at > now() - INTERVAL 37 DAY) AS trial_pending, countIf(signed AND signed_up_at > now() - INTERVAL 37 DAY AND paid_in_window) AS paid_already,
  countIf(signed AND paid_any AND NOT paid_in_window) AS paid_outside_window
FROM (
  SELECT person_id,
    countIf(toString(properties.test_account) = 'true' OR toString(properties.account_class) = 'test' OR coalesce(toString(properties.traffic_type), 'user') NOT IN ('user', '')) > 0 AS is_test,
    minIf(toDateTime(toString(properties.signed_up_at)), event = 'signup_verified') AS signed_up_at,
    countIf(event = 'signup_verified') > 0 AND signed_up_at >= greatest(now() - INTERVAL 120 DAY, toDateTime('2027-01-02 00:00:00')) AS signed,
    countIf(event = 'signup_verified') > 0 AS known_account,
    argMinIf(toString(properties.acquisition_channel), timestamp, event = 'signup_verified') AS signup_channel,
    countIf(event = 'acquisition_landed' AND toString(properties.test_visit) != 'true') > 0 AS landed,
    minIf(timestamp, event = 'acquisition_landed' AND toString(properties.test_visit) != 'true') AS landed_at,
    argMinIf(toString(properties.acquisition_channel), timestamp, event = 'acquisition_landed' AND toString(properties.test_visit) != 'true') AS landing_channel,
    NOT known_account OR signed_up_at >= landed_at - INTERVAL 1 HOUR AS new_visitor,
    countIf(event = 'session_saved' AND coalesce(toString(properties.duration_seconds), '') != '' AND toString(properties.test_visit) = 'false') > 0 AS saved,
    groupUniqArrayIf(toString(properties.take_key), event = 'assessed_take' AND toString(properties.test_visit) != 'true') AS take_keys,
    groupUniqArrayIf(toString(properties.repeats_take_key), event = 'assessed_take' AND toString(properties.test_visit) != 'true' AND toString(properties.repeat) = 'comparable') AS repeated_keys,
    length(take_keys) >= 2 AND hasAny(take_keys, repeated_keys) AS repeated,
    groupArrayIf(timestamp, event = 'assessed_take' AND toString(properties.test_visit) != 'true') AS take_times,
    arrayExists(t -> t >= signed_up_at + INTERVAL 7 DAY AND t < signed_up_at + INTERVAL 8 DAY, take_times) AS day7,
    countIf(event = 'membership_payment_settled' AND toString(properties.stripe_mode) = 'live' AND toString(properties.account_class) = 'customer') > 0 AS paid_any,
    minIf(timestamp, event = 'membership_payment_settled' AND toString(properties.stripe_mode) = 'live' AND toString(properties.account_class) = 'customer') AS first_paid_at,
    paid_any AND first_paid_at >= signed_up_at AND first_paid_at < signed_up_at + INTERVAL 37 DAY AS paid_in_window
  FROM events
  WHERE timestamp >= now() - INTERVAL 120 DAY
    AND event IN ('acquisition_landed', 'signup_verified', 'session_saved', 'assessed_take', 'membership_payment_settled')
  GROUP BY person_id
)
WHERE NOT is_test AND (signed OR (landed AND new_visitor))
GROUP BY channel
ORDER BY verified_signups DESC, landing_visitors DESC
```

**Is the paid number complete?** The webhook never delays or retries billing for analytics, so a report can be lost (logged as `settled payment NOT reported`). Certify a period before reading the paid step. This only reads Stripe and PostHog, and prints counts:

```bash
deno run --allow-env --allow-net scripts/billing-qualification/settledPaymentReconcile.ts 2027-01-05 2027-01-20
```

It starts from Stripe's own `invoice.payment_succeeded` events, so an old invoice paid late is included. `CERTIFIED` (exit 0) needs all five of these at zero:

- `missing`: a membership payment with no report.
- `unexpected`: a report with no membership payment.
- `misattributed`: the report is not under the one account that the subscription names.
- `unverified`: the report's class is neither `customer` nor `test`, so the funnel leaves the payment out.
- `incomplete`: an invoice that could not be judged, such as unreadable lines.

Exit 1 is `NOT CERTIFIED`. Exit 2 means a list could not be read, so the period is unverified. Stripe keeps events for 30 days: the period must start within the last 29 days and have ended a day ago, and older periods stay unverified. Until `POSTHOG_PROJECT_KEY` and `POSTHOG_INGEST_HOST` are set and a period is certified, paid is not measured: do not read it as zero. Refunds are not reported.

## 7. Operational health

A single high-level ops-health workflow so release checks do not require logging into every vendor dashboard first. Two layers exist: **V1 GitHub artifact + workflow summary** (`ops-health.yml`, daily cron + manual dispatch, uploads `ops-health/ops-health.json` + `.md`) and a **protected operator page** `/admin/ops-status` (`frontend/src/pages/OpsStatusPage.tsx`), protected in Production by HTTP Basic auth at the Vercel edge (`middleware.js`). It is not governed by `VITE_ENABLE_INTERNAL_ROUTES`; do not enable unrelated internal routes to reach this page. It answers "Are the main software/API interfaces we rely on reachable and credentialed right now?" — an early signal board with drill-down links, not a replacement for vendor dashboards.

**Current V1 rows:** SpeakSharp app, Vercel API, Supabase API, AI Suggestions provider, AI Suggestions generation, AI Suggestions candidates, Stripe API, Sentry API, PostHog API, and GitHub API (metadata + release-workflow rollup, bounded retry). The AI Suggestions provider row reads deployed selection/readiness without calling a model provider. Generation and candidate rows report SKIP: Ops Health makes no model-provider calls. **Status vocabulary:** `🟢 OK`, `🔴 FAIL` (unreachable/errored/launch-blocking bad data), `⚠️ REVIEW` (data returned but needs attention), `🚧 NOT READY` (no useful signal yet, usually missing credentials — inventory debt, not hidden success). **GitHub API row bounded-retry & recovery (#990):** the probe runs from inside GitHub Actions (a circular vendor dependency), so it uses **bounded** resilience — at most 3 attempts with jittered exponential backoff on idempotent GET for network error/timeout/`408/500/502/503/504`; a hard deadline shared across the whole row and active through response-body consumption (`BUDGET_EXHAUSTED` if exceeded; a late response never counts green); honors `Retry-After` / `x-ratelimit-*` (`RATE_LIMITED`; a `403` with no rate-limit evidence → permission RED); a transient-then-recovered sub-check surfaces as non-gating `🟡 REVIEW`; terminal failures name the exact sub-check and emit sanitized diagnostics (never the token or `Authorization` header).

**Security rules for health output:** do not expose vendor API keys in the frontend; do not write raw vendor payloads into artifacts; do not store transcripts, user emails, or user content in health artifacts; health output is limited to status, short detail, latency, timestamp, and drill-down URL. **Usage:** `pnpm ops:health` (local, env loaded) or `gh workflow run ops-health.yml`; keep cadence low before release to avoid unnecessary vendor API traffic. A not-ready row identifies unavailable evidence, not authorization to provision credentials. For the selected row, check the current workflow inputs first and follow the separate approval and credential-scope rules above. WIP and future checks (Vercel alias vs expected SHA, authenticated Edge smokes, DNS/custom-domain status, Supabase-backed storage for the latest JSON) route to `ROADMAP.md`.

---

## 8. SCA / dependency exceptions

Documented, justified suppressions consumed by the SCA gate. Gate 4 (`rc:gate:4:sca`) runs `node scripts/sca-osv-gate.mjs`, which runs **`osv-scanner`** over the root `pnpm-lock.yaml` and fails on any distinct un-ignored CRITICAL (or unclassifiable UNKNOWN) advisory (`sca-osv` in `.github/workflows/ci.yml`). Each entry states the advisory, why it is not reachable, the compensating control, and the real remediation path. The ignore set is declared in `package.json` and loaded by the gate (`ignoreSetFromPkg`).

**GHSA-5xrq-8626-4rwp — Vitest UI server arbitrary file read/exec.** Package `vitest` (`<4.1.0`; installed `3.2.4`), Critical, **Suppressed (not reachable).** The vulnerability requires the Vitest UI/API server to be **listening**; this repo never starts it (no `vitest --ui`/`--api` script; CI and local runs use `vitest run` only; `vitest` is a devDependency that ships in no production/runtime bundle), so the exploit precondition is unreachable. Compensating control: `@vitest/ui` is dormant (declared but never invoked) and can be dropped at the next dependency pass. **Real remediation (deferred):** upgrade to `vitest >= 4.1.0` — a major 3→4 bump requiring re-validation of the unit suite, coverage thresholds, and the `vitest.config.mjs` API surface, scheduled as a standalone change (`frontend/package.json` already carries `@vitest/coverage-v8@^4.1.0`, a partial migration). Remove the suppression once vitest is `>= 4.1.0`, or sooner if any script begins exposing the Vitest UI/API server.

**Resolved — the SCA gate was migrated off the retired pnpm-audit endpoint.** Historically `pnpm audit` called the retired legacy npm audit endpoint (`registry.npmjs.org/-/npm/v1/security/audits`, now HTTP 410) and could not produce a valid pass/fail. The gate was therefore moved to `scripts/sca-osv-gate.mjs`, which runs **`osv-scanner`** over the root `pnpm-lock.yaml`; that is the **current, operational** Gate 4 (green in CI). The scan confirms the **only** distinct critical is `vitest@3.2.4` → GHSA-5xrq (the already-ignored advisory; the historical "2 critical" count was a single-advisory duplicate-path artifact of `vitest` resolving into two importers) — i.e. **zero un-ignored distinct criticals**. The one remaining durable item (→ `ROADMAP.md`): retire the suppression by upgrading vitest to `>= 4.1.0`. Dated audit-run evidence is indexed by `EVIDENCE_INDEX.md`.

## Receiving operation scope

Migration application, Edge release, secret synchronization and resulting closure-generation invalidation are separately explicit operations. In the current generic deployment workflow, omitting operation defaults to edge-functions: confirmation alone does not select migrations. Never repeat an old blanket dispatch/repair example. The authorized executor discloses exact workflow/ref/input tuple, accepted migration/function list, resulting production action and postflight. Runners inject scoped credentials; no secret export/local copy is required. A migration list is observation, not application/repair authority.

## Current canary scope

The [canary workflow](../.github/workflows/canary.yml) has no push trigger. At 05:05 UTC daily (off the hour, to avoid top-of-hour scheduling contention) it runs the active-trial product lane. At 06:10 UTC Mondays it runs active-trial plus a separate Stripe test-mode/test-clock billing lane. Manual dispatch is an active-trial diagnostic only and cannot select weekly billing. The `canary-readiness` environment is main-only, needs no approval click, and has only the public project URL and a publishable or anonymous key; no database password or service-role key. Readiness binds to the actual served release and stops before smoke if the check is missing, stale, or not ready. The smoke job retains its existing scoped credentials; database changes still use protected `production-db`. A skipped smoke is not proof.

Genuine live paid-customer continuity remains a separate, explicitly authorized proof. Historical #1288 synthetic cutover and #1290 manual-both-lanes recipes are not current instructions. For selected commercial proof preserve exact customer/subscription/approved Price ownership, account ceiling, no maintained-user mutation, uncertain-response HOLD and separately authorized account/merge/deployment actions. Profile fields alone are not real provider outcome.

<!-- clause-closeout:2026-10-28 -->
## Consolidated predecessor controls and interpretation

### Historical inventory does not authorize secret deletion

Separate repository, environment, organization, frontend-build and Edge/DB runtime scopes. Zero workflow references do not establish that a runtime secret is unused, and an inaccessible organization inventory is unknown rather than empty. Duplicate Secret-to-Variable retirement requires the exact current consumer inventory, nonblank Variable resolution in the executing scope, terminal evidence that consumers used Variables without fallback, explicit deletion selection and post-change readback. Preserve least-privilege review for any credential capable of writing repository secrets; the historical GH_PAT finding is not proof of present permissions. Retired provider keys and exclusion-manifest changes require their own scoped disposition. No historical DELETED or still-present table establishes current configuration, and no values belong in this documentation.
<!-- /clause-closeout:2026-10-28 -->
