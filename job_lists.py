"""One public page per main role and city, such as "Cyber Security Jobs with Visa Sponsorship".

People search for these words, and Google finds the single job pages through the links here.
sync.py rebuilds the pages after every job update. Keep this list short: only pages with
enough jobs to be useful (many near-empty pages would count as spam for Google).
A new page also needs a line in sitemap.xml and a link in index.html.
"""
import html
import os
import re
from collections import Counter

FOLDER = "visa-sponsorship-jobs"
SITE = "https://ukitjobs.co.uk"
CARDS = 60  # newest jobs shown as cards; the others are a plain list below them
FEW_JOBS = 5  # with fewer jobs than this, Google is asked to leave the page out

# file name: (button text, page heading, words in the job title). The same words as the role
# buttons in home.js (CHIP_KEYWORDS); a test checks that they stay the same.
ROLES = {
    "software-developer": ("Software", "Software Developer Jobs with Visa Sponsorship", "developer"),
    "cloud-devops": ("Cloud and DevOps", "Cloud and DevOps Jobs with Visa Sponsorship", "devops"),
    "data-ai": ("Data and AI", "Data and AI Jobs with Visa Sponsorship", "data"),
    "cyber-security": ("Cyber Security", "Cyber Security Jobs with Visa Sponsorship", "cyber"),
    "it-support": ("IT Support", "IT Support Jobs with Visa Sponsorship", "support"),
    "project-product-manager": ("Project and Product", "IT Project and Product Jobs with Visa Sponsorship", "project"),
    "solution-architect": ("Architect", "IT Architect Jobs with Visa Sponsorship", "architect"),
    "graduate-it": ("Graduate and Junior", "Graduate and Junior IT Jobs with Visa Sponsorship", "graduate"),
}
CITIES = {f"it-jobs-{city.lower()}": city for city in ("London", "Manchester", "Bristol", "Leeds")}

KEYWORDS = {
    "developer": ["developer", "software", "frontend", "front end", "backend", "back end", "full stack", "full-stack",
                  "fullstack", "programmer", "web", "java", "python", "react", "mobile", "ios", "android", "embedded",
                  "firmware", "application engineer", "applications engineer", "development engineer",
                  "engineering manager", "staff engineer", "principal engineer"],
    "devops": ["devops", "cloud", "aws", "azure", "infrastructure", "kubernetes", "site reliability", "sre", "platform",
               "systems engineer", "system engineer", "linux", "mlops"],
    "data": ["data", "machine learning", "analytics", "artificial intelligence", "ai", "ml", "bi",
             "business intelligence", "mlops", "reporting analyst"],
    "cyber": ["security", "cyber", "soc", "penetration", "threat", "red team", "secops", "incident response",
              "detection and response", "grc"],
    "support": ["support", "helpdesk", "help desk", "administrator", "service desk", "technician", "desktop",
                "end user computing", "it engineer", "it field engineer", "it assistant", "it specialist"],
    "project": ["project", "product", "programme", "program manager", "scrum", "delivery manager", "delivery lead", "pmo"],
    "architect": ["architect"],
    "graduate": ["graduate", "junior", "entry level", "trainee", "apprentice", "intern", "internship", "student"],
}


def _pattern(words):
    """Same rule as rolePattern in home.js: short names are whole words, others match from their start."""
    return re.compile(
        "|".join(rf"\b{re.escape(w)}" + (r"\b" if len(w) <= 3 or w == "intern" else "") for w in words), re.IGNORECASE
    )


ROLE_PATTERNS = {name: _pattern(words) for name, words in KEYWORDS.items()}


def _lists():
    """Every page: (file name, button text, heading, does this job belong here?)."""
    for slug, (label, heading, role) in ROLES.items():
        yield slug, label, heading, lambda job, p=ROLE_PATTERNS[role]: p.search(job["title"])
    for slug, city in CITIES.items():
        pattern = re.compile(rf"\b{city}\b", re.IGNORECASE)
        yield (slug, city, f"IT Jobs in {city} with Visa Sponsorship",
               lambda job, p=pattern: p.search(" | ".join(job["places"])))


