import csv
import html
import io
import json
import os
import re
import shutil
import time
from datetime import datetime, timedelta, timezone
import requests
import resend
from supabase import create_client

import job_lists

SUPABASE_URL = os.environ.get("SUPABASE_URL", "https://mjmbpjulosdywzperdhe.supabase.co")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
ADZUNA_ID = os.environ.get("ADZUNA_APP_ID")
ADZUNA_KEY = os.environ.get("ADZUNA_APP_KEY")
RESEND_API_KEY = os.environ.get("RESEND_API_KEY")
ALERT_FROM_EMAIL = os.environ.get("ALERT_FROM_EMAIL")

if not SUPABASE_KEY or not ADZUNA_ID or not ADZUNA_KEY:
    raise ValueError("Missing environment variables.")

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

IT_KEYWORDS = [
    "developer",
    "software engineer",
    "data engineer",
    "devops",
    "cloud architect",
    "cyber security",
    "it support",
    "qa engineer",
    "solution architect",
    "full stack",
    "qa tester",
    "network engineer",
    "business analyst",
    "project manager",
    "product manager",
    "sap consultant",
    "graduate developer",
    "graduate",
    "junior",
    "trainee",
    "entry level"
]

KEYWORDS_PER_RUN = 10
CATCH_UP_PAGES = 8


