#!/usr/bin/env bash
# Nightly cut (c), the PM's review of set 1: use a restored Chromium download only on an EXACT key match.
#
# WHY. actions/cache/restore looks a key up by prefix as well as exactly, even with no restore-keys, so a cache saved under a
# longer key that starts with ours can be restored into the browser directory. `playwright install chromium` then finds a
# browser build already in place and downloads nothing, so it would run binaries this run never proved. The restore step's
# cache-hit output is 'true' only for an exact match; this script turns everything else into a clean miss.
#
# CONTRACT (inputs come only from the environment and one argument; nothing is read from a workflow expression here)
#   CACHE_HIT    actions/cache/restore outputs.cache-hit
#   PRIMARY_KEY  actions/cache/restore outputs.cache-primary-key (the key this run asked for)
#   MATCHED_KEY  actions/cache/restore outputs.cache-matched-key (empty when nothing was restored)
#   $1           the browser cache directory; it must be a .cache/ms-playwright directory
#   * nothing restored                      -> exact=false, nothing removed (the network install runs as today)
#   * cache-hit true AND matched == primary -> exact=true, kept
#   * anything else that restored something -> exact=false, that one directory is removed (a clean miss), so the
#                                              pinned Chromium is installed from the network by the next step
# It writes `exact=true|false` to $GITHUB_OUTPUT when set. It installs nothing itself.
set -euo pipefail

DIR="${1:?usage: playwright-cache-exact.sh <browser-cache-dir>}"
case "$DIR" in
  */.cache/ms-playwright) ;;
  *) echo "::error::refusing to treat '$DIR' as the disposable Playwright browser cache" >&2; exit 2 ;;
esac

out() { if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "exact=$1" >> "$GITHUB_OUTPUT"; fi; }

HIT="${CACHE_HIT:-}"
PRIMARY="${PRIMARY_KEY:-}"
MATCHED="${MATCHED_KEY:-}"

if [ -z "$MATCHED" ]; then
  echo "[cache] chromium: miss (nothing restored); the pinned Chromium is installed from the network"
  out false
  exit 0
fi
if [ "$HIT" = "true" ] && [ -n "$PRIMARY" ] && [ "$MATCHED" = "$PRIMARY" ]; then
  echo "[cache] chromium: exact hit ($PRIMARY)"
  out true
  exit 0
fi
echo "[cache] chromium: restored key is not the exact key (cache-hit='$HIT'); discarding $DIR as a clean miss"
rm -rf -- "$DIR"
out false
