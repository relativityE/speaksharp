# J8 feedback closure evidence

This document is a proof checklist, not a pass receipt. The historical 24-leg tally is unchanged.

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
- Try opening a second tab in the same browser profile before and during recording.
  The first tab must keep working and no product controls in the other may run.
  Repeat after the first tab closes. The browser lock covers **one origin and browser
  profile**; the existing server recording lease is not a cross-device app lock.
  Full account-level exclusivity across devices and browser profiles remains open.
- Verify run-owned cleanup and zero residue. Do not relax the bound source or
  production write checks. No hosted test was run by opening this draft.
