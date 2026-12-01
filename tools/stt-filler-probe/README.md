# Private STT filler probe (offline)

Reproduces how the shipped Private speech model (`frontend/public/models/whisper-base.en`, `@xenova/transformers`, the worker's
decode options) transcribes the filler "uh" depending on where it falls in a sentence. Local only: remote model loading is
disabled, nothing is downloaded, and no product code runs. Findings and decisions live in the tracking PR, not here.

## Run (macOS; needs `say`, `ffmpeg`, Python 3, and the repository's installed dependencies)

```bash
mkdir -p /tmp/stt-probe && cd /tmp/stt-probe
<repo>/tools/stt-filler-probe/make-clips.sh          # clips/t_*.wav (filler first) and voices/<Voice>_Uh(h).wav (filler mid-sentence)
python3 -I <repo>/tools/stt-filler-probe/splice.py   # splice_A..D: the same audio moved between sentence positions
node <repo>/tools/stt-filler-probe/transcribe.mjs <repo> clips/*.wav voices/*.wav splice_*.wav
node <repo>/tools/stt-filler-probe/prompt.mjs <repo> clips/t_uh.wav clips/t_ah.wav splice_A_midUh_at_start.wav   # decoding prompts
```

`transcribe.mjs` options: `MODEL_ID` / `MODEL_DIR` to compare another locally available model, `ANTILOOP=1` for the anti-loop
decode settings. `prompt.mjs` option: `BEAMS=5` for beam search.

The splice offsets in `splice.py` were measured on the original 2026-11-11 Samantha clips (silence detection at -40 dB). Freshly
rendered clips can differ slightly; check the token boundaries before relying on the splices.

## J1.b layer-by-layer evidence scripts (added 2026-12-01)

**Test setup and fairness limits: see [`TEST-SETUP.md`](TEST-SETUP.md)** (identical inputs and hashes, what was held constant, per-model runtime differences, limits).

Offline and local only. No audio, model weights or meeting-corpus data are committed; regenerate the clips and point the scripts
at local files. Results and their limits are recorded in the tracking PR and the release-status evidence review, not here.

| Script | Layer it isolates |
|---|---|
| `make-voice-controls.sh <out>` | Renders `initUh`, `midUh`, `initAh`, `initUm`, `none` clips for three macOS voices (genuine ah/um and no-filler controls). |
| `decode-v2-dir.mjs <repo> <dir>` | Raw shipping runtime (`@xenova/transformers` v2, q8) with product window/stride/timestamp options. |
| `decode-v4.mjs <repo> <model> <path/> '<dtype>' <wav>…` | Same audio through the v4 runtime; also works for other locally cached models. |
| `filler-class-mass.mjs <repo> <wav>…` | First-token probability per filler class, summed across spellings (tests the "vote-splitting" hypothesis). |
| `filler-class-decode.mjs <repo> plain\|class <wav>…` | Full greedy decode with and without class aggregation; `DIAG=1` prints filler mass vs best word. |
| `prompted-decode-v4.mjs <repo> <wav>…` | Paired plain vs disfluency-prompted decode (prompt via `decoder_input_ids`). |
| `formants.mjs <wav>…` | Whisper-independent LPC formants of the first voiced segment (a cross-check, not phonetic ground truth). |
| `whispercpp-reference.sh <ggml-base.en.bin> <wav>…` | Independent runtime and FP16 weights (whisper.cpp); needs an approved local install and model download. |
| `qwen3-asr-reference.py <local-model-dir> <wav>…` | LLM-based open-weight ASR comparison (Qwen3-ASR; data point only, out of product scope). Offline-enforced: refuses remote model ids. Needs an approved venv install and an approved, already-downloaded model directory. |
| `parakeet-reference.py <local-model-dir> <wav>…` | NVIDIA Parakeet TDT 0.6B v3 (pure STT) on the app's pinned int8 files (`engines/parakeet/assetPins.json`) via `onnx-asr`; offline-only, refuses a directory missing the four pinned files. Needs an approved venv install and model download (~670 MB). Not the app's browser runtime. |
| `app-path-harness.vitest.ts.txt` | Copy to `frontend/src/services/transcription/modes/__tests__/` (drop `.txt`) and run with `-t "J1.b fillers"`: real `PrivateWhisper` + real q8 model through `buildWhisperDecodeOptions(effectiveCandidate())`. It mocks `PrivateSTT`, feeds predecoded 16 kHz frames into the mic seam and uses fake timers, so it does NOT cover the browser worker/capture path, persisted metrics or coaching. |
| `counter-positive-control.vitest.ts.txt` | Copy to `frontend/src/utils/__tests__/`: `countFillerWords` counts `Uh,` as one `uh`. |

Local runs need `TMPDIR` without symlinks (`export TMPDIR=$(cd "$TMPDIR" && pwd -P)`) and the repository's installed dependencies.
Prompted and class-aggregated decoding are research probes only; neither met its pre-registered criteria.
