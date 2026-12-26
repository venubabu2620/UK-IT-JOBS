-- "Apply Now clicks" on the Team Portal dashboard: how many times each job's Apply button was pressed, per day.
-- No name, email or user id is saved.
-- Safe to run again.
create table if not exists public.apply_clicks (
  day date not null,
  job_id text not null,
  job_title text,
  company text,
  location text,
  clicks integer not null default 1,
  primary key (day, job_id)
);

-- Nobody can read or change the table directly, only through the two functions below.
alter table public.apply_clicks enable row level security;
revoke all on public.apply_clicks from public, anon, authenticated;

-- The website calls this when a signed-in person presses Apply. The job's details come from the jobs table.
create or replace function public.count_apply_click(p_job_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Please sign in first';
  end if;
  insert into public.apply_clicks as c (day, job_id, job_title, company, location)
  select (now() at time zone 'Europe/London')::date, j.id::text, j.title, j.company, j.location
  from public.jobs j
  where j.id::text = p_job_id
  on conflict (day, job_id) do update set clicks = c.clicks + 1;
end $$;
revoke all on function public.count_apply_click(text) from public, anon;
grant execute on function public.count_apply_click(text) to authenticated;

-- The numbers for the dashboard. Only for team members who can use Job Management.
create or replace function public.apply_click_summary()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'Europe/London')::date;
begin
  if not exists (
    select 1 from public.admin_users
    where user_id = auth.uid()
      and (role = 'super_admin'
           or (permissions is null and role in ('admin', 'editor'))
           or 'jobs' = any(permissions))
  ) then
    raise exception 'Not allowed';
  end if;
  -- For each filter: the total and the 10 most clicked jobs.
  return (
    select json_object_agg(p.name, json_build_object(
      'total', (select coalesce(sum(clicks), 0) from public.apply_clicks where day > today - p.days),
      'top', (
        select coalesce(json_agg(t), '[]'::json) from (
          select max(job_title) as title, max(company) as company, max(location) as location, sum(clicks) as clicks
          from public.apply_clicks
          where day > today - p.days
          group by job_id
          order by sum(clicks) desc, max(day) desc, max(job_title)
          limit 10
        ) t
      )
    ))
    from (values ('today', 1), ('week', 7), ('month', 30)) as p(name, days)
  );
end $$;
revoke all on function public.apply_click_summary() from public, anon;
grant execute on function public.apply_click_summary() to authenticated;
