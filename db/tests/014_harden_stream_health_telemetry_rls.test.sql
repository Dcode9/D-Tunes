-- PostgreSQL verification test for migration 014_harden_stream_health_telemetry_rls.sql:
--   - Drops the open "Allow stream health telemetry insert" policy.
--   - Revokes INSERT/SELECT/UPDATE/DELETE on public.dtunes_stream_health_events
--     from anon and authenticated (fails with insufficient_privilege / 42501).
--   - Allows service_role to insert valid telemetry rows.
--   - Enforces char_length and numeric upper/lower CHECK constraints even for service_role.
--   - Migration 014 is idempotent on re-run.
--
-- Usage (from repo root):
--   psql -v ON_ERROR_STOP=1 -f db/tests/014_harden_stream_health_telemetry_rls.test.sql

\set ON_ERROR_STOP on

-- 1. Bootstrap minimal Supabase-compatible roles for standalone Postgres.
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

grant usage on schema public to anon, authenticated, service_role;

alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated, service_role;

-- 2. Apply migrations 010, 011, and 014 (and re-run 014 for idempotency).
\i db/migrations/010_stream_health_telemetry.sql
\i db/migrations/011_harden_stream_health_prune_rpc.sql
\i db/migrations/014_harden_stream_health_telemetry_rls.sql
\i db/migrations/014_harden_stream_health_telemetry_rls.sql

-- 3. Verify no client policies remain on public.dtunes_stream_health_events.
do $$
declare
  policy_count integer;
begin
  select count(*) into policy_count
  from pg_policies
  where schemaname = 'public'
    and tablename = 'dtunes_stream_health_events';
  if policy_count <> 0 then
    raise exception 'Expected 0 policies on dtunes_stream_health_events, found %', policy_count;
  end if;
end $$;

-- 4. Verify direct INSERT fails for anon and authenticated with insufficient_privilege.
begin;
  set local role anon;
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, track_id)
    values ('buffer_stall', 'anon-track');
    raise exception 'Expected INSERT by anon to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

begin;
  set local role authenticated;
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, track_id)
    values ('buffer_stall', 'auth-track');
    raise exception 'Expected INSERT by authenticated to fail, but it succeeded';
  exception
    when insufficient_privilege then
      null;
  end $$;
commit;

-- 5. Verify service_role can insert valid rows and CHECK constraints reject invalid values.
begin;
  set local role service_role;

  insert into public.dtunes_stream_health_events (
    event_type, track_id, error_code, error_reason, retry_count,
    stall_duration_ms, time_to_first_audio_ms, upstream_host,
    client_platform, client_version, session_type
  ) values (
    'buffer_stall', 'track-valid-1', 2, 'network_stall', 3,
    1200, 450, 'aac.saavncdn.com',
    'web', '1.5.0', 'anonymous'
  );

  -- Oversized track_id (> 128) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, track_id)
    values ('buffer_stall', repeat('x', 129));
    raise exception 'Expected oversized track_id to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;

  -- Oversized error_reason (> 64) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, error_reason)
    values ('media_error', repeat('e', 65));
    raise exception 'Expected oversized error_reason to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;

  -- Oversized upstream_host (> 128) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, upstream_host)
    values ('media_error', repeat('h', 129));
    raise exception 'Expected oversized upstream_host to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;

  -- Oversized client_version (> 64) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, client_version)
    values ('media_error', repeat('v', 65));
    raise exception 'Expected oversized client_version to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;

  -- Out-of-range error_code (> 99) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, error_code)
    values ('media_error', 100);
    raise exception 'Expected error_code=100 to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;

  -- Out-of-range retry_count (> 100) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, retry_count)
    values ('retry_attempt', 101);
    raise exception 'Expected retry_count=101 to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;

  -- Out-of-range stall_duration_ms (> 3600000) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, stall_duration_ms)
    values ('buffer_stall', 3600001);
    raise exception 'Expected stall_duration_ms=3600001 to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;

  -- Out-of-range time_to_first_audio_ms (> 3600000) must fail check_violation.
  do $$
  begin
    insert into public.dtunes_stream_health_events (event_type, time_to_first_audio_ms)
    values ('time_to_first_audio', 3600001);
    raise exception 'Expected time_to_first_audio_ms=3600001 to fail CHECK constraint';
  exception
    when check_violation then null;
  end $$;
commit;
