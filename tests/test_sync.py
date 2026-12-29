"""Checks the rules in sync.py. Nothing here touches the real database or the internet.

Run:  python -m unittest discover tests
"""
import contextlib
import json
import os
import re
import sys
import tempfile
import types
import unittest
from unittest import mock

# sync.py wants its secrets and libraries as soon as it is loaded, so give it stand-ins.
os.environ.update(SUPABASE_SERVICE_ROLE_KEY="test", ADZUNA_APP_ID="test", ADZUNA_APP_KEY="test")
sys.modules["supabase"] = types.SimpleNamespace(create_client=lambda *a: mock.MagicMock())
sys.modules["resend"] = types.SimpleNamespace(Emails=mock.MagicMock())
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import sync  # noqa: E402

SPONSORS = {"capital one", "tata consultancy", "acme"}


class WhichJobsAreKept(unittest.TestCase):
    def test_company_must_be_a_sponsor(self):
        self.assertTrue(sync.is_sponsor_job("Capital One (Europe) PLC", "Python role", SPONSORS))
        self.assertFalse(sync.is_sponsor_job("Unknown Ltd", "Python role", SPONSORS))
        self.assertFalse(sync.is_sponsor_job("", "Python role", SPONSORS))

    def test_adverts_that_rule_out_sponsorship_are_dropped(self):
        for advert in (
            "We cannot offer visa sponsorship.",
            "We can\u2019t provide sponsorship.",
            "You need SC clearance.",
            "British citizens only.",
        ):
            self.assertFalse(sync.is_sponsor_job("Acme", advert, SPONSORS), advert)

    def test_jobs_for_the_companys_own_staff_are_dropped(self):
        for title in ("Data Analyst (Secondment)", "Data Scientist | S3 | Internal Mobility"):
            self.assertFalse(sync.is_sponsor_job("Acme", "Python role", SPONSORS, title), title)
        for advert in ("Applications submitted through this button will not be accepted.", "Internal candidates only."):
            self.assertFalse(sync.is_sponsor_job("Acme", advert, SPONSORS, "Network Engineer"), advert)
        for advert in ("Applications for secondments will be considered.", "You will support our internal colleagues."):
            self.assertTrue(sync.is_sponsor_job("Acme", advert, SPONSORS, "Network Engineer"), advert)

    def test_agencies_are_dropped_but_lookalikes_are_kept(self):
        for name in ("Hays", "Bright Recruitment Ltd", "SThree UK", "Annapurna HR Ltd", "Circle Group", "Fourier Ltd",
                     "Nigel Frank International", "Cast UK Limited", "Goodman Masson", "IPS Group", "Orion Group UK Limited"):
            self.assertTrue(sync.is_agency(name), name)
        for name in ("Tata Consultancy Services", "Frontier Developments", "Capital One"):
            self.assertFalse(sync.is_agency(name), name)
        self.assertFalse(sync.is_sponsor_job("Acme", "My client is hiring", SPONSORS))

    def test_only_tech_jobs(self):
        for title in ("Python Developer", "IT Support Analyst", "Web Developer, Marketing", "Cloud Architect"):
            self.assertTrue(sync.is_tech_job(title), title)
        for title in ("Mechanical Engineer", "Marketing Manager", "Nurse", "", None):
            self.assertFalse(sync.is_tech_job(title), title)

        for title in ("Category Project Manager", "Production Security Manager, EMEA", "Development Manager (Projects)",
                      "VodafoneThree - Retail Tech Expert - 40 hours per week", "Commercial Project Manager"):
            self.assertFalse(sync.is_tech_job(title), title)
        self.assertFalse(sync.is_tech_job("Project Manager", "Walker Sime"))
        self.assertTrue(sync.is_tech_job("IT Project Manager", "Walker Sime"))
        self.assertTrue(sync.is_tech_job("Project Manager", "Howden"))

    def test_only_uk_jobs(self):
        self.assertTrue(sync.is_uk_job("Leeds", "Hybrid role"))
        self.assertFalse(sync.is_uk_job("New York, Lincolnshire", ""))
        self.assertFalse(sync.is_uk_job("Barcelona, Looe", ""))
        self.assertFalse(sync.is_uk_job("London", "This role is based in Germany"))
        self.assertFalse(sync.is_uk_job("UK", "Working remotely from Germany, you will run our AI tools"))
        self.assertTrue(sync.is_uk_job("UK", "Working from home two days a week"))

    def test_keywordise_jobs_need_a_town(self):
        advert = "What you will do Build tools Full job description and one-click apply on Keyw…"
        self.assertFalse(sync.is_uk_job("UK", advert))
        self.assertFalse(sync.is_uk_job("", advert))
        self.assertTrue(sync.is_uk_job("Bristol, South West England", advert))
        self.assertTrue(sync.is_uk_job("UK | Leeds", advert))
        self.assertTrue(sync.is_uk_job("UK", "An advert from another site"))

    def test_blocked_jobs_and_companies(self):
        blocked = ({sync.same_job_key("Tester", "Acme")}, {sync.company_key("Bad Co Ltd")})
        self.assertTrue(sync.is_blocked("tester", "Acme Ltd", blocked))
        self.assertTrue(sync.is_blocked("Anything", "Bad Co", blocked))
        self.assertFalse(sync.is_blocked("Developer", "Acme", blocked))


