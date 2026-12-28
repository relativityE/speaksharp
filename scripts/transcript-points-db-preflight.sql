-- Open Mic transcript points: exact preflight. Read-only catalog and ledger, no session is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  sessions oid := to_regclass('public.sessions');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261117105700')
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261227180000')
  THEN RAISE EXCEPTION 'TRANSCRIPT_POINTS_LEDGER_MISMATCH'; END IF;
  -- Everything the save function reads must exist; nothing it creates may.
  IF sessions IS NULL OR to_regclass('public.practice_privacy_choices') IS NULL
    OR (SELECT count(*) FROM pg_catalog.pg_attribute WHERE attrelid=sessions AND NOT attisdropped
      AND attname IN ('product','transcript_state','ai_suggestions','user_id'))<>4
    OR (SELECT count(*) FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.practice_privacy_choices') AND NOT attisdropped
      AND attname IN ('user_id','transcript_save','ai_coaching','consent_version','choice_revision'))<>5
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=sessions AND attname='transcript_points' AND NOT attisdropped)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace
      AND proname IN ('save_transcript_points_v1','guard_transcript_points_write_v1'))
  THEN RAISE EXCEPTION 'TRANSCRIPT_POINTS_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'transcript points preflight: exact catalog verified';
COMMIT;
