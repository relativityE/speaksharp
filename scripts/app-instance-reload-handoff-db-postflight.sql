-- Read-only postflight for 20261215170000 (J6): the released-instance column and the three function contracts.
-- Function bodies are compared against the migration's own source by the unit test; here the installed shape, owner
-- settings and effective privileges are checked. Any difference raises and holds the release.
begin read only;
set local search_path = pg_catalog;
do $guard$
declare
    release_fn regprocedure := to_regprocedure('public.release_app_instance(uuid)');
    handoff_fn regprocedure := to_regprocedure('public.handoff_app_instance(uuid,uuid)');
    renew_fn regprocedure := to_regprocedure('public.renew_app_instance(uuid)');
    fn regprocedure;
    role_name text;
begin
    if not exists (
        select 1 from pg_attribute
        where attrelid = 'public.active_app_instance'::regclass and attname = 'released_instance_id'
          and atttypid = 'uuid'::regtype and not attnotnull and not attisdropped
    ) then raise exception 'active_app_instance.released_instance_id missing or has the wrong type'; end if;
    if release_fn is null or handoff_fn is null or renew_fn is null then raise exception 'app-instance release/handoff function missing'; end if;
    foreach fn in array array[release_fn, handoff_fn, renew_fn] loop
        if not exists (
            select 1 from pg_proc
            where oid = fn and prosecdef and prorettype = 'boolean'::regtype and provolatile = 'v'
              and proconfig = array['search_path=""']::text[]
        ) then raise exception 'app-instance function % is not the reviewed SECURITY DEFINER boolean shape', fn; end if;
        if not has_function_privilege('authenticated', fn, 'EXECUTE') then
            raise exception 'authenticated cannot execute %', fn;
        end if;
        foreach role_name in array array['anon', 'service_role'] loop
            if has_function_privilege(role_name, fn, 'EXECUTE') then
                raise exception '% can execute %', role_name, fn;
            end if;
        end loop;
        if exists (
            select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = fn and a.grantee = 0 and a.privilege_type = 'EXECUTE'
        ) then raise exception 'PUBLIC can execute %', fn; end if;
    end loop;
    if not exists (
        select 1 from pg_proc where oid = renew_fn
          and strpos(prosrc, 'a.released_instance_id IS DISTINCT FROM a.instance_id') > 0
    ) then raise exception 'app-instance heartbeat must respect pagehide grace'; end if;
end
$guard$;
select 'app-instance reload handoff postflight passed (catalog only; no app-instance RPC invoked)';
commit;
