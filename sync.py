import os
import time
from html import escape
from datetime import datetime, timedelta, timezone
import requests
import resend
from supabase import create_client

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
    "full stack"
]

def clean_expired_jobs(days=30):
    """Deletes job listings older than the specified number of days to keep database fresh."""
    try:
        cutoff_date = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
        print(f"Cleaning jobs older than {days} days (before {cutoff_date})...")
        res = supabase.table("jobs").delete().lt("created_at", cutoff_date).execute()
        print("Database cleanup completed successfully.")
    except Exception as e:
        print(f"Cleanup notice/skipped: {e}")

def send_job_alerts():
    """Send matching jobs to active job-alert subscribers."""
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

        now = datetime.now(timezone.utc)
        # Never look back further than this, so a new or long-idle alert
        # does not receive a flood of old jobs in its first email.
        max_lookback = now - timedelta(hours=24)

        def alert_cutoff(alert):
            """Only jobs added after this time are new for the alert."""
            for field in ("last_notified_at", "created_at"):
                value = alert.get(field)
                if value:
                    try:
                        when = datetime.fromisoformat(value.replace("Z", "+00:00"))
                        if when.tzinfo is None:
                            when = when.replace(tzinfo=timezone.utc)
                        return max(when, max_lookback)
                    except ValueError:
                        pass
            return max_lookback

        cutoffs = {id(alert): alert_cutoff(alert) for alert in alerts}
        earliest_cutoff = min(cutoffs.values())

        jobs_response = (
            supabase
            .table("jobs")
            .select("*")
            .gt("created_at", earliest_cutoff.isoformat())
            .order("created_at", desc=True)
            .limit(1000)
            .execute()
        )

        jobs = jobs_response.data or []

        def job_created_at(job):
            try:
                when = datetime.fromisoformat(
                    (job.get("created_at") or "").replace("Z", "+00:00")
                )
                return when if when.tzinfo else when.replace(tzinfo=timezone.utc)
            except ValueError:
                return None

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
            cutoff = cutoffs[id(alert)]

            for job in jobs:
                created = job_created_at(job)
                # Skip jobs this subscriber has already been emailed about.
                if created is None or created <= cutoff:
                    continue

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
                title = escape(job.get("title") or "IT Job")
                company = escape(job.get("company") or "Company")
                job_location = escape(job.get("location") or "United Kingdom")
                apply_url = escape(job.get("apply_url") or "#", quote=True)

                job_rows += f"""
                <li style="margin-bottom: 18px;">
                    <strong>{title}</strong><br>
                    {company}<br>
                    {job_location}<br>
                    <a href="{apply_url}">View & Apply</a>
                </li>
                """


            unsubscribe_url = (
                "https://mjmbpjulosdywzperdhe.supabase.co"
                "/functions/v1/unsubscribe-alert"
                f"?token={alert.get('unsubscribe_token', '')}"
            )

            html = f"""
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
                    "html": html,
                })

                print(
                    f"Alert email sent to {email} "
                    f"({len(matching_jobs)} matching jobs)."
                )

                # Record when this alert was notified.
                if alert.get("id"):
                    supabase.table("job_alerts").update({
                        "last_notified_at": now.isoformat()
                    }).eq("id", alert["id"]).execute()

            except Exception as e:
                print(f"Failed to send alert to {email}: {e}")

    except Exception as e:
        print(f"Job alert processing failed: {e}")

def extract_salary(description):
    import re

    if not description:
        return None, None

    text = description.replace(",", "")
    text_lower = text.lower()

    # Ignore clearly competitive / undisclosed salaries
    if "competitive" in text_lower and not re.search(r"£\s*\d", text):
        return None, None

    # £50k - £60k / £50,000 - £60,000 / £50k to £60k
    match = re.search(
        r"£\s*(\d+(?:\.\d+)?)\s*(k)?\s*(?:-|–|to)\s*£?\s*(\d+(?:\.\d+)?)\s*(k)?",
        text,
        re.IGNORECASE
    )

    if match:
        low = float(match.group(1))
        high = float(match.group(3))

        if match.group(2):
            low *= 1000

        if match.group(4):
            high *= 1000

        return int(low), int(high)

    # Up to £65,000 / up to £65k
    match = re.search(
        r"\bup\s+to\s+£\s*(\d+(?:\.\d+)?)\s*(k)?",
        text_lower,
        re.IGNORECASE
    )

    if match:
        high = float(match.group(1))

        if match.group(2):
            high *= 1000

        return None, int(high)

    # Circa £50,000 / Salary: £50,000 / Salary £50k
    match = re.search(
        r"(?:circa|salary|pay|package|£)\s*:?\s*£?\s*(\d+(?:\.\d+)?)\s*(k)?",
        text_lower,
        re.IGNORECASE
    )

    if match:
        value = float(match.group(1))

        if match.group(2):
            value *= 1000

        return int(value), int(value)

    return None, None


def sync_high_volume_it_jobs():
    total_added = 0
    print("Starting max-yield IT job harvesting across UK...")

    for query in IT_KEYWORDS:
        print(f"Fetching IT vacancies for keyword: '{query}'...")

        url = (
            f"https://api.adzuna.com/v1/api/jobs/gb/search/1"
            f"?app_id={ADZUNA_ID}"
            f"&app_key={ADZUNA_KEY}"
            f"&results_per_page=50"
            f"&category=it-jobs"
            f"&what={requests.utils.quote(query)}"
            f"&content-type=application/json"
        )

        try:
            res = requests.get(url, timeout=15)

            if res.status_code != 200:
                print(f"Failed query '{query}': HTTP {res.status_code}")
                continue

            results = res.json().get("results", [])

            for item in results:
                title = (
                    item.get("title", "")
                    .replace("<strong>", "")
                    .replace("</strong>", "")
                )

                salary_min, salary_max = extract_salary(
                    item.get("description", "")
                )

                record = {
                    "title": title,
                    "company": item.get("company", {}).get(
                        "display_name",
                        "Confidential"
                    ),
                    "location": item.get("location", {}).get(
                        "display_name",
                        "United Kingdom"
                    ),
                    "job_description": item.get("description", ""),
                    "apply_url": item.get("redirect_url"),
                    "salary_min": salary_min,
                    "salary_max": salary_max
                    }

                supabase.table("jobs").upsert(
                    record,
                    on_conflict="apply_url"
                ).execute()

                total_added += 1

            time.sleep(0.5)

        except Exception as e:
            print(f"Error fetching '{query}': {e}")

    print(f"\nBatch complete! Upserted {total_added} IT listings.")

    # Run auto-cleanup at the end of each sync run
    clean_expired_jobs(days=30)

    # Send matching job alerts
    send_job_alerts()


if __name__ == "__main__":
    sync_high_volume_it_jobs()
