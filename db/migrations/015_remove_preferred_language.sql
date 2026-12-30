-- Remove the deprecated Preferred Language feature schema:
--   - public.dtunes_user_preferences table (including realtime publication membership)
--   - public.dtunes_daily_mixes.language column
-- Safe to re-run in the Supabase SQL editor.

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'dtunes_user_preferences'
    ) then
    execute 'alter publication supabase_realtime drop table public.dtunes_user_preferences';
  end if;
end $$;

drop table if exists public.dtunes_user_preferences;

alter table if exists public.dtunes_daily_mixes drop column if exists language;
