# Evaluate the models

```sh
pnpm model:evaluate
```

That is the whole command. It measures the app's speech model with each filler step, then the app's Focus Points model on the same
recordings, and prints one table for each. It downloads nothing. Reports go to `.cache/model-evaluator/reports/`.

To compare other models with the app's full finalization, give their names. A model that isn't on the computer needs `--download`:

```sh
pnpm model:evaluate peel-listen-71mb parakeet-110m --download
```

It prints one table: today's app beside every model, with PASS or FAIL and the reasons. The rules are the same for every model and are
in `screen.ts`:

- **Word errors:** no group (real voices, computer voices, speech with no pauses) more than 1 percentage point worse than today.
- **Sentences:** none lost or repeated.
- **Real-voice fillers:** none lost, misnamed more often, or added.

Speed, computer-voice fillers, memory and download size are shown and never decide the result. Words written on silence don't decide it
either, but are flagged as a release blocker. **A PASS means the model is worth a browser test. It does not approve one:** live streaming in
the browser, on the exact version tested here, is the deciding test. `NOT MEASURED` and `NOT SUPPORTED` are written out, never left blank or counted as zero. If today's app
did not answer every recording, no model gets a PASS or FAIL: the screen says `NOT MEASURED`.

**Nothing a model writes can disappear.** Each result keeps the raw output, the text the app would show, and any phrase the app would hide.
Words in brackets count as words the model wrote, on speech and on silence. Only the known markers listed in
`tests/evidence/modelText.ts`, such as `[BLANK_AUDIO]`, are left out of scoring.

**A table is refused unless every model was given the same recordings, the same number of times, with none missing.** Speeds from Chrome and from
outside Chrome get separate rows, and "faster than today" reads `NOT COMPARABLE` when a model ran in the other place.

Models are fetched, measured, closed and removed one at a time. To print the table again: `pnpm model:evaluate --screen <report> <report>`.

# Add a model

Describe it in `models.json`. No code changes for a supported type:

```json
"my-model": {
  "address": "owner/name/folder@<full 40-character revision>",
  "type": "transducer",
  "streaming": false,
  "decoding": "greedy_search"
}
```

| Setting | Allowed values |
| --- | --- |
| `address` | A public Hugging Face page, an optional folder, and the exact revision |
| `type` | `transducer` (Zipformer, Parakeet TDT), `whisper`, `moonshine`, `senseVoice`, `nemoCtc`, `zipformerCtc`, `canary`, `cohereTranscribe` |
| `streaming` | `true` or `false`. Only `transducer`, `nemoCtc` and `zipformerCtc` can stream in this runtime |
| `decoding` | `greedy_search`, or `modified_beam_search` for a transducer |
| `maxActivePaths` | 1 to 32. Required with `modified_beam_search`, refused otherwise |

All but `maxActivePaths` are required. **Nothing is guessed from a name:** a missing, unknown or impossible setting is refused before anything is
fetched, and so is a page whose files don't fit the declared type. A setting that is allowed but wrong, such as `streaming` on a model that
wasn't made for it, shows only when the model loads.

The resolved configuration holds the declared settings, the revision, the runtime, and every file with its size and hash. It is saved in
`.cache/model-evaluator/manifests/` and copied into every report.

An entry can instead be the path of a manifest, for a model that has its own adapter. New weights for a type the app already runs need a
package descriptor and `pnpm model:import package.json`. Any other type needs one adapter in `adapters/` (`initialize`, `decode`, `finalize`,
`dispose`) and a manifest naming it in `adapterModule`.

The shared adapter runs outside Chrome on one processor thread: it measures the model, not the browser or the app, and its times compare only
with other models it runs.

**An adapter is for evaluation only.** Running a new type of model inside the app also needs an app engine, typed profile and asset pins, plus
product proof and owner approval.

# Choose the files yourself

The full form compares any two models on the same recordings and writes a report:

```sh
F=tests/evidence/fixtures/model-evaluator
pnpm model:evaluate --baseline $F/baseline-shared-v2.json \
  --candidate $F/candidate-granite-turboctc.json \
  --corpus $F/corpus-synthetic-smoke.json \
  --device $F/device-local-registered.json \
  --out .cache/model-evaluator/report.json --download
```

It does the setup itself:

