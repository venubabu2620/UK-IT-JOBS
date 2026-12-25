-- Marks jobs added in the Team Portal (Add job form or CSV import), so the job
-- update (sync.py) does not delete them. Run before merging the matching code.
alter table public.jobs
  add column if not exists added_by_team boolean not null default false;

notify pgrst, 'reload schema';
