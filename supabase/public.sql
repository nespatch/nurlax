-- Open the clip library to signed-out visitors (read only).
-- Visitors may read only the columns the grid needs; embeddings stay closed (search results include the transcript).
-- Search goes through match_videos, which now runs with its owner's rights, so visitors can use it too.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

-- 1. Signed-out visitors (role anon) can list clips, but only these columns.
revoke select on public.videos from anon;
grant select (title, path, user_id, tags, created_at) on public.videos to anon;

drop policy if exists "videos are readable by visitors" on public.videos;
create policy "videos are readable by visitors" on public.videos
  for select to anon using (true);

-- 2. Search for everyone. security definer: the function reads the embeddings itself,
--    the caller only gets its result columns.
alter function public.match_videos(extensions.vector, text, float, int) security definer;
grant execute on function public.match_videos(extensions.vector, text, float, int) to anon, authenticated;

-- Make the API see the change right away.
notify pgrst, 'reload schema';
