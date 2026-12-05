#!/usr/bin/env bash
# #2051 rollback rehearsal (enrollment_stop): turn the LOCAL Edge functions' PAYMENTS_ENABLED switch on or off
# and re-serve them, exactly as production stops new enrollment (the stripe-checkout server guard reads
# PAYMENTS_ENABLED; existing entitlements, the portal and webhooks do not). Disposable local stack only:
# it refuses unless the workflow armed it for this one journey and the API is this run's loopback stack.
# It never prints the env file, keys or provider text. Exit codes name the failure (the spec reports them).
#   localPaymentsSwitch.sh on|off
set -euo pipefail
case "${1:-}" in on) value=true ;; off) value=false ;; *) exit 2 ;; esac
[ "${BILLING_PAYMENTS_SWITCH:-}" = 'ISOLATED-TEST-MODE-ONLY' ] || exit 3
[ "${BILLING_SANDBOX_TARGET:-}" = 'local-disposable-stack' ] || exit 3
case "${LOCAL_API_URL:-}" in http://127.0.0.1:54321|http://localhost:54321) ;; *) exit 3 ;; esac
[[ "${LOCAL_STACK_PROJECT:-}" =~ ^billing-local-stack-[0-9]{1,20}-[0-9]{1,6}$ ]] || exit 3
: "${RUNNER_TEMP:?}" "${SUPABASE_WORKDIR:?}" "${LOCAL_APP_URL:?}"
env_file="$RUNNER_TEMP/functions.env"
pid_file="$RUNNER_TEMP/functions.pid"
[ -f "$env_file" ] && [ -f "$pid_file" ] || exit 4
# Exactly one switch line, and nothing else in the file changes.
[ "$(grep -c '^PAYMENTS_ENABLED=' "$env_file")" = '1' ] || exit 5
sed -i "s/^PAYMENTS_ENABLED=.*/PAYMENTS_ENABLED=$value/" "$env_file"
grep -qx "PAYMENTS_ENABLED=$value" "$env_file" || exit 5

# Stop the running `supabase functions serve` and its edge runtime container (this run's project only), so no
# request can reach the old configuration once the new one is up.
old="$(cat "$pid_file")"
if kill -0 "$old" 2>/dev/null; then
  kill -INT "$old" 2>/dev/null || true
  for _ in $(seq 1 30); do kill -0 "$old" 2>/dev/null || break; sleep 1; done
  kill -0 "$old" 2>/dev/null && { kill -TERM "$old" 2>/dev/null || true; sleep 3; }
  kill -0 "$old" 2>/dev/null && exit 6
fi
edge="supabase_edge_runtime_${LOCAL_STACK_PROJECT}"
docker rm -f "$edge" >/dev/null 2>&1 || true
for _ in $(seq 1 30); do
  [ -z "$(docker ps -aq --filter "name=^/${edge}\$")" ] && break
  sleep 1
done
[ -z "$(docker ps -aq --filter "name=^/${edge}\$")" ] || exit 7

# The same command the workflow's serve step runs; the log keeps appending to the same file.
nohup supabase functions serve --workdir "$SUPABASE_WORKDIR" --no-verify-jwt --env-file "$env_file" \
  >> "$RUNNER_TEMP/functions.log" 2>&1 &
echo $! > "$pid_file"
code=''
for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' -X OPTIONS -H "Origin: $LOCAL_APP_URL" \
    "$LOCAL_API_URL/functions/v1/stripe-checkout" || true)"
  [ "$code" = '204' ] || [ "$code" = '200' ] && break
  sleep 2
done
[ "$code" = '204' ] || [ "$code" = '200' ] || exit 8
# Only a NEW container may answer: the old one was removed above, so a running one is this serve's.
[ -n "$(docker ps -q --filter "name=^/${edge}\$" --filter status=running)" ] || exit 9
echo "payments switch: $1"
