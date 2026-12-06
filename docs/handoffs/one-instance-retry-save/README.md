# SpeakSharp: two-browser Retry Save proof

This is the exact scratch harness for Sam’s Dec 6 proof, plus setup notes. It is not a Git branch, merged test, or production approval. The disposable stack used for the proof has been shut down.

## Local setup used

- Apple Silicon macOS, official Supabase CLI 3.5.0 in native mode (`SUPABASE_EXPERIMENTAL_STACK=1`), with an isolated `SUPABASE_HOME`. Use an unlinked disposable Supabase project on loopback. Do not reuse or link a production project. Apply the repository migrations, including `20261203180000_strict_app_instance.sql`, with enforcement initially OFF. The harness toggles the flag for the whole disposable database, so use a dedicated stack.
- Use a clean scratch copy of SpeakSharp at `38227161263a4122f7238b5dd1b21c46bc983d83` (same runtime as the deployed release; the subsequent refresh was docs-only). Use the tree’s package lock and `pnpm install --frozen-lockfile` (pnpm 10.29.1).
- Keep the repository’s synthetic audio fixture at `tests/fixtures/rwt/open_mic_tts.wav` relative to the repo root. Git archive omits it; if you used an archive, restore it from the same commit with `git show <commit>:tests/fixtures/rwt/open_mic_tts.wav`. SHA-256: `7f4d6bb6073b580acca4630fef04b74e04279098458782b87598099ae8b19867`.
- Build the frontend in production mode and preview it at `http://localhost:5173`, using the native stack’s local URL and anon key as `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Vite supports `STT_CROSS_ORIGIN_ISOLATED=1` for the local cross-origin-isolated preview. The browser may fetch the public speech model; test accounts and app API traffic remain local.
- Place `one-instance-retry-progress-local.mjs` at the scratch repo root. It uses Playwright and the repository’s installed Supabase JS client. The original points to the Mac Chrome application and Homebrew PostgreSQL 17 client; adjust those two executable paths if needed. Playwright opens two separate contexts of the same fresh disposable account.
- Export `API_URL`, `DB_URL`, and `SERVICE_ROLE_KEY` using only the disposable stack’s local values. Both URL hostnames must be `127.0.0.1`. From the scratch repo root run `node one-instance-retry-progress-local.mjs`. No keys, environment file, logs, account data, or app source are included. Clean up only your disposable stack afterward.

## What the proof showed

The harness drops A’s first Stop completion request on loopback. At Retry Save, the fresh recording-lease count was zero and local activation succeeded. B was admitted first; A became occupied. B signed out. A clicked Try again without reloading, saved the exact original take once (verified in the database), and reopened it through Progress. Cleanup restored local enforcement OFF and verified no disposable account, admission or session rows remained.

A separate hard reload **after** that successful save showed A as occupied. This harness does **not** prove recovery after reloading **before** saving, the reason for the post-save reload lockout, or whether admitted B can complete A’s pending take. Those are separate checks, not reasons to repeat the already-proven same-page path.