def keywords_for_this_hour():
    """Same number of Adzuna calls each run (10), rotating through all keywords."""
    # The page changes every hour (see adzuna_page_for_this_hour), so the start moves every 2 hours.
    # Then each keyword gets its newest page about equally often: 5 or 6 times a day.
    hour = datetime.now(timezone.utc).hour
    start = (hour // 2 * KEYWORDS_PER_RUN) % len(IT_KEYWORDS)
    return [IT_KEYWORDS[(start + i) % len(IT_KEYWORDS)] for i in range(KEYWORDS_PER_RUN)]

def clean_expired_jobs(days=30):
    """Deletes job listings older than the specified number of days to keep database fresh."""
    try:
        cutoff_date = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
        print(f"Cleaning jobs older than {days} days (before {cutoff_date})...")
        res = supabase.table("jobs").delete().lt("created_at", cutoff_date).execute()
        print("Database cleanup completed successfully.")
    except Exception as e:
        print(f"Cleanup notice/skipped: {e}")

def send_job_alerts(new_ids):
    """Email the jobs added in this run to the people whose alert they match."""
    if not new_ids:
        print("Job alerts skipped: no new jobs in this run.")
        return
    if not RESEND_API_KEY or not ALERT_FROM_EMAIL:
        print("Job alerts skipped: Resend configuration is missing.")
        return

    resend.api_key = RESEND_API_KEY

    try:
        alerts_response = (
            supabase
            .table("job_alerts")
            .select("*")
            .eq("active", True)
            .execute()
        )

        alerts = alerts_response.data or []

        if not alerts:
            print("No active job alerts found.")
            return

        jobs_response = (
            supabase
            .table("jobs")
            .select("*")
            .in_("id", new_ids[:200])
            .order("created_at", desc=True)
            .execute()
        )

        jobs = jobs_response.data or []

        for alert in alerts:
            email = alert.get("email")
            keywords = (alert.get("keywords") or "").lower()
            location = (alert.get("location") or "").lower()
            remote_only = alert.get("remote_only", False)

            if not email or not keywords:
                continue

            keyword_list = [
                keyword.strip()
                for keyword in keywords.split(",")
                if keyword.strip()
            ]

            matching_jobs = []

            for job in jobs:
                searchable_text = " ".join([
                    job.get("title") or "",
                    job.get("company") or "",
                    job.get("location") or "",
                    job.get("job_description") or ""
                ]).lower()

                if not any(keyword in searchable_text for keyword in keyword_list):
                    continue

                if location and location not in searchable_text:
                    continue

                if remote_only:
                    if "remote" not in searchable_text:
                        continue

                matching_jobs.append(job)

            if not matching_jobs:
                continue

            # Limit each email to the 10 most recent matches.
            matching_jobs = matching_jobs[:10]

            job_rows = ""

            for job in matching_jobs:
                # Advert text comes from outside, so it must never become part of the email's code.
                title = html.escape(job.get("title") or "IT Job")
                company = html.escape(job.get("company") or "Company")
                job_location = html.escape(job.get("location") or "United Kingdom")
                apply_url = html.escape(job.get("apply_url") or "#")

                job_rows += f"""
                <li style="margin-bottom: 18px;">
                    <strong>{title}</strong><br>
                    {company}<br>
                    {job_location}<br>
                    <a href="{apply_url}">View and apply</a>
                </li>
                """


            unsubscribe_url = (
                "https://mjmbpjulosdywzperdhe.supabase.co"
                "/functions/v1/unsubscribe-alert"
                f"?token={alert.get('unsubscribe_token', '')}"
            )

            message = f"""
            <html>
            <body style="font-family: Arial, sans-serif; color: #0f172a;">
                <h2>New UK IT Jobs matching your alert</h2>

                <p>
                    We found <strong>{len(matching_jobs)}</strong>
                    job(s) matching your alert.
                </p>

                <ul>
                    {job_rows}
                </ul>

                <p>
                    You're receiving this email because you created
                    a job alert on UK IT Jobs.
                </p>

                <hr style="border:0;border-top:1px solid #e2e8f0;margin:24px 0;">

                <p style="font-size:12px;color:#64748b;">
                    Don't want these emails anymore?
                    <a href="{unsubscribe_url}"
                       style="color:#059669;">
                        Unsubscribe from this job alert
                    </a>
                </p>
            </body>
            </html>
            """


            try:
                resend.Emails.send({
                    "from": ALERT_FROM_EMAIL,
                    "to": [email],
                    "subject": "New UK IT jobs matching your alert",
                    "html": message,
                })

                print(
                    f"Alert email sent "
                    f"({len(matching_jobs)} matching jobs)."
                )

                # Record when this alert was notified.
                if alert.get("id"):
                    supabase.table("job_alerts").update({
                        "last_notified_at": datetime.now(timezone.utc).isoformat()
                    }).eq("id", alert["id"]).execute()

            except Exception as e:
                print(f"Failed to send one alert: {type(e).__name__}")

    except Exception as e:
        print(f"Job alert processing failed: {e}")

MAX_PAY = 2_000_000  # above this it is not someone's pay, and the database column has a limit
# Money in an advert that is not the pay: "£15,000 training budget", "£5k sign-on bonus", "£2m funding".
NOT_PAY_AFTER = re.compile(
    r"\s*(?:(?!(?:plus|and|with|per|pa|doe|basic|base|depending|dependent)\b)[\w'/-]+\s+){0,3}?"
    r"(?:budget|bonus|allowance|funding|funded|revenue|turnover|investment|contributions?|vouchers?|grants?|referral"
    r"|relocation\s+(?:package|support|assistance)|relocation(?=\s*(?:[.,;)]|$)))", re.IGNORECASE)
NOT_PAY_BEFORE = re.compile(
    r"\b(?:(?:budgets?|allowance|funding|revenue|turnover|investment)"
    r"|(?:bonus(?:es)?|relocation(?:\s+package)?|contracts?|projects?)(?:\s*:|\s+(?:of|worth|up|valued)\b))"
    r"(?:\s+(?:of|worth|up|over|to|is|at|circa|around|valued))*[\s:(]*$", re.IGNORECASE)
AMOUNT = r"£\s*(\d+(?:\.\d+)?)(\s*k(?:pa)?\b)?"


def extract_salary(description):
    """The pay in an advert as (lowest, highest), or None where it does not say."""
    if not description:
        return None, None

    text = re.sub(r"(?<=\d),(?=\d)", "", description)
    if "competitive" in text.lower() and not re.search(r"£\s*\d", text):
        return None, None

    # "£50k - £60k", "£50,000 to £60,000", "£50-60k" (both are thousands), "up to £65k", "£50,000", "Salary: 50000"
    patterns = (
        ("range", AMOUNT + r"\s*(?:-|–|—|to)\s*£?\s*(\d+(?:\.\d+)?)(\s*k(?:pa)?\b)?"),
        ("up to", r"\bup\s+to\s+" + AMOUNT),
        ("one", AMOUNT),
        ("one", r"\b(?:circa|salary|pay|package)\s*:?\s*(\d{4,6}|\d{2,3}(?=\s*k(?:pa)?\b))(\s*k(?:pa)?\b)?"),
    )
    for kind, pattern in patterns:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            after = text[match.end():match.end() + 60]
            if re.match(r"\s*(m|mn|million|bn|b|billion)\b", after, re.IGNORECASE):
                continue
            if NOT_PAY_AFTER.match(after) or NOT_PAY_BEFORE.search(text[max(0, match.start() - 60):match.start()]):
                continue
            low = float(match.group(1)) * (1000 if match.group(2) else 1)
            high = low
            if kind == "range":
                high = float(match.group(3)) * (1000 if match.group(4) else 1)
                if match.group(4) and not match.group(2) and low < 1000:
                    low *= 1000
            if max(low, high) > MAX_PAY or low > high:
                continue
            return (None if kind == "up to" else int(low)), int(high)

    return None, None


# ---------------------------------------------------------------------------
# One card per job
# The same job often comes back from Adzuna more than once: once as just "UK"
# and once with a real city, or once per city. We keep ONE row per
# title + company. Its location holds every real city, joined with " | "
# (the website shows the first city and "+N more").
LOCATION_SEPARATOR = " | "
GENERIC_LOCATIONS = {"uk", "united kingdom", "england", "great britain", "gb"}


def same_job_key(title, company):
    """Same job = same title + company, ignoring case, spaces, commas, dashes and words like
    Ltd or Group, so "Engineer - AI" is "Engineer, AI" and "Zenzero Solutions" is
    "Zenzero Solutions Ltd". "&" is "and". The signs in C++ and C# count."""
    words = re.sub(r"[^\w+#]+", " ", str(title or "").lower().replace("&", " and ")).split()
    return " ".join(words) + "|" + company_key(company)


def company_key(company):
    """How companies are compared: "Zenzero Solutions Ltd" is the same as "Zenzero Solutions"."""
    return normalise_company(company) or " ".join(str(company or "").split()).lower()


def load_blocked():
    """What the team blocked in the Team Portal: (single jobs, whole companies)."""
    jobs, companies = set(), set()
    start = 0
    try:
        while True:
            rows = (
                supabase.table("blocked_jobs")
                .select("title,company")
                .order("id")
                .range(start, start + 999)
                .execute()
                .data
                or []
            )
            for row in rows:
                if row.get("title") is None:
                    companies.add(company_key(row.get("company")))
                else:
                    jobs.add(same_job_key(row["title"], row.get("company")))
            if len(rows) < 1000:
                break
            start += 1000
    except Exception as e:
        # A blocked job that gets in this time is removed again by the next run.
        print(f"Could not load the blocked list, blocks may be off this run: {e}")
    return jobs, companies


def is_blocked(title, company, blocked):
    jobs, companies = blocked
    return company_key(company) in companies or same_job_key(title, company) in jobs


def split_locations(location):
    return [p.strip() for p in str(location or "").split(LOCATION_SEPARATOR.strip()) if p.strip()]


def merge_locations(*locations):
    """All real places, no repeats. "UK" is only kept when there is nothing better."""
    places, seen = [], set()
    for location in locations:
        for place in split_locations(location):
            if place.lower() not in seen:
                seen.add(place.lower())
                places.append(place)
    real = [p for p in places if p.lower() not in GENERIC_LOCATIONS]
    return LOCATION_SEPARATOR.join(real or places[:1])


def load_existing_jobs():
    """title + company -> the saved job, for every job, 1,000 rows at a time.

    A job whose title or company the team corrected is also found by its first ones
    (first_title, first_company), so it is not added again.
    """
    jobs = {}
    start = 0
    while True:
        rows = (
            supabase.table("jobs")
            .select("*")
            .order("id")
            .range(start, start + 999)
            .execute()
            .data
            or []
        )
        for row in rows:
            jobs.setdefault(same_job_key(row.get("title"), row.get("company")), row)
            if row.get("first_title"):
                jobs.setdefault(same_job_key(row["first_title"], row.get("first_company")), row)
        if len(rows) < 1000:
            break
        start += 1000
    return jobs


def parse_time(value):
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def mend_codes(text):
    """Some adverts have broken codes such as &x27; (it should be &#x27;). Gives the real character."""
    return re.sub(r"&(x[0-9a-f]{2,4}|\d{2,4});", lambda m: html.unescape(f"&#{m.group(1)};"),
                  str(text or ""), flags=re.IGNORECASE)


def readable_text(text):
    """Advert text for a job page, with every code (&x27; &pound; &rsquo; ...) as its real character."""
    return re.sub(r"&#?\w+;", lambda m: html.unescape(m.group(0)), mend_codes(text)).replace("\xa0", " ")


def posted_date(item):
    """The date the company posted the job (Adzuna "created"), never in the future."""
    posted = parse_time(item.get("created"))
    now = datetime.now(timezone.utc)
    if not posted:
        return None
    if posted.tzinfo is None:
        posted = posted.replace(tzinfo=timezone.utc)
    return min(posted, now).isoformat()


def merge_repeat_jobs():
    """Turn repeat rows of the same job into one row with all its cities."""
    groups = {}
    start = 0
    while True:
        rows = (
            supabase.table("jobs")
            .select("id,title,company,location,created_at,added_by_team")
            .order("id")
            .range(start, start + 999)
            .execute()
            .data
            or []
        )
        for row in rows:
            groups.setdefault(same_job_key(row.get("title"), row.get("company")), []).append(row)
        if len(rows) < 1000:
            break
        start += 1000

    to_delete = []
    merged = 0
    for rows in groups.values():
        if len(rows) < 2:
            continue
        # Keep the copy the team added, or else the newest (its Apply link is the freshest).
        rows.sort(key=lambda r: (bool(r.get("added_by_team")), r.get("created_at") or ""), reverse=True)
        keep = rows[0]
        location = merge_locations(*(r.get("location") for r in rows))
        if location != keep.get("location"):
            supabase.table("jobs").update({"location": location}).eq("id", keep["id"]).execute()
        to_delete.extend(r["id"] for r in rows[1:])
        merged += 1

    for i in range(0, len(to_delete), 200):
        supabase.table("jobs").delete().in_("id", to_delete[i:i + 200]).execute()

    print(f"Merged {merged} repeated jobs (removed {len(to_delete)} extra copies).")


# ---------------------------------------------------------------------------
# Static job pages (one HTML page per job, so Google can index and show
# individual jobs, not just the homepage). Rebuilt from scratch every run:
# the job/ folder always mirrors exactly the jobs currently on the site, so
# a job that is removed loses its page automatically.
# ---------------------------------------------------------------------------

JOB_PAGE_HEAD = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<!-- Cookie choice; loads the statistics only after Accept -->
<script src="/consent.js" defer></script>
<meta name="referrer" content="strict-origin-when-cross-origin"><script>if(top!==self)top.location=self.location;</script><link rel="icon" type="image/svg+xml" href="/favicon.svg"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#059669">"""

JOB_PAGE_TAIL = """<script src="https://cdn.tailwindcss.com/3.4.17"></script><style>body{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}</style><link rel="stylesheet" href="../info-dark.css"><link rel="stylesheet" href="/job-lists.css?v=1"><script>try{if(localStorage.getItem('ukit_theme')==='dark')document.documentElement.classList.add('dark')}catch(e){}</script></head><body class="min-h-screen bg-slate-50 text-slate-800"><header class="border-b border-slate-200 bg-white"><div class="mx-auto flex max-w-4xl items-center justify-between px-5 py-5"><a href="/" class="text-xl font-extrabold text-slate-900">UK <span class="text-emerald-600">IT</span> Jobs</a><a href="/" class="text-sm font-semibold text-emerald-700 hover:underline">&#8592; Back to all jobs</a></div></header><main class="mx-auto max-w-4xl px-5 py-10"><article class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
{body}
</article></main><footer class="mt-8 border-t border-slate-200 bg-white px-5 py-6 text-center text-xs text-slate-500">&copy; <span id="year">2026</span> UK IT Jobs. All rights reserved. <script>document.getElementById('year').textContent=new Date().getFullYear()</script></footer><script src="/apply.js?v=1"></script></body></html>"""


# ---------------------------------------------------------------------------
# Job type for Google ("employmentType" on the job pages)
# Only said when the advert itself says it. A wrong type is worse than none, and
# Google does not need one, so anything unclear is left out.
# ---------------------------------------------------------------------------

INTERN_TITLE = re.compile(r"\bintern(ship)?\b|\bplacement\b(?! (operations|manager|officer|coordinator|team))", re.IGNORECASE)
FIXED_TERM_TITLE = re.compile(
    r"\bfix(ed)?[- ]term\b|\bftc\b|\bsecondment\b|\bmaternity cover\b|\btemporary\b|"
    r"\b\d+[- ]months? contract\b",
    re.IGNORECASE,
)
# "Contract" as the kind of job, not as the work ("Contract Manager", "Contracts Analyst").
CONTRACT_TITLE = re.compile(
    r"\bcontractor\b|\b(inside|outside) ir35\b|[-\u2013(,|]\s*contract\s*(\)|$)|"
    r"^contract\b(?! (manage|admin|analyst|lead|officer|specialist|engineer|support))",
    re.IGNORECASE,
)
PART_TIME_TITLE = re.compile(r"\bpart[- ]time\b", re.IGNORECASE)

FULL_TIME_ADVERT = re.compile(r"\bfull[- ]time\b", re.IGNORECASE)
PART_TIME_ADVERT = re.compile(r"\bpart[- ]time\b", re.IGNORECASE)
FIXED_TERM_ADVERT = re.compile(r"\bfixed[- ]term\b(?! funding)|\bftc\b", re.IGNORECASE)
CONTRACT_ADVERT = re.compile(r"\b(inside|outside) ir35\b", re.IGNORECASE)
PERMANENT_ADVERT = re.compile(r"\bpermanent\b", re.IGNORECASE)


def employment_types(title, description=""):
    """Google's words for the job type, such as ["FULL_TIME"]. Empty when the advert does not say."""
    title, advert = str(title or ""), str(description or "")
    types = []

    if PART_TIME_TITLE.search(title):
        types.append("PART_TIME")
    elif FULL_TIME_ADVERT.search(f"{title} {advert}") and not PART_TIME_ADVERT.search(advert):
        types.append("FULL_TIME")

    if INTERN_TITLE.search(title):
        types.append("INTERN")
    elif FIXED_TERM_TITLE.search(title):
        types.append("TEMPORARY")
    elif CONTRACT_TITLE.search(title) or CONTRACT_ADVERT.search(advert):
        types.append("CONTRACTOR")
    elif FIXED_TERM_ADVERT.search(advert) and not PERMANENT_ADVERT.search(advert):
        types.append("TEMPORARY")
    return types


def _job_page_filename(job_id):
    return f"{job_id}.html"


def _schema_safe_json(data):
    """JSON for a <script> tag: no "<" at all, so the data can never start or close a tag."""
    return json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")


def generate_job_pages():
    """Write one static HTML page per live job, each with Google's JobPosting
    markup, so individual jobs can be found and indexed directly (not just
    through the homepage's JavaScript-loaded list)."""
    jobs = []
    start = 0
    while True:
        rows = (
            supabase.table("jobs")
            .select("id,title,company,location,job_description,apply_url,created_at")
            .order("id")
            .range(start, start + 999)
            .execute()
            .data
            or []
        )
        jobs.extend(rows)
        if len(rows) < 1000:
            break
        start += 1000

    job_dir = "job"
    if os.path.isdir(job_dir):
        shutil.rmtree(job_dir)
    os.makedirs(job_dir, exist_ok=True)

    sitemap_urls = []
    listed = []

    for job in jobs:
        job_id = job.get("id")
        if not job_id or not job.get("title") or not job.get("apply_url"):
            continue

        title = job["title"]
        company = job.get("company") or "Confidential"
        locations = split_locations(job.get("location") or "United Kingdom")
        description_text = readable_text(job.get("job_description"))
        apply_url = job["apply_url"]
        page_url = f"https://ukitjobs.co.uk/job/{_job_page_filename(job_id)}"

        posted_at = parse_time(job.get("created_at")) or datetime.now(timezone.utc)
        posted_iso = posted_at.strftime("%Y-%m-%d")
        valid_through_iso = (posted_at + timedelta(days=30)).strftime("%Y-%m-%d")

        page_title = f"{html.escape(title)} at {html.escape(company)} | UK IT Jobs"
        location_display = " / ".join(locations)
        description_html = "".join(
            f"<p>{html.escape(p)}</p>" for p in description_text.split("\n") if p.strip()
        ) or f"<p>{html.escape(title)} at {html.escape(company)}.</p>"
        meta_description = html.escape(
            f"{title} at {company} ({location_display}). UK visa sponsor job, from UK IT Jobs."[:160]
        )

        schema = {
            "@context": "https://schema.org/",
            "@type": "JobPosting",
            "title": title,
            "description": "".join(f"<p>{html.escape(p)}</p>" for p in description_text.split("\n") if p.strip()) or title,
            "identifier": {
                "@type": "PropertyValue",
                "name": "UK IT Jobs",
                "value": str(job_id),
            },
            "datePosted": posted_iso,
            "validThrough": f"{valid_through_iso}T00:00:00Z",
            "hiringOrganization": {
                "@type": "Organization",
                "name": company,
            },
            "jobLocation": [
                {
                    "@type": "Place",
                    "address": {
                        "@type": "PostalAddress",
                        "addressLocality": loc,
                        "addressCountry": "GB",
                    },
                }
                for loc in locations
            ],
            "directApply": False,
        }
        job_types = employment_types(title, description_text)
        if job_types:
            schema["employmentType"] = job_types

        head = (
            JOB_PAGE_HEAD
            + f"<title>{page_title}</title>"
            + f'<meta name="description" content="{meta_description}">'
            + f'<link rel="canonical" href="{page_url}">'
            + f'<meta property="og:site_name" content="UK IT Jobs">'
            + f'<meta property="og:type" content="website">'
            + f'<meta property="og:url" content="{page_url}">'
            + f'<meta property="og:title" content="{page_title}">'
            + f'<meta property="og:description" content="{meta_description}">'
            + f'<meta property="og:locale" content="en_GB">'
            + f'<meta name="twitter:card" content="summary">'
            + f'<meta name="twitter:title" content="{page_title}">'
            + f'<meta name="twitter:description" content="{meta_description}">'
            + f'<script type="application/ld+json">{_schema_safe_json(schema)}</script>'
        )

        body = f"""<p class="text-xs font-bold uppercase tracking-widest text-emerald-700">{html.escape(location_display)} &middot; Licensed visa sponsor</p>
<h1 class="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">{html.escape(title)}</h1>
<p class="mt-1 text-base font-semibold text-slate-600">{html.escape(company)}</p>
<a data-apply href="{html.escape(apply_url)}" rel="nofollow sponsored noopener" target="_blank" class="mt-6 inline-block rounded-xl bg-emerald-600 px-6 py-3 text-sm font-bold text-white hover:bg-emerald-700">Apply now &#8594;</a>
<div class="mt-8 space-y-3 text-sm leading-7 text-slate-600">{description_html}</div>
<p class="mt-8 text-xs text-slate-400">This job is listed from a company on the UK Home Office register of licensed Skilled Worker sponsors. UK IT Jobs is not the employer; you apply on the employer's or job board's own page. See <a class="font-semibold text-emerald-700 underline" href="/how-we-pick-jobs.html">how we pick jobs</a>.</p>
<h2 class="mb-3 mt-8 border-t border-slate-200 pt-6 text-base font-bold text-slate-900">More visa sponsor jobs</h2>
<nav class="lists" aria-label="Jobs by role and city">{job_lists.links()}</nav>"""

        page_html = head + JOB_PAGE_TAIL.replace("{body}", body)

        with open(os.path.join(job_dir, _job_page_filename(job_id)), "w", encoding="utf-8") as f:
            f.write(page_html)

        sitemap_urls.append((page_url, posted_at.strftime("%Y-%m-%d")))
        listed.append({"id": job_id, "title": title, "company": company, "places": locations, "posted": posted_at})

    sitemap_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "".join(
            f"<url><loc>{loc}</loc><lastmod>{lastmod}</lastmod><changefreq>daily</changefreq></url>\n"
            for loc, lastmod in sitemap_urls
        )
        + "</urlset>\n"
    )
    with open("sitemap-jobs.xml", "w", encoding="utf-8") as f:
        f.write(sitemap_xml)

    print(f"Generated {len(sitemap_urls)} static job pages.")

    # Role and city pages. A problem here must not stop the job pages above.
    if listed:
        try:
            job_lists.write_list_pages(listed)
        except Exception as e:
            print(f"Role and city pages skipped: {e}")


