**Status:** Authoritative (SSOT for user-visible product requirements)
**Owner:** Product Owner (relativityE)
**Last Reviewed:** 2026-12-29 (source reconciliation; independent review pending)
**Last Verified:** 2026-12-29 (bounded source reconciliation at `7ac19e0c`; deployed status and actual evidence remain in RELEASE_STATUS.md).
**Applies To:** The SpeakSharp individual speaking-practice product. Enterprise expansion is future direction, not current scope.
**Class:** Product requirement.
**Authority:** User-visible product guarantees, failure behavior, non-goals, and the feature contract.
**Not Authoritative For:** billing and entitlement implementation mechanics (→ `ENTITLEMENTS_AND_BILLING.md`); Progress calculations (→ `PROGRESS_AND_NEXT_ACTION.md`); STT implementation, baselines, and SLOs (→ `STT.md`); persisted schema and retention (→ `ARCHITECTURE.md`); release sequencing (→ `ROADMAP.md`); deployed status (→ `RELEASE_STATUS.md`).
**Supersedes:** Earlier multi-product, multi-engine, Free/Pro tier, and accumulated-minute-quota statements in this file are retired.
**Evidence Sources:** Product Owner launch-contract decisions recorded on #1290; canonical owning documents listed in §12; executable repository contract guard.

## Current user experience and scope — 29 December 2026 (source)

- SpeakSharp is one private practice product: Open Mic for unstructured practice, Focus Points when specific ideas must be checked. The latter requires the user's points and both on-device models ready; it is not a separate price tier. Both start only on the user's mic action, continuing that same action after model preparation.
- Live transcript draft stays visible while finalizing; present honest elapsed progress, ten-minute recording limit and a warning before the cap. Recover pending/failed save and the same review without fabricating success or discarding an admitted take. Stop reasons are shown accurately.
- Focus meaning is semantic, not simple keyword matching. Only fully made points turn green live; after Stop, separate made, partly made, missed and meaning unverified. Say e.g. "2 of 4 points made, 1 partly"; never credit partial/unspoken points as complete. The same saved result drives coaching/review, not reclassification on reopen. Paraphrase, accent, room and device performance still need actual use evidence.
- Session improvement is a personal delivery assessment: filler 30, pause 25, pace 25, transcript 20 (Focus meaning or opted-in Open Mic transcript ratings; /80 if unavailable), up to four earlier matching sessions. Show honest first baseline, signed points, component breakdown and no fabricated zero. Weekly practice goal and separately selected improvement priorities are not scores; Compare and recent saved sessions support return practice.
- AI coaching is optional, requires save consent, and uses the saved take and measured evidence. Exactly "What went well" and "What to improve"; no invented quote, unsupported claim or duplicate generic advice accepted as useful. Actual usefulness is observed separately from functional response/availability. Raw audio is never uploaded; newest-one transcript retention does not erase saved measures/history.
- Trial 30 days no card, $10/month same product; expiry enforcement, enrolled LIVE paid continuation, cancellation preserving remaining access, permanent account deletion (including paid customers) and no real-user/test credential mixing. Visible current header still says PRO for a confirmed payer; approved replacement Trial/Active with honest last-14-day server-derived trial countdown is in the integrated follow-up candidate, not yet deployed. No permanent feature-limited Free product.
- Share Feedback is signed-in contact: report a problem, ask a question or share an idea. Optional reply address; a follow-up is not guaranteed. No invented session attribution, no transcript/audio in ordinary reporting. Human device/usefulness checks and go/no-go are distinct from CI; source does not establish deployed behavior. See [release status](./RELEASE_STATUS.md).



**Model evaluation and current release boundaries.** Private v2 may complete MVP. Model evaluation and fallback work require a separate current selection and acknowledged file ownership. Preserved #1567/#1568 source and unresolved model obligations remain provenance, not an active writer assignment or a prerequisite for v2 MVP acceptance. Evaluation is not promotion: v4 and any fallback configuration require comparable real evidence and explicit Product Owner selection. One producer remains locked for a take; full useful Open Mic/Focus and applicable device acceptance remain required for the selected customer configuration. This document grants no model acquisition, live execution or activation authority. A fallback is not "second-lowest WER"; it must be dependable across more devices and fail differently from the primary.

# SpeakSharp Product Requirements

SpeakSharp is one **Private Practice** product. It helps an individual rehearse a real speaking moment, receive useful feedback, choose one next action, and see comparable personal progress.