class RepeatJobs(unittest.TestCase):
    def test_same_job(self):
        self.assertEqual(sync.same_job_key("QA  Tester", "Zenzero Solutions Ltd"),
                         sync.same_job_key("qa tester", "Zenzero Solutions"))
        self.assertNotEqual(sync.same_job_key("QA Tester", "Acme"), sync.same_job_key("Developer", "Acme"))
        self.assertEqual(sync.same_job_key("Engineer - AI", "Acme"), sync.same_job_key("Engineer, AI", "Acme"))
        self.assertEqual(sync.same_job_key("Safety & Security Engineer", "Acme"),
                         sync.same_job_key("Safety and Security Engineer", "Acme"))
        self.assertNotEqual(sync.same_job_key("C++ Developer", "Acme"), sync.same_job_key("C# Developer", "Acme"))

    def test_broken_codes_in_adverts(self):
        self.assertEqual(sync.mend_codes("Bachelor&x27;s, we&39;re, R&D; &amp; &pound;5"),
                         "Bachelor's, we're, R&D; &amp; &pound;5")
        self.assertEqual(sync.mend_codes(None), "")

    def test_job_pages_show_real_characters(self):
        self.assertEqual(sync.readable_text("Bachelor&x27;s, &pound;50,000&nbsp;+ bonus, we&rsquo;re R&D &amp; IT &region=uk"),
                         "Bachelor's, £50,000 + bonus, we’re R&D & IT &region=uk")
        self.assertEqual(sync.readable_text(None), "")

    def test_places_are_joined(self):
        self.assertEqual(sync.merge_locations("UK", "Leeds", "leeds | York"), "Leeds | York")
        self.assertEqual(sync.merge_locations("UK"), "UK")


class JobType(unittest.TestCase):
    def check(self, expected, title, advert=""):
        self.assertEqual(sync.employment_types(title, advert), expected, (title, advert))

    def test_titles(self):
        self.check(["INTERN"], "Data Intern")
        self.check(["INTERN"], "Placement Student - IT Business Analyst")
        self.check(["TEMPORARY"], "Test Lead - 9 month FTC")
        self.check(["TEMPORARY"], "Platform Engineer - Fix-Term contract")
        self.check(["TEMPORARY"], "Programme Planner (12-month contract)")
        self.check(["CONTRACTOR"], "Senior Cloud Engineer - Contract")
        self.check(["CONTRACTOR"], "Senior QA Engineer (Contractor)")
        self.check(["PART_TIME"], "Developer (Part-time)")

    def test_adverts(self):
        self.check(["FULL_TIME"], "Developer", "Contract: Full-time, Permanent")
        self.check(["FULL_TIME", "TEMPORARY"], "Developer", "Full time | Fixed-term, 6 months")
        self.check(["CONTRACTOR"], "Developer", "This is an Inside IR35 role")

    def test_unclear_says_nothing(self):
        self.check([], "Developer")
        self.check([], "Internal Systems Developer")
        self.check([], "Contract Manager, IT")
        self.check([], "Developer", "Open to full-time or part-time")
        self.check([], "Developer", "Purpose of fixed term: Fixed-term funding, permanent")
        self.check([], None, None)


