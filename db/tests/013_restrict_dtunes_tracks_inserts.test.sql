-- PostgreSQL verification test for migrations 005 through 009:
--   - public.dtunes_tracks RLS allows SELECT for role `authenticated`,
--     and rejects INSERT, UPDATE, and DELETE for `authenticated` and `anon`
--     with insufficient_privilege (42501).
--   - service_role can insert canonical catalog rows that authenticated clients can read.
--   - Migration 009 cleanly upgrades pre-009 schemas and is idempotent on re-run.
--
-- Usage (from repo root):
--   psql -v ON_ERROR_STOP=1 -f db/tests/013_restrict_dtunes_tracks_inserts.test.sql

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
-- full CRUD grants to anon/authenticated before migrations revoke them.
alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated, service_role;

-- 2. Apply migrations 005 through 009, 013, and 017 in sequence.
\i db/migrations/005_cloud_sync_schema.sql
\i db/migrations/006_api_persistence.sql
\i db/migrations/007_mix_feedback.sql
\i db/migrations/008_harden_dtunes_tracks_rls.sql
\i db/migrations/009_cloud_sync_hardening.sql
\i db/migrations/013_restrict_dtunes_tracks_inserts.sql
\i db/migrations/017_fix_atomic_sync_rpcs_rls.sql

-- 3. Simulate a pre-013 state (open INSERT policy + INSERT grant) and verify migration 013 revokes it.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_tracks'
      and policyname = 'Authenticated users can insert dtunes_tracks'
  ) then
    create policy "Authenticated users can insert dtunes_tracks"
      on public.dtunes_tracks for insert to authenticated with check (true);
  end if;
  grant insert on table public.dtunes_tracks to authenticated, anon;
end $$;

\i db/migrations/013_restrict_dtunes_tracks_inserts.sql

-- 4. Verify idempotency: re-running 013, 005, and 017 must succeed and not recreate the INSERT policy.
\i db/migrations/013_restrict_dtunes_tracks_inserts.sql
\i db/migrations/005_cloud_sync_schema.sql
\i db/migrations/017_fix_atomic_sync_rpcs_rls.sql

-- 5. Verify policy metadata on public.dtunes_tracks.
do $$
declare
  select_count integer;
  write_count integer;
begin
  select count(*) into select_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_tracks'
    and cmd = 'SELECT'
    and 'authenticated' = any(roles);
  if select_count <> 1 then
    raise exception 'Expected 1 SELECT policy for authenticated on dtunes_tracks, found %', select_count;
  end if;

  select count(*) into write_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_tracks'
    and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL');
  if write_count <> 0 then
    raise exception 'Expected 0 INSERT/UPDATE/DELETE/ALL policies on dtunes_tracks, found %', write_count;
  end if;
end $$;

-- 6. Seed a canonical row as service_role (verified server write).
begin;
  set local role service_role;
  insert into public.dtunes_tracks (id, title, artist, album, source, metadata)
  values ('server-track-1', 'Canonical Title', 'Canonical Artist', 'Canonical Album', 'jiosaavn', '{"album":"Canonical Album","year":2026}'::jsonb)
  on conflict (id) do nothing;
commit;

-- 7. Verify runtime behavior as role `authenticated`.
begin;
  set local role authenticated;

  -- SELECT must succeed for authenticated users.
  do $$
  declare
    found_title text;
  begin
    select title into found_title
    from public.dtunes_tracks
    where id = 'server-track-1';

    if found_title is distinct from 'Canonical Title' then
      raise exception 'Expected Canonical Title, got %', found_title;
    end if;
  end $$;

  -- Direct INSERT by authenticated must fail with insufficient_privilege (42501).
  do $$
  begin
    insert into public.dtunes_tracks (id, title)
    values ('test-id', 'test');
    raise exception 'Expected INSERT by authenticated to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  -- UPDATE by authenticated must fail with insufficient_privilege (42501).
  do $$
  begin
    update public.dtunes_tracks
    set title = 'Tampered Title'
    where id = 'server-track-1';
    raise exception 'Expected UPDATE by authenticated to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  -- DELETE by authenticated must fail with insufficient_privilege (42501).
  do $$
  begin
    delete from public.dtunes_tracks
    where id = 'server-track-1';
    raise exception 'Expected DELETE by authenticated to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- 8. Verify runtime behavior as role `anon`.
begin;
  set local role anon;

  do $$
  begin
    insert into public.dtunes_tracks (id, title)
    values ('anon-track-1', 'Anon Track');
    raise exception 'Expected INSERT by anon to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  do $$
  begin
    update public.dtunes_tracks
    set title = 'Anon Tamper'
    where id = 'server-track-1';
    raise exception 'Expected UPDATE by anon to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  do $$
  begin
    delete from public.dtunes_tracks
    where id = 'server-track-1';
    raise exception 'Expected DELETE by anon to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- 9. Verify atomic sync RPCs (save_playlist_atomic, upsert_playback_state_atomic) remain
--    SECURITY INVOKER, work for authenticated users with service_role-registered tracks,
--    and roll back cleanly on unregistered tracks without wiping existing playlist items.
do $$
declare
  save_definer boolean;
  pb_definer boolean;
