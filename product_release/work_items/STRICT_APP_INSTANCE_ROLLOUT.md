# Strict app instance: rollout and evidence

One admitted authenticated instance per account, including restored logins. A second device is refused without taking over. The first may finish and save; explicit exit or crash expiry lets a new instance enter. Existing anonymous behavior is unchanged. This is separate from J8 and does not alter historical J6 credit.

## Merge blocker: mixed-version rollout

Do not merge the bundled runtime and schema change without a verified schema-first release plan.
The migration can only be applied from main, and neither the frontend nor Edge may ship this runtime
before the migration is applied and verified OFF. A missing admission RPC does not prove enforcement
is off: a stale PostgREST schema cache can also report it missing. Do not substitute fail-open behavior.
Prefer landing the schema and its exact-apply registration separately, keeping the runtime draft
unmerged until the migration is independently verified OFF.

## Order (each production step separately authorized)

1. Apply only the registered app-instance migration using the existing protected exact-migration workflow. Verify enforcement reads OFF. Existing clients keep their previous recording, save and coaching behavior with no new header. Do not ship the new clients first: their admission RPC must be present.
2. Release matching Edge and frontend versions. With enforcement OFF, the new frontend uses the server's explicit compatibility response; its poll does not acquire a lease. The new Edge asks the same server and refuses errors, not just missing client headers. Verify old-client compatibility and new-client readback before considering activation.
3. Check for and drain running or pending-save activity, then use the DB-owner-only activation function. It refuses activation while a fresh recording lease exists and serializes the transition against new recording acquisition. It does not accept a client-supplied override. Older loaded pages must refresh or reopen to participate after activation.
4. Independently verify true strict refusal and owner-only recovery on the released builds. Never assume an offline receipt is a live PASS.

If release readback or any prerequisite fails, leave enforcement OFF. For rollout rollback, disable enforcement under separate authorization before reverting either frontend or Edge. Do not remove the schema while either uses it.

## Offline evidence boundary

The SQL test exercises two independent auth sessions, a legacy headerless active take through default-off install, activation refusal during recording, explicit exit and stale expiry. Browser coverage tests admission and recording controls against offline fixtures; it does not prove production behavior. Sign-out retains only the owner's existing content-free recovery data: no transcript, audio or coaching text enters storage.
