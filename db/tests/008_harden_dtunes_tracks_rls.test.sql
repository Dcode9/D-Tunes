-- PostgreSQL verification test for migrations 005 through 010:
--   - Migrations 005 through 010 apply cleanly in sequential order and are idempotent on re-run.
--   - public.dtunes_tracks RLS allows SELECT and INSERT (including ON CONFLICT DO NOTHING)
--     for role `authenticated`, and rejects UPDATE and DELETE for `authenticated` and `anon`.
--   - Six per-user tables referencing public.dtunes_tracks (id) use ON DELETE RESTRICT
--     so deleting a catalog track cannot cascade-wipe per-user cloud data.
--   - Migration 008 cleanly upgrades legacy pre-008 schemas and is idempotent on re-run.
--   - Migration 009 enforces dtunes_playlist_items.user_id + trigger and provides transactional
--     RPCs public.save_playlist_atomic and public.upsert_playback_state_atomic.
--   - Migration 010 creates public.dtunes_stream_health_events with write-only RLS,
--     diagnostic indexes, check constraints, and retention pruning.
--
-- Usage (from repo root):
--   psql -v ON_ERROR_STOP=1 -f db/tests/008_harden_dtunes_tracks_rls.test.sql
--   npm run test:db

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

-- 2. Apply migrations 005 through 012 in sequential order (013 is verified after 008-era INSERT checks).
\i db/migrations/005_cloud_sync_schema.sql
\i db/migrations/006_api_persistence.sql
\i db/migrations/007_mix_feedback.sql
\i db/migrations/008_harden_dtunes_tracks_rls.sql
\i db/migrations/009_cloud_sync_hardening.sql
\i db/migrations/010_stream_health_telemetry.sql
\i db/migrations/011_harden_stream_health_prune_rpc.sql
\i db/migrations/012_user_preferences_and_mix_language.sql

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

-- 4. Verify full-chain idempotency: re-running migrations 005 through 012 a second time
--    must succeed without errors and must not recreate the legacy policy.
\i db/migrations/005_cloud_sync_schema.sql
\i db/migrations/006_api_persistence.sql
\i db/migrations/007_mix_feedback.sql
\i db/migrations/008_harden_dtunes_tracks_rls.sql
\i db/migrations/009_cloud_sync_hardening.sql
\i db/migrations/010_stream_health_telemetry.sql
\i db/migrations/011_harden_stream_health_prune_rpc.sql
\i db/migrations/012_user_preferences_and_mix_language.sql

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

-- 9. Verify migration 009 (cloud sync hardening): dtunes_playlist_items.user_id, trigger,
--    and atomic RPCs (save_playlist_atomic, upsert_playback_state_atomic).
do $$
declare
  uid uuid := '11111111-2222-4333-8444-555555555555';
  other_uid uuid := '22222222-3333-4444-8555-666666666666';
  pid uuid := 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  is_nullable text;
  backfilled_uid uuid;
begin
  -- dtunes_playlist_items.user_id must exist and be NOT NULL.
  select c.is_nullable into is_nullable
  from information_schema.columns c
  where c.table_schema = 'public'
    and c.table_name = 'dtunes_playlist_items'
    and c.column_name = 'user_id';
  if is_nullable is distinct from 'NO' then
    raise exception 'Expected dtunes_playlist_items.user_id to be NOT NULL, got %', is_nullable;
  end if;

  -- Legacy insert in step 8 omitted user_id; trigger must have populated it from dtunes_playlists.
  select pi.user_id into backfilled_uid
  from public.dtunes_playlist_items pi
  where pi.playlist_id = pid and pi.track_id = 't-pl';
  if backfilled_uid is distinct from uid then
    raise exception 'Expected trigger to populate user_id %, got %', uid, backfilled_uid;
  end if;

  -- Trigger must reject mismatched user_id with insufficient_privilege (42501).
  insert into auth.users (id) values (other_uid) on conflict (id) do nothing;
  insert into public.dtunes_tracks (id, title) values ('t-pl-bad', 'Bad Owner Track') on conflict (id) do nothing;
  begin
    insert into public.dtunes_playlist_items (playlist_id, user_id, track_id, position)
    values (pid, other_uid, 't-pl-bad', 1);
    raise exception 'Expected mismatched user_id insert to fail';
  exception
    when insufficient_privilege then
      null;
  end;

  -- Verify index and function privileges.
  if to_regclass('public.dtunes_playlist_items_user_playlist_idx') is null then
    raise exception 'Missing index public.dtunes_playlist_items_user_playlist_idx';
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

