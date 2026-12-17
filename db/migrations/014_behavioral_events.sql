-- Dedicated behavioral telemetry events table for adaptive recommendations.
-- Stores all 9 listener signals (play_start, play_complete, skip, like, unlike,
-- search_play, playlist_add, repeat, queue_add) independently of dtunes_history
-- so user-facing Recently Played and Wrapped stats remain clean.
--
-- Safe to re-run in the Supabase SQL editor.

create extension if not exists pgcrypto;

create table if not exists public.dtunes_behavioral_events (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  track_id text not null,
  event_type text not null check (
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
  play_duration_seconds double precision,
  song_duration_seconds double precision,
  progress_ratio double precision,
  context jsonb not null default '{}'::jsonb,
  client_event_id uuid not null default gen_random_uuid(),
  created_at timestamptz not null default timezone('utc', now())
);

-- Ensure columns exist on older/partial installs.
alter table public.dtunes_behavioral_events add column if not exists play_duration_seconds double precision;
alter table public.dtunes_behavioral_events add column if not exists song_duration_seconds double precision;
alter table public.dtunes_behavioral_events add column if not exists progress_ratio double precision;
alter table public.dtunes_behavioral_events add column if not exists context jsonb not null default '{}'::jsonb;
alter table public.dtunes_behavioral_events add column if not exists client_event_id uuid default gen_random_uuid();
update public.dtunes_behavioral_events set client_event_id = gen_random_uuid() where client_event_id is null;
alter table public.dtunes_behavioral_events alter column client_event_id set not null;
alter table public.dtunes_behavioral_events add column if not exists created_at timestamptz not null default timezone('utc', now());

-- Idempotent ingestion index (matches dtunes_history client_event_id convention).
create unique index if not exists dtunes_behavioral_events_client_event_id_uidx
  on public.dtunes_behavioral_events (client_event_id);

-- Fast per-user chronological reads for remote taste reconstruction.
create index if not exists dtunes_behavioral_events_user_created_idx
  on public.dtunes_behavioral_events (user_id, created_at desc);

alter table public.dtunes_behavioral_events enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_behavioral_events'
      and policyname = 'Users manage own dtunes_behavioral_events rows'
  ) then
    create policy "Users manage own dtunes_behavioral_events rows"
      on public.dtunes_behavioral_events
      for all
      to authenticated
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;
