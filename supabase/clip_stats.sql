-- Views and downloads of clips, shown on the author page (/?u=<user id>).
-- A view = sound turned on or the clip's own page opened (silent autoplay in the grid does not count).
-- Each browser counts once a day per clip; the author's own views and downloads do not count.
-- Counting starts when this is run: earlier numbers exist only in PostHog.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

create table if not exists public.clip_stats (
  path text primary key,
  views integer not null default 0,
  downloads integer not null default 0
);

-- Who was already counted today. Closed to the site API.
create table if not exists public.clip_hits (
  path text not null,
  kind text not null check (kind in ('view', 'download')),
  visitor uuid not null, -- random id kept in the browser, not an account
  day date not null default current_date,
  primary key (path, kind, visitor, day)
);

alter table public.clip_stats enable row level security;
alter table public.clip_hits enable row level security;
revoke all on public.clip_stats, public.clip_hits from anon, authenticated;
grant select on public.clip_stats to anon, authenticated;

drop policy if exists "clip stats are readable by everyone" on public.clip_stats;
create policy "clip stats are readable by everyone" on public.clip_stats
  for select using (true);

create or replace function public.count_clip(clip_path text, hit text, visitor_id uuid) returns void
  language plpgsql security definer set search_path = ''
  as $$
  declare
    owner uuid;
  begin
    if hit is null or hit not in ('view', 'download') or visitor_id is null then return; end if;
    select v.user_id into owner from public.videos v where v.path = clip_path limit 1;
    if not found or owner = auth.uid() then return; end if;
    insert into public.clip_hits (path, kind, visitor) values (clip_path, hit, visitor_id)
      on conflict do nothing;
    if not found then return; end if; -- already counted today
    insert into public.clip_stats as s (path, views, downloads)
      values (clip_path, (hit = 'view')::integer, (hit = 'download')::integer)
      on conflict (path) do update
        set views = s.views + excluded.views, downloads = s.downloads + excluded.downloads;
  end
  $$;

-- Totals over all clips of one author.
create or replace function public.author_stats(author uuid)
returns table (views bigint, downloads bigint)
  language sql stable security definer set search_path = ''
  as $$
    select coalesce(sum(s.views), 0)::bigint, coalesce(sum(s.downloads), 0)::bigint
    from public.clip_stats s
    where exists (select 1 from public.videos v where v.path = s.path and v.user_id = author)
  $$;

revoke execute on function public.count_clip(text, text, uuid), public.author_stats(uuid) from public;
grant execute on function public.count_clip(text, text, uuid), public.author_stats(uuid) to anon, authenticated;

notify pgrst, 'reload schema';
