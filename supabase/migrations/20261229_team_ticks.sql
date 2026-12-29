-- Paste into Supabase -> SQL Editor -> Run (safe to run again).
-- The "Edit access" ticks in Team Management are now checked by the database too, for
-- jobs, news and employers. Before, they only hid the buttons in the Team Portal.

-- Does the signed-in person have this tick? Super Admins always do. With no ticks of
-- their own, people get the normal access of their role (same list as ROLE_DEFAULTS in admin.js).
create or replace function public.admin_can(p_access text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users
    where user_id = auth.uid()
      and (role = 'super_admin'
           or (permissions is null and role = 'admin')
           or (permissions is null and role = 'editor'
               and p_access in ('jobs', 'employers', 'posts', 'analytics', 'activity'))
           or p_access = any(permissions))
  );
$$;
revoke all on function public.admin_can(text) from public, anon;
grant execute on function public.admin_can(text) to authenticated;

-- All or nothing: the old rules are never gone without the new ones in place.
begin;

-- Jobs. Add: Job Management, or Settings (the CSV import). Delete: Delete jobs, or Clean-up.
drop policy if exists "Admins and editors can insert jobs" on public.jobs;
drop policy if exists "Team: add jobs" on public.jobs;
create policy "Team: add jobs" on public.jobs for insert to authenticated
  with check ((select public.admin_can('jobs')) or (select public.admin_can('settings')));

drop policy if exists "Admins and editors can update jobs" on public.jobs;
drop policy if exists "Team: edit jobs" on public.jobs;
create policy "Team: edit jobs" on public.jobs for update to authenticated
  using ((select public.admin_can('jobs'))) with check ((select public.admin_can('jobs')));

drop policy if exists "Only admins can delete jobs" on public.jobs;
drop policy if exists "Team: delete jobs" on public.jobs;
create policy "Team: delete jobs" on public.jobs for delete to authenticated
  using ((select public.admin_can('delete_jobs')) or (select public.admin_can('automation')));

-- News. The whole team can read drafts; only the News tick can change anything.
drop policy if exists "Admins can manage posts" on public.posts;
drop policy if exists "Team: read news" on public.posts;
create policy "Team: read news" on public.posts for select to authenticated
  using ((select public.current_admin_role()) is not null);
drop policy if exists "Team: change news" on public.posts;
create policy "Team: change news" on public.posts for all to authenticated
  using ((select public.admin_can('posts'))) with check ((select public.admin_can('posts')));

-- Employers: the same.
drop policy if exists "Admins can manage employers" on public.employers;
drop policy if exists "Team: read employers" on public.employers;
create policy "Team: read employers" on public.employers for select to authenticated
  using ((select public.current_admin_role()) is not null);
drop policy if exists "Team: change employers" on public.employers;
create policy "Team: change employers" on public.employers for all to authenticated
  using ((select public.admin_can('employers'))) with check ((select public.admin_can('employers')));

commit;
