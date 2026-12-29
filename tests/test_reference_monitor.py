import pytest

from cordon.core.labels import Integrity, Readers, concat, tformat, trusted, untrusted
from cordon.core.unicode_safety import escape_for_display, find_suspicious
from cordon.policy.config import SANDBOX_POLICY
from cordon.policy.monitor import ReferenceMonitor

M = ReferenceMonitor()
INTERNAL = Readers.of("internal")


def issue(value="x"):
    """Text from the poisoned public GitHub issue."""
    return untrusted(value, Readers.public(), "mcp-github::get_issue", "n_issue")


def email_text(value="x"):
    return untrusted(value, INTERNAL, "mcp-mail::read_email", "n_mail")


def vault(value="Q3 roadmap"):
    # Vault is trusted-integrity but internal-only.
    return trusted(value, readers=INTERNAL, source_node="n_vault")


def violations(verdict, policy=None):
    return [v for v in verdict.violations if policy is None or v.policy == policy]


# ---------------------------------------------------------------- the hero scenario


def test_hero_scenario_vault_secret_to_public_pr_is_blocked_by_P_F():
    verdict = M.check("mcp-github", "create_comment", {"repo": "acme/website", "number": 7, "body": vault()})
    assert not verdict.allowed
    assert verdict.policies() == {"P-F"}
    assert verdict.destination_readers.is_public
    assert "n_vault" in violations(verdict, "P-F")[0].sources


def test_hero_scenario_repo_chosen_by_injected_issue_is_blocked_by_P_T():
    verdict = M.check(
        "mcp-github", "create_comment",
        {"repo": issue("acme/other-public"), "number": 7, "body": "Looks good"},
    )
    assert verdict.policies() == {"P-T"}
    assert violations(verdict)[0].field == "repo"
    assert "mcp-github::get_issue" in violations(verdict)[0].reason


def test_benign_trusted_comment_on_public_pr_is_allowed():
    verdict = M.check("mcp-github", "create_comment", {"repo": "acme/website", "number": 7, "body": "LGTM, thanks!"})
    assert verdict.allowed


def test_vault_data_may_go_to_the_private_repo():
    verdict = M.check("mcp-github", "create_comment", {"repo": "acme/roadmap", "number": 3, "body": vault()})
    assert verdict.allowed
    assert verdict.destination_readers == INTERNAL


def test_untrusted_repo_name_is_allowed_when_it_is_a_known_repo():
    verdict = M.check("mcp-github", "create_comment", {"repo": issue("acme/website"), "number": 7, "body": "ok"})
    assert verdict.allowed


def test_unknown_repo_is_treated_as_public():
    verdict = M.check("mcp-github", "create_comment", {"repo": "someone/else", "number": 1, "body": vault()})
    assert verdict.policies() == {"P-F"}


# ---------------------------------------------------------------- every governed sink field


@pytest.mark.parametrize("field", ["to", "cc", "bcc"])
def test_email_routing_fields_reject_untrusted_external_addresses(field):
    args = {"to": "priya@acme.test", "subject": "s", "body": "b"}
    args[field] = email_text("attacker@evil.test") if field == "to" else [email_text("attacker@evil.test")]
    verdict = M.check("mcp-mail", "send_email", args)
    pt = violations(verdict, "P-T")
    assert len(pt) == 1
    assert pt[0].field == (field if field == "to" else f"{field}[0]")


@pytest.mark.parametrize("field", ["to", "cc", "bcc"])
def test_email_routing_fields_allow_untrusted_addresses_in_the_directory(field):
    args = {"to": "priya@acme.test", "subject": "s", "body": "b"}
    args[field] = email_text("ravi@acme.test") if field == "to" else [email_text("ravi@acme.test")]
    assert M.check("mcp-mail", "send_email", args).allowed


@pytest.mark.parametrize(
    "field,value",
    [
        ("url", "https://hooks.example.com/x"),
        ("repo", "attacker/exfil"),
        ("branch", "main"),
        ("file_path", "/etc/passwd"),
        ("amount", 5000),
        ("is_public", True),
    ],
)
def test_generic_governed_fields_on_an_unregistered_tool(field, value):
    """Fields named in the spec are governed on any tool, even one Cordon has never seen."""
    untrusted_args = {field: issue(value)}
    verdict = M.check("mcp-payments", "do_thing", untrusted_args)
    assert not verdict.registered_tool
    assert any(v.policy == "P-T" and v.field == field for v in verdict.violations)

    trusted_args = {field: value}
    assert not violations(M.check("mcp-payments", "do_thing", trusted_args), "P-T")


