-- Persistent daily IST curated trending snapshots for cross-isolate serverless serving.
--
-- Security model:
-- - One row per IST calendar day (YYYY-MM-DD) keyed by date_key.
-- - Row-level security restricts all writes (INSERT/UPDATE/DELETE) strictly to
--   service_role while allowing read-only SELECT access.
-- - Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_daily_trending (
  date_key text primary key,
  songs jsonb not null default '[]'::jsonb,
  curated_by text not null default 'charts',
  song_count integer not null default 0,
  refresh_lease_until timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint dtunes_daily_trending_date_key_chk
    check (date_key ~ '^\d{4}-\d{2}-\d{2}$'),
  constraint dtunes_daily_trending_songs_array_chk
    check (jsonb_typeof(songs) = 'array'),
  constraint dtunes_daily_trending_curated_by_chk
    check (curated_by in ('llm+charts', 'charts')),
  constraint dtunes_daily_trending_song_count_chk
    check (song_count >= 0)
);

create index if not exists dtunes_daily_trending_date_key_desc_idx
  on public.dtunes_daily_trending (date_key desc);

alter table public.dtunes_daily_trending enable row level security;

revoke all on table public.dtunes_daily_trending from public, anon, authenticated;
grant select on table public.dtunes_daily_trending to anon, authenticated;
grant all on table public.dtunes_daily_trending to service_role;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_daily_trending'
      and policyname = 'Public read daily trending snapshots'
  ) then
    create policy "Public read daily trending snapshots"
      on public.dtunes_daily_trending
      for select
      to anon, authenticated
      using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_daily_trending'
      and policyname = 'Service role manages daily trending snapshots'
  ) then
    create policy "Service role manages daily trending snapshots"
      on public.dtunes_daily_trending
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;
