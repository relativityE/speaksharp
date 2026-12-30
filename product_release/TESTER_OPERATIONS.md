**Status:** Authoritative (SSOT for internal tester administration and evidence handling)
**Owner:** Product Operations / Quality
**Last Reviewed:** 2026-12-29 (source reconciliation; independent review pending)
**Last Verified:** 2026-12-29 (bounded source reconciliation at `7ac19e0c`; deployed status and actual evidence remain in RELEASE_STATUS.md).
**Applies To:** Internal release operators, invited testers, synthetic qualification accounts, and evidence handling.
**Class:** Procedure.
**Authority:** Tester preparation, scope verification, real-device execution, cleanup, and evidence recording.
**Not Authoritative For:** product policy (→ `PRODUCT_REQUIREMENTS.md`); billing mechanics (→ `ENTITLEMENTS_AND_BILLING.md`); gate definitions (→ `RELEASE_PROCESS.md`); current release posture (→ `RELEASE_STATUS.md`).
**Supersedes:** Earlier sample, Browser/Cloud tester-wave, accumulated-quota, and v4-exposure procedures in this file.
**Evidence Sources:** `QUALITY.md`, `RELEASE_PROCESS.md`, `STT.md`, and dated artifacts indexed by `EVIDENCE_INDEX.md`.

> [!IMPORTANT]
> **Whether human qualification is currently open, paused, or resuming is not recorded here.**
> `RELEASE_STATUS.md` is the sole source for that, and a copy of it in this document is a copy that
> goes stale silently — a tester who reads a resumed posture here after it was lifted there has no
> way to tell which one is current. This document holds the procedure that is true in every posture:
>
> - **A transport 200 or an attached hook is not telemetry proof.** Evidence is event-level readback
>   with a positive AND a negative control; an accepted request only shows something was sent.
> - **Record requested identity and observed identity separately**, and bracket the user's intent
>   through review and reopen. Where they diverge is the finding.
> - **Exercise the selected current customer configuration**, with complete useful Open Mic, full Focus
>   and partial Focus Points journeys. Exercising comparison candidates belongs to the separately
>   separately authorized model evaluation phase; it is not a current MVP prerequisite.
> - **Never ask the Product Owner to choose Preview, local, or internal testing.** The customer
>   surface is the only one their judgment is being asked about.

## Current operator scope — 29 December 2026

The 23 automated nightly legs are entirely unattended after the approved launch: no manual click, screenshot, provider judgment or per-leg approval. J2 and J9.a use the updated isolated Stripe TEST snapshot listener; the paid customer deletion pre-release proof is separate. Match the exact deployed app/worker identities, admission inputs and cleanup state; previous run evidence cannot establish a newly deployed identity. Preserve Gemini-first and existing bounded 4/4/4/2 fallback grants; no new quotas or vendor spend. The production test-account roster is checked explicitly; absent configured accounts are not silently provisioned. Marking/reviewer reset is an individually authorized operation. Never reuse a real customer or LIVE key in synthetic tests.

Human acceptance begins only after verified exact release and 23/23. Exercise current Private Open Mic and Focus Points (both models required), natural speech and rewording, two comparable takes, saved return/Progress, honest partial meaning, finalization, privacy choices, per-account deletion/access, and feedback. The PO tests the canonical live customer surface, not implementation internals. No human speech/coaching content in ordinary telemetry or receipts. Test findings and advisory coaching usefulness remain separate; human tests do not gate the automated nightly itself. No invitation or production mutation without owner authority.



**Model evaluation and current release boundaries.** Private v2 may complete MVP. Model evaluation and fallback work require a separate current selection and acknowledged file ownership. Preserved #1567/#1568 source and unresolved model obligations remain provenance, not an active writer assignment or a prerequisite for v2 MVP acceptance. Evaluation is not promotion: v4 and any fallback configuration require comparable real evidence and explicit Product Owner selection. One producer remains locked for a take; full useful Open Mic/Focus and applicable device acceptance remain required for the selected customer configuration. This document grants no model acquisition, live execution or activation authority. A fallback is not "second-lowest WER"; it must be dependable across more devices and fail differently from the primary.

# SpeakSharp Tester Operations

This procedure administers testing of one Private Practice product. It never authorizes a deployment, migration, production data change, payment activation, trial activation, release tag, or tester dispatch.

---

## 1. Read current authority before acting

