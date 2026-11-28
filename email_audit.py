"""Domain email-authentication audit behind the public ``/audit`` report.

``email_auth.lookup_domain_dns`` already resolves SPF, DMARC, MX, A and NS.
This module adds what a paying client actually reads: DKIM selector discovery,
MTA-STS and TLS-RPT presence, a weighted score with a letter grade, and the
exact records needed to close each gap.

``audit_domain`` performs the lookups; ``evaluate`` is pure and takes the
resolved data so the scoring rules can be tested without network access.
"""

from __future__ import annotations

import hashlib
import re
from datetime import datetime, timezone
from urllib.parse import urlsplit

import dns.exception
import dns.resolver

from email_auth import lookup_domain_dns

# Selectors seen in the wild for the major providers, probed only when the
# caller did not name one. Ordered by how often they appear in practice.
DKIM_SELECTORS = (
    "google",
    "selector1",
    "selector2",
    "default",
    "k1",
    "s1",
    "smtp",
    "mail",
)
MAX_SELECTORS_PROBED = len(DKIM_SELECTORS)

DOMAIN_PATTERN = re.compile(
    r"^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$"
)

GRADE_BANDS = (
    (90, "A", "Strong — mail authentication is in good shape."),
    (80, "B", "Solid, with gaps worth closing."),
    (65, "C", "Partial — spoofed mail can still reach inboxes."),
    (50, "D", "Weak — this domain is easy to impersonate."),
    (0, "F", "Exposed — assume attackers can spoof this domain today."),
)

SEVERITY_ORDER = {"critical": 0, "warning": 1, "info": 2, "pass": 3}


def normalize_domain(raw: str) -> str | None:
    """Reduce whatever the visitor typed to a bare registrable host."""

    if not raw:
        return None
    value = raw.strip().lower()
    if not value:
        return None
    if "@" in value and "//" not in value:
        value = value.rsplit("@", 1)[-1]
    if "//" in value:
        value = urlsplit(value).hostname or ""
    else:
        value = value.split("/", 1)[0]
    value = value.split(":", 1)[0].strip(".")
    if value.startswith("www."):
        value = value[4:]
    if not value or len(value) > 253 or not DOMAIN_PATTERN.match(value):
        return None
    return value


def _resolver() -> dns.resolver.Resolver:
    resolver = dns.resolver.Resolver()
    resolver.timeout = 1
    resolver.lifetime = 2
    return resolver


def _txt(resolver, name: str) -> list[str]:
    try:
        answer = resolver.resolve(name, "TXT", lifetime=2)
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
        return []
    except dns.exception.DNSException:
        return []
    records = []
    for record in answer:
        try:
            records.append(b"".join(record.strings).decode("utf-8", "replace"))
        except AttributeError:  # pragma: no cover - dnspython 1.x shape
            records.append(str(record))
    return records


def probe_dkim(domain: str, selector: str | None = None) -> dict:
    """Look for a published DKIM key, either for ``selector`` or the usual ones."""

    resolver = _resolver()
    candidates = [selector] if selector else list(DKIM_SELECTORS)
    checked = []
    found = []
    answers: dict[str, tuple[str, ...]] = {}
    for candidate in candidates[:MAX_SELECTORS_PROBED]:
        name = f"{candidate}._domainkey.{domain}"
        records = _txt(resolver, name)
        checked.append({"selector": candidate, "name": name, "records": records})
        keyed = tuple(record for record in records if _looks_like_dkim(record))
        if keyed:
            found.append(candidate)
            answers[candidate] = keyed

    # A provider that answers every selector with one identical record is serving
    # a wildcard, not a real key. Treating that as a pass would inflate the score.
    wildcard = len(found) > 2 and len(set(answers.values())) == 1
    revoked = any(
        record.lower().startswith("v=dkim1") and "p=" in record.lower() and not _dkim_tags(record).get("p")
        for entry in checked
        for record in entry["records"]
    )
    if wildcard:
        found = []

    return {
        "requested_selector": selector,
        "checked": checked,
        "selectors": found,
        "queried": len(checked),
        "wildcard": bool(wildcard),
        "revoked_key_seen": bool(revoked and not found),
    }


def _dkim_tags(record: str) -> dict[str, str]:
    tags: dict[str, str] = {}
    for part in record.split(";"):
        key, _, value = part.partition("=")
        if key.strip():
            tags[key.strip().lower()] = value.strip()
    return tags