# ---------------------------------------------------------------------------
# Visa sponsorship filter
# Only jobs from companies on the UK Home Office register of licensed
# Skilled Worker sponsors are kept. Recruitment agencies are dropped (the real
# employer is hidden), and so are ads that say there is no sponsorship or that
# need security clearance / British nationality.
# ---------------------------------------------------------------------------

SPONSOR_REGISTER_PAGE = (
    "https://www.gov.uk/government/publications/"
    "register-of-licensed-sponsors-workers"
)

AGENCY_PATTERN = re.compile(
    r"recruit|resourc|staffing|talent|search|selection|personnel|appointments|"
    r"placements|careers|\bjobs?\b|consultan|hays|robert half|robert walters|"
    r"experis|anson mccade|sanderson|hackajob|vanrath|\bocho\b|viqu|lorien|"
    r"harvey nash|\breed\b|randstad|adecco|manpower|michael page|morson|"
    r"teksystems|matchtech|computer futures|huxley|harnham|spectrum it|"
    r"client server|mcs group|\bsalt\b|gattaca|rullion|oscar|erin associates|"
    r"cathcart|opus|searchability|frontier|morgan mckinley|investigo|pontoon|"
    r"akkodis|fruition|nigel wright|io associates|gold group|tenth revolution|"
    r"mason frank|ashdown|cbsbutler|x people|\btxp\b|square one|kennedy pearce|"
    r"newto|back to work|online learning|job board|postify|lifelancer|hireful|"
    r"digital waffle|mthree|fdm group|sparta global|office angels|blue arrow|^qa$|"
    r"^oliver james|^the huntsmith|^focus cloud|^sthree|^vallum assoc|^gazelle global|"
    r"^henderson scott|^damia group|^keystream group|^networking people|^synergize consulting|"
    r"^dcv technologies|^ecs$|^annapurna hr|^circle group|^fourier (ltd|limited)|^nigel frank|"
    r"^cast uk|^goodman masson|^ips group|^orion group uk",
    re.IGNORECASE,
)

