#!/usr/bin/env bash
# #8 pilot, draft lane only: handle the pilot tests in <affected.txt> (reuse or run traced) and leave the rest in it.
#
#   usage: draft-test-reuse.sh <workflow file> <affected.txt> [<job that makes the receipts>]
#   env:   GH_TOKEN, GITHUB_REPOSITORY, RUNNER_TEMP, PILOT_PR, PILOT_HEAD_SHA
#
# Receipts come only from finished pull_request runs of the same workflow, in this repository, for this pull request, on
# an ancestor of this head, whose one receipt-making job succeeded in that same attempt. The run as a whole is not asked:
# merge-qualification fails every draft run on purpose, so no draft run is ever a success. Any problem finding them, or
# installing the tracer, means the tests run. Exits non-zero only when a pilot test ran and failed; if the pilot itself
# breaks, <affected.txt> is left as it was.
set -euo pipefail
workflow="$1"; affected="$2"; job="${3:-draft-checks}"
prior="$RUNNER_TEMP/draft-receipts"; fresh="$RUNNER_TEMP/draft-receipts-fresh"
mkdir -p "$prior" "$fresh"

sudo timeout -k 30 120 apt-get install -y --no-install-recommends strace >/dev/null 2>&1 \
  || echo "::warning::strace is unavailable; pilot tests take the ordinary run"

runs="$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/$workflow/runs" \
  -f event=pull_request -f status=completed -f branch="${GITHUB_HEAD_REF:-}" -f per_page=20 \
  --jq ".workflow_runs[] | select(.head_repository.full_name == \"$GITHUB_REPOSITORY\") | select(any(.pull_requests[]; .number == ${PILOT_PR:-0})) | \"\(.id) \(.run_attempt) \(.head_sha)\"" 2>/dev/null)" || runs=""
found=0
while read -r id attempt sha; do
  [[ "$id" =~ ^[0-9]+$ && "$attempt" =~ ^[0-9]+$ && "$sha" =~ ^[0-9a-f]{40}$ ]] || continue
  git merge-base --is-ancestor "$sha" "$PILOT_HEAD_SHA" 2>/dev/null || continue
  made="$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/runs/$id/attempts/$attempt/jobs" -f per_page=100 \
    --jq "[.jobs[] | select(.name == \"$job\") | .conclusion] | join(\",\")" 2>/dev/null)" || continue
  [[ "$made" == success ]] || continue
  gh run download "$id" --repo "$GITHUB_REPOSITORY" --name "draft-test-receipts-$attempt" --dir "$prior/$id-$attempt" >/dev/null 2>&1 || continue
  found=$((found + 1)); [[ "$found" -lt 3 ]] || break
done <<< "$runs"
echo "Earlier runs with receipts for this pull request: $found"

code=0
node scripts/ci-affected-tests-proof.mjs pilot "$prior" --affected "$affected" --remaining "$affected.rest" --fresh "$fresh" || code=$?
case "$code" in
  0) mv "$affected.rest" "$affected" ;;
  3) echo "::error::a pilot test failed"; exit 1 ;;
  *) rm -f "$fresh"/*.json; echo "::warning::the reuse pilot stopped (exit $code); every affected test takes the ordinary run" ;;
esac
