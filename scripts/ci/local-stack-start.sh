#!/usr/bin/env bash
# Start this run's disposable Supabase stack with production's reviewed #29 baseline (test stacks only).
# The installed migrations are never edited: #29 and every later migration are held aside in a temporary folder while
# `supabase start` applies the earlier ones, put back byte for byte, then the test baseline is set, the UNCHANGED
# production preflight must pass, and `supabase migration up` applies #29 and the rest in order through the CLI ledger.
# Usage: local-stack-start.sh <supabase start flags...>   (needs SUPABASE_WORKDIR and LOCAL_STACK_PROJECT)
set -euo pipefail
: "${SUPABASE_WORKDIR:?}" "${LOCAL_STACK_PROJECT:?}"
# Only this run's disposable stack: a run-unique project id, and the one the stack's config was given.
[[ "$LOCAL_STACK_PROJECT" =~ ^(billing-local-stack-[0-9]{1,20}-[0-9]{1,6}|j1d-smoke-([0-9]{1,20}-[0-9]{1,6}|local-[0-9]{14}))$ ]] || { echo '::error::Not a run-unique disposable stack project; refusing to start.'; exit 1; }
grep -qx "project_id = \"$LOCAL_STACK_PROJECT\"" "$SUPABASE_WORKDIR/supabase/config.toml" || { echo "::error::The stack config is not this run's project; refusing to start."; exit 1; }
readonly HOLD_FROM=20261224025117
readonly HELD_FIRST="${HOLD_FROM}_goal_sync_weekly_column_grant_29.sql"
readonly PREFLIGHT_PASS='goal-sync-preflight=pass; existing RLS and no end-user grants verified'
migrations="$SUPABASE_WORKDIR/supabase/migrations"
# Portable (GNU and BSD/macOS): no GNU-only flags; sha256sum where present, else shasum -a 256.
digest() { if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }
folder_digest() { (cd "$migrations" && for f in *; do printf '%s %s\n' "$f" "$(digest < "$f")"; done) | digest; }
[ -f "$migrations/$HELD_FIRST" ] || { echo "::error::#29 ($HELD_FIRST) not found; refusing to start."; exit 1; }
before="$(folder_digest)"
hold="$(mktemp -d)"
# Put every held file back. Never overwrite: a same-named file back in the folder is a loud failure, and the held copy stays.
restore() {
  local file name failed=0
  for file in "$hold"/*.sql; do
    [ -e "$file" ] || continue
    name="$(basename "$file")"
    if [ -e "$migrations/$name" ]; then echo "::error::Cannot put back $name: a file of that name is already in the migrations folder."; failed=1; continue; fi
    mv -- "$file" "$migrations/$name" || failed=1
  done
  if [ "$failed" != 0 ]; then echo "::error::Held migrations were not all put back; they remain in $hold."; return 1; fi
  rmdir "$hold"
}
# Put back, then prove every original migration byte is as it was, on success AND on any failure. A mismatch is exit 70.
put_back() {
  restore || return 1
  [ "$(folder_digest)" = "$before" ] || { echo '::error::The migrations folder does not match its original bytes.'; return 1; }
}
on_exit() { local status=$?; trap - EXIT; put_back || exit 70; exit "$status"; }
trap on_exit EXIT
# The CLI applies <digits>_name.sql files in file-name (C collation) order: hold #29 and every file named after it.
for file in "$migrations"/*.sql; do
  name="$(basename "$file")"
  if [[ "$name" =~ ^[0-9]+_ ]] && ! LC_ALL=C bash -c '[[ "$1" < "$2" ]]' _ "$name" "$HELD_FIRST"; then mv -- "$file" "$hold/"; fi
done
[ -f "$hold/$HELD_FIRST" ] || { echo '::error::#29 was not held aside; refusing to start.'; exit 1; }
supabase start --workdir "$SUPABASE_WORKDIR" "$@"
trap - EXIT
put_back || exit 70
db="supabase_db_${LOCAL_STACK_PROJECT}"
# The baseline runs only in this run's own database container, named and labelled for this project.
owner="$(docker container inspect --format '{{.Name}} {{index .Config.Labels "com.supabase.cli.project"}}' "$db")" || owner=''
[ "$owner" = "/$db $LOCAL_STACK_PROJECT" ] || { echo "::error::The database container is not this run's disposable stack; no baseline was set."; exit 1; }
docker exec -i "$db" psql -U postgres -X -v ON_ERROR_STOP=1 -qtA < scripts/goal-sync-test-baseline.sql
preflight="$(docker exec -i "$db" psql -U postgres -X -v ON_ERROR_STOP=1 -qtA < scripts/goal-sync-db-preflight.sql)"
[ "$(printf '%s\n' "$preflight" | tail -n 1)" = "$PREFLIGHT_PASS" ] || { echo '::error::The #29 production preflight did not pass on the test baseline.'; exit 1; }
supabase migration up --workdir "$SUPABASE_WORKDIR" --local
echo "Stack started at production's #29 baseline; held migrations applied in order."
