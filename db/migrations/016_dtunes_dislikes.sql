-- D'Tunes track-level dislikes cloud sync table and user_events dislike support.
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_dislikes (
  user_id uuid not null references auth.users (id) on delete cascade,
  track_id text not null references public.dtunes_tracks (id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  primary key (user_id, track_id)
);

create index if not exists dtunes_dislikes_user_created_idx
  on public.dtunes_dislikes (user_id, created_at desc);

alter table public.dtunes_dislikes enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_dislikes'
      and policyname = 'Users manage own dtunes_dislikes rows'
  ) then
    create policy "Users manage own dtunes_dislikes rows"
      on public.dtunes_dislikes
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'dtunes_dislikes'
    ) then
      execute 'alter publication supabase_realtime add table public.dtunes_dislikes';
    end if;
  end if;
end $$;

alter table public.dtunes_dislikes replica identity full;

-- Ensure user_events.event_type accepts 'dislike' when the recommendations schema is present.
do $$
declare
  c_name text;
begin
  if to_regclass('public.user_events') is not null then
    for c_name in
      select conname
      from pg_constraint
      where conrelid = 'public.user_events'::regclass
        and contype = 'c'
        and pg_get_constraintdef(oid) ilike '%event_type%'
    loop
      execute format('alter table public.user_events drop constraint if exists %I', c_name);
    end loop;

    alter table public.user_events
      add constraint user_events_event_type_check
      check (event_type in (
        'play_start', 'play_complete', 'skip', 'like', 'unlike',
        'dislike', 'search_play', 'playlist_add', 'repeat', 'queue_add'
      ));
  end if;
end $$;
