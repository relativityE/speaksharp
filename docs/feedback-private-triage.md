# Private feedback review

This is the operator view for **Share feedback**. Use the approved production Supabase project's private SQL Editor with your own authorized reviewer access. The public Issue Report Triage workflow only checks availability: it sends a HEAD request and does not retrieve or publish messages. Do not place results, screenshots, report IDs, or message text in public Actions, tickets, or chat.

Run this read-only query. A feedback type (what the user selected) is separate from the app area (where they were). The message column shows the submitted text, with leading and trailing whitespace removed. Older reports without a recognized choice are clearly labeled Unclassified.

```sql
WITH page_cursor (before_created_at, before_id, only_report_ids) AS (
  VALUES (NULL::timestamptz, NULL::uuid, NULL::uuid[])
)
SELECT
  r.created_at::text AS cursor_created_at,
  r.id,
  CASE r.metadata ->> 'feedback_type'
    WHEN 'broke' THEN 'Something broke'
    WHEN 'confused' THEN 'I have a question or need help'
    WHEN 'idea' THEN 'I have an idea'
    WHEN 'praise' THEN 'This worked well'
    ELSE 'Unclassified'
  END AS feedback_type,
  r.category AS app_area,
  CASE WHEN r.metadata ->> 'feedback_type' = 'broke' THEN
    CASE r.metadata ->> 'feedback_severity'
      WHEN 'minor' THEN 'Not really'
      WHEN 'slowed' THEN 'Slowed me down'
      WHEN 'blocked' THEN 'Couldn’t finish'
    END
  END AS impact,
  r.description AS message
FROM public.user_issue_reports AS r
CROSS JOIN page_cursor AS c
WHERE (c.only_report_ids IS NULL OR r.id = ANY(c.only_report_ids))
  AND ((c.before_created_at IS NULL AND c.before_id IS NULL)
       OR (r.created_at, r.id) < (c.before_created_at, c.before_id))
ORDER BY r.created_at DESC, r.id DESC
LIMIT 50;
```

If the page has 50 rows, replace the first two NULLs with the last row's exact cursor_created_at and UUID (both quoted, retaining the casts). Continue until a page has fewer than 50 rows. The two-column cursor is stable even when timestamps tie. There is no 24-hour cutoff: if the reminder misses a day, older reports remain in the queue. This is a paginated view, not a mark-as-read system.

For the approved synthetic J8 verification, use the run-owned account and compare the exact report type and message for the four known synthetic submissions in this private view before cleanup. Replace the third value, `NULL::uuid[]`, with an array of those exact captured IDs, such as `ARRAY['first-test-uuid', 'second-test-uuid']::uuid[]` with real test UUIDs. Never use an unfiltered queue for synthetic verification. A retry of the same submission must return to the same single stored row. Inspect only those test rows for this verification and export only pass/fail and counts. Do not use real customer feedback as test data.