- **Speech libraries:** if they differ from the versions the app uses, it says so and stops. Add `--install` to let it install the locked versions into this checkout, which can download packages. It never installs "latest", because that would not describe the app.
- **Model files:** it lists missing files with their size and source. `--download` is your consent to fetch them. Each file is checked against its pin and removed after the run; `--keep-models` keeps them. A file that was there before is never replaced or removed, and nothing is written through a linked folder.
- **Disk space:** a run needs 65 GiB free to start, and stops and cleans up if free space falls below that at any point: installs, downloads, the local server, model loading or decoding. Space is sampled twice a second, so a very fast write can dip below for a moment. `--min-free-gib 80` raises the floor; it cannot be lowered or turned off.
- **Stopping:** Ctrl-C closes the models and the server and removes the files this run fetched. If a model stops answering, it is closed before anything else runs. If it can't be confirmed closed, the next model is not started and the report is a `FAIL`.
- **App server:** it starts one for browser models and stops it afterwards. `--base-url` uses one you already run.
- **Browser models** (Whisper, Granite, Parakeet 0.6B) open a visible Chrome window and need installed Google Chrome.
- **Memory:** both models stay loaded and take turns on each recording, which gives the fairest timing. Add `--one-at-a-time` on a computer with 8 GB of memory: each model is loaded, measured and closed before the next one starts.

`HOLD` is the expected result of a clean comparison without an approved policy. It means "measured, not approved". Read the transcripts, word error rate and filler counts in the report.

---

# Model evaluator (#1565)

The sections below are the detailed reference. The [handover](../../docs/model-evaluation-handover/README.md) keeps earlier
commands and evidence limits; older results describe the source they ran on, not the current one.

## Shared candidate adoption

The application and `candidate-browser.ts` construct the same `PrivateSTT` facade.
The existing registry carries model/runtime/revision/pins/backend/precision and
typed profiles; algorithms live in the Whisper, Granite CTC and Parakeet TDT adapters.
Once an internal comparison build is configured with
`acknowledgeNotProductionReady: true`, model selection is the single `candidate`
line in `frontend/src/config/private-stt.config.json`. The checked-in production
default remains `v2:base.en` and unqualified candidates still fail production boot.

The literal selection diff in that file is one line:

```diff
-  "candidate": "v2:base.en"
+  "candidate": "granite:turboctc-q4f16"
```

Or replace the same line with `"candidate": "parakeet:tdt-v3:int8"`.
The internal-build acknowledgement is a prerequisite, not permission to promote
a candidate. This change selects a **registered compatible** candidate; a new
architecture can require a new typed adapter. Keep the production configuration
at `v2:base.en` until the owner separately approves promotion.

| Candidate | Configured runtime | Evaluation backend |
| --- | --- | --- |
| `v2:base.en` | Xenova Transformers.js 2.17.2 | WASM |
| `granite:turboctc-q4f16` | Pinned IBM export / ORT Web 1.26.0 | WebGPU, matching the app descriptor |
| `parakeet:tdt-v3:int8` | Published parakeet.js 1.4.4 / ORT Web 1.24.1 | WASM/int8 |

For the account-free model-only page, start the existing test server with
`VITE_INTERNAL_BUILD=true` in addition to the disposable mock configuration below,
then open `/model-evaluator.local.html`. Its one-line acquisition call is:

```js
await window.__MODEL_EVALUATOR__.initialize('parakeet:tdt-v3:int8', 'wasm', true);
```

The final `true` explicitly consents to the descriptor's possible download.
The evaluator calls the same `checkAvailability` and `grantModelConsent` facade
methods as the product. In a `candidate-browser` adapter manifest set
`adapterOptions.candidateId` to the selected registry ID and `adapterOptions.consentToDownload`
to `true` after approving that acquisition. Changing the candidate ID then uses
the same path. Missing consent fails before acquisition when consent is required.
An uncached Whisper `CACHE_MISS` also requires explicit consent before initialization;
verified available cache hits can initialize without granting new consent.
Parakeet's full pinned inventory is 682,972,569 bytes; Granite's is 339,374,194 bytes.

The checked-in `baseline-shared-v2.json`, `candidate-granite-turboctc.json` and
`candidate-parakeet-tdt-v3.json` manifests all use this shared facade adapter.
They keep `consentToDownload: false`: setting it to true requires specific prior
approval of acquisition, including source, size, destination and cost. Consent
is not an offline-network guarantee; only run with an already verified cache or
an approved acquisition. Missing cached assets must not trigger an unannounced
download. The adapter explicitly launches **installed Google Chrome** in a fresh
automation context, with sandboxing enabled. It does not install Chrome, use a
personal profile, or fall back to a bundled browser. Browser changes require
separate approval.

## Command-line and shared SpeakSharp modes