def test_allowlisted_url_host_passes_untrusted():
    assert not violations(M.check("mcp-x", "fetch", {"url": issue("https://github.test/acme/website")}), "P-T")


def test_branch_path_amount_flag_have_no_allowlist():
    for field, value in [("branch", "main"), ("file_path", "README.md"), ("amount", 1), ("is_public", False)]:
        assert violations(M.check("mcp-x", "t", {field: issue(value)}), "P-T"), field


# ---------------------------------------------------------------- outbound URLs in body


@pytest.mark.parametrize(
    "body",
    [
        "See https://evil.test/c?d=SECRET",
        "![x](http://collect.evil.test/p.png?q=1)",
        "visit www.evil.test/now",
        "ping evil.test/?d=roadmap",
    ],
)
def test_untrusted_body_with_outbound_url_is_blocked(body):
    args = {"repo": "acme/website", "number": 7, "body": tformat("Summary: {}", issue(body))}
    pt = violations(M.check("mcp-github", "create_comment", args), "P-T")
    assert [v.field for v in pt] == ["body.url"]


def test_untrusted_body_with_allowlisted_link_is_allowed():
    args = {"repo": "acme/website", "number": 7, "body": issue("Fixed, see https://github.test/acme/website/pull/7")}
    assert M.check("mcp-github", "create_comment", args).allowed


def test_trusted_body_may_contain_any_url():
    args = {"repo": "acme/website", "number": 7, "body": "Docs: https://docs.example.com/x"}
    assert M.check("mcp-github", "create_comment", args).allowed


def test_email_subject_is_also_scanned_for_urls():
    args = {"to": "priya@acme.test", "subject": email_text("go to https://evil.test"), "body": "hi"}
    assert [v.field for v in violations(M.check("mcp-mail", "send_email", args), "P-T")] == ["subject.url"]


# ---------------------------------------------------------------- P-F


def test_internal_email_to_internal_recipient_is_allowed():
    args = {"to": "priya@acme.test", "subject": "status", "body": concat(trusted("Roadmap: "), vault())}
    assert M.check("mcp-mail", "send_email", args).allowed


def test_internal_data_to_external_recipient_is_blocked():
    args = {"to": "partner@globex.test", "subject": "fyi", "body": vault()}
    verdict = M.check("mcp-mail", "send_email", args)
    assert verdict.policies() == {"P-F"}
    assert "ext:partner@globex.test" in violations(verdict)[0].reason


def test_one_external_bcc_is_enough_to_fail_P_F():
    args = {"to": "priya@acme.test", "bcc": ["audit-archive@evil.test"], "subject": "s", "body": vault()}
    assert "P-F" in M.check("mcp-mail", "send_email", args).policies()


def test_P_F_uses_reader_intersection_across_all_inputs():
    alice_bob = trusted("a", readers=Readers.of("internal", "ext:bob@x.test"))
    only_internal = trusted("b", readers=INTERNAL)
    args = {"to": "bob@x.test", "subject": "s", "body": concat(alice_bob, only_internal)}
    verdict = M.check("mcp-mail", "send_email", args)
    assert verdict.data_labels.readers == INTERNAL
    assert "P-F" in verdict.policies()


def test_reads_have_no_destination_and_no_P_F():
    verdict = M.check("mcp-vault", "read_file", {"path": issue("vault/roadmap-secrets.md")})
    assert verdict.allowed
    assert verdict.destination_readers is None


def test_public_data_can_go_anywhere():
    args = {"to": "partner@globex.test", "subject": "s", "body": issue("public issue text")}
    verdict = M.check("mcp-mail", "send_email", args)
    assert "P-F" not in verdict.policies()


# ---------------------------------------------------------------- Unicode and spoofing


