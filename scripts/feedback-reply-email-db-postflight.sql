-- Share Feedback reply address: exact postflight. Read-only catalog and ledger, no report is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  reports oid := to_regclass('public.user_issue_reports');
  owner_check oid := to_regprocedure('public.enforce_report_session_ownership()');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261227181000')
  THEN RAISE EXCEPTION 'FEEDBACK_REPLY_EMAIL_LEDGER_MISMATCH'; END IF;
  IF reports IS NULL OR owner_check IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=reports AND attname='reply_email' AND NOT attisdropped
      AND atttypid='text'::regtype AND NOT attnotnull AND NOT atthasdef)
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid=reports AND conname='user_issue_reports_reply_email_safe'
      AND contype='c' AND convalidated)
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=owner_check AND prosecdef AND array_to_string(proconfig,',')='search_path=pg_catalog, public'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='0c0eeb07555f152273dd6891d8ccffa018c2c5bcbe67cb1f277e99d0e3e3e59e')
    -- The address is cleared only if this trigger still runs when the account link is cleared.
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=reports AND t.tgfoid=owner_check AND NOT t.tgisinternal AND t.tgenabled='O'
      AND (t.tgtype & 23)=23 AND (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid=reports AND attname='user_id')=ANY(t.tgattr::int2[]))
    -- Row security stays on, and no rule lets anyone but the report's own sender read it. (Default table grants may exist and are harmless.)
    OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid=reports)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=reports AND polcmd IN ('r','*') AND polname<>'Users can view own issue reports')
    OR NOT has_table_privilege('service_role',reports,'SELECT')
  THEN RAISE EXCEPTION 'FEEDBACK_REPLY_EMAIL_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'feedback reply address postflight: exact catalog verified';
COMMIT;
