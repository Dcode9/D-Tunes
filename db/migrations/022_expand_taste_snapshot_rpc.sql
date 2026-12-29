-- Expand public.get_user_taste_snapshot to aggregate bounded collection tables:
-- dtunes_playlists, dtunes_playlist_items, dtunes_saved_albums, and
-- dtunes_followed_artists, and return a compact `playlists` summary array.
--
-- Safe to re-run in the Supabase SQL editor.
-- Remains SECURITY INVOKER so existing Row Level Security policies stay enforced.

create index if not exists dtunes_playlists_user_updated_idx
  on public.dtunes_playlists (user_id, updated_at desc);

create or replace function public.get_user_taste_snapshot(
  p_recent_hours int default 24,
  p_window_days int default 90,
  p_history_limit int default 500,
  p_interaction_limit int default 300
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_recent_hours int := greatest(1, least(coalesce(p_recent_hours, 24), 24 * 365));
  v_window_days int := greatest(1, least(coalesce(p_window_days, 90), 365));
  v_history_limit int := greatest(1, least(coalesce(p_history_limit, 500), 1000));
  v_interaction_limit int := greatest(1, least(coalesce(p_interaction_limit, 300), 1000));
  v_playlist_limit int := 20;
  v_playlist_tracks_per_playlist int := 25;
  v_collection_limit int := 100;
  v_window_cutoff timestamptz;
  v_recent_cutoff timestamptz;
  v_result jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  v_window_cutoff := v_now - make_interval(days => v_window_days);
  v_recent_cutoff := v_now - make_interval(hours => v_recent_hours);

  with
  -- 1. Behavioral events (019_behavioral_events.sql): skips, repeats, queue_add, search_play, etc.
  behavioral_raw as (
    select
      1 as source_rank,
      'dtunes_behavioral_events'::text as source_name,
      coalesce(
        nullif(trim(coalesce(b.client_event_id, b.context->>'client_event_id', b.context->>'clientEventId', '')), ''),
        'b:' || b.id::text
      ) as event_id,
      nullif(trim(coalesce(b.client_event_id, b.context->>'client_event_id', b.context->>'clientEventId', '')), '') as client_event_id,
      b.user_id,
      coalesce(
        nullif(b.song_metadata->>'saavn_id', ''),
        nullif(b.song_metadata->>'saavnId', ''),
        nullif(b.song_metadata->>'id', ''),
        b.track_id
      ) as track_id,
      b.event_type,
      b.created_at,
      coalesce(
        case
          when b.progress_ratio is not null then greatest(0::double precision, least(1::double precision, b.progress_ratio))
          when (b.context->>'progress_ratio') ~ '^-?\d+(\.\d+)?$' then greatest(0::double precision, least(1::double precision, (b.context->>'progress_ratio')::double precision))
          when (b.context->>'progressRatio') ~ '^-?\d+(\.\d+)?$' then greatest(0::double precision, least(1::double precision, (b.context->>'progressRatio')::double precision))
          when b.play_duration_seconds is not null and b.song_duration_seconds is not null and b.song_duration_seconds > 0
            then greatest(0::double precision, least(1::double precision, b.play_duration_seconds / b.song_duration_seconds))
          else null
        end
      ) as progress_ratio,
      coalesce(nullif(b.song_metadata->>'title', ''), nullif(b.song_metadata->>'name', ''), nullif(b.context->>'title', ''), 'Unknown') as song_title,
      coalesce(nullif(b.song_metadata->>'primary_artists', ''), nullif(b.song_metadata->>'primaryArtists', ''), nullif(b.song_metadata->>'artist', ''), nullif(b.context->>'artist', ''), 'Unknown Artist') as song_artists,
      coalesce(nullif(b.song_metadata->>'album', ''), nullif(b.context->>'album', ''), '') as song_album,
      coalesce(nullif(b.song_metadata->>'language', ''), nullif(b.context->>'language', ''), '') as song_language,
      case
        when (b.song_metadata->>'year') ~ '^\d{4}$' then (b.song_metadata->>'year')::int
        when (b.context->>'year') ~ '^\d{4}$' then (b.context->>'year')::int
        else null
      end as song_year,
      coalesce(
        b.song_duration_seconds,
        case when (b.song_metadata->>'duration_seconds') ~ '^\d+(\.\d+)?$' then (b.song_metadata->>'duration_seconds')::double precision else null end,
        case when (b.song_metadata->>'duration') ~ '^\d+(\.\d+)?$' then (b.song_metadata->>'duration')::double precision else null end
      ) as song_duration_seconds,
      coalesce(nullif(b.song_metadata->>'image_url', ''), nullif(b.song_metadata->>'img', ''), nullif(b.song_metadata->>'artwork_url', ''), '') as song_image_url,
      coalesce(nullif(b.song_metadata->>'play_url', ''), nullif(b.song_metadata->>'url', ''), '') as song_play_url,
      nullif(trim(coalesce(b.context->>'mood', '')), '') as context_mood
    from public.dtunes_behavioral_events b
    where b.user_id = v_user_id
      and b.created_at >= v_window_cutoff
      and b.event_type in (
        'play_start', 'play_complete', 'skip', 'like', 'unlike',
        'search_play', 'playlist_add', 'repeat', 'queue_add'
      )
    order by b.created_at desc
    limit v_history_limit
  ),

  -- 2. Playback history: selects ONLY columns covered by dtunes_history_user_played_cover_idx.
  history_scan as (
    select
      h.user_id,
      h.played_at,
      h.track_id,
      h.duration_ms,
      h.context,
      h.client,
      h.client_event_id
    from public.dtunes_history h
    where h.user_id = v_user_id
      and h.played_at >= v_window_cutoff
    order by h.played_at desc
    limit v_history_limit
  ),
  history_enriched as (
    select
      h.user_id,
      h.played_at,
      h.track_id,
      h.context,
      nullif(trim(coalesce(h.client_event_id::text, h.context->>'client_event_id', h.context->>'clientEventId', '')), '') as client_event_id,
      coalesce(
        h.duration_ms::double precision,
        case when (h.context->>'played_duration_ms') ~ '^\d+(\.\d+)?$' then (h.context->>'played_duration_ms')::double precision else null end,
        case when (h.context->>'play_duration_ms') ~ '^\d+(\.\d+)?$' then (h.context->>'play_duration_ms')::double precision else null end,
        case when (h.context->>'duration_ms') ~ '^\d+(\.\d+)?$' then (h.context->>'duration_ms')::double precision else null end
      ) as played_ms,
      coalesce(
        t.duration_ms::double precision,
        case when (h.context->>'song_duration_ms') ~ '^\d+(\.\d+)?$' then (h.context->>'song_duration_ms')::double precision else null end,
        case when (h.context->>'track_duration_ms') ~ '^\d+(\.\d+)?$' then (h.context->>'track_duration_ms')::double precision else null end
      ) as total_ms,
      coalesce(nullif(t.title, ''), nullif(h.context->>'title', ''), 'Unknown') as song_title,
      coalesce(nullif(t.artist, ''), nullif(t.metadata->>'primary_artists', ''), nullif(h.context->>'artist', ''), 'Unknown Artist') as song_artists,
      coalesce(nullif(t.album, ''), nullif(h.context->>'album', ''), '') as song_album,
      coalesce(nullif(t.metadata->>'language', ''), nullif(h.context->>'language', ''), '') as song_language,
      case
        when (t.metadata->>'year') ~ '^\d{4}$' then (t.metadata->>'year')::int
        when (h.context->>'year') ~ '^\d{4}$' then (h.context->>'year')::int
        else null
      end as song_year,
      coalesce(nullif(t.artwork_url, ''), nullif(t.metadata->>'img', ''), '') as song_image_url,
      coalesce(nullif(t.metadata->>'play_url', ''), nullif(t.metadata->>'url', ''), '') as song_play_url,
      nullif(trim(coalesce(h.context->>'mood', '')), '') as context_mood
    from history_scan h
    left join public.dtunes_tracks t on t.id = h.track_id
  ),
  history_with_progress as (
    select
      he.*,
      case
        when he.total_ms is not null and he.total_ms > 0 and he.played_ms is not null
          then greatest(0::double precision, least(1::double precision, he.played_ms / he.total_ms))
        when (he.context->>'progress_ratio') ~ '^-?\d+(\.\d+)?$'
          then greatest(0::double precision, least(1::double precision, (he.context->>'progress_ratio')::double precision))
        when (he.context->>'progressRatio') ~ '^-?\d+(\.\d+)?$'
          then greatest(0::double precision, least(1::double precision, (he.context->>'progressRatio')::double precision))
        else null
      end as progress_ratio
    from history_enriched he
  ),
  history_raw as (
    select
      2 as source_rank,
      'dtunes_history'::text as source_name,
      coalesce(hp.client_event_id, 'h:' || hp.track_id || ':' || extract(epoch from hp.played_at)::text) as event_id,
      hp.client_event_id,
      hp.user_id,
      hp.track_id,
      case
        when coalesce(hp.context->>'event_type', hp.context->>'eventType') in (
          'play_start', 'play_complete', 'skip', 'like', 'unlike',
          'search_play', 'playlist_add', 'repeat', 'queue_add'
        ) then coalesce(hp.context->>'event_type', hp.context->>'eventType')
        when (hp.context->>'completed') = 'true' or (hp.context->>'is_complete') = 'true' then 'play_complete'
        when hp.progress_ratio is not null and hp.progress_ratio >= 0.9 then 'play_complete'
        when hp.progress_ratio is not null and hp.progress_ratio < 0.2 and (hp.context->>'skipped') = 'true' then 'skip'
        else 'play_start'
      end as event_type,
      hp.played_at as created_at,
      hp.progress_ratio,
      hp.song_title,
      hp.song_artists,
      hp.song_album,
      hp.song_language,
      hp.song_year,
      case when hp.total_ms is not null then hp.total_ms / 1000.0 else null end as song_duration_seconds,
      hp.song_image_url,
      hp.song_play_url,
      hp.context_mood
    from history_with_progress hp
  ),

  -- 3. Likes: index-only scan on dtunes_likes_user_created_cover_idx.
  likes_scan as (
    select l.user_id, l.track_id, l.created_at
    from public.dtunes_likes l
    where l.user_id = v_user_id
      and l.created_at >= v_window_cutoff
    order by l.created_at desc
    limit v_interaction_limit
  ),
  likes_raw as (
    select
      3 as source_rank,
      'dtunes_likes'::text as source_name,
      'l:' || l.track_id as event_id,
      null::text as client_event_id,
      l.user_id,
      l.track_id,
      'like'::text as event_type,
      l.created_at,
      null::double precision as progress_ratio,
      coalesce(nullif(t.title, ''), 'Unknown') as song_title,
      coalesce(nullif(t.artist, ''), nullif(t.metadata->>'primary_artists', ''), 'Unknown Artist') as song_artists,
      coalesce(nullif(t.album, ''), '') as song_album,
      coalesce(nullif(t.metadata->>'language', ''), '') as song_language,
      case when (t.metadata->>'year') ~ '^\d{4}$' then (t.metadata->>'year')::int else null end as song_year,
      case when t.duration_ms is not null then t.duration_ms / 1000.0 else null end as song_duration_seconds,
      coalesce(nullif(t.artwork_url, ''), nullif(t.metadata->>'img', ''), '') as song_image_url,
      coalesce(nullif(t.metadata->>'play_url', ''), nullif(t.metadata->>'url', ''), '') as song_play_url,
      null::text as context_mood
    from likes_scan l
    left join public.dtunes_tracks t on t.id = l.track_id
  ),

  -- 4. Library saves: index-only scan on dtunes_library_user_created_cover_idx.
  library_scan as (
    select lib.user_id, lib.track_id, lib.created_at
    from public.dtunes_library lib
    where lib.user_id = v_user_id
      and lib.created_at >= v_window_cutoff
    order by lib.created_at desc
    limit v_interaction_limit
  ),
  library_raw as (
    select
      4 as source_rank,
      'dtunes_library'::text as source_name,
      'lib:' || lib.track_id as event_id,
      null::text as client_event_id,
      lib.user_id,
      lib.track_id,
      'playlist_add'::text as event_type,
      lib.created_at,
      null::double precision as progress_ratio,
      coalesce(nullif(t.title, ''), 'Unknown') as song_title,
      coalesce(nullif(t.artist, ''), nullif(t.metadata->>'primary_artists', ''), 'Unknown Artist') as song_artists,
      coalesce(nullif(t.album, ''), '') as song_album,
      coalesce(nullif(t.metadata->>'language', ''), '') as song_language,
      case when (t.metadata->>'year') ~ '^\d{4}$' then (t.metadata->>'year')::int else null end as song_year,
      case when t.duration_ms is not null then t.duration_ms / 1000.0 else null end as song_duration_seconds,
      coalesce(nullif(t.artwork_url, ''), nullif(t.metadata->>'img', ''), '') as song_image_url,
      coalesce(nullif(t.metadata->>'play_url', ''), nullif(t.metadata->>'url', ''), '') as song_play_url,
      null::text as context_mood
    from library_scan lib
    left join public.dtunes_tracks t on t.id = lib.track_id
  ),

  -- 5. User playlists & bounded playlist items (capped per playlist so a large
  --    import does not overwhelm recent playback history).
  playlists_scan as (
    select
      p.id as playlist_id,
      p.user_id,
      p.name as playlist_name,
      coalesce(p.updated_at, p.created_at, v_now) as playlist_updated_at
    from public.dtunes_playlists p
    where p.user_id = v_user_id
    order by coalesce(p.updated_at, p.created_at) desc nulls last
    limit v_playlist_limit
  ),
  playlist_counts as (
    select
      pi.playlist_id,
      count(*)::int as total_tracks
    from public.dtunes_playlist_items pi
    join playlists_scan ps on ps.playlist_id = pi.playlist_id
    group by pi.playlist_id
  ),
  playlist_items_ranked as (
    select
      ps.playlist_id,
      ps.user_id,
      ps.playlist_name,
      ps.playlist_updated_at,
      pi.track_id,
      pi.position,
      row_number() over (
        partition by pi.playlist_id
        order by pi.position asc, pi.track_id asc
      ) as item_rn
    from public.dtunes_playlist_items pi
    join playlists_scan ps on ps.playlist_id = pi.playlist_id
  ),
  playlist_items_bounded as (
    select
      pir.playlist_id,
      pir.user_id,
      pir.playlist_name,
      pir.playlist_updated_at,
      pir.track_id,
      pir.item_rn,
      coalesce(nullif(t.title, ''), 'Unknown') as song_title,
      coalesce(nullif(t.artist, ''), nullif(t.metadata->>'primary_artists', ''), 'Unknown Artist') as song_artists,
      coalesce(nullif(t.album, ''), '') as song_album,
      coalesce(nullif(t.metadata->>'language', ''), '') as song_language,
      case when (t.metadata->>'year') ~ '^\d{4}$' then (t.metadata->>'year')::int else null end as song_year,
      case when t.duration_ms is not null then t.duration_ms / 1000.0 else null end as song_duration_seconds,
      coalesce(nullif(t.artwork_url, ''), nullif(t.metadata->>'img', ''), '') as song_image_url,
      coalesce(nullif(t.metadata->>'play_url', ''), nullif(t.metadata->>'url', ''), '') as song_play_url
    from playlist_items_ranked pir
    left join public.dtunes_tracks t on t.id = pir.track_id
    where pir.item_rn <= v_playlist_tracks_per_playlist
  ),
  playlist_items_dedup as (
    select
      pib.*,
      row_number() over (
        partition by pib.track_id
        order by pib.playlist_updated_at desc nulls last, pib.item_rn asc
      ) as track_rn
    from playlist_items_bounded pib
    where nullif(pib.track_id, '') is not null
  ),
  playlist_items_raw as (
    select
      5 as source_rank,
      'dtunes_playlist_items'::text as source_name,
      'pl:' || pid.playlist_id::text || ':' || pid.track_id as event_id,
      null::text as client_event_id,
      pid.user_id,
      pid.track_id,
      'playlist_add'::text as event_type,
      pid.playlist_updated_at as created_at,
      null::double precision as progress_ratio,
      pid.song_title,
      pid.song_artists,
      pid.song_album,
      pid.song_language,
      pid.song_year,
      pid.song_duration_seconds,
      pid.song_image_url,
      pid.song_play_url,
      null::text as context_mood
    from playlist_items_dedup pid
    where pid.track_rn = 1
    order by pid.playlist_updated_at desc nulls last, pid.item_rn asc
    limit v_interaction_limit
  ),
  playlists_summary_rows as (
    select
      ps.playlist_id,
      ps.playlist_name,
      ps.playlist_updated_at,
      coalesce(pc.total_tracks, 0) as track_count,
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'title', pib.song_title,
              'artist', pib.song_artists
            )
            order by pib.item_rn asc
          )
          from playlist_items_bounded pib
          where pib.playlist_id = ps.playlist_id
            and pib.item_rn <= 10
            and nullif(pib.song_title, '') is not null
        ),
        '[]'::jsonb
      ) as songs
    from playlists_scan ps
    left join playlist_counts pc on pc.playlist_id = ps.playlist_id
    order by ps.playlist_updated_at desc nulls last
    limit 10
  ),
  playlists_summary_json as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'name', psr.playlist_name,
          'count', psr.track_count,
          'songs', psr.songs
        )
        order by psr.playlist_updated_at desc nulls last
      ),
      '[]'::jsonb
    ) as items
    from playlists_summary_rows psr
    where nullif(trim(psr.playlist_name), '') is not null
  ),

  -- 6. Saved albums & followed artists (016_saved_albums_and_followed_artists.sql).
  saved_albums_scan as (
    select
      nullif(trim(sa.title), '') as album_title,
      nullif(trim(coalesce(sa.artist, '')), '') as album_artists,
      case when (sa.year) ~ '^\d{4}$' then (sa.year)::int else null end as album_year
    from public.dtunes_saved_albums sa
    where sa.user_id = v_user_id
    order by sa.created_at desc nulls last
    limit v_collection_limit
  ),
  followed_artists_scan as (
    select
      nullif(trim(fa.name), '') as artist_name
    from public.dtunes_followed_artists fa
    where fa.user_id = v_user_id
    order by fa.created_at desc nulls last
    limit v_collection_limit
  ),

  -- 7. Combine and deduplicate overlapping behavioral + history + collection events.
  combined_raw as (
    select * from behavioral_raw
    union all
    select * from history_raw
    union all
    select * from likes_raw
    union all
    select * from library_raw
    union all
    select * from playlist_items_raw
  ),
  dedup_client_id as (
    select
      cr.*,
      row_number() over (
        partition by cr.client_event_id
        order by cr.source_rank asc, cr.created_at desc
      ) as client_id_rn
    from combined_raw cr
    where nullif(cr.track_id, '') is not null
  ),
  after_client_id as (
    select *
    from dedup_client_id
    where client_event_id is null or client_id_rn = 1
  ),
  behavioral_play_buckets as (
    select distinct
      track_id,
      event_type,
      floor(extract(epoch from created_at) / 60.0)::bigint as minute_bucket
    from after_client_id
    where source_name = 'dtunes_behavioral_events'
      and event_type in ('play_start', 'play_complete')
      and created_at is not null
  ),
  deduped_events as (
    select
      e.*,
      (
        case
          when e.source_name = 'dtunes_playlist_items' then 4
          when e.event_type = 'like' then 8
          when e.event_type = 'playlist_add' then 7
          when e.event_type = 'repeat' then 6
          when e.event_type = 'play_complete' then 5
          when e.event_type = 'search_play' then 4
          when e.event_type = 'queue_add' then 3
          when e.event_type = 'play_start' then 1
          when e.event_type = 'unlike' then -8
          else 0
        end
        + case
            when e.event_type = 'skip' and e.progress_ratio is not null and e.progress_ratio < 0.2 then -6
            when e.event_type = 'skip' and e.progress_ratio is not null and e.progress_ratio < 0.5 then -3
            else 0
          end
        + case
            when e.progress_ratio is null then 0
            when e.progress_ratio >= 0.9 then 5
            when e.progress_ratio >= 0.7 then 3
            when e.progress_ratio >= 0.5 then 1
            when e.progress_ratio < 0.2 then -5
            else 0
          end
      )::double precision as event_score
    from after_client_id e
    where not (
      e.source_name = 'dtunes_history'
      and e.event_type in ('play_start', 'play_complete')
      and e.created_at is not null
      and exists (
        select 1
        from behavioral_play_buckets bpb
        where bpb.track_id = e.track_id
          and bpb.event_type = e.event_type
          and bpb.minute_bucket = floor(extract(epoch from e.created_at) / 60.0)::bigint
      )
    )
  ),

  -- 8. Aggregate taste profile dimensions (events + saved albums + followed artists).
  lang_scores as (
    select
      coalesce(nullif(song_language, ''), 'unknown') as k,
      round(sum(event_score)::numeric, 2) as v
    from deduped_events
    group by 1
  ),
  album_scores_raw as (
    select
      coalesce(nullif(song_album, ''), 'unknown') as k,
      event_score as score
    from deduped_events
    union all
    select
      sa.album_title as k,
      6.0::double precision as score
    from saved_albums_scan sa
    where sa.album_title is not null
  ),
  album_scores as (
    select
      k,
      round(sum(score)::numeric, 2) as v
    from album_scores_raw
    group by 1
  ),
  decade_scores_raw as (
    select
      case
        when song_year is not null and song_year > 0 then (floor(song_year / 10.0)::int * 10)::text || 's'
        else 'unknown'
      end as k,
      event_score as score
    from deduped_events
    union all
    select
      (floor(sa.album_year / 10.0)::int * 10)::text || 's' as k,
      4.0::double precision as score
    from saved_albums_scan sa
    where sa.album_year is not null and sa.album_year > 0
  ),
  decade_scores as (
    select
      k,
      round(sum(score)::numeric, 2) as v
    from decade_scores_raw
    group by 1
  ),
  artist_scores_raw as (
    select
      trim(a.artist_name) as k,
      de.event_score as score
    from deduped_events de
    cross join lateral regexp_split_to_table(coalesce(de.song_artists, ''), ',') as a(artist_name)
    where trim(a.artist_name) <> ''
    union all
    select
      trim(a.artist_name) as k,
      6.0::double precision as score
    from saved_albums_scan sa
    cross join lateral regexp_split_to_table(coalesce(sa.album_artists, ''), ',') as a(artist_name)
    where trim(a.artist_name) <> ''
    union all
    select
      fa.artist_name as k,
      8.0::double precision as score
    from followed_artists_scan fa
    where fa.artist_name is not null
  ),
  artist_scores as (
    select
      k,
      round(sum(score)::numeric, 2) as v
    from artist_scores_raw
    group by 1
  ),
  mood_scores as (
    select
      context_mood as k,
      round(sum(event_score)::numeric, 2) as v
    from deduped_events
    where context_mood is not null
    group by 1
  ),

  -- 9. Aggregate per-song scores (matching deriveSongScores).
  latest_song_meta as (
    select distinct on (track_id)
      track_id,
      song_title,
      song_artists,
      song_album,
      song_language,
      song_year,
      song_duration_seconds,
      song_image_url,
      song_play_url
    from deduped_events
    order by track_id, created_at desc nulls last, source_rank asc
  ),
  song_scores_agg as (
    select
      de.track_id,
      round(sum(de.event_score)::numeric, 2) as score,
      count(*) filter (where de.event_type in ('play_start', 'search_play'))::int as play_count,
      count(*) filter (where de.event_type = 'play_complete')::int as complete_count,
      count(*) filter (where de.event_type = 'skip')::int as skip_count,
      greatest(
        0,
        count(*) filter (where de.event_type = 'like') - count(*) filter (where de.event_type = 'unlike')
      )::int as like_count,
      count(*) filter (where de.event_type = 'repeat')::int as repeat_count,
      max(de.created_at) filter (where de.event_type in ('play_start', 'search_play', 'play_complete', 'repeat')) as last_played_at,
      max(de.created_at) as updated_at
    from deduped_events de
    group by de.track_id
    order by max(de.created_at) desc nulls last
    limit 300
  ),
  song_scores_json as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'user_id', v_user_id::text,
          'song_id', s.track_id,
          'saavn_id', s.track_id,
          'score', s.score,
          'play_count', s.play_count,
          'complete_count', s.complete_count,
          'skip_count', s.skip_count,
          'like_count', s.like_count,
          'repeat_count', s.repeat_count,
          'last_played_at', s.last_played_at,
          'updated_at', s.updated_at,
          'song', jsonb_build_object(
            'id', s.track_id,
            'saavn_id', s.track_id,
            'title', m.song_title,
            'name', m.song_title,
            'primary_artists', m.song_artists,
            'artist', m.song_artists,
            'album', m.song_album,
            'language', m.song_language,
            'year', m.song_year,
            'duration_seconds', m.song_duration_seconds,
            'duration', coalesce(m.song_duration_seconds, 0),
            'image_url', m.song_image_url,
            'img', m.song_image_url,
            'play_url', m.song_play_url,
            'url', m.song_play_url
          )
        )
        order by s.updated_at desc nulls last
      ),
      '[]'::jsonb
    ) as items
    from song_scores_agg s
    join latest_song_meta m on m.track_id = s.track_id
  ),

  -- 10. Compact recent events within p_recent_hours.
  recent_events_json as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', de.event_id,
          'user_id', v_user_id::text,
          'event_type', de.event_type,
          'created_at', de.created_at,
          'song', jsonb_build_object(
            'id', de.track_id,
            'saavn_id', de.track_id,
            'title', de.song_title,
            'name', de.song_title,
            'primary_artists', de.song_artists,
            'artist', de.song_artists,
            'album', de.song_album,
            'language', de.song_language,
            'year', de.song_year,
            'duration_seconds', de.song_duration_seconds,
            'duration', coalesce(de.song_duration_seconds, 0)
          )
        )
        order by de.created_at asc
      ),
      '[]'::jsonb
    ) as items
    from deduped_events de
    where de.created_at >= v_recent_cutoff
  )
  select jsonb_build_object(
    'profile', jsonb_build_object(
      'user_id', v_user_id::text,
      'language_scores_json', coalesce((select jsonb_object_agg(k, v) from lang_scores), '{}'::jsonb),
      'artist_scores_json', coalesce((select jsonb_object_agg(k, v) from artist_scores), '{}'::jsonb),
      'album_scores_json', coalesce((select jsonb_object_agg(k, v) from album_scores), '{}'::jsonb),
      'decade_scores_json', coalesce((select jsonb_object_agg(k, v) from decade_scores), '{}'::jsonb),
      'mood_scores_json', coalesce((select jsonb_object_agg(k, v) from mood_scores), '{}'::jsonb),
      'updated_at', v_now
    ),
    'userSongScores', (select items from song_scores_json),
    'recentEvents', (select items from recent_events_json),
    'playlists', (select items from playlists_summary_json)
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.get_user_taste_snapshot(int, int, int, int) from public;
grant execute on function public.get_user_taste_snapshot(int, int, int, int) to authenticated;