def links(current=None):
    """Buttons to all the list pages, also used at the end of every job page."""
    return "".join(
        f'<a href="/{FOLDER}/{slug}.html"' + (' aria-current="page"' if slug == current else "") + f">{html.escape(label)}</a>"
        for slug, label, _, _ in _lists()
    )


def _places(job):
    return " / ".join(job["places"][:2]) + (f" +{len(job['places']) - 2} more" if len(job["places"]) > 2 else "")


def _page(slug, heading, jobs):
    e = html.escape
    companies = Counter(re.sub(r"^the ", "", job["company"], flags=re.IGNORECASE) for job in jobs)
    count = f"{len(jobs):,} job{'' if len(jobs) == 1 else 's'}"
    employers = f"{len(companies):,} licensed sponsor{'' if len(companies) == 1 else 's'}"
    # Most jobs first, then by name, so the page only changes when the jobs change.
    top = [name for name, _ in sorted(companies.items(), key=lambda c: (-c[1], c[0]))[:5]]
    intro = f"{count} from {employers} in the UK." + (f" Most jobs right now: {', '.join(top)}." if len(top) == 5 else "")
    url = f"{SITE}/{FOLDER}/{slug}.html"
    title = f"{heading} | UK IT Jobs"
    description = f"{heading}: {count} from {employers} on the UK Home Office register. Updated every hour."

    cards = "".join(
        f'<li><a href="/job/{e(str(job["id"]))}.html"><b>{e(job["title"])}</b><span>{e(job["company"])}</span>'
        f'<span>{e(_places(job))}</span><small>Posted {job["posted"].day} {job["posted"]:%b %Y}</small></a></li>'
        for job in jobs[:CARDS]
    )
    rest = "".join(
        f'<li><a href="/job/{e(str(job["id"]))}.html">{e(job["title"])}</a> {e(job["company"])}</li>' for job in jobs[CARDS:]
    )
    if rest:
        rest = f'<details class="rest"><summary>Show {len(jobs) - CARDS:,} more jobs</summary><ul>{rest}</ul></details>'

    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<!-- Cookie choice; loads the statistics only after Accept -->
<script src="/consent.js" defer></script>
<meta name="referrer" content="strict-origin-when-cross-origin"><script>if(top!==self)top.location=self.location;</script>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#059669">
<title>{e(title)}</title><meta name="description" content="{e(description)}">
{'<meta name="robots" content="noindex">' if len(jobs) < FEW_JOBS else ''}<link rel="canonical" href="{url}">
<link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:site_name" content="UK IT Jobs"><meta property="og:type" content="website"><meta property="og:url" content="{url}">
<meta property="og:title" content="{e(title)}"><meta property="og:description" content="{e(description)}"><meta property="og:locale" content="en_GB">
<script>try{{if(localStorage.getItem('ukit_theme')==='dark')document.documentElement.classList.add('dark')}}catch(e){{}}</script>
<link rel="stylesheet" href="/job-lists.css?v=1"></head><body class="job-list">
<header><div><a class="logo" href="/">UK <em>IT</em> Jobs</a><a href="/">Search all jobs</a></div></header>
<main><h1>{e(heading)}</h1><p>{e(intro)}</p>
<p class="note">Every company here is on the Home Office register of licensed sponsors. Ask the employer if this job can be sponsored. <a href="/how-we-pick-jobs.html">How we pick jobs</a></p>
<ul class="cards">{cards}</ul>
{rest}
<h2>More visa sponsor jobs</h2><nav class="lists" aria-label="Jobs by role and city">{links(slug)}</nav></main>
<footer><a href="/about.html">About us</a> · <a href="/contact.html">Contact</a> · <a href="/privacy-policy.html">Privacy</a> · <a href="/cookies-policy.html">Cookies</a></footer>
</body></html>
"""


def write_list_pages(jobs):
    """jobs: dicts with id, title, company, places (list) and posted (datetime)."""
    os.makedirs(FOLDER, exist_ok=True)
    jobs = sorted(jobs, key=lambda job: (job["posted"], str(job["id"])), reverse=True)
    for slug, _, heading, belongs in _lists():
        with open(os.path.join(FOLDER, f"{slug}.html"), "w", encoding="utf-8") as f:
            f.write(_page(slug, heading, [job for job in jobs if belongs(job)]))
    print(f"Generated {len(ROLES) + len(CITIES)} role and city pages.")
