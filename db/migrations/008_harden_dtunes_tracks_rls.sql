-- Harden public.dtunes_tracks RLS and privileges, and remove ON DELETE CASCADE
-- on per-user cloud-sync tables referencing public.dtunes_tracks (id).
-- Safe to re-run in the Supabase SQL editor.

alter table public.dtunes_tracks enable row level security;

-- Replace the overly permissive FOR ALL policy with split SELECT and INSERT policies.
drop policy if exists "Users manage own dtunes_tracks rows" on public.dtunes_tracks;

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

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_tracks'
      and policyname = 'Authenticated users can insert dtunes_tracks'
  ) then
    create policy "Authenticated users can insert dtunes_tracks"
      on public.dtunes_tracks
      for insert
      to authenticated
      with check (true);
  end if;
end $$;

-- Block UPDATE and DELETE on the shared catalog for client roles;
-- only service_role or database owners may modify or delete catalog rows.
revoke update, delete on table public.dtunes_tracks from authenticated, anon;

-- Replace ON DELETE CASCADE foreign keys to public.dtunes_tracks (id) with
-- ON DELETE RESTRICT so catalog deletions cannot cascade-wipe per-user data.
do $$
declare
  t text;
  fk record;
begin
  foreach t in array array[
    'dtunes_history',
    'dtunes_likes',
    'dtunes_library',
    'dtunes_playlist_items',
    'dtunes_search_history',
    'dtunes_listening_stats'
  ] loop
    for fk in
      select c.conname
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any(c.conkey)
      where c.contype = 'f'
        and c.conrelid = format('public.%I', t)::regclass
        and c.confrelid = 'public.dtunes_tracks'::regclass
        and a.attname = 'track_id'
        and array_length(c.conkey, 1) = 1
        and c.confdeltype <> 'r'
    loop
      execute format('alter table public.%I drop constraint %I', t, fk.conname);
    end loop;

    if not exists (
      select 1
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any(c.conkey)
      where c.contype = 'f'
        and c.conrelid = format('public.%I', t)::regclass
        and c.confrelid = 'public.dtunes_tracks'::regclass
        and a.attname = 'track_id'
        and array_length(c.conkey, 1) = 1
        and c.confdeltype = 'r'
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (track_id) references public.dtunes_tracks (id) on delete restrict',
        t,
        t || '_track_id_fkey'
      );
    end if;
  end loop;
end $$;