Use the existing frozen dependency tree matching `pnpm-lock.yaml`, Node 22.23.4,
pnpm 10.29.1 and installed Chrome. A clean checkout alone does not include ignored
speech weights or dependencies. `model:evaluate` restores the locked
speech libraries itself. Obtain approval before downloading models; verify each
registered inventory's SHA-256 and bytes. Preserve the separate pinned runtimes
in the table below. No account, credential, paid provider or UI login is needed
for the model-only CLI/page. Product Start/Stop/save/Focus proof is a separate
journey and must use the approved Track A campaign and source/model binding.

`model:evaluate` starts and stops this server itself. To open the page by hand, start it with disposable mock values:

```sh
BUILD_ID="$(git rev-parse HEAD)" VITE_INTERNAL_BUILD=true VITE_SUPABASE_URL=https://localhost.invalid \
VITE_SUPABASE_ANON_KEY=mock_eval VITE_AUTH_MODE=mock pnpm dev:test
```

Invoke the existing command-line runner (fresh output paths are required):

```sh
pnpm model:evaluate \
  --baseline tests/evidence/fixtures/model-evaluator/baseline-shared-v2.json \
  --candidate tests/evidence/fixtures/model-evaluator/candidate-granite-turboctc.json \
  --corpus tests/evidence/fixtures/model-evaluator/corpus-synthetic-smoke.json \
  --device tests/evidence/fixtures/model-evaluator/device-local-registered.json \
  --out /tmp/granite-shared-report.json
```

Change only the candidate manifest argument to `candidate-parakeet-tdt-v3.json`
for Parakeet or to `baseline-shared-v2.json` for baseline-versus-baseline, with a
different `--out` each time. This CLI launches the internal SpeakSharp page and
calls its shared `PrivateSTT` path; it is not a second decoder implementation.
The same initialized page can be inspected directly at
`/model-evaluator.local.html` with the call documented below. No authenticated
product journey is implied by that model-only page.

`device-local-registered.json` keeps each frozen arm's declared backend, so changing
the candidate manifest is one argument: Whisper/Parakeet use WASM and Granite uses
the app's registered WebGPU path. GPU runs require a headed installed Chrome and
the actual expected hardware vendor; the checked-in device names Apple and refuses
other hardware or software adapters. This is a declared device prerequisite, not
an observed GPU claim. The shared Granite adapter rejects a WASM arm; historical
WASM reports do not qualify the app's WebGPU configuration. Runtime/weight pins
and the production selector are unchanged.

Before acquisition, the adapter compares `window.__APP_RELEASE__` with the CLI's
Git head and hashes Vite `?raw` frontend source against the same checkout's source
inventory. An absent/stale release, fallback HTML or changed source refuses the
run before model initialization. Reports bind Git head/tree, lock SHA-256 and
the declared source inventory, and recheck that binding after disposal. Dirty
and untracked scoped source files are included; ignored environment files and
private/global stores are excluded. Source receipts describe the actual working
tree, not a claim that `HEAD` alone describes uncommitted changes.

For destructive audio controls, repeat the same command with
`--corpus tests/evidence/fixtures/model-evaluator/corpus-synthetic-degraded.json`.
The runner verifies the original WAV and source PCM, then applies the declared
mute or 250 ms prefix operation and checks the resulting PCM hash before sending
identical samples to both arms. Original written references remain explicit,
synthetic and acoustically unverified. A muted clip passes only when the model
writes no words: invented words fail the candidate, and muted clips never enter
the WER. Inspect actual WER/empty outputs/failures
against the clean report; these controls neither inject transcripts nor promise
a particular decoder result. The offline unit adapter is a test double only.

For actual SpeakSharp drop-in proof, `attachProductEvidence` from
`scripts/model-evaluator/product-evidence.ts` attaches passively to one existing,
separately authorized Track A take. Supply its source binding, candidate/backend,
journey, fixture WAV hash and (for Focus) the approved per-point audio windows.
Attach before Start; the existing journey owns Start/audio/Stop. Call
`freezeTake()` after final save and before navigation, let that same journey
reopen the saved session, call `observeReopened()`, then `finish()` and attach the
returned JSON to its normal report. The collector observes partials before Stop,
capture/session identity, requested runtime backend, successful completion RPC,
persisted transcript/product and reopened content. Focus additionally requires
live per-point timing and matching final statuses. Missing evidence holds and
contradictions fail; only hashes/lengths/statuses leave the observer. It creates
no account, navigation, microphone, provider call or parallel live campaign.
The model-only CLI always reports product proof NOT_RUN; the collector's result
is separate and cannot turn that into product acceptance by configuration.
No existing Track A receipt is claimed reused without matching source/model binding.