- Read the exact current source, deployed frontend, Edge, database, and release identities from `RELEASE_STATUS.md`.
- Confirm the Product Owner has authorized the specific operation and window.
- Use only the approved production URL for human testing. Never share a mocked/local test URL as production.
- Confirm production has no auth bypass, internal routes, test flags, mock credentials, or source maps.
- Record the exact account class used: active-trial, paid-continuation, expired, synthetic automation, owner, or invited tester.
- Do not infer acceptance from green CI or a historical artifact.

---

## 2. Scope verification

Every customer test account receives the same Private-only product while entitled.

### Primary active-trial path

- Use a newly provisioned account only after the accepted commercial-trial foundation and separately authorized activation are applied.
- Verify the immutable trial-grant marker and server-authoritative start/end values through approved read-only evidence.
- Prove Private setup, Open Mic, optional Focus Points, recording, stop, save, review, History, Progress, export, account management, and upgrade access.
- Prove the boundary immediately before, at, and after expiry.
- Prove client-clock manipulation cannot extend the trial.
- After expiry, prove new recording/save/analysis is denied and saved work (exact-session review, History, Progress, export) is closed until payment (#1863), while account management/deletion, billing management and upgrade remain available. Prove that one take begun before expiry finishes and saves, and that the payment wall then shows (#1900; `ENTITLEMENTS_AND_BILLING.md`).

### Secondary paid-continuation path

- Use only an account whose Stripe customer, subscription, configured $10 monthly Price, and database binding are authoritative and mutually consistent.
- Prove the same Private Practice journey as the active-trial account.
- Prove billing-management access and continued entitlement after the trial window would otherwise expire.
- Never create a real charge or synthetic paid binding without the exact written authorization and runbook window.

### Legacy-state negatives

For active-trial and paid accounts, prove that exhausted retired sample fields and usage above former daily/monthly thresholds do not deny, nudge, or auto-stop practice. Those fields may exist for migration compatibility but have no product authority.

---

## 3. First-time tester proof

The first-time proof must execute the current customer journey, not a retired workflow:

1. clear model storage for the disposable account/browser profile;
2. create or provision the account through the authorized path;
3. confirm the expected commercial state;
4. prepare Private STT and record on a real supported device;
5. stop, save, reopen the exact session, review Progress, and export;
6. verify no alternate transcription choice or sample/quota messaging appears; and
7. verify cleanup with a post-delete lookup when the account is disposable.

A green journey does not prove cleanup. If deletion or the post-delete lookup is skipped, fails, or is ambiguous, record the account as possibly orphaned and fail cleanup evidence.

Reusable qualification accounts are not disposable. Their purpose, owner, commercial state, and retention must be recorded explicitly.

### Automated live account selection

- The source of truth for an account's binding is the maintained spec and its approved workflow. Inspect both before reporting that a credential is missing. GitHub injects credentials; never read or print values. Maintained account emails are repository variables; passwords are secrets. The create-only throwaway Free workflow uses a fixed email variable and password secret, never a maintained-account fallback. A collision or uncertain identity stops the run.
- Use maintained Free accounts for ordinary Free authentication and Pro accounts for authenticated Pro-path checks. Checkout and soak use their dedicated fixtures. The daily canary uses the active-trial lane; a maintained paid-canary identity does not authorize real paid proof.
- Use the read-only verification action in [Setup test users](../.github/workflows/setup-test-users.yml) to confirm configured accounts and tiers. Prefer a registered spec that creates and deletes its own fixture. Only use [Setup throwaway Free test user](../.github/workflows/setup-throwaway-test-user.yml) or the registered disposable-user command when the exact test expects a supplied fixture and production writes are separately approved.
- For a live diagnostic, select a currently maintained spec using the registered evidence in [QUALITY.md](./QUALITY.md) and the targeted inputs in [RC gates](../.github/workflows/rc-gates.yml). Confirm the spec exists at the tested SHA. For a diagnostic that needs fresh entitlement state, use its run-owned fixture and verify the entitlement assertion and a zero-result post-cleanup lookup. A targeted diagnostic is not a full release-gate pass.

---

## 4. Real-device matrix

CI does not qualify real microphone hardware. Human and real-device testing is post-MVP (PO, 30 November 2026; `QUALITY.md` §7a); this matrix applies once it opens. Execute #1258 on:

- desktop Chrome at the supported baseline;
- desktop Safari and Firefox for the documented support/failure posture;
- iPhone Safari at 320, 375, and 390 CSS pixels where applicable;
- built-in and external/Bluetooth microphones; and
- desktop layouts at 1024, 1280, and 1440 CSS pixels.

For each row capture device, OS, browser/version, microphone route, source/deployed SHA, account class, model/setup state, recording duration, transcript/save/reopen result, layout/overflow result, and sanitized failure evidence.

Required behavior includes:

- correct mic → transcript → Progress → coaching order;
- no horizontal overflow;
- accurate ready/recording/finalizing/saving states;
- immediate-speech, leading-silence, opening/tail, and long-recording cases;
- recoverable permission, model, network/setup, backgrounding, and microphone-disconnect failures; and
- no transcript/audio/raw model content in logs, analytics, screenshots, or issue payloads.

On failure, capture only content-safe diagnostics and file one narrowly reproducible issue. Never paste secrets or customer speech into GitHub.

---

## 5. Canary contract

The scheduled canary runs **active-trial Private Practice** daily. Its Monday schedule adds **Stripe test-mode billing qualification**, not a live paid-continuation browser journey. Manual dispatch is active-trial diagnostic only. The [canary workflow](../.github/workflows/canary.yml) checks the served release and a fresh read-only readiness response in the reviewer-free `canary-readiness` environment. The smoke runs only if both checks pass. The protected `production-db` environment is still required for database changes, not for the nightly check.

Accept the cutover only after an actual scheduled run reaches smoke without an approval wait, records the exact served release, and proves that its run-owned account was cleaned up. A manual run, a skipped smoke, or an approval wait is not unattended proof.

Use the deployed release identity, account class, and content-safe receipt when recording results. A green active-trial run does not prove paid continuation, and Stripe test-mode billing is not proof of a real paid customer's retained access. Where paid-continuation proof is in scope, follow the separately authorized procedure in §2 and the gate definitions in [RELEASE_PROCESS.md](./RELEASE_PROCESS.md). This does not change release acceptance requirements.

---

<a id="6-private-v4-administration"></a>

## 6. Current Private model qualification

Private v4 is retired in this source. Its historical IDs remain readable, but it
cannot start a recording or a new comparison. Verify the model actually served
for any separately authorized run; source changes are not deployment evidence.

The current comparison authorization workflow offers only `v2:base.en/open_mic`
and `v2:base.en/focus_points` as dispatchable cells. These are two modes of the
same model, not authorization for a two-model comparison. The procedure below
is retained to interpret historical receipts only.

<a id="61-authorized-two-candidate-production-comparison"></a>

### 6.1 Historical two-candidate Production comparison (do not dispatch)

This retained procedure records the accepted #1565 model evaluation protocol. It is not available for a new four-cell comparison under the current selector. It exercises the
canonical Production deployment; a pull-request Preview, local build, URL flag, browser-storage value, or
visible customer control is not qualifying evidence.

Preparation is separate from execution:

1. The **authorization boundary is GitHub**; the **execution boundary is the Product Owner's device** (Product
   Owner decision 5651663038; PM decisions 5651830241 and 5651842972). No private key, signed envelope, public-key
   pin or second workflow exists. Each spoken take is authorized by one successful attempt of the existing
   `.github/workflows/rc-gates.yml` with `gate=comparison-authorization`, dispatched **by the repository owner
   against the exact reviewed candidate head**. Its single job refuses unless the requested release is exactly the
   commit the run executes and the release Production serves, and the owner dispatched and triggered the run. It
   then generates the one-use `comparison_nonce` and uploads a content-free, attempt-named artifact naming the
   repository, workflow path/ref/revision, run, attempt, actor, release, origin, cell and evidence document. The
   authorization has **no wall-clock expiry**: one attempt authorizes one cell, and a rerun is a new attempt with a
   new nonce. Main ancestry and accepted-tree equality are verified after the authorized merge, as closure gates.
