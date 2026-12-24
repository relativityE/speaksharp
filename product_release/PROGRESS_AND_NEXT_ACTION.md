**Status:** Authoritative (SSOT for personal session-over-session Progress and the single next practice action)
**Owner:** Product Owner (relativityE)

**Last Reviewed:** 2026-09-15
**Last Verified:** 2026-12-07 (partial) — §4's exclusion behaviour for zero-filler takes checked against `record_progress_evaluation` in migration `20261025021046` on main `8deef902`. Otherwise this is the 2026-09-15 historical review: closed implementation/consolidation provenance and retained acceptance are distinguished below.
**Applies To:** Every surface that tells a user how their practice is changing over time and what to practise next — Progress, Session review, and history.
**Class:** Product requirement / decision.
**Authority:** The source for what Progress means, which sessions may influence it, how direction is derived and worded, the two-suggestion Session review, selection of one next practice action, and what must never be claimed.
**Not Authoritative For:** STT engine behaviour, accuracy, latency and attribution mechanics (→ `STT.md`); persisted schema and retention (→ `ARCHITECTURE.md`); tier / entitlement / quota gating (→ `ENTITLEMENTS_AND_BILLING.md`); general product guarantees and copy outside this loop (→ `PRODUCT_REQUIREMENTS.md`); evidence taxonomy and test protocol (→ `QUALITY.md`); current release posture, run IDs and SHAs (→ `RELEASE_STATUS.md`); dated proof artifacts and one-off audit runs (→ `EVIDENCE_INDEX.md`); open/deferred items (→ `ROADMAP.md`).
**Not authoritative for:** current release posture, baselines or work sequencing (→ [`RELEASE_STATUS.md`](./RELEASE_STATUS.md), [`ROADMAP.md`](./ROADMAP.md)). This file defines the Progress contract; it deliberately carries no run IDs, so a reader must not infer current status from its review date.

**Supersedes:** the planned canonical destination formerly named `COACHING_SCORE.md` (never created) and the Personal-Progress direction in `SPEAKSHARP_SESSION_PROGRESS.operational.md` (interim source; archived at documentation closeout per `DOC_MIGRATION_LEDGER.md`).
**Evidence Sources:** `DOC_MIGRATION_LEDGER.md` extraction mapping; the code paths cited inline; #1045 Product-Owner decisions.

<!-- pm-currentization:2026-09-15 -->
> [!CAUTION]
> **Implementation provenance is separate from release qualification.** Each eligible saved session still requires exactly one **What went well** and one **What to improve** suggestion. Closed #1473 retains automatic-generation/failure/retry consolidation provenance; closed #1471/#1476 retain durable single-tab/cross-tab progress implementation provenance. Remaining deployed acceptance is retained by #1258/#1593, presentation by #1474, and existing copy/comparison acceptance by #1254. The persisted filler evidence state `complete | unobservable | no_speech` is not yet shipped, and its remaining persistence work is not assigned (lineage in §4); an empty object or zero without affirmative completeness contributes nothing and must never become a flattering zero, clean-delivery claim, or perfect clarity. New consequential residual defects route to #1491 rather than reopening completed assignments by an old pin.
<!-- /pm-currentization:2026-09-15 -->

# SpeakSharp Progress and Next Action (v1)

