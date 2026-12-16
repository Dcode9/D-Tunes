-- Drop the redundant (user_id, played_at desc) index on public.dtunes_history.
-- dtunes_history_user_played_cover_idx already indexes (user_id, played_at desc)
-- and INCLUDEs (track_id, duration_ms, context, client, client_event_id), so it
-- serves all lookups previously served by dtunes_history_user_played_idx while
-- enabling index-only scans for slim PostgREST taste projections.
--
-- Safe to re-run in the Supabase SQL editor.
-- Row Level Security policies are unchanged.

drop index if exists public.dtunes_history_user_played_idx;
