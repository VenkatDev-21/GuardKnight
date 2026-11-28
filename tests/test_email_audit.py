import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import app as web_app
from email_audit import evaluate, normalize_domain

GOOD_SPF = "v=spf1 include:_spf.google.com -all"
GOOD_DMARC = "v=DMARC1; p=reject; rua=mailto:dmarc@example.com; pct=100"


def dns_payload(spf=(), dmarc=()):
    """Build the shape ``lookup_domain_dns`` returns."""

    def status(records):
        if len(records) > 1:
            return "multiple_records"
        return "found" if records else "not_found"

    return {
        "domain": "example.com",
        "checked": True,
        "spf": {"status": status(spf), "records": list(spf)},
        "dmarc": {
            "status": status(dmarc),
            "records": list(dmarc),
            "record_domain": "example.com",
            "policy": "reject",
        },
        "mx": {"status": "found", "records": ["mx1.example.com"]},
        "a": {"status": "found", "records": ["192.0.2.10"]},
        "ns": {"status": "found", "records": ["ns1.example.com"]},
    }


def dkim_payload(selectors=("google",), wildcard=False, revoked=False):
    return {
        "requested_selector": None,
        "checked": [{"selector": "google", "name": "google._domainkey.example.com", "records": []}],
        "selectors": list(selectors),
        "queried": 8,
        "wildcard": wildcard,
        "revoked_key_seen": revoked,
    }


def policy_payload(mta=(), tls=()):
    return {
        "mta_sts": {"records": list(mta), "status": "found" if mta else "not_found"},
        "tls_rpt": {"records": list(tls), "status": "found" if tls else "not_found"},
    }


def run_audit(spf=(), dmarc=(), dkim=None, policy=None, selector=None):
    return evaluate(
        "example.com",
        dns_payload(spf, dmarc),
        dkim if dkim is not None else dkim_payload(),
        policy if policy is not None else policy_payload(["v=STSv1; id=1"], ["v=TLSRPTv1; rua=mailto:t@example.com"]),
        selector=selector,
        checked_at="28 Nov 2026, 10:00 UTC",
    )


def titles(report):
    return [finding["title"] for finding in report["findings"]]


class ScoringTests(unittest.TestCase):
    def test_hardened_domain_scores_an_a(self):
        report = run_audit(spf=[GOOD_SPF], dmarc=[GOOD_DMARC])
        self.assertEqual(report["grade"], "A")
        self.assertEqual(report["score"], 100)
        self.assertEqual(report["counts"]["critical"], 0)

    def test_nothing_published_scores_an_f(self):
        report = run_audit(dkim=dkim_payload(selectors=()), policy=policy_payload())
        self.assertEqual(report["grade"], "F")
        self.assertLess(report["score"], 50)
        self.assertIn("No SPF record published", titles(report))
        self.assertIn("No DMARC record published", titles(report))
        self.assertEqual(report["counts"]["critical"], 2)

    def test_dmarc_none_is_reported_as_monitoring_only(self):
        report = run_audit(
            spf=[GOOD_SPF],
            dmarc=["v=DMARC1; p=none; rua=mailto:dmarc@example.com"],
        )
        self.assertLess(report["score"], 90)
        self.assertIn("DMARC policy is p=none (monitor only)", titles(report))

    def test_multiple_spf_records_are_critical(self):
        report = run_audit(spf=[GOOD_SPF, "v=spf1 include:other.example ~all"], dmarc=[GOOD_DMARC])
        self.assertIn("More than one SPF record", titles(report))
        # Duplicate SPF breaks authentication outright, so it must land well below an A.
        self.assertEqual(report["grade"], "C")

    def test_permissive_spf_all_is_critical(self):
        report = run_audit(spf=["v=spf1 include:example.com +all"], dmarc=[GOOD_DMARC])
        self.assertIn("SPF ends in +all", titles(report))

    def test_partial_dmarc_coverage_is_flagged(self):
        report = run_audit(
            spf=[GOOD_SPF],
            dmarc=["v=DMARC1; p=reject; rua=mailto:d@example.com; pct=50"],
        )
        self.assertIn("DMARC only applies to 50% of mail", titles(report))

    def test_missing_reports_are_only_an_advisory(self):
        report = run_audit(spf=[GOOD_SPF], dmarc=["v=DMARC1; p=reject"])
        self.assertIn("No DMARC aggregate reports requested", titles(report))
        self.assertGreaterEqual(report["score"], 90)

    def test_wildcard_dkim_is_never_scored_as_a_pass(self):
        report = run_audit(
            spf=[GOOD_SPF],
            dmarc=[GOOD_DMARC],
            dkim=dkim_payload(selectors=(), wildcard=True),
        )
        self.assertIn("Wildcard DKIM record with an empty key", titles(report))
        self.assertLess(report["score"], 100)

    def test_revoked_key_is_reported_not_passed(self):
        report = run_audit(
            spf=[GOOD_SPF],
            dmarc=[GOOD_DMARC],
            dkim=dkim_payload(selectors=(), revoked=True),
        )
        self.assertIn("DKIM key is published but revoked", titles(report))

    def test_findings_are_sorted_by_severity(self):
        report = run_audit(dkim=dkim_payload(selectors=()), policy=policy_payload())
        severities = [finding["severity"] for finding in report["findings"]]
        order = {"critical": 0, "warning": 1, "info": 2, "pass": 3}
        self.assertEqual(severities, sorted(severities, key=lambda value: order[value]))

    def test_every_record_suggestion_is_copy_ready(self):
        report = run_audit(dkim=dkim_payload(selectors=()), policy=policy_payload())
        self.assertTrue(report["fixable"])
        for finding in report["fixable"]:
            self.assertTrue(finding["record"].strip())


