-- Fix atomic cloud sync RPCs to work under public.dtunes_tracks RLS (migration 013).
--
-- Migration 013 revoked INSERT, UPDATE, and DELETE on public.dtunes_tracks from
-- authenticated and anon so only verified server-side service_role writes via
-- POST /api/catalog/tracks/register can populate the shared catalog.
--
-- Migration 009 defined public.save_playlist_atomic and
-- public.upsert_playback_state_atomic as SECURITY INVOKER functions that still
-- ran INSERT INTO public.dtunes_tracks, causing 42501 permission denied errors
-- for authenticated clients.
--
-- This migration updates both RPCs to remove INSERT INTO public.dtunes_tracks
-- while keeping SECURITY INVOKER, auth.uid() ownership enforcement, and full
-- transactional rollback behavior. Clients must register tracks via
-- POST /api/catalog/tracks/register before invoking either RPC.
--
-- Safe to re-run in the Supabase SQL editor.

-- ============================================================================
-- 1. Transactional RPC: public.save_playlist_atomic (no dtunes_tracks writes)
-- ============================================================================

create or replace function public.save_playlist_atomic(
  p_name text,
  p_tracks jsonb default '[]'::jsonb,
  p_style jsonb default null,
  p_playlist_id uuid default null
)
returns public.dtunes_playlists
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_now timestamptz := timezone('utc', now());
  v_tracks jsonb := case when jsonb_typeof(p_tracks) = 'array' then p_tracks else '[]'::jsonb end;
  v_has_style boolean := (p_style is not null and jsonb_typeof(p_style) = 'object');
  v_playlist public.dtunes_playlists;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if v_name is null then
    raise exception 'Playlist name is required' using errcode = '22023';
  end if;

  if p_playlist_id is not null then
    update public.dtunes_playlists
       set name = v_name,
           style = case when v_has_style then p_style else style end,
           updated_at = v_now
     where id = p_playlist_id
       and user_id = v_user_id
    returning * into v_playlist;

    if not found then
      raise exception 'Playlist not found or access denied' using errcode = '42501';
    end if;
  else
    select *
      into v_playlist
    from public.dtunes_playlists
    where user_id = v_user_id
      and name = v_name
    order by updated_at desc
    limit 1
    for update;

    if found then
      update public.dtunes_playlists
         set style = case when v_has_style then p_style else style end,
             updated_at = v_now
       where id = v_playlist.id
         and user_id = v_user_id
      returning * into v_playlist;
    else
      insert into public.dtunes_playlists (user_id, name, style, updated_at)
      values (
        v_user_id,
        v_name,
        case when v_has_style then p_style else '{}'::jsonb end,
        v_now
      )
      returning * into v_playlist;
    end if;
  end if;

  delete from public.dtunes_playlist_items
  where playlist_id = v_playlist.id
    and user_id = v_user_id;

  with raw_tracks as (
    select
      regexp_replace(trim(coalesce(elem->>'id', '')), '^jiosaavn://', '', 'i') as track_id,
      ord
    from jsonb_array_elements(v_tracks) with ordinality as t(elem, ord)
    where jsonb_typeof(elem) = 'object'
      and nullif(regexp_replace(trim(coalesce(elem->>'id', '')), '^jiosaavn://', '', 'i'), '') is not null
  ),
  dedup_ids as (
    select distinct on (track_id)
      track_id,
      ord
    from raw_tracks
    order by track_id, ord
  )
  insert into public.dtunes_playlist_items (
    playlist_id,
    user_id,
    track_id,
    position
  )
  select
    v_playlist.id,
    v_user_id,
    track_id,
    (row_number() over (order by ord) - 1)::integer
  from dedup_ids;

  return v_playlist;
end;
$$;

revoke all on function public.save_playlist_atomic(text, jsonb, jsonb, uuid) from public;
grant execute on function public.save_playlist_atomic(text, jsonb, jsonb, uuid) to authenticated;

-- ============================================================================
-- 2. Transactional RPC: public.upsert_playback_state_atomic (no dtunes_tracks writes)
-- ============================================================================

create or replace function public.upsert_playback_state_atomic(
  p_track jsonb,
  p_playback_state jsonb,
  p_updated_at timestamptz default null
)
returns public.dtunes_playback_state
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_track_id text := case
    when jsonb_typeof(p_track) = 'object'
      then nullif(regexp_replace(trim(coalesce(p_track->>'id', '')), '^jiosaavn://', '', 'i'), '')
    else null
  end;
  v_now timestamptz := coalesce(p_updated_at, timezone('utc', now()));
  v_row public.dtunes_playback_state;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  insert into public.dtunes_playback_state (
    user_id,
    track_id,
    playback_state,
    updated_at
  )
  values (
    v_user_id,
    v_track_id,
    case when jsonb_typeof(p_playback_state) = 'object' then p_playback_state else '{}'::jsonb end,
    v_now
  )
  on conflict (user_id) do update
    set track_id = excluded.track_id,
        playback_state = excluded.playback_state,
        updated_at = excluded.updated_at
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.upsert_playback_state_atomic(jsonb, jsonb, timestamptz) from public;
grant execute on function public.upsert_playback_state_atomic(jsonb, jsonb, timestamptz) to authenticated;