begin
  select p.prosecdef into save_definer
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'save_playlist_atomic';
  if save_definer is distinct from false then
    raise exception 'Expected save_playlist_atomic to remain SECURITY INVOKER';
  end if;

  select p.prosecdef into pb_definer
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'upsert_playback_state_atomic';
  if pb_definer is distinct from false then
    raise exception 'Expected upsert_playback_state_atomic to remain SECURITY INVOKER';
  end if;

  if not has_function_privilege('authenticated', 'public.save_playlist_atomic(text, jsonb, jsonb, uuid)', 'execute') then
    raise exception 'Expected authenticated to have EXECUTE on public.save_playlist_atomic';
  end if;
  if has_function_privilege('anon', 'public.save_playlist_atomic(text, jsonb, jsonb, uuid)', 'execute') then
    raise exception 'Expected anon NOT to have EXECUTE on public.save_playlist_atomic';
  end if;
  if not has_function_privilege('authenticated', 'public.upsert_playback_state_atomic(jsonb, jsonb, timestamptz)', 'execute') then
    raise exception 'Expected authenticated to have EXECUTE on public.upsert_playback_state_atomic';
  end if;
  if has_function_privilege('anon', 'public.upsert_playback_state_atomic(jsonb, jsonb, timestamptz)', 'execute') then
    raise exception 'Expected anon NOT to have EXECUTE on public.upsert_playback_state_atomic';
  end if;
end $$;

insert into auth.users (id)
values ('11111111-2222-4333-8444-555555555555')
on conflict (id) do nothing;

begin;
  set local role service_role;
  insert into public.dtunes_tracks (id, title, artist, album, source)
  values ('server-track-2', 'Canonical Title 2', 'Canonical Artist 2', 'Canonical Album 2', 'jiosaavn')
  on conflict (id) do nothing;
commit;

begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '11111111-2222-4333-8444-555555555555', true);

  do $$
  declare
    saved_pl public.dtunes_playlists;
    item_count integer;
    saved_pb public.dtunes_playback_state;
    cleared_pb public.dtunes_playback_state;
  begin
    -- save_playlist_atomic succeeds for registered tracks and deduplicates track IDs.
    select * into saved_pl
    from public.save_playlist_atomic(
      'RLS Atomic Playlist',
      '[
        {"id": "server-track-1", "title": "Ignored Client Title"},
        {"id": "server-track-2", "title": "Ignored Client Title 2"},
        {"id": "jiosaavn://server-track-1", "title": "Duplicate Ignored"}
      ]'::jsonb,
      '{"color": "#7c3aed"}'::jsonb,
      null
    );

    if saved_pl.id is null or saved_pl.name <> 'RLS Atomic Playlist' then
      raise exception 'save_playlist_atomic returned unexpected playlist row';
    end if;

    select count(*) into item_count
    from public.dtunes_playlist_items
    where playlist_id = saved_pl.id
      and user_id = '11111111-2222-4333-8444-555555555555'::uuid;
    if item_count <> 2 then
      raise exception 'Expected 2 playlist items after save_playlist_atomic, got %', item_count;
    end if;

    -- Calling save_playlist_atomic with an unregistered track fails with 23503 and rolls back,
    -- preserving all existing dtunes_playlist_items rows.
    begin
      perform public.save_playlist_atomic(
        'RLS Atomic Playlist',
        '[{"id": "server-track-1"}, {"id": "unregistered-track-999"}]'::jsonb,
        null,
        saved_pl.id
      );
      raise exception 'Expected save_playlist_atomic with unregistered track to fail with 23503';
    exception
      when foreign_key_violation then
        null;
    end;

    select count(*) into item_count
    from public.dtunes_playlist_items
    where playlist_id = saved_pl.id
      and user_id = '11111111-2222-4333-8444-555555555555'::uuid;
    if item_count <> 2 then
      raise exception 'Expected rollback to preserve 2 existing playlist items, got %', item_count;
    end if;

    -- upsert_playback_state_atomic succeeds for a registered track without 42501.
    select * into saved_pb
    from public.upsert_playback_state_atomic(
      '{"id": "jiosaavn://server-track-1", "title": "Client Title"}'::jsonb,
      '{"positionMs": 42000, "playing": true}'::jsonb,
      '2026-12-20T00:00:00Z'::timestamptz
    );
    if saved_pb.track_id <> 'server-track-1' or (saved_pb.playback_state->>'positionMs')::integer <> 42000 then
      raise exception 'upsert_playback_state_atomic returned unexpected row';
    end if;

    -- upsert_playback_state_atomic with an unregistered track fails with 23503 (never inserts into dtunes_tracks).
    begin
      perform public.upsert_playback_state_atomic(
        '{"id": "unregistered-track-999"}'::jsonb,
        '{"positionMs": 1000}'::jsonb,
        '2026-12-20T00:01:00Z'::timestamptz
      );
      raise exception 'Expected upsert_playback_state_atomic with unregistered track to fail with 23503';
    exception
      when foreign_key_violation then
        null;
    end;

    -- upsert_playback_state_atomic with null track clears track_id cleanly.
    select * into cleared_pb
    from public.upsert_playback_state_atomic(
      null,
      '{"positionMs": 0, "playing": false}'::jsonb,
      '2026-12-20T00:02:00Z'::timestamptz
    );
    if cleared_pb.track_id is not null then
      raise exception 'Expected null track_id after clearing playback state, got %', cleared_pb.track_id;
    end if;
  end $$;
commit;