# Real employers whose names look like an agency to the pattern above
# ("Consultancy", "Research", "Resources", "Frontier"...). They still have to be on the
# Home Office register like everyone else.
NOT_AGENCY_PATTERN = re.compile(
    r"^tata consultancy services|^frontier developments|^opus 2\b|^reed smith|"
    r"^natural resources wales|\bresearch\b",
    re.IGNORECASE,
)
# ...unless the name also has one of these words ("X Research Recruitment").
SURE_AGENCY_PATTERN = re.compile(r"recruit|staffing|talent|headhunt|executive search|resourcing", re.IGNORECASE)


# Adverts written by a recruiter, whatever the company name says.
AGENCY_ADVERT_PATTERN = re.compile(
    r"\bmy client\b|\bis an? [^.]{0,40}recruitment (organisation|agency|business|consultancy|company)\b|"
    r"\bacting as an employment (agency|business)\b|\bour client\s*:",
    re.IGNORECASE,
)


def is_agency(company):
    if NOT_AGENCY_PATTERN.search(company) and not SURE_AGENCY_PATTERN.search(company):
        return False
    return bool(AGENCY_PATTERN.search(company))


NO_SPONSOR_PATTERN = re.compile(
    r"\b(no|not|cannot|can't|unable to|without)\b[^.]{0,40}sponsor|"
    r"sponsorship (is )?not|"
    r"\b(permanent|existing|unrestricted|indefinite) right to work\b|"
    r"\b(e?sc|e?dv|nppv)\b[^.]{0,20}(clear|vetting)|security clearance|"
    r"\bsecurity check clearance|\bnv ?[12] clearance|clearance (is )?required|british (citizen|national)|uk nationals? only",
    re.IGNORECASE,
)

