begin;
-- Public status only; no version list, credential, or customer data is exposed.
-- The fixed contract digest covers the full required migration set for the supported release.
create or replace view public.canary_runtime_readiness_v1 with (security_barrier = true) as
select '62b4110dd9ebc7068ec3f3f681db4d02b4257028b163f391dc56b7e1b7059d8f'::text as contract_sha256,
       pg_catalog.statement_timestamp() as observed_at,
       not exists (
           select 1 from pg_catalog.unnest(array['20260812002000', '20260811143000', '20260812030000', '20260812039500', '20260812040000', '20260812041000', '20260812041500', '20260812041600', '20260819120000', '20260829120000', '20260904150000', '20260910193000', '20260914214307', '20260923120000', '20260924150000', '20260926190000', '20260928120000', '20261013120000', '20261013140000', '20261013180000', '20261016090000', '20261016180000', '20261017200000', '20261018090000', '20261018170000', '20261019010000', '20261019055102', '20261019202856', '20261020230653', '20261024083000', '20261025021046', '20261110173548', '20261112133000', '20261114100000', '20261114170000', '20261117105700', '20261119120000', '20261119200000', '20261027192550', '20261126005433', '20261127144500', '20261127210000', '20261129190000', '20261129230000', '20261128220000', '20261129233000', '20261204120000', '20261205030000', '20261205160000', '20261207140000', '20261203180000', '20261208010000', '20261215170000', '20261216190000', '20261217013000', '20261217140000', '20261217180000']::text[]) as required(version)
           where not exists (
               select 1 from supabase_migrations.schema_migrations as applied
               where applied.version = required.version
           )
       ) as ready;
revoke all on table public.canary_runtime_readiness_v1 from public, anon, authenticated, service_role;
grant select on table public.canary_runtime_readiness_v1 to anon;
commit;
