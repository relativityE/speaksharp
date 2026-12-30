#!/usr/bin/env bash
# Local stacks only: make <app url> the only Auth redirect target, inside the [auth] table config.toml already has.
# A second [auth] header is invalid TOML and stops the Supabase CLI (nightly 52797861259: J1.f and J7.d never started).
# So is a repeated key: an [auth] table that already names a redirect, or a second call, stops here with the file unchanged.
set -euo pipefail
config="$1"; url="$2"
[ "$(grep -cE '^[[:space:]]*\[auth\][[:space:]]*(#.*)?$' "$config")" = 1 ] || { echo '::error::config.toml must have exactly one [auth] table.'; exit 1; }
auth="$(awk '/^[[:space:]]*\[/ { in_auth = ($0 ~ /^[[:space:]]*\[auth\]/); next } in_auth' "$config")"
if grep -qE "^[[:space:]]*[\"']?(site_url|additional_redirect_urls)[\"']?[[:space:]]*=" <<<"$auth"; then
  echo '::error::config.toml already sets an Auth redirect; not adding a second one.'; exit 1
fi
next="$(mktemp)"
URL="$url" awk '{ print } /^[[:space:]]*\[auth\]/ { u = ENVIRON["URL"]; print "site_url = \"" u "\""; print "additional_redirect_urls = [\"" u "\", \"" u "/**\"]" }' "$config" > "$next"
cat "$next" > "$config"
rm -f -- "$next"
