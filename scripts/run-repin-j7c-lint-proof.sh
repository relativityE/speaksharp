#!/usr/bin/env bash
# The J7.c repair's Production lint failure, REPRODUCED and then ELIMINATED, with the same lint command and the same gate.
#
# Applying 20261217140000 (run 50096057025) installed the repair and passed its read-only postflight, but failed the
# exact-apply lint gate: `supabase db lint --schema public --level warning` (plpgsql_check over every plpgsql function)
# reported two new 42804 "target type is different type than source type" warnings on
# public.repin_run_owned_start_recovery_j7c_v1, at its CONSTANT timestamptz window bounds initialised from untyped string
# literals, and `exact-migration-gate.mjs lint-delta` refused them. This replays the product migration chain on a throwaway
# local cluster (the BOOTSTRAP of tests/db/trial-read-access-current-chain.integration.test.ts and the auth shape of
# tests/db/run-owned-interrupted-start-recovery-realpg.test.mjs; no live link, no credentials) and runs the workflow's own
# commands against it, in the Production order:
#
#   baseline: the chain before the repair, WITHOUT the migration still pending in Production (20261112130000, Stripe
#             refund follow-ups; asserted as the only exclusion)  -> supabase db lint  (lint-0)
#   RED:      + 20261217140000                       -> supabase db lint  (lint-1); lint-delta lint-0 lint-1 MUST FAIL,
#             and plpgsql_check reports exactly two 42804 findings on the repair (the Production warnings)
#   GREEN:    + 20261217180000 (the forward fix)     -> supabase db lint  (lint-2); lint-delta lint-1 lint-2 MUST PASS
#             (what the fix's own exact apply compares), lint-delta lint-0 lint-2 MUST PASS (back to the pre-repair
#             baseline), and plpgsql_check reports no 42804 finding on the repair
#
# The targeted per-function check counts every finding line (no de-duplication) and runs inside a rolled-back transaction,
# so the CLI always sees the database exactly as the chain left it. Prints PASS/FAIL per check; exits non-zero on any FAIL.
#
# Usage:
#   scripts/run-repin-j7c-lint-proof.sh
#       Self-contained: starts its own throwaway cluster on 127.0.0.1. Needs initdb/pg_ctl/psql, the plpgsql_check
#       extension for that PostgreSQL (CI: postgresql-17-plpgsql-check from apt.postgresql.org) and the `supabase` CLI
#       (CI: the pinned, verified scripts/ci/install-supabase-cli.mjs).
set -euo pipefail
export LC_ALL=${LC_ALL:-C.UTF-8} LANG=${LANG:-C.UTF-8}
cd "$(dirname "$0")/.."
M=backend/supabase/migrations
REPAIR=20261217140000_repin_run_owned_start_recovery_j7c.sql
FIX=${MIGRATION_FILE:-20261217180000_repin_j7c_typed_window_constants.sql}
FN='public.repin_run_owned_start_recovery_j7c_v1(text)'
WORK=$(mktemp -d "${TMPDIR:-/tmp}/pglintrepin.XXXXXX")
PORT=${PORT:-55816}
initdb -D "$WORK/data" -A trust -U postgres >/dev/null
# The pinned CLI (2.101.0, as in Production) insists on TLS and does not honour sslmode=disable, so the throwaway cluster
# serves TLS with a throwaway self-signed certificate (never trusted, never reused; deleted with the cluster).
openssl req -new -x509 -nodes -days 1 -subj "/CN=127.0.0.1" -keyout "$WORK/data/server.key" -out "$WORK/data/server.crt" >/dev/null 2>&1
chmod 600 "$WORK/data/server.key"
pg_ctl -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses=127.0.0.1 -c ssl=on" -l "$WORK/log" -w start >/dev/null
export PGHOST=$WORK PGPORT=$PORT PGUSER=postgres PGDATABASE=postgres
unset PGPASSWORD
DB_URL="postgresql://postgres@127.0.0.1:$PORT/postgres?sslmode=require"
cleanup() { pg_ctl -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
FAILS=0
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; FAILS=$((FAILS+1)); }
q() { psql -v ON_ERROR_STOP=1 -AtqX -c "$1"; }
qf() { psql -v ON_ERROR_STOP=1 -AtqX -f "$1" >/dev/null 2>"$WORK/err" || { echo "FAIL applying $1: $(tail -3 "$WORK/err")"; exit 1; }; }