# Jobs only the company's own staff can take, and adverts that say outside
# applications sent through their Apply button are not accepted.
STAFF_ONLY_TITLE = re.compile(r"\b(secondment|internal mobility|internal (only|applicants?|candidates?))\b", re.IGNORECASE)
STAFF_ONLY_ADVERT = re.compile(
    r"applications (submitted|made|sent) (through|via|using) this (button|page|site)[^.]{0,20}not be accepted|"
    r"\binternal (applicants|candidates|colleagues|employees) only\b|"
    r"\bonly open to (internal|existing|current) (applicants|candidates|colleagues|employees|staff)\b",
    re.IGNORECASE,
)

# UK jobs only. We already ask Adzuna for UK jobs, but it sometimes puts a
# foreign job in a UK place with the same name (New York USA -> the village of
# New York in Lincolnshire, Barcelona in Spain -> Barcelona in Cornwall). Skip those, and adverts that say the job is based abroad.
LOOKALIKE_PLACES = re.compile(r"^\s*(new york|barcelona)\b", re.IGNORECASE)
BASED_ABROAD_PATTERN = re.compile(
    r"\b(based|located|working|relocat\w*)\s+(remotely\s+)?(in|to|from)\s+(the\s+)?"
    r"(usa|us|u\.s\.?|united states|america|canada|india|germany|france|netherlands|poland|"
    r"spain|portugal|romania|republic of ireland|singapore|australia|uae|dubai)\b|"
    r"\b(us|u\.s\.)[- ]based\b",
    re.IGNORECASE,
)


