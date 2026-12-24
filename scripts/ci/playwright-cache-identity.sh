#!/usr/bin/env bash
# Nightly cut (c), the PM's review of set 1: the identity that the Playwright caches are keyed on.
#
# Writes to $GITHUB_OUTPUT (or stdout when unset):
#   version=<ImageOS>-<ImageVersion>   the runner image (the apt bundle key, ci.yml deps-prep's, uses only this)
#   playwright=<x.y.z>                 the ONE playwright-core version pinned in the lockfile; that version fixes the
#                                      Chromium build `playwright install chromium` fetches (playwright-core browsers.json)
# The Chromium key is pw-chromium-<os>-<arch>-<version>-pwcore<playwright>-<hash of pnpm-lock.yaml>, built in the workflow
# expressions from these two outputs. A missing or unknown part writes nothing for it, so no key is guessed: the restore
# (and the warm job's lookup) is skipped and the network install runs as today. Reads only the runner's own environment
# and the checked-out lockfile; installs nothing.
set -euo pipefail

LOCK="${1:-pnpm-lock.yaml}"
emit() { if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1" >> "$GITHUB_OUTPUT"; else echo "$1"; fi; }

if [ -n "${ImageVersion:-}" ] && [ "${ImageVersion}" != "unknown" ]; then
  emit "version=${ImageOS:-unknown}-${ImageVersion}"
else
  echo "[cache] no runner image identity: no Playwright cache key; the network path runs" >&2
fi

core=""
if [ -f "$LOCK" ]; then
  # Package entries look like `  playwright-core@1.57.0:` (packages) and `  playwright-core@1.57.0: {}` (snapshots).
  core="$(sed -nE 's/^  playwright-core@([0-9]+\.[0-9]+\.[0-9]+):.*$/\1/p' "$LOCK" | sort -u)"
fi
count="$(printf '%s' "$core" | grep -c . || true)"
if [ "$count" = "1" ]; then
  emit "playwright=${core}"
else
  echo "[cache] lockfile pins ${count} playwright-core versions (need exactly 1): no Chromium cache key; the network path runs" >&2
fi
