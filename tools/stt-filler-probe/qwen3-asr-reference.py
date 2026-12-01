# Reference decode with Qwen3-ASR (LLM-based ASR, open weights). Needs an approved isolated venv with `pip install qwen-asr`
# and a model download (Qwen/Qwen3-ASR-0.6B is ~1.8 GB on disk). Usage: python -I qwen3-asr-reference.py Qwen/Qwen3-ASR-0.6B <wav>...
import sys, re, time, json, os, torch
from qwen_asr import Qwen3ASRModel
model_id = sys.argv[1]; wavs = sys.argv[2:]
m = Qwen3ASRModel.from_pretrained(model_id, dtype=torch.float32, device_map="cpu", max_inference_batch_size=1, max_new_tokens=512)
c = lambda k, t: len(re.findall(r'\b%s+\b' % k, t, re.I))
for w in wavs:
    t0 = time.time(); r = m.transcribe(audio=w, language="English")[0]; t = r.text.strip()
    print(json.dumps({"f": os.path.basename(w), "ms": int((time.time()-t0)*1000), "uh": c("uh", t), "um": c("um", t), "ah": c("ah", t), "words": len(t.split()), "text": t}), flush=True)
