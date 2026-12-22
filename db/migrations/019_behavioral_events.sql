-- Dedicated per-user behavioral events table for adaptive AI curation.
-- Preserves skips (including sub-5s skips), repeats, queue_add, search_play,
-- completions, and other listener signals across serverless cold starts
-- without polluting public.dtunes_history (Recently Played).
--
-- Deliberately omits a foreign key to public.dtunes_tracks(id) because
-- 013_restrict_dtunes_tracks_inserts.sql revokes INSERT on dtunes_tracks
-- from authenticated and anon roles; compact track metadata is stored in
-- song_metadata jsonb instead.
--
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_behavioral_events (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  track_id text not null,
  event_type text not null,
  play_duration_seconds double precision,
  song_duration_seconds double precision,
  progress_ratio double precision,
  song_metadata jsonb not null default '{}'::jsonb,
  context jsonb not null default '{}'::jsonb,
  client_event_id text,
  created_at timestamptz not null default timezone('utc', now()),
  constraint dtunes_behavioral_events_event_type_check check (
    event_type in (
      'play_start',
      'play_complete',
      'skip',
      'like',
      'unlike',
      'search_play',
      'playlist_add',
      'repeat',
      'queue_add'
    )
  ),
  constraint dtunes_behavioral_events_play_duration_nonnegative check (
    play_duration_seconds is null or play_duration_seconds >= 0
  ),
  constraint dtunes_behavioral_events_song_duration_nonnegative check (
    song_duration_seconds is null or song_duration_seconds >= 0
  ),
  constraint dtunes_behavioral_events_progress_ratio_bounds check (
    progress_ratio is null or (progress_ratio >= 0 and progress_ratio <= 1)
  )
);

-- Ensure columns exist on older installs.
alter table public.dtunes_behavioral_events add column if not exists play_duration_seconds double precision;
alter table public.dtunes_behavioral_events add column if not exists song_duration_seconds double precision;
alter table public.dtunes_behavioral_events add column if not exists progress_ratio double precision;
alter table public.dtunes_behavioral_events add column if not exists song_metadata jsonb not null default '{}'::jsonb;
alter table public.dtunes_behavioral_events add column if not exists context jsonb not null default '{}'::jsonb;
alter table public.dtunes_behavioral_events add column if not exists client_event_id text;
alter table public.dtunes_behavioral_events add column if not exists created_at timestamptz not null default timezone('utc', now());

-- Deduplication index for idempotent client replay (PostgREST on_conflict=user_id,client_event_id).
create unique index if not exists dtunes_behavioral_events_user_client_event_uidx
  on public.dtunes_behavioral_events (user_id, client_event_id);

-- Primary query index for per-user taste reconstruction.
create index if not exists dtunes_behavioral_events_user_created_idx
  on public.dtunes_behavioral_events (user_id, created_at desc);

-- Row Level Security: authenticated users can only SELECT and INSERT their own rows.
alter table public.dtunes_behavioral_events enable row level security;

revoke all on table public.dtunes_behavioral_events from anon;
revoke update, delete on table public.dtunes_behavioral_events from authenticated;
grant select, insert on table public.dtunes_behavioral_events to authenticated;
grant usage, select on sequence public.dtunes_behavioral_events_id_seq to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_behavioral_events'
      and policyname = 'Users can read own behavioral events'
  ) then
    create policy "Users can read own behavioral events"
      on public.dtunes_behavioral_events
      for select
      to authenticated
      using (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_behavioral_events'
      and policyname = 'Users can insert own behavioral events'
  ) then
    create policy "Users can insert own behavioral events"
      on public.dtunes_behavioral_events
      for insert
      to authenticated
      with check (auth.uid() = user_id);
  end if;
end $$;

-- Retention pruning helper (default 180 days) to bound long-term table growth.
create or replace function public.prune_dtunes_behavioral_events(retention_days integer default 180)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  deleted_count bigint;
  safe_days integer := greatest(1, coalesce(retention_days, 180));
begin
  delete from public.dtunes_behavioral_events
  where created_at < timezone('utc', now()) - make_interval(days => safe_days);

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.prune_dtunes_behavioral_events(integer) from public, anon, authenticated;
grant execute on function public.prune_dtunes_behavioral_events(integer) to service_role;

-- Schedule daily automated retention pruning when pg_cron is enabled.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if not exists (
      select 1 from cron.job where jobname = 'prune_dtunes_behavioral_events_daily'
    ) then
      perform cron.schedule(
        'prune_dtunes_behavioral_events_daily',
        '30 3 * * *',
        'select public.prune_dtunes_behavioral_events(180);'
      );
    end if;
  end if;
exception
  when insufficient_privilege or undefined_table or undefined_function then
    -- pg_cron may not be enabled or accessible in all environments.
    null;
end $$;
