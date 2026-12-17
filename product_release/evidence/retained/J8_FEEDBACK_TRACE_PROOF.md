# J8 feedback proof procedure

**Classification: reference procedure, not a test pass receipt or current acceptance authority.** The historical 24-leg tally is unchanged.

## Start with the private report ID

1. In the existing authorized support view, read that report's owner, release and
   metadata. Do not copy the feedback text, account ID, saved-session ID, delivery key,
   or private report ID into analytics or a shared receipt.
2. Search received `feedback_submit` for an **exact equality** on
   `properties.feedback_trace_ref` from the row's metadata, filtered to its release.
   The reference is a purpose-separated digest, not the write idempotency key.
   Validate the account in the existing authorized analytics view. Read the matching
   events' boot and journey identifiers, and retain the outcomes and submit sequence.
   Retries may add events but must not add a database row. A missing reference or
   no received result is unknown; never substitute a nearby event by time.
3. For a report of a failed Start with no saved take, use the private
   `failed_start_subject` boot, journey and attempt. Search received
   `recording_start_failed` by that exact subject. Never assign the report to another
   take. When the attempt is unavailable, continue to show the report and say the
   failed Start could not be identified.
4. For older takes, check the explicitly selected session separately from the
   feedback submission's own trace. The report trace is not proof that a prior
   session's full coaching or recording history is still available.

## Proof still required on one matching release

- Open from the older take. Verify exactly No session, Current session, Last session,
  in that order when both exist. Leave the preset untouched and verify the private
  report has no session. In separate cases explicitly select Current and Last and
  verify each stored link. Keep the approved write caps and cleanup unchanged; if
  they do not admit an extra case, obtain scoped authorization rather than widening
  a write fence.
- Send through the normal UI. Verify the private saved report and received telemetry
  independently starting from that report ID. A browser send or toast alone is not
  a delivery receipt. A lost response followed by retry must leave one report.
- Verify run-owned cleanup and zero residue. Do not relax the bound source or
  production write checks. No hosted test was run by opening this draft.

## How the existing J8 parent route now covers this (offline-qualified, not yet run live)

- **Picker outcomes, no extra submissions.** J8.b's three fault legs keep their writes
  and caps. The Praise lost-response retry is filed on Current (the newer take); the
  42501 and lost-request legs stay on Last, as does the final "Something broke" submit.
  Each leg writes `feedback leg <leg>: picker selection`: the checked option reads the
  expected label, the selection survives the failure and Retry, and exactly one report
  is stored under the leg's key for that take. J8.c still opens from the older take and
  leaves No session untouched. The private-review check reads the saved message, not
  the toast.
- **Receipt, not emission.** Before the fence cleanup, the J8.b chain row reads the
  stored report by id through the existing owner-bound parent operation and carries
  only `sha256(feedback_trace_ref)`. The coaching readback matches it against the
  received `feedback_submit` storage outcome for the same canary identity, release
  and J8.b anchor journey. No received outcome is HOLD. A missing, wrong or
  duplicated trace, or a wrong diagnostic link, is FAIL. A result bound to a
  different trace, or to none, cannot settle the row. No private id, feedback text or
  delivery key enters the receipt; the browser gets no privileged credential.
- The Gate 3 generic readback step does not carry the trace. A J8 receipt settled
  there would be a binding error, never a PASS; J8 runs only through the parent route.

Account-wide single-instance admission and its J6 proof are a separate change, not part of this feedback receipt.