class JobPages(unittest.TestCase):
    def build(self, job):
        table = sync.supabase.table.return_value.select.return_value.order.return_value.range.return_value
        table.execute.return_value.data = [job]
        home = os.getcwd()
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            try:
                sync.generate_job_pages()
                with open(f"job/{job['id']}.html", encoding="utf-8") as f:
                    page = f.read()
                with open("sitemap-jobs.xml", encoding="utf-8") as f:
                    return page, f.read()
            finally:
                os.chdir(home)

    def test_advert_text_cannot_become_code(self):
        page, sitemap = self.build({
            "id": "abc", "title": "Dev <script>bad()</script>", "company": 'A "B" & C', "location": "Leeds | York",
            "job_description": "</script><script>bad()</script>", "apply_url": 'https://x.test/?a=1&b="2"',
            "created_at": "2026-12-01T10:00:00+00:00",
        })
        self.assertNotIn("<script>bad()", page)
        self.assertIn("<a data-apply ", page)  # apply.js asks for a sign-in on this button
        self.assertIn('src="/apply.js', page)
        self.assertIn(">Apply now ", page)  # the link can open a job board, so never promise "employer's site"
        data = json.loads(re.search(r'ld\+json">(.*?)</script>', page, re.S).group(1))
        self.assertEqual([p["address"]["addressLocality"] for p in data["jobLocation"]], ["Leeds", "York"])
        self.assertEqual(data["validThrough"], "2026-12-31T00:00:00Z")
        self.assertNotIn("employmentType", data)
        self.assertIn("/job/abc.html</loc>", sitemap)


class RoleAndCityPages(unittest.TestCase):
    ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")

    def read(self, name):
        with open(os.path.join(self.ROOT, name), encoding="utf-8") as f:
            return f.read()

    def build(self, jobs):
        day = sync.datetime(2026, 12, 29, tzinfo=sync.timezone.utc)
        jobs = [{"id": i, "company": "Acme", "places": ["Leeds"], "posted": day, **job} for i, job in enumerate(jobs)]
        home = os.getcwd()
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            try:
                sync.job_lists.write_list_pages(jobs)
                pages = {}
                for name in os.listdir(sync.job_lists.FOLDER):
                    with open(os.path.join(sync.job_lists.FOLDER, name), encoding="utf-8") as f:
                        pages[name[:-5]] = f.read()
                return pages
            finally:
                os.chdir(home)

    def test_jobs_are_on_the_right_pages(self):
        pages = self.build([{"title": "Cyber Analyst"}, {"title": "Maintenance Lead", "places": ["Londonderry"]},
                            {"title": "Internal Tools Lead", "places": ["York", "City of London"]}])
        on = lambda number: {name for name, page in pages.items() if f"/job/{number}.html" in page}
        self.assertEqual(on(0), {"cyber-security", "it-jobs-leeds"})
        self.assertEqual(on(1), set())  # "ai" is a whole word, and Londonderry is not London
        self.assertEqual(on(2), {"it-jobs-london"})
        self.assertIn("noindex", pages["cyber-security"])

    def test_every_job_is_linked_and_text_cannot_become_code(self):
        pages = self.build([{"title": "Java <script>bad()</script>"}] * 70)
        page = pages["software-developer"]
        self.assertNotIn("<script>bad()", page)
        self.assertEqual(len(set(re.findall(r'href="/job/(\d+)\.html"', page))), 70)
        self.assertIn("Show 10 more jobs", page)
        self.assertNotIn("noindex", page)

    def test_same_words_as_the_role_buttons(self):
        block = re.search(r"const CHIP_KEYWORDS = \{(.*?)\n\};", self.read("home.js"), re.S).group(1)
        buttons = {name: re.findall(r"'([^']+)'", words) for name, words in re.findall(r"(\w+): \[(.*?)\]", block, re.S)}
        for name, words in sync.job_lists.KEYWORDS.items():
            self.assertEqual(words, buttons[name], name)

    def test_every_page_is_linked_from_home_and_in_the_sitemap(self):
        home, sitemap = self.read("index.html"), self.read("sitemap.xml")
        for slug in [*sync.job_lists.ROLES, *sync.job_lists.CITIES]:
            path = f"{sync.job_lists.FOLDER}/{slug}.html"
            self.assertEqual(home.count(f'href="./{path}"'), 2, slug)
            self.assertIn(f"/{path}</loc>", sitemap)