2. Launch a dedicated browser profile and process with no other debugging tools (no DevTools, observer, extension debugger
   or second automation client), with its remote-debugging endpoint bound to loopback port 9222. Open
   exactly one `https://speaksharp-public.vercel.app` tab and sign in manually through the normal product path.
   Never expose the debugging endpoint off-device.

The historical two-candidate packet paired an Open Mic and a Focus Points take for each of v4 and v2. Moonshine was deferred and was not authorized under that procedure. The
Focus Points count is user-selected within the MVP's 1–7 range; the comparison does not prescribe four or
any other count. Every point the user enters and substantively speaks must remain present, in order, and be
evaluated. Generate one lowercase UUIDv4 as the evidence-document id and reuse that id for exactly these
**four rows**; a later comparison packet requires a new id. Immediately before each take:

1. Dispatch the authorization for that exact cell against the reviewed candidate head:
   `gh workflow run rc-gates.yml --ref <candidate-branch> -f gate=comparison-authorization -f comparison_cell=<candidate-id>/<open_mic|focus_points> -f comparison_release_sha=<40-char-sha> -f comparison_evidence_document_id=<uuidv4>`,
   wait for it to succeed, and note its run id and attempt.
2. Prepare the take, with the GitHub CLI authenticated to read the repository and its Actions artifacts:
   `node scripts/human-test/prepare-take.mjs --candidate <candidate-id> --journey <open_mic|focus_points> --release <40-char-sha> --authorization-run <run-id> --authorization-run-attempt <attempt> --out /absolute/evidence/control.json`.
   It live-reads that exact attempt from GitHub first: `rc-gates.yml`, manual dispatch, completed successfully,
   executed revision equal to the release and to the artifact's workflow ref, actor and triggering actor equal to
   the repository owner, and jobs showing one successful `Model Comparison Authorization` job with every other gate
   skipped. The artifact must name this candidate, journey, release and origin; on any mismatch it HOLDs without
   attaching. It then installs only the one-use authorization, boots one fresh document, removes the installer,
   switches the candidate, requires requested = observed = expected on the authorized release, and **disconnects**.
   It never pauses workers, enables network observation, or injects a tripwire (RWT-01, PO/PM 5663876247).
