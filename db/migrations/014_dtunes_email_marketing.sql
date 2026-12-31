-- Email marketing & transactional welcome tracking for D'Tunes.
-- Safe to re-run in the Supabase SQL editor.

create extension if not exists pgcrypto;

create table if not exists public.dtunes_email_subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text not null default '',
  marketing_opt_in boolean not null default true,
  unsubscribe_token text not null unique default encode(gen_random_bytes(24), 'hex'),
  welcome_email_status text not null default 'pending'
    check (welcome_email_status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  welcome_email_sent_at timestamptz,
  welcome_email_provider_id text,
  last_error text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_dtunes_email_subs_token
  on public.dtunes_email_subscriptions (unsubscribe_token);

create index if not exists idx_dtunes_email_subs_opt_in
  on public.dtunes_email_subscriptions (marketing_opt_in)
  where marketing_opt_in = true;

alter table public.dtunes_email_subscriptions enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_email_subscriptions'
      and policyname = 'Users read own dtunes_email_subscriptions row'
  ) then
    create policy "Users read own dtunes_email_subscriptions row"
      on public.dtunes_email_subscriptions
      for select
      to authenticated
      using (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_email_subscriptions'
      and policyname = 'Users update own marketing opt-in'
  ) then
    create policy "Users update own marketing opt-in"
      on public.dtunes_email_subscriptions
      for update
      to authenticated
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;