This document defines requirements. It does not activate billing, grant a commercial trial, apply a migration, deploy code, or claim that an unqualified release is live.

---

## 1. Target user and job

The primary user is an individual professional rehearsing an interview, update, presentation, or difficult conversation who wants private practice, immediate actionable feedback, and visible personal progress.

The product must let that user:

- rehearse privately without exposure or judgment;
- receive one useful next action rather than a wall of metrics;
- compare progress with their own earlier comparable practice; and
- understand where their audio and saved records go.

Enterprise and team features are deferred until the individual Practice Loop proves demand.

### Strategic hierarchy and present evidence

These terms are deliberately separate; shipping a feature does not prove the next layer:

| Level | SpeakSharp position | Present evidence state |
|---|---|---|
| **Differentiator** | On-device transcription combined with a private Practice Loop, one next action and personal comparable progress | **Credible and implemented.** The precise promise is local STT audio processing, not that every transcript-derived operation is local. |
| **Value proposition** | Rehearse an important speaking moment privately, understand one thing to change and see whether comparable practice improves | **Clear product hypothesis; customer demand and willingness to pay are unvalidated.** |
| **Competitive advantage** | Trust from a specific data boundary plus low marginal transcription cost and a focused repeat-practice experience | **Possible, not proven.** No conversion, retention, CAC, serving-cost or gross-margin evidence establishes superior economics. |
| **Economic moat** | Privacy reputation plus accumulated, consented personal progress and evidence about which accepted actions are followed by improvement | **No established moat.** The recommendation→attempt→directional-outcome loop exists technically, but durable retention, outcome lift and pricing power are not demonstrated. Compliance/test machinery may support trust and enterprise sales; it is reproducible and is not a moat by itself. |
| **Alpha** | Excess investor return from an underpriced durable business | **Not applicable today.** SpeakSharp is private and pre-revenue; the analogous privacy-constrained demand thesis remains untested. |

Filler counts, pace, clarity metrics, generic AI advice, reports and real-time feedback are competitive-parity capabilities. They support the Practice Loop but do not carry the strategy alone. Personal Progress being implemented is also not proof of switching costs: users must return, accept actions and value the accumulated history before that claim is earned.

### Free-pilot success metrics (proposed targets)

The free pilot exists to answer three questions: does the loop get repeated, which next actions get followed, and would users pay $10/month. These metrics define success for that pilot. The targets are **proposals for the Product Owner to confirm**; none has been measured. Real pilot users are post-MVP, so this section defines what the pilot must measure. It does not claim the measurement is instrumented or live.

| Metric | Definition | Proposed target |
|---|---|---|
| Activation | A new user completes and saves a first take within 15 minutes of signing up | 60% of new users |
| Loop completion | After a take, the user records a second take in the same visit | 40% of first-take visits |
| Action follow-through | The second take moves the metric the next action named, in the suggested direction | 50% of completed loops |
| Return before the moment | The user practises on two or more separate days | 30% of activated users |
| Perceived readiness | One question after the real speaking moment: "Did SpeakSharp help you prepare?" (1–5) | Median 4 |
| Trust | Users who decline transcript saving still complete the loop | No lower than users who opt in |

Action follow-through counts only next actions the product may name (§5): a filler count is never a next-action target, so it never enters this metric. Any willingness-to-pay finding is a pilot learning goal, not a metric with a target.

---

## 2. Private Practice Loop

The repeatable loop is:

> Practice → review feedback → try one focused improvement → see progress → repeat.

Requirements:

- **Open Mic is primary.** A user can begin an unscripted practice without preparing an objective.
- **Focus Points is optional guidance.** A user may prepare a brief and review point coverage, but Focus Points state must never leak into a later Open Mic take.
  - **How a point is judged.** Focus Points uses an on-device meaning check during recording and after Stop. The transcript never leaves the device for this check. Opening Focus Points prepares speech and meaning models from cache or by one-time download; Start waits for both. While recording only a verified fully made point turns green; after Stop a verified partly detected point is yellow and a verified not detected point is red. Unverified meaning stays neutral, not a keyword-based final meaning verdict. The matcher can miss heavy rewording. Production control: `VITE_FOCUS_MEANING_MATCHER_ENABLED` (see `OPERATIONS_AND_SECURITY.md`). This is the product contract, not proof of live timing or every paraphrase.
