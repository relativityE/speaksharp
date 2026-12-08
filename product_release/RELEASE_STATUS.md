# Release Status

**Status:** Authoritative for the bounded 9 November 2026 MVP acceptance map and source snapshot below; earlier dated component snapshots remain history. Release acceptance HOLD.
**Owner:** Product Owner (relativityE)
**Last Reviewed:** 2026-10-28 — specialist source review and current-main receiving; exact-head qualification remains a separate gate.
**Last Verified:** 2026-12-08. Exact CI candidate `8414fb7a` ([saved candidate record](./release-records/8414fb7acebd2b9415792899cd07c2318651539e-candidate-run48189231802-1.json)); last verified served frontend `53d9000f` ([47918750382](https://github.com/relativityE/speaksharp/actions/runs/47918750382)); last verified Edge `d6b4efe8` ([47386901157](https://github.com/relativityE/speaksharp/actions/runs/47386901157)). The cited frontend release run verifies served identity only; it does not verify one-instance enforcement on that build. Schema includes `20261205030000` ([47877627625](https://github.com/relativityE/speaksharp/actions/runs/47877627625)), `20261205160000` ([47884599963](https://github.com/relativityE/speaksharp/actions/runs/47884599963)), and `20261207140000` ([47901140554](https://github.com/relativityE/speaksharp/actions/runs/47901140554)). [#2069](https://github.com/relativityE/speaksharp/pull/2069) is merged but not deployed. Automatic coaching fallback remains unproven. No MVP GO.
**Applies To:** Current production deployment + RWT/Alpha and MVP/Beta release tracks.
**Class:** Runtime fact.
**Authority:** The only source for changing release/deployment status, baselines, run IDs, blockers, and go/no-go.
**Not Authoritative For:** stable product contracts (→ `PRODUCT_REQUIREMENTS.md`), architecture (→ `ARCHITECTURE.md`), STT contracts (→ `STT.md`), or documentation structure (→ `README.md`).
**Supersedes:** the September current-status narrative and October baseline-only banner here. Historical evidence and archives remain unchanged.
**Evidence Sources:** the exact GitHub PR, issue-comment and workflow receipts linked below.
**Saved Release Records:** [`release-records/`](./release-records/), one JSON file per release-record run attempt (`<sha>-<phase>[-hold]-run<id>-<attempt>.json`), kept in Git and never overwritten, so a SHA that moves from HOLD to verified keeps both receipts. The [release record workflow](https://github.com/relativityE/speaksharp/actions/workflows/release-record.yml?query=branch%3Amain) writes each record automatically after a successful main CI run (candidate) or production release (live frontend): the exact SHA, the state (HOLD included, with its reason), the CI run and attempt, every required job's result (`unread` when the record never read it), both safety checks as observed (`UNVERIFIED` when they could not be checked), its own run and attempt, and the time. Actions keeps the run for 1 day, so the release-docs step saves the record verbatim with `node scripts/save-release-record.mjs --run=<run id>`, which first checks with GitHub that the record came from this repository's release-record run on main and cites this repository's main CI run at the same SHA. Records hold evidence only: GO/HOLD stays with this file, and a status line cites the exact saved file. First record: [`192977d2` candidate](./release-records/192977d2f7358c67181d93ac790a8c25ad43db41-candidate-run47950790700-1.json), preserved as-is; it is pre-v2 (no per-job results, safety checks or run binding) and is not v2 proof. The [first v2 candidate record](./release-records/ab7ab1ca5212536083c34afad76806ad54e99ec7-candidate-run47968647382-1.json) is CI qualification evidence only.

**Current candidate:** All five scoped product fixes are merged through [#2129](https://github.com/relativityE/speaksharp/pull/2129). The closed-tab recovery database update and frontend publication are still separate production steps. [Main CI](https://github.com/relativityE/speaksharp/actions/runs/48186575608) passed for this candidate; this is not deployment or journey acceptance. Target-build journeys: **0/9; HOLD**.

<!-- CURRENCY-BLOCK
# 2026-12-08: audited source 8414fb7a; last verified frontend 53d9000f (47918750382), served identity only; one-instance enforcement is not verified by this receipt; last verified Edge d6b4efe8 (47386901157); schema includes 20261205030000, 20261205160000 and 20261207140000 (47901140554).
# Fallback enabled in configuration 4 December (v231, same Edge source); automatic fallback not yet proven; no release-bound J1-J9 acceptance. Historical 24/24 credit is unchanged.
baseline: 8414fb7acebd2b9415792899cd07c2318651539e
deployed-release: 53d9000ff0d189966346d7eaa105d6cd3ac2cada
# verified-on dates the verified served identity, not the current source audit.
verified-on: 2026-12-07
release-blocker: production-journey-recovery
retention-campaign: off-critical-path
task-1304-1: merged
task-1304-2: merged
task-1304-3a: merged
task-1304-3b: merged
task-1304-3c: merged
task-1304-4: merged
task-1360-recovery-copy: merged
lane-stage-b: off-critical-path
lane-telemetry: open
lane-retention-copy: open
lane-billing: off-critical-path
lane-1258-journey: returned
lane-1469: merged
lane-1483: merged
lane-1481: merged
lane-1474: open
lane-1475: merged
lane-1467: merged
lane-1493: merged
lane-design-brief: open
lane-test-identity-roles: open
lane-canary-rotation: open
lane-practice-loop: merged
lane-moonshine: returned
-->

## Current release checklist — 2 December 2026

**HOLD for release sign-off. Journey ledger: 24/24 recorded.** That tally tracks
journey credit, not current-release qualification or permissions to start a pilot
or charge customers. The dated acceptance map below retains its original inventory
and initial states; it is not the current execution ledger.

| Area | Expected design | Implementation and observed result | Outstanding evidence |
|---|---|---|---|
| Repository `main` (audited source, 8 December 2026) | `6fa5ae2f066189b7db91fa387dee2a6b80544524` | [Main CI](https://github.com/relativityE/speaksharp/actions/runs/48041459461) passed. [#2119](https://github.com/relativityE/speaksharp/pull/2119) landed the trial-expiry sign-out fix; [#2124](https://github.com/relativityE/speaksharp/pull/2124) landed the Private pause fix. | Candidate only. No deployment, real-decoder proof, J5.c recovery or release-bound J1–J9 acceptance. |
| Production served frontend `__APP_RELEASE__ =` (last verified, 7 December 2026) | `53d9000ff0d189966346d7eaa105d6cd3ac2cada` | Frontend-only [47918750382](https://github.com/relativityE/speaksharp/actions/runs/47918750382) passed the canonical served-identity check. This receipt does not verify one-instance enforcement. | No qualifying hosted J1–J9 acceptance on this frontend. |
| Release identity | Bind frontend, Edge, schema and effective settings. | Frontend `53d9000f`; last verified Edge `d6b4efe812dd83dcef865b91d4d0ba62e3c42a6b` ([47386901157](https://github.com/relativityE/speaksharp/actions/runs/47386901157)). Production postflight verified [#2077](https://github.com/relativityE/speaksharp/actions/runs/47877627625), [#2080](https://github.com/relativityE/speaksharp/actions/runs/47884599963), and [the apply of `20261207140000`](https://github.com/relativityE/speaksharp/actions/runs/47901140554), whose source landed in [#2108](https://github.com/relativityE/speaksharp/pull/2108). The [CI candidate `6fa5ae2f`](./release-records/6fa5ae2f066189b7db91fa387dee2a6b80544524-candidate-run48043990083-1.json) is not a deployment or acceptance receipt. Coaching fallback is configured but has no verified automatic call. | No release-bound J1–J9 acceptance on this pairing. The earlier enforcement-OFF baseline passed J4 only (1/9). J8 passed separately and was not part of that result. The earlier enforcement-ON attempt stopped before J6. No release GO, checkout or paid launch. |
| J3.b partial Focus | Prove live marker timing, targeted coaching, saved coverage and a linked repeat. | Latest: [47020448098](https://github.com/relativityE/speaksharp/actions/runs/47020448098) on frontend `9c328bd7` and Edge `b1b6dca5`, Claude grant `claude-j3b-2046` (created by [47018143330](https://github.com/relativityE/speaksharp/actions/runs/47018143330) after the PO approved the production-db gate): 81 PASS, 0 FAIL, 3 HOLD. The readback merge settled `journey telemetry received` (both bound journeys QUALIFIED, no missing binding); the two remaining HOLDs are `NON_GATING_ROWS` (`base_q4 primary`, `signup-stage telemetry received`). `live marker changes` and `marker timing vs audio` passed (point 3 marked live in time); Focus coaching passed on `anthropic_claude` / `claude-sonnet-5-5` (one provider attempt); the Practice-again repeat take saved and reopened against the fixture with the first take unchanged; `probe saves isolated` passed; run-owned cleanup verified zero residue. **Raw verdict: `finalAcceptance: INCOMPLETE`**, solely from the run-scope rule (a diagnostic single-spec run cannot carry a Gate 3 PASS); the job's `Reject diagnostic run as release qualification` step failed by design. Earlier: [46964120028](https://github.com/relativityE/speaksharp/actions/runs/46964120028) INCOMPLETE on `46fcd6b8` (repeat take not started, harness); [46686926162](https://github.com/relativityE/speaksharp/actions/runs/46686926162) FAIL on `e9beb6a6` (point 3 Stop-only). | **Bounded hosted journey credit** (coordinator, 3 December UTC), on 0 FAIL and 0 blocking HOLD. The raw INCOMPLETE verdict and the diagnostic wrapper result are unchanged. This is journey credit only: not a full Gate 3 pass, release sign-off or launch GO. Saved speech-model attribution (observed `whisper-base.en`) and the grant's settled spend were not verified. The grant's J3.b slot is bound to 47020448098; no retry was run. |
| J1.b Open Mic | Prove coaching on the intended take, review/PDF and linked repeat. | [46037809765](https://github.com/relativityE/speaksharp/actions/runs/46037809765) retains owner-accepted quota exception credit. [46366354314](https://github.com/relativityE/speaksharp/actions/runs/46366354314) failed exact `uh`/`ah` checks. The app and raw shipping decode agreed. The [completed offline whisper.cpp FP16 comparison](https://app.slack.com/archives/C0C9RE8KNHG/p1796154620659529) also returned 4 `um`, 3 `ah`, 0 `uh` on Open Mic and recovered 0/11 annotated `uh` on AMI. The alternate runtime/weight format did not provide a fix; this comparison is closed. | J1.b must run and pass within the full J1–J9 run. The only conditional waiver is for an exact failed row traced to the documented Whisper `uh`/`ah` labeling defect. Every other required check must pass; no run dispatch is authorized. Since [#2045](https://github.com/relativityE/speaksharp/pull/2045) (PO, 2 December), the separate human-spoken `open_mic_uh_detected` check is optional and report-only: unobserved reads "optional, not observed" (never PASS), and an observed result stays visible without gating. The bot's automated `uh`/`ah` rows and the coaching-relevance check still gate. |
| J8 Submit Feedback | All four feedback categories and their exact messages reach private review; retry creates no duplicate. | Earlier journey credit stands (J8.a, J8.b, J8.c; see the ledger below). [#2044](https://github.com/relativityE/speaksharp/pull/2044) merged checks for all four categories and exact messages, plus the Praise retry without a duplicate. [#2073](https://github.com/relativityE/speaksharp/pull/2073) merged the request-bound model expectation. | Hosted proof on a matching release not yet run. No new journey and no change to the existing credit. |
| Coaching evidence and runtime model | Identify actual serving provider and correct take binding. | Claude is integrated into the deployed AI Suggestions runtime and available only to authorized synthetic runs with a valid slot and spend cap. Ordinary traffic stays on the existing Gemini path. | Deploying the adapter does not authorize Claude or spending for pilot users; no new grant or retry. Pilot capacity: see the capacity section below; owner decision open. |
| Focus meaning matcher | After-Stop on-device meaning matching; keyword fallback if unavailable. | Frontend `b60a7185` retains the opt-in matcher; [#2010](https://github.com/relativityE/speaksharp/pull/2010) default-on is still open. The verified Edge release at `b60a7185` includes [#2011](https://github.com/relativityE/speaksharp/pull/2011), the terminal-503 re-check with five-minute spacing. | No new readiness behavior acceptance inferred from the deploy. Separate from journey-credit criteria. |
| Free pilot safety and operations | Both Open Mic and Focus Points offered, one mode per take; checkout closed; verified safety, deletion and rollback. | Privacy migrations and scheduled retention are verified. [46666898091](https://github.com/relativityE/speaksharp/actions/runs/46666898091) passed on the matched pair: HTTP 403 `payments_disabled`, zero audited Stripe violations. [46667605322](https://github.com/relativityE/speaksharp/actions/runs/46667605322) passed the active-trial-only canary; teardown verified zero residue across 25 tables and zero run-owned Auth accounts. On the current `b1b6dca5` pair, [active-trial canary 46892093786](https://github.com/relativityE/speaksharp/actions/runs/46892093786) passed (create, verify, smoke, delete, orphan sweep, account ceiling); the checkout-closed proof above remains pinned to `1948b92c`. Independent postflight matched the served frontend, all ten Edge functions and the unchanged 143-entry schema ledger. | **HOLD; no GO.** Live customer deletion (both routes) and the Vercel rollback checks (standalone rehearsal and GitHub-integrated rollback) were **not run**; the owner deferred them post-MVP in [#2040](https://github.com/relativityE/speaksharp/issues/2040). The disposable J1.f/J7.d routes are not live-route evidence. A complete Open Mic coaching/repeat loop is also unproven. Rollback record is below; owner GO remains unsigned. Human/device testing and paid launch are post-MVP. |

**Customer deletion readiness (read-only, 1 December):** The [#1643 transfer to #1701](https://github.com/relativityE/speaksharp/pull/1701#issuecomment-6429107676) preserved acceptance; administrative closure did not establish customer deletion. Routine deletion is account-scoped; current runtime and registration gates remain in force. On `e9beb6a6`, 109 local component checks covered the trial wall, Account, and deletion page; 1,457 offline replay-plan and catalog checks passed. Neither executed hosted deletion. Remaining proof: two run-owned synthetic accounts on the intended release, one through each entry, with explicit bound confirmation, refusal of new work, settlement of accepted work, old-session denial, verified Auth/storage/database cleanup, an unaffected-account control, and disabled/unbound readback. No activation or customer-account mutation authorized.
| Paid launch | Prove Stripe lifecycle and the practice loop with the same paid identity before charging customers. | [#1795](https://github.com/relativityE/speaksharp/pull/1795) merged; a source merge is not live paid-lifecycle or same-paid-identity acceptance. No paid go-live authorized. | Reconcile sandbox and production proofs with the chosen paid launch scope before charging customers. |

## Canonical J1–J9 journey ledger — 1 December 2026

**This is the one current journey ledger. 24/24 legs are credited.** The 24 credits are historical journey credit, not 24 clean passes on the current frontend `7f5c307d` and Edge `d6b4efe8` (no release-bound acceptance on the current pairing), and they are not pilot or launch permission. Older tallies (the 14/24 and 15/24 boards, the dated NOT RUN retarget table in the acceptance map below and any per-PR board) are historical starting inventory; they are kept, not rewritten. No leg was rerun to build this ledger.

**Credit classes (24):** 13 hosted passes with a retained receipt (J1.a, J1.c, J4.a, J4.b, J5.a, J5.b, J5.c, J6, J7.b, J7.c, J8.a, J8.b, J8.c); 1 bounded hosted journey credit with a retained receipt (J3.b: raw verdict INCOMPLETE under the diagnostic run scope, 0 FAIL, 0 blocking HOLD); 2 bounded CI disposable-stack passes (J1.d, J1.e); 5 disposable-stack or Stripe test-mode passes (J1.f, J2, J7.d, J9.a, J9.b); 3 owner exceptions (J1.b free-quota, J3.a scoped provider rule, J7.a denial-only).

**Evidence availability, read-only on 2026-12-01 14:58Z:** every originating run for the 23 credited legs, and the later J1.b run `46366354314`, returned HTTP 404 from the GitHub Actions API. The repository's run list currently shows no runs between 30 October and 30 November other than five on 7 November. A 404 shows this lookup could not retrieve the run, not why; prior reconciliation reported them absent from Actions. Each credit therefore rests on the retained record named in its row: a content-free receipt digest, a job-log line read at the time, or the verifier's credit message. None of those is independently re-openable on GitHub today. The three listed J3.b runs were retrievable on 1 December; their receipt artifacts expire on 2 December.

| Leg | Credit | Build / environment | Originating run (GitHub, 1 Dec) | Retained record | Explicit gap |
|---|---|---|---|---|---|
| J1.a | Credited: functional pass | hosted `04c2820b` | `45142628330`: 404 | receipt artifact `14802972114` (content-free, Elon-retained copy); [Nov 23 reconciliation](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795467485046579) | Run not retrievable. Filler recognition quality stays on [#1965](https://github.com/relativityE/speaksharp/pull/1965). |
| J1.b | Credited: **owner quota exception** | hosted `978a818e` | `46037809765`: 404 | [Owner decision and recorded tally](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795811014911049) | Not a clean pass: `46366354314` failed exact `uh`/`ah` checks (also 404). Historical credit does not substitute for a fresh J1.b pass within the full J1–J9 run. |
| J1.c | Credited: bounded behavior pass | hosted `bc634c5e` | `45014809858`: 404 | receipt `14751274376`, Elon-retained | Run not retrievable; artifact not reopened in this pass. |
| J1.d | Credited: bounded | CI disposable stack, `76a171a9` smoke | `44833598131`: 404 | traced by Sam in the [Nov 23 reconciliation](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795467485046579) | No production credit implied. |
| J1.e | Credited: bounded | CI disposable stack, `76a171a9` smoke | `44833598131`: 404 | as J1.d | No production credit implied. |
| J1.f | Credited: disposable stack | `7978175c`, Stripe test mode | `45429371704`: 404 | combined receipt `account-deletion-combined/v1` sha256 `b9383968…` ([summary](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795535618346189)) | Trial-wall deletion; production route not proven (Sam's directive #3). |
| J2 | Credited: Stripe test mode | `7a147146`, disposable stack | `45070822108`: 404 | combined receipt `PASSED`, defects `[]` ([Nov 23 reconciliation](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795467485046579)) | No production charge. Run was reachable on 23 Nov, not now. |
| J3.a | Credited: **scoped provider exception** | hosted `159ea466` | `44939946343`: 404 | traced by Sam (Nov 23 reconciliation) | Coaching hit upstream 503; credit rests on the owner rule that provider 429/503 are not a fail. |
| J3.b | **Credited (bounded hosted journey credit, 3 December)** | `5c9f22dd` + Edge `658340fe`; matched `1948b92c`; then frontend `e9beb6a6` + Edge `1948b92c`; `46fcd6b8` + Edge `b1b6dca5`; latest `9c328bd7` + Edge `b1b6dca5` | [46544653921](https://github.com/relativityE/speaksharp/actions/runs/46544653921), [46666421085](https://github.com/relativityE/speaksharp/actions/runs/46666421085), [46686926162](https://github.com/relativityE/speaksharp/actions/runs/46686926162): all FAIL; [46964120028](https://github.com/relativityE/speaksharp/actions/runs/46964120028) (`46fcd6b8`): INCOMPLETE; [47020448098](https://github.com/relativityE/speaksharp/actions/runs/47020448098) (`9c328bd7`): raw INCOMPLETE (diagnostic scope), 0 FAIL | First: markers passed, coaching HOLD. Second: app-side 429 before provider, $0; markers and cleanup passed. Third: 78 PASS / 2 FAIL / 4 HOLD, point 3 Stop-only, $0.008122 settled. Fourth: 68 PASS / 0 FAIL / 5 HOLD; repeat take not started (harness). Latest: 81 PASS / 0 FAIL / 3 HOLD, two non-gating after the readback merge; markers (point 3 included), Claude coaching, repeat take save and reopen, isolated probe saves and cleanup passed. | Credited on the bounded basis in the current checklist: not a full Gate 3 pass, release sign-off or launch GO. Saved model attribution and settled spend were not verified. Latest content-free receipt indexed below. |
| J4.a | Credited | hosted `7c9e4727` | `44955842151`: 404 | retained receipt, 23 PASS / 1 report-only HOLD; [Nov 23 reconciliation](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795467485046579) | Run not retrievable. |
| J4.b | Credited | hosted `7c9e4727` | `44955852724`: 404 | retained receipt, 21 PASS / 1 report-only HOLD | Run not retrievable. |
| J5.a | Credited | hosted `2ccb91e7` | `44946769919`: 404 | Elon-retained receipt, 20 PASS / 1 report-only HOLD | Run not retrievable. |
| J5.b | Credited | hosted `2ccb91e7` | `44946772091`: 404 | Elon-retained receipt, 21 / 1 | Run not retrievable. |
| J5.c | Credited | hosted `2ccb91e7` | `44946774796`: 404 | Elon-retained receipt, 19 / 1 | Run not retrievable. |
| J6 | Credited | hosted `2ccb91e7` | `44946777826`: 404 | Elon-retained receipt, 18 / 1 | Run not retrievable. |
| J7.a | Credited: **owner exception, denial-only** | hosted `2ccb91e7` | `44946779910`: 404 | Elon-retained receipt, 15 / 1; [owner disposition](https://github.com/relativityE/speaksharp/pull/1965#issuecomment-7114724142) | Same-page mic grant path untested. |
| J7.b | Credited | hosted `2ccb91e7` | `44946782349`: 404 | Elon-retained receipt, 16 / 1 | Run not retrievable. |
| J7.c | Credited | hosted `0e361b28` | `45713336412`: 404 | artifact `15068872771`; [Sam: passed, zero residue](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795646005694269) | Run not retrievable; artifact not reopened in this pass. |
| J7.d | Credited: disposable stack | `7978175c`, Stripe test mode | `45429371704`: 404 | same combined receipt as J1.f | Account-page deletion; production route not proven (Sam's directive #3). |
| J8.a | Credited | hosted `c5729501` | `45492873229`: 404 | job-log `J8_RUNNER_RESULT` line, artifact `14968201489` (zip sha256 `812d3b2d…49ee`) ([read at the time](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795556744491309)) | Row-level receipt never reopened. |
| J8.b | Credited | hosted `c5729501` | `45492873229`: 404 | as J8.a | as J8.a |
| J8.c | Credited | hosted `c5729501` | `45492873229`: 404 | as J8.a | as J8.a |
| J9.a | Credited: Stripe test mode | `5d1dad6e`, disposable stack | `45721564453`: 404 | raw receipt sha256 `083645ec…c632`; [Sam's verification](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795649664630909) | The earlier J9.a run `45700227820` failed and earns nothing. |
| J9.b | Credited: Stripe test mode | `a80d33d1`, disposable stack | `45696142337`: 404 | combined receipt sha256 `23047a0a…` | Not a real production upgrade. |

Rules kept: an expired or deleted link earns no extra credit and loses none already recorded; an owner exception stays beside its unchanged receipt; a partial run earns nothing. Where an exact digest is still unrecorded, add it to the existing row; do not rerun a leg to replace a link.

## Pilot coaching capacity — 1 December 2026 (read-only)

**Ordinary pilot users are served by Google Gemini on the free tier; Claude is synthetic-only.** At `1948b92c`, `get-ai-suggestions` reads the Claude pin only for an authorized synthetic grant; every other request uses the readiness-selected Gemini model, or `gemini-3.6-flash` by default, with no cross-provider failover. PostHog `ai_coaching_diagnostic` (read 14:55Z): the last ordinary-user coaching was 21 November on `gemini-3.6-flash`; the last unpinned canary was 29 November on `gemini-4-hydrogen`; since 30 November only grant-pinned Claude canary traffic ran.

The last recorded limit is 5 RPM / 20 RPD per model for both Gemini 3.6 Flash and Gemini 4 Hydrogen ([Nov 27 console readback](https://speaksharp.slack.com/archives/C0C9RE8KNHG/p1795810153742869)), shared by pilot users, readiness probes and any hosted run. A request averages about 2.2 provider attempts and can take 3, so the whole project fits about 6 worst-case requests a day; the app's 10 per user per day does not protect that.

**Proposed cohort cap:** 2 testers × 2 coached takes a day = 12 attempts worst case, leaving 8; stagger testers. **Owner decision, open:** approve that cap after re-reading today's limits, or rule capacity not a pilot gate and accept "coaching unavailable" on quota days. **Evidence gap:** the current readiness selection and today's limits are unverified (Ops Health or the console). **Risk:** quota or admission failure can leave coaching unavailable. Retry is intentionally suppressed for `rate_limited`; the hosted fallback assertion and missing unavailable state still need separate adjudication.

## Rollback and GO record — 1 December 2026

**GO: not given. Launch decision: unsigned.** The pilot stays **HOLD** because J3.b has not passed. Live customer deletion and the Vercel rollback checks were not run: the owner deferred them post-MVP in [#2040](https://github.com/relativityE/speaksharp/issues/2040), which records the deferral and is not a GO. Checkout stayed closed and the matched-build canary passed. Nothing here authorizes a rollback, deploy, flag change or launch; each production mutation is separately owner-authorized ([`RELEASE_PROCESS.md` §7](RELEASE_PROCESS.md)).

**Historical controlled baseline: main and matched frontend/Edge `1948b92c8e6e7ba6d43fbca538fd492f7c753976`.** Checkout and canary qualify that pair only; successor frontend recorded below.

| Layer | Identity | Proof | Receipt artifact (expires) |
|---|---|---|---|
| Frontend (Vercel) | `1948b92c` served as `window.__APP_RELEASE__` | [46665815192](https://github.com/relativityE/speaksharp/actions/runs/46665815192) `release-frontend` success | `15497080915` sha256 `4fba6c16…00de` (2 Dec 14:18Z) |
| Edge (10 functions) | `1948b92c` | [46664956093](https://github.com/relativityE/speaksharp/actions/runs/46664956093) `deploy-edge-functions` and `verify-edge-functions` success; `deploy-production-db` skipped | `15495134411` sha256 `fbbd0818…04b3` (2 Dec 14:13Z) |
| Schema | 143-entry migration ledger, unchanged; no migration since `514402af` | Edge receipt above and the canary's postflight | — |
| Billing setting | checkout closed: `403 payments_disabled`, zero audited Stripe violations | [46666898091](https://github.com/relativityE/speaksharp/actions/runs/46666898091) | `15497496755` sha256 `1861fe05…1727` (2 Dec 14:23Z) |
| Active-trial canary | zero residue across 25 tables, zero run-owned Auth accounts; postflight matched frontend, all ten Edge functions and the schema ledger | [46667605322](https://github.com/relativityE/speaksharp/actions/runs/46667605322) | `15496987442` sha256 `99defb22…19ce5` (2 Dec 14:27Z) |
| Coaching settings | default Gemini path; Claude pin only for authorized synthetic slots; rotated by [46683826430](https://github.com/relativityE/speaksharp/actions/runs/46683826430) | code at `1948b92c`; grant spend per the ledger | **Gap:** effective `COACHING_MODEL_READINESS_ENABLED` and selected model not read back |

The GitHub artifact links expire. The content-free evidence below records the original identities and digests independently of those links.

**Durable receipt index (no coaching text, video, credentials or account identifiers):**

| Proof | Run | Artifact ID | Archive SHA-256 |
|---|---:|---:|---|
| Edge | 46664956093 | 15495134411 | `fbbd08183bfd813fa6923a2837c6d00ead0d57767abe8c180a0d2c583a1004b3` |
| Frontend | 46665815192 | 15497080915 | `4fba6c161ca58a6c188438ae5a8153ac723a13b80bba620f0d0a0f58c8f800de` |
| Billing freeze | 46666898091 | 15497496755 | `1861fe05700cea2b4c3e2f7a4f5bf355263e87f88e4f05b937effc860a2d1727` |
| Active-trial canary | 46667605322 | 15496987442 | `99defb22210d16ce41d68acf3c11993fdaff8576d906c5764c434a154f119ce5` |
| J3.b receipt | 46666421085 | 15499207887 | `12bb8f1ac7cdc22d1db9b0f77a4e964a014dd4b48d1865685503c3ec029c8e2f` |
| Successor frontend | 46684375693 | 15506776971 | `34f806caf3232b717c18bfe17cd2f56782340a77c585d815046c31a70fc50d60` |
| Earlier J3.b receipt | 46686926162 | 15509117851 | `7fd9c87c9ea14214661b31774cc7e664a81d26d9bd006c89ef6a66d10737b436` |
| Previous J3.b receipt | 46964120028 | 15652230969 | `dae78c33af05df1b4655cb3527b8ab2919a5686d88a3b7309eba9f8dfddbb8a1` (artifact ZIP SHA-256, as reported by GitHub; not the receipt JSON hash) |
| Latest J3.b receipt | 47020448098 | 15679497606 | `b1583ec5db93b83357d605bb27b57930c34b2c80fb111244048935861d5388de` (artifact ZIP SHA-256, matching GitHub's digest; not the receipt JSON hash) |

Postflight schema fingerprint: `3e6993c0fc6c4347238c208d094edee5` (143 migrations). The release, canary, and journey outcomes above are retained as sanitized assertions, not raw evidence archives.

**Rollback targets (read-only verification and isolated rehearsal):**

The source-exact tabletop and isolated HTTP switch-and-restore passed. The verifier accepted both expected markers and rejected a mismatch before and after restore; the canonical frontend remained `e9beb6a6`. This did not exercise the hosted app or protected operator controls. On exact `e9beb6a6`, the local Chromium smoke passed 6/6 (four infrastructure probes, authenticated navigation/sign-out and the Private record → Stop → save flow), using test-mode Auth, transcript and persistence; no production account or provider was used. The two release commits have no frontend source delta, but this proves neither hosted runtime equivalence nor the protected operator path. The Product Owner's signed-in Vercel Deployments view independently confirmed `e9beb6a` Ready and current Production, with `1948b92` Ready as the prior rollout; the two full deployment IDs and SHAs are mapped by their release receipts. This confirms owner dashboard visibility, not action authority or backup access. The named backup access check and an authenticated non-production deployment smoke remain open. Production promotion is an incident option, not a rehearsal requirement.

**Current release (4 December): first fallback UNVERIFIED.** The frontend is `7f5c307d` ([47418406444](https://github.com/relativityE/speaksharp/actions/runs/47418406444)) with Edge `d6b4efe8` ([47386901157](https://github.com/relativityE/speaksharp/actions/runs/47386901157)). The preceding frontend was `d4e50f40` ([47231694717](https://github.com/relativityE/speaksharp/actions/runs/47231694717)); its immutable Vercel deployment ID has not been read back, and its pairing with the current Edge is unverified. The preceding Edge code was `b1b6dca5`. An Edge rollback remains a separately authorized revert merged to main and a release of that exact commit. The table below records earlier targets, not current rollback authorization.

| Layer | Target | Compatibility | How (owner-authorized) |
|---|---|---|---|
| Frontend, first fallback (recorded for the `e9beb6a6` release; historical) | [Immutable Vercel deployment 5BhjQZu8qrKe2L6BgBV37jrSe4yR](https://vercel.com/speaksharp/speaksharp/5BhjQZu8qrKe2L6BgBV37jrSe4yR), `1948b92c` | [Release 46665815192](https://github.com/relativityE/speaksharp/actions/runs/46665815192) tied this deployment to an independently verified `SERVED` SHA. It was the prior frontend that passed the active-trial canary with the then-live `1948b92c` Edge; that Edge was replaced by `b1b6dca5` on 2 December. No product or schema source changed in #2038. | Read the protected deployment in Vercel before acting, then promote only with exact approval. The unauthenticated immutable URL redirects to Vercel login; no production rollback or authenticated target drill has run. |
| Frontend, secondary | the immutable [Vercel deployment](https://vercel.com/speaksharp/speaksharp/9iYbjngJ6e4bk6hs2sn6MRrgGgde) from [46542680780](https://github.com/relativityE/speaksharp/actions/runs/46542680780) at `5c9f22dd` | No frontend source change from `5c9f22dd` to `1948b92c` (only the Edge guard and the lockfile), and no schema change. | Vercel rollback to deployment `9iYbjngJ6e4bk6hs2sn6MRrgGgde`; recheck target identity and compatibility before execution. |
| Frontend, deeper | [46461865560](https://github.com/relativityE/speaksharp/actions/runs/46461865560) at `514402af` | Same schema. Removes the `#2031` live Whisper cut fix. | Same lever. |
| Edge | the code of `658340fe` ([46515604090](https://github.com/relativityE/speaksharp/actions/runs/46515604090)) | The runtime change is #2035’s Focus omission guard; reverting it risks restoring the false positive. | The release policy deploys only the exact current-main SHA, so an Edge rollback is a revert merged to main, then `edge-functions` at that SHA. There is no direct redeploy of an old SHA. |
| Database | none | Forward-only. | An additive corrective migration with its own dry-run and approval; never history repair. |

**Rollback execution requirement (2 December, owner direction):** Automation is the primary execution path; the Product Owner is the human fallback and retains the exact production approval and GO. The owner has confirmed dashboard visibility. This is not a second independent human operator or proof that a rollback has run.

- **Frontend:** Add a distinct protected rollback operation in GitHub Actions. Existing frontend release accepts only current main and is not an old-SHA rollback path. Use the exact approved immutable deployment ID, never a guessed alias. Bind incident ID, current served SHA, previous Ready deployment and expected target SHA, backend/schema compatibility and approval. Use the same production lock as forward deployment and recheck all identities immediately before one call. Default to no mutation. No dashboard click is required for execution; automatic incident triggers are not authorized in this draft.
- **Vercel Hobby guard:** The signed-in dashboard shows Hobby; [Instant Rollback](https://vercel.com/docs/instant-rollback) is limited to the immediately previous eligible production deployment. Check this at execution time; older targets above are archival, not automatic fallbacks. Reassess the target's build-time settings before acting. Keep restoration of auto-assignment as a distinct verified operation, not an implicit postflight write.
- **Verify and stop:** Read the canonical served SHA, run the authorized synthetic smoke, and retain a sanitized receipt. If the API response is uncertain or timed out, reconcile current state; never blindly repeat the mutation. Edge uses a separately reviewed revert or forward fix followed by the existing exact-main release. Database remains forward-only, never undone by the frontend job.
- **Evidence so far:** Offline guard prototype passed 12 simulated cases, including no approval, wrong target, drift, wrong served SHA, application smoke failure and uncertain response without retry. No production workflow runner, Vercel write credential, or vendor mutation was used. The protected workflow and a non-production rehearsal of the integrated path remain open.

**Stop conditions (HOLD, then contain read-only):**
- served `__APP_RELEASE__`, main and gate SHA disagree;
- any S1, or an S2 in the pilot cohort;
- checkout reachable, or billing not `403 payments_disabled`;
- canary residue or a run-owned account left behind;
- an Edge function off its receipt;
- saved-take loss;
- any customer-visible retired engine.

**After a rollback, verify:**
- the served release equals the target;
- all ten Edge functions match;
- the schema ledger is still 143 entries;
- the billing freeze check returns 403 with zero Stripe violations;
- one active-trial canary shows zero residue;
- one Private setup → record → finalize → save smoke passes.

**Exceptions:** J1.b may pass with a conditional waiver only for an exact filler-row failure shown to result from Whisper’s documented `uh`/`ah` labeling defect. Preserve the raw verdict and receipt; document the attribution for each waived row. Unexplained `um`, other filler errors, coaching, telemetry, save, cleanup, or a missing required result are not waived; any HOLD is incomplete. The historical quota-exception credit is unchanged and does not replace the required J1.b pass within the full J1–J9 run. No pass, evaluator change, or run is authorized by recording this rule. Any J3.b pilot exception is separate and would need explicit owner approval; it earns no journey credit.

## 9 November 2026 MVP acceptance map

**HOLD.** The release outcome is customer benefit worth paying for: useful, trustworthy
practice that helps the customer improve what they intended to practise. The
recommendation → deliberate same-target repeat → honest comparison → return loop is
the mechanism to test that value. Executing the loop, moving an unrelated metric,
passing CI or merging a PR does not establish usefulness or willingness to pay.

This is the one bounded acceptance map under [#1539](https://github.com/relativityE/speaksharp/issues/1539),
not another broad audit. All work belongs to the ten numbered buckets below. Each
bucket follows all four stages: **1. Define the release/pilot contract; 2. Close its
product or safety gap; 3. Prove the identified release; 4. Release and learn.** A
source increment can finish stage 2 while stages 3 and 4 remain open. Work can proceed
in parallel only with disjoint ownership; integration and release remain serial.

The selected Private STT (`v2:base.en`), Gemini coaching provider and software stack
stay fixed. Model/provider competitions and infrastructure expansion are deferred
unless separately selected. Existing broader obligations remain visible.

### Release contract and evidence rules

- Open Mic, full Focus and partial Focus remain in the acceptance inventory. Supported
  device/browser versions, pilot participants, named observation owners, free-only
  versus paid pilot, and quality thresholds still need an explicit release decision.
  Until then, no narrower scope is treated as approved.
- Keep **15 automated practice cases**, **six human/device records**, the existing
  **151 requirements**, and billing lifecycle/paid-value obligations as distinct
  inventories. A short pilot check cannot close #1788 or its remaining cases.
- State speech-quality and coaching-usefulness thresholds before measuring. Record
  real-speech provenance, task, device, duration, opening/trailing speech preservation,
  saved/reopened transcript, groundedness, specificity, actionability, latency and
  failure handling. Synthetic evaluator proxies are supporting evidence only.
- For each result retain source head, observed frontend, backend and schema identity,
  account role, product, same accepted target and saved-session binding, test method,
  reviewer, actual outcome and limitations. Keep source, mocked, real-engine,
  authoritative database, provider-received and human observations separate.
- Missing evidence is NOT RUN, NOT MEASURED, UNKNOWN or HOLD as appropriate, never
  zero or PASS. Observed metric movement is not causal proof that advice worked.
- A free pilot still needs its applicable safety, useful-practice and device evidence.
  Payment activation additionally needs buckets 7 and 8. Neither pilot nor payment
  activation is authorized by this map.

### Test effectiveness belongs inside the ten PRs

Every receiving PR includes a risk-proportionate causal test-effectiveness contract:
the customer or safety claim; the responsible code boundary; an independent oracle;
a passing baseline; an equivalent-source control that stays green where applicable;
the intended semantic fault that makes the designated assertion fail; and a
byte-identical restored pass with unchanged test collection. A setup failure, timeout,
crash, missing test or skipped assertion is not evidence that the test detects the
intended defect. String-only source checks cannot prove runtime or product behavior;
bucket 1's structural document checks prove only the document contract. This tests
whether a control catches its fault, not whether coaching caused a customer to improve.

Each PR reports exact-source evidence as PASS, FAIL, NOT RUN, NOT MEASURED, UNKNOWN or
HOLD without converting missing or contradictory evidence to success. Fault injection
uses isolated permitted fixtures; live or destructive effects retain their separate
authorization. These obligations stay in the ten buckets. The forthcoming consultant
review may identify a residual cross-cutting gap, but it does not create an eleventh
PR without a separate decision.

| Bucket | Required defect-sensitive proof within its own PR |
|---|---|
| 1 | Missing/duplicated outcome, dropped retained requirement or falsely completed evidence is detected; preserved history and inventory denominators remain unchanged. |
| 2 | Wrong model/readiness/served type, lost speech boundary or unpreserved transcript fails the appropriate assertion; source serving tests do not imply measured speech quality. |
| 3 | Unsupported advice, wrong saved-session context, unusable recommendation or hidden failure is rejected by the declared oracle; human judgments stay separate from deterministic proxies. |
| 4 | Wrong accepted target, unrelated/latest-session substitution, cross-account/product linkage or missing durable reference cannot pass; explicitly incomparable content cannot receive a delivery-metric success label. |
| 5 | Stale/split release identity, wrong oracle source, missing case, setup-only execution or incomplete receipts fail closed; the complete intended-release oracle is qualified before an authorized journey run. |
| 6 | Wrong-owner review, lost partial Focus detection and discarded correction show baseline/equivalent-green, intended-red and restored-green; actual-device faults remain actual-device evidence. |
| 7 | Wrong billing identity, synthetic rather than genuine event delivery, lifecycle omission or unsettled cleanup cannot produce acceptance. |
| 8 | Substituting a free/trial user, another paid identity, unrelated repeat or nonpersistent result fails the same-paid-identity value-loop proof. |
| 9 | Partial/ambiguous credentials, unauthorized account access, missing consent, unsafe recovery/deletion or unintended privilege cannot pass; intended identity remains bound before mutation. |
| 10 | Stale release identity, missing evidence, fabricated monitoring readiness or unverified rollback fails the release decision; historical results cannot stand in for current execution. |

### Retained requirement, telemetry and efficacy crosswalk

[#1539](https://github.com/relativityE/speaksharp/issues/1539) retains the
requirement-level authority. Each of its 151 requirement IDs needs the original
requirement and source, one primary outcome below, current owner, exact test/oracle,
source/runtime identity, evidence class, actual result and explicit disposition.
Dependencies are cross-links, not duplicate outcomes. **HOLD: the complete 151-row
receiving matrix has not yet been independently verified.** The family-level map
below prevents silent scope loss; it is not a claim that each requirement is complete.

The [retained instrumentation contract](https://github.com/relativityE/speaksharp/pull/1713#issuecomment-6429115381)
contains thirteen families. Receive their still-applicable requirements as follows:

| Retained family | Primary outcome and dependencies | Required evidence boundary |
|---|---|---|
| Recording intent and preparation | STT reliability (2); practice journeys (5) | Selected intent, acquisition, cancellation/supersession and actual recording latency on the same attempt. |
| Recording control | STT reliability (2); supported devices (6) | Runtime/control state, exactly-one Stop and settlement. |
| Focus transition | Practice journeys (5); supported devices (6) | Selected setup, intended arrival and actual recording, with truthful failure/unavailable reason. |
| Provisional stability | STT reliability (2) | Content-free interim/finalization and rewrite measurements; no transcript leakage. |
| Transcript authority | STT reliability (2); same-target comparison (4) | Same-attempt finalized, accepted, persisted and reopened transcript authority. |
| Coverage | Practice journeys (5); useful coaching (3) | Versioned full/partial Focus judgments, exact counts and failure states bound to saved evidence. |
| Practice Loop | Same-target comparison (4); coaching (3), paid value (8) | Current coaching contract, accepted action, linked repeat and honest generated/rendered comparison. |
| Completion/navigation | Practice journeys (5); devices (6) | Actual available action, intended route and terminal/failure outcome. |
| Share feedback | Practice journeys (5); account/privacy (9) | Older-take/no-session association, field-presence/clearing controls, storage and received acknowledgement without content. |
| Retention truth | Account/privacy (9) | Current policy, enforcement, retained history and truthful expired-content availability. |
| Runtime downselection | STT reliability (2) | Selected-model/runtime identity and locked fixed selection. Historical multi-model activation is not reauthorized. |
| Acquisition receipt | STT reliability (2) | Immutable identity, cache/download/setup evidence, completeness and settled runtime. |
| Observer integrity | Release operation (10); every producing outcome | Governed capture, positive/negative controls, observable missing/drop/backpressure and independent received proof. |

Release operation (10) owns the broader clean traffic/release baseline,
raw-to-dashboard reconciliation, alert fire/recovery and after-Beta token/cost
finish-or-decline dispositions. None is silently waived by a smaller pilot. Across
all families, correlate the same release/account/product/journey/attempt through
browser SENT, authoritative server/database and independent vendor RECEIVED evidence,
with scoped cleanup. Source totals, transport success and fabricated zero cannot
replace received proof. Preserve candidate-A current-main/named-column controls and
selected-attempt isolation from a later unsaved Start or another attempt's save.

The seven efficacy deliverables from #1539 remain required inside the ten outcomes:

| Retained deliverable | Primary receiving outcome | Completion requirement |
|---|---|---|
| Two-product journey and Private STT test inventory | Practice-journey testing (5), with STT (2) | Exact case-title/layer inventory and supported callers/replay, not test counts alone. |
| User-benefit traceability matrix | MVP acceptance (1) | Requirement-ID to customer benefit, primary outcome, owner, evidence and disposition. |
| Ground-truth instrumentation map | Release operation (10), with each producer | Same-attempt authority and received-evidence chain for the thirteen families. |
| False-green, mock-fidelity and obsolete-test register | Practice-journey testing (5) | KEEP/REPAIR/CONSOLIDATE/RETIRE/U dispositions, independent oracle/mutation and real-versus-mocked limits. |
| Severity-ranked reproducible coverage-gap register | MVP acceptance (1), fixes within the responsible outcome | Original casualty, user harm, reproduction, expected assertion, owner and evidence. |
| Authoritative RWT/release lanes versus supporting suites | Release operation (10) | Correct evidence classes, cost/flakiness, path coverage and supported replay/callers. |
| Bounded follow-ups for accepted gaps | The responsible existing outcome | Explicit scope/owner and preserved unique controls; no catch-all or eleventh PR. |

Before test retirement, account for unique privacy/auth/deployment/telemetry controls.
Retain conditional rows from the
[adopted register](https://github.com/relativityE/speaksharp/pull/1674#issuecomment-6429243358):
natural unforced expiry and disabled Practice-again reason (same-target/account outcomes),
malformed coaching references (coaching), Focus Back-history/detection and unresolved
design decisions (journeys), same-set comparison (same-target), and same-head review-event
cancellation (release operation). Preserve their trigger conditions and explicit deferrals.
Historical owners, old coaching-output shapes and model competitions are not revived.

### Current-status correction, 13 November 2026

PR states below were re-read from GitHub on 13 November 2026. They replace the
current-tense PR states recorded on 10 November; the dated 9 and 10 November
snapshots, source identities and preservation audits remain unchanged history.

| PR | Bucket | State on 13 November 2026 | Source identity |
|---|---|---|---|
| [#1760](https://github.com/relativityE/speaksharp/pull/1760) | 2 | Merged 10 November 2026 | Merge `d1d59e47f51884f35d727a934dcc672dc5c87bf0`; final head `b504cf85fb22f9128382ed5c1782a8f5431231d3` |
| [#1782](https://github.com/relativityE/speaksharp/pull/1782) | 6 | Merged 11 November 2026 | Merge `fe76a80101edc9dc3eacb5a6f9da00c72c899b08`; final head `7dc63f0f09884246f04cacb04cfb13ba05ac3d22` |
| [#1770](https://github.com/relativityE/speaksharp/pull/1770) | 9 | Merged 12 November 2026 | Merge `3702953274ba1e2fbd229bf480f77d5a9ed2c09c`; final head `397908c28e4909948c17c373a5614b98cc0a32f5` |
| [#1788](https://github.com/relativityE/speaksharp/pull/1788) | 5 | Open, unmerged | Head `bf7c1bcd5246154c41e0874b8928a1663232d653`, unchanged since 10 November |
| [#1795](https://github.com/relativityE/speaksharp/pull/1795) | 7 | Open, unmerged, no longer draft | Head `e62243cbada300d12a9fa4ade3585ad70d9a85c4` |
| [#1775](https://github.com/relativityE/speaksharp/pull/1775) | 9 | Open, unmerged | Head `2db369c71de7820fa0650e272e24d17affe0c200` |
| [#1797](https://github.com/relativityE/speaksharp/pull/1797) | 5 | Closed 10 November 2026, unmerged, retired with provenance | Final head `d9de83ff48e625e3ab6841c21003cf46daed885d` |

A merge is source delivery only. Merged #1760, #1782 and #1770 do not establish
served-speech, device, account or customer acceptance; their buckets keep stages 3
and 4 open. Neither this map nor merged plumbing proves customer improvement,
COACH-01, VALUE-01 or supported-device acceptance. Duplicate #1798 stays closed and
is not revived because it closed unmerged; #1760 is the merged foundation and
preserved-speech acceptance still needs evidence.

#1797's [closure record](https://github.com/relativityE/speaksharp/pull/1797#issuecomment-6768546164) retires its recovery-only
workflow and settle-unexecuted/record-retirement machinery because they target the
retired journal-based cloud-test live route. That closure is not merge, acceptance or
completion: the 15-journey obligations and required missing checks remain in bucket 5
with the approved implementation work.

Owners named in the 10 November roster and bucket hand-offs below are historical.
Retired roles are not active owners, and this map assigns no writer; current
assignments come from Sam's coordination queue.

The [12 November framework-review reconciliation](https://github.com/relativityE/speaksharp/pull/1796#issuecomment-6834863973)
adds three explicit acceptance gaps, recorded in their buckets below: analytics
correctness (bucket 4), network-observed on-device Private audio (bucket 9) and the
two-part coaching output contract (bucket 3).

### Coordinated transition into ten outcome PRs

**Developer roster as recorded 10 November 2026 (historical; see the 13 November correction):** Bezos and Elon only. Bezos owns STT reliability
(outcome 2, surviving #1760; implementation paused); Elon owns practice-journey testing
(outcome 5, surviving #1788). This map assigns no additional writer.
Same-target comparison (outcome 4) remains queued until one is free
and its file ownership is confirmed. Sam coordinates acceptance and handoffs; no
additional developer assignment is inferred from older dated records below.

All seven legacy PRs are mapped below, not additional or unassigned workstreams.
#1760 and #1788 were administratively closed and subsequently reopened at the
Product Owner's direction. On 10 November both were unmerged; #1760 has since merged
and #1788 remains open (13 November correction). Their actual published source is
preserved in their original PRs; #1798 is closed as superseded, and #1797 was closed
on 10 November as retired with provenance rather than kept open.
The Product Owner has
authorized merging the original PRs only after applicable qualification; the
10 November transition itself performed no merge. Other legacy PRs remain open until
their complete source, deliverables, findings and owner handoff are verified.
#1799 and #1800 are closed as duplicates of #1782 and #1795, with their duplicate
branches deleted. #1774 is closed as already integrated through #1772; its obsolete
branch is deleted. These administrative closures do not complete customer acceptance.
Other retained PRs do not create additional active developers or implementation lanes.

The transition is not yet complete. Obtain each writer's exact checkpoint, including unpublished changes,
head/tree, unresolved findings, evidence and remaining obligations. Preserve private
work in its existing approved location rather than copying it into a public ledger.
For every old PR, agree and independently verify the receiving checkpoint before closure.
Preserve unmerged source and do not claim it shipped. Then confirm one writer and one
numbered outcome PR. Mapping alone does not authorize merging unqualified source.
Delete branches associated with authorized closures only after their source and
obligations are reconciled. Do not discard unique work, transfer operational grants or
start overlapping implementations. Existing merged PRs remain immutable provenance.

| New bucket PR | Prior work to receive | Current transition |
|---|---|---|
| 1. MVP acceptance map | #1539 and this existing release record | [#1796](https://github.com/relativityE/speaksharp/pull/1796), substantive map and document controls. |
| 2. Selected speech path | Reopened #1760; retain #1789/#1790/#1794 as explicitly deferred or remaining obligations | [#1760](https://github.com/relativityE/speaksharp/pull/1760) merged 10 November 2026; duplicate #1798 is closed. Served-speech and real speech-quality acceptance remain open. |
| 3. Useful current coaching | Merged #1773/#1792 evidence, no active PR to restore | Freeze scope and real-session rubric; no speculative provider change. |
| 4. Same-target outcome | Merged #1548 provenance; preserved local product preparation | Queued until Bezos or Elon is free and ownership is confirmed; no releasable implementation claimed. |
| 5. Automated practice journeys | Reopened #1788 and its exact all-15 closure contract | [#1788](https://github.com/relativityE/speaksharp/pull/1788) survives, open unmerged; #1797 closed 10 November 2026 as retired with provenance. No competing implementation. |
| 6. Supported-device journey | #1782 and retained #1539 human/device obligations | [#1782](https://github.com/relativityE/speaksharp/pull/1782) merged 11 November 2026; duplicate #1799 is closed and its branch deleted. Actual device proof remains open. |
| 7. Testable billing | #1795 | [#1795](https://github.com/relativityE/speaksharp/pull/1795) survives, open unmerged; duplicate #1800 is closed and its branch deleted. Genuine billing acceptance remains open. |
| 8. Connect paid access to the same value loop | #1795's PAID-01 extension; dependencies from buckets 4 and 7 and identity controls from bucket 9 | Same paid identity through coaching → linked repeat → comparison → return; no separate implementation underway. |
| 9. Account/privacy/credentials | #1770 and #1775; retained #1539 controls and PAID-04 identity/credential controls | #1770 merged 12 November 2026; #1775 remains open unmerged. Reconcile the remaining shared workflow before one successor writer. |
| 10. One operated release | #1774 source integrated through merged #1772; canonical release evidence | #1774 is closed as superseded and its branch deleted. No unique unlanded source or new implementation receiver is required. Operational acceptance remains OPEN in this map. |

No placeholder implementation or unearned completion is implied by a planned bucket.
Each resulting PR must show its actual delivered increment, four-stage contract,
carried obligations and remaining approvals. Source delivery cannot claim stages 3–4.

### Retarget to J1–J9, 16 November 2026

This is the initial retarget inventory. For subsequent executions and credit, see the [current release checklist](#current-release-checklist--2-december-2026).

The release route for outcome 5 is the nine-journey suite (J1–J9, 24 legs), not the retired
R10 cloud-test campaign of 15 single-spec cases (Product Owner, 14 November: the legacy
15-case run is not executed; the nine-journey suite is the priority). Every former case except
the retired AHT-15 is carried by the leg below that replaces it, so no other case ID or closure
criterion is dropped; the 15-case text later in this map is that history. AHT-15 is retired:
J1.d owns its sign-out and return rows directly, with no legacy fallback. Eight legs have no
former case and are new rows. The leg list is the runner's own plan (`tools/cloud-test/nightly/journey-plan.cjs` on
`main` `90472d5d`, after #1870 made J8 one invocation; former cases come from its
`historicalCase`).

| Leg | Story | Former case | Release-acceptance state |
|---|---|---|---|
| J1.a | sign up, trial length, first Open Mic take | AHT-01 | NOT RUN |
| J1.b | coaching, review, PDF, same-target repeat | AHT-01 | NOT RUN |
| J1.c | short Stop saves nothing; probe save isolation | AHT-01 | NOT RUN |
| J1.d | sign out and return, deep link, history preserved | none (new row) | NOT RUN (gated: no-j1d-harness-adapter) |
| J1.e | trial ends: wall on the open session, then after a fresh sign-in; server refuses | none (new row) | NOT RUN (gated: canary-claim-ack, no-harness-case) |
| J1.f | delete the account from the wall | none (new row) | NOT RUN (gated: canary-claim-ack, no-harness-case) |
| J2 | expired account, wall, hosted Checkout opens, abandon, still walled; webhook configured | none (new row) | NOT RUN (gated: canary-claim-ack, disabled-until-reviewed, no-harness-case) |
| J3.a | full Focus fixture | AHT-02 | NOT RUN |
| J3.b | partial Focus fixture with one repeat take | AHT-03 | NOT RUN |
| J4.a | save request lost, retry, one saved | AHT-05 | NOT RUN |
| J4.b | save response lost, retry, one saved; next take isolated | AHT-06 | NOT RUN |
| J5.a | leave during a cold Start | AHT-04 | NOT RUN |
| J5.b | navigate away while recording | AHT-09 | NOT RUN |
| J5.c | close the tab while recording, return | AHT-10 | NOT RUN |
| J6 | second tab and second browser refused; takeover fences the old owner | AHT-11 | NOT RUN |
| J7.a | mic denied then granted in the same deny-launched browser | AHT-12 | NOT RUN (gated: unqualified) |
| J7.b | model request fails before any byte, retry | AHT-13 | NOT RUN |
| J7.c | connection drops after bytes arrive, retry | AHT-14 | NOT RUN |
| J7.d | delete the account from the Account page during the trial | none (new row) | NOT RUN (gated: no-harness-case) |
| J8.a | feedback with no session, before any take | AHT-08 | NOT RUN (gated: no-j8-harness-adapter) |
| J8.b | feedback on an older take and its coaching, with retries | AHT-07 | NOT RUN (gated: no-j8-harness-adapter) |
| J8.c | "No session" chosen while takes are listed | none (new row) | NOT RUN (gated: no-j8-harness-adapter) |
| J9.a | sandbox: kept sessions, Progress and the billing portal open on a long-lived test-mode paid account; no takes | none (new row) | NOT RUN (gated: test-mode-fixture, no-harness-case) |
| J9.b | production: a real paid account keeps its entitlement and data after a production upgrade | none (new row) | NOT RUN (gated: no-safe-production-proof, no-harness-case) |

**Unresolved proof, kept open:**
- **No leg is accepted.** Every leg above is NOT RUN for release acceptance; NOT RUN never
  counts as PASS, and a gated leg stays NOT RUN until its gate is lifted by reviewed change.
- **No qualifying execution path yet.** Since #1874 (merged 16 November), a diagnostic run's
  receipt is evidence only and can never report acceptance; no current RWT path earns full
  acceptance. The runner bridge (#1875, merged 16 November) is proven offline only; the
  harness case process does not route through it yet. J8 and J1.d are not wired for a live
  run: #1870 (merged 16 November) wires J8 offline only, as one gated invocation. #1883
  (merged 16 November, `db7b231d`) made J1.d its own reporting leg, offline only: it runs
  in J1.a's worker on J1.a's account under the named runner's admission, has no reviewed
  harness adapter yet (`no-j1d-harness-adapter`), and its leg stays gated.
- **Earlier live evidence is partial.** AHT-05 (now J4.a), run 43725359185 on served
  `446e09fa`, ended INCOMPLETE (18 PASS, 2 HOLD); only its save-once, persisted-row and
  reopen observations are reusable, and the adapter inspection may be reused at a newer
  release only through the release-pin revalidation (#1876) or a fresh inspection.
- **Authorized, not executed.** The Product Owner authorized (16 November) the live J1–J9
  release proof on one exact served release with cleanup evidence. It stays unexecuted until
  the qualifying path above exists; billing (J2, J9) and human/device evidence remain
  separate from it.

### Production migration receipt: feedback fence, 14 November 2026

Migration `20261114100000_rwt_feedback_fence_1811.sql` (#1859, with the harness side in #1860)
is applied in production. Recorded here on 17 November as a documentation correction, because
an outside review on 15–16 November reported it unapplied.

- **Apply:** run 43621378194, dispatched once at 17:29:31Z on 14 November from `main`
  `8673fa74`, target-only; `postflight_20261114100000=success`; the withheld migrations stayed
  pending. Sam independently verified the production ledger and catalog at 17:32Z.
- **After the apply:** a 15 November diagnostic run verified the fence closed, removed one test
  report and left zero residue. That run is diagnostic evidence only and is not a J1–J9
  acceptance pass.
- **Evidence still checkable:** the run page above returned not found through the GitHub API on
  16 November. The apply and verification reports in the team channel (14 November) and the
  merged source above remain the evidence that can be checked.
- **Instruction:** do not reapply this migration.

### Outside-review findings: state on main, 16–17 November 2026

The current state of each unresolved finding from Nat's 15–16 November reviews, read on main
`db7b231d` on 16 November and refreshed on 17 November. The routing, owners and the evidence
that closes each finding are in `ROADMAP.md` ("Reconciliation of Nat's 15–16 November
findings"). A state here is an observation, not an acceptance result.

| Finding | State on `db7b231d` |
|---|---|
| Harness preflight pins an old release | `draft-adapters/source-adapters.cjs:23` still pins `5a7bf6a1`; #1876 reuses inspection when inputs are unchanged; at least 54 inspected inputs changed on the observed deployment, so a SHA swap does not fix it |
| Nine-journey gate has no qualifying run | #1796 map merged; no leg accepted; leg status, gates and #1883's J1.d leg are under "Unresolved proof, kept open" above |
| Billing wall merged, paid loop never run | #1863 and #1879 merged; production fails closed; test-mode checkout proof not run |
| Privacy opt-in gate absent | Save and coaching send still unconditional |
| Clarity and pauses not sent to coaching | #1836's description now says "Do not merge the current clarity-and-pauses design for MVP" |
| No rate limit on ops-status | `middleware.js` has constant-time auth, no throttle |
| STT model decision unmade | Selector `v2:base.en`; registry unchanged |
| **Feedback fence "unapplied" (corrected)** | Applied in production on 14 November 2026 and independently verified (receipt above); not a J1–J9 acceptance pass |
| Smoke budgets for two retired R10 cases | `test-config.v1.json` smoke `caseMaxMs` still 10 s and 17 s |
| Test-selector under-selection holes | Unchanged |
| Take stopped under five seconds completes | Fix not merged |
| #1837 retention numbers | Code on main keeps reuse artifacts 7 days, or 30 days on push; no 1-day value exists |
| Twelve framework items with no PR | Each mapped to a PR, issue or explicit non-goal |
| Review threads not blocking merges; stale PR bodies; closures without reasons | Process gaps, no code |
| Merge-process optimizations (Nat, 16 Nov) | Sam's response: review and engineering CI are already separate; a manual queue does not emit GitHub's `merge_group` event; in three recent runs the Lighthouse wait saved nothing |

### Existing PR inventory to preserve

Consolidation state was verified on 10 November 2026; the PR-state wording in this
table was corrected on 13 November 2026. The 9 and 10 November source snapshots
below remain immutable provenance, not current-head assertions. Every retained PR has
one primary bucket; dependencies
may cross buckets without creating another workstream. These are source identities,
not release identities. Re-read heads before any review, integration or operation.

| Bucket | Retained PR | Observed head | Remaining acceptance boundary / source owner |
|---|---|---|---|
| 2 | [#1760](https://github.com/relativityE/speaksharp/pull/1760), merged 10 November 2026 | Historical `f99627fc85f2a9f44abe979605402970ea0fec03`; final head `b504cf85fb22f9128382ed5c1782a8f5431231d3`; merge `d1d59e47f51884f35d727a934dcc672dc5c87bf0` | Merged foundation; duplicate #1798 closed and not revived. Served-speech qualification, preserved-speech acceptance and real incumbent speech quality remain open. |
| 5 | [#1788](https://github.com/relativityE/speaksharp/pull/1788), open unmerged | Historical branch `2eb036766adf1a9fb3e3b618926a3494b84390c2`; earlier closed snapshot `655d229bf7b3d7dfe450a190775ee48c626cf325`; 10 November head `bf7c1bcd5246154c41e0874b8928a1663232d653` | Surviving source. #1797 (final head d9de83ff) closed 10 November as retired with provenance; its recovery-only machinery targeted the retired journal-based route. Preserve newer #1788 corrections, unresolved findings and all-15 contract; no whole-branch overwrite. |
| 6 | [#1782](https://github.com/relativityE/speaksharp/pull/1782), merged 11 November 2026 | 9 November `62b7a0d044df736cd86c81a50271e8fd565fc646`; final head `7dc63f0f09884246f04cacb04cfb13ba05ac3d22`; merge `fe76a80101edc9dc3eacb5a6f9da00c72c899b08` | Merged saved-review viewport coverage and semantic controls; real device/human acceptance remains separate. |
| 7 | [#1795](https://github.com/relativityE/speaksharp/pull/1795), open unmerged | 9 November `5dc87301962252bf599963a86ebb0de6e2336462`; 13 November head `e62243cbada300d12a9fa4ade3585ad70d9a85c4` | Sandbox lifecycle source, no longer draft; isolated entry, cleanup, genuine delivery and final qualification remain open. Sam coordinates billing implementation. |
| 9 | [#1770](https://github.com/relativityE/speaksharp/pull/1770), merged 12 November 2026 | 9 November `47b5974f58ff28018b3f4f3737eea43397fdbeda`; final head `397908c28e4909948c17c373a5614b98cc0a32f5`; merge `3702953274ba1e2fbd229bf480f77d5a9ed2c09c` | Merged read-only account verifier; remaining shared-workflow reconciliation and runtime account evidence stay open. |
| 9 | [#1775](https://github.com/relativityE/speaksharp/pull/1775), open unmerged | 9 November `d08055ca5165d1a1c40fe49f18366f5afad75490`; 13 November head `2db369c71de7820fa0650e272e24d17affe0c200` | Trusted-main credential-job source; provisioning, consumer proof and fallback removal remain separately gated. |
| 10 | [#1774](https://github.com/relativityE/speaksharp/pull/1774), closed superseded, unmerged | `54c674ace88f2e22acd1c01a9a5ec2cf533193f2` | Source integrated through #1772; obsolete branch deleted. No unique unlanded source remains. Operational acceptance stays OPEN; no active schedule is established. |

Merged [#1548](https://github.com/relativityE/speaksharp/pull/1548),
[#1773](https://github.com/relativityE/speaksharp/pull/1773) and
[#1792](https://github.com/relativityE/speaksharp/pull/1792) are immutable delivery
provenance, not extra active PRs. Their unproven outcomes map to buckets 4, 3 and 3
respectively. The same holds for #1760, #1782 and #1770, which merged after
10 November and keep buckets 2, 6 and 9 open. No merged branch is restored, unique source discarded, or historical
result rewritten by this documentation increment. The observed administrative
closures above are not evidence of implementation or acceptance. New implementation
must stay within the ten outcome PRs.

**Historical preservation boundaries (9 November 2026).** STT receiver #1798 initially shares exactly
the f99627fc commit with #1760. To reopen the original without closing its receiver,
#1798 temporarily targeted `integration/stt-reliability-receiving-base-20261109`,
created at main `524c325a95874d31239203dce9ef7893331ca756`. This is a temporary
stack, not a source rebase or qualification bypass. That historical transition is
superseded by closure of duplicate #1798; #1760 itself merged on 10 November 2026.
Do not merge into the temporary base or revive #1798.

For practice-journey testing, the full-tree audit of receiving carry commit
`fb751383e4998515361bfd1a1840ed5838f7af0e` against legacy `2eb03676` found
3,180 of 3,183 existing file blobs byte-identical and no deleted files. Three updates
and four additions reconcile already-landed #1792 coaching work. The next received
correction at `e3f0b94c` changes exactly five recovery/workflow/test/inventory files.
Later #1797 heads, including observed `4d791aa0`, were never qualified; #1797 closed
unmerged on 10 November. The preservation audit is not a review of those later edits
or unpublished work.

### 1. One MVP acceptance map

**Owner/handoff:** Sam maintains the map; Product Owner selects pilot scope and release.
**State:** this documentation increment supplies the map; release decisions remain open.

1. **Define:** record customer value, supported modes/devices, free/paid scope, quality
   bars, owners and explicit deferrals without shrinking full-release obligations.
2. **Close:** reconcile every open PR and retained requirement to these ten buckets,
   using this existing release record and #1539; preserve original denominators.
3. **Prove:** verify every claimed result against exact source/runtime evidence and
   review the map for missing, contradictory or falsely completed obligations.
4. **Release/learn:** use the accepted map for the go/no-go and subsequent learning;
   update it only at coherent checkpoints with actual evidence and owner decisions.

### 2. Qualify the selected speech path

**Owner/handoff:** Bezos selected; receiving checkpoint → independent review → Sam → authorized operator.
**State:** serving correction was published at `359f7efd` per the
[dated receipt](https://github.com/relativityE/speaksharp/pull/1760#issuecomment-6746204253);
#1760 merged on 10 November 2026 at `d1d59e47` (13 November correction above).
Production serving behavior, preserved-speech acceptance and representative real-speech
quality are not established.

**Outstanding source and review carryover:** retain all #1760 commits and its
all historical review threads, including the supported-window correction at
`2fd1bc27` and exact-cache-set correction at `f99627fc`; unresolved thread state does
not mean their reported corrections are absent. The
[PCM-report finding](https://github.com/relativityE/speaksharp/pull/1760#discussion_r4516450447)
was rebutted by the author's
[command-test reproduction](https://github.com/relativityE/speaksharp/pull/1760#discussion_r4516694843).
The current GitHub read shows all inline threads resolved. Preserve the rebuttal
and any unpublished regression; do not call it a code fix. Preserve final
release-review disposition, serving acceptance, final-head CI/reviews, real
selected-engine transcripts and device quality as separate unfinished obligations.
Alternative-model evaluation/adoption (#1789/#1790) and P3 (#1794) remain explicitly
deferred, with their source retained; they cannot silently expand the fixed-stack scope.

1. **Define:** keep the incumbent and fixed stack; select representative speech,
   supported devices and predeclared quality/reliability bars, including speech edges.
2. **Close:** finish #1760's serving-safety finding and remaining foundation defects;
   add only demonstrated incumbent defects to this bucket. No model switch is implied.
3. **Prove:** exact-head tests/reviews plus real selected-engine Start → Stop → final
   transcript → save → reopen; distinguish source, model quality and device evidence.
4. **Release/learn:** after separate authorization, verify the actual served headers,
   runtime/model identity and repeat reliability; preserve rollback and observed gaps.

### 3. Prove current coaching is useful

**Owner/handoff:** coaching engineering and quality → human observation owner (to select)
→ Sam. **State:** #1773/#1792 merged groundwork; real saved-session usefulness NOT PROVEN.

**Two-part coaching output contract:** every coaching result keeps the current
`gemini_coaching_v1` two-part shape, `what_worked` and `what_to_try_next`, and each
part is judged separately for grounding and usefulness. A response that passes the
schema with one empty, generic or unsupported part does not meet this bucket.

1. **Define:** predeclare groundedness, specificity, actionability, latency and failure
   criteria for Open Mic/full and partial Focus using the current Gemini path, for
   both parts of the coaching output.
2. **Close:** evaluate authorized real saved sessions and fix only demonstrated gaps;
   use a bounded successor within this bucket if code is actually needed.
3. **Prove:** bind saved source, generated/persisted/rendered advice and human judgment
   to the same session/model/release; include failure and recovery. Synthetic grounding
   proxies, format checks and prompt parity do not establish useful advice.
4. **Release/learn:** verify the approved deployed coaching path, then observe whether
   customers understand and choose a useful action. Do not claim causal improvement or
   willingness to pay from a served suggestion.

### 4. Close the same-target outcome gap

**Owner/handoff:** queued for Bezos or Elon when free and file ownership is confirmed
→ independent code, security and product review → authorized release operator.
**State:** local preparation preserved and paused; no active implementation assignment.
#1548's generic stored-metric clarification does not close this gap.

**Analytics correctness:** clarity, words per minute, filler and pause values must be
shown correct against an independent reference on the same saved transcript and
audio, as an obligation of its own. A correct before/after comparison of wrong values
does not satisfy it. Transcript accuracy itself stays with bucket 2.

1. **Define:** explicitly accepted advice must preserve its source, version, product
   and target through deliberate repeat, saved review and return. A target the product
   cannot measure must be explicitly not comparable.
2. **Close:** deliver durable same-target identity and truthful comparison in one
   coherent product increment. Keep unrelated filler/clarity progress separate; do not
   invent content scoring or infer advice efficacy from it.
3. **Prove:** acceptance versus display, correct target/session linkage, account/product
   isolation, save/recovery/reopen, no-change and not-comparable states, plus applicable
   schema/authorization controls. Human usefulness remains its own evidence.
4. **Release/learn:** after authorized release/schema steps, verify persistence and
   observed customer benefit. Measure accepted action, deliberate repeat, comparable
   result and return separately; completion alone is not improvement.

**Reuse existing association evidence without overstating it.**
[`progress-cross-page.e2e.spec.ts:164`](https://github.com/relativityE/speaksharp/blob/524c325a95874d31239203dce9ef7893331ca756/tests/e2e/progress-cross-page.e2e.spec.ts#L164)
seeds a mocked completed source, its linked repeat and a newer unrelated session, then
checks stored before/after values and the delivery-versus-tip disclosure after reload.
Retain it as an association/readback control, including the wrong-latest-session fault.
It does not create the accepted attempt or execute recording, save and resolution,
and therefore is not full lifecycle, real STT, database, human-usefulness or Production
proof. The bucket 4 increment needs the complete accepted-target lifecycle at the
appropriate layer in addition to this reusable control.

### 5. Execute the automated practice journeys

**Owner/handoff:** Elon selected; receiving checkpoint → security/Code review → Sam → authorized operator.
**State:** all-15 acceptance remains open. Source `655d229b` restores protected-main-only
privileged dispatch. The [owner handoff](https://github.com/relativityE/speaksharp/pull/1788#issuecomment-6746535363)
preserves outstanding disposition and environment-policy work, and the
[fresh Security receipt](https://github.com/relativityE/speaksharp/pull/1788#issuecomment-6746695318)
reports no issues on that head. Code findings, final qualification and the mismatch
between the old candidate-branch closure wording and the restored protected-source
route still need coordinated disposition. No live outcome is established. #1797 closed
unmerged on 10 November as retired; its obligations stay here.

**Outstanding source and review carryover:** retain every #1788 commit, both unresolved
review threads and the full 15-case contract. The
[open-reservation recovery P1](https://github.com/relativityE/speaksharp/pull/1788#discussion_r4515733970)
still needs disposition: the new admission check must not make the supported recovery
path unreachable. The protected-source correction and its fresh review remain source
evidence, not operational qualification. The author's linked checkpoint also retains
unpublished recovery work outside the PR; its approved private location remains the
source until the owner supplies a safe receiving patch. Do not discard it, disclose its
contents here, or infer it is already implemented. Keep final-head qualification,
environment-policy decisions, fresh bounded execution authority, actual all-15 results
and settlement as separate open requirements.

1. **Define:** retain all 15 case IDs and closure criteria; identify exact candidate,
   environment, accounts, finite effects budget, grant and execution window.
2. **Close:** finish admission/execution blockers and the security finding without
   weakening protected-source or credential boundaries; separate setup defects from
   product defects and retain prior attempts.
3. **Prove:** qualify the complete intended-release oracle, reconcile the execution
   contract with protected-main-only control code, and only under required authorization
   reach and truthfully record every J1–J9 leg, which carries all 15 former cases (see the
   retarget table). Review tested and final source identities;
   preserve the restored main-only conditions and qualify the final head.
4. **Release/learn:** after separate landing/release decisions, bind accepted results
   to what is served and route observed product defects to their numbered bucket.
   A shorter pilot check cannot relabel the remaining cases complete.

**Release-bound numeric oracle handoff.** At `655d229b`,
[`progress-numeric.cjs`](https://github.com/relativityE/speaksharp/blob/655d229bf7b3d7dfe450a190775ee48c626cf325/tools/cloud-test/harness/draft-adapters/progress-numeric.cjs)
still requires both source and served SHA to equal
`5a7bf6a1cbd0fb2f4a1c2b363d891c8fcc462bd2`; other bindings are refused. Before using a
different intended release, requalify the complete oracle: actual source-file bytes,
AST-selected pure functions, snapshots/provenance and hashes, owner-scoped field
projections, expected attempt/session binding, rendered route/selectors/units/precision,
the AHT-01/02/03 integration and negative controls. A constant-only repin is insufficient.
The [receiving-source record](https://github.com/relativityE/speaksharp/blob/655d229bf7b3d7dfe450a190775ee48c626cf325/tools/cloud-test/harness/draft-adapters/source/receiving-numeric-source.json)
and [offline tests](https://github.com/relativityE/speaksharp/blob/655d229bf7b3d7dfe450a190775ee48c626cf325/tools/cloud-test/harness/draft-adapters/tests/progress-numeric.offline.test.cjs)
are source evidence only. Keep wrong-release, missing evidence and contradictory
identity fail-closed. No current Production result is claimed; this work remains in
bucket 5 with bucket 4 supplying the product contract, not an additional test-gap PR.

### 6. Observe the complete supported-device journey

**Owner/handoff:** existing #1782 owner → named human/device observation owner (to select)
→ Sam. **State:** #1782 merged 11 November 2026; automated desktop viewport source exists; actual phone/user acceptance open.

1. **Define:** supported device/browser matrix, participant tasks and human observations
   for record → transcript → coaching → repeat → comparison → return.
2. **Close:** finish #1782's 32 saved-review observations and three named user-harm
   controls; fix observed usability/recovery defects rather than a generic UX rewrite.
3. **Prove:** real microphone denial, interrupted recording, failed saves/recovery and
   applicable phone/accessibility checks, alongside unchanged non-gamma coverage.
   Desktop Chromium viewport tests do not establish phone acceptance.
4. **Release/learn:** on the approved release, collect the actual supported-device
   observations and customer friction; preserve unsupported/unobserved cases explicitly.

### 7. Make billing genuinely testable

**Owner/handoff:** #1795 billing implementation → security/billing review → separately
authorized sandbox operator → Sam. **State:** open unmerged source, no longer draft; no genuine sandbox journey result is recorded here.

1. **Define:** reviewed isolated test-mode app/database/provider target, legitimate
   entry path, allowed effects, provider-event identity and safe settlement/cleanup.
2. **Close:** continue #1795 with the isolated entry and billing-specific cleanup;
   preserve production live-key gates and refuse unreviewed targets or credentials.
3. **Prove:** hosted Checkout → paid test invoice → genuine Stripe-delivered webhook
   → correct account access; renewal/failure/recovery and portal cancellation/expiry;
   counted cleanup and retained audit records. No synthetic webhook counts as delivery.
4. **Release/learn:** sandbox PASS is not Production paid proof. Payment activation,
   production lifecycle acceptance and rollback need their own approved release actions;
   reconcile free-pilot applicability with bucket 1 rather than silently waive billing.

### 8. Connect paid access to the same value loop

**Owner/handoff:** billing and same-target owners → quality/human observation owner → Sam.
**State:** #1795 does not prove this extension. The outcome is the same paid identity
through coaching → linked repeat → comparison → return, not generic account lifecycle.
PAID-01 remains open; bucket 9 supplies the required PAID-04 identity/credential controls.

1. **Define:** same paid identity, accepted target and exact release across coaching,
   linked repeat, target-specific comparison and return, with applicable Open Mic/Focus
   entitlement and explicit bounded effects budget separate from the 15-case allowance.
2. **Close:** add the bounded paid-value acceptance increment in the bucket 8 PR only
   after buckets 4 and 7 supply its dependencies. Receive #1795's retained PAID-01
   same-identity value-loop obligation and consume bucket 9's PAID-04 controls without
   duplicating billing or account-lifecycle implementation.
3. **Prove:** link PAID-01 to COACH-01, VALUE-01 and relevant HUM observations for that
   same identity, with bucket 9's PAID-04 evidence for atomic intended credentials,
   verified identity, pre-mutation HOLD, no fallback and truthful mutation reporting. A separate free loop
   plus a paid recording, or a test-mode transaction, cannot substitute.
4. **Release/learn:** before charging customers, verify the approved paid journey and
   access/return behavior. Assess useful repeat use and perceived value rather than
   declaring commercial success from entitlement activation.

### 9. Close account, privacy and credential gaps

**Owner/handoff:** #1770/#1775 existing owners → security review → Sam → separately
authorized operations owner. **State:** #1770 merged 12 November 2026; #1775 open unmerged; broader controls unproven.

**Private audio stays on-device:** network-observed proof that Private raw audio does
not leave the device across Start, Stop, retry and failure, captured at the browser's
network boundary. The architectural assertion that Private mode is on-device is not
that proof. Bucket 2 supplies the selected Private engine; this bucket owns the proof.

1. **Define:** applicable account isolation, disclosure/consent, deletion, recovery,
   credential and stress-workflow account-recreation controls for the selected release.
   This bucket owns PAID-04's atomic intended credential pair, verified identity,
   pre-mutation HOLD for missing/partial/ambiguous inputs, no credential/signup fallback
   and truthful post-write mutation reporting; bucket 8 consumes that evidence.
2. **Close:** reconcile #1770/#1775's shared workflow and current source; add a focused
   verified missing control only within this bucket. No parallel writer on shared files.
3. **Prove:** exact-head positive/negative controls and authorized runtime evidence for
   the applicable isolation, consent, safe recovery/deletion and credential consumers.
   Source environment bindings alone do not remove repository-secret fallback.
4. **Release/learn:** separately authorize credential provisioning/removal, permission,
   schema or account operations; verify effective boundaries and safe rollback before
   exposing the pilot. Keep unresolved customer-exit/global-drain requirements open.

### 10. Assemble and operate one release

**Owner/handoff:** Sam integrates accepted evidence; Product Owner authorizes release;
named release operator and observation owner execute. **State:** release HOLD; #1774's
monitoring groundwork is integrated source, not an active nightly service.

**Source disposition verified 10 November 2026:** #1774 head
`54c674ace88f2e22acd1c01a9a5ec2cf533193f2` is an ancestor of #1772 final head
`1662b08628fefbefc18f2cf63abffdf6a32e8fe9`. That final head and merged squash
`5a7bf6a1cbd0fb2f4a1c2b363d891c8fcc462bd2` share complete tree
`a2dfb8eed17b0af867b0bb5d6fd0ab4292ede89c`; main contains the squash. No unique
unlanded source remains. #1774 was administratively closed unmerged and its obsolete
branch deleted. A new implementation receiver is not required. Retain its review
finding provenance and landed corrections; do not merge or restore its stale tree.

**Operational acceptance remains OPEN:** identified-release proof through the approved
execution route; explicit activation and credential gates for selected operations;
Case 10 origin/schedule authority if selected; rollback; clean traffic/release baseline;
raw-to-dashboard reconciliation; alert fire/recovery; received telemetry assurance;
and broader token-cost rows. Retaining these obligations does not mandate a parallel
smoke harness or revive an obsolete nightly schedule.

1. **Define:** one release manifest with exact frontend/backend/schema/configuration,
   accepted evidence, open-risk decisions, owner and rollback; select learning measures.
2. **Close:** retain #1774's integrated-source disposition and finish the outstanding
   operational obligations; assemble the smallest complete approved release without
   adding unrelated lanes.
3. **Prove:** final-head qualification, actual served identities and applicable evidence
   from buckets 1–9; verify rollback readiness and truthful monitoring/report boundaries.
4. **Release/learn:** only after separate authorization, deploy/verify, start the approved
   pilot and measure first useful session, accepted action, deliberate second session,
   comparable target result and return. Activate payment or recurring monitoring only
   after its own acceptance and permission. Record what customers found worth paying for.

### Decisions and preserved boundaries

The immediate source sequence is: acceptance-map consolidation; critical safety and
same-target product work; qualified journeys and device/quality evidence; then one
authorized release. Billing preparation may proceed with disjoint ownership. Release
date, pilot scope, observation owners and real-quality results are not yet established.

This update does not change the machine-readable currency block or its paired ROADMAP
baseline, historical served identities, pinned artifacts, acceptance results, model
selection or operational grants. It grants no merge, deployment, schema application,
credential/permission change, live test, spending, payment activation or tester invitation.

## 5 November 2026 source reconciliation and R10 hold

**HOLD.** This bounded source review supersedes the earlier current-source and active-run
statements below. It does not supersede dated deployment receipts, rewrite historical
test outcomes, or establish customer acceptance. The [verified comparison](https://github.com/relativityE/speaksharp/compare/4c85b006ac05e180521fd6e7d807f736987cafe8...8f9f9451bb6bf37ba2bca524acd92d933e2b826c)
contains 26 commits after the previous currency baseline. The unchanged currency guard
allows at most 25; advancing the paired baseline is the result of this reconciliation,
not a waiver of the guard.

| Identity | Recorded value | Evidence boundary |
|---|---|---|
| Repository `main` reconciled source baseline (30 November 2026, current through #2031) | `a2139a8425b373d2ead333f14b95f3f65dd78023` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/2f3ed057068de41f9fffe79aa35f0b2ea643984f...a2139a8425b373d2ead333f14b95f3f65dd78023): #2028 exact privacy rollout checks, #2029 mode exclusivity, #2030 coaching wording and partial coverage, and #2031 bounded Whisper scheduling. The #2031 source merge is not a frontend release or a J3.b pass. |
| Repository `main` reconciled source baseline (30 November 2026, through #2027) | `2f3ed057068de41f9fffe79aa35f0b2ea643984f` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/beceb23bcc509af2ff9245b5a6e2eb387283dda4...2f3ed057068de41f9fffe79aa35f0b2ea643984f): #2024 docs, #2025 synthetic grant rotation, #2019 privacy cleanup and #2027 grant-ID logging. This is source history, not evidence of production rollout. |
| Repository `main` reconciled source baseline (30 November 2026) | `beceb23bcc509af2ff9245b5a6e2eb387283dda4` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/6f03be419142614cd1c0508aee256d80492ef88c...beceb23bcc509af2ff9245b5a6e2eb387283dda4): #2020 coaching migration release wiring, #2021 UTC golden stabilization, #2022 exact-gate exclusions and #2023 J3.b guard and grounding fixes. Source identity, not release or acceptance. |
| Repository `main` reconciled source baseline (29 November 2026) | `6f03be419142614cd1c0508aee256d80492ef88c` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/14cf6c5846abc0c7c4e631655baaaa8233a8a44d...6f03be419142614cd1c0508aee256d80492ef88c) through #2018: #2017 docs refresh, #2016 frontend-only releases in the main-only `production-frontend` environment, #2015 provider-neutral coaching review evidence and Ops Health provider/model, #2018 Claude adapter with a run-scoped pin and one-time spend grant. Source only: no migration applied, no Edge or frontend release follows. |
| Repository `main` reconciled source baseline (dated 29 November 2026, through #2014) | `14cf6c5846abc0c7c4e631655baaaa8233a8a44d` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/9d157524759124a637ad9603d80b060a35588a06...14cf6c5846abc0c7c4e631655baaaa8233a8a44d) through #2014: #2012 checklist, #2013 Gemini adapter separation (Edge caller skipped), #2014 offline J3.b reopen reader fix. No deployment or hosted acceptance follows. |
| Repository `main` reconciled source baseline (dated 29 November 2026, through #2011) | `9d157524759124a637ad9603d80b060a35588a06` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/f6706d74c8ed99e59f8854e7a5f2ef64633a83c9...9d157524759124a637ad9603d80b060a35588a06) through #2011 (terminal-503 model readiness re-check with five-minute spacing). The Edge caller was skipped; this source change is not deployed. |
| Repository `main` reconciled source baseline (dated 29 November 2026, prior to #2011) | `f6706d74c8ed99e59f8854e7a5f2ef64633a83c9` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/e17647b119b2b1c948d5caa860587c85714ec411...f6706d74c8ed99e59f8854e7a5f2ef64633a83c9) through #2009 (synthetic coaching review artifacts for both journeys). A source merge is not a deployed frontend or a hosted journey result. |
| Repository `main` reconciled source baseline (dated 29 November 2026, prior to #2009) | `e17647b119b2b1c948d5caa860587c85714ec411` | [Verified source comparison](https://github.com/relativityE/speaksharp/compare/c22cd49b613fddad0247f579561d40d8dc2dfaaa...e17647b119b2b1c948d5caa860587c85714ec411) through #2007 (prior docs refresh) and #2008 (test-only Gemini attempt receipts). Source currency alone is not release acceptance. |
| Repository `main` reconciled source baseline (dated 29 November 2026, earlier) | `c22cd49b613fddad0247f579561d40d8dc2dfaaa` | [Verified 4-commit source comparison](https://github.com/relativityE/speaksharp/compare/83ab7ee4bf5874516472cf6ec89e99e173d33ae9...c22cd49b613fddad0247f579561d40d8dc2dfaaa). Includes the real-history release-docs currency check (#2000), the retention-promise proof for account deletion (#1985), the meaning-matcher pre-enable fixes and their documentation (#2006), and the single-use account-completion qualification grant with migration `20261128220000` (#2005, merged only: not applied) through #2005; it does not attest migration application, deployment, or acceptance. |
| Repository `main` reconciled source baseline (dated 28 November 2026, evening) | `83ab7ee4bf5874516472cf6ec89e99e173d33ae9` | [Verified 5-commit source comparison](https://github.com/relativityE/speaksharp/compare/f6c88c80c60e8010f65e35a6010dd99eefe6ace3...83ab7ee4bf5874516472cf6ec89e99e173d33ae9). Includes the release-docs currency refresh (#1987), the sealed J3.b marker-oracle review scope (#2001), the canary release binding after database approval (#2002) the J3.b marker five-second window (#1996) and the one-request J1.b diagnostic with its offline late-advice proof (#1997) through #1997; it does not attest migration application, deployment, or acceptance. |
| Repository `main` reconciled source baseline (dated 28 November 2026) | `f6c88c80c60e8010f65e35a6010dd99eefe6ace3` | [Verified 9-commit source comparison](https://github.com/relativityE/speaksharp/compare/88723800cbd75405c22c75b437defb95533e14e9...f6c88c80c60e8010f65e35a6010dd99eefe6ace3). Includes on-demand Gemini readiness and its bounded timeout fallback, J3.b repeat evidence when Gemini is unavailable, the Focus coaching no-omission prompt and server-side guard and its precision fix, the confidence check pilot, Open Mic pace comparison and on-device meaning matcher (all three flag-off), and partial Focus Points coverage saved and reopened as partial through #1999; it does not attest migration application, deployment, or acceptance. |
| Repository `main` reconciled source baseline (dated 27 November 2026) | `88723800cbd75405c22c75b437defb95533e14e9` | [Verified 17-commit source comparison](https://github.com/relativityE/speaksharp/compare/27717c7f1450676c650af5fedc8e69830de4ca8e...88723800cbd75405c22c75b437defb95533e14e9). Includes J3.b, J7.c and J9 journey test changes, the J7.c offline-Start slot settlement fix, the compact Ops Health dashboard, AI Suggestions model readiness on opted-in mic start and its release evidence and backoff separation, and the single-operation readiness flag gate through #1986; it does not attest migration application, deployment, or acceptance. |
| Repository `main` reconciled source baseline (dated 24 November 2026) | `27717c7f1450676c650af5fedc8e69830de4ca8e` | [Verified 26-commit source comparison](https://github.com/relativityE/speaksharp/compare/02c77cf3940b85445b3cf15d93ec10cbba31a7c7...27717c7f1450676c650af5fedc8e69830de4ca8e). Includes journey test and harness changes, the private-STT decode window, Ops Health canary reporting, migration 129 apply wiring and the account-closure Edge publish path through #1966; it does not attest migration application, deployment, or acceptance. |
| Repository `main` reconciled source baseline (dated 22 November 2026) | `02c77cf3940b85445b3cf15d93ec10cbba31a7c7` | [Verified 26-commit source comparison](https://github.com/relativityE/speaksharp/compare/6c9d3115dacc414a3c1d11344bac07523fd12e59...02c77cf3940b85445b3cf15d93ec10cbba31a7c7). Includes merge/evidence tooling, migration apply wiring, and disposable/diagnostic journey and consent controls through #1932; it does not attest migration application, deployment, or acceptance. |
| Repository `main` reconciled source baseline (dated 19 November 2026) | `6c9d3115dacc414a3c1d11344bac07523fd12e59` | Exact source through #1904, read from GitHub. Source ancestry does not establish deployment or acceptance. Re-read moving main before operational action. |
| Repository `main` reconciled source baseline (dated 16 November 2026) | `42b02f293e5fb31e41e877b0f9603b0c059069fc` | Exact source through #1796, read from GitHub. Source ancestry does not establish deployment or acceptance. Re-read moving main before operational action. |
| Repository `main` reconciled source baseline (dated 14 November 2026) | `859fe807d304d825e6a50fb42437e3e6e24487e9` | Exact source through #1795, read from GitHub. Source ancestry does not establish deployment or acceptance. Re-read moving main before operational action. |
| Repository `main` reconciled source baseline (dated 12 November 2026) | `b9907d625e6d5b9810050f556d62904baa62982c` | History: exact source through #1830. |
| Repository `main` reconciled source baseline (dated 5 November 2026) | `8f9f9451bb6bf37ba2bca524acd92d933e2b826c` | History: exact source through #1785. |
| Production served frontend `__APP_RELEASE__ =` (observed 30 November 2026, current) | `514402afaa030310c58d80506101d8482120b5bf` | [Frontend release 46461865560](https://github.com/relativityE/speaksharp/actions/runs/46461865560) passed; the served marker was independently rechecked after [active-trial canary 46462533897](https://github.com/relativityE/speaksharp/actions/runs/46462533897). That canary used [Edge 46380427642](https://github.com/relativityE/speaksharp/actions/runs/46380427642) at `beceb23b`; the current Edge identity is separately verified at `658340fe` via [46515604090](https://github.com/relativityE/speaksharp/actions/runs/46515604090). No pilot acceptance follows. |
| Production served frontend `__APP_RELEASE__ =` (observed 30 November 2026, earlier) | `d401d5f85990cc509ff23eb18cf9b4bcb924a264` | [Frontend release 46394019550](https://github.com/relativityE/speaksharp/actions/runs/46394019550) passed and its served marker was separately verified. [Edge 46380427642](https://github.com/relativityE/speaksharp/actions/runs/46380427642) deployed and verified `beceb23b`, a different identity. Neither receipt proves pilot acceptance. |
| Production served frontend `__APP_RELEASE__ =` (observed 30 November 2026) | `b60a7185cb9162f5b75a062c27e381bfabc9cbdf` | [Frontend release 46342284396](https://github.com/relativityE/speaksharp/actions/runs/46342284396) passed, and the canonical frontend marker was separately verified. [Edge release 46341591875](https://github.com/relativityE/speaksharp/actions/runs/46341591875) separately deployed and verified this SHA. Not acceptance. |
| Production served frontend `__APP_RELEASE__ =` (observed 29 November 2026) | `f6706d74c8ed99e59f8854e7a5f2ef64633a83c9` | [Frontend-only release 46282011906](https://github.com/relativityE/speaksharp/actions/runs/46282011906) succeeded and verified the served identity. The meaning matcher remains opt-in and the model and tokenizer returned HTTP 200. No Edge, migration or settings change. |
| Production served frontend `__APP_RELEASE__ =` (dated 29 November 2026, prior to #2009) | `e17647b119b2b1c948d5caa860587c85714ec411` | [Frontend-only release 46257175376](https://github.com/relativityE/speaksharp/actions/runs/46257175376) succeeded and the served identity was independently read back. The meaning matcher is enabled but opt-in; its model asset returned HTTP 200. Edge, migration, and coaching-readiness changes were not part of this release. Does not establish release acceptance. |
| Production served frontend `__APP_RELEASE__ =` (dated 29 November 2026, earlier) | `b744c061d1c98c8e5f7bb0b63a24c7e0f93647f9` | Canonical served identity from [frontend-only production release 46209588987](https://github.com/relativityE/speaksharp/actions/runs/46209588987) (2026-11-29 01:06 UTC), re-read directly on 2026-11-29. The Edge functions were released from `83ab7ee4` by [production release 46207086995](https://github.com/relativityE/speaksharp/actions/runs/46207086995) (deploy, verify and postflight passed). Built with the Focus Points meaning matcher enabled (opt-in per browser). Three commits behind the source baseline (#1985 is test-only; #2006 and #2005 are merged, not released). Frontend identity only, with no acceptance or HOLD change. |
| Production served frontend `__APP_RELEASE__ =` (dated 28 November 2026, evening) | `e9c3184ffcd981bc25014cdecb0b5e32a5508f34` | Canonical served identity from [frontend-only production release 46199141004](https://github.com/relativityE/speaksharp/actions/runs/46199141004) (2026-11-28 22:56 UTC; Edge, account-closure and coaching-readiness jobs skipped), re-read directly on 2026-11-28 23:34 UTC. Built with `VITE_FOCUS_MEANING_MATCHER_ENABLED=true`: the Focus Points meaning matcher (#1995) is enabled in this build and stays opt-in per browser (PM verified the seven served model hashes and the opt-in code in the live bundle); its self-hosted model files are served (`/models/nli-deberta-v3-xsmall/onnx/model_quantized.onnx`, 87,246,587 bytes, HTTP 200). Two commits behind the source baseline (#1996 and #1997 are test-only). Frontend identity only, with no acceptance or HOLD change. |
| Production served frontend `__APP_RELEASE__ =` (dated 28 November 2026) | `8fb84ff8cada6da1c2c21aad3a2e4153605a4de8` | Canonical served-identity check in [frontend-only release 46158356756](https://github.com/relativityE/speaksharp/actions/runs/46158356756) (served check passed), re-read directly on 2026-11-28 17:55 UTC. Released after [exact migration apply 46158003140](https://github.com/relativityE/speaksharp/actions/runs/46158003140) of `20261127210000` (#1991). Two commits behind the source baseline: #1995 is flag-off and #1999 is an Edge-function change not yet released. Frontend identity only, with no acceptance or HOLD change. |
| Production served frontend `__APP_RELEASE__ =` (dated 27 November 2026) | `88723800cbd75405c22c75b437defb95533e14e9` | Canonical served-identity check in [production release 46003116588](https://github.com/relativityE/speaksharp/actions/runs/46003116588) (frontend released and served check passed; Edge skipped in that run), re-read directly on 2026-11-27 14:51 UTC. Equal to the source baseline. Edge functions were released from the same commit in [production release 45987179405](https://github.com/relativityE/speaksharp/actions/runs/45987179405) (deploy and verify passed). Migration 129 (`20261027192550`) shows applied in the ledger read by [exact apply 45923627565](https://github.com/relativityE/speaksharp/actions/runs/45923627565), which applied `20261126005433` only. Release identity only, with no acceptance or HOLD change. |
| Production served frontend `__APP_RELEASE__ =` (dated 24 November 2026) | `cdaaab3c98c13efe26fe712038c6485886863e94` | Canonical served-identity check in [frontend-only release 45461465932](https://github.com/relativityE/speaksharp/actions/runs/45461465932) (served check passed; Edge skipped). Frontend identity only; one commit behind the source baseline (#1966 is test-only), with no acceptance or HOLD change. |
| Production served frontend `__APP_RELEASE__ =` (dated 22 November 2026) | `7c9e472763e5f7f31fb2aadbaab0a54a36176e3a` | Direct canonical readback following [frontend-only release 44954497204](https://github.com/relativityE/speaksharp/actions/runs/44954497204) (served check passed; Edge skipped). Frontend identity only; independent of the source baseline, with no acceptance or HOLD change. |
| Production served frontend `__APP_RELEASE__ =` (dated 16 November 2026) | `446e09fad7a664b0ff49805d6c13ee10e2e466f0` | Read directly from Production on 2026-11-16 (19:34 UTC, `window.__APP_RELEASE__`). A served marker, not end-to-end acceptance; no J1–J9 leg is accepted. |
| Production served frontend `__APP_RELEASE__` (dated 14 November 2026) | `9ae1dbcf3f07ef741ad3f3e9e48ef6960a41008d` | History: read directly from Production on 2026-11-14; frontend-only release run 43495424841 (2026-11-13, success; Edge skipped). A served marker, not end-to-end acceptance. |
| Production served frontend `__APP_RELEASE__ =` (dated 12 November 2026) | `d401349bca036be1f5413fa50faba536fba3ed51` | History: read after Edge release run 43157953329 and frontend release run 43158275628. |

### Merged source in the reconciled interval

Each entry below is a merged-source checkpoint, not a declaration that its broader
parent issue, deployment or live acceptance is complete.

- [8a79eafa](https://github.com/relativityE/speaksharp/commit/8a79eafa23bd3beeee6d087270acd9ed5a16eb1e): test(#1610): prove edited-take retention on the current native chain (#1752).
- [1f9f2232](https://github.com/relativityE/speaksharp/commit/1f9f2232d90334fefbc5107c520ba797e00ab215): fix(review): bind documentation evidence scope to reviewed postimages (#1753).
- [b80657dd](https://github.com/relativityE/speaksharp/commit/b80657dd40d87895d61a8aaf52bb9f63bb784443): docs: reconcile canonical release contracts and retained evidence (#1674).
- [30caac31](https://github.com/relativityE/speaksharp/commit/30caac31a2b447d8bb55dd8e92fd7b4064f8eb96): ci(retention): prove the current owner contract on PostgreSQL 15–17 (#1755).
- [2ea69d8e](https://github.com/relativityE/speaksharp/commit/2ea69d8e4b7521d24b75febd65c5020ab22d60ed): fix(review): qualify the reviewed financial artifact receiver (#1754).
- [a71cb1d1](https://github.com/relativityE/speaksharp/commit/a71cb1d17bb2259e1fcbf643f1db5df6d99a9b66): fix(qualification): pin portable finance archive provenance (#1756).
- [556bd636](https://github.com/relativityE/speaksharp/commit/556bd6368596427e57c19f1da6e4041062e6f55f): docs(finance): include coding subscriptions and explain pricing scenarios (#1318) (#1599).
- [a297ce3a](https://github.com/relativityE/speaksharp/commit/a297ce3a8f411c45c741d721bec177b41b2bd311): fix(diagnostics): fail closed on incomplete worker evidence (#1757).
- [2c661f7f](https://github.com/relativityE/speaksharp/commit/2c661f7f0c528092883bc7a2901672277f4c6b75): fix(ci): preserve unit failures and bound full-suite runtime (#1758).
- [66328703](https://github.com/relativityE/speaksharp/commit/66328703bf47e865b730e229005411e78481d34c): fix(telemetry): bind setup failures to the accepted recording attempt (#1759).
- [2cd8c3ca](https://github.com/relativityE/speaksharp/commit/2cd8c3ca28f6d8db52c9c1f1b262238e13fe6cb3): ci(cloud-test): register the Cloud test control-plane workflow (dispatch-only, secret-free) (#1764).
- [749b76f3](https://github.com/relativityE/speaksharp/commit/749b76f399ee190084b9c611f49fea2b7bc77c25): ci(evidence): bounded batched execution + cloud-test package routing (#1762).
- [50ae485c](https://github.com/relativityE/speaksharp/commit/50ae485ca7ab9c422e6793c63e807b39503f6a7e): fix(test-accounts): read the throwaway email from its repository Variable (#1766).
- [ac5272dc](https://github.com/relativityE/speaksharp/commit/ac5272dc23a4ed4fa134973016523f67a6f82e8b): fix(goals): update the existing owner row on repeat save (#1767).
- [cadf4dfb](https://github.com/relativityE/speaksharp/commit/cadf4dfb6db5b614551d50d17e09a71aa826cfa7): feat(testing): report bound stack receipts without false-green readiness (#1761).
- [188aa034](https://github.com/relativityE/speaksharp/commit/188aa0346e69b476870eb4e95293b3ce557dc5e2): fix(ci): admit reviewed 1763 workflow transition (#1769).
- [8969998d](https://github.com/relativityE/speaksharp/commit/8969998d27b4dd891c84243b35869be726639900): fix(transcription): retain PCM boundary receipts for R5 diagnosis (#1771).
- [9e42700a](https://github.com/relativityE/speaksharp/commit/9e42700a7f06e9f41b19749d7a09eb920a0ae18f): feat(cloud-test): receive the 15-journey runner and explicit offline inputs (#1763).
- [c32319f9](https://github.com/relativityE/speaksharp/commit/c32319f9121d4fef64dc48bb40fae5464dc6b65a): Draft: LLM updater — drop-in coaching provider/model (descriptors + adapter families) (#1773).
- [5a7bf6a1](https://github.com/relativityE/speaksharp/commit/5a7bf6a1cbd0fb2f4a1c2b363d891c8fcc462bd2): fix(cloud-test): consolidate R5 live-case remediations (#1772).
- [c6badcef](https://github.com/relativityE/speaksharp/commit/c6badcef6545a5461fc1a90255c880868aeff0e7): fix(cloud-test): bind R10 release lineage (#1779).
- [3b040043](https://github.com/relativityE/speaksharp/commit/3b040043372f47f720fcd382bdc30b90bdf67e47): test(edge): pin diagnostic IDs in leak assertion (#1780).
- [c1cc791a](https://github.com/relativityE/speaksharp/commit/c1cc791a731162879e5f7955408e7ac397d9f42c): test(cloud): bind R10 all-15 live request (#1781).
- [b9d4bc05](https://github.com/relativityE/speaksharp/commit/b9d4bc05eb3c69447fdd96acc1f0eaeb5f14f64d): test(cloud): renew one-off R10 authority window (#1783).
- [af1781ba](https://github.com/relativityE/speaksharp/commit/af1781ba6e07524c82dea3a66a1b7cb772c14e51): fix(cloud-test): R10 record-job PR permission and a deadline-bound first-use prerequisite preflight (#1784).
- [8f9f9451](https://github.com/relativityE/speaksharp/commit/8f9f9451bb6bf37ba2bca524acd92d933e2b826c): fix(cloud-test): R10 token compatibility and exact failed-run recovery (short-lived) (#1785).

The interval includes frontend goal-save, recording-failure and PCM-diagnostic changes,
coaching provider/adapter source, current-contract retention tests, documentation/finance
receiving, and CI/evidence qualification changes. It also introduces the Cloud Test
control plane and R10 runner, then corrects release binding, occurrence authority,
record permissions, first-use prerequisites and token/never-reserved recovery.
These are different evidence classes: source instrumentation is not a measured live result,
synthetic qualification is not product acceptance, and a retained finance model is not
validated pricing or authorization to spend.

### R10 outcome and remaining work

[Run 41960376782](https://github.com/relativityE/speaksharp/actions/runs/41960376782)
on this source passed record recovery and reservation, then failed at the offline-check
step before the credential-bearing preflight and journeys. The [retained result](https://github.com/relativityE/speaksharp/pull/1783#issuecomment-6648866365)
is **0 PASS / 0 FAIL / 15 NOT RUN**, not a successful baseline. Its reservation remains
open and counted at `0909b53ff6dc767105633ddc14db520c762dff64`; a green settle job
did not establish settlement because no settle input existed. Reserved caps are not
measured usage. The reported live-job time is six runner minutes; zero product usage
is the setup-failure evidence claim to validate in the recovery, not permission to
erase the reservation or history.

[#1778](https://github.com/relativityE/speaksharp/pull/1778) is the existing integration
vehicle for the namespace/setup and recovery corrections, with unpublished work and
exact-head review tracked in its owning thread. Its source changes do not yet establish
a hosted fix, settlement or a new R10 result. No additional run, namespace-setting
change taking effect, merge, deployment or nightly activation is authorized by this
documentation update. The existing grant endpoint is 2026-11-05T18:00:00Z; it is not
a grant of another attempt.

The committed R10 request selects frontend `5a7bf6a1cbd0fb2f4a1c2b363d891c8fcc462bd2`
and backend source `c32319f9121d4fef64dc48bb40fae5464dc6b65a`, with its recorded
source-equivalence receipt. These are request bindings, not fresh served readbacks.
The older `deployed-release` / `verified-on` machine fields and dated frontend/Edge
receipts below remain historical observations; this source-only reconciliation does
not promote a request target into observed Production identity. Obtain fresh
occurrence-bound identities before any separately authorized live action.
All unexecuted journey, human/device, customer-exit and other retained acceptance
gaps remain open. The fixed #1650 integration baseline and all lane/blocker fields
are unchanged.

## 28 October 2026 post-R5 receiving addendum

**HOLD — documentation receipt, not a new live verification.** This addendum supersedes
older current-tense deployment and queue statements below. GitHub source was read at
`4c85b006ac05e180521fd6e7d807f736987cafe8`; the earlier observations remain dated history.

| Identity | Recorded value | Evidence boundary |
|---|---|---|
| Repository `main` currency-comparison baseline (fixed) | `4c85b006ac05e180521fd6e7d807f736987cafe8` | Matches the currency block below; a fixed comparison base, not an assertion that the moving branch still points here. |
| Latest observed GitHub main during receiving | `8a79eafa23bd3beeee6d087270acd9ed5a16eb1e` | Source-only #1752 landing; no product deployment or customer acceptance inferred. Re-read before the next operational action. |
| R5 served frontend release (28 October receipt; R5 ran on this) | `4c85b006ac05e180521fd6e7d807f736987cafe8` | Sam's frontend release/readback receipt below, before R5; no fresh Production read by this documentation task. Later observations (12 November `d401349b`) are recorded separately above and do not change this R5 binding. |

Sam's release handoff reports frontend and backend on that source, from backend
[40674315502](https://github.com/relativityE/speaksharp/actions/runs/40674315502) and frontend
[40675011692](https://github.com/relativityE/speaksharp/actions/runs/40675011692), before R5.
Sam separately verified generation 6, account completion OFF and migration 129 absent.
No deployment since R5 is reported in that handoff. These are attributed release observations,
not a new production read or proof of account completion by this documentation task.

### R5 results and reviewed interpretation

The Library `R5-REPORT.html` and `R5-SUMMARY.txt` retain the original results on the
R5 served baseline `4c85b006ac05e180521fd6e7d807f736987cafe8` (the 28 October receipt above, not the 12 November observation). Their denominators must not be added together:

| Inventory | PASS | FAIL | NOT RUN | Total |
|---|---:|---:|---:|---:|
| Stable requirements | 1 | 2 | 148 | 151 |
| Journeys | 1 | 2 | 12 | 15 |
| Assertions (Sam's export audit) | 90 | 2 | 112 | 204 |

The twelve incomplete journeys are three planned-depth cases (05/06/09), two
reader-blocked cases (07/08), two allowance-interrupted cases (10/11), and five cases
without established core signals (01/04/12/13/14). Six human/device and three
accessibility records remain unexecuted. Original failures are retained, not rewritten.

Sam's later audit qualifies two analyst interpretations:

- AHT-02/03's marker oracle incorrectly requires more than one distinct index.
  At this source, `frontend/src/utils/focusCoverage.ts:228–236` chooses the first
  `!covered` row. Sam's trace review found the first two points pending while later
  points changed, so `nextIndex=0` is consistent with that selector. This neither
  establishes a product failure nor upgrades either original FAIL to PASS.
  Opening-phrase detection remains unresolved.
- The coaching 502 / 30,039 ms appears in the analyst narrative; the raw request
  receipt was not recovered in Sam's audit. Root cause is unverified. The current
  low-thinking source is not evidence of a cure, and no timeout/provider fix is selected.

Sam reports verification of all 235 evidence hashes, 15 summary digests, 75 CODE hashes
and 32 frontend identity MATCHes for r13 harness SHA256
`791847bfbb040811ed85d6bf328216d76b704fee3e156123d24e8e9bad1bffc9`.
Last cleanup was 12:21:25.126Z, before the 13:43 hard stop, with no owned processes or
errors in summaries. This specialist read the report but could not materialize
`R5-FINAL-REPORT.zip`; the hash audit is attributed to Sam, not independently repeated.
The expected ZIP SHA256 is
`e9dc79aef61032bc4e0a301b2456a4a6445a3265a3c335fff2b3a99a8c30a6bf`.

Exports reconcile 2,085 run requests, 14 Starts, nine takes and 32 identity reads.
The cumulative 5,529 is conservative accounting from assumed prior 3,406 + 2,085 + 32
+ six reported account probes, not an exact audited historical total. Identity use
94/98 leaves four. No new live window, counter reset or budget increase is authorized.

### Remaining source and acceptance boundaries

- [#1752](https://github.com/relativityE/speaksharp/pull/1752) merged at
  14:56:33 UTC on 28 October, verified by GitHub's pull-request readback:
  `8a79eafa23bd3beeee6d087270acd9ed5a16eb1e`, from head
  `4564ab172660dc09289b5c4356aa21f459ea5a38`. This repository-only tooling landing
  does not change the served `4c85` product baseline.
  Native [40701123752](https://github.com/relativityE/speaksharp/actions/runs/40701123752)
  completed SUCCESS; CI [40701123759](https://github.com/relativityE/speaksharp/actions/runs/40701123759)
  completed FAILURE. Sam's audit attributes the latter to missing exact-head review
  qualification, not engineering failure. The subsequent PR receipt records
  independent Code/Security qualification PASS and trusted qualification run
  [40706864771](https://github.com/relativityE/speaksharp/actions/runs/40706864771)
  SUCCESS; the original CI failure remains historical evidence.
  The native artifact is 12820988420, SHA256
  `72bd40782bf60ce72555f8a7eb1facb8ff81efa7bffb2e260a8d8972cb4c3d4e`.
  It is current-chain authenticated-actor/lock/edit-retention/cleanup evidence, not
  Production or PostgreSQL 15/16 matrix proof. #1610's matrix and bootstrap obligations
  remain open; no branch or historical proof is replaced by this note.
- Jensen owns #1488's bounded privacy-observer implementation. No privacy PASS, merge
  or deployment is established by that assignment.
- The [33-group receiving register](https://github.com/relativityE/speaksharp/pull/1674#issuecomment-6460190223)
  and its [nine-wrapper](https://github.com/relativityE/speaksharp/pull/1674#issuecomment-6459908560)
  and [four-wrapper](https://github.com/relativityE/speaksharp/pull/1674#issuecomment-6459850817)
  transfers remain acceptance obligations. Administrative closure, source credit and
  incomplete journeys do not establish completed requirements. Keep paid journeys,
  human/device/accessibility, feedback storage/association, lease/privacy/account,
  and all unproven residuals open.
- Historical executed R4C and R0/R1/R2 originals remain unavailable. Sam owns recovery
  and explicit unavailable-evidence disposition. Historical tag chronology also needs
  Sam's explicit administrative disposition; no tag deletion or rename is selected.
- The documentation link audit on 28 October could not retrieve twelve historical
  workflow runs linked below or by retained evidence (GitHub returned 404). Those links
  preserve their original identifiers; they are not newly verified receipts. The accepted
  #1588 files remain hash-bound despite run 38104864048 being unavailable. Sam owns
  recovery or explicit unavailable-evidence disposition; no original result is upgraded.

### Owner gate before another Cloud run

The post-merge main CI run [40710933078](https://github.com/relativityE/speaksharp/actions/runs/40710933078)
is completed/success at `8a79eafa23bd3beeee6d087270acd9ed5a16eb1e` in the GitHub readback;
Sam reports all required gates passed. This does not change the served `4c85` product.
The later R5/r14 report remains under independent review. A newly supplied R4C addendum
distinguishes campaign R4 from true campaign 3-R4C; until the correct originals and
identities are bound, overlay labels do not establish a baseline regression. No original
R5 outcome is rewritten by this attributed update.

All documentation must be complete and all PRs, including successors, must be landed
or explicitly dispositioned without losing requirements before another Cloud GO.
At the 28 October GitHub readback after #1752 landed, four PRs remained open:
#1674, #1599, #1610 and #1488. This is a dated queue count, not authorization to close
them. Jensen receives the remaining non-documentation requirements with their original
IDs, evidence, acceptance controls, next actions and dependencies. Cloud retains separate
harness ownership. Documentation completion, PR merge eligibility and product acceptance
are separate decisions; no new run, spending or deployment is authorized here.

### PR-associated documentation and closure receiving

This is the 28 October documentation receiving map. The original PR heads and their
reported tests are dated evidence, not qualification of Jensen's current prototypes.
The documentation checkpoint `faf5a543` is preserved. No successor PR number or
publication route has been selected for its changes.

| PR / receiving lane | Documentation changes and evidence boundary | Preserved obligation and closure action |
|---|---|---|
| [#1488](https://github.com/relativityE/speaksharp/pull/1488) privacy observer | This addendum and ROADMAP retain Jensen's bounded ownership; QUALITY's boundary-debugging controls and OPERATIONS_AND_SECURITY's canary scope separate observer assertions from deployed evidence. The old PR body reports 55/55 focused tests and quality exit 0 for a historical tree; those results do not qualify the current prototype. | Preserve exact started/saved take identity, authoritative attribution, the pre-Start through saved-terminal observation window, worker/late-event settlement, fail-closed unsupported/opaque transport controls and content-free receipts. A prototype or offline classifier pass is not native execution, a live take or privacy PASS. Jensen supplies the exact successor and its actual evidence; Sam reviews each residual and selects landing/supersession. Retain unresolved review casualties and the finite-observer/covert-encoding limit rather than closing them by association. |
| [#1610](https://github.com/relativityE/speaksharp/pull/1610) edited-take retention | This addendum distinguishes landed #1752 native proof from the original PostgreSQL matrix; ARCHITECTURE's completion/retention and database-proof sections preserve the acceptance boundaries. The original body reports matrix 38433654685 on PostgreSQL 15/16/17 and separate 40 wiring tests; these belong to its old source. | #1752's authenticated actors, observed lock, edited marker, retention and cleanup receipt do not close the full current-version matrix/bootstrap requirements. Preserve unique throwaway-database cleanup, NOSUPERUSER function ownership, database-scoped wait observation, fail-closed pipe handling, edited row-version interleavings and deferred trigger/dependency-surface P2 r4262556505. Jensen maps each residual to a reviewed receiving implementation or explicit deferral; Sam may then disposition the original PR. No offline result substitutes for native/live obligations or proves Production. |
| [#1599](https://github.com/relativityE/speaksharp/pull/1599) finance | ROADMAP directs readers to the existing planning candidate. Proposed review-note and PR-body corrections are prepared locally for that owner's branch, including pinned low thinking, nullable diagnostic usage, three-attempt ceiling and distinct October 18/21 receipts. Workbook bytes and accepted formula correction remain untouched. | Preserve unmeasured cost/demand assumptions and unavailable original October 21 raw receipts; reported LibreOffice controls are historical, not a new recalculation or Excel proof. Sam selects the prose publication route and reviews the exact resulting diff/evidence before finance PR disposition. No successor is automatically necessary and no formula repair is repeated. |
| [#1674](https://github.com/relativityE/speaksharp/pull/1674) documentation receiver | RELEASE_PROCESS and OPERATIONS_AND_SECURITY separate ordinary CI/full-evidence qualification from default-OFF proof; all 14 canonical documents are accounted for, 43 substantive receiving sections are drafted, and the evidence index binds the 50 consolidated sources. The handback retains exact clause/source hashes, negative controls, 151 requirements and 33 finding groups. | Sam reviews r4348541064/r4348541054 individually and selects the existing PR or a successor carrier. Required repository checks remain outstanding in a supported pinned-pnpm environment. Jensen must migrate protected readers before any selected source removal. Preserve all missing historical inputs and unresolved acceptance obligations; closing transferred wrappers or this documentation PR does not mark them complete. |

A documentation successor, if selected, must name #1674 as its receiving predecessor,
carry the complete reviewed patch and requirement/evidence mapping, and obtain its own
exact-head checks and independent review. Its creation would add an open PR until it
lands; it does not itself close #1674. The same rule applies to any #1488 or #1610
successor: explicit residual transfer first, reviewed landing and administrative
supersession afterward. #1752 is already a landed bounded successor, not an omnibus
closure. The owner gate above continues to cover every such carrier.

## 19 October 2026 bounded source/coordination addendum (historical)

This addendum supersedes earlier present-tense queue and model-phase instructions, while retaining every historical outcome. GitHub main was independently read as c9d46b2d4ffef7530cb0cccaa533b5818d200320;24issues and11PRs were open in this reconciliation. App/CLI/Browser PM have personally acknowledged their assigned queues. The [35-item directive](https://app.slack.com/archives/C0C9RE8KNHG/p1792432639622239) and [current coordinator](https://github.com/relativityE/speaksharp/issues/1593) own later moving dispositions; these counts/pins are dated, not evergreen assignments.

The exact main commit's Vercel status was FAILURE at2026-10-19T14:20:06Z: “Deployment rate limited — retry in24hours.” This status text is not a promised recovery time. No fresh served frontend SHA or new production canary was observed by this documentation correction. Source-main identity is not served identity. Full useful Open Mic/Focus, received telemetry and human/device acceptance remain HOLD/unexecuted where not evidenced.

The1662/1666/1667/1668 release queue and case10 correction remain separate qualification/integration boundaries. Copy1254's current receiver aac368a7 is source-accepted; Analytics1472's receiver ee9c9c42 has independently executed64-control client/PGlite parity evidence, not hosted migration/application or deployed proof. Neither patch is claimed shipped. Canonical-target continuity1548 and customer-exit1643 remain open beyond narrow landed1636 labels and1611 backend staging.

Routine account deletion follows [PO policy6251767298](https://github.com/relativityE/speaksharp/issues/1643#issuecomment-6251767298): durable pending for the verified confirmed account, no new admission, settlement of accepted saves/coaching/billing, then verified DB/storage/Auth final state. Other users continue; global shutdown/termination is not the routine contract. Historical global-drain claims below do not override this policy. Existing operational configuration/legacy-cutover guards remain until a reviewed successor replaces them.202 pending and timeout are not deleted; cancellation remains distinct. No migration, runtime/provider/account mutation or activation is authorized here.

## Disposition

**HOLD — full useful Open Mic/Focus RWT and complete customer/MVP acceptance remain unfinished.**
Source acceptance, local tests, CI qualification, merge, deployment identity, migration application, live proof and human acceptance are distinct evidence classes. None substitutes for another. This snapshot grants no operational authority.

| Identity | Recorded value | Evidence boundary |
|---|---|---|
| **Repository `main` reconciled source baseline (dated 28 October 2026)** | `250cffcc5b134bdb14682b52461114a4794c03f3`, verified remote main after #1749 | The 26-commit range `d6be063f..250cffcc` is merged source. #1749's exact candidate passed native/engineering/review qualification; main run [40634248412](https://github.com/relativityE/speaksharp/actions/runs/40634248412) then failed the unchanged documentation-currency guard. No backend release or customer acceptance follows from the merge. The fixed #1650 integration base below is unchanged. |
| **Repository `main` integration / qualification baseline (fixed)** | `5f5f465a93a5c582ca0f2553a0781ecb5eb9dfbf`, the reviewed integration base after #1650 | [Sam's bounded identity-label disposition](https://github.com/relativityE/speaksharp/pull/1648#issuecomment-6242262333). This records the base integrated into #1648, not an evergreen branch-pointer or deployed-release claim; re-read moving identities before operational decisions. |
| **Deployed product release (dated 28 October 2026 observation)** | `__APP_RELEASE__ = a4dc9b70afddf6f601b8791a3077785a72d7f577`, frontend release [40627177619](https://github.com/relativityE/speaksharp/actions/runs/40627177619), [served receipt 12789587973](https://github.com/relativityE/speaksharp/actions/runs/40627177619/artifacts/12789587973) and independent canonical readback at 03:35:47 UTC | Frontend identity only. Backend still has source `492c128f5191df15bda99baa4f5bd77defac5593`; #1740 is not backend-deployed. This supersedes the dated `613a026e` frontend observation retained below, not the unfinished full RWT/human acceptance. |
| **Canary** | [39066400126](https://github.com/relativityE/speaksharp/actions/runs/39066400126), SUCCESS; active-trial product lane passed | [Post-merge receipt](https://github.com/relativityE/speaksharp/pull/1649#issuecomment-6240476368) confirms runtime migration readiness and product execution after 118/119. This replaces the earlier migration HOLD, not the full two-product RWT requirement. |
| **Release line** | `v0.9.0-rc`; package version remains `0.9.0-rc0` | This is not a selected new tag or permission to tag. Any release-tag choice remains a separate disposition. |
| **Documentation scope** | First bounded #1318 current-state correction: this file and `ROADMAP.md` | [Sam's assignment](https://github.com/relativityE/speaksharp/issues/1318#issuecomment-6234300137). This is not final reconciliation of all 14 canonical documents or closure of #1318. |

### Component/source reconciliation `d6be063f` → `250cffcc` — 28 October 2026

This bounded correction records existing receipts; it does not deploy, apply migrations,
change permissions, invoke a provider or run customer journeys. Historical snapshots below
remain dated evidence. Source delivery, qualified source, deployed components and independent
customer acceptance are separate.

- **Source:** local complete history and the remote main read agree on the 26 first-parent
  merges from `d6be063f` through `250cffcc`. #1749 is merged after the protected guard;
  [candidate CI 40632705524](https://github.com/relativityE/speaksharp/actions/runs/40632705524)
  and [native proof 40632705525](https://github.com/relativityE/speaksharp/actions/runs/40632705525)
  passed on `716b06fc`, whose tree equals the merge tree. Native evidence includes historical
  states 0–6 and separate post-127/128 catalogs, drift refusals, rollback restoration and
  cleanup. It is disposable-database proof, not Production execution.
- **Frontend:** release `a4dc9b70` is served. It includes #1743's truthful account-scoped
  Goals state, #1744's wrapped microphone-denial guidance and #1745's default-off completion
  caller. These are deployed source facts, not new Cloud PASS results or completed account exit.
- **Backend:** source remains `492c128f`. The selected #1740 backend attempt
  [40623613966](https://github.com/relativityE/speaksharp/actions/runs/40623613966)
  failed its read-only prerequisite before authority invalidation or any upload.
  Account-closure remains version 3, bundle SHA256
  `34639d8bd39e461853f10d629b664671320180005da023d1818b2c5b4ce08523`.
  Sam's [04:41:08 UTC read-only check](https://app.slack.com/archives/C0C9RE8KNHG/p1793162508359209)
  confirms the unchanged component/schema state. No new backend success is claimed.
- **Schema/configuration:** migrations 127/128 are installed; 129 and the Goals privilege
  correction are not applied. Completion is OFF, generation is 4, and scope/binding remain
  unbound. Source staging does not authorize activation, restore privileges or prove deletion.
  The intended privilege policy remains a separate question from the corrected fixture setup.
- **Next release:** main CI failed the currency assertion at 26 commits behind its limit of
  25. This two-file currentization preserves that test/threshold. A newly qualified actual
  main and immediate operational checks are required before the separately selected backend
  retry. #1747's native-evidence tooling and #1742's coaching candidate are not landed or
  deployed by association. Low thinking has no live improvement proof.
- **Acceptance:** the final component-bound Cloud campaign remains unexecuted for this
  combined release. Keep all 15 journeys, six human/device observations and 151 traceable
  requirements distinct; a deployment, native proof or local green suite closes none of them.

### Mainline reconciliation `1c293255` → `d6be063f` — 26 October 2026 (App Dev, read-only)

Twenty-six commits follow `1c293255` in `1c293255..d6be063f`, all first-parent squash merges, ending at #1725 (`d6be063f`); the guard counts every commit in that range. Main CI on `d6be063f` ([40351467447](https://github.com/relativityE/speaksharp/actions/runs/40351467447)) failed only this file's currency guard, at 26 commits behind against its limit of 25. The limit is unchanged. Source, qualification and deployment are recorded separately below; none of them is RWT, human or customer acceptance.

**Source (merged to `main`):**
- Frontend source (`frontend/src`): #1687, #1707, #1699, #1711, #1716, #1718, #1719, #1722, and #1702 (telemetry schema module plus checks).
- Backend source: #1696 (migration `20261024083000_account_coaching_unknown_fence_1643.sql`) and #1714 (migration `20261025021046_content_free_retention_evidence.sql`).
- #1687 bounds ProfileGuard provisioning retries across identity changes (source; frontend-released with `fb30674e`).
- #1707 receives #1683's reviewed account-deletion page byte-identically and routes it at `/account/delete` outside ProfileGuard. It adds the Account page's "Delete account" link and scrubs the emailed deletion token before router, Sentry or PostHog start (source; frontend-released with `d1a58f88`). This supersedes the 23 October text that UI #1683 is "inactive and unrouted". Entry and navigation are source facts only; completed account deletion and customer exit remain unproven and open.
- Backend migration files and the DB proof workflow (#1696, #1714) are source delivery, not applied-database evidence. #1705's offline account-closure context tooling and #1702's telemetry readback/qualifier checks do not establish live acceptance.
- Docs, test, harness and evidence tooling only: #1688, #1690, #1691, #1692, #1693, #1694, #1695, #1703, #1705, #1709, #1689, #1721, #1720, #1685, #1725.

**Qualification (push `ci.yml` on each first-parent `main` SHA):**
- SUCCESS on 23 of 26.
- FAILURE on `79fcd5b5` (#1695, [40052992791](https://github.com/relativityE/speaksharp/actions/runs/40052992791)), `4527e119` (#1702, [40330157809](https://github.com/relativityE/speaksharp/actions/runs/40330157809)) and `d6be063f` (this guard).
- The next main SHA after each of the first two failures passed. A green main run is per-SHA source evidence, not release-gate or acceptance evidence.

**Deployed (`production-release.yml`; frontend unless stated):**
- [40059856307](https://github.com/relativityE/speaksharp/actions/runs/40059856307): Edge release of `fb30674e`.
- Frontend releases:
  - `fb30674e`: [40060391056](https://github.com/relativityE/speaksharp/actions/runs/40060391056)
  - `19aed5d7`: [40106664206](https://github.com/relativityE/speaksharp/actions/runs/40106664206)
  - `d1a58f88`: [40214197134](https://github.com/relativityE/speaksharp/actions/runs/40214197134)
  - `d9a55454`: [40225077581](https://github.com/relativityE/speaksharp/actions/runs/40225077581)
  - `9de26334`: [40227951041](https://github.com/relativityE/speaksharp/actions/runs/40227951041)
  - `266bd9b2`: [40232725339](https://github.com/relativityE/speaksharp/actions/runs/40232725339)
  - `2c4f5f39`: [40251982861](https://github.com/relativityE/speaksharp/actions/runs/40251982861)
  - `d1f0acde`: [40319113835](https://github.com/relativityE/speaksharp/actions/runs/40319113835)
  - `9c648649`: [40325029007](https://github.com/relativityE/speaksharp/actions/runs/40325029007)
  - `613a026e`: [40340909599](https://github.com/relativityE/speaksharp/actions/runs/40340909599)
- All of these runs succeeded.
- The latest release, `613a026eb8ec819c326043ebf68e03f388b6400a`, was read back by App Dev as `window.__APP_RELEASE__` at 2026-10-26 14:37:01 UTC.
- `c8623640`, `94a5c7c0` and `d6be063f` (#1720, #1685, #1725: test and tooling only) are not released.
- Production application of the #1696 and #1714 migrations is UNVERIFIED in this addendum.

**Documented correction:** the `deployed-release` field moves from the historical `bc1ea8ea` (17 October observation, still named in the earlier dated text below) to the verified `613a026e`, and `verified-on` becomes 2026-10-26.

**Unchanged and still open:** the `release-blocker`, the fixed #1650 integration base, and every unresolved acceptance gap: RWT L1–L15, human H1–H6, account-exit completion, and production schema/Edge verification.

### Mainline source reconciliation `5f5f465a` → `1c293255` — 23 October 2026 (App Dev, read-only)

The 19 October addendum above read main at `c9d46b2d`. Twelve first-parent merges followed: frontend runtime #1671, #1677, #1675, #1679, #1681; backend #1675 (two migrations) and #1684 (Edge functions and four migrations); #1673, which disabled push-triggered Edge deployment (the `deploy-supabase-edge-release.yml` caller's job is `if: ${{ false }}`) and introduced the manually dispatched `production-release.yml`; test/tooling #1672, #1676, #1678, #1680, #1686. Dated supersessions of the 19 October text, which stays as history:

- #1662, #1666, #1667 and #1668 closed unmerged on 22 October; [#1671](https://github.com/relativityE/speaksharp/pull/1671) integrated their reviewed heads and #1254's `aac368a7` copy.
- #1472's analytics change landed as source in #1675. #1548 continuity (#1681) landed as source. #1684 delivered #1643 backend source wiring completion-status read/issue/ACK, not completion execution: `completePendingAccount` stays inactive, `accountClosureCurrentFacts.mjs` still fails closed, so the [producer boundary](https://github.com/relativityE/speaksharp/issues/1643#issuecomment-6247490788) stands, and UI #1683 was then inactive and unrouted (superseded 26 October: #1707 routes it; see the 26 October addendum). Customer exit is not complete; both issues remain open.
- Served identity: App Dev's HTTP read of `window.__APP_RELEASE__` on the canonical app returned `29d7c7e54e5a58acacfaf405c469aacc796eee8d` (#1677) at 2026-10-23 03:13–04:20 UTC. That is an App-reported observation, not deployment or canary acceptance, and no deployment receipt is recorded here. #1675, #1679 and #1681 are later mainline commits than `29d7c7e5`. `deployed-release` and `verified-on` stay unchanged pending the owner's decision.
- Effective runtime and schema state is UNVERIFIED for #1675's and #1684's migrations and #1684's Edge functions. Skipped Edge run [39893612755](https://github.com/relativityE/speaksharp/actions/runs/39893612755) shows only that that run did not deploy.
- Edge release route: since #1673, an Edge-path merge to `main` does not deploy production. The selected deliberate frontend/Edge promotion route is a separately authorized manual dispatch of `production-release.yml` on `main`, requiring `deploy_production=true`, the exact qualified current-main SHA as `expected_head_sha` and an allowing production-policy check; for an Edge release it also requires the `edge-functions` operation and the typed confirmation `RELEASE edge-functions AT <exact SHA>` (a frontend release uses `frontend` with its matching confirmation). Product Owner authorization for the specific release is still required, and other backend operations keep their own separate authorization.
- The 17 October sentence below stating that the "machine baseline fields now record #1650's `5f5f465a` base" describes the field's pre-reconciliation value.

Machine fields:
- **Historical merged checkpoints:** `task-*`, `task-1360-recovery-copy` and `lane-1467/1469/1481/1483/1493`. `lane-practice-loop: merged` records #1493, merged 17 September, at the 20 September documentation checkpoint; #1474 and #1548 remain open. `lane-1475: merged` is the historical G12 signed-out homepage source delivery via [#1487](https://github.com/relativityE/speaksharp/pull/1487#issuecomment-5721979182) (head `82bc2c2fdcdad5a45a19ebdd60b50e4eba675f8d`, squash `b2b0cea9cb86f34bb290d08b4e8c19ae517fe676`, 17 September 22:17:31 UTC). It does not close #1475, which #1499 kept open for PO verification.
- **Retained owner sequencing:** `retention-campaign` (guarded off-critical-path), [`lane-stage-b`](https://github.com/relativityE/speaksharp/issues/1391#issuecomment-5488291020), and `lane-billing` (historical test-mode lifecycle, not live activation).
- **Open acceptance, which does not imply missing code:** `release-blocker` (final exact-release acceptance is not established; historical PASS/FAIL/HOLD/not-run outcomes remain retained), `lane-telemetry` (#1259 received telemetry), `lane-retention-copy` (#1254 rendered cross-surface acceptance), `lane-1474` (final served campaign/human/device evidence) and [`lane-test-identity-roles`](https://github.com/relativityE/speaksharp/issues/1495#issuecomment-6243867940) (#1495 provider/environment/cleanup proof).
- **Evidence gap, no distinct current disposition recorded:** `lane-design-brief`, and [`lane-canary-rotation`](https://github.com/relativityE/speaksharp/issues/1513#issuecomment-5751001873), where the one-time repair is separate from durable renewal.
- **Returned, as preserved historical negative evidence:** `lane-1258-journey` is the 4 September human Production test at `c4665156212dd03cd6d7b91c49bed90dea868b5a`, in which both Open Mic and Focus failed ([dated record](https://github.com/relativityE/speaksharp/blob/81a53d304f106640ad1d8eaeadb457e8d5585aa5/product_release/RELEASE_STATUS.md#L31-L76), which binds the release, not a new raw human-session receipt). Later #1593 source repairs are separate; #1258 stays open, final exact-release acceptance is not established, and historical PASS/FAIL/HOLD/not-run outcomes remain retained. `lane-moonshine` is the September #1263 [bounded RETURN](https://github.com/relativityE/speaksharp/issues/1263#issuecomment-5683573477) at `7552d78532b857bf1e36a078393feaed2fa2514e`: the default and speculative-off manifests both record fail/repetition_loop (runtime 0.1.5, 95.3815 s, 278 reference words). Later October sequence review is separate; Moonshine is deferred until after RWT/MVP and is not an RWT gate.

### Historical snapshot and subsequent receipts — 17 October 2026

The dated 21:54 UTC repository-main observation was `bc1ea8eaec3d410865b832319a0e855b299693e3`, after [#1649](https://github.com/relativityE/speaksharp/pull/1649#issuecomment-6240433326). That observation and the last-observed served receipt above remain historical evidence; the fixed integration / qualification baseline and machine baseline fields now record #1650's `5f5f465a` base. This bounded label correction performs no new deployment read or canary run.

The earlier observations remain history: repository main was `9316cbf174f65870b2af6b15a3669bc4fdadc0be` at 19:38 UTC; [App Dev reported served `cc2dc6a2c6268b29aada26900f76c1abdc78244f` at 19:16 UTC](https://github.com/relativityE/speaksharp/pull/1646#issuecomment-6239375719); [canary39061658233 was HELD](https://github.com/relativityE/speaksharp/pull/1646#issuecomment-6239366116) before 118/119 application. These are not the current identity rows or currency-block values. The following subsequent receipts supersede their unresolved-state interpretation; they are owner-reported evidence, not new Production queries by Browser PM:

- **118→119 applied and verified at 19:38–19:40 UTC**, bound to `9316cbf1`, under the PO's separate App Dev session permission. [Application/postflight receipt](https://github.com/relativityE/speaksharp/issues/1593#issuecomment-6239793870): exact-apply runs [39063324737](https://github.com/relativityE/speaksharp/actions/runs/39063324737) and [39063414068](https://github.com/relativityE/speaksharp/actions/runs/39063414068) succeeded in order; disabled-state postflights passed. The former migration-permission/application blocker is resolved for those two exact migrations. Deletion remains disabled; this did not deploy Edge functions or establish global drain.
- **#1611 reconciled to `2ebac6f71a37ae160dc49fee502fa2ecf29d0c78`, then returned at 20:12.** Its historical qualification did not resolve [the checkout-fence defect](https://github.com/relativityE/speaksharp/pull/1611#issuecomment-6240251570). [Sam's later SOURCE ACCEPT at `736107f5eec9e8e019ddf85dae015fde806f7eee`](https://github.com/relativityE/speaksharp/pull/1611#issuecomment-6241637169) accepts the bounded recovery repair and disposable proof, not a landing. Migration 120 remains unapplied and must pass a separate migration-only prerequisite/application before the corrected ten-Edge release; applied 117–119 must not be rewritten. CLI Dev prepares source/qualification; App Dev remains the eventual approved operational executor. Full customer deletion remains open.
- **Later served/canary receipt:** [#1649](https://github.com/relativityE/speaksharp/pull/1649#issuecomment-6240476368) reports `bc1ea8eaec3d410865b832319a0e855b299693e3` served at 20:24:30 UTC and product canary [39066400126](https://github.com/relativityE/speaksharp/actions/runs/39066400126) PASS, no longer held on 118/119. Its opener source is integrated; the earlier unwired finding below is history. The [rebound save/retry packet](https://github.com/relativityE/speaksharp/issues/1593#issuecomment-6240521807) still requires specific authorization naming that release; a canary is not full useful RWT or human/device acceptance.

### Post-snapshot owner-reported receipts — not independently Production-verified

The following addenda are later owner-reported history, outside the 17 October 21:54 UTC snapshot verification above. Browser PM read the linked receipts; their operational claims have not been independently checked against Production here. Each receipt records its own execution/observation time. They supersede the corresponding earlier pending-state instructions without changing the fixed historical identities or machine-readable currency block; re-read moving identities before any new operation.

**Subsequent disposition:** #1651 integrated migration120 and its operational wiring; authorized application/postflight are now verified by the owner receipt. The earlier pending120 state is historical. The then-remaining work was current-main reconciliation and qualification of #1611's backend/ten-Edge release, subsequently reported complete in the next receipt. [App Dev's merge/application/postflight receipt](https://github.com/relativityE/speaksharp/pull/1651#issuecomment-6243007189) binds the authorized execution to `123651494b96b9c8d050458a0f94d5ef0258336a`; [exact-apply run39078485396](https://github.com/relativityE/speaksharp/actions/runs/39078485396) is SUCCESS. This does not authorize Edge deployment, deletion activation or complete customer-exit acceptance.

**Subsequent backend disposition — 18 October, 00:31–00:37 UTC:** #1611 is source-landed as `52623c6bc6f065fdf43633ed99d48b7b643e63e6`; its [separate merge/invalidation/deployment/canary/served receipt](https://github.com/relativityE/speaksharp/pull/1611#issuecomment-6243801709) supersedes the earlier future #1611 reconciliation/landing instructions. [Edge release39083093961](https://github.com/relativityE/speaksharp/actions/runs/39083093961) and [active-trial canary39083093960](https://github.com/relativityE/speaksharp/actions/runs/39083093960) are reported SUCCESS. The invalidation summary records generation1 and `activationAuthorized:false`; three changed functions deployed and seven reported unchanged. App Dev reports the same source SHA served at 00:36:56 UTC. Browser PM read the owner receipt, not a new Production query. Existing effective nonsecret function/configuration/generation/default-disabled readbacks remain distinct from workflow acknowledgements; CLI Dev owns evidence verification and App Dev retains assigned operations. No repeated deployment, migration, activation or customer/provider mutation is commissioned here. Global-drain and complete customer-exit acceptance remain HOLD; fixed historical baseline/served snapshots above are preserved.

**Subsequent frontend disposition — 18 October 2026, 09:20–09:23 UTC:** [App Dev's #1652 landing/canary/served receipt6248196339](https://github.com/relativityE/speaksharp/pull/1652#issuecomment-6248196339) reports squash merge `3540103e8d86b5a284265443312c61e643bf5304` at 09:20:24 UTC after full-lane PR CI [39111739476](https://github.com/relativityE/speaksharp/actions/runs/39111739476) SUCCESS and clean exact-head Code/Security qualification. Canary [39114943038](https://github.com/relativityE/speaksharp/actions/runs/39114943038) is reported SUCCESS, including read-only migration readiness and active-trial checks. At 09:22:46 UTC App Dev observed `VITE_VERCEL_GIT_COMMIT_SHA = 3540103e8d86b5a284265443312c61e643bf5304` in the served bundle. This records delivered #1652 source/deployment and supersedes its earlier repair/deployment assignment; do not repeat that repair or deployment. It is a dated owner receipt, not a new Production read by Browser PM or a guarantee of the moving served identity. Final campaign release binding, specifically authorized full useful Open Mic/full and partial Focus RWT, received evidence/cleanup and human/device acceptance remain open. The Products-menu/dialog race remains open with CLI Dev. No live campaign or customer-exit acceptance follows.

<!-- CURRENCY-BLOCK
# 2026-12-07: audited source f6742fcb; last verified frontend 427e7235 (47841453588), enforcement ON; last verified Edge d6b4efe8 (47386901157); schema includes 20261205030000 and 20261205160000.
# Fallback enabled in configuration 4 December (v231, same Edge source); automatic fallback not yet proven; no release-bound J1-J9 acceptance. Historical 24/24 credit is unchanged.
baseline: f6742fcb9533e50b1a6395c0d0cd4479473c3fe8
deployed-release: 427e7235cbf640e261c52c19ff85f2e43f6d0cb6
verified-on: 2026-12-07
release-blocker: production-journey-recovery
retention-campaign: off-critical-path
task-1304-1: merged
task-1304-2: merged
task-1304-3a: merged
task-1304-3b: merged
task-1304-3c: merged
task-1304-4: merged
task-1360-recovery-copy: merged
lane-stage-b: off-critical-path
lane-telemetry: open
lane-retention-copy: open
lane-billing: off-critical-path
lane-1258-journey: returned
lane-1469: merged
lane-1483: merged
lane-1481: merged
lane-1474: open
lane-1475: merged
lane-1467: merged
lane-1493: merged
lane-design-brief: open
lane-test-identity-roles: open
lane-canary-rotation: open
lane-practice-loop: merged
lane-moonshine: returned
-->

The currency guard checks local committed-file consistency and recent ancestry. It **cannot read a moving GitHub branch or Production deployment**. The source checkpoints in the block do not close their parent issues or qualify an unobserved deployed journey.

## Source and landing queue at the 19:38 snapshot

| Work | Verified source state at this snapshot | Remaining boundary / owner |
|---|---|---|
| #1627 Start/next-take; #1634 round-two corrections; #1636 measured-target labels; #1639 durable retry; #1640 recovered Review | Merged source; receipts are indexed in the [accepted readiness packet](https://github.com/relativityE/speaksharp/issues/1318#issuecomment-6233782501) | These are not a complete current-release live pass. App Dev owns affected RWT execution; Sam owns review; human/device acceptance remains separate. The narrow #1636 display change does not close broader #1548 usefulness. |
| [#1641](https://github.com/relativityE/speaksharp/pull/1641) next-take oracle | Merged as `e7497b6a9240312890af3a8342e5c44e74e7d616` | Corrects the premature next-ID oracle. Source repair does not convert prior live failures to PASS. |
| [#1642](https://github.com/relativityE/speaksharp/pull/1642) Focus first-take oracle | Merged as `1936772dfec394c5fd7f01a9a8359ec992895268` | Keeps the finite first-take save check separate from a later legitimate take. No full Focus/live acceptance follows from the merge. |
| [#1644](https://github.com/relativityE/speaksharp/pull/1644) rendered-review harness | Merged as `92a3172dfc473486586e9f06c8db122f4a80c01e` | Test-only. Strict slot stability and the missing correction opener are explicit unmet requirements; expected-failure trackers are not acceptance. |
| [#1646](https://github.com/relativityE/speaksharp/pull/1646) malformed feedback reference oracle | Merged as `cc2dc6a2c6268b29aada26900f76c1abdc78244f`, from requalified head `1755cb4514a1b58615fa24966525a38e5442b94e`; [full CI 39060497788](https://github.com/relativityE/speaksharp/actions/runs/39060497788) passed | [Landing receipt](https://github.com/relativityE/speaksharp/pull/1646#issuecomment-6239361314). Deferred-P2 test repair; not a new RWT gate. The earlier Draft-lane rejection does not negate the later full qualification. |
| [#1647](https://github.com/relativityE/speaksharp/pull/1647) MicCard progress display | Merged at 19:36:37 UTC as `9316cbf174f65870b2af6b15a3669bc4fdadc0be`, from `e0143bfbb76ae8c8d45bcc38610e6260be44cf15`; [full CI 39062162599](https://github.com/relativityE/speaksharp/actions/runs/39062162599) passed | [App Dev's exact-head landing receipt](https://github.com/relativityE/speaksharp/pull/1647#issuecomment-6239711911) records clean Code/Security and a fresh guard under separate authorization. Frontend product change; the later served/canary read is separate above, and cold-download proof is not established by a merge receipt. |
| [#1645](https://github.com/relativityE/speaksharp/pull/1645) review-height reservation | Draft/HOLD, head `46adb53b734cae41c6786c0acf76ae772f16153c` | [Sam's HOLD](https://github.com/relativityE/speaksharp/pull/1645#issuecomment-6236767277) and [final beta disposition](https://github.com/relativityE/speaksharp/issues/1474#issuecomment-6237252640). Browser PM owns design interpretation/opener disposition; App Dev preserves the rejected candidates as evidence. |
| [#1611](https://github.com/relativityE/speaksharp/pull/1611) backend-only staging | Open/Ready, frozen `932fc21ae1b2e9eea4d696adaafd0e8ccb5790e6`, old base `1936772d…`; behind this baseline | Earlier [full CI 39040358442 attempt 2](https://github.com/relativityE/speaksharp/actions/runs/39040358442) and source acceptance are historical qualification for that pair. CLI Dev must reconcile/requalify against then-current main. App Dev is the selected operational executor under the conditional disposition below. |
| [#1643](https://github.com/relativityE/speaksharp/issues/1643) customer-exit successor | OPEN; complete UI preserved at `cb0443a1672624d52580dd35a163bae512e53803`; accepted increments through `329931123f1eb4c6761066a83d3122783d77551a` | [Latest bounded source acceptance](https://github.com/relativityE/speaksharp/issues/1643#issuecomment-6239404211). Preserved-branch tests are not current-main integration, global-drain proof, deployed customer acceptance or permission to merge the full branch. CLI Dev consolidates against the retained nine-item contract. |

The old September list naming #1499/#1488 as current merge candidates is superseded. Current Code/Security and full-CI evidence must belong to the candidate being considered; historical reviewer-capacity exceptions are not a current review substitution.

## Database application and coupled backend release

[App Dev's 19:16 UTC exact-apply packet](https://github.com/relativityE/speaksharp/issues/1593#issuecomment-6239361034) records the following as **prepared, NOT dispatched**:

| Ordered target | Version | Reviewed file digest |
|---|---|---|
| 118 — drain persistence, first | `20261016090000` | SHA-256 `d8a5b1d153890167869b2e7d366fb1ae3dd1272a67cd26f3980e6d2cd5233145` |
| 119 — drain enforcement, only after 118 postflight succeeds | `20261016180000` | SHA-256 `2613a3921d084d008d18e94834c59d0764c108b38385afbcb280cd01760bdce1` |

That historical preparation packet was bound to `cc2dc6a2` and needed rebinding and separate session permission. The later application receipt above supersedes its NOT-dispatched state and records the authorized `9316cbf1` execution. The digests alone never authorize an apply. No schema query or apply was performed by Browser PM for this documentation edit. Earlier ledger reads remain historical observations, not a claim that September pending entries are still pending or that the current database was independently inspected here.

[Sam's #1611 conditional operational disposition](https://github.com/relativityE/speaksharp/pull/1611#issuecomment-6235256759) requires verified ordered 118→119 application/postflight, current qualification and a fresh guard before landing. Its reviewed paths couple landing to protected generation invalidation and the ten-function Edge release. That is distinct from the test-only #1644/#1646 merges. A denial is not permission to retry through another route. Registration/deletion activation, provider/account mutations and customer live proof remain outside that staging authorization.

## RWT and human/device evidence

The [accepted readiness matrix](https://github.com/relativityE/speaksharp/issues/1318#issuecomment-6233782501) and [finite journey ledger](https://github.com/relativityE/speaksharp/issues/1593#issuecomment-6224202786) retain all nine existing spec groups. Full useful Open Mic, full and partial Focus, navigation/Start, both save-loss cases, feedback association, abandonment/mutex, adverse mic/model cases and returning-user navigation retain separate outcomes. No partial-testing shortcut or new acceptance gate is introduced.

- Original request-lost and response-lost receipts on `e3fa340c…` are preserved in [#1593](https://github.com/relativityE/speaksharp/issues/1593#issuecomment-6233741274): durable save and scoped cleanup passed, downstream Review scenario failed.
- Later `a88b0dae…` diagnostics 39032621328/39033042858 reached recovered Review/Practice again but failed the premature next-ID oracle. [Sam's reconciliation](https://github.com/relativityE/speaksharp/issues/1318#issuecomment-6234300137) separates that result from #1641's later source repair.
- The [save/retry rerun packet](https://github.com/relativityE/speaksharp/issues/1593#issuecomment-6234836232) requires rebinding to the exact served release and specific authority: request-lost first, review receipt/zero residue/unchanged release, then response-lost only if those conditions still hold. No new run is claimed by this file.
- Named current-release human observations remain outstanding for Open Mic usefulness, full AND partial Focus usefulness, real spoken `uh`, real-device mic Allow/Deny, and phone Stop/saved-confirmation visibility. Automated geometry or synthetic audio does not replace those observations.
- Received telemetry, cleanup and release/configuration binding remain required where the existing contract requires them. A generated event or provider EXTERNAL outcome is not successful delivered coaching.

## Product-design and commercial acceptance

#1474 remains open. The [desktop beta matrix](https://github.com/relativityE/speaksharp/issues/1474#issuecomment-6237126670) demonstrates the conflict between fixed slot tops and visible counts. The [corrected 375px mobile matrix](https://github.com/relativityE/speaksharp/issues/1474#issuecomment-6238695518) uses 737px as the fixed-bar occlusion boundary, distinct from the 812px viewport and scroll reachability. Neither matrix is PO/device acceptance. [Browser PM's interpretation/opener disposition](https://github.com/relativityE/speaksharp/issues/1474#issuecomment-6239720648) supplied the recommendation; [Sam's subsequent ruling](https://github.com/relativityE/speaksharp/issues/1474#issuecomment-6240521998) selects natural growth with actual useful feedback visibility and reachable unobscured controls. The Share Feedback opener is integrated by #1649 and included in the served receipt above. Remaining layout/mobile/device acceptance stays separate; neither the recommendation nor opener merge qualifies #1645 or full G10.

#1643 and #1495 retain cancellation, account-bound verification, billing ownership, authoritative worker cutoff/termination/settlement, runtime/schema binding, cleanup and actual customer/provider acceptance. **#1643's authoritative registration/current-facts producer is SOURCE INCOMPLETE**, per [Sam's explicit source disposition](https://github.com/relativityE/speaksharp/pull/1648#issuecomment-6239898735), in addition to the missing authoritative global-drain/settlement evidence. This is not merely a remaining operational-test task. Backend staging is not full deletion or MVP completion. Responding-instance probes, complete provider lists and synthetic fixtures cannot establish authoritative global drain. Accepted preserved-source increments and their dated receipts remain valid within their original bounds.

**Model evaluation and current release boundaries.** Private v2 may complete MVP. Model evaluation and fallback work require a separate current selection and acknowledged file ownership. Preserved #1567/#1568 source and unresolved model obligations remain provenance, not an active writer assignment or a prerequisite for v2 MVP acceptance. Evaluation is not promotion: v4 and any fallback configuration require comparable real evidence and explicit Product Owner selection. One producer remains locked for a take; full useful Open Mic/Focus and applicable device acceptance remain required for the selected customer configuration. This document grants no model acquisition, live execution or activation authority. A fallback is not "second-lowest WER"; it must be dependable across more devices and fail differently from the primary.

## Evidence and deployment interpretation

### Criterion: what counts as a product-behavior release

Files and affected runtime paths determine effects, not PR titles. A change to shipped `frontend/src/` runtime code or deployed `backend/supabase/functions/` code changes the corresponding product surface. Exclude `__tests__/`, `*.test.*`, `*.spec.*` and the harness-only `frontend/src/e2e/` from that runtime classification. For example, #1357's change to `components/session/__tests__/benchmarkHarnessSurface.test.tsx` did not become product behavior merely because its path starts with `frontend/src/`.

A frontend runtime change needs a fresh served `window.__APP_RELEASE__` read; an Edge change needs verification of that function's actual deployment. A migration changes the database only when separately applied, not when its file merges. Runtime configuration and deployment callers must also be inspected for their actual effects: a script or workflow that applies a migration or deploys functions is an operational path, even when its own file is outside the runtime tree. Test-only and docs-only changes provide no new product-behavior proof. No release identity is inferred from a title, merge, trigger or moving `main` pointer.

### Retained limitations and evidence constraints

- The approximately 90-second post-Stop finalization figure for a full five-minute Private v2 recording remains a conservative planning allowance, not a measured Production p95 or a requirement to wait 90 seconds. Honest Finalizing progress and observed stop-to-final latency remain required; the former less-than-30-second requirement remains withdrawn.
- #1354's retained client-only write-ahead limitation is not closed by this currentization. If Progress evaluation and its browser obligation write both fail, reconstruction after reload requires evidence of a server-side record. Adjacent #1471/#1476 repairs must not be treated as proof of that reconstruction without their exact evidence.
- Vendor accuracy figures are reference-only. Do not rank engines by comparing vendor corpora or decode paths with our own results. #1304's comparable evidence and the stable STT contract govern any accuracy conclusion; this update makes no new ranking or promotion claim.
- Canonical Production remains the only approved URL for PO model qualification. Preview/local/internal builds and test overrides are not PO down-selection evidence. Billing activation, broad tester invitations and unrelated post-MVP debt retain their separate #1258/owner decisions.

Dated reports, archived documents, original receipts and failed observations remain immutable provenance. This file supersedes their current-status interpretation, not their historical contents. Stable procedures and artifact freshness remain governed by [`RELEASE_PROCESS.md`](./RELEASE_PROCESS.md); proof classes by [`QUALITY.md`](./QUALITY.md); current implementation order by [`ROADMAP.md`](./ROADMAP.md).
