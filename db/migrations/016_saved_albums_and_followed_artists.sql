-- Dedicated per-user tables for saved albums and followed artists.
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_saved_albums (
  user_id uuid not null references auth.users (id) on delete cascade,
  album_id text not null,
  title text not null default 'Unknown Album',
  artist text,
  artwork_url text,
  year text,
  track_count integer,
  created_at timestamptz not null default timezone('utc', now()),
  primary key (user_id, album_id)
);

-- Ensure columns exist on older installs.
alter table public.dtunes_saved_albums add column if not exists title text not null default 'Unknown Album';
alter table public.dtunes_saved_albums add column if not exists artist text;
alter table public.dtunes_saved_albums add column if not exists artwork_url text;
alter table public.dtunes_saved_albums add column if not exists year text;
alter table public.dtunes_saved_albums add column if not exists track_count integer;
alter table public.dtunes_saved_albums add column if not exists created_at timestamptz not null default timezone('utc', now());

create index if not exists dtunes_saved_albums_user_created_idx
  on public.dtunes_saved_albums (user_id, created_at desc);

create table if not exists public.dtunes_followed_artists (
  user_id uuid not null references auth.users (id) on delete cascade,
  artist_id text not null,
  name text not null default 'Unknown Artist',
  artwork_url text,
  created_at timestamptz not null default timezone('utc', now()),
  primary key (user_id, artist_id)
);

-- Ensure columns exist on older installs.
alter table public.dtunes_followed_artists add column if not exists name text not null default 'Unknown Artist';
alter table public.dtunes_followed_artists add column if not exists artwork_url text;
alter table public.dtunes_followed_artists add column if not exists created_at timestamptz not null default timezone('utc', now());

create index if not exists dtunes_followed_artists_user_created_idx
  on public.dtunes_followed_artists (user_id, created_at desc);

alter table public.dtunes_saved_albums enable row level security;
alter table public.dtunes_followed_artists enable row level security;

do $$
declare
  t text;
  policy_name text;
begin
  foreach t in array array['dtunes_saved_albums', 'dtunes_followed_artists'] loop
    policy_name := 'Users manage own ' || t || ' rows';
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public'
        and tablename = t
        and policyname = policy_name
    ) then
      execute format(
        'create policy "Users manage own %I rows" on public.%I for all to authenticated ' ||
        'using (auth.uid() = user_id) with check (auth.uid() = user_id)',
        t, t
      );
    end if;
  end loop;
end $$;

do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;
  foreach t in array array['dtunes_saved_albums', 'dtunes_followed_artists'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
    execute format('alter table public.%I replica identity full', t);
  end loop;
end $$;

alter table public.dtunes_saved_albums replica identity full;
alter table public.dtunes_followed_artists replica identity full;
