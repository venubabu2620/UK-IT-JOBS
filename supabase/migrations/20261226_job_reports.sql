-- "Report this job": reports are kept here for the Team Portal's "Reported jobs" page.
-- No name, email or user id is saved with a report.
-- Safe to run again.
create table if not exists public.job_reports (
  id bigint generated always as identity primary key,
  job_id text not null,
  job_title text,
  company text,
  apply_url text,
  reason text not null,
  note text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists job_reports_open_idx on public.job_reports (created_at desc) where done_at is null;

-- Team members who can use Job Management.
create or replace function public.can_see_job_reports()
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
           or (permissions is null and role in ('admin', 'editor'))
           or 'jobs' = any(permissions))
  );
$$;
revoke all on function public.can_see_job_reports() from public, anon;
grant execute on function public.can_see_job_reports() to authenticated;

-- The team can read reports and mark them done. Nobody can add or change one directly.
alter table public.job_reports enable row level security;
revoke all on public.job_reports from public, anon, authenticated;
grant select on public.job_reports to authenticated;
grant update (done_at) on public.job_reports to authenticated;

drop policy if exists "Team: read reports" on public.job_reports;
create policy "Team: read reports" on public.job_reports
  for select to authenticated using ((select public.can_see_job_reports()));

drop policy if exists "Team: mark reports done" on public.job_reports;
create policy "Team: mark reports done" on public.job_reports
  for update to authenticated
  using ((select public.can_see_job_reports()))
  with check ((select public.can_see_job_reports()));

-- The website sends a report through this. The job's details come from the jobs table, not the visitor.
create or replace function public.report_job(p_job_id text, p_reason text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Please sign in first';
  end if;
  if p_reason is null or p_reason not in ('The job is closed', 'The link does not work',
      'The company does not sponsor visas', 'It is not a tech job', 'Something else') then
    raise exception 'Unknown reason';
  end if;
  -- Stops one person or a script from filling the list.
  if (select count(*) from public.job_reports where job_id = p_job_id and done_at is null) >= 10
     or (select count(*) from public.job_reports where created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Too many reports';
  end if;

  insert into public.job_reports (job_id, job_title, company, apply_url, reason, note)
  select j.id::text, j.title, j.company, j.apply_url, p_reason, nullif(left(btrim(p_note), 1000), '')
  from public.jobs j
  where j.id::text = p_job_id;
  if not found then
    raise exception 'Job not found';
  end if;
end $$;
revoke all on function public.report_job(text, text, text) from public, anon;
grant execute on function public.report_job(text, text, text) to authenticated;
