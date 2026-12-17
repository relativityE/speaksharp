-- Read-only postflight for 20261217013000 (J7.c recovery): the run-owned interrupted-Start recovery is installed exactly.
-- Exact: md5(prosrc) of the four functions equals the migration's bodies byte for byte, with the reviewed SECURITY DEFINER shape
-- and service-role-only EXECUTE (anon, authenticated and PUBLIC none). The target table has RLS on and no client grant, and
-- holds exactly the J7.c target, its owner pin NOT yet registered and NOT yet recovered. The functions' owner can delete the account and every row the
-- recovery removes (a permission gap would only roll the recovery back; this proves it will not). Nothing is invoked.
begin read only;
set local search_path = pg_catalog;
do $guard$
declare
    recover_fn regprocedure := to_regprocedure('public.recover_run_owned_interrupted_start_v1(text,text)');
    read_fn regprocedure := to_regprocedure('public.read_run_owned_start_recovery_v1(text)');
    account_fn regprocedure := to_regprocedure('public.read_run_owned_start_recovery_account_v1(text,text)');
    register_fn regprocedure := to_regprocedure('public.register_run_owned_start_recovery_pin_v1(text,text)');
    fn regprocedure;
    owner_name name;
    role_name text;
    rel text;
begin
    if recover_fn is null or read_fn is null or account_fn is null or register_fn is null then raise exception 'run-owned start recovery functions missing'; end if;
    if not exists (select 1 from pg_proc where oid = recover_fn and prosecdef and prorettype = 'jsonb'::regtype
          and provolatile = 'v' and proconfig = array['search_path=""']::text[] and md5(prosrc) = 'f769cda3c08610dfc70560b9ba44dfe3')
    then raise exception 'recover_run_owned_interrupted_start_v1 is not the exact reviewed definition'; end if;
    if not exists (select 1 from pg_proc where oid = read_fn and prosecdef and prorettype = 'jsonb'::regtype
          and provolatile = 's' and proconfig = array['search_path=""']::text[] and md5(prosrc) = '8de1d991932e411b2795f366dd13ba65')
    then raise exception 'read_run_owned_start_recovery_v1 is not the exact reviewed definition'; end if;
    if not exists (select 1 from pg_proc where oid = account_fn and prosecdef and prorettype = 'jsonb'::regtype
          and provolatile = 's' and proconfig = array['search_path=""']::text[] and md5(prosrc) = '93458f9f8c28a18b8f6be754568814b9')
    then raise exception 'read_run_owned_start_recovery_account_v1 is not the exact reviewed definition'; end if;
    if not exists (select 1 from pg_proc where oid = register_fn and prosecdef and prorettype = 'jsonb'::regtype
          and provolatile = 'v' and proconfig = array['search_path=""']::text[] and md5(prosrc) = '5d03fa4d828e698ddc5912c9c7690d44')
    then raise exception 'register_run_owned_start_recovery_pin_v1 is not the exact reviewed definition'; end if;
    foreach fn in array array[recover_fn, read_fn, account_fn, register_fn] loop
        if not has_function_privilege('service_role', fn, 'EXECUTE') then raise exception 'service_role cannot execute %', fn; end if;
        foreach role_name in array array['anon', 'authenticated'] loop
            if has_function_privilege(role_name, fn, 'EXECUTE') then raise exception '% can execute %', role_name, fn; end if;
        end loop;
        if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = fn and a.grantee = 0 and a.privilege_type = 'EXECUTE') then raise exception 'PUBLIC can execute %', fn; end if;
    end loop;
    if not exists (select 1 from pg_class where oid = 'public.run_owned_start_recovery_targets'::regclass and relrowsecurity) then
        raise exception 'run_owned_start_recovery_targets RLS is off';
    end if;
    foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
        if has_table_privilege(role_name, 'public.run_owned_start_recovery_targets', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') then
            raise exception '% has access to run_owned_start_recovery_targets', role_name;
        end if;
    end loop;
    if (select count(*) from public.run_owned_start_recovery_targets) <> 1 or not exists (
        select 1 from public.run_owned_start_recovery_targets t
        where t.target_key = '2026-12-16-run-49809044924/J7.c' and t.run_id = '49809044924' and t.run_attempt = 1 and t.leg = 'J7.c'
          and t.email_pattern = '^rwt-journey-adverse-offline-mid-download-[0-9]{13}-49809044924@speaksharp\.test$'
          and t.run_binding = '{"role":"rwt-journey","runId":"49809044924","runAttempt":"1","repository":"relativityE/speaksharp","workflow":"relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main"}'::jsonb
          and t.completed_at is null and t.owner_digest is null and t.pinned_at is null and t.found is null
          and t.recovered_user_id is null
    ) then raise exception 'run_owned_start_recovery_targets is not exactly the J7.c target, unpinned and unrecovered'; end if;
    select pg_get_userbyid(proowner) into owner_name from pg_proc where oid = recover_fn;
    if not has_table_privilege(owner_name, 'auth.users', 'SELECT,DELETE') then
        raise exception 'the recovery owner cannot delete auth.users';
    end if;
    foreach rel in array array['public.active_recording_lease', 'public.account_save_obligations',
        'public.account_save_journal_cleanup_claims', 'public.trial_entitlements', 'public.run_owned_start_recovery_targets'] loop
        if not has_table_privilege(owner_name, rel, 'SELECT,DELETE') then raise exception 'the recovery owner cannot delete %', rel; end if;
    end loop;
    if not has_table_privilege(owner_name, 'public.recording_start_abandonments', 'INSERT') then
        raise exception 'the recovery owner cannot record the abandonment';
    end if;
end
$guard$;
select 'run-owned start recovery postflight passed (exact bodies, unpinned unrecovered J7.c target; catalog only)';
commit;
