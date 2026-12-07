-- Watch page for shared links (/?v=<path>): title and author of one clip, readable without signing in.
-- The videos table itself stays closed to signed-out visitors; this reveals only the clip whose path is in the link.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

create or replace function public.clip_by_path(clip_path text)
returns table (title text, nickname text)
language sql
stable
security definer
set search_path = public
as $$
  select v.title, p.nickname
  from public.videos v
  left join public.profiles p on p.id = v.user_id
  where v.path = clip_path
  limit 1;
$$;

revoke all on function public.clip_by_path(text) from public;
grant execute on function public.clip_by_path(text) to anon, authenticated;

-- Make the API see the new function right away.
notify pgrst, 'reload schema';
