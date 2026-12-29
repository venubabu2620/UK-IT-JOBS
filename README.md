# UK IT Jobs

The code for [ukitjobs.co.uk](https://ukitjobs.co.uk): UK tech jobs from companies that hold a Home Office visa sponsor licence.

## How it works

1. Every hour, `sync.py` reads new jobs from Adzuna and keeps only UK tech jobs from licensed sponsors. It saves them in the Supabase database, then writes one page per job in `job/` and the list `sitemap-jobs.xml`.
2. GitHub Pages serves this folder as the website. There is no build step: what is on `main` is live a minute or two later.
3. The pages read jobs from Supabase in the visitor's browser. Sign-in is with Google, through Supabase.

## What is where

| File or folder | What it is |
| --- | --- |
| `index.html`, `home.css`, `home.js` | Jobs page and sign-in page |
| `admin.html`, `admin.css`, `admin.js` | Team Portal |
| `ai-cv-studio.html`, `cv-templates.html` | The two CV pages |
| `offline.js` | Finds out who is signed in; shows "No internet connection" instead of the sign-in page |
| `consent.js` | Cookie box; loads Google Analytics and Clarity only after Accept |
| `info-dark.css` | Dark mode for the information and job pages |
| `requirements.txt` | The exact versions of the Python tools `sync.py` uses. Change them in a pull request, so the tests run first |
| `sync.py` | Hourly job update, sponsor and tech rules, job pages, alert emails |
| `job/`, `sitemap-jobs.xml` | Written by `sync.py`. Do not edit by hand |
| `supabase/functions/` | Server code: AI CV check, payments (Dodo), template download, Users list, email unsubscribe |
| `supabase/schema.sql` | The whole database setup in one file, to rebuild from (no data) |
| `supabase/migrations/` | Each database change since December 2026 |
| `docs/dodo-setup.md` | How payments were set up |
| `tests/` | Automatic tests with made-up data. How to run them is at the top of each file |
| `.github/workflows/` | The hourly update, and the tests that run on every pull request |

## Changing something

1. Make a branch, change the files and open a pull request. Nothing is live until it is merged into `main`.
2. **After changing `home.js`, `home.css`, `offline.js`, `admin.js` or `admin.css`**, raise the number after `?v=` in the page that loads it. Otherwise returning visitors can keep the old file for a few minutes.
3. Never put text from a job advert inside an `onclick`. Use `escapeHtml()` for text on the page, and find the job by its id.
4. Changes in `supabase/` do **not** go live by merging. Paste the SQL into the Supabase SQL Editor, or the function code into Edge Functions. Keep `schema.sql` up to date with it.

To see the pages on your computer, run `python -m http.server` in this folder and open <http://localhost:8000>. Google sign-in works only on the real address.

## Secrets

No secret keys belong in this repository. The keys in the pages are public ones.

- **GitHub** (Settings, Secrets, Actions): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `RESEND_API_KEY`, `ALERT_FROM_EMAIL`
- **Supabase** (Edge Functions, Secrets): `OPENAI_API_KEY`, `DODO_API_KEY`, `DODO_WEBHOOK_SECRET`, `DODO_PRODUCT_CV_PRO`, `DODO_PRODUCT_TEMPLATE`, `SITE_URL`

## If the hourly update stops

Supabase starts it at 23 minutes past each hour, and GitHub's own timer is the backup. Look under **Actions**, "Hourly UK IT Jobs Sync", for the error. You can also start it by hand there with **Run workflow**. If the Home Office list cannot be loaded, the update stops and changes nothing.