class Pay(unittest.TestCase):
    def test_pay_is_read(self):
        for text, pay in {
            "£50-60k": (50000, 60000), "£50k - £60k + bonus": (50000, 60000), "£50,000 plus bonus": (50000, 50000),
            "Salary: Circa £40kpa": (40000, 40000), "up to £65k": (None, 65000), "Salary: 50000": (50000, 50000),
            "£15,000 training budget. Salary £45,000": (45000, 45000), "£45,000 (training provided)": (45000, 45000),
        }.items():
            self.assertEqual(sync.extract_salary(text), pay, text)

    def test_other_money_is_not_pay(self):
        for text in ("£1,000 annual training budget", "a bonus of up to £5k", "Competitive salary, £5k sign-on bonus",
                     "a £100M consultancy", "turnover over £4.5 billion", "budgets of £500,000", "£99,999,999,999",
                     "£8k relocation package", "Competitive", "", None):
            self.assertEqual(sync.extract_salary(text), (None, None), text)


class Searches(unittest.TestCase):
    def test_every_keyword_gets_its_newest_page(self):
        seen = dict.fromkeys(sync.IT_KEYWORDS, 0)
        with mock.patch.object(sync, "datetime") as clock:
            for hour in range(24):
                clock.now.return_value.hour = hour
                if sync.adzuna_page_for_this_hour() == 1:
                    for keyword in sync.keywords_for_this_hour():
                        seen[keyword] += 1
        self.assertGreaterEqual(min(seen.values()), 5)

    def run_with(self, adverts, save=None):
        """Runs one update with these adverts for the first search. Returns the saved rows and the ids to email about."""
        sync.supabase.reset_mock()
        saved = []

        def upsert(row, **_):
            if save:
                save()
            saved.append(row)
            answer = mock.MagicMock()
            answer.execute.return_value.data = [{"id": f"id-{len(saved)}"}]
            return answer
        sync.supabase.table.return_value.upsert.side_effect = upsert
        answers = [adverts] + [[]] * 30
        page = lambda url: types.SimpleNamespace(status_code=200, json=lambda: {"results": answers.pop(0)})
        quiet = dict(load_sponsor_register=SPONSORS, load_blocked=(set(), set()), load_existing_jobs={}, hours_since_last_run=1)
        with contextlib.ExitStack() as stack:
            for name, value in quiet.items():
                stack.enter_context(mock.patch.object(sync, name, return_value=value))
            for name in ("clean_expired_jobs", "remove_non_sponsor_jobs", "merge_repeat_jobs", "generate_job_pages"):
                stack.enter_context(mock.patch.object(sync, name))
            stack.enter_context(mock.patch.object(sync, "adzuna_get", side_effect=page))
            stack.enter_context(mock.patch.object(sync.time, "sleep"))
            alerts = stack.enter_context(mock.patch.object(sync, "send_job_alerts"))
            sync.sync_high_volume_it_jobs()
        return saved, alerts.call_args.args[0]

    def advert(self, number, **changes):
        return {"title": f"Developer {number}", "company": {"display_name": "Acme"}, "location": {"display_name": "Leeds"},
                "description": "Python", "redirect_url": f"https://x.test/{number}", **changes}

    def test_a_broken_advert_does_not_stop_the_others(self):
        saved, new_ids = self.run_with([
            self.advert(1), self.advert(2, title=None), self.advert(3, company=None), self.advert(4, redirect_url=None),
            self.advert(5, company={}), self.advert(6, location=None, description=None), "not an advert", self.advert(7),
        ])
        self.assertEqual([row["title"] for row in saved], ["Developer 1", "Developer 6", "Developer 7"])
        self.assertEqual(saved[1]["location"], "United Kingdom")
        self.assertEqual(len(new_ids), 3)

    def test_a_database_that_is_down_is_noticed(self):
        def down():
            raise RuntimeError("database down")
        with self.assertRaises(RuntimeError):
            # One search only, so nothing else hides that it failed.
            with mock.patch.object(sync, "print", create=True) as log:
                self.run_with([self.advert(i) for i in range(9)], save=down)
            if any("Error fetching" in str(call) for call in log.call_args_list):
                raise RuntimeError("noticed")


