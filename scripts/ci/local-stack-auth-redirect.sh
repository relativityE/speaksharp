#!/usr/bin/env bash
# Local stacks only: make <app url> the only Auth redirect target, inside the [auth] table config.toml already has.
# A second [auth] header is invalid TOML and stops the Supabase CLI (nightly 52797861259: J1.f and J7.d never started).
set -euo pipefail
config="$1"; url="$2"
[ "$(grep -cx '\[auth\]' "$config")" = 1 ] || { echo '::error::config.toml must have exactly one [auth] table.'; exit 1; }
next="$(mktemp)"
URL="$url" awk '{ print } $0 == "[auth]" { u = ENVIRON["URL"]; print "site_url = \"" u "\""; print "additional_redirect_urls = [\"" u "\", \"" u "/**\"]" }' "$config" > "$next"
cat "$next" > "$config"
rm -f -- "$next"
