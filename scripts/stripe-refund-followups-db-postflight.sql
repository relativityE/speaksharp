-- Refund follow-up signal: exact postflight. Read-only catalog and ledger; no row is read.
BEGIN READ ONLY;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  signals oid := to_regclass('public.stripe_refund_followups');
  r record;
BEGIN
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations
      WHERE version IN ('20261112130000','20261223020000','20261227180000','20261227181000','20261227190000')) <> 5
  THEN RAISE EXCEPTION 'REFUND_FOLLOWUPS_LEDGER_MISMATCH'; END IF;
  -- The table: exact columns, defaults and rules, row security on with no policy, no trigger, and no grant to anyone but its owner.
  IF signals IS NULL
    OR (SELECT md5(jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)::text)
        FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid=signals AND a.attnum>0 AND NOT a.attisdropped) IS DISTINCT FROM 'ecdd6db45e923d0cd6b970c78b40834d'
    OR (SELECT md5(jsonb_agg(jsonb_build_array(conname,contype,convalidated,pg_get_expr(conbin,conrelid)) ORDER BY conname)::text)
        FROM pg_catalog.pg_constraint WHERE conrelid=signals AND contype<>'n') IS DISTINCT FROM '4948bfa7a79adc50ca414f9a2f2addd4'
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=signals AND relkind='r' AND relrowsecurity)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=signals)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid=signals AND NOT tgisinternal)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c, aclexplode(c.relacl) x WHERE c.oid=signals AND x.grantee<>c.relowner)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=signals AND attacl IS NOT NULL)
  THEN RAISE EXCEPTION 'REFUND_FOLLOWUPS_CATALOG_MISMATCH: table'; END IF;
  -- The two functions, exactly one of each name: the webhook may record a signal; closing one is an operator act no API role can perform.
  IF (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace
      AND proname IN ('record_stripe_refund_followup','reconcile_stripe_refund_followup')) <> 2
  THEN RAISE EXCEPTION 'REFUND_FOLLOWUPS_CATALOG_MISMATCH: functions'; END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.record_stripe_refund_followup(text,text,boolean,text)', 'e027eabb1e7fad3793d6710a01379a7fda23c069de087fe398c1f2c7e03da5c9', true),
      ('public.reconcile_stripe_refund_followup(text,text,text,text)', '9850bbc83ba5f6dd5082eb64bfbd11210fc0a5843ad8e2d041442e32293fecfd', false)
    ) AS v(sig, src, service) LOOP
    IF to_regprocedure(r.sig) IS NULL OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure(r.sig) AND p.prosecdef AND p.proconfig=ARRAY['search_path=""']
          AND p.prorettype='boolean'::regtype AND p.proowner=(SELECT relowner FROM pg_catalog.pg_class WHERE oid=signals)
          AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=r.src)
      OR has_function_privilege('anon',to_regprocedure(r.sig),'EXECUTE')
      OR has_function_privilege('authenticated',to_regprocedure(r.sig),'EXECUTE')
      OR has_function_privilege('service_role',to_regprocedure(r.sig),'EXECUTE') IS DISTINCT FROM r.service
    THEN RAISE EXCEPTION 'REFUND_FOLLOWUPS_CATALOG_MISMATCH: %', r.sig; END IF;
  END LOOP;
END $$;
SELECT 'refund follow-up signal postflight: exact catalog verified';
COMMIT;
