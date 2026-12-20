-- Read-only postflight for 20261217180000 (the J7.c repair's lint forward fix): installed exactly, and the target still repairable.
-- Exact: md5(prosrc) of repin_run_owned_start_recovery_j7c_v1 equals the migration's body byte for byte, with the reviewed
-- SECURITY DEFINER shape and service-role-only EXECUTE (anon, authenticated and PUBLIC none). The target table still holds
-- exactly the J7.c target, pinned and NOT yet recovered (the state the repair exists for). The function's owner can read the
-- account, its profile and its cleanup claim, and update the target row. Nothing is invoked; no pin or account is read.
begin read only;
set local search_path = pg_catalog;
do $guard$
declare
    repin_fn regprocedure := to_regprocedure('public.repin_run_owned_start_recovery_j7c_v1(text)');
    owner_name name;
    role_name text;
    rel text;
begin
    if repin_fn is null then raise exception 'repin_run_owned_start_recovery_j7c_v1 missing'; end if;
    if not exists (select 1 from pg_proc where oid = repin_fn and prosecdef and prorettype = 'jsonb'::regtype
          and provolatile = 'v' and proconfig = array['search_path=""']::text[] and md5(prosrc) = '0d4007fc827881d6dcedf6c5b24a6aa0')
    then raise exception 'repin_run_owned_start_recovery_j7c_v1 is not the exact reviewed typed definition'; end if;
    if not has_function_privilege('service_role', repin_fn, 'EXECUTE') then raise exception 'service_role cannot execute the repin'; end if;
    foreach role_name in array array['anon', 'authenticated'] loop
        if has_function_privilege(role_name, repin_fn, 'EXECUTE') then raise exception '% can execute the repin', role_name; end if;
    end loop;
    if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = repin_fn and a.grantee = 0 and a.privilege_type = 'EXECUTE') then raise exception 'PUBLIC can execute the repin'; end if;
    if (select count(*) from public.run_owned_start_recovery_targets) <> 1 or not exists (
        select 1 from public.run_owned_start_recovery_targets t
        where t.target_key = '2026-12-16-run-49809044924/J7.c' and t.completed_at is null and t.owner_digest is not null
          and t.pinned_at is not null and t.recovered_user_id is null
    ) then raise exception 'run_owned_start_recovery_targets is not exactly the pinned, unrecovered J7.c target'; end if;
    select pg_get_userbyid(proowner) into owner_name from pg_proc where oid = repin_fn;
    if not has_table_privilege(owner_name, 'public.run_owned_start_recovery_targets', 'SELECT,UPDATE') then
        raise exception 'the repin owner cannot update the target';
    end if;
    foreach rel in array array['auth.users', 'public.user_profiles', 'public.account_save_journal_cleanup_claims'] loop
        if not has_table_privilege(owner_name, rel, 'SELECT,UPDATE') then raise exception 'the repin owner cannot lock %', rel; end if;
    end loop;
end
$guard$;
select 'run-owned start recovery typed repin postflight passed (exact typed body, pinned unrecovered J7.c target; catalog only)';
commit;
