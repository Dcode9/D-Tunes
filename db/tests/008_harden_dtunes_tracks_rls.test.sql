-- PostgreSQL verification test for migrations 005 through 008:
--   - public.dtunes_tracks RLS allows SELECT and INSERT (including ON CONFLICT DO NOTHING)
--     for role `authenticated`, and rejects UPDATE and DELETE for `authenticated` and `anon`.
--   - Six per-user tables referencing public.dtunes_tracks (id) use ON DELETE RESTRICT
--     so deleting a catalog track cannot cascade-wipe per-user cloud data.
--   - Migration 008 cleanly upgrades legacy pre-008 schemas and is idempotent on re-run.
--
-- Usage (from repo root):
--   psql -v ON_ERROR_STOP=1 -f db/tests/008_harden_dtunes_tracks_rls.test.sql

\set ON_ERROR_STOP on

-- 1. Bootstrap minimal Supabase-compatible auth schema and roles for standalone Postgres.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end $$;

create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- Mirror Supabase default privileges so tables created in public start with
-- full CRUD grants to anon/authenticated before migration 008 revokes them.
alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated, service_role;

-- 2. Apply migrations 005 through 008.
\i db/migrations/005_cloud_sync_schema.sql
\i db/migrations/006_api_persistence.sql
\i db/migrations/007_mix_feedback.sql
\i db/migrations/008_harden_dtunes_tracks_rls.sql

-- 3. Simulate a legacy pre-008 state (FOR ALL policy + UPDATE/DELETE grants + ON DELETE CASCADE FKs)
--    and verify migration 008 cleanly upgrades it.
do $$
declare
  t text;
begin
  drop policy if exists "Authenticated users can read dtunes_tracks" on public.dtunes_tracks;
  drop policy if exists "Authenticated users can insert dtunes_tracks" on public.dtunes_tracks;
  create policy "Users manage own dtunes_tracks rows"
    on public.dtunes_tracks for all to authenticated using (true) with check (true);
  grant update, delete on table public.dtunes_tracks to authenticated, anon;

  foreach t in array array[
    'dtunes_history',
    'dtunes_likes',
    'dtunes_library',
    'dtunes_playlist_items',
    'dtunes_search_history',
    'dtunes_listening_stats'
  ] loop
    execute format('alter table public.%I drop constraint %I', t, t || '_track_id_fkey');
    execute format(
      'alter table public.%I add constraint %I foreign key (track_id) references public.dtunes_tracks (id) on delete cascade',
      t,
      t || '_track_id_fkey'
    );
  end loop;
end $$;

\i db/migrations/008_harden_dtunes_tracks_rls.sql

-- 4. Verify idempotency: re-running 008 and 005 must succeed and not recreate the legacy policy.
\i db/migrations/008_harden_dtunes_tracks_rls.sql
\i db/migrations/005_cloud_sync_schema.sql

-- 5. Verify catalog policy metadata and foreign key delete actions.
do $$
declare
  t text;
  legacy_count integer;
  select_count integer;
  insert_count integer;
  non_restrict_count integer;
  restrict_count integer;
  playback_deltype "char";
begin
  select count(*) into legacy_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_tracks'
    and policyname = 'Users manage own dtunes_tracks rows';
  if legacy_count <> 0 then
    raise exception 'Expected legacy FOR ALL policy to be absent, found %', legacy_count;
  end if;

  select count(*) into select_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_tracks'
    and cmd = 'SELECT'
    and 'authenticated' = any(roles);
  if select_count <> 1 then
    raise exception 'Expected 1 SELECT policy for authenticated on dtunes_tracks, found %', select_count;
  end if;

  select count(*) into insert_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_tracks'
    and cmd = 'INSERT'
    and 'authenticated' = any(roles);
  if insert_count <> 1 then
    raise exception 'Expected 1 INSERT policy for authenticated on dtunes_tracks, found %', insert_count;
  end if;

  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_tracks'
      and cmd in ('UPDATE', 'DELETE', 'ALL')
  ) then
    raise exception 'Unexpected UPDATE/DELETE/ALL policy found on public.dtunes_tracks';
  end if;

  foreach t in array array[
    'dtunes_history',
    'dtunes_likes',
    'dtunes_library',
    'dtunes_playlist_items',
    'dtunes_search_history',
    'dtunes_listening_stats'
  ] loop
    select count(*) into non_restrict_count
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any(c.conkey)
    where c.contype = 'f'
      and c.conrelid = format('public.%I', t)::regclass
      and c.confrelid = 'public.dtunes_tracks'::regclass
      and a.attname = 'track_id'
      and c.confdeltype <> 'r';
    if non_restrict_count <> 0 then
      raise exception 'Table % still has non-RESTRICT FK to dtunes_tracks', t;
    end if;

    select count(*) into restrict_count
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any(c.conkey)
    where c.contype = 'f'
      and c.conrelid = format('public.%I', t)::regclass
      and c.confrelid = 'public.dtunes_tracks'::regclass
      and a.attname = 'track_id'
      and c.confdeltype = 'r';
    if restrict_count <> 1 then
      raise exception 'Table % expected 1 ON DELETE RESTRICT FK to dtunes_tracks, found %', t, restrict_count;
    end if;
  end loop;

  -- dtunes_playback_state should keep ON DELETE SET NULL ('n').
  select c.confdeltype into playback_deltype
  from pg_constraint c
  join pg_attribute a
    on a.attrelid = c.conrelid
   and a.attnum = any(c.conkey)
  where c.contype = 'f'
    and c.conrelid = 'public.dtunes_playback_state'::regclass
    and c.confrelid = 'public.dtunes_tracks'::regclass
    and a.attname = 'track_id';
  if playback_deltype <> 'n' then
    raise exception 'Expected dtunes_playback_state.track_id FK to remain ON DELETE SET NULL, got %', playback_deltype;
  end if;