-- Exercise save_playlist_atomic and upsert_playback_state_atomic as role `authenticated`.
begin;
  set local role authenticated;

  -- Unauthenticated (missing JWT sub claim) must fail with 42501.
  do $$
  begin
    perform public.save_playlist_atomic('No Auth Mix', '[]'::jsonb, null, null);
    raise exception 'Expected save_playlist_atomic without auth.uid() to fail';
  exception
    when insufficient_privilege then
      null;
  end $$;

  do $$
  begin
    perform public.upsert_playback_state_atomic('{"id":"t-noauth"}'::jsonb, '{}'::jsonb, null);
    raise exception 'Expected upsert_playback_state_atomic without auth.uid() to fail';
  exception
    when insufficient_privilege then
      null;
  end $$;

  -- Set JWT subject to our authenticated test user.
  select set_config('request.jwt.claim.sub', '11111111-2222-4333-8444-555555555555', true);

  do $$
  declare
    saved_pl public.dtunes_playlists;
    item_count integer;
    saved_state public.dtunes_playback_state;
  begin
    select * into saved_pl
    from public.save_playlist_atomic(
      'Atomic Verification Mix',
      '[
        {"id": "rpc-track-1", "title": "Track One", "artist": "Artist A", "duration_ms": 180000},
        {"id": "rpc-track-2", "title": "Track Two", "artist": "Artist B", "duration_ms": 200000},
        {"id": "rpc-track-1", "title": "Duplicate Ignored", "artist": "Artist A"}
      ]'::jsonb,
      '{"color": "#ff0066"}'::jsonb,
      null
    );

    if saved_pl.id is null or saved_pl.name <> 'Atomic Verification Mix' then
      raise exception 'save_playlist_atomic returned unexpected playlist row';
    end if;

    select count(*) into item_count
    from public.dtunes_playlist_items
    where playlist_id = saved_pl.id
      and user_id = '11111111-2222-4333-8444-555555555555'::uuid;
    if item_count <> 2 then
      raise exception 'Expected 2 deduplicated playlist items with user_id set, got %', item_count;
    end if;

    select * into saved_state
    from public.upsert_playback_state_atomic(
      '{"id": "rpc-pb-track-1", "title": "Playback Track", "artist": "Artist C", "duration_ms": 210000}'::jsonb,
      '{"positionMs": 42000, "playing": true}'::jsonb,
      '2026-12-16T00:00:00Z'::timestamptz
    );

    if saved_state.track_id <> 'rpc-pb-track-1' or (saved_state.playback_state->>'positionMs')::integer <> 42000 then
      raise exception 'upsert_playback_state_atomic returned unexpected playback state row';
    end if;
  end $$;
commit;

-- 10. Verify migration 010 (stream health telemetry): table, indexes, RLS, check constraints,
--     and retention pruning helper.
do $$
declare
  rls_enabled boolean;
  idx text;
  pruned bigint;
  remaining integer;
