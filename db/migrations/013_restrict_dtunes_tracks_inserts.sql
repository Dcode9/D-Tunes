-- Restrict public.dtunes_tracks writes to verified server-side service_role calls.
-- Drops the open client INSERT policy and revokes INSERT privileges from authenticated and anon.
-- Safe to re-run in the Supabase SQL editor.

alter table public.dtunes_tracks enable row level security;

-- Drop any legacy or open client write policies on the shared track catalog.
drop policy if exists "Authenticated users can insert dtunes_tracks" on public.dtunes_tracks;
drop policy if exists "Users manage own dtunes_tracks rows" on public.dtunes_tracks;

-- Keep read-only SELECT access for authenticated clients.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_tracks'
      and policyname = 'Authenticated users can read dtunes_tracks'
  ) then
    create policy "Authenticated users can read dtunes_tracks"
      on public.dtunes_tracks
      for select
      to authenticated
      using (true);
  end if;
end $$;

-- Block INSERT, UPDATE, and DELETE on the shared catalog for client roles;
-- only service_role or database owners may write catalog rows.
revoke insert on table public.dtunes_tracks from authenticated, anon;
revoke update, delete on table public.dtunes_tracks from authenticated, anon;
