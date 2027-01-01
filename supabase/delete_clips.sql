-- People may delete their own clips ("Delete clip" in the edit window on the profile page).
-- The video file itself is removed by the Worker (DELETE /media/<path>), also only for its owner.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

revoke delete on public.videos from anon;
grant delete on public.videos to authenticated;

drop policy if exists "people delete their own clips" on public.videos;
create policy "people delete their own clips" on public.videos
  for delete to authenticated
  using (user_id = auth.uid());

notify pgrst, 'reload schema';

-- Shows every rule about deleting clips: there should be only the one above.
select policyname, roles, cmd, qual from pg_policies
where schemaname = 'public' and tablename = 'videos' and cmd in ('DELETE', 'ALL');
