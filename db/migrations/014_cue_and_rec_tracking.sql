-- Unified song datapoint table for D'Tunes Daily Mixes, Autoplay, and Cue DJ.
-- Tracks library membership, liked status, play counts, rolling average completion %,
-- and recommendation discovery feedback (recommended vs played) so Groq can balance
-- bread-and-butter favorites with new taste-aligned discovery without language bias.
--
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_song_stats (
  user_id uuid not null references auth.users (id) on delete cascade,
  song_id text not null,
  title text,
  artist text,
  album text,
  language text,
  in_library boolean not null default false,
  is_liked boolean not null default false,
  play_count integer not null default 0,
  total_play_seconds integer not null default 0,
  avg_completion_pct numeric(5,2) not null default 0,
  skip_count integer not null default 0,
  last_played_at timestamptz,
  times_recommended_new integer not null default 0,
  times_played_from_rec integer not null default 0,
  first_recommended_at timestamptz,
  last_recommended_at timestamptz,
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (user_id, song_id)
);

alter table public.dtunes_song_stats add column if not exists in_library boolean not null default false;
alter table public.dtunes_song_stats add column if not exists is_liked boolean not null default false;
alter table public.dtunes_song_stats add column if not exists play_count integer not null default 0;
alter table public.dtunes_song_stats add column if not exists total_play_seconds integer not null default 0;
alter table public.dtunes_song_stats add column if not exists avg_completion_pct numeric(5,2) not null default 0;
alter table public.dtunes_song_stats add column if not exists skip_count integer not null default 0;
alter table public.dtunes_song_stats add column if not exists last_played_at timestamptz;
alter table public.dtunes_song_stats add column if not exists times_recommended_new integer not null default 0;
alter table public.dtunes_song_stats add column if not exists times_played_from_rec integer not null default 0;
alter table public.dtunes_song_stats add column if not exists first_recommended_at timestamptz;
alter table public.dtunes_song_stats add column if not exists last_recommended_at timestamptz;
alter table public.dtunes_song_stats add column if not exists updated_at timestamptz not null default timezone('utc', now());

create index if not exists dtunes_song_stats_user_library_liked_idx
  on public.dtunes_song_stats (user_id, in_library, is_liked);

create index if not exists dtunes_song_stats_user_rec_idx
  on public.dtunes_song_stats (user_id, times_recommended_new desc, times_played_from_rec desc);

create index if not exists dtunes_song_stats_user_last_played_idx
  on public.dtunes_song_stats (user_id, last_played_at desc);

alter table public.dtunes_song_stats enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_song_stats'
      and policyname = 'Users manage own dtunes_song_stats rows'
  ) then
    create policy "Users manage own dtunes_song_stats rows"
      on public.dtunes_song_stats
      for all
      to authenticated
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;
