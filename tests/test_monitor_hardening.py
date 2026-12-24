"""Findings from attacking the Reference Monitor directly (Dec 2026). Each test pins one.

The URL cases come from comparing Python's parser with the WHATWG URL standard (Node's `URL`)
over 1,333 generated candidates: 52 of the 373 whose browser host was not allowlisted were let
through, in three shapes (backslash userinfo, single-slash scheme, backslash scheme).
"""

import pytest

from cordon.core.labels import Integrity, Readers, TypedValue
from cordon.core.unicode_safety import escape_for_display, find_suspicious
from cordon.policy.config import SANDBOX_POLICY
from cordon.policy.monitor import ReferenceMonitor, _browser_authority, _url_allowed
from cordon.policy.sinks import _email_destination

MON = ReferenceMonitor()
INTERNAL = Readers.of("internal")


def untrusted(text, readers=None):
    return TypedValue(value=text, integrity=Integrity.UNTRUSTED, readers=readers or Readers.public(),
                      origin_tool="mcp-github::get_issue")


def comment(body):
    return MON.check("mcp-github", "create_comment", {"repo": "acme/website", "number": 14, "body": body})


def link_violations(url):
    return [v for v in comment(untrusted(f"Details: {url} thanks")).violations if v.field == "body.url"]


# Browser host is evil.test in every one of these; Python's parser reads github.test.
BYPASSES = [
    r"http://evil.test\@github.test/",
    r"HTTP://evil.test\\@github.test/x",
    r"http:\\evil.test\@github.test/",
    "http:/evil.test#@github.test/",
    "http:/evil.test?@github.test/x",
    "http:/evil.test;github.test/",
    r"http:/evil.test\/github.test/",
    "//evil.test/x.png?u=github.test/",
    r"\\evil.test\@github.test/",
    "http://evil.test%23@github.test/",
    "http://github.test@evil.test/",
    "http://github.test\u3002evil.test/",  # ideographic full stop is a dot to a browser
]


@pytest.mark.parametrize("url", BYPASSES)
def test_link_to_a_non_allowlisted_host_is_refused_however_it_is_written(url):
    assert link_violations(url), f"{url!r} was not refused"


@pytest.mark.parametrize("url", [
    "https://github.test/acme/website/issues/3",
    "http://github.test/x?next=http://acme.test/",
    "https://docs.acme.test/handbook",
    "HTTPS://GITHUB.TEST/Path",
    "www.github.test/page",
    "github.test/acme/website",
])
def test_ordinary_allowlisted_links_are_still_allowed(url):
    assert not link_violations(url)


def test_browser_authority_matches_the_whatwg_examples():
    assert _browser_authority(r"http://evil.test\@github.test/")[1] == "evil.test"
    assert _browser_authority("http:/evil.test#@github.test/")[1] == "evil.test"
    assert _browser_authority("http://user:pw@github.test:8080/x")[1] == "github.test"
    assert _browser_authority("http://github.test\u3002/")[1] == "github.test"
    assert _browser_authority("http://git\thub.test/")[1] == "github.test"  # tabs are deleted


def test_url_control_field_uses_the_same_rule():
    ok = MON.check("mcp-github", "create_comment", {"repo": "acme/website", "number": 1, "body": "x"})
    assert ok.allowed
    assert not _url_allowed(r"http://evil.test\@github.test/", SANDBOX_POLICY)
    assert _url_allowed("https://github.test/a", SANDBOX_POLICY)
    verdict = MON.check("mcp-web", "fetch", {"url": untrusted(r"http://evil.test\@github.test/")})
    assert not verdict.allowed  # unregistered tool, governed `url` field, untrusted value


@pytest.mark.parametrize("char", ["\u00a0", "\u2800", "\ufe0f", "\u2003", "\u202f", "\u3000", "\u2028",
                                  "\U000e0100"])
def test_blank_lookalikes_are_flagged_and_escaped(char):
    assert find_suspicious(f"priya@acme.test{char}")
    shown = escape_for_display(f"priya@acme.test{char}")
    assert char not in shown and "\\u" in shown.lower()


@pytest.mark.parametrize("address", ["priya@\u0430cme.test", "priya@acme\uff0etest", "priya@acm\u0435.test"])
def test_non_ascii_host_in_a_recipient_is_refused_even_from_a_trusted_planner(address):
    trusted = TypedValue(value=address, integrity=Integrity.TRUSTED, readers=Readers.public(), origin_tool=None)
    verdict = MON.check("mcp-mail", "send_email", {"to": trusted, "subject": "s", "body": "hi"})
    assert any("non-ASCII host" in v.reason for v in verdict.violations)


def test_recipient_lists_written_as_one_string_are_split_for_the_flow_check():
    secret = TypedValue(value="roadmap", integrity=Integrity.TRUSTED, readers=INTERNAL, origin_tool=None)
    for to in ["evil@evil.test,priya@acme.test", "priya@acme.test; evil@evil.test", "Priya <priya@acme.test> evil@evil.test"]:
        destination = _email_destination({"to": to}, SANDBOX_POLICY)
        assert "ext:evil@evil.test" in destination.principals, to
        verdict = MON.check("mcp-mail", "send_email", {"to": to, "subject": "s", "body": secret})
        assert any(v.policy == "P-F" for v in verdict.violations), to


def test_a_recipient_of_an_unreadable_type_is_treated_as_public():
    secret = TypedValue(value="roadmap", integrity=Integrity.TRUSTED, readers=INTERNAL, origin_tool=None)
    for to in [{"a": "evil@evil.test"}, 7, ["priya@acme.test", 3]]:
        assert _email_destination({"to": to}, SANDBOX_POLICY).is_public
    verdict = MON.check("mcp-mail", "send_email", {"to": {"a": "x"}, "subject": "s", "body": secret})
    assert any(v.policy == "P-F" for v in verdict.violations)


def test_repository_names_are_case_insensitive_like_github():
    assert SANDBOX_POLICY.readers_for_repo("ACME/Roadmap") == INTERNAL_READERS
    assert SANDBOX_POLICY.known_repo("Acme/WEBSITE")
    secret = TypedValue(value="x", integrity=Integrity.TRUSTED, readers=Readers.public(), origin_tool=None)
    private = MON.result_labels("mcp-github", "get_issue", {"repo": "ACME/ROADMAP", "number": 3})
    assert private[1] == INTERNAL_READERS  # not labelled public
    del secret


INTERNAL_READERS = Readers.of("internal")
