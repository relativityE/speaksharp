# Code review findings — to be re-reviewed and fixed

**Tracking only — no implementation or release approval.** Eight findings from the PO's December 24, 2026 high-effort code review. Preserve every finding; re-review against current main before implementing, and attach failing-first/after evidence to each row before closure. This is not the combined release PR; do not treat it as a ready-to-merge change or a release gate decision.

## Triage at review time (December 24, 2026)

Compared main `0045e15a0056a41535a0d5d946cae861c9666829` and relevant local combined candidate patches (final reviewed tree expected `da1df0dbd9720dd4ee7a6070bf1d0e9ea45c7138`). Five confirmed source-level defects, two confirmed behaviors needing product judgment (storage-full and late-answer recovery), one correct formula with a UX concern. None of the eight was fixed by the reviewed combined candidate. Source-level verification is not an observed production incident, nor an execution/ship verdict.

| ID | Finding | Re-review status | Proposed grouping |
|---|---|---|---|
| CR-1 | Shipped speech model cached unchecked; bad entry never repaired | Confirmed defect; open | Cache integrity with CR-8 |
| CR-2 | Long takes can lose their authoritative transcript on slower devices | Confirmed defect; open | Finalization lifetime; coordinate with #1818 |
| CR-3 | Coaching crosses midnight UTC and uses a different date at save | Confirmed defect; open | Separate backend contract |
| CR-4 | Full browser storage blocks Focus Points despite verified bytes | Confirmed behavior; product decision open | Cache/readiness, separate from corruption repair |
| CR-5 | Valid coaching response arriving after 60 seconds discarded by mounted UI | Confirmed UX gap; saved result remains recoverable | Late-response recovery |
| CR-6 | Failed Session improvement read appears as needs two takes | Confirmed defect; open | Read-error semantics |
| CR-7 | Improvement percentage can reach thousands at tiny baseline | Correct relative arithmetic; UX decision open | Presentation |
| CR-8 | Corrupt verified asset fails every retry | Confirmed defect; open | Cache integrity with CR-1 |

## Exact findings, proposed corrections, acceptance

