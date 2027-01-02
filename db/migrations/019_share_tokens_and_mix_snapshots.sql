-- Server-backed share tokens for custom playlists and frozen Daily Mix snapshots.
--
-- Security model:
-- 1. public.dtunes_playlists remains strictly owner-only under RLS. Share columns
--    (share_token, share_enabled, shared_at) are managed by the owner (or by the
--    server using service_role after JWT verification) and resolved publicly ONLY
--    via rate-limited server endpoints that strip user_id and private fields.
-- 2. public.dtunes_shared_mixes stores frozen Daily Mix track snapshots keyed by
--    cryptographically random URL-safe tokens. RLS denies all anon direct table
--    access so tokens cannot be enumerated via PostgREST; authenticated owners
--    may inspect or revoke only rows they created (auth.uid() = created_by).
--
-- Safe to re-run in the Supabase SQL editor.

create extension if not exists pgcrypto;

-- ============================================================================
-- 1. Share token columns on public.dtunes_playlists
-- ============================================================================

alter table public.dtunes_playlists
  add column if not exists share_token text,
  add column if not exists share_enabled boolean not null default false,
  add column if not exists shared_at timestamptz;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'dtunes_playlists_share_token_format_chk'
      and conrelid = 'public.dtunes_playlists'::regclass
  ) then
    alter table public.dtunes_playlists
      add constraint dtunes_playlists_share_token_format_chk
      check (share_token is null or share_token ~ '^[A-Za-z0-9_-]{8,64}$');
  end if;
end $$;

create unique index if not exists dtunes_playlists_share_token_uidx
  on public.dtunes_playlists (share_token)
  where share_token is not null;

create index if not exists dtunes_playlists_share_enabled_idx
  on public.dtunes_playlists (share_token)
  where share_token is not null and share_enabled = true;

-- ============================================================================
-- 2. Frozen Daily Mix (and shared snapshot) table: public.dtunes_shared_mixes
-- ============================================================================

create table if not exists public.dtunes_shared_mixes (
  token text primary key,
  kind text not null default 'mix' check (kind in ('mix', 'playlist')),
  created_by uuid references auth.users (id) on delete set null,
  owner_secret_hash text,
  title text not null,
  subtitle text,
  style jsonb not null default '{}'::jsonb,
  tracks jsonb not null default '[]'::jsonb,
  revoked boolean not null default false,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  expires_at timestamptz,
  constraint dtunes_shared_mixes_token_format_chk
    check (token ~ '^[A-Za-z0-9_-]{8,64}$'),
  constraint dtunes_shared_mixes_tracks_array_chk
    check (jsonb_typeof(tracks) = 'array'),
  constraint dtunes_shared_mixes_style_object_chk
    check (jsonb_typeof(style) = 'object')
);

create index if not exists dtunes_shared_mixes_created_by_idx
  on public.dtunes_shared_mixes (created_by, created_at desc)
  where created_by is not null;

alter table public.dtunes_shared_mixes enable row level security;

-- Prevent anonymous or authenticated enumeration of arbitrary share tokens.
-- Public resolution is served exclusively through the rate-limited API using service_role.
revoke all on table public.dtunes_shared_mixes from public, anon, authenticated;
grant select, update on table public.dtunes_shared_mixes to authenticated;
grant all on table public.dtunes_shared_mixes to service_role;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_shared_mixes'
      and policyname = 'Owners read own shared mixes'
  ) then
    create policy "Owners read own shared mixes"
      on public.dtunes_shared_mixes
      for select
      to authenticated
      using (created_by is not null and auth.uid() = created_by);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'dtunes_shared_mixes'
      and policyname = 'Owners update own shared mixes'
  ) then
    create policy "Owners update own shared mixes"
      on public.dtunes_shared_mixes
      for update
      to authenticated
      using (created_by is not null and auth.uid() = created_by)
      with check (created_by is not null and auth.uid() = created_by);
  end if;
end $$;
