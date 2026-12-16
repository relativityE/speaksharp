-- Read-only preflight for 20261216190000 (J7.c): open_rwt_feedback_fence_v1 is still the exact #1811 definition before the apply.
-- Exact: md5(prosrc) must equal the #1811 body (20261114100000_rwt_feedback_fence_1811.sql) byte for byte, with the reviewed SECURITY DEFINER text shape and
-- service-role-only EXECUTE (anon, authenticated and PUBLIC none). Any difference raises. No fence RPC is invoked.
begin read only;
set local search_path = pg_catalog;
do $guard$
declare
    open_fn regprocedure := to_regprocedure('public.open_rwt_feedback_fence_v1(uuid,jsonb,text,integer)');
    role_name text;
begin
    if open_fn is null then raise exception 'open_rwt_feedback_fence_v1 missing'; end if;
    if not exists (
        select 1 from pg_proc
        where oid = open_fn and prosecdef and prorettype = 'text'::regtype and provolatile = 'v'
          and proconfig = array['search_path=""']::text[]
    ) then raise exception 'open_rwt_feedback_fence_v1 is not the reviewed SECURITY DEFINER text shape'; end if;
    if not exists (select 1 from pg_proc where oid = open_fn and md5(prosrc) = '2304ff8749952a4b9845ea6a486ac3fd') then
        raise exception 'open_rwt_feedback_fence_v1 body is not the exact #1811 body';
    end if;
    if not has_function_privilege('service_role', open_fn, 'EXECUTE') then
        raise exception 'service_role cannot execute open_rwt_feedback_fence_v1';
    end if;
    foreach role_name in array array['anon', 'authenticated'] loop
        if has_function_privilege(role_name, open_fn, 'EXECUTE') then
            raise exception '% can execute open_rwt_feedback_fence_v1', role_name;
        end if;
    end loop;
    if exists (
        select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = open_fn and a.grantee = 0 and a.privilege_type = 'EXECUTE'
    ) then raise exception 'PUBLIC can execute open_rwt_feedback_fence_v1'; end if;
end
$guard$;
select 'feedback-fence open owner-lock preflight passed (exact #1811 body; catalog only)';
commit;