begin
  if to_regclass('public.dtunes_stream_health_events') is null then
    raise exception 'Missing table public.dtunes_stream_health_events';
  end if;

  select c.relrowsecurity into rls_enabled
  from pg_class c
  where c.oid = 'public.dtunes_stream_health_events'::regclass;
  if not rls_enabled then
    raise exception 'Expected RLS to be enabled on public.dtunes_stream_health_events';
  end if;

  foreach idx in array array[
    'dtunes_stream_health_created_idx',
    'dtunes_stream_health_event_type_created_idx',
    'dtunes_stream_health_error_code_created_idx',
    'dtunes_stream_health_upstream_host_created_idx',
    'dtunes_stream_health_track_created_idx'
  ] loop
    if to_regclass(format('public.%I', idx)) is null then
      raise exception 'Missing telemetry index public.%', idx;
    end if;
  end loop;

  -- Check constraint must reject unknown event types.
  begin
    insert into public.dtunes_stream_health_events (event_type) values ('invalid_event_type');
    raise exception 'Expected invalid event_type to fail check constraint';
  exception
    when check_violation then
      null;
  end;

  -- Verify retention pruning removes rows older than 30 days and keeps recent rows.
  insert into public.dtunes_stream_health_events (event_type, track_id, created_at)
  values
    ('media_error', 'old-track', timezone('utc', now()) - interval '45 days'),
    ('time_to_first_audio', 'fresh-track', timezone('utc', now()));

  select public.prune_dtunes_stream_health_events(30) into pruned;
  if pruned < 1 then
    raise exception 'Expected prune_dtunes_stream_health_events(30) to delete at least 1 row, deleted %', pruned;
  end if;

  select count(*) into remaining
  from public.dtunes_stream_health_events
  where track_id = 'fresh-track';
  if remaining <> 1 then
    raise exception 'Expected fresh telemetry row to survive pruning, found %', remaining;
  end if;
end $$;

-- Verify write-only RLS on public.dtunes_stream_health_events for anon and authenticated.
begin;
  set local role anon;
  insert into public.dtunes_stream_health_events (event_type, track_id, client_platform, session_type)
  values ('buffer_stall', 'anon-track-1', 'web', 'anonymous');

  do $$
  declare
    visible_count integer;
  begin
    select count(*) into visible_count from public.dtunes_stream_health_events;
    if visible_count <> 0 then
      raise exception 'Expected anon SELECT on dtunes_stream_health_events to return 0 rows, got %', visible_count;
    end if;
  end $$;
commit;

begin;
  set local role authenticated;
  insert into public.dtunes_stream_health_events (event_type, track_id, client_platform, session_type)
  values ('time_to_first_audio', 'auth-track-1', 'pwa', 'authenticated');

  do $$
  declare
    visible_count integer;
  begin
    select count(*) into visible_count from public.dtunes_stream_health_events;
    if visible_count <> 0 then
      raise exception 'Expected authenticated SELECT on dtunes_stream_health_events to return 0 rows, got %', visible_count;
    end if;
  end $$;
commit;

-- Apply migration 013 (restrict direct client INSERT on dtunes_tracks) and verify idempotency.
\i db/migrations/013_restrict_dtunes_tracks_inserts.sql
\i db/migrations/013_restrict_dtunes_tracks_inserts.sql

-- Apply migration 014 (email marketing & welcome email subscriptions) and verify idempotency.
\i db/migrations/014_dtunes_email_marketing.sql
\i db/migrations/014_dtunes_email_marketing.sql

-- Apply migration 015 (remove preferred language table & mix language column) and verify idempotency.
\i db/migrations/015_remove_preferred_language.sql
\i db/migrations/015_remove_preferred_language.sql

do $$
declare
  lang_col_count integer;
begin
  if to_regclass('public.dtunes_user_preferences') is not null then
    raise exception 'Expected public.dtunes_user_preferences to be dropped by migration 014';
  end if;

  if to_regclass('public.dtunes_daily_mixes') is null then
    raise exception 'Expected public.dtunes_daily_mixes to remain present after migration 014';
  end if;

  select count(*) into lang_col_count
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'dtunes_daily_mixes'
    and column_name = 'language';

  if lang_col_count <> 0 then
    raise exception 'Expected public.dtunes_daily_mixes.language column to be dropped by migration 014';
  end if;
end $$;

-- Apply migration 015 (harden dtunes_feedback RLS and column bounds) twice to verify idempotency.
\i db/migrations/016_harden_dtunes_feedback_rls.sql
\i db/migrations/016_harden_dtunes_feedback_rls.sql

-- Verify dtunes_feedback policy metadata after migration 015.
do $$
declare
  legacy_policy_count integer;
  anon_insert_policy_count integer;
  auth_policy_count integer;
