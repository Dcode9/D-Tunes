-- Dedicated first-party stream health telemetry table and retention pruning.
-- Completely isolated from public.user_events and recommendation taste scoring.
--
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_stream_health_events (
  id bigserial primary key,
  event_type text not null,
  track_id text,
  error_code smallint,
  error_reason text,
  retry_count integer not null default 0,
  stall_duration_ms integer,
  time_to_first_audio_ms integer,
  upstream_host text,
  is_online boolean,
  is_offline_track boolean,
  client_platform text not null default 'web',
  client_version text,
  session_type text not null default 'anonymous',
  client_timestamp timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  constraint dtunes_stream_health_event_type_check check (
    event_type in (
      'media_error',
      'play_failure',
      'retry_attempt',
      'buffer_stall',
      'time_to_first_audio',
      'forced_skip'
    )
  ),
  constraint dtunes_stream_health_retry_count_nonnegative check (
    retry_count >= 0
  ),
  constraint dtunes_stream_health_stall_duration_nonnegative check (
    stall_duration_ms is null or stall_duration_ms >= 0
  ),
  constraint dtunes_stream_health_ttfa_nonnegative check (
    time_to_first_audio_ms is null or time_to_first_audio_ms >= 0
  ),
  constraint dtunes_stream_health_platform_check check (
    client_platform in ('web', 'pwa', 'mobile-web', 'desktop')
  ),
  constraint dtunes_stream_health_session_type_check check (
    session_type in ('authenticated', 'anonymous')
  )
);

-- Time-based and operational diagnostic indexes.
create index if not exists dtunes_stream_health_created_idx
  on public.dtunes_stream_health_events (created_at desc);

create index if not exists dtunes_stream_health_event_type_created_idx
  on public.dtunes_stream_health_events (event_type, created_at desc);

create index if not exists dtunes_stream_health_error_code_created_idx
  on public.dtunes_stream_health_events (error_code, created_at desc)
  where error_code is not null;

create index if not exists dtunes_stream_health_upstream_host_created_idx
  on public.dtunes_stream_health_events (upstream_host, created_at desc)
  where upstream_host is not null;

create index if not exists dtunes_stream_health_track_created_idx
  on public.dtunes_stream_health_events (track_id, created_at desc)
  where track_id is not null;

-- Row Level Security: allow write-only ingestion from anon/authenticated roles
-- while keeping SELECT/UPDATE/DELETE restricted to service role / SQL editor.
alter table public.dtunes_stream_health_events enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_stream_health_events'
      and policyname = 'Allow stream health telemetry insert'
  ) then
    create policy "Allow stream health telemetry insert"
      on public.dtunes_stream_health_events
      for insert
      to anon, authenticated
      with check (true);
  end if;
end $$;

-- Retention pruning helper (default 30 days) to bound storage growth during outages.
create or replace function public.prune_dtunes_stream_health_events(retention_days integer default 30)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  deleted_count bigint;
  safe_days integer := greatest(1, coalesce(retention_days, 30));
begin
  delete from public.dtunes_stream_health_events
  where created_at < timezone('utc', now()) - make_interval(days => safe_days);

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.prune_dtunes_stream_health_events(integer) from public, anon, authenticated;
grant execute on function public.prune_dtunes_stream_health_events(integer) to service_role;

-- Schedule daily automated retention pruning when pg_cron is enabled.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if not exists (
      select 1 from cron.job where jobname = 'prune_dtunes_stream_health_events_daily'
    ) then
      perform cron.schedule(
        'prune_dtunes_stream_health_events_daily',
        '15 3 * * *',
        'select public.prune_dtunes_stream_health_events(30);'
      );
    end if;
  end if;
exception
  when insufficient_privilege or undefined_table or undefined_function then
    -- pg_cron may not be enabled or accessible in all environments.
    null;
end $$;
