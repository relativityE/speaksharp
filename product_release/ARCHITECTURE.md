## Account-exit policy boundary

See the [account-exit policy boundary](./ENTITLEMENTS_AND_BILLING.md#account-exit-policy-boundary) for the account deletion, cancellation, and settlement rules.

**Status:** Authoritative (SSOT for system structure, boundaries, persistence & retention, and authority ADRs)
**Owner:** Engineering (relativityE)
**Last Reviewed:** 2026-12-29 (source reconciliation; independent review pending)
**Last Verified:** 2026-12-29 (bounded source reconciliation at `7ac19e0c`; deployed status and actual evidence remain in RELEASE_STATUS.md).
**Applies To:** The SpeakSharp beta platform — the React/Vite SPA, the Supabase persistence + Edge Function layer, and the CI/release machinery that ships them.
**Class:** Architecture invariant / ADR.
**Authority:** The source for system context, component boundaries and ownership, trust/data-flow, persistence & retention boundaries, identity & session lifecycle, the engine identity/provenance contract, requested-mode vs normalized-capability separation, failure/fail-closed boundaries, the release-identity mechanism, and the authoritative-source ADRs (entitlement, retention).
**Not Authoritative For:** user-visible product guarantees & the feature contract (→ `PRODUCT_REQUIREMENTS.md`); tier / entitlement / quota / billing *mechanics* and pricing (→ `ENTITLEMENTS_AND_BILLING.md`); the personal progress and next-action contract (→ `PROGRESS_AND_NEXT_ACTION.md`); STT runtime/data contracts, baselines, accuracy & SLOs (→ `STT.md`); deferred / future sequencing (→ `ROADMAP.md`); current deployment posture, run IDs & SHAs (→ `RELEASE_STATUS.md`); the entitlement *implementation* refactor (tracked separately as issue #1036).
**Supersedes:** `ARCHITECTURE.operational.md` and `CODEBASE_MAP.md` (interim sources; archived at documentation closeout per `DOC_MIGRATION_LEDGER.md`).
**Evidence Sources:** `DOC_MIGRATION_LEDGER.md` §3.C extraction mapping; the `frontend/` and `backend/` code paths cited inline; the engine-provenance contract proven in #1033; the release-identity mechanism (#1027).

## Current architecture — 29 December 2026 (source)

- One React/Vite customer application, Supabase Postgres/RLS and Edge Functions, one on-device Private v2 producer per recording. Native is an isolated deterministic test hook. Customer recording is Private-only; Cloud is not a customer entitlement, and the v4 and Browser paths are retired. The meaning model is separate from STT: Open Mic needs STT, Focus Points needs both and waits for both to become ready (#2302, #2306, #2317).
- The verified account-wide recording lease and document identity prevent simultaneous active takes; recovery reopens the same saved review rather than inventing a replacement. Admission, finalization, save, retention and coaching remain distinct states (#2079, #2300, #2324, #2327).
- A ten-minute cap is technical, not commercial. Keep draft transcript visible while finalizing, provide honest elapsed time, preserve confirmed saves, and leave a retryable pending state on uncertain save/readback. Never call a pending save lost.
- Server owns trial/paid access and actual Stripe identity. LIVE billing admission requires server-written enrollment and a confirmed email; test marks/reserved test identities take precedence. Stripe TEST runs only in a disposable local stack. The four billing functions share the pinned Stripe API version and explicit price/site/configuration identity. No secrets reach browser or telemetry.
- Paid-account closure is per-account: durable intent, billing-operation journal, settled checkout/subscription, cancellation before customer deletion, then account/data/Auth cleanup. An uncertain opening or Stripe effect stays fenced; expiry alone does not establish settlement. Completion authorization is separately enabled, tied to the exact deployed workers and configuration.
- Feedback has an optional reply address, not a promised response. Audio stays on-device; newest-one transcript retention and distinct save/coaching consents are unchanged. An opted-in coaching request may include text and measured delivery evidence; ordinary telemetry remains content-free.
- Release identity is exact source, actual served frontend, per-function publication and effective configuration; those are separate. Full Edge publication uses supported `forceBundle=true` and same-run provider readback, never a version bump inferred from a local bundle. See [operations](./OPERATIONS_AND_SECURITY.md) and [release status](./RELEASE_STATUS.md).



**Model evaluation and current release boundaries.** Private v2 may complete MVP. Model evaluation and fallback work require a separate current selection and acknowledged file ownership. Preserved #1567/#1568 source and unresolved model obligations remain provenance, not an active writer assignment or a prerequisite for v2 MVP acceptance. Evaluation is not promotion: v4 and any fallback configuration require comparable real evidence and explicit Product Owner selection. One producer remains locked for a take; full useful Open Mic/Focus and applicable device acceptance remain required for the selected customer configuration. This document grants no model acquisition, live execution or activation authority. A fallback is not "second-lowest WER"; it must be dependable across more devices and fail differently from the primary.

# SpeakSharp Architecture (v1)

Canonical statement of how SpeakSharp is structured: what the components are, who owns which decision, where data lives and how long it is kept, how identity and sessions flow, and the authority ADRs that resolve otherwise-ambiguous ownership. This is a **structural** doc, not a status or product doc: it changes by architectural decision, carries no volatile release facts, and routes product/entitlement/STT/scoring detail to its owning canonical document.

This is a **documentation** artifact. It defines structure and contracts; it does not change any application code, database configuration, quota, price, payment switch, or entitlement behavior. Draft/unshipped designs are labeled as such.

---

## 1. System context & component boundaries

SpeakSharp is a single-page web app with a thin serverless backend. The trust boundary runs between the browser (untrusted; holds only the anon key + the user's own JWT) and the server side (Supabase Postgres, Edge Functions, and CI, which hold service-role and vendor secrets).

- **Frontend** — React + Vite SPA hosted on Vercel (`https://speaksharp-public.vercel.app`). Owns all UI, the transcription runtime (in-browser STT), same-session transcript state, and client telemetry emission. Holds no privileged secret beyond the Supabase anon key.
- **Supabase Postgres** — the authoritative persistence layer for saved sessions and issue/feedback reports. Row-Level Security governs per-user access.
- **Supabase Edge Functions (Deno)** — the privileged perimeter: quota enforcement, checkout, user provisioning, and (pre-launch) the waitlist. They alone use the service-role key and vendor secrets.
- **Stripe** — billing/checkout provider, reached only from Edge Functions; both payment switches are OFF during the no-billing beta.
- **PostHog** — best-effort client-side product observability. Never a persistence source of truth.
- **Sentry** — error/failure capture and sanitized alerts; not feedback storage.
- **CI (GitHub Actions)** — the credential-backed generator for release gates and ops-health; vendor secrets stay server-side here, never in the browser.

## 2. Component responsibilities & ownership

Each capability has exactly one owning component, so behavior cannot silently diverge across callers:

- **UI / mode hierarchy / post-save surface** — frontend `session/` components; the single post-save surface is `StatusNotificationBar` ([code](../frontend/src/components/session/StatusNotificationBar.tsx)).
- **Transcription runtime & policy** — frontend `services/transcription/` (engine selection, policy, FSM).
- **Quota enforcement** — the `check-usage-limit` Edge Function + its RPC (server-side; the frontend pre-check is advisory only).
- **Billing / checkout** — the `stripe-checkout` Edge Function ([code](../backend/supabase/functions/stripe-checkout/index.ts)) behind the dual fail-closed switches.
- **Persistence** — the `sessions` and `user_issue_reports` tables under [migrations](../backend/supabase/migrations/).
- **Origin perimeter** — the shared exact-origin CORS helper ([code](../backend/supabase/functions/_shared/cors.ts)).
- **Release identity & ops health** — the build-time release injector in [vite.config.mjs](../frontend/vite.config.mjs) and CI ops-health.

## 3. Authoritative sources of truth (persistence vs observability)

| Domain | Authoritative source | Advisory (non-truth) |
| :--- | :--- | :--- |
| Billing limits / quota | Postgres migration schema + `check-usage-limit` RPC | frontend constants / pre-checks |
| Transcript state (in-session) | `useSessionStore` / same-session client memory | component local state |
| Saved session history | Supabase `sessions` row: metrics, structured next action, producer identity and — while `transcript_state = available` — the retained transcript | ephemeral UI-only metrics; removed legacy content fields |
| Issue / feedback reports | Supabase `user_issue_reports` (insert via `issueReportService.ts`) | PostHog capture / Sentry event id |
| Session lifecycle | the transcription FSM state | browser mount/unmount events |
| Telemetry / observability | — (never a persistence truth) | PostHog capture, Sentry events |

**Persistence vs observability is a hard boundary.** Supabase is the only authoritative persistence layer; a successful PostHog/Sentry client capture MUST NOT be read as a durable-write guarantee.

## 4. Trust & data-flow boundaries

- The browser uses the public client key and the signed-in user's JWT, never a service-role key. Server-authorized writes run through guarded, owner-scoped database RPCs (for example `complete_session_v2`) or through Edge Functions.
- RLS is the per-user isolation boundary on all user tables; new tables ship RLS-enabled (deny-all where only the service role should write).
- Vendor secrets (Stripe, service-role) live only in Edge Functions / Supabase / CI and MUST NOT be exposed to frontend code.

**Focus Points meaning matcher (#1995).** An on-device natural-language-inference model (`nli-deberta-v3-xsmall`, self-hosted
under `frontend/public/models/`, every file pinned in `meaningAssetPins.json`) runs in a Web Worker during recording and after Stop. It is on by default
(PO 2026-11-29, no separate opt-in): opening Focus Points loads it from the verified cache, or downloads it once and caches it. Meaning evaluation runs on the device; it never sends transcript text to an inference server. Optional transcript saving and coaching follow §5. When a bounded meaning check cannot verify a point, its user-visible result stays neutral; keyword-only evidence is not promoted to a semantic verdict. A worker still busy at that deadline is retired and reloaded from the cache only, never re-downloaded.
Flag: `VITE_FOCUS_MEANING_MATCHER_ENABLED` (on in production; off = no verified meaning result).

## 5. Transcript & audio storage & retention boundaries

- **Private STT audio never leaves the browser.** Private transcription runs on-device (Transformers.js, same-origin worker/model assets); raw audio is not uploaded.
- **Final transcript text is persisted only when the owner opted into transcript saving (#1835),** enforced by the
  `require_session_transcript_opt_in` trigger (migration `20261117105700`); AI coaching is a separate opt-in that requires
  saving, and `get-ai-suggestions` reads the owner's choice before provider work.
- **Final transcript text is persisted only for the newest transcript-bearing saved session per user.** Saving a newer eligible transcript expires every older transcript while preserving session history, derived metrics, and the structured next action. The approved policy identity is `newest_one_v1`; any `newest_two_v1` result is a release-blocking mismatch. The server-owned `transcript_state` (`available | expired | not_captured`) is the only authority for the distinction — clients never infer expiry from an empty string. Customer disclosure must distinguish the most recent user-readable saved transcript from the restricted service-only recovery copy for older expired text; saving a newer eligible session replaces the earlier user-readable text. The newest_one_v1 activation was verified in production on 2026-12-28 (activated 2026-09-20); do not claim recovery-copy destruction or a provider retention deadline without proof.
- **Retention boundary (ADR-2):** persisted session snapshots and issue reports are stored in Supabase under RLS; on-device Private audio is transient and never persisted server-side; CI UX screenshots are ephemeral (`retention-days: 1`). Transcript-derived `ai_suggestions` age out with transcript expiry and are absent from the current `PracticeSession` read model. The current retention policy does not replace account deletion: user/account deletion and the zero-residue contract still apply independently. Any change to what is persisted is an architectural decision recorded here.

## 6. Identity & session lifecycle

- Authentication is Supabase Auth; the authenticated home is `/practice`, the anonymous root `/` renders the marketing/product page.
- **One active transcription session per browser tab**, enforced by a `localStorage` distributed mutex; a start is refused while another context holds the lock.
- **One app instance per signed-in owner (#2055).** In one browser, `SingleBrowserInstance` holds a Web Locks
  (`navigator.locks`) lock for the owner (`services/browserInstance.ts`); a second tab is refused and asked to close the
  other one. Across devices, `AccountAppInstance` (`services/appInstance.ts`) asks the server to admit one instance per
  account. Runtime enforcement is a separate production decision; see [release status](RELEASE_STATUS.md) for
  its live state. The admission migration fails closed if the rollout row is missing; a missing RPC is not proof
  of OFF. The DB-owner-only setter serializes activation against lease acquisition and refuses OFF-to-ON
  activation while a fresh recording lease exists. Separately approve and verify OFF before rolling back either
  client; retain the schema while a frontend or Edge caller still uses it.
  The completed #2062/#2055 sequence is [historical rollout evidence](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-work-2026-12-09/STRICT_APP_INSTANCE_ROLLOUT.md),
  not a current rollout instruction or a live J6 verdict.
- **One active recording per account** is held server-side by `active_recording_lease` (migration `20260607040000`). A
  Start refused by another holder shows the lease refusal rather than starting a second recording.
- Component unmount **detaches UI listeners only** — it never destroys an active transcription service; the service lives until an explicit termination event.

## 7. Structural invariants

These govern behavior and take precedence over implementation preference:

- **Session** — only one active session per tab (mutex-guarded).
- **FSM** — transcription cannot enter RECORDING before a verified engine `READY` handshake.
- **Finalized-producer** — the "finalized" signal is published exactly once, at the terminal join, session-guarded; it feeds exactly one post-save surface and discards signals from a superseded session.
- **Commercial access** — access decisions fail closed. Active-trial and paid users receive the same Private capability; expired, unpaid users keep only account, billing-management, payment/upgrade and deletion access; saved work (History, Progress, exact-session review, PDF/export) stays closed until payment, enforced by the database (#1863). Private STT never routes to another producer.
- **Data** — final transcripts are append-only and monotonic (see §5).
- **Subscription (lifecycle)** — unmount detaches listeners but never destroys active sessions.

## 8. Engine identity & provenance contract (#1033)

One recording is produced by exactly one engine, and its provenance is recorded truthfully:

- The producing engine is latched immutably per recording; the persisted engine/mode fields describe the engine that actually produced the transcript.
- `sessions.attribution_status` is a constrained value (`legacy_unknown | pending | verified | unverified`); only `verified` counts as engine evidence, and an unconfirmable identity is `unverified` — never a fabricated engine token.
- No silent fallback: a change of engine is a new recording, not a relabel. (Proven end-to-end in #1033.)

## 9. Requested-mode vs normalized-capability separation

The mode a user *requests* and the capability the runtime *normalizes to* are distinct:

- A requested mode is validated against entitlement + device capability and normalized to an allowed engine; the normalized capability — not the raw request — drives the runtime and the persisted provenance.
- The engine selection is locked after normalization so a post-start path cannot silently swap engines.

## 10. Failure, retry & fail-closed boundaries

- **Quota** fails closed (§7 Billing).
- **CORS** rejects a present-but-disallowed browser origin with 403 before any auth/DB/provider/Stripe side effect (see §11).
- **Config** — Edge Functions load secrets lazily / guard with actionable errors; a missing service-role config returns a generic server error and writes nothing.
- **Retry/idempotency** — durable writes that may be retried are guarded by DB-level uniqueness (idempotency keys / unique indexes) so a retried create cannot duplicate a row.

## 11. Edge Function perimeter (exact-origin CORS)

The shared helper (`_shared/cors.ts`) enforces an **exact** origin allowlist — every candidate origin is parsed with the WHATWG `URL` parser and compared by exact `URL.origin` string equality; there is no substring/suffix/wildcard matching. A disallowed browser origin is rejected **403** before any side effect and receives no `Access-Control-Allow-Origin`; a request with **no** `Origin` (server-to-server, webhooks, trusted automation) is permitted but never gets a fabricated allow-origin header. The built-in allowlist covers the production host, approved product domains, and exact local-dev origins; preview origins must be added explicitly (fail closed otherwise). CORS is not authentication — each function keeps its own JWT/secret checks.

## 12. Release-identity mechanism

There is **no `version.json` endpoint** and no `__BUILD_ID__` JS define (removed in #1027 because inlining the volatile SHA rotated chunk content hashes every deploy and 404-ed long-lived tabs). The deployed commit SHA is injected at build time into `index.html` as an inline `window.__APP_RELEASE__` (release-inject plugin in [vite.config.mjs](../frontend/vite.config.mjs)); Sentry release-injection is disabled and Sentry reads the release at runtime from `window.__APP_RELEASE__`. Verify deploy/SHA equality by reading `window.__APP_RELEASE__` from the deployed `index.html` (or `window.__APP_RUNTIME_CONFIG__.release`) — an HTTP `200` from an arbitrary app URL is NOT proof (the SPA rewrite returns HTML for unmatched app paths). Any future version endpoint must be build-generated and asserted by `Content-Type` + schema + exact-SHA equality, never `200` alone.

This proves the served frontend’s source SHA, not the SHA-256 of the built output or the state of deployed Edge functions, database schema, or live settings. Those require separately bound evidence.

## 13. Implementation stack & rationale

- **Frontend:** React + Vite (fast HMR, static chunking, Vercel-native). In-browser STT via Transformers.js keeps Private audio on-device.
- **Backend:** Supabase (Postgres + RLS + Auth + Deno Edge Functions) — one managed platform for persistence, per-user isolation, and a small privileged perimeter.
- **Billing:** Stripe, reached only server-side, behind two independent fail-closed switches.
- **Observability:** PostHog (product analytics) + Sentry (errors) — both best-effort, never persistence truth.
- **CI/CD:** GitHub Actions (release gates, ops-health, migration deploys via gated `workflow_dispatch`) + Vercel (frontend). Secrets remain server-side.

## 14. Authority ADRs

- **ADR-1 — Entitlement authority.** Server-side commercial state is authoritative and fail-closed:
  - Active-trial and paid users receive the same customer capability allow-list: exactly `private`.
  - Verified paid access requires an exact Stripe customer/subscription binding and the approved monthly Price; a profile flag or frontend boolean is never sufficient.
  - Trial access requires the immutable server-side grant marker and server-authoritative window defined by `ENTITLEMENTS_AND_BILLING.md`.
  - Browser, Cloud, Native, provider names, and Private implementation variants never become customer capabilities through a tier or legacy grant.
  - Usage counters may remain for sanitized telemetry or compatibility, but they are not entitlement authority and cannot deny an active-trial or paid user.
  - Expired, unpaid users lose create/record/save/analyze capability and read access to saved work (history, progress, exact-session review, PDF/export); they keep only the account, billing-management, payment/upgrade and deletion surfaces defined by the product contract. Paying restores the same retained rows.
- **ADR-2 — Storage & retention boundary.**
  - Final transcript / session data MAY persist in `sessions` under RLS (see §5).
  - Raw Private audio remains on-device and is **never uploaded or persisted server-side**.
  - CI UX screenshots remain ephemeral (1-day retention).
  - This ADR does **not** approve indefinite or two-session transcript retention: the approved policy is `newest_one_v1`. Account deletion and zero-residue obligations remain separate and binding; retention convergence is not a substitute for deletion.
- **ADR-3 — Persistence vs observability.** Supabase is the sole persistence truth; PostHog/Sentry are never a durable-write guarantee (§3).
- **ADR-4 — Private-only producer.** Private is the only customer STT producer. There is no customer engine selector or silent fallback; the internal Native hook remains isolated to deterministic E2E, and producer provenance is truthful (§8).

## 14a. Enterprise readiness — structural implications (no buildout)

Requirements and triggers are owned by `PRODUCT_REQUIREMENTS.md` §10 (Product boundaries), which states that future enterprise capabilities require a new explicit product decision and are not implied by historical code or documentation; this records only what they would mean structurally, so the current design is not quietly foreclosed.

- **Isolation today is per-user row-level security.** That is the deliberate design and the current privacy guarantee. An organization model would layer *membership* on top of it — it must not replace or weaken per-user RLS.
- **Deletion must reach derived evidence.** Deleting a session has to remove or orphan-proof everything derived from it (transcript, delivery measurements, progress evaluation records, generated feedback). A deletion that leaves derived rows behind is not a deletion. *(Gap: no user-facing deletion path exists today → `ROADMAP.md`.)*
- **Auditability requires an append-only record.** Access and change logging cannot be reconstructed from mutable rows after the fact; it would need its own immutable record with a stated retention window.
- **Exports must reuse the stored evaluation, not recompute.** Any org-level export has to read the same persisted result the product displays, per the one-deterministic-truth rule in `PROGRESS_AND_NEXT_ACTION.md` §8a.
- **No tenant-PARTITIONED infrastructure is planned**, but logical isolation is required if the organization model ships. Separate per-customer databases/deployments and per-tenant models are **Declined**; **on-prem/self-hosted is classified Later**, not declined (`ROADMAP.md`, “Later — explicitly post-MVP”, which is the authority for Later and Declined work). **Org-scoped data must still be isolated between organizations** — membership and org settings would be enforced in the same row-level-security layer that already isolates users, never by a separate partitioning scheme. Reversing the decline is a new decision, not an incremental change.

## 15. Current limitations & open ADRs

- **Commercial integration in progress** — the canonical trial, paid, expiry, checkout, webhook, and activation seam is implemented and qualified through #1282 after its required database prerequisite. This document does not duplicate that implementation; `ENTITLEMENTS_AND_BILLING.md` owns the durable contract.
- **Retention and deletion are separate contracts.** The approved `newest_one_v1` policy expires every older eligible transcript while session history, metrics, and the structured next action remain. #1452's closed disposition records the dated retention correction; current deployed policy and applicable journey proof must be read from `RELEASE_STATUS.md`. Account-exit acceptance remains with #1643, including existing billing settlement, Auth uncertainty, storage/FK cleanup and verified residue. Historical schema casualties are provenance, not an instruction to recreate a migration or proof that the current schema still has the same defect. Production application and destructive customer proof require their separate exact authorization.
- **Durable telemetry/alert outbox + provenance registry** — DRAFT design only (#1006), **NOT shipped / NOT activated**. The persistence-vs-observability invariants above stand unchanged; do not cite the outbox as current behavior.
- **Private STT device verification** — every supported browser/device requires Private setup, record, finalize, save, and reopen proof before it is marketed as supported (→ `STT.md`).

---

## #1367 boundary reconciliation (2026-08-29)

The audio-boundary invariants above were re-verified against code and **hold**: transcription runs in a
same-origin worker and no audio upload path exists on the Private route.

To prevent that invariant being over-read, the transcript boundary is stated explicitly — it is a **different**
boundary:

| Data | Leaves the device? | Stored server-side? | Third party? |
|---|---|---|---|
| Raw audio | No | No | No |
| Transcript text | Only when transcript saving is opted in (`p_final_transcript` → `complete_session_v2`) | Only the newest transcript-bearing saved session keeps its transcript text | Only with separate AI coaching opt-in, which requires transcript saving. For Focus Points, this request can also send the saved topic and point labels. |
| Derived metrics | Yes | Yes | Coaching can send relevant metrics with its separate opt-in. When analytics is configured, selected content-free counts, pace and clarity may also be sent to PostHog; this path excludes audio and transcript text. |

"Private STT audio never leaves the browser" is correct. It does **not** imply the transcript stays local.
See `PRODUCT_REQUIREMENTS.md` §7.1 and the dated `DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md` §10.1.

<!-- clause-closeout:2026-10-28 -->
## Consolidated predecessor controls and interpretation

### Completion and retention failure boundaries

Preserve the distinction between a durable session/metrics write and successful transcript retention. A retention failure must not be presented as a lost session or a retained transcript; report the structured outcome and sanitized reason. Retention convergence, fresh completion, idempotent replay and conflicting replay need separate controls. Do not claim that in-memory retry content survives reload or that a content-free recovery draft can reconstruct a transcript. Progress must follow the authoritative successful metrics/session result rather than an obsolete secondary PATCH. Server-enforced character and UTF-8 byte bounds reject oversize input rather than silently truncating it. The historical #1314 values and two-transcript rotation are dated design evidence; the current newest-one contract governs acceptance.

### Database proof and rollback interpretation

A catalog readback that prints state and exits zero is diagnostic, not an enforcing gate. Prove grants, signatures, schema-cache resolution and the applicable retention coordinator with the actual target migrations; a single-connection simulation cannot establish concurrent lock contention. A full named-argument PostgREST probe distinguishes resolution from an invalid empty-call signature; PGRST202 alone does not establish which migration is absent. Preserve failure-injection evidence for partial application and PUBLIC EXECUTE exposure; do not assume CLI transaction wrapping. Rollback must restore all intended objects atomically, and a client already using a new RPC must be reverted before that RPC is removed. These are acceptance boundaries, not authority to apply the old packet or execute rollback.

### Stale-bundle and account-exit receiving controls

The P0 Private findings came from a stale pre-cutover browser and cannot qualify a later release. Preserve the pre-Start freshness mismatch/unknown negative, missing selector/terminal-state/recognized-text negatives, and the rule that a freshness prompt must not interrupt an active recording. Finalized filler total and chips use one coherent snapshot; empty measured filler data differs from unavailable data. Successful persistence clears Finalizing/candidate state, exact-session review and PDF agree while the transcript is retained, and each completion has one valid next action. Hosted account-exit proof must cover transcript/metrics/history removal, telemetry unlinking, immediate token denial, service-only tombstone/retry behavior and legacy-RPC bypass removal; PGlite alone cannot close hosted Auth. The predecessor three-session protocol used at least 35 seconds and 90 words per same-cohort session; retain this as an inherited qualification fixture, not a replacement for current Progress eligibility. Its newest-two eviction assertion is superseded by newest-one retention; the current receiving run must explicitly prove that policy while preserving the baseline/comparison and residual-metrics controls. Controlled WER artifacts are a distinct authorized evidence boundary, not permission to log speech in diagnostics.
<!-- /clause-closeout:2026-10-28 -->