# Keywordise is an advert site that lists jobs from the USA, Canada and elsewhere as "UK".
# Its adverts end "Full job description and one-click apply on Keywordise.", often cut off.
KEYWORDISE_PATTERN = re.compile(r"Full job description and one-click|\bKeywordise\b", re.IGNORECASE)


def is_uk_job(location, description=""):
    if LOOKALIKE_PLACES.search(location or ""):
        return False
    if KEYWORDISE_PATTERN.search(description or ""):
        places = split_locations(location)
        if all(place.lower() in GENERIC_LOCATIONS for place in places):
            return False  # no town given, so it is probably not in the UK
    return not BASED_ABROAD_PATTERN.search(description or "")


# ---------------------------------------------------------------------------
# Tech jobs only
# Adzuna files some other work under "IT" (nannies, surveyors, sales...), so we
# read the job title ourselves. To let a job in, add its word to TECH_TITLE. To
# keep one out, add its word to NOT_TECH_TITLE.
# ---------------------------------------------------------------------------

TECH_TITLE = re.compile(
    r"\b(software|develop(er|ers|ment)|programmer|coder|engineer(s|ing)?|data|database|"
    r"dba|cloud|devops|devsecops|mlops|finops|sre|site reliability|cyber\w*|security|"
    r"secops|soc|threat|red team|penetration|vulnerability|grc|it|i\.t|ict|qa|test(er|ers|ing)?|"
    r"quality assurance|network\w*|telecom\w*|architect\w*|analysts?|analytics|sap|erp|"
    r"oracle|java|javascript|python|php|react|node|golang|web|wordpress|front ?end|back ?end|"
    r"full ?stack|systems?|technical|technolog\w*|tech|digital|products?|project|programmes?|"
    r"program|scrum|agile|delivery (manager|lead|director|partner|specialist|analyst|consultant)|"
    r"technical delivery|ai|artificial intelligence|machine learning|ml|llm|nlp|robotics|"
    r"infrastructure|infraops|platforms?|salesforce|dynamics|workday|servicenow|sharepoint|"
    r"power (bi|platform|apps)|sql|bi|business intelligence|automation|solutions?|comput\w*|"
    r"silicon|js|ts|information officer|access management|enterprise service management|"
    r"desktop|deskside|applications?|scientist|crm|saas|linux|windows|unix|azure|aws|"
    r"gcp|kubernetes|mainframe|firmware|embedded|hardware|fpga|gpu|semiconductor|blockchain|"
    r"service desk|help ?desk|service designer|ux|ui|user researcher|interaction designer|"
    r"content designer|experience design|release manager|configuration|pmo|edi|gis|support (consultant|analyst|engineer|specialist|technician|officer|advisor|administrator|apprentice|team|intern)|"
    r"(application|applications|product|production|technical|systems|desktop|digital|crm|line) support|"
    r"incident|crowdstrike|falcon|fico|quant|integration|implementation|migration|cto|"
    r"cio|ciso|deployment|mobile|ios|android|games?|bim|technician|technologist|specialist engineer|"
    r"researcher|service manager|service delivery)\b|\.net|c#|c\+\+",
    re.IGNORECASE,
)

# Sales, marketing, HR, legal and so on, even at a tech company or beside a tech word.
NOT_TECH_TITLE = re.compile(
    r"research participants|\b(marketing|counsel|attorney|solicitor|lawyer|recruit(er|ers|ing|ment)|"
    r"talent (partner|pool|acquisition)|account (executive|director)|sales (executive|representative|director|manager|leader|specialist|development)|"
    r"business development|nanny|nurse|physicist|psychologist|surveyor|housekeeper|personal trainer|"
    r"receptionist|document controller|valuation|quantity|crew|ground ops|buyer|packaging|"
    r"public realm|geopolitical|communications manager|project planner|project planning|"
    r"commercial analyst|contracts analyst|energy transition|localization|critical environment|"
    r"manufacturing plant|patient support|supplier support|practice support|vehicle expert|"
    r"carbon|talent management|emerging talent|claims evaluation|legal operations|"
    r"lead security officer|security guard|(?<!technical excellence, )physical security|"
    r"data centre construction|category project manager|retail tech expert|"
    r"production security manager|commercial project manager)\b|\bdevelopment manager \(projects\)",
    re.IGNORECASE,
)
# ...unless it is clearly a hands-on tech job ("Web Developer, Marketing").
HANDS_ON_TITLE = re.compile(
    r"\b(software|developer|programmer|architect|devops|data (engineer|scientist|analyst)|"
    r"(backend|frontend|full ?stack|machine learning|ml|ai|security|systems|cloud|platform|network|test|qa) engineer|"
    r"engineer|tester)\b",
    re.IGNORECASE,
)

# Never tech: paid surveys and engineers who don't work with computers.
NEVER_TECH_TITLE = re.compile(
    r"research participants|\b(mechanical|electrical|civil|structural|highways?|geotechnical|"
    r"hvac|building services|chemical|process|packaging|gas|water|fire|lng|manufacturing) (/ )?(\w+ )?engineer\b",
    re.IGNORECASE,
)


# Building, property and product-making companies: "Project Manager" there is not a tech job.
NOT_TECH_COMPANY = re.compile(r"^(walker sime|consertus|thornton tomasetti|3keel|mane$)", re.IGNORECASE)
SURE_TECH_TITLE = re.compile(
    r"\b(software|developer|data|cloud|devops|cyber|it|ict|network|database|digital|systems)\b", re.IGNORECASE
)


def is_tech_job(title, company=""):
    """True if the job title is a tech job."""
    title = str(title or "")
    if NOT_TECH_COMPANY.search(str(company or "").strip()) and not SURE_TECH_TITLE.search(title):
        return False
    if NEVER_TECH_TITLE.search(title):
        return False
    if NOT_TECH_TITLE.search(title) and not HANDS_ON_TITLE.search(title):
        return False
    return bool(TECH_TITLE.search(title))