begin
  select count(*) into legacy_policy_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_feedback'
    and policyname = 'Anyone can submit feedback';
  if legacy_policy_count <> 0 then
    raise exception 'Expected legacy "Anyone can submit feedback" policy to be dropped, found %', legacy_policy_count;
  end if;

  select count(*) into anon_insert_policy_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_feedback'
    and cmd = 'INSERT'
    and 'anon' = any(roles);
  if anon_insert_policy_count <> 1 then
    raise exception 'Expected 1 tightened anon INSERT policy on dtunes_feedback, found %', anon_insert_policy_count;
  end if;

  select count(*) into auth_policy_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_feedback'
    and policyname = 'Users manage own dtunes_feedback rows'
    and 'authenticated' = any(roles);
  if auth_policy_count <> 1 then
    raise exception 'Expected authenticated policy "Users manage own dtunes_feedback rows", found %', auth_policy_count;
  end if;
end $$;

-- Seed two auth.users rows for feedback RLS verification.
insert into auth.users (id)
values
  ('33333333-3333-3333-3333-333333333333'),
  ('44444444-4444-4444-4444-444444444444')
on conflict (id) do nothing;

-- Verify anon role restrictions on public.dtunes_feedback.
begin;
  set local role anon;

  -- Spoofing a non-null user_id as anon must fail with 42501 (insufficient_privilege / RLS violation).
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values ('33333333-3333-3333-3333-333333333333', 'general', 5, 'Spoofed user_id');
    raise exception 'Expected anon INSERT with non-null user_id to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  -- Oversized message (> 2000 chars) as anon must fail with 42501 or 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values (null, 'general', 5, repeat('a', 2001));
    raise exception 'Expected anon INSERT with oversized message to fail, but it succeeded';
  exception
    when insufficient_privilege or check_violation then
      null;
  end $$;

  -- Whitespace-only message as anon must fail with 42501 or 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values (null, 'general', 5, '   ');
    raise exception 'Expected anon INSERT with empty message to fail, but it succeeded';
  exception
    when insufficient_privilege or check_violation then
      null;
  end $$;

  -- Out-of-range rating as anon must fail with 23514 (check_violation).
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values (null, 'general', 6, 'Rating too high');
    raise exception 'Expected anon INSERT with rating=6 to fail, but it succeeded';
  exception
    when check_violation then
      null;
  end $$;

  -- Oversized name (> 120 chars) as anon must fail with 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, name, category, rating, message)
    values (null, repeat('n', 121), 'general', 5, 'Valid message');
    raise exception 'Expected anon INSERT with oversized name to fail, but it succeeded';
  exception
    when check_violation then
      null;
  end $$;

  -- Oversized email (> 254 chars) as anon must fail with 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, email, category, rating, message)
    values (null, repeat('e', 255), 'general', 5, 'Valid message');
    raise exception 'Expected anon INSERT with oversized email to fail, but it succeeded';
  exception
    when check_violation then
      null;
  end $$;

  -- Oversized category (> 40 chars) as anon must fail with 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values (null, repeat('c', 41), 5, 'Valid message');
    raise exception 'Expected anon INSERT with oversized category to fail, but it succeeded';
  exception
    when check_violation then
      null;
  end $$;

  -- Oversized user_agent (> 512 chars) as anon must fail with 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message, user_agent)
    values (null, 'general', 5, 'Valid message', repeat('u', 513));
    raise exception 'Expected anon INSERT with oversized user_agent to fail, but it succeeded';
  exception
    when check_violation then
      null;
  end $$;

  -- Oversized app_version (> 64 chars) as anon must fail with 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message, app_version)
    values (null, 'general', 5, 'Valid message', repeat('v', 65));
    raise exception 'Expected anon INSERT with oversized app_version to fail, but it succeeded';
  exception
    when check_violation then
      null;
  end $$;

  -- Valid anonymous insert with user_id IS NULL and bounded fields must succeed.
  insert into public.dtunes_feedback (user_id, name, email, category, rating, message, user_agent, app_version)
  values (null, 'Anon User', 'anon@example.com', 'general', 5, 'Great player!', 'Mozilla/5.0', 'web');

  -- Anon SELECT must return 0 rows (no SELECT policy for anon).
  do $$
  declare
    visible_count integer;
  begin
    select count(*) into visible_count from public.dtunes_feedback;
    if visible_count <> 0 then
      raise exception 'Expected anon SELECT on dtunes_feedback to return 0 rows, got %', visible_count;
    end if;
  end $$;

  -- Anon UPDATE and DELETE must fail with insufficient_privilege (42501).
  do $$
  begin
    update public.dtunes_feedback set message = 'Tampered';
    raise exception 'Expected anon UPDATE on dtunes_feedback to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  do $$
  begin
    delete from public.dtunes_feedback;
    raise exception 'Expected anon DELETE on dtunes_feedback to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- Verify authenticated role behavior on public.dtunes_feedback.
begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);

  -- Valid authenticated insert with user_id = auth.uid() must succeed.
  insert into public.dtunes_feedback (user_id, name, category, rating, message, app_version)
  values ('33333333-3333-3333-3333-333333333333', 'Auth User', 'ai', 5, 'Love the daily mixes!', 'web');

  -- Authenticated user can read their own feedback row.
  do $$
  declare
    own_count integer;
  begin
    select count(*) into own_count
    from public.dtunes_feedback
    where user_id = '33333333-3333-3333-3333-333333333333';
    if own_count <> 1 then
      raise exception 'Expected authenticated user to read 1 own feedback row, got %', own_count;
    end if;
  end $$;

  -- Spoofing another user's user_id as authenticated must fail with 42501.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values ('44444444-4444-4444-4444-444444444444', 'general', 4, 'Spoofed other user');
    raise exception 'Expected authenticated INSERT with another user_id to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;

  -- Oversized message as authenticated must fail with 23514.
  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values ('33333333-3333-3333-3333-333333333333', 'general', 5, repeat('x', 2001));
    raise exception 'Expected authenticated INSERT with oversized message to fail, but it succeeded';
  exception
    when check_violation then
      null;
  end $$;
commit;

-- Verify service_role can insert valid rows and still respects table CHECK constraints.
begin;
  set local role service_role;

  insert into public.dtunes_feedback (user_id, name, category, rating, message, app_version)
  values (null, 'Server Proxy', 'ai_safety', 1, 'Verified server-side report', '1.4.0-web');

  do $$
  begin
    insert into public.dtunes_feedback (user_id, category, rating, message)
    values (null, 'general', 9, 'Invalid rating via service_role');
    raise exception 'Expected service_role INSERT with rating=9 to fail check constraint';
  exception
    when check_violation then
      null;
  end $$;
commit;

-- Apply migration 016 (saved albums and followed artists) and verify idempotency + RLS.
\i db/migrations/017_saved_albums_and_followed_artists.sql
\i db/migrations/017_saved_albums_and_followed_artists.sql

do $$
declare
  t text;
  rls_enabled boolean;
  policy_count integer;
begin
  foreach t in array array['dtunes_saved_albums', 'dtunes_followed_artists'] loop
    if to_regclass(format('public.%I', t)) is null then
      raise exception 'Missing table public.%', t;
    end if;

    select c.relrowsecurity into rls_enabled
    from pg_class c
    where c.oid = format('public.%I', t)::regclass;
    if not rls_enabled then
      raise exception 'Expected RLS to be enabled on public.%', t;
    end if;

    select count(*) into policy_count
    from pg_policies
    where schemaname = 'public'
      and tablename = t
      and policyname = 'Users manage own ' || t || ' rows'
      and 'authenticated' = any(roles);
    if policy_count <> 1 then
      raise exception 'Expected 1 authenticated policy on public.%, found %', t, policy_count;
    end if;
  end loop;
end $$;

