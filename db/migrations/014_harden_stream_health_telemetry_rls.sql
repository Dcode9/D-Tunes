-- Harden public.dtunes_stream_health_events RLS, privileges, and column bounds.
-- Drops the open client INSERT policy, revokes direct client table privileges
-- so only server-side service_role calls may persist telemetry, and enforces
-- string length and numeric bounds at the database level.
--
-- Safe to re-run in the Supabase SQL editor.

alter table public.dtunes_stream_health_events enable row level security;

-- Drop the open anon/authenticated INSERT policy introduced in migration 010.
drop policy if exists "Allow stream health telemetry insert" on public.dtunes_stream_health_events;

-- Block direct INSERT, SELECT, UPDATE, and DELETE for client roles;
-- only service_role or database owners may write or inspect telemetry rows.
revoke insert on table public.dtunes_stream_health_events from anon, authenticated;
revoke select, update, delete on table public.dtunes_stream_health_events from anon, authenticated;

-- Enforce text length and numeric bounds matching lib/apiSecurity.js validation.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_track_id_length_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_track_id_length_check
      check (track_id is null or char_length(track_id) <= 128);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_error_reason_length_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_error_reason_length_check
      check (error_reason is null or char_length(error_reason) <= 64);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_upstream_host_length_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_upstream_host_length_check
      check (upstream_host is null or char_length(upstream_host) <= 128);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_client_version_length_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_client_version_length_check
      check (client_version is null or char_length(client_version) <= 64);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_error_code_bounds_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_error_code_bounds_check
      check (error_code is null or (error_code >= 0 and error_code <= 99));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_retry_count_bounds_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_retry_count_bounds_check
      check (retry_count >= 0 and retry_count <= 100);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_stall_duration_max_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_stall_duration_max_check
      check (stall_duration_ms is null or (stall_duration_ms >= 0 and stall_duration_ms <= 3600000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dtunes_stream_health_ttfa_max_check'
      and conrelid = 'public.dtunes_stream_health_events'::regclass
  ) then
    alter table public.dtunes_stream_health_events
      add constraint dtunes_stream_health_ttfa_max_check
      check (time_to_first_audio_ms is null or (time_to_first_audio_ms >= 0 and time_to_first_audio_ms <= 3600000));
  end if;
end $$;