3. Start only after it prints `DISCONNECTED` — no debugger attachment was observed before arming or after control disconnect. The endpoint cannot prove exclusive
   custody, so keep that browser free of other debugging tools for the whole take. Use the product
   normally: start, speak, stop, wait for persistence and review, inspect Focus Points when applicable, and use
   Practice again/Retry where the run requires it. Do not refresh or reuse an authorization; it is removed after the
   first document, and its nonce is evidence for exactly one take.

**Privacy evidence is separate.** Run the privacy diagnostic in a separate browser profile and process, never against the take's
debugging endpoint. Audio-egress verification runs in its own session with
`corepack pnpm human-test:observe -- --privacy-diagnostic …`. That observer pauses workers and replaces network APIs
to inspect payloads, so its receipt is stamped `evidenceKind: privacy_diagnostic` and can never qualify a
comparison row or supply journey, performance or model-quality evidence.

The first successful authorized switch for the evidence document automatically emits the governed
`telemetry_positive_control`; the **other three** switches do not. Set the packet's `positiveControlNonce`
to the evidence-document UUID reported by the control receipt. For each candidate row, copy
`comparisonNonce` from that row's control receipt, then copy `journeyId`, `attemptId`, and `attemptSeq`
from the trusted readback's `session_started` event carrying that `comparisonNonce`. Those three values are
the app's native telemetry identity, not values derived from the nonce; the validator refuses any row whose
copies differ from the authenticated readback, so operator-authored correlation cannot substitute for
emitted telemetry.

A candidate row counts only when requested, expected, and observed identities agree for the whole take;
the saved session has a named persistence ID; the receipt is a non-dry-run `PASS` pre-take control that
disconnected before the take; and the #1421 decoded
PostHog readback links the same release, evidence document, candidate, journey, attempt, sequence, and
run-issued comparison nonce. A SHA-256 binding over pinned canonical bytes (version, nonce, persisted UUIDv4)
proves the exact saved session without putting the raw database session ID in PostHog. Gemini evidence
binds that persisted ID independently. A missing binding HOLDs the row; it never degrades or scores a model.