-- Verify per-user RLS isolation on dtunes_saved_albums and dtunes_followed_artists.
begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '11111111-2222-4333-8444-555555555555', true);

  insert into public.dtunes_saved_albums (user_id, album_id, title, artist, year, track_count)
  values ('11111111-2222-4333-8444-555555555555', 'alb-1', 'Midnight Echoes', 'Aria Vance', '2024', 10)
  on conflict (user_id, album_id) do update set title = excluded.title;

  insert into public.dtunes_followed_artists (user_id, artist_id, name)
  values ('11111111-2222-4333-8444-555555555555', 'art-1', 'Aria Vance')
  on conflict (user_id, artist_id) do update set name = excluded.name;

  -- Inserting for another user_id must fail RLS check.
  do $$
  begin
    insert into public.dtunes_saved_albums (user_id, album_id, title)
    values ('22222222-3333-4444-8555-666666666666', 'alb-other', 'Forbidden Album');
    raise exception 'Expected cross-user INSERT on dtunes_saved_albums to fail';
  exception
    when insufficient_privilege then
      null;
  end $$;

  do $$
  begin
    insert into public.dtunes_followed_artists (user_id, artist_id, name)
    values ('22222222-3333-4444-8555-666666666666', 'art-other', 'Forbidden Artist');
    raise exception 'Expected cross-user INSERT on dtunes_followed_artists to fail';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- Apply migration 017 (fix atomic sync RPCs under dtunes_tracks RLS) twice to verify idempotency.
\i db/migrations/018_fix_atomic_sync_rpcs_rls.sql
\i db/migrations/018_fix_atomic_sync_rpcs_rls.sql

-- Verify save_playlist_atomic and upsert_playback_state_atomic remain SECURITY INVOKER and
-- succeed for authenticated users with service_role-registered tracks after migration 013.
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
end $$;

begin;
  set local role service_role;
  insert into public.dtunes_tracks (id, title, artist, source)
  values
    ('rpc-post013-1', 'Registered Track 1', 'Artist 1', 'jiosaavn'),
    ('rpc-post013-2', 'Registered Track 2', 'Artist 2', 'jiosaavn')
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
  begin
    select * into saved_pl
    from public.save_playlist_atomic(
      'Post-013 Atomic Mix',
      '[{"id":"rpc-post013-1"},{"id":"rpc-post013-2"},{"id":"jiosaavn://rpc-post013-1"}]'::jsonb,
      '{"accent":"#00e5ff"}'::jsonb,
      null
    );

    select count(*) into item_count
    from public.dtunes_playlist_items
    where playlist_id = saved_pl.id
      and user_id = '11111111-2222-4333-8444-555555555555'::uuid;
    if item_count <> 2 then
      raise exception 'Expected 2 playlist items after post-013 save_playlist_atomic, got %', item_count;
    end if;

    select * into saved_pb
    from public.upsert_playback_state_atomic(
      '{"id":"jiosaavn://rpc-post013-1"}'::jsonb,
      '{"positionMs":12345,"playing":true}'::jsonb,
      '2026-12-20T00:00:00Z'::timestamptz
    );
    if saved_pb.track_id <> 'rpc-post013-1' then
      raise exception 'Expected playback track_id rpc-post013-1, got %', saved_pb.track_id;
    end if;
  end $$;
commit;

-- Apply migration 018 (share tokens and frozen Daily Mix snapshots) twice for idempotency.
\i db/migrations/019_share_tokens_and_mix_snapshots.sql
\i db/migrations/019_share_tokens_and_mix_snapshots.sql
\i db/tests/019_share_tokens_and_mix_snapshots.test.sql

-- Apply migration 019 (behavioral events table, RLS, and retention pruning) twice for idempotency.
\i db/migrations/020_behavioral_events.sql
\i db/migrations/020_behavioral_events.sql

begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '11111111-2222-4333-8444-555555555555', true);

  insert into public.dtunes_behavioral_events (
    user_id, track_id, event_type, play_duration_seconds, song_duration_seconds,
    progress_ratio, song_metadata, context, client_event_id
  )
  values (
    '11111111-2222-4333-8444-555555555555',
    'unregistered-track-99',
    'skip',
    2,
    240,
    0.0083,
    '{"saavn_id":"unregistered-track-99","title":"Early Skip Song","primary_artists":"Test Artist"}'::jsonb,
    '{"source":"manual"}'::jsonb,
    'ev-dedup-1'
  )
  on conflict (user_id, client_event_id) do nothing;

  insert into public.dtunes_behavioral_events (
    user_id, track_id, event_type, play_duration_seconds, song_duration_seconds,
    progress_ratio, song_metadata, context, client_event_id
  )
  values (
    '11111111-2222-4333-8444-555555555555',
    'unregistered-track-99',
    'skip',
    2,
    240,
    0.0083,
    '{"saavn_id":"unregistered-track-99","title":"Early Skip Song","primary_artists":"Test Artist"}'::jsonb,
    '{"source":"manual"}'::jsonb,
    'ev-dedup-1'
  )
  on conflict (user_id, client_event_id) do nothing;

  do $$
  declare
    cnt integer;
  begin
    select count(*) into cnt
    from public.dtunes_behavioral_events
    where user_id = '11111111-2222-4333-8444-555555555555'::uuid
      and client_event_id = 'ev-dedup-1';
    if cnt <> 1 then
      raise exception 'Expected 1 deduplicated behavioral event, got %', cnt;
    end if;
  end $$;

  do $$
  begin
    insert into public.dtunes_behavioral_events (user_id, track_id, event_type)
    values ('22222222-3333-4444-8555-666666666666', 'forbidden-track', 'skip');
    raise exception 'Expected cross-user INSERT on dtunes_behavioral_events to fail';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- Apply migration 020 (covering indexes and bounded taste snapshot RPC) twice for idempotency.
\i db/migrations/021_taste_summary_rpc.sql
\i db/migrations/021_taste_summary_rpc.sql

do $$
declare
  rpc_definer boolean;
  dup_idx_exists boolean;
begin
  select p.prosecdef into rpc_definer
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'get_user_taste_snapshot';
  if rpc_definer is distinct from false then
    raise exception 'Expected get_user_taste_snapshot to remain SECURITY INVOKER';
  end if;

  select exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'dtunes_history_user_played_idx'
  ) into dup_idx_exists;
  if dup_idx_exists then
    raise exception 'Expected duplicate index dtunes_history_user_played_idx to be dropped';
  end if;
end $$;

begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '11111111-2222-4333-8444-555555555555', true);

  do $$
  declare
    snap jsonb;
  begin
    select public.get_user_taste_snapshot(24, 90, 500, 300) into snap;
    if jsonb_typeof(snap->'profile') <> 'object'
      or jsonb_typeof(snap->'userSongScores') <> 'array'
      or jsonb_typeof(snap->'recentEvents') <> 'array' then
      raise exception 'Unexpected taste snapshot shape: %', snap;
    end if;
  end $$;
commit;

-- Apply migration 021 (daily trending snapshots with service-role write RLS) twice for idempotency.
\i db/migrations/022_daily_trending_snapshots.sql
\i db/migrations/022_daily_trending_snapshots.sql

begin;
  set local role service_role;
  insert into public.dtunes_daily_trending (date_key, songs, curated_by, song_count)
  values ('2026-12-26', '[{"id":"trend-1","title":"Hit"}]'::jsonb, 'llm+charts', 1)
  on conflict (date_key) do update
    set songs = excluded.songs,
        curated_by = excluded.curated_by,
        song_count = excluded.song_count,
        updated_at = timezone('utc', now());
commit;

begin;
  set local role anon;
  do $$
  begin
    insert into public.dtunes_daily_trending (date_key, songs, curated_by, song_count)
    values ('2026-12-27', '[]'::jsonb, 'charts', 0);
    raise exception 'Expected anon INSERT on dtunes_daily_trending to fail';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- Apply migration 022 (expanded taste snapshot RPC reading collections) twice for idempotency.
\i db/migrations/023_expand_taste_snapshot_rpc.sql
\i db/migrations/023_expand_taste_snapshot_rpc.sql

do $$
declare
  rpc_definer boolean;
begin
  select p.prosecdef into rpc_definer
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'get_user_taste_snapshot';
  if rpc_definer is distinct from false then
    raise exception 'Expected get_user_taste_snapshot to remain SECURITY INVOKER after migration 022';
  end if;
end $$;

begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '11111111-2222-4333-8444-555555555555', true);

  do $$
  declare
    snap jsonb;
  begin
    select public.get_user_taste_snapshot(24, 90, 500, 300) into snap;
    if jsonb_typeof(snap->'profile') <> 'object'
      or jsonb_typeof(snap->'userSongScores') <> 'array'
      or jsonb_typeof(snap->'recentEvents') <> 'array'
      or jsonb_typeof(snap->'playlists') <> 'array' then
      raise exception 'Unexpected expanded taste snapshot shape: %', snap;
    end if;
  end $$;
commit;

-- Apply migration 023 (diff-based save_playlist_atomic and fast-path owner trigger) twice for idempotency.
\i db/migrations/024_optimize_playlist_save_diff.sql
\i db/migrations/024_optimize_playlist_save_diff.sql

do $$
declare
  rpc_definer boolean;
begin
  select p.prosecdef into rpc_definer
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'save_playlist_atomic';
  if rpc_definer is distinct from false then
    raise exception 'Expected save_playlist_atomic to remain SECURITY INVOKER';
  end if;
end $$;

begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '11111111-2222-4333-8444-555555555555', true);

  do $$
  declare
    pl public.dtunes_playlists;
    cnt integer;
    pos0 text;
    pos1 text;
  begin
    -- Initial save with minimal { id } objects (including duplicate and jiosaavn:// prefix)
    pl := public.save_playlist_atomic(
      'Diff Test Playlist',
      '[{"id":"jiosaavn://track-1"},{"id":"track-2"},{"id":"track-1"}]'::jsonb,
      '{"color":"#112233"}'::jsonb,
      null
    );

    select count(*) into cnt from public.dtunes_playlist_items where playlist_id = pl.id;
    if cnt <> 2 then
      raise exception 'Expected 2 deduplicated playlist items, got %', cnt;
    end if;

    -- Metadata-only update with identical tracks preserves all items
    pl := public.save_playlist_atomic(
      'Diff Test Playlist',
      '[{"id":"track-1"},{"id":"track-2"}]'::jsonb,
      '{"color":"#445566"}'::jsonb,
      pl.id
    );
    select count(*) into cnt from public.dtunes_playlist_items where playlist_id = pl.id;
    if cnt <> 2 then
      raise exception 'Expected 2 playlist items after style update, got %', cnt;
    end if;

    -- Reorder tracks updates positions accurately
    pl := public.save_playlist_atomic(
      'Diff Test Playlist',
      '[{"id":"track-2"},{"id":"track-1"}]'::jsonb,
      null,
      pl.id
    );
    select track_id into pos0 from public.dtunes_playlist_items where playlist_id = pl.id and position = 0;
    select track_id into pos1 from public.dtunes_playlist_items where playlist_id = pl.id and position = 1;
    if pos0 <> 'track-2' or pos1 <> 'track-1' then
      raise exception 'Expected reordered tracks [track-2, track-1], got [%, %]', pos0, pos1;
    end if;

    -- Remove last track leaves 1 row
    pl := public.save_playlist_atomic(
      'Diff Test Playlist',
      '[{"id":"track-2"}]'::jsonb,
      null,
      pl.id
    );
    select count(*) into cnt from public.dtunes_playlist_items where playlist_id = pl.id;
    if cnt <> 1 then
      raise exception 'Expected 1 playlist item after removal, got %', cnt;
    end if;

    -- Legacy NULL user_id backfill still works
    insert into public.dtunes_playlist_items (playlist_id, track_id, position, user_id)
    values (pl.id, 'track-1', 1, null);
    select count(*) into cnt
    from public.dtunes_playlist_items
    where playlist_id = pl.id
      and track_id = 'track-1'
      and user_id = '11111111-2222-4333-8444-555555555555'::uuid;
    if cnt <> 1 then
      raise exception 'Expected legacy NULL user_id to be backfilled to playlist owner';
    end if;
  end $$;
commit;

-- Apply migration 025 (idempotent email campaign send log) twice for idempotency.
\i db/migrations/025_dtunes_email_campaigns.sql
\i db/migrations/025_dtunes_email_campaigns.sql



