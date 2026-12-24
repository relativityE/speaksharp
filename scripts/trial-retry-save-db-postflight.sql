-- #2079 exact postflight. Read-only catalog and ledger, no customer data or save call.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  save oid := to_regprocedure('public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)');
  claim oid := to_regprocedure('public._ss_take_admitted_in_trial_1900(uuid,uuid)');
  receipt oid := to_regclass('public.trial_expiry_save_admissions');
BEGIN
  IF (SELECT array_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations
      WHERE version IN ('20261219210000','20261219235500')) IS DISTINCT FROM ARRAY['20261219210000','20261219235500']
    OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261224154000')
  THEN RAISE EXCEPTION 'TRIAL_RETRY_SAVE_LEDGER_MISMATCH'; END IF;
  IF save IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=save AND prosecdef
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='4ce98a698c6230db07a311a5e888dc75a4ae536e7052b9cf7735e95abf28e82b')
    OR has_function_privilege('anon',save,'EXECUTE') OR NOT has_function_privilege('authenticated',save,'EXECUTE')
    OR claim IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=claim AND prosecdef AND provolatile='v'
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='906836de9b14b4c4ec1cedbe2e08b2376f5a99176ec7cfa10e03e381ba251446')
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role)
      WHERE has_function_privilege(r.role,claim,'EXECUTE'))
    OR receipt IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=receipt AND relrowsecurity)
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role)
      WHERE has_table_privilege(r.role,receipt,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR has_any_column_privilege(r.role,receipt,'SELECT,INSERT,UPDATE,REFERENCES'))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=receipt)
    OR (SELECT array_agg(attname::text ORDER BY attname) FROM pg_catalog.pg_attribute WHERE attrelid=receipt AND attnum>0 AND NOT attisdropped
      AND atttypid='uuid'::regtype AND attnotnull) IS DISTINCT FROM ARRAY['lease_id','session_id','user_id']
    OR (SELECT count(*) FROM pg_catalog.pg_attribute WHERE attrelid=receipt AND attnum>0 AND NOT attisdropped) <> 3
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid=receipt AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (user_id)')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid=receipt AND contype='f'
      AND confrelid='public.user_profiles'::regclass AND confdeltype='c'
      AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (user_id) REFERENCES %user_profiles(id) ON DELETE CASCADE')
    OR NOT public.retention_content_free_compatible()
  THEN RAISE EXCEPTION 'TRIAL_RETRY_SAVE_CATALOG_MISMATCH'; END IF;
END $$;
SELECT 'trial retry save postflight: exact catalog and retention verified';
COMMIT;
