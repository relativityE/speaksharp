#!/bin/bash
# Independent reference decode with whisper.cpp (different runtime, FP16 ggml weights) on the same WAVs.
# Needs a local whisper.cpp install (Homebrew formula whisper-cpp) and ggml-base.en.bin from the whisper.cpp model repository
# (sha256 a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002). Both are downloads: get approval first.
# Usage: whispercpp-reference.sh <ggml-base.en.bin> <wav>...
set -euo pipefail
MODEL="$1"; shift
for mode in greedy beam5; do
  if [ "$mode" = greedy ]; then ARGS=(-bs 1 -bo 1 -nf); else ARGS=(); fi
  for w in "$@"; do
    text=$(whisper-cli -m "$MODEL" -f "$w" -nt -np ${ARGS[@]+"${ARGS[@]}"} 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g')
    echo "$mode|$(basename "$w")|$text"
  done
done