class NormalizeDomainTests(unittest.TestCase):
    def test_accepts_urls_addresses_and_case(self):
        self.assertEqual(normalize_domain("https://Mail.Example.COM/inbox"), "mail.example.com")
        self.assertEqual(normalize_domain("billing@example.com"), "example.com")
        self.assertEqual(normalize_domain("www.example.co.uk"), "example.co.uk")

    def test_rejects_junk(self):
        for value in ("", "   ", "not a domain", "http://", "-bad.com", "example"):
            self.assertIsNone(normalize_domain(value), value)


class AuditRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        web_app.app.config.update(
            TESTING=True,
            DATABASE=str(Path(self.temp_dir.name) / "audit-test.db"),
            UPLOAD_DIR=str(Path(self.temp_dir.name) / "uploads"),
            GA_MEASUREMENT_ID="",
        )
        web_app.init_db()
        self.client = web_app.app.test_client()

    def tearDown(self):
        web_app.app.config.update(GA_MEASUREMENT_ID="")
        self.temp_dir.cleanup()

    def test_page_without_query_renders_the_form(self):
        response = self.client.get("/audit")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Run audit", response.data)

    @patch("app.audit_domain")
    def test_report_renders_grade_and_share_link(self, audit_domain):
        audit_domain.return_value = run_audit(spf=[GOOD_SPF], dmarc=[GOOD_DMARC])
        response = self.client.get("/audit?domain=example.com")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"audit-grade-a", response.data)
        self.assertIn(b"/audit?domain=example.com", response.data)
        self.assertIn(b"Export PDF", response.data)

    @patch("app.audit_domain")
    def test_invalid_domain_shows_a_message(self, audit_domain):
        audit_domain.return_value = None
        response = self.client.get("/audit?domain=not%20a%20domain")
        self.assertIn(b"Enter a domain", response.data)

    @patch("app.audit_domain")
    def test_bad_selector_is_rejected_before_any_lookup(self, audit_domain):
        response = self.client.get("/audit?domain=example.com&selector=bad!!")
        self.assertIn(b"may only contain", response.data)
        audit_domain.assert_not_called()

    def test_csp_stays_strict_without_analytics(self):
        response = self.client.get("/audit")
        csp = response.headers["Content-Security-Policy"]
        self.assertNotIn("googletagmanager", csp)
        self.assertIn("script-src 'self'", csp)

    def test_csp_allows_analytics_when_configured(self):
        web_app.app.config.update(GA_MEASUREMENT_ID="G-TEST12345")
        response = self.client.get("/audit")
        csp = response.headers["Content-Security-Policy"]
        self.assertIn("https://www.googletagmanager.com", csp)
        self.assertIn("https://www.google-analytics.com", csp)
        self.assertIn(b'name="ga-measurement-id"', response.data)


if __name__ == "__main__":
    unittest.main()