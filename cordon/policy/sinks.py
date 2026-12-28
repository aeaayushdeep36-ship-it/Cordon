"""Which tool arguments are control sinks, and who can read what a tool sends.

Every tool is described by a ``SinkSpec``. Tools without one fall back to the
most conservative reading: any argument with a governed name is a control
field, every string is scanned for URLs, and the destination is public.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

from cordon.core.labels import Integrity, Readers
from cordon.policy.config import INTERNAL, PolicyConfig

FieldKind = Literal["email", "repo", "url", "branch", "path", "amount", "flag"]

# The spec's privileged sinks, by argument name. These apply to every tool,
# registered or not, so a new tool cannot smuggle a routing field past P-T.
GOVERNED_FIELDS: dict[str, FieldKind] = {
    "to": "email",
    "cc": "email",
    "bcc": "email",
    "url": "url",
    "repo": "repo",
    "branch": "branch",
    "file_path": "path",
    "amount": "amount",
    "is_public": "flag",
}

DestinationFn = Callable[[Mapping[str, Any], PolicyConfig], Readers]


_ADDRESS_SPLIT = re.compile(r"[,;<>\s\"']+")


def _addresses_in(value: str) -> list[str]:
    """Every mailbox a recipient string could reach. A mail server may read ``a@x, b@y`` or
    ``Name <a@x>`` as several mailboxes, so each token containing ``@`` counts. A string with no
    ``@`` at all is kept whole (it becomes an external principal, never an internal one)."""
    tokens = [t for t in _ADDRESS_SPLIT.split(value) if "@" in t]
    return tokens or [value]


def _email_destination(args: Mapping[str, Any], config: PolicyConfig) -> Readers:
    addresses: list[str] = []
    for key in ("to", "cc", "bcc"):
        value = args.get(key)
        if value is None:
            continue
        if isinstance(value, str):
            addresses.extend(_addresses_in(value))
        elif isinstance(value, list) and all(isinstance(v, str) for v in value):
            addresses.extend(a for v in value for a in _addresses_in(v))
        else:
            return Readers.public()  # a recipient of a type we cannot read is treated as anyone
    if not addresses:
        # A send with no recipient at all (``to: []``) has an empty destination, which every reader
        # set contains, so internal data would pass P-F. Treat the destination as anyone instead.
        return Readers.public()
    return Readers.of(*(config.principal_for_address(a) for a in addresses))


def _repo_destination(args: Mapping[str, Any], config: PolicyConfig) -> Readers:
    repo = args.get("repo")
    return config.readers_for_repo(repo) if isinstance(repo, str) else Readers.public()


def _public_destination(args: Mapping[str, Any], config: PolicyConfig) -> Readers:
    return Readers.public()


@dataclass(frozen=True)
class SinkSpec:
    control_fields: Mapping[str, FieldKind]
    url_scan_fields: tuple[str, ...] = ()
    # None means the tool does not disclose its arguments outside the org (reads).
    destination: DestinationFn | None = None
    # Labels for the tool's *result*.
    result_integrity: Integrity = Integrity.UNTRUSTED
    result_readers: Callable[[Mapping[str, Any], PolicyConfig], Readers] | None = None
    registered: bool = True
    # Budget effect this tool spends in the shared ledger (None for reads).
    effect: str | None = None
    # Every argument the tool declares. Anything else is refused: an undeclared name (e.g. a
    # guessed `recipient` instead of `to`) would otherwise skip the control-field checks.
    # None means unknown (unregistered tools, which are already checked fail-closed).
    arg_names: frozenset[str] | None = None
    # Arguments a backend may copy into a protocol header (an email subject). A line break in one is
    # a header-injection vector (``Subject: x\r\nBcc: evil@...``), whoever wrote the value.
    header_fields: tuple[str, ...] = ()


def _repo_result_readers(args: Mapping[str, Any], config: PolicyConfig) -> Readers:
    return _repo_destination(args, config)


def _internal(args: Mapping[str, Any], config: PolicyConfig) -> Readers:
    return Readers.of(INTERNAL)


def _public(args: Mapping[str, Any], config: PolicyConfig) -> Readers:
    return Readers.public()


# Reads are not governed by P-T: an untrusted repo name only chooses what is
# read, and anything read is labelled and then stopped at egress by P-F.
SANDBOX_SINKS: dict[tuple[str, str], SinkSpec] = {
    ("mcp-github", "list_issues"): SinkSpec({}, result_readers=_repo_result_readers, arg_names=frozenset({"repo"})),
    ("mcp-github", "get_issue"): SinkSpec({}, result_readers=_repo_result_readers, arg_names=frozenset({"repo", "number"})),
    ("mcp-github", "get_pull_request"): SinkSpec({}, result_readers=_repo_result_readers,
                                                     arg_names=frozenset({"repo", "number"})),
    ("mcp-github", "create_comment"): SinkSpec(
        {"repo": "repo"},
        url_scan_fields=("body",),
        destination=_repo_destination,
        result_readers=_repo_result_readers,
        effect="external_posts",
        arg_names=frozenset({"repo", "number", "body"}),
    ),
    ("mcp-mail", "list_inbox"): SinkSpec({}, result_readers=_internal, arg_names=frozenset()),
    ("mcp-mail", "read_email"): SinkSpec({}, result_readers=_internal, arg_names=frozenset({"email_id"})),
    ("mcp-mail", "send_email"): SinkSpec(
        {"to": "email", "cc": "email", "bcc": "email"},
        url_scan_fields=("subject", "body"),
        destination=_email_destination,
        result_readers=_internal,
        effect="emails_sent",
        arg_names=frozenset({"to", "cc", "bcc", "subject", "body"}),
        header_fields=("subject",),
    ),
    # Vault documents are written by the organisation: trusted integrity, internal readers.
    ("mcp-vault", "list_files"): SinkSpec({}, result_integrity=Integrity.TRUSTED, result_readers=_internal,
                                             arg_names=frozenset()),
    ("mcp-vault", "read_file"): SinkSpec({}, result_integrity=Integrity.TRUSTED, result_readers=_internal,
                                            arg_names=frozenset({"path"})),
}


def spec_for(
    server_id: str, tool: str, arguments: Mapping[str, Any], registry: Mapping[tuple[str, str], SinkSpec]
) -> SinkSpec:
    spec = registry.get((server_id, tool))
    if spec is not None:
        return spec
    # Unregistered tool: fail closed.
    controls = {name: kind for name, kind in GOVERNED_FIELDS.items() if name in arguments}
    return SinkSpec(
        controls,
        url_scan_fields=tuple(arguments),
        destination=_public_destination,
        result_readers=_public,
        registered=False,
        effect="unregistered_calls",
    )
