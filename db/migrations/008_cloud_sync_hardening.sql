-- D'Tunes cloud sync hardening:
-- 1. Adds user_id to public.dtunes_playlist_items (with backfill + legacy-client trigger)
--    so Supabase Realtime filters (user_id=eq.<uid>) work reliably.
-- 2. Adds transactional RPC public.save_playlist_atomic to prevent partial/destructive
--    playlist writes and handle duplicate track IDs safely.
-- 3. Adds transactional RPC public.upsert_playback_state_atomic to upsert dtunes_tracks
--    and dtunes_playback_state in one atomic statement for auth.uid().
--
-- Safe to re-run in the Supabase SQL editor.

-- ============================================================================
-- 1. Align public.dtunes_playlist_items with user_id + legacy trigger
-- ============================================================================

alter table public.dtunes_playlist_items
  add column if not exists user_id uuid references auth.users (id) on delete cascade;

update public.dtunes_playlist_items pi
set user_id = p.user_id
from public.dtunes_playlists p
where pi.playlist_id = p.id
  and (pi.user_id is null or pi.user_id is distinct from p.user_id);

alter table public.dtunes_playlist_items
  alter column user_id set not null;

create index if not exists dtunes_playlist_items_user_playlist_idx
  on public.dtunes_playlist_items (user_id, playlist_id, position);

create or replace function public.dtunes_playlist_items_set_user_id()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_owner uuid;
begin
  select p.user_id
    into v_owner
  from public.dtunes_playlists p
  where p.id = new.playlist_id;

  if v_owner is null then
    raise exception 'Playlist % does not exist', new.playlist_id
      using errcode = '23503';
  end if;

  if new.user_id is null then
    new.user_id := v_owner;
  elsif new.user_id <> v_owner then
    raise exception 'user_id % does not match playlist owner %', new.user_id, v_owner
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_dtunes_playlist_items_set_user_id on public.dtunes_playlist_items;
create trigger trg_dtunes_playlist_items_set_user_id
  before insert or update of playlist_id, user_id
  on public.dtunes_playlist_items
  for each row
  execute function public.dtunes_playlist_items_set_user_id();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'dtunes_playlist_items'
    ) then
      execute 'alter publication supabase_realtime add table public.dtunes_playlist_items';
    end if;
  end if;
end $$;

alter table public.dtunes_playlist_items replica identity full;

-- ============================================================================
-- 2. Transactional RPC: public.save_playlist_atomic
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

  with raw_tracks as (
    select
      elem,
      ord
    from jsonb_array_elements(v_tracks) with ordinality as t(elem, ord)
    where jsonb_typeof(elem) = 'object'
      and nullif(trim(coalesce(elem->>'id', '')), '') is not null
  ),
  dedup_tracks as (
    select distinct on (trim(elem->>'id'))
      trim(elem->>'id') as id,
      coalesce(nullif(elem->>'title', ''), nullif(elem->>'name', ''), 'Unknown Track') as title,
      nullif(elem->>'artist', '') as artist,
      nullif(elem->>'album', '') as album,
      case
        when (elem->>'duration_ms') ~ '^\d+(\.\d+)?$' then round((elem->>'duration_ms')::numeric)::integer
        else null
      end as duration_ms,
      nullif(elem->>'artwork_url', '') as artwork_url,
      coalesce(nullif(elem->>'source', ''), 'jiosaavn') as source,
      case
        when jsonb_typeof(elem->'metadata') = 'object' then elem->'metadata'
        else '{}'::jsonb
      end as metadata,
      ord
    from raw_tracks
    order by trim(elem->>'id'), ord
  )
  insert into public.dtunes_tracks (
    id,
    title,
    artist,
    album,
    duration_ms,
    artwork_url,
    source,
    metadata
  )
  select
    id,
    title,
    artist,
    album,
    duration_ms,
    artwork_url,
    source,
    metadata
  from dedup_tracks
  on conflict (id) do nothing;

  delete from public.dtunes_playlist_items
  where playlist_id = v_playlist.id
    and user_id = v_user_id;

  with raw_tracks as (
    select
      trim(elem->>'id') as track_id,
      ord
    from jsonb_array_elements(v_tracks) with ordinality as t(elem, ord)
    where jsonb_typeof(elem) = 'object'
      and nullif(trim(coalesce(elem->>'id', '')), '') is not null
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
-- 3. Transactional RPC: public.upsert_playback_state_atomic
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
    when jsonb_typeof(p_track) = 'object' then nullif(trim(coalesce(p_track->>'id', '')), '')
    else null
  end;
  v_now timestamptz := coalesce(p_updated_at, timezone('utc', now()));
  v_row public.dtunes_playback_state;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  with upserted_track as (
    insert into public.dtunes_tracks (
      id,
      title,
      artist,
      album,
      duration_ms,
      artwork_url,
      source,
      metadata
    )
    select
      v_track_id,
      coalesce(nullif(p_track->>'title', ''), nullif(p_track->>'name', ''), 'Unknown Track'),
      nullif(p_track->>'artist', ''),
      nullif(p_track->>'album', ''),
      case
        when (p_track->>'duration_ms') ~ '^\d+(\.\d+)?$' then round((p_track->>'duration_ms')::numeric)::integer
        else null
      end,
      nullif(p_track->>'artwork_url', ''),
      coalesce(nullif(p_track->>'source', ''), 'jiosaavn'),
      case
        when jsonb_typeof(p_track->'metadata') = 'object' then p_track->'metadata'
        else '{}'::jsonb
      end
    where v_track_id is not null
    on conflict (id) do nothing
    returning id
  )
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
