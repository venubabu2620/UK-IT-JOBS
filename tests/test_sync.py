"""Checks the rules in sync.py. Nothing here touches the real database or the internet.

Run:  python -m unittest discover tests
"""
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
        self.assertNotEqual(sync.same_job_key("C++ Developer", "Acme"), sync.same_job_key("C# Developer", "Acme"))

    def test_broken_codes_in_adverts(self):
        self.assertEqual(sync.mend_codes("Bachelor&x27;s, we&39;re, R&D; &amp; &pound;5"),
                         "Bachelor's, we're, R&D; &amp; &pound;5")
        self.assertEqual(sync.mend_codes(None), "")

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
        self.assertIn(">Apply now ", page)  # the link can open a job board, so never promise "employer's site"
        data = json.loads(re.search(r'ld\+json">(.*?)</script>', page, re.S).group(1))
        self.assertEqual([p["address"]["addressLocality"] for p in data["jobLocation"]], ["Leeds", "York"])
        self.assertEqual(data["validThrough"], "2026-12-31T00:00:00Z")
        self.assertNotIn("employmentType", data)
        self.assertIn("/job/abc.html</loc>", sitemap)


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
