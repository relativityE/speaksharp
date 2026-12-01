# Reference decode with NVIDIA Parakeet TDT 0.6B v3 (pure STT, not LLM) using the app's PINNED int8 ONNX files
# (frontend/src/services/transcription/engines/parakeet/assetPins.json) and onnx-asr. Offline only.
# Usage: python -I parakeet-reference.py <local-model-dir with the 4 pinned files> <wav>...
import os, sys
os.environ["HF_HUB_OFFLINE"] = "1"
model_dir = sys.argv[1]; wavs = sys.argv[2:]
need = ["encoder-model.int8.onnx", "decoder_joint-model.int8.onnx", "vocab.txt", "config.json"]
if not os.path.isdir(model_dir) or any(not os.path.isfile(os.path.join(model_dir, n)) for n in need):
    sys.exit(f"refusing: {model_dir!r} must be a local directory holding {need}")
import json, re, time
import onnx_asr
m = onnx_asr.load_model("nemo-parakeet-tdt-0.6b-v3", model_dir, quantization="int8")
count = lambda k, t: len(re.findall(r"\b%s+\b" % k, t, re.I))
for w in wavs:
    t0 = time.time(); t = str(m.recognize(w)).strip()
    print(json.dumps({"f": os.path.basename(w), "ms": int((time.time() - t0) * 1000), "uh": count("uh", t), "um": count("um", t),
                      "ah": count("ah", t), "words": len(t.split()), "text": t}), flush=True)
