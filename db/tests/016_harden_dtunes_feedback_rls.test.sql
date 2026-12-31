-- PostgreSQL verification test for migration 016 (public.dtunes_feedback RLS & column bounds):
--   - Applies migrations 005 through 016 and verifies 016 is idempotent on re-run.
--   - Verifies legacy "Anyone can submit feedback" policy is dropped.
--   - Verifies role `anon` cannot spoof non-null user_id (42501), cannot insert
--     oversized/empty messages or out-of-range ratings/columns (42501 / 23514),
--     cannot read rows via SELECT, and cannot UPDATE/DELETE (42501).
--   - Verifies role `anon` can insert valid anonymous feedback (user_id IS NULL).
--   - Verifies role `authenticated` can insert/read own rows (user_id = auth.uid()),
--     cannot spoof another user_id (42501), and is bound by CHECK constraints (23514).
--   - Verifies role `service_role` can insert valid rows and still enforces CHECK constraints.
--
-- Usage (from repo root):
--   psql -v ON_ERROR_STOP=1 -f db/tests/016_harden_dtunes_feedback_rls.test.sql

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

alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated, service_role;

-- 2. Apply migrations 005 through 016.
\i db/migrations/005_cloud_sync_schema.sql
\i db/migrations/006_api_persistence.sql
\i db/migrations/007_mix_feedback.sql
\i db/migrations/008_harden_dtunes_tracks_rls.sql
\i db/migrations/009_cloud_sync_hardening.sql
\i db/migrations/010_stream_health_telemetry.sql
\i db/migrations/011_harden_stream_health_prune_rpc.sql
\i db/migrations/012_user_preferences_and_mix_language.sql
\i db/migrations/013_restrict_dtunes_tracks_inserts.sql
\i db/migrations/014_dtunes_email_marketing.sql
\i db/migrations/015_dtunes_email_campaigns.sql
\i db/migrations/016_harden_dtunes_feedback_rls.sql

-- 3. Verify idempotency by re-applying 016.
\i db/migrations/016_harden_dtunes_feedback_rls.sql

-- 4. Verify policy metadata on public.dtunes_feedback.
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

-- 5. Seed two auth.users rows.
insert into auth.users (id)
values
  ('33333333-3333-3333-3333-333333333333'),
  ('44444444-4444-4444-4444-444444444444')
on conflict (id) do nothing;

-- 6. Verify anon role restrictions on public.dtunes_feedback.
begin;
  set local role anon;

  -- Spoofing a non-null user_id as anon must fail with 42501.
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

  -- Out-of-range rating as anon must fail with 23514.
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

  -- Valid anonymous insert with user_id IS NULL must succeed.
  insert into public.dtunes_feedback (user_id, name, email, category, rating, message, user_agent, app_version)
  values (null, 'Anon User', 'anon@example.com', 'general', 5, 'Great player!', 'Mozilla/5.0', 'web');

  -- Anon SELECT must return 0 rows.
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

-- 7. Verify authenticated role behavior on public.dtunes_feedback.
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

-- 8. Verify service_role can insert valid rows and still respects table CHECK constraints.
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