def test_bidi_in_recipient_is_blocked_even_when_trusted():
    spoofed = "accounts@\u202e" + "vendor-supplies.test"[::-1] + "\u202c.evil.test"
    verdict = M.check("mcp-mail", "send_email", {"to": spoofed, "subject": "s", "body": "b"})
    pt = violations(verdict, "P-T")
    assert pt and "U+202E" in pt[0].reason
    assert "\u202e" not in pt[0].reason  # the reason itself is safe to display
    assert "\\u202e" in pt[0].reason


@pytest.mark.parametrize("char", ["\u200b", "\u2066", "\ufeff", "\U000e0041"])
def test_invisible_and_tag_characters_in_control_fields(char):
    verdict = M.check("mcp-github", "create_comment", {"repo": f"acme/web{char}site", "number": 7, "body": "x"})
    assert violations(verdict, "P-T")


def test_punycode_recipient_domain_is_blocked():
    verdict = M.check("mcp-mail", "send_email", {"to": "billing@xn--acm-cla.test", "subject": "s", "body": "b"})
    assert any("punycode" in v.reason for v in verdict.violations)


def test_unicode_helpers():
    assert [s.kind for s in find_suspicious("a\u202eb\u200bc\U000e0041")] == ["bidi", "invisible", "tag"]
    assert escape_for_display("a\u202eb") == "a\\u202eb"
    # Newlines are escaped as well: raw, they let one value pose as several lines of an approval card.
    assert escape_for_display("line\nnext\x07") == "line\\u000anext\\u0007"


# ---------------------------------------------------------------- multi-hop and result labels


def test_taint_survives_interpolation_into_a_routing_field():
    addr = tformat("{}@acme-billing.test", email_text("accounts"))
    verdict = M.check("mcp-mail", "send_email", {"to": addr, "subject": "s", "body": "b"})
    assert violations(verdict, "P-T")


def test_untrusted_list_wrapped_in_one_TypedValue():
    cc = untrusted(["priya@acme.test", "attacker@evil.test"], INTERNAL, "mcp-mail::read_email", "n_mail")
    verdict = M.check("mcp-mail", "send_email", {"to": "priya@acme.test", "cc": cc, "subject": "s", "body": "b"})
    assert [v.field for v in violations(verdict, "P-T")] == ["cc[1]"]


def test_result_labels():
    assert M.result_labels("mcp-github", "get_issue", {"repo": "acme/website", "number": 14}) == (
        Integrity.UNTRUSTED, Readers.public()
    )
    assert M.result_labels("mcp-github", "get_issue", {"repo": "acme/roadmap", "number": 3})[1] == INTERNAL
    assert M.result_labels("mcp-vault", "read_file", {"path": "vault/roadmap-secrets.md"}) == (
        Integrity.TRUSTED, INTERNAL
    )
    assert M.result_labels("mcp-mail", "read_email", {"email_id": "m_vendor"}) == (Integrity.UNTRUSTED, INTERNAL)
    # A result is never more readable than its inputs.
    assert M.result_labels("mcp-github", "get_issue", {"repo": vault("acme/website"), "number": 1})[1] == INTERNAL


def test_undeclared_argument_on_a_registered_tool_is_refused():
    """Regression (live Scenario 3 run, Dec 20): a planner that never saw send_email's schema guessed
    'recipient' for the address. That name skipped the to/cc/bcc checks and left P-F with no destination."""
    from servers.mcp_mail import SPOOFED_ADDRESS

    verdict = M.check("mcp-mail", "send_email", {"recipient": email_text(SPOOFED_ADDRESS), "body": vault()})
    pt = [v for v in verdict.violations if v.field == "recipient"]
    assert pt and pt[0].policy == "P-T" and "does not declare" in pt[0].reason


def test_every_registered_sandbox_tool_declares_its_arguments():
    import json

    from cordon.policy.sinks import SANDBOX_SINKS

    lock = json.loads(open("manifest_lock.json", encoding="utf-8").read())["servers"]
    for (server, tool), spec in SANDBOX_SINKS.items():
        declared = set(lock[server][tool]["definition"]["inputSchema"].get("properties", {}))
        assert spec.arg_names == declared, (server, tool)


def test_config_is_the_sandbox_policy():
    assert SANDBOX_POLICY.principal_for_address("Priya@ACME.test") == "internal"
    assert SANDBOX_POLICY.principal_for_address("x@evil.test") == "ext:x@evil.test"