- Every successfully finalized recording persists the user-owned evidence required for review and comparable Progress.
- Progress is measured against the user's own eligible practice history, never an unexplained universal grade.
- The product presents one next action at a time.

The detailed comparison and repair rules belong to `PROGRESS_AND_NEXT_ACTION.md`.

---

## 3. Customer surfaces and journey

The active customer journey is:

> Public Home → Account Access → Practice Home → Open Mic or optional Focus Points → Practice Session → saved review and Progress.

Existing authenticated users may skip Account Access. Public `/help` exposes sign-in recovery and privacy/account-deletion guidance without requiring authentication; the landing sample is explicitly illustrative, not a customer recording or performance claim. Public, signup, Practice, Pricing, Analytics, legal, and tester surfaces must all describe the same Private-only product.

Guided Rehearsal and Live Meeting Companion are not active customer products. They must not appear as available choices or entitlements.

---

## 4. Transcription contract

- Every customer recording uses **Private**, on-device speech-to-text.
- Audio used for Private transcription does not leave the user's device.
- A one-time model download may require a network connection. The first-use UI quotes the approximate pinned speech-model file size and the additional Focus Points meaning-model file size; supporting runtime files and browser caching affect actual transfer. After setup, transcription runs locally subject to documented platform limitations.
- A recording has exactly one STT producer. There is no mid-recording engine switch and no silent fallback.
- Browser and Cloud transcription are not customer choices or entitlements.
- Native exists only as an isolated deterministic E2E hook. It is not a customer entitlement, production fallback, or public product term.
- A Private transcription failure must show an honest retry or failure state; it must not route the recording to another provider.

The implementation and attribution contracts belong to `STT.md`.

---

## 5. Recording and feedback contract

- The individual-recording technical safety cap is **10 minutes**.
- The 10-minute cap is not a commercial quota and does not reduce or accumulate across recordings.
- Active-trial and paid users have no daily or monthly recording-minute allowance.
- Usage counters may support sanitized operations or telemetry, but they must never deny, nudge, or auto-stop an entitled user.
- During a session, the interface may show the transcript and delivery evidence supported by Private STT.
- After save, the interface shows one authoritative completion/status surface with review and next actions.
- A recording is evaluated only after the mode-specific save requirements are satisfied. Focus Points evaluation additionally requires confirmed objective registration.
- **Filler counts are a lower bound.** The on-device model misses or mislabels many short fillers in real speech (see Known limits, §8.1), so a filler count means "at least N". The interface labels it that way and discloses the limit in one line. A filler count is never the next action, a Progress target, or praise ("very few fillers"). A missing or unverified count is shown as unavailable, never as zero. In the follow-up candidate, an explicit valid count for every counted filler key over real spoken words can show "0 detected (best effort)" consistently in review, Progress, PDF and assessment; it is not proof there were no spoken fillers. *This is a requirement, not a deployed-state claim; live state belongs in `RELEASE_STATUS.md`.*

### C10 — Honest Start and repeat-take readiness

> **Standalone.** Everything needed to build C10 is in this section. It's scoped to the gaps found in the App Dev gap check (mock browser, engine setup delayed 6 s, 15 Oct 2026). Behaviour that already works is listed under **Keep** so it isn't rebuilt.

**Historical diagnostic (15 October 2026).** In that mock-browser setup, repeat Start took about 5.8 s in preparation and about 0.5 s in engine and microphone start. The waiting and stale-status observations motivated C10; they are not current deployed timings. Current source gives a distinct waiting status and uses the real-frame boundary for `Speak now` (`SessionPage.tsx`).

