# Strict app instance: rollout and evidence

One admitted authenticated instance per account, including restored logins. A second device is refused without taking over. The first may finish and save; explicit exit or crash expiry lets a new instance enter. Existing anonymous behavior is unchanged. This is separate from J8 and does not alter historical J6 credit.

## Merge blocker: mixed-version rollout

Land the schema and exact-apply gate PR (#2062) first. Use its protected exact-migration workflow to install
the new admission RPCs and independently verify the flag is OFF before merging the app and Edge
runtime (#2055). A missing admission RPC does not prove enforcement is off: a stale PostgREST
schema cache can also report it missing. Do not substitute fail-open behavior.

## Order (each production step separately authorized)

1. Apply only the registered app-instance migration using the existing protected exact-migration workflow. Verify enforcement reads OFF. On a run-owned test account, prove a recording can start, save and reopen using the existing client while OFF; this is required because the new lease lock and session triggers run even while OFF. A configuration readback alone is not a runtime pass. Do not ship the new clients first: their admission RPC must be present.
2. Release matching Edge and frontend versions. With enforcement OFF, the new frontend uses the server's explicit compatibility response; its poll does not acquire a lease. The new Edge asks the same server and refuses errors, not just missing client headers. Verify old-client compatibility and new-client readback before considering activation.
3. Check for and drain running or pending-save activity, then use the DB-owner-only activation function. It refuses activation while a fresh recording lease exists and serializes the transition against new recording acquisition. It does not accept a client-supplied override. Older loaded pages must refresh or reopen to participate after activation.
4. Independently verify true strict refusal and owner-only recovery on the released builds. Never assume an offline receipt is a live PASS.

If migration apply fails or the schema ledger and postflight disagree, stop and inspect the exact migration entry, rollout row and compatibility readback before deciding whether to resume. Do not blindly reapply. If the rollout row is missing, normal reads fail closed; once #2062 is installed, the existing DB-owner-only OFF function can restore the missing row to OFF under separate authorization, followed by an independent readback. If release readback or any prerequisite fails, leave enforcement OFF. For rollout rollback, disable enforcement under separate authorization before reverting either frontend or Edge. Do not remove the schema while either uses it.

## Offline evidence boundary

The SQL test exercises two independent auth sessions, a legacy headerless active take through default-off install, activation refusal during recording, explicit exit and stale expiry. On a disposable database containing both the trial-expiry change and #2062, verify an admitted original instance can finish and save after expiry while a second device cannot take over or save as that instance. Track capped Stop and Retry Save separately in #2079; do not give them credit from an ordinary save. Browser coverage tests admission and recording controls against offline fixtures; it does not prove production behavior. Sign-out retains only the owner's existing content-free recovery data: no transcript, audio or coaching text enters storage.
