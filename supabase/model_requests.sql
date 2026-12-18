-- Requests for missing car models, left from an empty search ("No clips with M4 F82 yet — tell us").
-- Anyone can add a request; nobody can read them through the site API: look at them in the Dashboard
-- (Table Editor → model_requests) or with SQL, e.g.:
--   select lower(model) as model, count(*), array_agg(contact) filter (where contact <> '')
--   from model_requests group by 1 order by 2 desc;
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

create table if not exists public.model_requests (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  model text not null check (char_length(btrim(model)) between 1 and 100),
  contact text not null default '' check (char_length(contact) <= 120),
  search text not null default '' check (char_length(search) <= 200),
  user_id uuid references auth.users (id) on delete set null
);

alter table public.model_requests enable row level security;

-- Insert only. No select/update/delete policies, so the contacts stay private.
drop policy if exists "anyone can request a model" on public.model_requests;
create policy "anyone can request a model" on public.model_requests
  for insert to anon, authenticated
  with check (user_id is null or user_id = auth.uid());

grant insert on public.model_requests to anon, authenticated;

notify pgrst, 'reload schema';