Run `corepack pnpm human-test:validate-downselection -- /absolute/evidence/model-downselection.json --telemetry-authority /absolute/trusted/posthog-readback.json --gemini-authority /absolute/trusted/gemini-session-readback.json` only
after **all four** candidate/journey cells and the locked Gemini evidence are present. It reads every receipt's
authorization attempt and its jobs back from GitHub and refuses a missing run record, an attempt that is not the
owner-dispatched and owner-triggered, successful `comparison-authorization` job at the exact release, a run reused
by another row (including through a rerun attempt), or any candidate, journey, release, origin, document, nonce, or
session-binding mismatch. The validator must remain
`HOLD` until a separate Product Owner-authored approval artifact names **distinct primary and fallback
roles** and cites the exact completed packet digest. It carries **no sits-out role**: the authorised matrix has
two candidates, so nobody sits out, and the validator requires `sitsOut` to be null. A deferred candidate is
not a sitting-out candidate — sitting out means it ran the comparison and lost, while deferred means it never
entered — so naming Moonshine there is refused rather than recorded. The validation command requires authenticated
GitHub CLI read access (or `GH_BIN` pointing to it), plus the separately downloaded artifacts from the
trusted default-branch readback job. It compares the retained approval to the live comment and both inline
evidence sections to those independent authorities;
a local or edited JSON file cannot substitute because the command verifies GitHub artifact attestations for
both authority files before reading them. Generate those files by dispatching
`model-downselection-authority.yml` from the default branch against the commit containing the completed
packet, then download the attested artifact without editing it;
a local JSON file claiming `OWNER` authority cannot pass by itself. A passing packet is decision evidence; it is not
merge, deployment, migration, or runtime-promotion authorization.

**#1437 journey diagnostic (nonqualifying, committed audio).** Dispatch `rc-gates.yml` against the exact
candidate head with `gate=gate-3-dast`, `diagnostic_dast_spec=tests/live/practice-loop-journey.live.spec.ts`,
`diagnostic_dast_grep` naming exactly one candidate (for example `candidate v2:base.en`),
`comparison_cell=<that candidate>/open_mic`, `comparison_release_sha` and `comparison_evidence_document_id`. The
Gate 3 job mints the nonce in its own run attempt before the spec starts, and the spec live-reads that
in-progress attempt before navigating. Missing, stale or inconsistent run or release metadata HOLDs with a named
reason before any product step. The job keeps its deliberate terminal rejection: the diagnostic creates and
qualifies no four-cell evidence, and it never replaces a Product Owner spoken cell.

---

## 7. Evidence and cleanup

- Record exact source, deployed frontend, Edge manifest, database migration, configuration, and account-state identities.
- Label evidence as local, mocked, preview, disposable PostgreSQL, production read-only, production journey, or real device.
- Store dated evidence under the governed evidence path and index it through `EVIDENCE_INDEX.md`.
- Record synthetic-account creation and verified cleanup. Persistent count delta must be zero unless an explicitly retained qualification account is named.
- Treat missing, stale, wrong-SHA, contaminated, or content-bearing artifacts as invalid evidence.
- Current pass/fail status belongs only in `RELEASE_STATUS.md`.

---

## 8. Stop conditions

Stop immediately on an unapproved mutation, unexpected account binding, content leak, wrong deployed SHA, ambiguous commercial state, alternate customer engine, entitlement bypass, or failure to clean up a disposable account.

Report the exact contradiction, what remained read-only, the safe remaining work, and the required Product Owner decision. Do not improvise authority or soften a failed gate.

<!-- clause-closeout:2026-10-28 -->
## Consolidated predecessor controls and interpretation

### Known-speech filler diagnostics

Optional known-speech diagnostics compare canonical live/persisted counts, diagnostic transcript recount and an acoustically verified reference; a discrepancy does not authorize changing the count source. Retain three original controls: the static script has um×3, so×2, like×2, uh×1 and basically×1 (nine all-key occurrences); the honestly custom-word script has three occurrences; the no-filler script has zero. Nine all-key occurrences is not nine coachable um/uh/ah fillers. Raw custom words must be represented by custom_N identifiers in artifacts. Preserve completeness: missing or malformed observations are not measured zero. Historical clarity/score diagnostic fields do not revive the retired universal score. The original verbatim public fixture text is preserved in the clause receipt; use only the selected Private customer path and separately authorized operator execution, not the historical Cloud/Native mode matrix.

### Journey execution and cleanup boundaries

Before an authorized run, bind the selected served frontend, backend and schema evidence to the frozen execution manifest. Repository main may advance through tooling-only merges; do not require main to equal the served product without inspecting component scope. Keep run-owned accounts separate from maintained accounts. Record received, sent-only, unobservable and missing telemetry separately, including settled action binding for feedback. Cleanup needs a post-delete residue check; policy-retained feedback must have its user link cleared. Stop on identity drift, unplanned provider failure, interruption or uncertain cleanup. Historical runbook instructions to start now, repair credentials or retry do not authorize a new window, account mutation or fault injection.
<!-- /clause-closeout:2026-10-28 -->
