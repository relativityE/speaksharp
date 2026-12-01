# How the STT filler comparison was run (2026-12-01)

Applies to the "Candidate summary: Whisper vs Parakeet vs Qwen" and per-clip tables in the tracking PR. Offline, one machine,
no network during decoding, no product code changed, no hosted run.

## 1. Question

Does each speech model write the filler the speaker actually said ("uh", "um", "ah") on the same audio, without inventing
fillers or losing ordinary words?

## 2. Inputs: byte-identical for every model

All inputs are 16 kHz, mono, 16-bit PCM WAV. Every model decoded the **same files** (SHA-256 prefixes below), **21 inputs** in all. Coverage: Whisper base.en and Parakeet ran all 21; whisper.cpp and distil-small.en ran 18 (not the three "So, uh," clips, added later); Qwen ran 4.

| Set | Files | How produced | Truth labels |
|---|---|---|---|
| Voice controls | 15 clips: `{sam,eddy,dan}-{initUh,midUh,initAh,initUm,none}.wav` | `make-voice-controls.sh`: macOS `say -r 150` with voices Samantha, Eddy, Daniel, then `ffmpeg -ar 16000 -ac 1 -sample_fmt s16`. Text: "Uh, / Ah, / Um, I propose a shared board showing each task's owner and due date."; mid: "I propose, uh, a shared board…"; none: no filler | the scripted text |
| "So, uh," | 3 clips: `{Sam,Edd,Dan}-souh.wav` | same voices and rate; "So, uh, I propose a shared board showing each task's owner." | scripted |
| J1.b fixture | `tests/fixtures/rwt/open_mic_tts.wav` (`7f4d6bb6073b580a…`, 60.65 s) | canonical repo fixture, unchanged | script: um 4, uh 3, you know 1 |
| No-filler fixture | `tests/fixtures/rwt/focus_points_tts.wav` (`528cac3c11ca5cd1…`) | canonical repo fixture, unchanged | 0 fillers |
| Real speech | AMI TS3007a Mix-Headset 12:48–13:44 (`549b217b1529af2e…`, 56.0 s) | HTTP Range excerpt of the CC BY 4.0 AMI corpus (PO-approved, local only, not committed) | AMI manual transcript, every segment starting in 768–824 s: **uh 11, um 1, ah 2** (+ oh 1, hmm 1) |

Clip hashes (SHA-256, first 16 hex): dan-initAh `a4de824c…`, dan-initUh `fff71247…`, dan-initUm `f3b09414…`, dan-midUh `723a6484…`,
dan-none `c0275c05…`, eddy-initAh `41fc724f…`, eddy-initUh `2f40d765…`, eddy-initUm `d16b617e…`, eddy-midUh `f2994f14…`,
eddy-none `9cb4fe2b…`, sam-initAh `a68aa408…`, sam-initUh `9f52fbce…`, sam-initUm `7e5883b8…`, sam-midUh `dc48630b…`,
sam-none `69d4b4a3…`, Dan-souh `80d418c8…`, Edd-souh `69093e19…`, Sam-souh `9842ecda…`.

## 3. What was held constant

- **Same audio files** for every model (above), never re-rendered between models.
- **Same scoring rule** for every model: on the model's final text, case-insensitive whole-word counts of `uh+`, `um+`, `ah+`
  (regex `\b(uh+|um+|ah+)\b`), plus a word count (whitespace split). No relabelling, no normalisation of "ah" to "uh", no manual
  correction.
- **Same truth labels** (script text; AMI manual transcript), fixed before any candidate ran.
- **No prompts or hints** to any model (the separate prompted-decode probe is reported on its own and was not used for the
  candidate table). English only (`language="English"` where the toolkit requires it).
- **Same machine:** Apple M2, 8 GB RAM, macOS 27.2.1, CPU only. One decode per file per model; no retries, no cherry-picking.
- **Offline:** each loader refuses remote model ids / requires local files (`allowRemoteModels = false`, `HF_HUB_OFFLINE=1`,
  `local_files_only`).
- **Model files verified:** Whisper and distil from the repository's model directory; Parakeet from the four files pinned in
  `frontend/src/services/transcription/engines/parakeet/assetPins.json` (SHA-256 matched all four); whisper.cpp
  `ggml-base.en.bin` sha256 `a03779c8…d002`.

