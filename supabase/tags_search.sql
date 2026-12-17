-- Hashtag search by prefix: "bmw" finds #bmw, #bmwm5, #bmwx5.
-- tags_text holds the hashtags as one string with a space before each tag (" bmw bmwm5"),
-- so the app can match the start of any tag with ilike '% bmw%'.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

-- array_to_string is not marked immutable, which a generated column needs; this wrapper is.
create or replace function public.tags_to_text(tags text[]) returns text
  language sql immutable parallel safe
  as $$ select ' ' || coalesce(array_to_string(tags, ' '), '') $$;

alter table public.videos
  add column if not exists tags_text text generated always as (public.tags_to_text(tags)) stored;

-- Visitors read only listed columns (see public.sql): add the new one.
grant select (tags_text) on public.videos to anon, authenticated;

-- Make the API see the change right away.
notify pgrst, 'reload schema';