The implementation and issue references above are historical source provenance.
The [#1674 receiving register](https://github.com/relativityE/speaksharp/pull/1674#issuecomment-6459908560)
now retains the uncompleted #1473/#1258/#1593 acceptance: one automatic request and
terminal per eligible lifecycle, visible valid 1+1 output or cause-matched recovery,
correct session/model/release binding and independently received evidence.
Administrative transfers do not close those requirements or reopen past writer assignments.

Canonical statement of how SpeakSharp tells a user **whether their own practice is moving**, **what evidence supports that**, and **what to practise next** — and of the claims it must never make.

This is a **documentation** artifact. It defines the contract; it changes no application code, migration, or product behaviour on its own.

**Precedence reminder (from `README.md` §1).** Everything here is a **Level-1 user-trust** surface: a number or phrase shown to a user must be true of that user's own recorded practice. **If runtime behaviour violates this Level-1 contract, the implementation or the user-facing surface is wrong.** The conflict is a **release blocker requiring explicit reconciliation** — runtime behaviour does not silently supersede the promise.

---

## 1. Scope & boundaries

This document owns **the personal progress loop and the one next action**. It routes out:

- How audio becomes a transcript, and engine accuracy/latency/attribution → `STT.md`.
- Where evidence is stored and for how long → `ARCHITECTURE.md`.
- Who is entitled to which engine → `ENTITLEMENTS_AND_BILLING.md`.
- One-off audit runs, their queries and their outputs → `EVIDENCE_INDEX.md` / `ROADMAP.md`. **Temporary audit mechanics are deliberately not recorded here.**

---

## 2. What Progress is — and what it must never claim

Progress is a **personal, session-over-session comparison**: this eligible session against the user's **previous comparable session** and against their **baseline**, with the observable evidence behind the movement, and **one measurable next action**.

**The number is background; the review is the product.** The progress % is quiet supporting context — we never ask the user to stare at or optimise a number. What carries the value is exactly one concise **What went well** suggestion and exactly one concise **What to improve** suggestion, grounded in the authoritative final transcript and valid session metrics (§7). The improvement may then become the separately identified next practice action. **Success is the user adjusting their next session based on that guidance** — not the number moving. Surfaces must present the percentage as secondary and the review as primary.

**Prohibited, without exception:**

- **No universal or absolute score.** No 0–10, no 0–100, no single number presented as how good the user is.
- **No grade or rating** of the user or of a session.
- **No cross-user comparison** — no percentile, ranking, leaderboard, cohort placement, or "better than N% of speakers".
- **No "overall speaking quality/ability" claim.** Progress measures a defined, observable delivery metric — never the whole of speaking.
- **No presenting one metric as overall speaking ability.** Progress labels the evidence it actually compares (§5): the stored clear-delivery measure or a separately named linked-repeat metric. Neither is a universal score or a measure of tone or confidence.
- **No fabricated positive.** If the evidence does not support a positive statement, the honest evidence state is shown instead.

### `clarity_score` is an evidence input, not the product model

The database column `sessions.clarity_score` and the function `calculateClarityScore()` (`frontend/src/utils/sessionAnalysis.ts`) are **legacy internal implementation names, retained for compatibility** — renaming a persisted column carries migration risk for no user benefit. They are **one evidence input** to this contract. They are **not** an overall score, **not** a grade, and **must never be surfaced to a user as one**. Any user-facing wording comes from §5 of this document, never from the internal name.

---

## 3. The loop

```
Current eligible session
    ↓  compare with the previous comparable session and with the baseline
Direction: moved up / moved down / no meaningful change yet
    ↓  explain the observable supporting evidence
Two Session-review suggestions total:
    What went well       (exactly one concise phrase)
    What to improve      (exactly one concise phrase)
    ↓ select one measurable next practice action
    Practice this next
    ↓  measure it in the next comparable session
```

---

## 4. Two ordered, independent gates

**Metric validity** decides whether a measurement *exists* (structural; a genuine measured zero is valid and is never reclassified as missing).

**Session eligibility** decides whether a session may *influence* Progress or the next action. A session is eligible only when **all** hold:

| Condition | Requirement |
|---|---|
| Status | `completed` |
| Spoken duration | **≥ 30 s** |
| Word count | **≥ 75** |
| Transcript | present |
| Attribution | Owner-bound server `attrib_v1` record in `session_attribution_authority`; a client-written status is insufficient |
| Engine identity and clarity | Complete, nonblank engine, version, and model, with usable clarity inputs |

The 3-word `MIN_RELIABLE_SCORING_WORDS` rule (`sessionAnalysis.ts`) decides whether a metric is *computable*; it is **not** eligibility. `MIN_SESSION_DURATION_SECONDS` is a **persistence** floor, not eligibility. Conflating them is what would let a four-second accidental take move a trend.

Every excluded session records a deterministic exclusion reason (`not_completed`, `too_short`, `too_few_words`, `no_clarity_evidence`, `no_transcript`, `engine_not_comparable`, `unverified_attribution`); an unknowable reason is recorded as `unknown`, never guessed.

**Current server behaviour: a zero-filler take is not yet a measured zero (verified 7 December 2026).** The server's
`record_progress_evaluation` (migration `20261025021046`) counts filler evidence only when the validated filler total is
**positive**. A total of 0 is treated as unobservable, because no affirmative completeness state is persisted that could
show the zero was genuine. So a take with no fillers is excluded with `no_clarity_evidence`. It does not move Progress, and
it gets no linked **Practice this next** target: the review shows the honest evidence state instead. The "genuine measured
zero is valid" rule above applies only once an affirmative filler-completeness state (`complete | unobservable | no_speech`)
is persisted and read by the server. An eligible clear-delivery value of zero is a separate case: it cannot be used as the
denominator of a relative change (§5). Lineage: #1472 was closed as a transfer, not
a fix, into the register retained on #1548. #1548 later merged, but its approved release was frontend-only and did not
ship database persistence. The remaining persistence work is not assigned. This note records current behaviour; it does
not change the requirement.

**Comparable cohort** = exact `engine` × exact `engine_version` × exact `model_name` × formula version. `model_name` is included because `engine_version` is **not proven** to uniquely and durably identify the producing model for every engine — `sessions` stores the two independently (`engine_version`, `model_name`), so version alone could silently mix two models. A user who changes engine, version or model **starts a new cohort**; no cross-cohort difference is ever computed or displayed, and the interface says the comparison restarted rather than showing a false jump.

---

## 5. The measurement

**Current source behavior:** compare the two stored clear-delivery values for the latest eligible take and its previous comparable take. The first eligible take remains baseline context, not the headline comparison once a previous comparable take exists. No baseline, a restarted cohort, or missing eligible evidence is not a zero change.

- **Inputs:** the server's unrounded clear-delivery value uses persisted filler proportion, error markers and pace penalties. The values are stored, but their movement is not displayed: the saved review says only whether an earlier comparable session exists (§6). A zero reference has no defensible percentage.
- **Separate facts:** individual filler, pace, clarity and pause measurements keep their own labels. A linked repeat can also show the selected target and separately named clarity or pause comparisons. Focus Points coverage never becomes an Open Mic delivery score.
- **Designed but not exposed:** the #1206 aggregate in `aggregateProgress.ts` is not the current headline comparison. Its historical filler+clarity weighting and planned pace/pause signals are not a shipped composite. Preserve the quality-mapping definitions below for consistency; do not treat them as runtime evidence that all signals are combined.

---

## 5a. Metric definition matrix (#1265)

Every displayed and persisted delivery metric has **one** definition, shared across session review, telemetry, stored data, Progress, and the PDF. The comparability floor and the quality-mapping tunables live in code as the single source of truth (`frontend/src/utils/aggregateProgress.ts`), and nothing else in the client defines the floor. `tests/config/progress-metric-consistency.test.ts` fails if this table drifts from those constants or a second definition appears.

| Metric | Unit | Quality mapping (0..1) | Direction | Code constant |
|---|---|---|---|---|
| Filler rate | fillers/min | linear to 0 at **10** fillers/min; lower is better | lower = better | `FILLER_RATE_ZERO_QUALITY = 10` |
| Clarity | 0..100 | the value itself (÷100); higher is better | higher = better | `sessions.clarity_score` (evidence input, not a user grade); eligible linked repeats may show a separate `Progress clarity` comparison from stored evaluations |
| Pace | words/min (WPM) | inside the band **[130, 150]** = 1; linear falloff over **60** WPM outside | banded (faster is not blindly better) | `PACE_IDEAL = [130,150]` (the shared 130–150 authority — `ANALYTICS_THRESHOLDS.TARGET_WPM_MIN/MAX`), `PACE_TOLERANCE = 60` |
| Pause rhythm | % of session that is silence | inside the band **[5, 20]%** = 1; linear falloff over **20** pp outside | banded | `SILENCE_IDEAL = [5,20]`, `SILENCE_TOLERANCE = 20` |

**Comparability rules (both gates):**
- **Duration gate:** a session counts toward comparison/trend only at **≥ 30 s** spoken (`MIN_COMPARABLE_SECONDS = 30`, defined once). This is distinct from the 3-word *computability* rule and the persistence floor (§4).
- **Mode gate:** only compatible sessions are compared. **Open Mic delivery progress and Focus Points coverage are separate measures** and are never mixed into one number.
- **Comparison targets:** the **previous comparable session** for near-term change, with the **first comparable session** preserved as baseline context. A signal is included only when it has valid evidence in **both** sessions.

---

## 5b. Session improvement: rolling three-signal delivery assessment

In the Practice Loop’s saved review, show one signed percentage change labeled **Session improvement** against the user's previous comparable saved session, alongside the evidence and the one measurable next action. The first eligible session establishes their personal baseline and shows no change. Keep the baseline available for longer-term context; don’t substitute it for the previous comparable session in the headline.

- Use the app’s measured detected filler rate, WPM and pause rhythm. Transcript error markers support diagnostics only; no clarity grade or microphone diagnostic is weighted in this assessment. Use measured evidence, not an AI-generated grade. Call the combined measure a **delivery assessment** in user-facing copy. Keep the assessment breakdown inspectable and don’t double-count evidence shared by the transcript assessment and a delivery metric.
- Smooth each analytic measure with a rolling average of that user’s comparable sessions before combining the measures. Compare the current smoothed rollup with the prior comparable session’s smoothed rollup, using the same scoring rules and set of valid inputs. Do not use future sessions in either comparison.
- The headline is relative change: `100 × (current rollup − prior rollup) / prior rollup`. For example, a rollup moving from 80 to 84 is **5% higher**, not a five-point claim about overall speaking ability. Show increases and decreases. If there is no valid comparison, or the prior rollup is zero, say so rather than showing 0% or implying improvement.
- The delivery assessment uses three equally weighted 0–100 measures and a trailing window of up to four eligible takes, including the take being assessed. The previous assessment ends at the previous comparable take. The first eligible take has one sample and no percentage; initial windows grow until they contain four. Both windows must have all three measurements for every included take. Keep the existing 30-second, 75-word and verified-attribution rules; require a measured pause snapshot. Follow the stored predecessor chain within the same owner, practice product, engine/model and evaluation formula. Missing, duplicate, misordered or mismatched evidence produces no percentage. Read only aggregate evidence, never the transcript text. When the persisted comparable chain is valid but one of the three measurements is unavailable, show only independently measured pace and/or pause trends for the identical windows. No partial composite, percentage, fabricated zero, or gap-filling across takes. Without a valid comparable chain, report that there is not enough evidence.
- Filler uses detected fillers per minute (zero quality at 10/min); pace uses the 130–150 WPM target with a 60 WPM falloff; pause rhythm uses measured silence (5–20% band with a 20-point falloff). Use the existing range constants. Transcript error markers do not contribute to the score. This is a delivery assessment, not a content or language grade. The relative change is rounded only for display.
- The existing clear-delivery and linked-repeat comparisons are supporting evidence, not the headline rollup.

---

Use the saved review’s general Progress panel. Do not require an explicit Practice Again link: an ordinary comparable saved take must also show its improvement when reopened. Leave the linked-repeat detail and the single next action separate.

Implementation checks:
- Convert each take’s raw pace and pause values to their delivery measures before smoothing. For example, 110 and 170 WPM must not average into an apparently ideal 140 WPM; both takes were outside the target range.
- Combine the smoothed measures before calculating the relative change. In an equal-weight example, measures changing from 20 and 80 to 40 and 80 produce a combined assessment of 50 → 60, or **+20%**. Averaging the measures’ individual percentage changes would incorrectly give +50%.
- Label the headline as a comparison of recent smoothed assessments, not a claim that the latest take alone was better. Keep the latest take’s own measurements available separately.

### FAQ copy for the release that ships Session improvement

**What is Session improvement, and how is it calculated?**

Session improvement shows how your delivery changed since your last comparable saved practice session. SpeakSharp uses its analysis of your final transcript and delivery: detected fillers per minute, how closely your pace matches the target range, and your pause rhythm. It averages each measure across up to four comparable takes so one unusual recording doesn’t swing the result. Then it combines the smoothed measures and compares that delivery assessment with the previous one. For example, going from 80 to 84 is a **4-point gain**, or **5% higher** because 4 ÷ 80 = 5%.

Your first comparable take sets your starting point, so it shows no percentage change. If a three-signal comparison is unavailable, valid pace and pause trends may appear separately; without comparable evidence, we won’t show a number. This is a comparison with your own practice, not a grade or a ranking.

Publish this entry in the product FAQ only when the rollup ships. Reconcile the existing progress and first-session answers so they distinguish clear delivery from the rollup and don’t promise a second-take percentage before enough evidence exists.

---

## 6. Direction language (neutral, non-evaluative)

| State | Wording |
|---|---|
| Earlier comparable session exists | **"You have an earlier comparable session for this recording setup."** |
| First comparable session | **"This is your first comparable session for this recording setup."** |
| Changed cohort | **"Comparison restarted for this recording setup."** |
| Not eligible for comparison | **"Comparison is unavailable for this session."**, with the exclusion reason. |
| Not enough evidence | **"More evidence is needed before a reliable comparison is available."** |

These lines state only whether a comparison exists. The saved review and the exported PDF do not show the older clear-delivery movement; Session improvement (§5) is the only general improvement figure; a linked repeat keeps its own labelled result. Direction in the source is a neutral observation about two clear-delivery values, not praise, blame, or a verdict about the person. The current source uses a **3-point** meaningful-movement threshold on unrounded values (`MEANINGFUL_MOVEMENT_POINTS`). This is a product policy value, not observed variance. A zero reference cannot establish a relative improvement or decline.

---

## 7. Exactly one suggestion per heading, then one next action

Each eligible saved session yields **exactly two concise AI suggestions total** derived from that session's authoritative final transcript and available, validated, take-bound delivery measurements. The three primary measures align with session improvement: detected fillers per minute, words per minute (pace), and measured pause rhythm. Unavailable evidence is explicitly labelled, not converted to zero. Transcript error markers are diagnostic context only; Focus retains its saved point evidence. A saved current-take pace action may inform the advice only when its closed code and value are corroborated by the same saved measurement. Do not forward the stored object, unsupported filler/clarity actions, historic metrics or historic transcripts. Both providers receive the same evidence contract; the model returns the two phrases only and the server assigns contract and provider provenance.

1. **What went well** — exactly one supported observation. If the evidence supports no positive, use one neutral factual observation; never invent praise.
2. **What to improve** — exactly one supported, actionable observation. Never diagnose from a missing, unobservable, or invalid metric.

The groups are tethered to the **current saved session**. They are not generic encouragement, an opening verdict, or a restatement of the numerical score. Generation, persistence, and rendering are separate states; a generated response that is absent from the Session page does not satisfy this contract.

One improvement is selected separately as **Practice this next**, carrying a structured, measurable target into the following comparable session. The action selection:

- Selection weighs evidence validity, reliability, whether the difference is meaningful, and user actionability — **not** simply the largest raw gap.
- The action is **measurable**: it names a metric, a direction, and a target value.
- If evidence is insufficient, the honest evidence state plus one data-collection action is shown. **Never a fabricated positive.**
- never treats generation, display, or a page view as proof that the user selected or attempted it.

---

## 7a. What every displayed movement must expose

A number is only trustworthy if the user can see what produced it. Every displayed movement must be able to expose, on request:

- the **two sessions** being compared (the current session and the previous comparable session, or the baseline);
- the **component** that moved and its **unit** (a percentage change vs baseline — for the v1 filler component, percentage change in fillers per minute);
- the **evidence inputs** behind that metric for both sessions (canonical filler count, spoken duration, and — for context — word count and WPM);
- the **cohort** (engine, engine version, model name, formula version) that made them comparable;
- **why a comparison is unavailable**, when it is — the deterministic exclusion reason, never a blank or a zero.

No displayed movement may depend on evidence the user cannot inspect.

## 7b. Worked example

*Illustrative values, not a measured result.*

| Take | Eligible | Clear delivery | Shown |
|---|---|---|---|
| First eligible | Yes | 80% | **"This is your first comparable session for this recording setup."** No movement is claimed. |
| Second eligible, same cohort | Yes | 85% | **"You have an earlier comparable session for this recording setup."** The five-point clear-delivery movement is not displayed. |
| Third, 22 seconds long | No | — | `too_short`: no movement is claimed, and the previous eligible take remains available for comparison. |
| Fourth eligible, different engine cohort | Yes | 82% | **"Comparison restarted for this recording setup."** No cross-cohort change is computed. |

## 7c. Completion is not performance

Finishing a session, practising often, or maintaining a streak are **participation** facts. They must never be presented as evidence that delivery improved, and they must never contribute to the movement figure or to either takeaway. Encouraging repeat practice is legitimate; implying that repetition *is* improvement is not.

---

## 8. What is persisted

The persistence model below is implemented through `session_progress_evaluations`, `progress_recommendations` and `progress_recommendation_attempts`, with owner-scoped RPCs and the save/reconciliation path in `frontend/src/services/progress/`. A recommendation is not treated as attempted merely because it was shown: the user explicitly accepts **Practice this next**, creating an attempt; the next saved session then resolves it as `moved`, `did_not_move`, `not_comparable` or `not_completed` under server-side comparability checks.

This is directional outcome evidence, not causal proof. “Moved after accepting the action” must never be rewritten as “the advice caused improvement.” Customer repeat use, retention lift and willingness to pay remain unproven business evidence.

For a completed, eligible linked repeat, Review can also compare stored `Progress clarity` and long pauses per minute for those two exact takes. Missing measured pause data is unavailable, not zero. These observations do not establish whether a coaching tip was followed.

**Every future persisted `completed` session must receive one versioned Progress evaluation record.** This single model carries both outcomes, so eligibility and exclusion are never tracked in two places:

- **Always recorded — for every evaluation, eligible or not.** These are the facts needed to *prove* an eligibility decision or an exclusion afterwards, so each must be persisted or immutably referenced:
  - `session_id`;
  - transcript / filler-evidence **availability** (the fact that valid filler evidence was present or absent — not the transcript itself);
  - `engine`, `engine_version`, `model_name`;
  - `attribution_status`;
  - `duration` and `word_count`;
  - `formula_version` and the **evaluation timestamp**;
  - `eligible` (bool), and — when `eligible = false` — the deterministic `exclusion_reasons` from §4.

  Without all of these, an exclusion cannot be audited later: *"why was this session not counted?"* must be answerable from the record alone, never recomputed from mutable state.
- **Eligible comparison data:** unrounded clear delivery, validated filler count, error-marker count, WPM, the cohort key, and explicit **`baseline_session_id`** and **`previous_comparable_session_id`** references. Duration and word count are evaluation inputs; the filler rate is derived, not stored as a headline value. A linked filler recommendation uses percentage of words when that is the saved target; fillers per minute is a different measurement. An ineligible evaluation never carries a comparable reference.
- **Only eligible records influence Progress**, the direction statement, or either takeaway. An ineligible record is retained as an honest audit trail and is never averaged in.
- Records are **additive**: no existing session row is ever rewritten.

**Recommendations and attempts must be separate records** — one recommendation may be attempted many times:

- **Recommendation (immutable):** `recommendation_id`, source session, source metric value and its version, target metric, direction, target value and **units**.
- **Attempt (one-to-many):** its own id, accepted timestamp, the resulting practice session, the next comparable session, and a lifecycle of `pending | completed | not_comparable | abandoned`.
- **Outcome** must record whether the targeted metric moved in the recommended direction. This is a **directional observation only** — the product must never claim the recommendation *caused* the change.

## 8a. Durable safeguards carried forward from the retired score

The legacy 0–10 score is retired, but several of its **safeguards were sound and remain binding** — they protected users from over-claimed precision and from shaming language, independently of any particular formula.

- **One deterministic truth, reused everywhere.** A session's evaluation is computed once, and the **same stored result** is what Session review, Analytics and the exported PDF display. These surfaces must never recompute independently and must never disagree. *(carried from: Signed-Off Architecture Boundary)*
- **Feedback is concise and actionable.** Output stays short and tied to something the user can actually do next — never a wall of metrics, never commentary without a next step. *(carried from: User Experience Rules)*
- **Non-shaming filler language.** Filler words are described neutrally, as an observable pattern. No wording that mocks, scolds, or implies the user is a poor speaker. *(carried from: User Experience Rules)*
- **Movement is always paired with an action.** A number is never shown alone; every displayed movement is accompanied by the one next action (§7). *(carried from: Number-To-Coaching Flow)*
- **No over-claimed precision.** Displayed figures never imply more accuracy than the evidence supports — no false decimals, no confidence claims the data cannot carry, no percentile or benchmark framing. *(carried from: Release Guardrail)*

These are **release guardrails**: a surface that violates one is wrong and must be corrected, exactly as the precedence reminder above requires.


## 9. Generation, determinism, and cost

- Numerical Progress, eligibility, comparison, and next-action outcome evaluation remain deterministic and versioned.
- The two Session-review suggestions are AI-generated from the authoritative saved transcript and valid metrics through the approved coaching-provider boundary. The UI must render exactly one under each approved heading or show an honest failure state; a missing section is never treated as success.
- No additional transcription is performed. Suggestion generation reads the already-saved transcript; it does not invoke a speech-to-text engine.
- #1259 records request/completion/failure/render states and content-free identities, never suggestion text or transcript content.

---

## 10. Explicitly out of scope for v1

A general pause-rhythm trend (distinct from the linked-repeat long-pause comparison), message structure and punctuation-derived coaching (engine-dependent), finalization duration (a performance metric, never a speaking-progress input), any absolute score or leaderboard, and any claim the repository cannot support.

---

*Personal progress contract. It defines comparison, direction, evidence and one next action for a single user against their own practice — never a grade, never a ranking, never a claim about overall speaking ability.*

---

## #1367 reconciliation (2026-08-29)

- **Personal Progress is built, wired and user-reachable.** Entry `/session` → `SessionPage` →
  `SessionOverhaulView` → `ProgressVsBaseline` in slot C of the before/during/after states. No feature flag and no
  entitlement gate on that path. *(Superseded 2026-09-17: the live session shell computes no client-side progress
  and renders no progress card — the saved review is the single progress authority. The unused
  `ProgressVsBaseline` card and its module were removed with the session slot-map redesign.)* Eligibility: `durationSeconds >= 30` **and** a non-null composite quality
  (`utils/aggregateProgress.ts`). Any remaining "unbuilt" assertion elsewhere is stale.
- **Stored action and attempt evidence does not establish useful or causal improvement.** The original audit
  predates the implemented evaluation, recommendation and explicit accepted-attempt records described in §8.
  Owner-scoped progress RPCs bind attempts and resolve server-comparable directional outcomes. Those structures
  exist; a displayed recommendation alone still does not prove an attempt. Advice plus later metric movement
  establishes association only. Target-specific useful improvement and the broader #1548 same-target content
  outcome remain separate acceptance questions; no causal claim follows. #1259 retains received instrumentation
  and attribution assurance. Original dated audit: [`DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md`](./evidence/retained/DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md) §10.4.
- **Canonical roadmap authority:** [`ROADMAP.md`](./ROADMAP.md) exists and owns open work. The missing-roadmap
  GAP-1 is historical provenance in [`DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md`](./evidence/retained/DOCUMENTATION_RECONCILIATION_LEDGER_2026-08-29.md) §11, not a current temporary propagation instruction.