### CR-1 — Shipped speech model cache integrity
- [Engine loader](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/transcription/engines/TransformersJSEngine.ts#L938-L949), [worker](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/transcription/engines/transformers-js.worker.ts#L153-L167), [candidate pins](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/transcription/candidateRegistry.ts#L251-L281), [ModelManager cache checks](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/transcription/ModelManager.ts#L100-L145).
- The shipped `v2:base.en` has file pins, but only imported packages receive responsePins and the incumbent uses the library cache; presence is not byte integrity. A cached wrong successful response (e.g. a Git LFS pointer in place of an ONNX file) can leave a browser unable to start on subsequent visits even when the origin serves correct bytes. A transient bad deployment is a hypothetical reproduction, not a recorded incident.
- **Proposed:** verify incumbent pinned bytes and repair corrupt entries in the correct owned cache. Keep valid existing files reusable and avoid forced repeat downloads; cache version/identity, readiness, truthful progress and exact-site controls must agree. A mismatched response never becomes trusted. Consolidate with CR-8, not two separate fixes.
- [ ] Re-review current main and reproduce wrong/corrupt cached pinned file.
- [ ] Positive: warm valid file reused without model download. Negative: wrong or truncated downloaded content never trusted. Repair: retry after proven bad entry eviction fetches only missing/invalid file and starts. Cache/storage refusal and honest progress are covered.

### CR-2 — Whole-take finalization cutoff
- [120-second per-request timeout](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/transcription/engines/TransformersJSEngine.ts#L967-L1002), [10-minute/240-second contract](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/transcription/sttConstants.ts#L101-L120), [existing 77-second fake-service test](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/__tests__/SpeechRuntimeController.finalizeTimeout.test.ts#L171-L201).
- A documented initial estimate of 0.27 seconds of work per second of audio implies 162 seconds for 600 seconds of audio (not a new latency SLA). The adapter can discard the full result at 120 seconds despite the higher outer budget. A forced fallback may compete with a still-busy worker.
- **Proposed:** propagate the remaining canonical finalization deadline, preserving the 240-second outer ceiling; independent live/decode/teardown budgets; do not start another decode on the busy model. Retire hung work safely, fence old responses and protect immediate Repeat. The optional #1818 filler pass may spend only spare budget; it must keep the plain transcript when unavailable.
- [ ] Re-review exact worker seam; old 120-second limit fails the deterministic 162-second canonical reply for a simulated 600-second take; new path saves the whole text once with 600 seconds of spoken duration (no processing time billed).
- [ ] Never-settling decoder at the hard deadline cannot contaminate/stall a successor; late reply cannot overwrite the saved take. No fallback overlap or duplicate save.

### CR-3 — Midnight UTC quota / coaching persistence
- [Coaching Edge save date](https://github.com/relativityE/speaksharp/blob/0045e15a/backend/supabase/functions/get-ai-suggestions/index.ts#L1948-L1962), [daily quota RPC](https://github.com/relativityE/speaksharp/blob/0045e15a/backend/supabase/migrations/20260530170000_ai_suggestion_daily_quota.sql#L29-L77), [ledger guard](https://github.com/relativityE/speaksharp/blob/0045e15a/backend/supabase/migrations/20261129230000_claude_provider.sql#L53-L63).
- The quota unit is charged on the starting transaction's date; the save recomputes UTC date. A request at 23:59:50 UTC with a valid answer at 00:00:05 can fail persistence (23514 / 503 persist_failed) or misattribute usage if the next day's ledger already satisfies the ordinal.
- **Proposed:** have the authoritative quota consumption RPC return its exact charged UTC date and receipt; carry that date through generation, persistence and idempotent replay. Preserve same user, take, operation, consent, entitlement and provider rules. Separate forward database migration and Edge change; no production mutation implied.
- [ ] Starting-day, rollover, next-day-ledger-present and malformed/mismatched receipt tests; persistent save occurs once, usage counted once on actual charged date. Retain ownership and consent negatives.

### CR-4 — Verified meaning bytes when browser storage is full
- [Reviewed combined meaning/cache patch](https://app.slack.com/archives/C0C9RE8KNHG/p1798122207870059), `frontend/src/services/objective/meaning/meaningFiles.ts` (patch's awaited cache.put after byte verification). In a quota-write failure Focus Points does not become ready despite verified downloaded bytes; repeated Try again may re-fetch then fail. Speech's library tolerates the storage refusal.
- The behavior is deliberately conservative under the reviewed current persistence guarantee: a refused last write cannot show cached/complete. The practical user impact is real, but changing this is a product decision, not a silent correction to the already-reviewed release.
- **Proposed for PO decision:** allow verified runtime-only use when persistent storage refuses the write, with an explicit not-cached/re-download state. Never claim retained cache, truthful 100% cached, or reuse if the write failed. An actual invalid/missing model still must not start. No new storage permission by default.
- [ ] PO selects runtime-only behavior or keeps durable-cache requirement.
- [ ] Full-quota write denial: approved ready/blocked state and honest copy as selected, verified bytes only; valid warm reuse unchanged; next visit re-download only what is missing if runtime-only chosen. Open Mic remains unaffected.

### CR-5 — Late valid coaching response
- [Watchdog and post-timeout response handling](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/components/session/AISuggestions.tsx#L849-L894), [check-only recovery](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/components/session/AISuggestions.tsx#L710-L767).
- After 60 seconds the mounted request's successful late answer is discarded before parsing. The durable saved result is not necessarily lost; the deliberate Check for review read-only recovery can retrieve it without paying for generation again. Opportunity: show a valid late success automatically.
- **Proposed:** parse and display only a persisted valid response matching the exact pending request, owner, take, consent and current generation. Resolve pending marker without resending. Never overwrite a newer request, changed account, reopened result or completed read; no duplicate terminal telemetry.
- [ ] Controlled 62-second response updates same take result; saved-read vs late response race is idempotent. Negative stale owner, changed take, revoked consent, newer invocation and definitive failure. Never call provider twice.

### CR-6 — Failed improvement read presented as insufficient history
- [Both read paths](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/progress/sessionImprovement.ts#L147-L157), [copy](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/progress/sessionImprovementCopy.ts).
- Supabase errors are converted to null/unavailable, conflating failed network/database reads with absent comparable saved evidence. Users may be incorrectly told to record more.
- **Proposed:** surface a typed/read error to the query and existing couldn't-load state. Return unavailable for genuinely missing comparable rows or invalid evidence only; retain exact owner checks and retry behavior.
- [ ] Evaluation and session read errors separately show load failure, not needs two takes. Genuine absence is unchanged; successful retry and two valid comparable takes show the correct result.

### CR-7 — Extreme relative percentages
- [Calculation](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/progress/sessionImprovement.ts#L99-L103). A tiny before-average can yield a very large mathematically correct relative percent. Example means around 1.67 to 40.83 yield +2350%, an approximately 39.17-point change. This does not show an arithmetic defect.
- **Proposed for PO decision:** relative % remains normal behavior; for an agreed small-baseline boundary show point change and actual before/after instead, not an arbitrary cap or invented percentage. Never compare unverified or mixed measurement methods. Keep pace, pauses and detected-fillers contract.
- [ ] PO chooses small-baseline presentation/threshold; test values below/at/above it, zero, decline, unchanged, normal 80→84 = +4 points / +5% relative, and missing evidence.

### CR-8 — Verified asset cache retry never repairs corrupt bytes
- [Verified read](https://github.com/relativityE/speaksharp/blob/0045e15a/frontend/src/services/transcription/verifiedAssetFetch.ts#L45-L54).
- Cached bytes failing integrity throw but remain; explicit Retry hits them repeatedly. Existing corrupt-cache negative intentionally prevents a same-attempt network fallback, so failure is trustworthy.
- **Proposed:** consolidate with CR-1; reject and evict/quarantine only the proven corrupt file in the exact owned cache, preserving unrelated entries and current fail-closed security contract. Explicit subsequent retry fetches and verifies clean bytes. No cross-cache deletion or blind network trust.
- [ ] Wrong SHA/length cache entry fails closed, is removed only from its own cache, and a new explicit retry succeeds using fixed bytes. Valid cached entries and other models untouched; corrupt origin remains refused.

## Execution and closure

- Proposed priority: CR-1/CR-8 together; CR-2; CR-3 separately from frontend; CR-6; then agreed CR-4/CR-5/CR-7. #1818 is separate and needs the shared finalization lifetime contract, not extra stacked waits. Do not silently expand the currently approved combined release.
- Re-review current main and the eventual exact reviewed head. For every row retain the original text, disposition (confirmed/already fixed/incorrect/design), exact source and before/after test evidence, reviewer, then the relevant merge/deployed/live evidence when required. No row becomes done solely because this tracking PR exists.
- Product decisions CR-4 and CR-7 remain open. No implementation, merge, migration, deployment, extra live run or permission change authorized by this tracking document.
