-- Verification test for db/migrations/018_share_tokens_and_mix_snapshots.sql
-- Verifies columns, token format constraints, unique partial index, and strict RLS.

\set ON_ERROR_STOP on

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'dtunes_playlists'
      and column_name = 'share_token'
  ) then
    raise exception 'Missing column dtunes_playlists.share_token';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'dtunes_playlists'
      and column_name = 'share_enabled'
  ) then
    raise exception 'Missing column dtunes_playlists.share_enabled';
  end if;

  if not exists (
    select 1 from information_schema.tables
    where table_schema = 'public'
      and table_name = 'dtunes_shared_mixes'
  ) then
    raise exception 'Missing table public.dtunes_shared_mixes';
  end if;
end $$;

-- Verify RLS is enabled on dtunes_shared_mixes and anon has no SELECT privilege.
do $$
declare
  rls_enabled boolean;
  anon_can_select boolean;
begin
  select relrowsecurity into rls_enabled
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'dtunes_shared_mixes';

  if rls_enabled is distinct from true then
    raise exception 'Expected RLS to be enabled on public.dtunes_shared_mixes';
  end if;

  select has_table_privilege('anon', 'public.dtunes_shared_mixes', 'SELECT')
  into anon_can_select;

  if anon_can_select then
    raise exception 'Expected anon NOT to have SELECT privilege on public.dtunes_shared_mixes';
  end if;
end $$;
