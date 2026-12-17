-- Lets website visitors read PUBLISHED posts for the News & updates button.
-- Drafts stay hidden. Admin create/edit/delete rules are not changed.
-- Paste into Supabase -> SQL Editor -> Run (safe to run again).

alter table public.posts enable row level security;

drop policy if exists "Anyone can read published posts" on public.posts;

create policy "Anyone can read published posts"
  on public.posts
  for select
  to anon, authenticated
  using (status = 'published');
