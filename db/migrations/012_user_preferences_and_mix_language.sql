-- Dedicated per-user preferences (preferred_language) and language-tagged daily mixes.
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_user_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  preferred_language text not null default '',
  updated_at timestamptz not null default timezone('utc', now())
);

-- Ensure columns exist on older installs.
alter table public.dtunes_user_preferences add column if not exists preferred_language text not null default '';
alter table public.dtunes_user_preferences add column if not exists updated_at timestamptz not null default timezone('utc', now());

alter table public.dtunes_user_preferences enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_user_preferences'
      and policyname = 'Users manage own dtunes_user_preferences rows'
  ) then
    create policy "Users manage own dtunes_user_preferences rows"
      on public.dtunes_user_preferences
      for all
      to authenticated
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'dtunes_user_preferences'
  ) then
    execute 'alter publication supabase_realtime add table public.dtunes_user_preferences';
  end if;
end $$;

alter table public.dtunes_user_preferences replica identity full;

-- Tag each user's daily mix cache row with the language used to generate it.
-- Existing rows keep language = null, which remains readable for Any Language (Auto).
-- date_key remains strictly YYYY-MM-DD for shared Android/web compatibility.
alter table public.dtunes_daily_mixes add column if not exists language text;
