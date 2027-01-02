-- Optimize playlist cloud sync writes in public.save_playlist_atomic and
-- public.dtunes_playlist_items_set_user_id:
--
-- 1. Skip the per-row SELECT p.user_id owner lookup in
--    dtunes_playlist_items_set_user_id() when new.user_id is explicitly equal
--    to auth.uid() (RLS on dtunes_playlist_items already enforces playlist
--    ownership via auth.uid()), while preserving NULL backfill for legacy
--    clients and owner-mismatch rejection (42501 / 23503).
-- 2. Replace full DELETE + re-INSERT in public.save_playlist_atomic with a
--    single set-based diff (DELETE removed rows, UPDATE only rows whose
--    position changed, INSERT only newly added rows). Avoids ON CONFLICT DO
--    UPDATE so BEFORE INSERT triggers never fire on untouched or reordered
--    items and minimizes Supabase Realtime WAL churn.
-- 3. Keeps the 4-argument signature, SECURITY INVOKER mode, auth.uid()
--    ownership checks, error codes (42501 / 22023), jiosaavn:// stripping,
--    deduplication order, and compatibility with both minimal { id } objects
--    and legacy full track objects. Does not write to public.dtunes_tracks.
--
-- Safe to re-run in the Supabase SQL editor.

-- ============================================================================
-- 1. Fast-path user_id trigger on public.dtunes_playlist_items
-- ============================================================================

create or replace function public.dtunes_playlist_items_set_user_id()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_owner uuid;
  v_auth_uid uuid := auth.uid();
begin
  -- Fast path: authenticated callers supplying their own auth.uid() are
  -- already verified against dtunes_playlists ownership by RLS WITH CHECK
  -- (and save_playlist_atomic ownership verification).
  if new.user_id is not null and v_auth_uid is not null and new.user_id = v_auth_uid then
    return new;
  end if;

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

-- ============================================================================
-- 2. Diff-based transactional RPC: public.save_playlist_atomic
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

  -- Compute deduplicated, ordered target rows once, then apply set-based diff:
  -- delete only removed rows, update only repositioned rows, and insert only
  -- newly added rows (avoiding ON CONFLICT DO UPDATE on existing rows).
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
  ),
  desired as (
    select
      track_id,
      (row_number() over (order by ord) - 1)::integer as position
    from dedup_ids
  ),
  deleted as (
    delete from public.dtunes_playlist_items pi
    where pi.playlist_id = v_playlist.id
      and pi.user_id = v_user_id
      and not exists (
        select 1
        from desired d
        where d.track_id = pi.track_id
      )
  ),
  updated as (
    update public.dtunes_playlist_items pi
       set position = d.position
    from desired d
    where pi.playlist_id = v_playlist.id
      and pi.user_id = v_user_id
      and pi.track_id = d.track_id
      and pi.position is distinct from d.position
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
    d.track_id,
    d.position
  from desired d
  where not exists (
    select 1
    from public.dtunes_playlist_items pi
    where pi.playlist_id = v_playlist.id
      and pi.user_id = v_user_id
      and pi.track_id = d.track_id
  );

  return v_playlist;
end;
$$;

revoke all on function public.save_playlist_atomic(text, jsonb, jsonb, uuid) from public;
grant execute on function public.save_playlist_atomic(text, jsonb, jsonb, uuid) to authenticated;