On a shared host, the server **and** evaluator must run within the existing
host-wide interlock from the coordinator's absolute cwd. The child explicitly
targets this checkout (for example, `pnpm --dir <checkout> model:evaluate ...`).
Do not acquire a worktree-local lock and call it host-wide. Coordinate the slot
with Track A; if the coordinator is inaccessible or occupied, hold execution.

Each report retains the manifest and WAV/PCM hash bindings, complete trial rows,
per-input corpus scores, raw runtime observations, observed Chrome version, and
configured identity provenance. `observed` is a compatibility identity;
`adapterExecutionEvidence.runtimeObservation` preserves the facade's actual
observations, including an unknown model ID. Pinned metadata is not introspected
weight identity. `adapterInitializeMs` covers the whole attempt;
`adapterExecutionEvidence.timings` separates completed pin verification, browser
launch, page readiness and facade initialization. Facade initialization includes
acquisition and warmup, so it is not pure model loading. Decode/final latency is
separate on each input. Unavailable measurements stay null/unavailable.

WER uses the existing Track A normalizer and `(S + D + I) / N`, pooled by reference
word count. Track A removes fillers; the separate raw-text filler counts do not
prove acoustically annotated filler accuracy. Complete failure rows remain in
the population; an adapter/retirement failure makes the run FAIL even after good
decodes. Without approved policy and full product/metric proof, a successful
synthetic smoke remains HOLD (exit 2), never model promotion. FAIL exits 1.

The frozen package lock is unchanged. Parakeet's unchanged published MIT source
and exact ORT browser inputs are retained under
`frontend/public/models/parakeet-runtime/1.4.4-ort1.24.1/source/`.
Reproduce its single-module binding with
`node scripts/model-evaluator/build-parakeet-runtime.mjs`; verify the real native
worker/runtime with `node scripts/model-evaluator/parakeet-runtime.smoke.mjs`.
That smoke uses a tiny Identity graph and proves runtime loading, the same ORT
singleton and the real 128-bin frontend. It does not qualify speech recognition.
The Parakeet worker requires real recurrent TDT tensor/duration/state warmups
before publishing READY; Granite requires its CTC warmup. Both reject fallback.

Full candidate-weight/corpus and product journey qualification belong to Eval.
`activationReady` and production `comparisonReady` remain false for Granite and
Parakeet. Consolidating Whisper onto one runtime follows successful shared-path
qualification; both current locked Whisper runtimes remain until that evidence.

`pnpm model:evaluate` runs a **model-only corpus lane**. It does not change the product selector, activate a model, or prove an Open Mic/Focus journey. The legacy v4 browser benchmark is archived because its retired selector and fake microphone timing cannot qualify a candidate. The checked-in product default remains Private v2.

The command accepts versioned baseline, candidate, corpus, and device manifests. A model-specific adapter implements `initialize`, `decode`, `finalize`, and `dispose` in `adapter.ts`. The runner reads each WAV once, verifies WAV and Float32 PCM SHA256, gives the same PCM samples and boundaries to each arm, and alternates AB/BA order across trials. It writes one JSON report with manifest hashes and refuses to overwrite an existing path. Missing policy yields HOLD. A candidate's observed model/runtime/assets/backend must match its manifest; a silent v4→v2 fallback fails.

The corpus manifest must explicitly declare integer `trials >= 2`. Before adapter execution, the runner freezes the independent corpus × trials population with raw-reference SHA256, Track-A reference-word count and speaker cluster. It attaches that identity at dispatch and calls the accepted paired-evidence validator before comparison. Missing/duplicate/substituted rows, including the same omitted final trial in both arms, leave statistics unavailable and acceptance HOLD. Complete failed-trial rows and observed identities remain in the immutable report; disposal rejections are retained in `inputFailures`. Completeness is separate from quality, acoustic annotation, trial adequacy and policy approval.

**Retained legacy smoke manifests are outside the current qualification route.**
`baseline-v2-smoke.json` and `candidate-v2-smoke.json` select the unchanged
`private-v2-browser.ts` adapter. It uses the bare-runtime `/private-dropin.html`
page and bundled Playwright Chromium, rather than the shared `PrivateSTT` facade
and explicitly installed Chrome. These historical artifacts do not qualify the
current shared path and are not the permitted current-task run. Their presence
does not authorize that browser or execution.

