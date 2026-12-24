-- Inverse #29 only; fails closed on later ACL drift. Source only, separate apply authorization.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
SET LOCAL search_path=public,pg_temp;
LOCK TABLE public.user_goals IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  tbl regclass := 'public.user_goals'::regclass;
  actor oid := 'authenticated'::regrole;
  owner oid := 'postgres'::regrole;
  predicate constant text := '((auth.uid()=user_id)AND(SELECTcurrent_account_has_product_access()AScurrent_account_has_product_access))';
  expected_columns constant text[] := ARRAY['id','user_id','weekly_goal','clarity_goal','created_at','updated_at'];
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=tbl AND relkind='r'
    AND relrowsecurity AND NOT relforcerowsecurity AND relowner=owner)
    OR (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
        WHERE attrelid=tbl AND attnum>0 AND NOT attisdropped) IS DISTINCT FROM expected_columns
    THEN RAISE EXCEPTION 'GOAL_SYNC_STOP_SCHEMA_OR_RLS_DRIFT'; END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE oid IN (actor,'anon'::regrole) AND (rolsuper OR rolbypassrls))
    OR NOT has_schema_privilege('authenticated','public','USAGE')
    OR has_table_privilege('authenticated',tbl,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_table_privilege('anon',tbl,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_any_column_privilege('anon',tbl,'SELECT,INSERT,UPDATE,REFERENCES')
    OR EXISTS(SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl WHERE c.oid=tbl
      AND acl.grantee NOT IN (owner,'service_role'::regrole))
    THEN RAISE EXCEPTION 'GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT'; END IF;
  IF (SELECT count(*) FROM pg_policy WHERE polrelid=tbl)<>3
    OR (SELECT count(*) FROM pg_policy WHERE polrelid=tbl AND polpermissive AND polroles=ARRAY[actor]
      AND ((polcmd='r' AND polname='Users can view own goals'
            AND regexp_replace(pg_get_expr(polqual,polrelid),'\s','','g')=predicate AND polwithcheck IS NULL)
        OR (polcmd='a' AND polname='Users can insert own goals'
            AND polqual IS NULL AND regexp_replace(pg_get_expr(polwithcheck,polrelid),'\s','','g')=predicate)
        OR (polcmd='w' AND polname='Users can update own goals'
            AND regexp_replace(pg_get_expr(polqual,polrelid),'\s','','g')=predicate
            AND regexp_replace(pg_get_expr(polwithcheck,polrelid),'\s','','g')=predicate)))<>3
    THEN RAISE EXCEPTION 'GOAL_SYNC_STOP_OWNER_OR_ENTITLEMENT_POLICY_DRIFT'; END IF;
  -- The existing product-access helpers' source is bound to reviewed bytes; no function is changed.
  IF (SELECT count(*) FROM pg_proc WHERE proowner=owner AND provolatile='s'
      AND proconfig=ARRAY['search_path=public, pg_temp'] AND (
        (oid='public.effective_subscription_tier(text,timestamp with time zone,text,text,timestamp with time zone)'::regprocedure
         AND NOT prosecdef AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='2e1580e9fbcb35c2090976d8f9e2c34f549c9b2f7fbef0820493bc092ca71745')
        OR (oid='public.account_has_product_access(uuid)'::regprocedure AND prosecdef
         AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='4524cea1189e57dd875ec25c77ec12b8d2a17237972c9b37af2899b01799a226')
        OR (oid='public.current_account_has_product_access()'::regprocedure AND prosecdef
         AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='8ea49a54d645ff798da41691534587aee8364e8576f7d2ea48ab9cf593b9886b')
      ))<>3
    OR NOT has_function_privilege('authenticated','public.current_account_has_product_access()','EXECUTE')
    OR has_function_privilege('anon','public.current_account_has_product_access()','EXECUTE')
    OR has_function_privilege('authenticated','public.account_has_product_access(uuid)','EXECUTE')
    OR has_function_privilege('anon','public.account_has_product_access(uuid)','EXECUTE')
    THEN RAISE EXCEPTION 'GOAL_SYNC_STOP_PRODUCT_ACCESS_FUNCTION_DRIFT'; END IF;
  IF (SELECT count(*) FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
      WHERE a.attrelid=tbl AND a.attnum>0 AND NOT a.attisdropped)<>10
    OR EXISTS(SELECT 1 FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
      WHERE a.attrelid=tbl AND a.attnum>0 AND NOT a.attisdropped
      AND (x.grantee<>actor OR x.grantor<>owner OR x.is_grantable
        OR (x.privilege_type<>'SELECT' AND NOT (
          x.privilege_type IN ('INSERT','UPDATE') AND a.attname IN ('user_id','weekly_goal')))))
    OR EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=tbl AND a.attnum>0 AND NOT a.attisdropped
      AND (NOT has_column_privilege('authenticated',tbl,a.attnum,'SELECT')
        OR (a.attname IN ('user_id','weekly_goal') AND (
            NOT has_column_privilege('authenticated',tbl,a.attnum,'INSERT')
            OR NOT has_column_privilege('authenticated',tbl,a.attnum,'UPDATE')))))
    THEN RAISE EXCEPTION 'GOAL_SYNC_STOP_ROLLBACK_ACL_DRIFT'; END IF;
END $$;
REVOKE SELECT (id,user_id,weekly_goal,clarity_goal,created_at,updated_at) ON public.user_goals FROM authenticated;
REVOKE INSERT (user_id,weekly_goal), UPDATE (user_id,weekly_goal) ON public.user_goals FROM authenticated;
COMMIT;
