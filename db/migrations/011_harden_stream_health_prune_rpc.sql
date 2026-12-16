-- Harden public.prune_dtunes_stream_health_events by pinning search_path
-- and restricting EXECUTE privileges to service_role (and database owners).
--
-- Safe to re-run in the Supabase SQL editor.

alter function public.prune_dtunes_stream_health_events(integer)
  set search_path = public, pg_temp;

revoke all on function public.prune_dtunes_stream_health_events(integer) from public, anon, authenticated;
grant execute on function public.prune_dtunes_stream_health_events(integer) to service_role;