For the current shared-facade baseline-versus-baseline smoke, use
`baseline-shared-v2.json` for **both** arm arguments in the command documented
under "Command-line and shared SpeakSharp modes", with a fresh output path and
the documented setup, consent and shared-host interlock prerequisites.

Using the same shared baseline manifest in both arms proves adapter execution and baseline-vs-baseline mechanics, not candidate non-inferiority. The three synthetic WAVs are one speaker cluster, lack required noisy/accented/long-take/Focus slices, and have no approved numeric policy; a successful smoke therefore returns HOLD (exit code 2). FAIL exits 1. This first increment never emits an overall PASS: even if its model-only comparison passes, missing product-path and required metrics hold acceptance. A report's transcript content is from public synthetic fixtures only; do not publish private recordings or user transcripts.

The current bounded slate is incumbent Whisper, Granite TurboCTC and Parakeet TDT. Other manifests belong to earlier comparisons; keeping them does not select those models. WebGPU needs a real-device run with a headed browser and checked GPU vendor. The local browser adapter uses `model-evaluator.local.html`, a dev-server-only page excluded from Vite's production build input; it requires `VITE_INTERNAL_BUILD=true`. The unchanged lock retains `@huggingface/transformers@4.3.0`; configured package pins are not introspected weight identity. Older v4 receipts describe the former pin-set check, not present execution. Current model-only and browser evaluators reject retired v4 candidates; do not run the historical manifests. Moonshine's model/revision also come from configured pins because its runtime does not introspect them; its pinned loader verifies downloaded bytes.

Current scope: pooled and per-slice WER, paired cluster-bootstrap upper bounds, model/input identity, finalized decode latency, audio duration and real-time factor. Each completed transcript records the shipping coachable-filler regex count, the same count on its human reference, and detected keys. This is **final-transcript detection**, not a human-annotated contextual filler score or the product's interim/final counting path.

Filler counting consumes raw final strings before Track-A normalization. Known-string controls distinguish coachable um/uh totals from all-key discourse-marker counts (for example `so`). The retained diagnostic finals already omit um/uh. Audible um/uh in the exact hash-bound input must be verified before assigning that loss to decoding; a written TTS reference alone does not prove acoustic realization.

This successor reconciles retained #1567 source `6846c01e` with current main and accepted validator `0e1be5a5`; it is the sole #1565 integration route. Latest Research `6bab65f` portable source/API/READINESS/69-test delta remains unverified and is not claimed integrated. The repository also records older Library v3 `254b8af5`/53 tests and historical `04cc204c`/31 tests; neither substitutes for that latest delta. PM preparation `ed919f52` is a proposal, not numeric approval. Its zero-reference/silence, failure-denominator, speaker-block/familywise and required-slice rules still need explicit statistical integration before full qualification. The legacy comparator is retained with those limitations, not certified by these new completeness tests.

The browser adapters disable the page's HTTP cache and record model-asset response bytes and the request window visible to Playwright. Dedicated-worker cache state is unproven, and a v4 worker can fetch assets absent from that browser-level counter. For v4, use the separate `workerAcquisition` receipt for model fetch time and coverage; its `completeness`, `reasonCode`, and `unobservableReason` must accompany any reported number. Cross-origin responses without Timing-Allow-Origin can hide byte sizes, so null bytes are not zero. Neither request window isolates network transfer from gaps between requests. Total adapter initialization includes browser launch and asset verification, including elapsed time on failed attempts; it is **not** pure model-load time.

The runner marks first useful partial, isolated cold model load, persistent cache size, browser/worker memory, and product start-stop-next-take as unavailable. Focus keyword coverage, a complete multi-speaker/slice corpus, and separate Open Mic/Focus browser proof remain required before accepting a model. A corpus assembled only from the smoke fixtures cannot produce PASS. Policy margins require Product Owner acceptance before a real candidate run; do not tune them from observed results.

## Meaning models and the results table

```bash
F=tests/evidence/fixtures/model-evaluator
pnpm model:evaluate --baseline $F/meaning-shipped.json --candidate $F/meaning-shipped.json \
  --corpus $F/corpus-meaning.json --device $F/device-local-wasm.json --speech-report speech.json --out meaning.json
```

`--table` prints one table from finished speech reports. It refuses reports made with other recordings, scoring rules, code or
device setup, so numbers that can't be compared never share a table:

```bash
pnpm model:evaluate --table speech.json other-speech.json
```

Recordings of real people stay under `.cache/model-evaluator/`, which git ignores. Never commit one, or a report made from one.