# The workflow's lint command, against the throwaway cluster instead of --linked. A CLI failure is a FAIL, never a baseline.
lint() {
  if ! supabase db lint --db-url "$DB_URL" --schema public --level warning >"$WORK/$1" 2>&1; then
    echo "FAIL supabase db lint did not run ($1): $(tail -3 "$WORK/$1")"; exit 1
  fi
  echo "     $1: $(grep -c . "$WORK/$1" || true) output lines, $(grep -o '42804' "$WORK/$1" | wc -l | tr -d ' ') mention(s) of 42804"
}
# The workflow's gate, unchanged.
delta() { node scripts/exact-migration-gate.mjs lint-delta "$WORK/$1" "$WORK/$2" >"$WORK/delta" 2>&1; }
# Every finding plpgsql_check reports for the repair, one line each (level|sqlstate|message), counted, not de-duplicated.
# The extension exists only inside this rolled-back transaction.
findings() {
  psql -v ON_ERROR_STOP=1 -AtqX >"$WORK/findings" 2>"$WORK/err" <<SQL || { echo "FAIL plpgsql_check is not available: $(tail -1 "$WORK/err")"; exit 1; }
BEGIN;
CREATE EXTENSION IF NOT EXISTS plpgsql_check;
SELECT level || '|' || coalesce(sqlstate, '-') || '|' || message FROM plpgsql_check_function_tb('$FN'::regprocedure) ORDER BY 1;
ROLLBACK;
SQL
  grep -v '^\(BEGIN\|CREATE EXTENSION\|ROLLBACK\)$' "$WORK/findings" || true
}
count42804() { printf '%s\n' "$1" | grep -c '|42804|' || true; }

# The chain through the repair, in replay order, and the bootstrap the realpg proofs use.
node --input-type=module -e '
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isProductReplayMigration } from "./tests/helpers/productReplayMigrations.mjs";
const [work, dir, repair] = process.argv.slice(1);
const contract = readFileSync("tests/db/trial-read-access-current-chain.integration.test.ts", "utf8");
const realpg = readFileSync("tests/db/run-owned-interrupted-start-recovery-realpg.test.mjs", "utf8");
writeFileSync(work + "/boot.sql", contract.split("const BOOTSTRAP = `")[1].split("`;")[0]);
writeFileSync(work + "/auth.sql", realpg.split("const AUTH = `")[1].split("`;")[0]);
// Production baseline, not the product chain: the Stripe refund follow-up is still PENDING in Production (the
// 20261217140000 apply run listed it as the only other pending migration) and adds public PL/pgSQL functions of its own,
// so replaying it would lint a different database than the one the gate compared.
const productionPending = ["20261112130000_stripe_refund_followups.sql"];
const all = readdirSync(dir).filter(isProductReplayMigration).filter((f) => f < repair).sort();
for (const p of productionPending) if (!all.includes(p)) throw new Error("expected production-pending migration missing: " + p);
const chain = all.filter((f) => !productionPending.includes(f));
if (chain.length !== all.length - productionPending.length || chain.some((f) => productionPending.includes(f))) {
  throw new Error("the replay list does not exclude exactly the production-pending migrations");
}
writeFileSync(work + "/chain.txt", chain.join("\n") + "\n");
writeFileSync(work + "/excluded.txt", productionPending.join("\n") + "\n");
' "$WORK" "$M" "$REPAIR"

echo "     server: $(q "SELECT current_setting('server_version')"); supabase CLI $(supabase --version 2>/dev/null | head -1)"
qf "$WORK/boot.sql"
qf "$WORK/auth.sql"
while IFS= read -r f; do qf "$M/$f"; done < "$WORK/chain.txt"
echo "     replayed $(wc -l < "$WORK/chain.txt" | tr -d ' ') migrations before ${REPAIR%%_*}; excluded as pending in Production: $(tr '\n' ' ' < "$WORK/excluded.txt")"
lint lint-0

qf "$M/$REPAIR"
lint lint-1
BEFORE=$(findings)
echo "     plpgsql_check on the repair after ${REPAIR%%_*}:"; printf '%s\n' "${BEFORE:-<none>}" | sed 's/^/       /'
[ "$(count42804 "$BEFORE")" = "2" ] \
  && pass "RED: exactly the two Production 42804 findings on the repair's window constants are reproduced" \
  || fail "expected exactly two 42804 findings on ${REPAIR%%_*}, got $(count42804 "$BEFORE")"
if delta lint-0 lint-1; then
  fail "lint-delta ACCEPTED the repair; the Production gate failure is not reproduced: $(cat "$WORK/delta")"
elif grep -q 'adds or increases a finding' "$WORK/delta"; then
  pass "RED: lint-delta refuses the repair exactly as in Production"
else
  fail "lint-delta failed for another reason: $(tail -3 "$WORK/delta")"
fi

qf "$M/$FIX"
lint lint-2
AFTER=$(findings)
echo "     plpgsql_check on the repair after the fix:"; printf '%s\n' "${AFTER:-<none>}" | sed 's/^/       /'
[ "$(count42804 "$AFTER")" = "0" ] && pass "GREEN: no 42804 finding on the repair after the fix" \
  || fail "$(count42804 "$AFTER") 42804 finding(s) remain after the fix"
delta lint-1 lint-2 && pass "GREEN: lint-delta accepts the fix against the post-repair state (the fix's own exact apply)" \
  || fail "lint-delta refuses the fix against the post-repair state: $(tail -3 "$WORK/delta")"
delta lint-0 lint-2 && pass "GREEN: lint-delta accepts repair+fix against the pre-repair baseline (no finding is left behind)" \
  || fail "repair+fix still adds a finding over the pre-repair baseline: $(tail -3 "$WORK/delta")"

[ "$FAILS" -eq 0 ] && { echo "RESULT: PASS"; exit 0; } || { echo "RESULT: FAIL ($FAILS)"; exit 1; }
