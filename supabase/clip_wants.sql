-- "I want this clip too" votes from an empty search, with a public counter.
-- One vote per browser per search. "m4 f82", "#M4F82" and "м4 ф82" count as the same search.
-- The table is closed to the site API: visitors only get the number, through the two functions below.
-- What people want most:
--   select key, min(search) as example, count(*) from clip_wants group by key order by 3 desc;
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

create table if not exists public.clip_wants (
  key text not null check (char_length(key) between 1 and 100),
  voter uuid not null, -- random id kept in the browser, not an account
  search text not null default '' check (char_length(search) <= 200),
  created_at timestamptz not null default now(),
  primary key (key, voter)
);

alter table public.clip_wants enable row level security;
revoke all on public.clip_wants from anon, authenticated;

-- "БМВ М4 Ф82" → "bmwm4f82"
create or replace function public.clip_want_key(search text) returns text
  language sql immutable
  as $$
    select left(regexp_replace(
      translate(
        replace(lower(left(coalesce(search, ''), 200)), 'бмв', 'bmw'),
        'абвгдеёзийклмнопрстуфхцыэ',
        'abvgdeeziyklmnoprstufxcye'
      ), '[^[:alnum:]]+', '', 'g'), 100)
  $$;

create or replace function public.clip_wants_count(search text) returns integer
  language sql stable security definer set search_path = ''
  as $$ select count(*)::integer from public.clip_wants w where w.key = public.clip_want_key($1) $$;

-- Adds the vote (a repeated one changes nothing) and returns the new number.
create or replace function public.want_clip(search text, voter uuid) returns integer
  language plpgsql security definer set search_path = ''
  as $$
  begin
    if public.clip_want_key($1) = '' or $2 is null then
      return 0;
    end if;
    insert into public.clip_wants (key, voter, search)
      values (public.clip_want_key($1), $2, left(btrim($1), 200))
      on conflict do nothing;
    return public.clip_wants_count($1);
  end
  $$;

revoke execute on function public.clip_wants_count(text), public.want_clip(text, uuid) from public;
grant execute on function public.clip_wants_count(text), public.want_clip(text, uuid) to anon, authenticated;

notify pgrst, 'reload schema';
