-- Campaign send log for idempotent D'Tunes broadcasts (e.g. Happy 2027).
-- Safe to re-run in the Supabase SQL editor.

create table if not exists public.dtunes_email_campaign_sends (
  campaign_key text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null,
  status text not null default 'sending'
    check (status in ('sending', 'sent', 'failed', 'skipped')),
  provider_id text,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (campaign_key, user_id)
);

create index if not exists idx_dtunes_email_campaign_sends_key
  on public.dtunes_email_campaign_sends (campaign_key, status);

alter table public.dtunes_email_campaign_sends enable row level security;
