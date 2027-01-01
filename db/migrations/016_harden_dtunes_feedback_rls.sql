-- Harden public.dtunes_feedback Row Level Security and enforce column bounds.
-- 1. Replaces the permissive "Anyone can submit feedback" anon policy (with check (true))
--    with a strict anon INSERT policy requiring user_id IS NULL and a bounded message.
-- 2. Scopes "Users manage own dtunes_feedback rows" explicitly to role authenticated.
-- 3. Revokes UPDATE and DELETE on public.dtunes_feedback from anon.
-- 4. Adds table-level CHECK constraints bounding name, email, category, rating,
--    message, user_agent, and app_version (added NOT VALID then validated safely).
--
-- Safe to re-run in the Supabase SQL editor.

alter table public.dtunes_feedback enable row level security;

-- Drop legacy permissive anonymous insert policy and recreate with strict bounds.
drop policy if exists "Anyone can submit feedback" on public.dtunes_feedback;
drop policy if exists "Anonymous users can submit feedback" on public.dtunes_feedback;

create policy "Anonymous users can submit feedback"
  on public.dtunes_feedback
  for insert
  to anon
  with check (
    user_id is null
    and message is not null
    and char_length(trim(message)) between 1 and 2000
  );

-- Scope authenticated user policy explicitly to role authenticated.
drop policy if exists "Users manage own dtunes_feedback rows" on public.dtunes_feedback;

create policy "Users manage own dtunes_feedback rows"
  on public.dtunes_feedback
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Defense in depth: anonymous callers must never update or delete feedback rows.
revoke update, delete on table public.dtunes_feedback from anon;

-- Add table-level CHECK constraints idempotently using NOT VALID so existing
-- legacy rows do not block deployment, then validate each constraint safely.
do $$
declare
  c record;
begin
  for c in
    select *
    from (values
      ('dtunes_feedback_name_length_chk', 'name is null or char_length(name) <= 120'),
      ('dtunes_feedback_email_length_chk', 'email is null or char_length(email) <= 254'),
      ('dtunes_feedback_category_length_chk', 'category is null or char_length(category) <= 40'),
      ('dtunes_feedback_rating_range_chk', 'rating is null or rating between 1 and 5'),
      ('dtunes_feedback_message_length_chk', 'message is not null and char_length(trim(message)) between 1 and 2000'),
      ('dtunes_feedback_user_agent_length_chk', 'user_agent is null or char_length(user_agent) <= 512'),
      ('dtunes_feedback_app_version_length_chk', 'app_version is null or char_length(app_version) <= 64')
    ) as constraints(con_name, con_expr)
  loop
    if not exists (
      select 1
      from pg_constraint
      where conname = c.con_name
        and conrelid = 'public.dtunes_feedback'::regclass
    ) then
      execute format(
        'alter table public.dtunes_feedback add constraint %I check (%s) not valid',
        c.con_name,
        c.con_expr
      );
    end if;

    begin
      execute format(
        'alter table public.dtunes_feedback validate constraint %I',
        c.con_name
      );
    exception
      when check_violation then
        raise notice 'Constraint % left NOT VALID due to existing legacy rows; enforced for all new writes', c.con_name;
    end;
  end loop;
end $$;
