-- PostgreSQL verification test for migrations 005 through 009:
--   - public.dtunes_tracks RLS allows SELECT for role `authenticated`,
--     and rejects INSERT, UPDATE, and DELETE for `authenticated` and `anon`
--     with insufficient_privilege (42501).
--   - service_role can insert canonical catalog rows that authenticated clients can read.
--   - Migration 009 cleanly upgrades pre-009 schemas and is idempotent on re-run.
--
-- Usage (from repo root):
--   psql -v ON_ERROR_STOP=1 -f db/tests/010_restrict_dtunes_tracks_inserts.test.sql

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

-- 2. Apply migrations 005 through 009.
\i db/migrations/005_cloud_sync_schema.sql
\i db/migrations/006_api_persistence.sql
\i db/migrations/007_mix_feedback.sql
\i db/migrations/008_harden_dtunes_tracks_rls.sql
\i db/migrations/010_restrict_dtunes_tracks_inserts.sql

-- 3. Simulate a pre-009 state (open INSERT policy + INSERT grant) and verify migration 009 revokes it.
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

\i db/migrations/010_restrict_dtunes_tracks_inserts.sql

-- 4. Verify idempotency: re-running 009 and 005 must succeed and not recreate the INSERT policy.
\i db/migrations/010_restrict_dtunes_tracks_inserts.sql
\i db/migrations/005_cloud_sync_schema.sql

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
