-- Read-only postflight: check the exact public projection and its effective privileges.
-- A false readiness result is a HOLD for the later cutover, not a successful readback.
begin read only;
set local search_path = pg_catalog;
do $guard$
declare
    endpoint regclass := to_regclass('public.canary_runtime_readiness_v1');
    fields text[];
    permission text;
begin
    if endpoint is null or not exists (
        select 1 from pg_class where oid = endpoint and relkind = 'v'
        and reloptions @> array['security_barrier=true']::text[]
    ) then raise exception 'canary readiness view missing or has wrong type/options'; end if;
    select array_agg(attname || ':' || format_type(atttypid, atttypmod) order by attnum)
      into fields from pg_attribute where attrelid = endpoint and attnum > 0 and not attisdropped;
    if fields is distinct from array['contract_sha256:text','observed_at:timestamp with time zone','ready:boolean'] then
        raise exception 'canary readiness projection differs';
    end if;
    if not has_table_privilege('anon', endpoint, 'SELECT')
       or has_table_privilege('anon', endpoint, 'SELECT WITH GRANT OPTION') then
        raise exception 'canary anonymous SELECT permission differs';
    end if;
    foreach permission in array array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
        if has_table_privilege('anon', endpoint, permission) then raise exception 'canary anonymous write privilege exists'; end if;
    end loop;
    if has_table_privilege('authenticated', endpoint, 'SELECT')
       or has_table_privilege('service_role', endpoint, 'SELECT')
       or has_schema_privilege('anon', 'supabase_migrations', 'USAGE')
       or has_table_privilege('anon', 'supabase_migrations.schema_migrations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') then
        raise exception 'canary read boundary differs';
    end if;
end
$guard$;
set local role anon;
do $observation$
declare
    o record;
begin
    select * into strict o from public.canary_runtime_readiness_v1;
    if o.contract_sha256 is distinct from '931128446532445a81e8393f81ec2b7d3225aefd41dcaecd021f0a24a24aff57'
       or o.observed_at is null or o.ready is distinct from true then
        raise exception 'canary readiness is not verified for the expected contract';
    end if;
end
$observation$;
select '{"canary_readiness":"VERIFIED"}'::json;
rollback;
