#!/bin/bash
# Renders initUh/midUh/initAh/initUm/none clips for Samantha, Daniel and Eddy (macOS say + ffmpeg). Usage: make-voice-controls.sh <out-dir>
set -euo pipefail
OUT="$1"
mkdir -p "$OUT"
cd "$OUT"
mk() {
  voice="$1"; tag="$2"; name="$3"; text="$4"
  say -v "$voice" -r 150 -o "$tag-$name.aiff" "$text"
  ffmpeg -loglevel error -y -i "$tag-$name.aiff" -ar 16000 -ac 1 -sample_fmt s16 "$tag-$name.wav"
  rm -f "$tag-$name.aiff"
}
for pair in "Samantha:sam" "Daniel:dan" "Eddy (English (US)):eddy"; do
  voice="${pair%%:*}"; tag="${pair##*:}"
  mk "$voice" "$tag" initUh "Uh, I propose a shared board showing each task's owner and due date."
  mk "$voice" "$tag" midUh "I propose, uh, a shared board showing each task's owner and due date."
  mk "$voice" "$tag" initAh "Ah, I propose a shared board showing each task's owner and due date."
  mk "$voice" "$tag" initUm "Um, I propose a shared board showing each task's owner and due date."
  mk "$voice" "$tag" none "I propose a shared board showing each task's owner and due date."
done
ls