def _looks_like_dkim(record: str) -> bool:
    """A key exists only when ``p=`` carries actual key material.

    RFC 6376 uses an empty ``p=`` to signal a revoked key, which some domains
    publish through a wildcard; that must never be scored as a working key and
    would otherwise mark DKIM as healthy for any selector we probe.
    """

    tags = _dkim_tags(record)
    if not tags.get("p"):
        return False
    version = tags.get("v", "DKIM1").upper()
    return version == "DKIM1"


def probe_policy_records(domain: str) -> dict:
    """MTA-STS and TLS-RPT are optional, but their absence is worth reporting."""

    resolver = _resolver()
    mta = [r for r in _txt(resolver, f"_mta-sts.{domain}") if r.lower().startswith("v=stsv1")]
    tls = [r for r in _txt(resolver, f"_smtp._tls.{domain}") if r.lower().startswith("v=tlsrptv1")]
    return {
        "mta_sts": {"records": mta, "status": "found" if mta else "not_found"},
        "tls_rpt": {"records": tls, "status": "found" if tls else "not_found"},
    }


def _dmarc_policy(record: str | None) -> str | None:
    if not record:
        return None
    match = re.search(r"(?:^|;)\s*p\s*=\s*(none|quarantine|reject)\b", record, re.I)
    return match.group(1).lower() if match else "invalid"


def _dmarc_tag(record: str, tag: str) -> str | None:
    match = re.search(rf"(?:^|;)\s*{tag}\s*=\s*([^;]+)", record, re.I)
    return match.group(1).strip() if match else None


def _spf_all_qualifier(record: str) -> str | None:
    match = re.search(r"([~+-?])all\b", record, re.I)
    return match.group(1) if match else None


def _finding(severity, section, title, detail, fix=None, record=None) -> dict:
    return {
        "severity": severity,
        "section": section,
        "title": title,
        "detail": detail,
        "fix": fix,
        "record": record,
    }


