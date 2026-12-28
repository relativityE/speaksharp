#!/usr/bin/env bash
# RWT two-product journey — SYNTHETIC (macOS TTS) speech fixtures for the automated rehearsal suites.
#
# These drive the real browser's fake microphone (Chromium --use-file-for-fake-audio-capture). They are
# SYNTHETIC: a TTS voice reading the PO's public RWT scripts, for the product FLOW (model download, recording,
# Stop/save, coaching, Analytics/PDF, feedback, Focus Points setup and point coverage) and the Open Mic per-word
# filler rows. Offline (2026-11-11), whisper-base.en heard this voice's "uh" as "uh" mid-sentence but as "Ah" (or
# dropped it) sentence-initially, for the same audio token; see knownFixtureLimits in the manifest. A separate
# human recording observation also applies; it must never be committed to this public repository.
#
# Chromium LOOPS its fake-audio file, so each fixture ends with TRAILING_SILENCE_S of silence and the suites
# stop recording inside that silence — the speech is heard exactly once.
#
# Regenerate (macOS only): bash tests/fixtures/rwt/generate-rwt-tts-fixtures.sh
# Then update the sha256 values in rwt-fixtures.manifest.json (the suites refuse a checksum mismatch).
set -euo pipefail
cd "$(dirname "$0")"
VOICE=Samantha
RATE=150
TRAILING_SILENCE_S=15

OPEN_MIC="Good morning. Today I want to explain a change to how our team schedules work. Um, deadlines live in different places, which makes updates easy to miss. Uh, I propose a shared board showing each task's owner and due date. We will pilot it with one team for two weeks. Um, each morning the board will highlight work due soon. You know, that gives us time to ask for help before a deadline passes. Uh, every Friday we will review which reminders helped. Um, success means fewer missed deadlines and less time asking for status. If the pilot works, we will invite a second team. Uh, I will share the results and ask for feedback before expanding. Um, everyone should know what comes next and who can help."

FOCUS_POINTS="Here is our plan for a better weekly handoff. One team will try the shared board for two weeks before anyone else uses it. We need it because updates are spread over too many tools and keep getting lost. People cannot tell which changes matter, and we sometimes find out about a deadline too late. On the board, every task has an owner and a due date. Daily reminders show what is coming up, and teammates know who to ask for help. To see if it works, we will track how many deadlines we miss and how much time goes into asking for status. A Friday review will compare those numbers with earlier weeks. If they improve and the team finds the board useful, we will invite another team."

# Dev fixture for the partial / absent states (not the PO script): points 2 and 1 in full, point 3 only partly said (one team, no
# duration), point 4 never mentioned. Like FOCUS_POINTS it says every point in other words, in another order and without
# first/second/third (PO 2026-12-27), so only the meaning check can mark it (tests/unit/rwtPartialFixtureMatcher.test.ts).
FOCUS_POINTS_PARTIAL="Here is our plan for a better weekly handoff. On one shared board, every task will have an owner and a deadline, so teammates know who to ask for help. We need it because updates are spread over too many tools and keep getting lost. One team will try the board before anyone else uses it. Thanks for listening."

make() { # name text
  say -v "$VOICE" -r "$RATE" -o "$1.aiff" "$2"
  ffmpeg -loglevel error -y -i "$1.aiff" -af "apad=pad_dur=${TRAILING_SILENCE_S}" -ar 16000 -ac 1 -sample_fmt s16 -bitexact -map_metadata -1 "$1.wav"
  rm -f "$1.aiff"
  printf '%s  %s  speech+silence=%ss\n' "$(shasum -a 256 "$1.wav" | cut -c1-64)" "$1.wav" "$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$1.wav")"
}
make open_mic_tts "$OPEN_MIC"
make focus_points_tts "$FOCUS_POINTS"
make focus_points_partial_tts "$FOCUS_POINTS_PARTIAL"
