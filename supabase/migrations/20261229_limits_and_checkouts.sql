-- Fair limits per person, and one open payment page per product.
-- Safe to run more than once.

-- 1. How often someone did something lately. It holds a number only, not which jobs.
create table if not exists public.usage_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  started_at timestamp with time zone default now() not null,
  used integer default 1 not null,
  primary key (user_id, action)
);
alter table public.usage_limits enable row level security;
revoke all on public.usage_limits from public, anon, authenticated;

-- Counts one more. Says false when this person is over the limit for this period.
create or replace function public.within_limit(p_action text, p_most integer, p_period interval)
returns boolean
language sql
volatile
security definer
set search_path to ''
as $function$
  insert into public.usage_limits as u (user_id, action) values (auth.uid(), p_action)
  on conflict (user_id, action) do update set
    used = case when u.started_at < now() - p_period then 1 else least(u.used + 1, p_most + 1) end,
    started_at = case when u.started_at < now() - p_period then now() else u.started_at end
  returning used <= p_most;
$function$;
revoke all on function public.within_limit(text, integer, interval) from public, anon, authenticated;

-- 2. Report this job: 10 an hour per person, so one person cannot use up everyone's 200.
create or replace function public.report_job(p_job_id text, p_reason text, p_note text default null::text)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Please sign in first';
  end if;
  if p_reason is null or p_reason not in ('The job is closed', 'The link does not work',
      'The company does not sponsor visas', 'It is not a tech job', 'Something else') then
    raise exception 'Unknown reason';
  end if;
  if not public.within_limit('report', 10, interval '1 hour')
     or (select count(*) from public.job_reports where job_id = p_job_id and done_at is null) >= 10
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
end $function$;

-- 3. Apply Now presses: 60 a day per person are counted. More still open the advert.
create or replace function public.count_apply_click(p_job_id text)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Please sign in first';
  end if;
  if not public.within_limit('apply', 60, interval '1 day') then
    return;
  end if;
  insert into public.apply_clicks as c (day, job_id, job_title, company, location)
  select (now() at time zone 'Europe/London')::date, j.id::text, j.title, j.company, j.location
  from public.jobs j
  where j.id::text = p_job_id
  on conflict (day, job_id) do update set clicks = c.clicks + 1;
end $function$;

-- 4. Saved jobs: 500 per person.
create or replace function public.saved_jobs_limit()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  -- One at a time per person, so many at once cannot slip past the count.
  perform pg_advisory_xact_lock(hashtextextended('saved_jobs ' || new.user_id::text, 0));
  if (select count(*) from public.saved_jobs where user_id = new.user_id) >= 500
     and not exists (select 1 from public.saved_jobs where user_id = new.user_id and job_key = new.job_key) then
    raise exception 'saved jobs limit';
  end if;
  return new;
end;
$function$;
revoke all on function public.saved_jobs_limit() from public, anon, authenticated;

drop trigger if exists saved_jobs_limit on public.saved_jobs;
create trigger saved_jobs_limit before insert on public.saved_jobs
  for each row execute function public.saved_jobs_limit();

-- 5. The payment page someone opened last, so pressing Pay again gives the same page.
-- Only the dodo-checkout and dodo-webhook functions use it. item: cv_pro or a template id.
create table if not exists public.open_checkouts (
  user_id uuid not null references auth.users(id) on delete cascade,
  item text not null,
  session_id text not null,
  url text not null,
  created_at timestamp with time zone default now() not null,
  primary key (user_id, item)
);
alter table public.open_checkouts enable row level security;
revoke all on public.open_checkouts from public, anon, authenticated;
grant select, insert, update, delete on public.open_checkouts to service_role;