COMPANY_NOISE = re.compile(
    r"\b(limited|ltd|plc|llp|uk|inc|group|holdings|the|co|company|"
    r"corporation|corp|services|t a)\b"
)


def normalise_company(name):
    """Make company names comparable: 'Capital One (Europe) PLC' -> 'capital one'."""
    n = str(name or "").lower().replace("&", " and ")
    n = re.sub(r"\(.*?\)", " ", n)
    n = re.sub(r"[^a-z0-9 ]", " ", n)
    n = COMPANY_NOISE.sub(" ", n)
    return " ".join(n.split())


def load_sponsor_register():
    """Download the latest register of licensed Skilled Worker sponsors.

    Returns a set of normalised company names, or None if it can't be loaded
    (then this run adds and deletes nothing, so the site is never emptied by
    mistake).
    """
    try:
        page = requests.get(SPONSOR_REGISTER_PAGE, timeout=30)
        page.raise_for_status()
        match = re.search(
            r'https://assets\.publishing\.service\.gov\.uk/[^"\']+\.csv',
            page.text,
        )
        if not match:
            print("Sponsor register: CSV link not found on gov.uk page.")
            return None

        res = requests.get(match.group(0), timeout=120)
        res.raise_for_status()
        text = res.content.decode("utf-8-sig", errors="replace")

        names = set()
        for row in csv.DictReader(io.StringIO(text)):
            if (row.get("Route") or "").strip() == "Skilled Worker":
                name = normalise_company(row.get("Organisation Name"))
                if name:
                    names.add(name)

        if len(names) < 10000:
            print(f"Sponsor register looks too small ({len(names)}), skipping.")
            return None

        print(f"Loaded {len(names)} licensed Skilled Worker sponsors.")
        return names
    except Exception as e:
        print(f"Could not load sponsor register: {e}")
        return None


def is_sponsor_job(company, description, sponsors, title=""):
    """True if the job is from a licensed sponsor, is open to everyone and doesn't rule out sponsorship."""
    if not company or is_agency(company):
        return False
    if normalise_company(company) not in sponsors:
        return False
    # Adverts often use a curly apostrophe ("can\u2019t"), so make them all straight first.
    advert = f"{title or ''} {description or ''}".replace("\u2019", "'")
    if NO_SPONSOR_PATTERN.search(advert) or AGENCY_ADVERT_PATTERN.search(advert):
        return False
    if STAFF_ONLY_TITLE.search(title or "") or STAFF_ONLY_ADVERT.search(advert):
        return False
    return True


def remove_non_sponsor_jobs(sponsors, blocked=(frozenset(), frozenset())):
    """Delete saved jobs that are not tech jobs with a visa sponsor, or that the team blocked.

    Jobs added in the Team Portal are left alone: the team ticked that they
    checked the sponsor themselves (added_by_team).
    """
    to_delete = []
    start = 0
    while True:
        rows = (
            supabase.table("jobs")
            .select("id,title,company,location,job_description,added_by_team")
            .order("id")
            .range(start, start + 999)
            .execute()
            .data
            or []
        )
        for row in rows:
            if row.get("added_by_team"):
                continue
            if (is_blocked(row.get("title"), row.get("company"), blocked)
                    or not is_tech_job(row.get("title"), row.get("company"))
                    or not is_sponsor_job(row.get("company"), row.get("job_description"), sponsors, row.get("title"))
                    or not is_uk_job(row.get("location"), row.get("job_description"))):
                to_delete.append(row["id"])
        if len(rows) < 1000:
            break
        start += 1000

    for i in range(0, len(to_delete), 200):
        supabase.table("jobs").delete().in_("id", to_delete[i:i + 200]).execute()

    print(f"Removed {len(to_delete)} jobs that are blocked or are not tech jobs with a visa sponsor.")


def hours_since_last_run():
    """Hours since the last successful job pull, from GitHub. None if unknown."""
    token, repo = os.environ.get("GITHUB_TOKEN"), os.environ.get("GITHUB_REPOSITORY")
    if not token or not repo:
        return None
    try:
        res = requests.get(
            f"https://api.github.com/repos/{repo}/actions/workflows/daily.yml/runs",
            params={"status": "success", "per_page": 1},
            headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"},
            timeout=15,
        )
        runs = res.json().get("workflow_runs", []) if res.status_code == 200 else []
        last = parse_time(runs[0].get("updated_at")) if runs else None
        return (datetime.now(timezone.utc) - last).total_seconds() / 3600 if last else None
    except Exception as e:
        print(f"Could not read last run time: {e}")
        return None


def adzuna_get(url):
    """Adzuna call with up to 2 retries when it is busy (HTTP 429/503)."""
    res = requests.get(url, timeout=15)
    for wait in (5, 20):
        if res.status_code not in (429, 503):
            break
        print(f"Adzuna busy (HTTP {res.status_code}), trying again in {wait}s...")
        time.sleep(wait)
        res = requests.get(url, timeout=15)
    return res