## 4. What differed per model, and why

Each model ran in the reference runtime closest to how it would actually be used. These are the known asymmetries.

| Model | Weights / precision | Runtime | Decode settings |
|---|---|---|---|
| Whisper base.en (shipping) | repo `frontend/public/models/whisper-base.en`, q8 | `@xenova/transformers` 2.17.2 (the shipping runtime), Node 22.12 | product options from `buildWhisperDecodeOptions`: 30 s window, 5 s stride when ≥ 30 s (0 below), timestamps on, greedy. Also run through unmodified `PrivateWhisper` at `e9beb6a6` (`app-path-harness`): same counts |
| whisper.cpp base.en | `ggml-base.en.bin`, FP16 | whisper.cpp 1.9.6 (Homebrew) | greedy (`-bs 1 -bo 1 -nf`) **and** default beam 5; identical filler counts |
| distil-small.en | repo-cached, q4 decoder / FP32 encoder | `@huggingface/transformers` 4.2.0 | same 30 s / 5 s / timestamps options |
| NVIDIA Parakeet TDT 0.6B v3 | app-pinned int8 ONNX (~670 MB) | `onnx-asr` 0.12.0 + onnxruntime 1.32.0 (Python venv) — **not** the app's browser WASM runtime (`parakeet.js` 1.4.4) | whole-file recognition, toolkit defaults |
| Qwen3-ASR-0.6B | `Qwen/Qwen3-ASR-0.6B`, FP32 (~1.8 GB) | `qwen-asr` 0.0.6, torch 2.15, transformers 4.57.6 (Python venv) | whole-file, `language="English"`, `max_new_tokens=512` |

## 5. Limits of fairness (read before drawing conclusions)

1. **Runtimes and precision differ** (q8, FP16, q4, int8, FP32). A model could score differently in another runtime or
   precision. Whisper was checked in two runtimes and two precisions with the same result; the others were run once.
2. **Long-audio handling differs:** Whisper uses 30 s windows with 5 s stride; Parakeet and Qwen take the whole file through
   their toolkit's own segmentation. Short clips (≤ 5 s) are a single window for every model.
3. **Parakeet did not run in the app's browser runtime**, so its speed and memory are not representative; speed is excluded
   from the comparison for every model.
4. **Qwen ran on 4 of the 21 inputs** (Daniel: initial Ah, Uh, Um, mid uh) before the run was stopped; it is also out of scope
   (LLM-based). Its row is indicative only.
5. **Synthetic voices are not real users;** three macOS voices at one rate. The AMI excerpt is one 56-second, one-meeting
   development sample that was looked at before some probes, so it is **not** held-out validation.
6. **One run per model;** no repeat runs or confidence intervals. Small counts (e.g. 6 of 11) carry wide uncertainty.
7. **Not browser parity:** none of these runs reproduces the hosted browser capture path. The hosted J1.b receipts show
   5 um / 0 uh / 2 ah vs 4 / 0 / 3 offline; that one-label shift is unexplained.

## 6. Reproduce

```bash
make-voice-controls.sh <out-dir>                                   # regenerate the 15 voice clips
node decode-v2-dir.mjs <repo-root> <wav-dir>                        # Whisper base.en, shipping runtime + options
whispercpp-reference.sh <ggml-base.en.bin> <wav>...                 # whisper.cpp FP16 (approved install required)
node decode-v4.mjs <repo-root> distil-small.en <models/> '{"encoder_model":"fp32","decoder_model_merged":"q4"}' <wav>...
python -I parakeet-reference.py <dir with the 4 pinned files> <wav>...   # approved venv + download required
python -I qwen3-asr-reference.py <local Qwen3-ASR-0.6B dir> <wav>...      # approved venv + download required
```

App-path check: copy `app-path-harness.vitest.ts.txt` into `frontend/src/services/transcription/modes/__tests__/` (drop `.txt`)
and run it with `-t "J1.b fillers"`.

Raw outputs (`whispercpp-out.txt`, `distil-out.jsonl`, `parakeet-out.jsonl`, `qwen-0.6b-out.jsonl`, `app-path-main2.json`,
`prompt-test-out.jsonl`) are kept in the local evidence package, not committed, because they include transcribed corpus text.