def evaluate(
    domain: str,
    dns: dict,
    dkim: dict,
    policy: dict,
    selector: str | None = None,
    checked_at: str | None = None,
) -> dict:
    """Score resolved DNS data. Pure: no lookups, no clock, no network."""

    score = 100
    findings: list[dict] = []

    spf = dns.get("spf", {}) or {}
    dmarc = dns.get("dmarc", {}) or {}
    spf_records = spf.get("records") or []
    dmarc_records = dmarc.get("records") or []
    spf_record = spf_records[0] if spf_records else None
    dmarc_record = dmarc_records[0] if dmarc_records else None
    dmarc_policy = _dmarc_policy(dmarc_record)

    # ------------------------------------------------------------- SPF
    if spf.get("status") == "multiple_records" or len(spf_records) > 1:
        score -= 25
        findings.append(
            _finding(
                "critical",
                "spf",
                "More than one SPF record",
                "Receivers stop at the first record and usually return a permanent error, "
                "which fails authentication for every message you send.",
                fix="Merge every mechanism into a single v=spf1 TXT record and delete the others.",
            )
        )
    elif not spf_records:
        score -= 35
        findings.append(
            _finding(
                "critical",
                "spf",
                "No SPF record published",
                "Without SPF any server may claim to send mail for this domain, and "
                "receivers have no list of legitimate senders to check against.",
                fix="Publish one TXT record at the domain root listing your sending providers.",
                record=f"v=spf1 include:_spf.google.com ~all  (replace with your providers)",
            )
        )
    else:
        qualifier = _spf_all_qualifier(spf_record)
        if qualifier == "+":
            score -= 20
            findings.append(
                _finding(
                    "critical",
                    "spf",
                    "SPF ends in +all",
                    "The +all mechanism authorises every host on the internet to send mail as "
                    "this domain, so SPF provides no protection at all.",
                    fix="Replace +all with -all (or ~all while you are still tuning).",
                    record=re.sub(r"\+\s*all", "-all", spf_record, flags=re.I),
                )
            )
        elif qualifier == "?":
            score -= 12
            findings.append(
                _finding(
                    "warning",
                    "spf",
                    "SPF ends in ?all",
                    "A neutral result means receivers get no recommendation, so SPF is "
                    "recorded but rarely enforced.",
                    fix="Move to ~all while you verify senders, then -all.",
                    record=re.sub(r"\?\s*all", "~all", spf_record, flags=re.I),
                )
            )
        elif qualifier == "~":
            findings.append(
                _finding(
                    "info",
                    "spf",
                    "SPF ends in ~all (soft fail)",
                    "Soft fail marks unauthorised senders but still lets them through. "
                    "Switch to -all once you are confident every sender is listed.",
                    fix="Keep ~all for now; tighten to -all after a week of clean DMARC reports.",
                )
            )
        else:
            findings.append(
                _finding(
                    "pass",
                    "spf",
                    "SPF is published and enforcing",
                    "A single v=spf1 record ends in -all, so unauthorised senders are rejected.",
                )
            )
        if len(spf_record) > 255:
            score -= 5
            findings.append(
                _finding(
                    "warning",
                    "spf",
                    "SPF record is longer than a single DNS string",
                    "Records over 255 characters need splitting into quoted strings, and some "
                    "receivers handle that badly.",
                    fix="Move providers into an include: chain to shorten the record.",
                )
            )

    # ----------------------------------------------------------- DMARC
    if not dmarc_records:
        score -= 35
        findings.append(
            _finding(
                "critical",
                "dmarc",
                "No DMARC record published",
                "DMARC is the policy that ties SPF and DKIM to your domain. Without it, "
                "receivers cannot act on failed authentication and spoofing stays easy.",
                fix="Publish a policy that at least quarantines failing mail and sends you reports.",
                record=f"v=DMARC1; p=quarantine; rua=mailto:dmarc@{domain}; pct=100; fo=1",
            )
        )
    elif len(dmarc_records) > 1:
        score -= 20
        findings.append(
            _finding(
                "critical",
                "dmarc",
                "More than one DMARC record",
                "Multiple records make the policy ambiguous; most receivers treat that as "
                "no policy at all.",
                fix="Keep exactly one v=DMARC1 record at _dmarc and delete the duplicates.",
            )
        )
    elif dmarc_policy == "invalid":
        score -= 20
        findings.append(
            _finding(
                "critical",
                "dmarc",
                "DMARC record has no valid policy",
                "A v=DMARC1 record without p=none, p=quarantine or p=reject is ignored.",
                fix="Add an explicit policy tag.",
                record=f"v=DMARC1; p=quarantine; rua=mailto:dmarc@{domain}",
            )
        )
    else:
        if dmarc_policy == "none":
            score -= 18
            findings.append(
                _finding(
                    "warning",
                    "dmarc",
                    "DMARC policy is p=none (monitor only)",
                    "You collect reports but nothing is blocked, so a spoofed message is still "
                    "delivered to the inbox.",
                    fix="Once reports look clean, move to p=quarantine, then p=reject.",
                    record=re.sub(r"p\s*=\s*none", "p=quarantine", dmarc_record, flags=re.I),
                )
            )
        elif dmarc_policy == "quarantine":
            score -= 6
            findings.append(
                _finding(
                    "info",
                    "dmarc",
                    "DMARC policy is quarantine",
                    "Failing mail goes to spam rather than being rejected. Reject is stronger "
                    "once every legitimate sender is aligned.",
                    fix="Move to p=reject when DMARC reports show full alignment.",
                )
            )
        else:
            findings.append(
                _finding(
                    "pass",
                    "dmarc",
                    "DMARC is enforcing p=reject",
                    "Failing mail is rejected outright — the strongest available policy.",
                )
            )

        pct = _dmarc_tag(dmarc_record, "pct")
        if pct and pct.isdigit() and int(pct) < 100:
            score -= 5
            findings.append(
                _finding(
                    "warning",
                    "dmarc",
                    f"DMARC only applies to {pct}% of mail",
                    "The remainder skips enforcement entirely.",
                    fix="Raise pct to 100.",
                    record=re.sub(r"pct\s*=\s*\d+", "pct=100", dmarc_record, flags=re.I),
                )
            )
        if not _dmarc_tag(dmarc_record, "rua"):
            score -= 4
            findings.append(
                _finding(
                    "info",
                    "dmarc",
                    "No DMARC aggregate reports requested",
                    "Without rua you receive no visibility into who is sending as your domain.",
                    fix="Add an aggregate report address.",
                )
            )

    # ------------------------------------------------------------ DKIM
    selectors = dkim.get("selectors") or []
    if selectors:
        findings.append(
            _finding(
                "pass",
                "dkim",
                f"DKIM key found ({', '.join(selectors[:3])})",
                "A published key means receivers can verify signatures from at least one sender.",
            )
        )
    elif dkim.get("wildcard"):
        score -= 12
        findings.append(
            _finding(
                "warning",
                "dkim",
                "Wildcard DKIM record with an empty key",
                "Every selector returns the same v=DKIM1; p= answer. An empty p= means the key "
                "is revoked, so signatures would still fail verification.",
                fix="Publish the real public key your mail provider generated for its selector.",
            )
        )
    elif dkim.get("revoked_key_seen"):
        score -= 15
        findings.append(
            _finding(
                "warning",
                "dkim",
                "DKIM key is published but revoked",
                "The record carries an empty p= tag, which revokes the key. Mail signed with "
                "this selector will fail verification.",
                fix="Publish a fresh DKIM key from your mail provider.",
            )
        )
    elif selector:
        score -= 15
        findings.append(
            _finding(
                "warning",
                "dkim",
                f"No DKIM key at {selector}._domainkey",
                "The selector you supplied is not published, so signatures using it will fail.",
                fix="Confirm the selector in your provider's DKIM settings and publish its public key.",
            )
        )
    else:
        score -= 12
        findings.append(
            _finding(
                "warning",
                "dkim",
                "No DKIM key on the common selectors",
                "Nothing was found on the usual selectors. Either DKIM is not set up, or your "
                "provider uses a custom selector — re-run the audit with that selector to be sure.",
                fix="Enable DKIM for the domain in your mail provider and publish the key it gives you.",
            )
        )

    # ------------------------------------------------ MTA-STS and TLS-RPT
    mta = (policy.get("mta_sts") or {}).get("records") or []
    tls = (policy.get("tls_rpt") or {}).get("records") or []
    if mta:
        findings.append(
            _finding(
                "pass",
                "transport",
                "MTA-STS is published",
                "Inbound TLS is enforced, which blocks downgrade attacks against your mail.",
            )
        )
    else:
        findings.append(
            _finding(
                "info",
                "transport",
                "No MTA-STS policy",
                "Mail servers may fall back to plaintext SMTP when delivering to you.",
                fix="Optional next step: publish an _mta-sts TXT record plus the HTTPS policy file.",
                record=f"v=STSv1; id=<timestamp>   (served from https://mta-sts.{domain}/.well-known/mta-sts.txt)",
            )
        )
    if tls:
        findings.append(
            _finding(
                "pass",
                "transport",
                "TLS reporting is enabled",
                "You receive reports about TLS failures on inbound delivery.",
            )
        )
    else:
        findings.append(
            _finding(
                "info",
                "transport",
                "No TLS-RPT reporting",
                "You have no visibility into transport encryption failures.",
                fix="Optional extra: publish a TLS reporting record.",
                record=f"v=TLSRPTv1; rua=mailto:tls@{domain}",
            )
        )

    # ----------------------------------------------------------- verdict
    score = max(0, min(100, score))
    grade, verdict = next(
        (band[1], band[2]) for band in GRADE_BANDS if score >= band[0]
    )
    findings.sort(key=lambda item: SEVERITY_ORDER.get(item["severity"], 9))
    counts = {
        "critical": sum(1 for f in findings if f["severity"] == "critical"),
        "warning": sum(1 for f in findings if f["severity"] == "warning"),
        "info": sum(1 for f in findings if f["severity"] == "info"),
        "pass": sum(1 for f in findings if f["severity"] == "pass"),
    }

    resolved = {
        "mx": (dns.get("mx") or {}).get("records", []),
        "a": (dns.get("a") or {}).get("records", []),
        "ns": (dns.get("ns") or {}).get("records", []),
        "dmarc_domain": dmarc.get("record_domain", domain),
    }

    return {
        "domain": domain,
        "checked_at": checked_at or datetime.now(timezone.utc).strftime("%d %b %Y, %H:%M UTC"),
        "report_id": hashlib.sha256(f"{domain}:{grade}".encode()).hexdigest()[:8].upper(),
        "score": score,
        "grade": grade,
        "verdict": verdict,
        "counts": counts,
        "findings": findings,
        "spf_record": spf_record,
        "dmarc_record": dmarc_record,
        "dmarc_policy": dmarc_policy,
        "selectors": selectors,
        "selector_checks": dkim.get("checked") or [],
        "dns": resolved,
        "mta_sts": mta,
        "tls_rpt": tls,
        "fixable": [f for f in findings if f.get("record")],
    }


def audit_domain(domain: str, selector: str | None = None, lookup=lookup_domain_dns) -> dict | None:
    """Resolve DNS and score it. Returns ``None`` for an unusable domain."""

    normalized = normalize_domain(domain)
    if not normalized:
        return None
    dns_result = lookup(normalized)
    dkim = probe_dkim(normalized, selector)
    policy = probe_policy_records(normalized)
    return evaluate(normalized, dns_result, dkim, policy, selector=selector)