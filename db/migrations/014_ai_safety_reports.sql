-- Dedicated Policy 11.16 AI safety reports and per-user track suppression store.
-- Keeps safety reports completely separate from public dtunes_feedback community reviews.
--
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_ai_safety_reports (
  id bigserial primary key,
  user_id text not null,
  category text not null default 'ai_safety',
  feature text not null,
  issue_type text not null,
  content_summary text,
  details text not null,
  track_id text,
  track_title text,
  track_artist text,
  track_key text,
  hide_track boolean not null default true,
  reporter_name text,
  reporter_email text,
  app_version text,
  user_agent text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

alter table public.dtunes_ai_safety_reports add column if not exists category text not null default 'ai_safety';
alter table public.dtunes_ai_safety_reports add column if not exists feature text;
alter table public.dtunes_ai_safety_reports add column if not exists issue_type text;
alter table public.dtunes_ai_safety_reports add column if not exists content_summary text;
alter table public.dtunes_ai_safety_reports add column if not exists details text;
alter table public.dtunes_ai_safety_reports add column if not exists track_id text;
alter table public.dtunes_ai_safety_reports add column if not exists track_title text;
alter table public.dtunes_ai_safety_reports add column if not exists track_artist text;
alter table public.dtunes_ai_safety_reports add column if not exists track_key text;
alter table public.dtunes_ai_safety_reports add column if not exists hide_track boolean not null default true;
alter table public.dtunes_ai_safety_reports add column if not exists reporter_name text;
alter table public.dtunes_ai_safety_reports add column if not exists reporter_email text;
alter table public.dtunes_ai_safety_reports add column if not exists app_version text;
alter table public.dtunes_ai_safety_reports add column if not exists user_agent text;
alter table public.dtunes_ai_safety_reports add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.dtunes_ai_safety_reports add column if not exists created_at timestamptz not null default timezone('utc', now());

-- Fast per-user blocklist lookups for recommendation, mix, and autoplay routes.
create index if not exists dtunes_ai_safety_reports_user_hide_idx
  on public.dtunes_ai_safety_reports (user_id, hide_track, created_at desc);

alter table public.dtunes_ai_safety_reports enable row level security;

-- Authenticated users can insert and read only their own safety reports.
-- Reports are never publicly readable or exposed in Community Reviews.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_ai_safety_reports'
      and policyname = 'Users manage own dtunes_ai_safety_reports rows'
  ) then
    create policy "Users manage own dtunes_ai_safety_reports rows"
      on public.dtunes_ai_safety_reports
      for all
      to authenticated
      using (auth.uid()::text = user_id)
      with check (auth.uid()::text = user_id);
  end if;
end $$;