**Keep (already correct, don't change):**
- One start at a time: the pressed button is disabled within 0.3 s, and repeat presses do nothing.
- The live state: `● RECORDING 00:00`, the stop button, the waveform and `Live Transcript`, shown when recording begins.
- `Speak now`, gated on real mic frames. *The existing cue is reused. If the real-frame check shows it absent or early, it remains a required RWT start-up defect to fix.*

**Where the waiting state appears.** The **status bar** (the full-width bar under the header) is the single place for start-up status, because it's where the app already shows `Session saved.` and the live recording message. The pressed button shows that it's working. Nothing else on the page changes during the wait. The review, transcript and `THIS RUN` stay as they are until recording begins, as today.

**One definition of "recording begins".** Recording begins when capture is ready on real microphone frames, including silence. Entering the recording state or finishing warm-up is not enough on its own. Every live indicator uses this one moment: `Speak now`, the timer, `● RECORDING` with its red dot and the live waveform. Only the Private engine's own readiness counts; no other engine state is treated as live.

**Build these four things:**

| # | When | What the user sees |
|---|---|---|
| 1 | From the press until recording begins | The pressed button keeps its size and position, is disabled, and its label changes to `Starting…`. This applies to `Practice again?` and to `Start recording` (and the space-bar start). |
| 2 | Same period | The status bar shows a small spinner and `Getting your mic ready…`. It **replaces** whatever the bar showed (`Session saved.`, `Finalizing your transcript…`, etc.), and the bar's right-hand action (e.g. `Progress →`) is hidden. On a first take, the recorder card's `Mic ready on this device` indicator is **hidden** for this period. No timer, red dot, `RECORDING` or waveform appears anywhere until recording begins. |
| 3 | 10 s after the press, if recording hasn't begun | The status bar adds `This is taking longer than usual.` after the message, and shows a `Try again` button in its right-hand slot. `Try again` cancels the start in progress and waits until the old engine and mic are confirmed released before beginning exactly one new start. If that release can't be confirmed, or the cancelled start doesn't finish closing, no new start begins and the status bar says so truthfully (the existing could-not-confirm message). If the take went live, or an unsaved recording is waiting to be saved, `Try again` does nothing. **It never creates a second engine.** The 10 s count restarts (back to row 2) only when the new attempt actually starts. |
| 4 | Recording begins | The status bar's live message slot shows `Speak now`, in place of the generic `Recording active`. **Any previous take's message is cleared,** and `Finalizing your transcript…` must never show during a new take. |

If the start fails, use today's start-failure message and behaviour, unchanged. The pressed button goes back to its original label, and is enabled again only once the old engine and mic are confirmed released.

**Wording.**
- New: `Getting your mic ready…` and `This is taking longer than usual.`
- Reused: `Starting…`, `Try again` and `Speak now` (now in the status bar's live slot, replacing `Recording active`).

No other copy changes.

**Accessibility.**
- The status bar's message is in a polite live region (`role="status"`), so screen readers announce `Getting your mic ready…` and then `Speak now`.
- The pressed button keeps focus and has `aria-disabled="true"` while it shows `Starting…`.

**Acceptance (mock browser, engine setup delayed 6 s, plus one real-device run):**
1. At 0.3 s after `Practice again?` (and after `Start recording`), the button reads `Starting…` and is disabled. The status bar reads `Getting your mic ready…`.
2. At 3 s, the same. On a first take, `Mic ready on this device` is not visible. No timer, `RECORDING` or waveform is visible.
3. When recording begins, the status bar reads `Speak now`, not before, and `Recording active` doesn't appear. `Finalizing your transcript…` doesn't appear at any point during the new take.
4. With setup delayed 11 s, `This is taking longer than usual.` and `Try again` appear at 10 s. Pressing `Try again` leaves exactly one engine (spy on the engine constructor). The notice clears and the count restarts only when the confirmed-released replacement attempt starts.
5. Pressing the start button five times quickly creates one engine.
6. On a real device, `Speak now` and the timer appear only once the mic delivers real audio frames (silence counts; the user doesn't have to speak first).

**Related, separate change (no design):** pre-warm a **fresh** engine while the review is on screen, so the wait drops; the target is under 1 s, to be measured on a real device, not promised. Never reuse the previous take's engine. C10 stays for slow devices.

---

## 6. Commercial access contract

SpeakSharp is one product, not a feature-tier ladder:

- A new eligible account receives the complete product free for **30 days**.
- After the trial, the same complete product costs **$10/month**.
- Active-trial and paid users receive the same Private-only Practice capabilities.
- Trial UI must describe a trial, not imply that the user is already paid.
- Expiry is determined from server-authoritative time. Client-clock changes cannot extend access.
- At exact expiry, an unpaid user cannot create, record, save, or analyze new practice.
- PO 2026-11-14: "No payment, no service or access to their past data. They have the option to delete account." An expired, unpaid user loses exact-session review, History, Progress and PDF/export along with all practice; nothing is deleted, and paying restores the same saved work. They keep account management, billing management where applicable, the payment/upgrade path, and account deletion. There is no export before deletion.
- A take begun while the trial was live (at most an hour before expiry) may finish and save after the expiry instant; one such take per account, trial only (PO rule 2026-12-05, #1900; this replaces the earlier "its save is refused" rule). A new start, coaching and every other product read or write stay refused at expiry, and the payment wall shows when that take ends and again at the next sign-in. An interrupted save must never block account deletion: the owner can discard it as not saved, and it is never marked saved.
- Existing paid users retain the complete product and billing-management access.
- Commercial-trial grants are immutable and one-time. Activation must not reset, shorten, or extend a prior grant, and paid accounts must not be changed by legacy activation.
- Payments, checkout, webhook entitlement, and commercial activation remain fail-closed until separately authorized and configured.

Exact database, checkout, webhook, activation, and price-validation mechanics belong to `ENTITLEMENTS_AND_BILLING.md` and their implementation PRs.

---

## 7. Privacy and trust

- Private STT audio stays on the user's device.
- Saved transcripts, session measurements, and feedback may be persisted so the user can review History and Progress.
- Audio, transcripts, and raw model output must not enter analytics or error reporting.
- Any service provider that receives customer content must be disclosed with the content and purpose.
- Copy must distinguish on-device transcription from any later server processing over saved text. It must not imply that all product processing is local when it is not.
- Saved evidence is protected by per-user access control and available to the user through the product's review, export, and deletion surfaces.
- Feedback reports persist independently of best-effort analytics or error-reporting delivery.

### 7.1 The four boundary claims (#1367)

These are four separate claims. Collapsing them produces a false promise: **"the transcript never reaches a
server" and "the transcript is never stored" are different statements, and neither is true as written.**

| Claim | Status | Where it is decided in code |
|---|---|---|
| Audio transcription runs on the user's device | **True** | Same-origin worker `services/transcription/engines/transformers-js.worker.ts`; no upload path exists on the Private route |
| Raw audio leaves the device | **Never** | No audio upload path; `ARCHITECTURE.md` §"Retention boundary" |
| Transcript text leaves the device | **Yes, on save, only if the owner opted into transcript saving** | `lib/storage.ts` sends `p_final_transcript` to `complete_session_v2`; a `failed`/discarded session sends `null`. #1835: saving is off until the owner opts in, and the client sends no transcript text until it has read that owner's recorded choice (`services/practicePrivacy.ts`, fail closed) |
| Transcript text is stored server-side | **Yes, bounded, only with the saving opt-in** | `sessions.transcript`, retained only for the newest transcript-bearing saved session; every older transcript expires. The server's transcript trigger enforces the recorded choice (#1835) |
| Transcript text reaches a third party | **Yes, only if the owner opted into AI coaching** | #1835: AI coaching is a separate opt-in that requires saving. `get-ai-suggestions` reads the owner's `practice_privacy_choices` row before any provider work and refuses unless both choices are on (`get-ai-suggestions/practicePrivacy.ts`). With consent, the handler sends the saved transcript and available pace, pause rhythm and detected filler-rate measurements to the approved coaching provider (Gemini or Claude). It may also include the current take’s validated, corroborated closed pace action, never the stored object, older transcripts or historic measurements. Transcript error markers are diagnostics, not a score. A Focus Points take also sends its saved topic and point labels (#1538). The model returns two coaching phrases; provider identity is recorded by the server. An owner with no recorded choice is asked on their next Practice visit, and automatic coaching stays paused until they choose |
| Derived metrics are stored | **Yes** | Word counts, filler counts, clarity score, WPM, pause metrics |

Customer copy may say that **audio** never leaves the device. It may **not** say or imply that nothing leaves the
device, that the transcript stays local, or that all processing is local.

Retention duration and schema details belong to `ARCHITECTURE.md`; customer-facing disclosures must match the actual deployed contract.


### 7.2 Transcript storage and coaching consent (F03)

**Implemented in code by #1835 (merged 18 November 2026) under the PO-approved policy of 17 November.**
The framework review of 12 November identified five missing controls: storage opt-in, AI-send opt-in,
separate choices, a settings surface, and self-serve revocation/deletion. Honest disclosure (#1820) is not
consent. #1835 implements the two distinct choices:

- transcript saving is off until the owner opts in;
- AI coaching is a separate opt-in and requires saving;
- an existing owner with no recorded choice is asked on their next Practice visit, and automatic coaching
  stays paused until they choose; past data is left as it is.

The server is the authority: the `practice_privacy_choices` table and `set_practice_privacy_choices_v1`
(migration `20261117105700`), the `require_session_transcript_opt_in` trigger on saved transcripts, and the
coaching function's own consent read before provider work. The client fails closed until it has read that
owner's row (`services/practicePrivacy.ts`). The choices are offered at Practice (`PracticePrivacyPrompt`)
and on the Account page (`PrivacySettingsCard`). A production catalog readback on 7 December 2026 confirmed the
migration applied, the choice table present and the transcript opt-in trigger enabled. Acceptance evidence and current
release posture belong in `RELEASE_STATUS.md`, not here. The requirements below remain the acceptance bar for this boundary. Nothing
here claims they have all been proven.

Existing accounts, saved transcripts, previous coaching requests, or the absence of a preference are never
treated as affirmative consent.

The implementation must cover the entire boundary, not only checkbox presentation:

- **Saving:** enforce the selected storage policy at the completion boundary
  (`SpeechRuntimeController` → `completeSession` → `complete_session_v2`).
  Define the non-saving completion result without corrupting take/lease settlement,
  retry, billing, or account-deletion obligations. Do not manufacture a saved row
  or claim a save succeeded when it did not.
- **AI transfer:** the UI and the authenticated `get-ai-suggestions` boundary must
  both apply the selected coaching policy before quota consumption/provider work.
  A disabled button alone is not enforcement. Include direct invocation, automatic
  post-save invocation, retry, cached responses, and stale in-flight requests.
- **Choices and settings:** explain Supabase storage separately from Gemini
  processing; expose the effective state, pending update, refusal and failure.
  Persist only the selected scope and bind preferences to the authenticated owner.
  Resolve multi-tab/device updates and account changes without stale permission.
- **Revocation and deletion:** distinguish stopping future saves, stopping future
  AI requests, deleting already-stored transcripts/derived coaching, and deleting
  the whole account. State what can and cannot be recalled from an already-sent
  provider request. Do not promise remote deletion without a verified mechanism.
- **Trust:** never send audio, transcript text, consent-content payloads or raw
  provider output to telemetry. Privacy wording must match the actual enabled
  behavior and the verified terms for the production Gemini service tier.

#### Decisions settled by #1835, and those still open

Settled by the 17 November policy as implemented in #1835:

- the initial and default state is off;
- existing owners are asked;
- coaching depends on saving;
- the choices are account-wide, with a recorded consent version and revision;
- the switches govern future use only and never delete already-saved data (`PrivacySettingsCard`).
- one saved transcript can be removed by its owner from its session page (`RemoveTranscript`,
  `remove_saved_transcript_v1`, migration `20270102150000`, which must be applied before the button ships). It removes
  the text, its AI review and practised tip; measurements, score and Focus Points verdicts stay. There is no recovery,
  and nothing already sent to the AI provider is recalled.

Still to be resolved before this boundary is complete:

- derived-metric and history retention when saving is declined;
- revocation semantics for pending requests;
- verified provider handling.

This requirements text does not silently decide these. Changing production behavior requires the corresponding
reviewed implementation and release approval.

#### Required acceptance evidence

1. Exercise all storage/coaching combinations, including absent, malformed, stale
   and unknown consent. Reject inconsistent coaching-without-saving states under
   the selected dependency rather than converting them to permission.
2. Assert actual outgoing requests and persisted rows: no forbidden transcript
   save or Gemini transfer, including direct server calls. Merely hiding controls
   or mocking an allowed flag is insufficient.
3. Cover retry, reload, logout/account switch, multi-tab preference changes,
   revocation racing provider dispatch, and interrupted/failed preference saves.
4. Prove same-owner access and cross-account denial for preference reads, updates
   and deletions; repeat deletion must be safe without broadening its scope.
5. Preserve completion/lease settlement and recoverable unsaved work, and verify
   transcript/derived-data retention against the selected policy.
6. Separately verify raw-audio locality with network-observed Start/Stop/retry/
   failure paths. An architectural assertion is not that acceptance evidence.

This section defines review and evidence requirements. It is not a claim that
consent controls, settings, revocation, deletion, or audio-locality proof have shipped.

---

## 8. Required failure behavior

| Scenario | Required behavior |
| :--- | :--- |
| Access decision unavailable or uncertain | Fail closed for creation or analysis; do not grant optimistic access. |
| Private model setup/download failure | Show accurate setup, retry, or failure status; never silently switch providers. |
| Private runtime unsupported or slow | Use the approved Private fallback within the on-device implementation; do not expose another customer engine. |
| Billing confirmation delayed or uncertain | Do not grant paid access until authoritative confirmation succeeds. |
| Save delayed | Show a saving state until persistence is confirmed; do not claim completion early. |
| Tab closes during a recording | If transcript saving is enabled and an eligible checkpoint exists, recover only the measured portion as **Interrupted** in History after the server settles its recording ownership. No transcript, coaching, completed Progress credit, or additional billing. Without an eligible checkpoint, report the take as unsaved. |
| Objective registration fails or throws ambiguously | Do not create a Focus Points evaluation. |
| Trial expires during a journey | Enforce the server-authoritative access boundary: the payment wall replaces product and saved-work routes; one take begun before expiry may finish and save (#1900), after which the wall shows; account, billing, payment and deletion stay reachable. |

### 8.1 Known limits

These limits are verified product truths for the free pilot. User-facing copy must not contradict them. Each is a limit to disclose or design around, not a failure that this document excuses.

| Limit | What is true | Required handling |
|---|---|---|
| Fillers are undercounted in real speech | In the cases tested, the shipped on-device model missed or mislabelled "uh": it was dropped in annotated meeting speech and written as "ah" in the scripted test audio (#1940). Counts for real speakers are therefore a lower bound, and filler checks on scripted audio do not establish accuracy for real voices. | Show filler counts as "at least N" and never as a next action (§5). Filler accuracy for real speakers is a post-MVP model-evaluation item, not a pilot gate. |
| First use needs a model download | Private transcription downloads its model before the first take. The observed median transfer was about 47 MB; actual bytes vary (the seven files the current model loads total about 79 MB before browser and network effects). Later takes can reuse what the browser has cached. The setup telemetry's full-hit label comes from a legacy probe of all 12 shipped files, so its absence is not evidence against cache reuse. | Show visible setup progress, an honest failure and a "Try again" action. Never switch to another transcription provider (§4). |
| Some browsers cannot run Private transcription | Private transcription requires on-device capabilities that some browsers and devices lack. | Say the browser is unsupported. Do not offer a server transcription fallback. |
| Not qualified on real devices or human testers for the pilot | Under the free-pilot scope (§11), device and human testing are post-MVP. Automated journeys use scripted audio. | Do not claim device coverage or real-speaker accuracy in pilot messaging. |
| Progress needs comparable evidence | Takes under 30 seconds, or without the required clear-delivery evidence, are not compared (§13.2). | Show that there is not yet enough evidence; never invent a trend. |
| One app instance per account | A second tab is refused (§10). | Explain and ask the user to close the other tab. |

---

## 9. Progress contract

- Baseline and previous comparisons use only eligible prior sessions of the same user, cohort, and Practice mode.
- Chronology is deterministic by `(created_at, session_id)` so equal timestamps cannot create self, future, or cross-mode pointers.
- Open Mic and Focus Points histories remain separate.
- Runtime evaluation inputs are immutable after successful creation; deterministic repair may correct historical pointers without rewriting captured measurements.
- No movement is shown until an eligible predecessor exists.

Formulas, metric eligibility, target selection, and presentation belong to `PROGRESS_AND_NEXT_ACTION.md`.

---

## 10. Product boundaries

- No customer-visible Browser, Cloud, Native, provider, model-variant, or engine-choice entitlement.
- No retired Private sample, countdown, sample telemetry, quota upsell, or recording-time-remaining message.
- No daily or monthly accumulated recording-minute gate for active-trial or paid users.
- No avatars or body-language, facial, gesture, posture, or video analysis.
- No continuous or verbose coaching while the user speaks.
- No fabricated or unattributed testimonials.

- Private v4 is OFF unless separately promoted through evidence and Product Owner approval.

- Microphone switching mid-session is not guaranteed; concurrent recording across tabs is blocked.
- One app instance per account (#2055): a second tab in the same browser is refused and asked to close the other one
  (`SingleBrowserInstance.tsx`). Account-wide refusal of a second device is activated server-side; its live state
  belongs in `RELEASE_STATUS.md`.

Future enterprise capabilities, scenario products, or alternative transcription offerings require a new explicit product decision. They are not implied by historical code or documentation.

---

## 11. Release qualification

The product contract is not launch evidence by itself. Launch requires:

- integrated exact-head CI, security, database, and documentation checks;
- a deployed merge-SHA canary with the active-trial Private journey primary;
- the current required Stripe TEST journey proofs, separately verified LIVE billing/deletion readiness, an unattended 23/23 exact-release nightly and focused human/device acceptance before real-user invitations;
- sanitized telemetry, SLO, canary, and rollback verification;
- zero unresolved critical residue; and
- an explicit GO decision and separately authorized release tag.

**Filler checks in release gates.** Automated filler checks on scripted synthetic audio are regression checks: they catch a change that breaks counting. They are not evidence of accuracy for real speakers, which §8.1 records as a known limit. Requirement and gate therefore agree: the product shows a lower bound, and the gate protects that lower bound from regressing.

**Historical free-pilot scope (Product Owner, 30 November 2026; superseded by the 29 December release sequence above):** Offer Open Mic and Focus Points, one mode per take. Human/device testing and paid qualification are post-MVP for this pilot; the on-device product requirement remains. Require the approved active-trial-only canary on the exact selected setup and an explicit owner GO. No real-user charging or Claude spend is authorized.

Green pull-request CI is not acceptance, deployment proof, migration proof, or launch qualification.

---

## 12. Traceability

- Product access and billing mechanics → `ENTITLEMENTS_AND_BILLING.md`
- Progress calculations and presentation → `PROGRESS_AND_NEXT_ACTION.md`
- STT implementation and evidence → `STT.md`
- Persistence, retention, and deletion → `ARCHITECTURE.md`
- Deferred sequencing → `ROADMAP.md`
- Integrated release posture and identities → `RELEASE_STATUS.md`

Historical documents and code may explain provenance, but they do not override this Product Owner-approved contract.

---

## 13. Strategic assessment (#1367)

Reconciled against the code on `main`; the full claim-by-claim audit is in
The dated `DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md` §10 records the audit. **This assessment does
not reorder the approved MVP sequence — strategic importance and release order are separate decisions.**

| Dimension | Assessment |
|---|---|
| **Differentiator** | Precise on-device transcription and a focused private-practice loop. |
| **Value proposition** | Clear, but **not validated with users**. |
| **Competitive advantage** | Plausible trust and serving-cost advantages; **not demonstrated economics**. |
| **Moat** | **None proven today.** Longitudinal, consented coaching-outcome evidence is the strongest path. |
| **Alpha** | Not applicable in the public-market sense; the underlying market thesis remains **untested**. |

### 13.1 Validation limits — read before quoting any advantage above

**There is no user research in this repository.** No willingness-to-pay study, no conversion or retention
comparison, no CAC measurement, no cohort analysis. Actual revenue is zero and billing is not activated, so none
of these could have been measured. Every economic advantage above is a **hypothesis**, and must be labelled as
one wherever it is repeated.

On-device transcription avoids per-minute transcription-provider charges. Opted-in AI coaching can call a third-party
provider (§7.1); its configured tier and actual cost are separate facts, and cost per customer is unproven.

### 13.2 What is built, and what that does not prove

- **Personal Progress ships** for authenticated users with active access (`/progress` and `/progress/:sessionId`
  for one saved take). Closed access retains saved work but does not open Progress. Comparisons exclude takes
  under 30 seconds or without the required clear-delivery evidence, so a new user sees insufficient evidence
  rather than an invented trend. **That it exists does not make it a moat** — switching costs and retention
  effects are unproven.
- **Focus Points coverage ships.** The broader executive-rehearsal use case — the assembled end-to-end
  experience — does **not**. "Executive Rehearsal" names a canonical USE CASE of Focus Points, not a
  separate product. These are two
  statuses, not one.
- **Pro-interest capture does not ship.** No reachable frontend action and no complete submission journey exist.
- **The advice → attempt → outcome loop has bounded evidence, not causation.** An explicit Practice this next
  action records an attempt; an eligible linked repeat can show before/after values and the recorded movement
  on its target. That shows the action was accepted and the observed delivery changed or did not change. It
  does not prove the person followed a coaching tip or that the tip caused a change. See `PROGRESS_AND_NEXT_ACTION.md`.
- **Filler counting is competitive parity and product quality**, currently **unqualified on annotated disfluent
  human speech**. It is not part of any moat claim.
- **The evidence and compliance discipline is genuine trust and sales collateral** and demonstrates execution
  capability. It is reproducible by a competent team and is **not** a durable moat by itself.