class Alerts(unittest.TestCase):
    def send(self, new_ids):
        sync.supabase.reset_mock()
        sync.resend.Emails.send.reset_mock()
        alert = {"id": 1, "email": "sam@example.com", "keywords": "python", "unsubscribe_token": "t"}
        job = {"id": "a", "title": "Python <b>dev</b>", "company": 'A "B"', "apply_url": 'https://x.test/"onclick="x'}
        table = sync.supabase.table.return_value.select.return_value
        table.eq.return_value.execute.return_value.data = [alert]
        table.in_.return_value.order.return_value.execute.return_value.data = [job]
        with mock.patch.multiple(sync, RESEND_API_KEY="k", ALERT_FROM_EMAIL="f"), mock.patch.object(sync, "print", create=True) as log:
            sync.send_job_alerts(new_ids)
        return sync.resend.Emails.send.call_args, str(log.call_args_list)

    def test_only_new_jobs_and_no_code(self):
        self.assertIsNone(self.send([])[0])
        call, log = self.send(["a"])
        self.assertIn("Python &lt;b&gt;dev", call.args[0]["html"])
        self.assertNotIn('"onclick=', call.args[0]["html"])
        self.assertNotIn("sam@example.com", log)


class SafetyStop(unittest.TestCase):
    def test_nothing_is_changed_without_the_sponsor_list(self):
        sync.supabase.reset_mock()
        with mock.patch.object(sync, "load_sponsor_register", return_value=None), \
                mock.patch.object(sync, "send_job_alerts"):
            with self.assertRaises(SystemExit):
                sync.sync_high_volume_it_jobs()
        sync.supabase.table.assert_not_called()


class CorrectedJobs(unittest.TestCase):
    def test_a_job_with_a_corrected_title_is_still_found_by_its_first_title(self):
        row = {"id": "1", "title": "Python Developer", "company": "Acme",
               "first_title": "Python Devloper", "first_company": "Acme Ltd"}
        database = mock.MagicMock()
        database.table.return_value.select.return_value.order.return_value.range.return_value.execute.return_value.data = [row]
        with mock.patch.object(sync, "supabase", database):
            jobs = sync.load_existing_jobs()
        for title in ("Python Devloper", "Python Developer"):
            self.assertEqual(jobs[sync.same_job_key(title, "Acme")]["id"], "1")


if __name__ == "__main__":
    unittest.main()