end $$;

-- 6. Verify runtime behavior as role `authenticated`.
begin;
  set local role authenticated;

  -- INSERT a new track must succeed.
  insert into public.dtunes_tracks (id, title, artist)
  values ('track-auth-1', 'Original Title', 'Original Artist')
  on conflict (id) do nothing;

  -- Duplicate INSERT ... ON CONFLICT (id) DO NOTHING must succeed without modifying the row.
  insert into public.dtunes_tracks (id, title, artist)
  values ('track-auth-1', 'Overwrite Attempt', 'Evil Artist')
  on conflict (id) do nothing;

  -- SELECT must return the original row intact.
  do $$
  declare
    found_title text;
  begin
    select title into found_title
    from public.dtunes_tracks
    where id = 'track-auth-1';

    if found_title is distinct from 'Original Title' then
      raise exception 'Expected Original Title, got %', found_title;
    end if;
  end $$;

  -- UPDATE must fail with insufficient_privilege (42501).
  do $$
  begin
    update public.dtunes_tracks
    set title = 'Tampered Title'
    where id = 'track-auth-1';
    raise exception 'Expected UPDATE by authenticated to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  -- DELETE must fail with insufficient_privilege (42501).
  do $$
  begin
    delete from public.dtunes_tracks
    where id = 'track-auth-1';
    raise exception 'Expected DELETE by authenticated to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- 7. Verify runtime behavior as role `anon`.
begin;
  set local role anon;

  do $$
  begin
    insert into public.dtunes_tracks (id, title)
    values ('track-anon-1', 'Anon Track');
    raise exception 'Expected INSERT by anon to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  do $$
  begin
    update public.dtunes_tracks
    set title = 'Anon Tamper'
    where id = 'track-auth-1';
    raise exception 'Expected UPDATE by anon to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  do $$
  begin
    delete from public.dtunes_tracks
    where id = 'track-auth-1';
    raise exception 'Expected DELETE by anon to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- 8. Verify ON DELETE RESTRICT prevents deleting a referenced track even for privileged roles
--    across all six dependent user tables.
do $$
declare
  uid uuid := '11111111-2222-4333-8444-555555555555';
  pid uuid := 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
begin
  insert into auth.users (id) values (uid) on conflict (id) do nothing;
  insert into public.dtunes_playlists (id, user_id, name)
  values (pid, uid, 'Test Playlist')
  on conflict (id) do nothing;

  -- dtunes_history
  insert into public.dtunes_tracks (id, title) values ('t-hist', 'Hist Track') on conflict (id) do nothing;
  insert into public.dtunes_history (user_id, track_id) values (uid, 't-hist');
  begin
    delete from public.dtunes_tracks where id = 't-hist';
    raise exception 'Expected DELETE to fail when referenced by dtunes_history';
  exception when foreign_key_violation then null;
  end;

  -- dtunes_likes
  insert into public.dtunes_tracks (id, title) values ('t-like', 'Like Track') on conflict (id) do nothing;
  insert into public.dtunes_likes (user_id, track_id) values (uid, 't-like');
  begin
    delete from public.dtunes_tracks where id = 't-like';
    raise exception 'Expected DELETE to fail when referenced by dtunes_likes';
  exception when foreign_key_violation then null;
  end;

  -- dtunes_library
  insert into public.dtunes_tracks (id, title) values ('t-lib', 'Lib Track') on conflict (id) do nothing;
  insert into public.dtunes_library (user_id, track_id) values (uid, 't-lib');
  begin
    delete from public.dtunes_tracks where id = 't-lib';
    raise exception 'Expected DELETE to fail when referenced by dtunes_library';
  exception when foreign_key_violation then null;
  end;

  -- dtunes_playlist_items
  insert into public.dtunes_tracks (id, title) values ('t-pl', 'Playlist Track') on conflict (id) do nothing;
  insert into public.dtunes_playlist_items (playlist_id, track_id, position) values (pid, 't-pl', 0);
  begin
    delete from public.dtunes_tracks where id = 't-pl';
    raise exception 'Expected DELETE to fail when referenced by dtunes_playlist_items';
  exception when foreign_key_violation then null;
  end;

  -- dtunes_search_history
  insert into public.dtunes_tracks (id, title) values ('t-search', 'Search Track') on conflict (id) do nothing;
  insert into public.dtunes_search_history (user_id, track_id, query) values (uid, 't-search', 'test');
  begin
    delete from public.dtunes_tracks where id = 't-search';
    raise exception 'Expected DELETE to fail when referenced by dtunes_search_history';
  exception when foreign_key_violation then null;
  end;

  -- dtunes_listening_stats
  insert into public.dtunes_tracks (id, title) values ('t-stats', 'Stats Track') on conflict (id) do nothing;
  insert into public.dtunes_listening_stats (user_id, track_id, play_count) values (uid, 't-stats', 1);
  begin
    delete from public.dtunes_tracks where id = 't-stats';
    raise exception 'Expected DELETE to fail when referenced by dtunes_listening_stats';
  exception when foreign_key_violation then null;
  end;
end $$;
