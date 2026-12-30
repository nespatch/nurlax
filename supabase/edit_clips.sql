-- People may change the title and hashtags of their own clips (the "Edit" button on the profile page).
-- Nothing else can be changed: not the file, the owner or the date.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

revoke update on public.videos from anon, authenticated;
grant update (title, tags) on public.videos to authenticated;

drop policy if exists "people edit their own clips" on public.videos;
create policy "people edit their own clips" on public.videos
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and char_length(title) <= 120 and cardinality(tags) <= 15);

notify pgrst, 'reload schema';

-- Shows everything in the database that changes clips by itself (normally nothing).
select tgname as trigger, pg_get_triggerdef(oid) as what_it_does
from pg_trigger where tgrelid = 'public.videos'::regclass and not tgisinternal;
