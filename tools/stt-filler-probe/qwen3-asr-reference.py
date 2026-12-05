# Reference decode with Qwen3-ASR (LLM-based ASR, open weights) — a comparison data point only; LLM-based ASR is out of
# scope for the product (private STT, not LLMs). Needs an approved isolated venv with `pip install qwen-asr` and an
# approved, already-downloaded LOCAL model directory (Qwen3-ASR-0.6B is ~1.8 GB). Offline only: refuses remote ids.
# Usage: python -I qwen3-asr-reference.py <local-model-dir> <wav>...
import os, sys
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
model_dir = sys.argv[1]
wavs = sys.argv[2:]
if not os.path.isdir(model_dir) or not os.path.isfile(os.path.join(model_dir, "config.json")):
    sys.exit(f"refusing: {model_dir!r} is not an existing local model directory (remote ids are not allowed)")

import json, re, time
import torch
from qwen_asr import Qwen3ASRModel
m = Qwen3ASRModel.from_pretrained(model_dir, dtype=torch.float32, device_map="cpu", max_inference_batch_size=1,
                                  max_new_tokens=512, local_files_only=True)
count = lambda k, t: len(re.findall(r"\b%s+\b" % k, t, re.I))
for w in wavs:
    t0 = time.time()
    t = m.transcribe(audio=w, language="English")[0].text.strip()
    print(json.dumps({"f": os.path.basename(w), "ms": int((time.time() - t0) * 1000), "uh": count("uh", t),
                      "um": count("um", t), "ah": count("ah", t), "words": len(t.split()), "text": t}), flush=True)