def adzuna_page_for_this_hour():
    """Keep API use the same (one call per keyword per run) but look deeper:
    even hours read page 1 (newest jobs), odd hours rotate through pages 2-5."""
    hour = datetime.now(timezone.utc).hour
    if hour % 2 == 0:
        return 1
    return 2 + (hour // 2) % 4


def record_from_advert(item):
    """One Adzuna advert as a row for the jobs table. None when it has no title, company or link."""
    name = lambda part: ((item.get(part) or {}).get("display_name") or "").strip()
    title = re.sub(r"</?strong>", "", item.get("title") or "").strip()
    link = item.get("redirect_url")
    if not title or not name("company") or not link:
        return None
    description = mend_codes(item.get("description"))
    salary_min, salary_max = extract_salary(description)
    record = {
        "title": title,
        "company": name("company"),
        "location": name("location") or "United Kingdom",
        "job_description": description,
        "apply_url": link,
        "salary_min": salary_min,
        "salary_max": salary_max,
    }
    # created_at = the date the company posted the job, so the
    # site's "3h ago" and Posted filter are honest.
    posted = posted_date(item)
    if posted:
        record["created_at"] = posted
    return record


def sync_high_volume_it_jobs():
    total_added = 0
    total_skipped = 0
    total_not_sponsor = 0
    total_not_tech = 0
    total_blocked = 0
    total_broken = 0
    new_ids = []
    searches_done = 0

    sponsors = load_sponsor_register()
    if sponsors is None:
        # Ends with an error so GitHub and the Team Portal show this run as failed.
        raise SystemExit("Sync stopped: sponsor register unavailable, nothing changed this run.")

    blocked = load_blocked()
    page = adzuna_page_for_this_hour()
    # Adzuna gives the same job a slightly different link on each run, so
    # matching on apply_url alone saved the same job again and again.
    try:
        existing_jobs = load_existing_jobs()
        print(f"Loaded {len(existing_jobs)} existing jobs to skip duplicates.")
    except Exception as e:
        print(f"Could not load existing jobs, duplicate check off this run: {e}")
        existing_jobs = {}
    print("Starting max-yield IT job harvesting across UK...")

    # Catch-up run (started by hand with catch_up ticked): every keyword, many
    # pages deep, so jobs saved before we stored the real posting date get it.
    catch_up = os.environ.get("CATCH_UP") == "true"
    queries = IT_KEYWORDS if catch_up else keywords_for_this_hour()
    pages = range(1, CATCH_UP_PAGES + 1) if catch_up else [page]
    # Missed runs: read more so nothing is skipped. On time (hourly) = 10 calls.
    gap = None if catch_up else hours_since_last_run()
    if gap is not None and gap > 1.5:
        queries = IT_KEYWORDS
        pages = [1, 2] if gap > 4 else [1]
        print(f"Last good run was {gap:.1f}h ago: reading all keywords, pages {list(pages)}.")
    finished = set()
    if catch_up:
        print(f"Catch-up run: {len(queries)} keywords, up to {CATCH_UP_PAGES} pages each.")

    for query, page in [(q, p) for q in queries for p in pages]:
        if query in finished:
            continue
        print(f"Fetching IT vacancies for keyword: '{query}' (page {page})...")

        url = (
            f"https://api.adzuna.com/v1/api/jobs/gb/search/{page}"
            f"?app_id={ADZUNA_ID}"
            f"&app_key={ADZUNA_KEY}"
            f"&results_per_page=50"
            f"&category=it-jobs"
            f"&sort_by=date"
            f"&what={requests.utils.quote(query)}"
            f"&content-type=application/json"
        )

        try:
            res = adzuna_get(url)

            if res.status_code != 200:
                print(f"Failed query '{query}': HTTP {res.status_code}")
                continue

            results = res.json().get("results", [])
            if len(results) < 50:
                finished.add(query)  # last page for this keyword

            failed = 0
            for item in results:
                # One broken advert must not stop the rest of this search.
                try:
                    record = record_from_advert(item)
                    if not record:
                        total_broken += 1
                        continue

                    if is_blocked(record["title"], record["company"], blocked):
                        total_blocked += 1
                        continue

                    if not is_tech_job(record["title"], record["company"]):
                        total_not_tech += 1
                        continue

                    if not is_sponsor_job(record["company"], record["job_description"], sponsors, record["title"]):
                        total_not_sponsor += 1
                        continue

                    if not is_uk_job(record["location"], record["job_description"]):
                        total_not_sponsor += 1
                        continue

                    key = same_job_key(record["title"], record["company"])
                    existing = existing_jobs.get(key)
                    if existing:
                        # Same job again: add any new city, and fix the date if we
                        # saved the day we found it rather than the day it was posted.
                        changes = {}
                        location = merge_locations(existing.get("location"), record["location"])
                        if location != existing.get("location"):
                            changes["location"] = location
                        saved_at, posted_at = parse_time(existing.get("created_at")), parse_time(record.get("created_at"))
                        if saved_at and posted_at and posted_at < saved_at - timedelta(hours=1):
                            changes["created_at"] = record["created_at"]
                        if existing.get("id") and changes:
                            supabase.table("jobs").update(changes).eq("id", existing["id"]).execute()
                            existing.update(changes)
                        total_skipped += 1
                        continue

                    saved = supabase.table("jobs").upsert(
                        record,
                        on_conflict="apply_url"
                    ).execute().data or [{}]

                    existing_jobs[key] = {"id": saved[0].get("id"), "location": record["location"], "created_at": record.get("created_at")}
                    total_added += 1
                    if saved[0].get("id"):
                        new_ids.append(saved[0]["id"])
                except Exception as e:
                    failed += 1
                    if failed == 5:
                        raise  # not a broken advert: the database is probably down
                    total_broken += 1
                    print(f"Skipped one advert: {e}")

            searches_done += 1

            # Adzuna allows about 25 calls a minute.
            time.sleep(2.5 if catch_up else 0.5)

        except Exception as e:
            print(f"Error fetching '{query}': {e}")

    print(
        f"\nBatch complete! Added {total_added} new visa sponsorship jobs, "
        f"skipped {total_skipped} already saved, "
        f"left out {total_not_sponsor} non-sponsor jobs, {total_not_tech} jobs that are not tech "
        f"and {total_blocked} blocked jobs. {total_broken} broken adverts."
    )

    # Run auto-cleanup at the end of each sync run
    clean_expired_jobs(days=30)

    # Keep only visa sponsorship jobs on the site
    try:
        remove_non_sponsor_jobs(sponsors, blocked)
    except Exception as e:
        print(f"Non-sponsor cleanup skipped: {e}")

    # One card per job: merge repeats into one row with all its cities
    try:
        merge_repeat_jobs()
    except Exception as e:
        print(f"Repeat-job merge skipped: {e}")

    # One static, indexable page per job (SEO: lets Google show jobs directly)
    try:
        generate_job_pages()
    except Exception as e:
        print(f"Job page generation skipped: {e}")

    # Send matching job alerts
    send_job_alerts(new_ids)

    if not searches_done:
        raise SystemExit("Sync failed: not one job search worked this run.")


if __name__ == "__main__":
    sync_high_volume_it_jobs()
