# Local-only sign-out / sign-in admission repro

Base: `729d5fa53ba22ea9bf6ecb220531a6d446c35dc7`. The harness does not change the app or production, and must never run against a linked stack. Production incident: GitHub Actions run 47726660241. A similar local symptom is not proof of the production cause.

## Prerequisites
- Install the repository's locked Node dependencies and Chromium (or set `CHROME_BIN` to an installed Chrome).
- Start an **empty, disposable** Supabase stack with real Auth, REST, and Postgres, applying the repository migrations. The verified native variant used Supabase CLI 3.5.0. Do not use a linked project or an existing account database.
- Export `API_URL`, `DB_URL`, `ANON_KEY`, and `SERVICE_ROLE_KEY` only from that local stack. Both API and DB hostnames must be `127.0.0.1`. If necessary, set `PSQL_BIN` to the path to psql. Never commit local environment files, stack startup logs, credentials, or browser storage.
- Build the frontend in production mode with `VITE_SUPABASE_URL=$API_URL`, `VITE_SUPABASE_ANON_KEY=$ANON_KEY`, and `STT_CROSS_ORIGIN_ISOLATED=1`; serve it via Vite preview at `127.0.0.1:5173` with strict port selection. Keep it running in another terminal.

## Run
From the repo root, with local env loaded:

```sh
node one-instance-j1-return-local.mjs
LOCAL_J1_HOLD_OPEN_RESPONSE=1 node one-instance-j1-return-local.mjs
```

Ordinary timing: expect a revoked old login, removed old admission, and Practice visible. The forced-ordering control delays delivery of the outgoing page's first successful admission response, then fully navigates to Practice. Under that artificial ordering the baseline can show occupied even though the old login and admission are gone. If the first request never commits the harness reports HOLD/FAIL, not a reproduction.

## Evidence and limits
- Ordinary path locally reached Practice in about 1.9 seconds.
- The forced-order conflict reproduced locally: the old sign-out succeeded; an admission from the outgoing document of the *new* login remained, and Practice was refused.
- The experimental pending-close patch passed once, then failed on repeat. It is not part of this branch and not a production root-cause fix. The independent-browser control was not reached on the failed repeats.
- The ON production trace did not show the intervening successful open needed to identify the same cause. Do not treat this test as evidence that it did.
- Harness removes the throwaway user and verifies the flag OFF on exit. After a forced interruption, destroy the disposable stack before retrying. No production, hosted CI, PR, or launch action is part of this repro.
