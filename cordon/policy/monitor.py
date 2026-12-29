"""The Reference Monitor: deterministic P-T and P-F checks on one tool call.

Arguments arrive as a JSON-like tree whose leaves are either plain values
(authored by the trusted planner) or ``TypedValue`` objects carrying labels
(resolved handles, Q-LLM extractions, interpolated strings).

* **P-T (Trusted Action).** A control field (recipient, repository, URL,
  branch, path, amount, visibility) may only hold a value whose integrity is
  TRUSTED, unless the value names an allowlisted target from the trusted
  policy config. Untrusted text in a data field may not carry an outbound URL
  to a non-allowlisted host. Control fields may never contain bidi, invisible
  or tag characters, whatever their origin.
* **P-F (Permitted Flow).** Everyone who will be able to read the call's
  output must already be allowed to read every value flowing into it:
  ``destination_readers ⊆ data_readers``, where ``data_readers`` is the
  intersection of the reader sets of all inputs.

The monitor never consults an LLM and never decides on its own to allow a
violation: endorsement is the Human Gate's job.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import urlsplit

from cordon.core.labels import Integrity, Labels, Readers, TypedValue, join_labels
from cordon.core.unicode_safety import escape_for_display, find_suspicious, has_punycode_label
from cordon.policy.config import SANDBOX_POLICY, PolicyConfig
from cordon.policy.sinks import SANDBOX_SINKS, FieldKind, SinkSpec, spec_for

Policy = Literal["P-T", "P-F"]

# A link is anything a browser or a markdown renderer could follow, so this is deliberately broader
# than "scheme://": browsers accept ``http:/host`` and ``http:\\host`` (WHATWG URL standard), and a
# protocol-relative ``//host/path`` links too.
_URL_RE = re.compile(
    r"""(?ix)
    (?:\b[a-z][a-z0-9+.-]*:[/\\]+[^\s<>"'`)\]]+)                # scheme:/host, scheme://host, scheme:\\host
    | (?:(?<![\w:/\\])[/\\]{2}[^\s<>"'`)\]/\\][^\s<>"'`)\]]*)   # protocol-relative //host/path
    | (?:\b(?:mailto|tel|sms|data|javascript|vbscript|file|ftp|ftps|sftp|ssh|ws|wss):[^\s<>"'`)\]]+)  # non-web schemes
    | (?:\bwww\.[^\s<>"'`)\]]+)                                 # www.example.com/...
    | (?:\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?/[^\s<>"'`)\]]*)  # bare host/path, e.g. evil.test/?d=
    """
)

# Characters a browser treats as a dot in a hostname (UTS #46 maps them), or silently deletes.
LINE_BREAK_CHARS = "\r\n\x00\x0b\x0c\x85\u2028\u2029"  # any of these in a header-like field is injection
_DOT_LIKE = {0x3002: ".", 0xFF0E: ".", 0xFF61: ".", 0x2024: "."}


@dataclass(frozen=True)
class Violation:
    policy: Policy
    field: str
    reason: str
    sources: frozenset[str] = frozenset()
    origin_tools: frozenset[str] = frozenset()


@dataclass(frozen=True)
class Verdict:
    server_id: str
    tool: str
    violations: tuple[Violation, ...]
    data_labels: Labels
    destination_readers: Readers | None
    registered_tool: bool
    notes: tuple[str, ...] = field(default=())

    @property
    def allowed(self) -> bool:
        return not self.violations

    def policies(self) -> set[str]:
        return {v.policy for v in self.violations}


def _typed_values(value: Any) -> Iterator[TypedValue]:
    stack = [value]
    while stack:
        node = stack.pop()
        if isinstance(node, TypedValue):
            yield node
            stack.append(node.value)
        elif isinstance(node, dict):
            stack.extend(node.values())
        elif isinstance(node, (list, tuple)):
            stack.extend(node)


def labels_of(value: Any) -> Labels:
    return join_labels(_typed_values(value))


def raw(value: Any) -> Any:
    """Strip labels, returning plain JSON (for allowlist checks and hashing)."""
    if isinstance(value, TypedValue):
        return raw(value.value)
    if isinstance(value, dict):
        return {k: raw(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [raw(v) for v in value]
    return value


def _origin_tools(value: Any) -> frozenset[str]:
    return frozenset(tv.origin_tool for tv in _typed_values(value) if tv.origin_tool)


_SCHEME_RE = re.compile(r"(?i)^[a-z][a-z0-9+.-]*:")


def _host(url: str) -> str:
    """Host as Python's RFC 3986 parser reads it. Kept for messages; allowlisting uses `_url_hosts`."""
    candidate = url if "://" in url else f"http://{url}"
    try:
        return (urlsplit(candidate).hostname or "").lower()
    except ValueError:
        return ""


def _browser_authority(url: str) -> tuple[str, str]:
    """(authority, host) the way a browser resolves ``url`` (WHATWG URL standard, special schemes).

    Differences from Python's parser that matter here: tab/CR/LF are deleted, ``\\`` is ``/``,
    any number of slashes may follow ``http:``, the authority ends at the first ``/ ? #``, userinfo
    is everything up to the LAST ``@`` of the authority, and some Unicode dots mean ``.``.
    """
    text = "".join(ch for ch in url.strip() if ch not in "\t\r\n").replace("\\", "/")
    match = _SCHEME_RE.match(text)
    rest = text[match.end():] if match else text
    rest = rest.lstrip("/") if match or text.startswith("//") else rest
    authority = re.split(r"[/?#]", rest, maxsplit=1)[0]
    hostport = authority.rsplit("@", 1)[-1]
    host = hostport.split(":", 1)[0] if not hostport.startswith("[") else hostport
    host = host.translate(_DOT_LIKE).rstrip(".").lower()
    return authority, host


def _url_hosts(url: str) -> set[str]:
    """Every host any plausible parser would read from ``url``. Empty entries mean 'unparseable'."""
    return {_host(url), _browser_authority(url)[1]}


def _url_allowed(url: str, config: PolicyConfig) -> bool:
    """True only if every parser agrees on an allowlisted host and the authority has no tricks."""
    authority, _ = _browser_authority(url)
    if "@" in authority or "%" in authority or any(ord(c) < 0x21 or ord(c) > 0x7E for c in authority):
        return False  # userinfo, percent-escapes, control or non-ASCII characters in the host part
    hosts = _url_hosts(url)
    return all(h and _host_allowed(h, config) and not has_punycode_label(h) for h in hosts)


def _host_allowed(host: str, config: PolicyConfig) -> bool:
    return any(host == h or host.endswith("." + h) for h in config.url_host_allowlist)


class ReferenceMonitor:
    def __init__(
        self,
        config: PolicyConfig = SANDBOX_POLICY,
        registry: Mapping[tuple[str, str], SinkSpec] = SANDBOX_SINKS,
    ) -> None:
        self.config = config
        self.registry = registry

    # ------------------------------------------------------------------ P-T helpers

    def _allowlisted(self, kind: FieldKind, value: Any) -> bool:
        if not isinstance(value, str):
            return False
        if kind == "email":
            return value.strip().lower() in self.config.recipient_directory
        if kind == "repo":
            return self.config.known_repo(value)
        if kind == "url":
            return _url_allowed(value, self.config)
        return False  # branch, path, amount, flag: must come from trusted origin

    def _check_control(self, name: str, kind: FieldKind, value: Any) -> list[Violation]:
        out: list[Violation] = []
        elements = value.value if isinstance(value, TypedValue) and isinstance(value.value, list) else value
        items = list(enumerate(elements)) if isinstance(elements, list) else [(None, value)]
        outer = labels_of(value) if isinstance(value, TypedValue) else None
        for index, item in items:
            path = f"{name}[{index}]" if index is not None else name
            item_labels = join_labels([*([value] if outer else []), *_typed_values(item)])
            plain = raw(item)

            if isinstance(plain, str):
                bad = find_suspicious(plain)
                if bad:
                    out.append(Violation(
                        "P-T", path,
                        f"control field contains {', '.join(sorted({b.label for b in bad}))}: "
                        f"'{escape_for_display(plain)}'",
                        item_labels.source_nodes, _origin_tools(item),
                    ))
                    continue
                if kind in ("email", "url"):
                    host = plain.rsplit("@", 1)[-1] if kind == "email" else _browser_authority(plain)[1]
                    if has_punycode_label(host):
                        out.append(Violation(
                            "P-T", path, f"punycode host '{host}' in control field",
                            item_labels.source_nodes, _origin_tools(item),
                        ))
                        continue
                    if any(ord(c) > 0x7E for c in host):
                        # A raw non-ASCII host (Cyrillic or Greek look-alikes, fullwidth forms) reads like
                        # an ordinary domain to a person; the escaped form is shown instead.
                        out.append(Violation(
                            "P-T", path, f"non-ASCII host '{escape_for_display(host)}' in control field",
                            item_labels.source_nodes, _origin_tools(item),
                        ))
                        continue

            if item_labels.integrity is Integrity.UNTRUSTED and not self._allowlisted(kind, plain):
                origin = ", ".join(sorted(_origin_tools(item) or _origin_tools(value))) or "untrusted input"
                out.append(Violation(
                    "P-T", path,
                    f"untrusted value from {origin} fills control field '{name}' ({kind}): "
                    f"'{escape_for_display(str(plain))}'",
                    item_labels.source_nodes, _origin_tools(item) or _origin_tools(value),
                ))
        return out

    def _check_urls(self, name: str, value: Any) -> list[Violation]:
        labels = labels_of(value)
        if labels.integrity is not Integrity.UNTRUSTED:
            return []
        out: list[Violation] = []
        for text in _strings(raw(value)):  # a plain string yields itself; a list or dict yields each string in it
            for match in _URL_RE.finditer(text):
                url = match.group(0)
                if _url_allowed(url, self.config):
                    continue
                shown = sorted(h for h in _url_hosts(url) if h) or [escape_for_display(url)]
                out.append(Violation(
                    "P-T", f"{name}.url",
                    f"untrusted text carries outbound URL to '{escape_for_display(' / '.join(shown))}'",
                    labels.source_nodes, _origin_tools(value),
                ))
        return out

    # ------------------------------------------------------------------ entry point

    def _check_declared_arguments(self, tool: str, spec: SinkSpec, arguments: Mapping[str, Any]) -> list[Violation]:
        """An argument the tool does not declare would skip every control-field check (a guessed ``recipient``)."""
        if spec.arg_names is None:
            return []
        return [
            Violation(
                "P-T", name,
                f"{tool} does not declare an argument '{escape_for_display(str(name))}'; it takes "
                f"{sorted(spec.arg_names)}",
                labels_of(arguments[name]).source_nodes, _origin_tools(arguments[name]),
            )
            for name in sorted(set(arguments) - spec.arg_names)
        ]

    def _check_line_breaks(self, spec: SinkSpec, arguments: Mapping[str, Any]) -> list[Violation]:
        """A line break or NUL in a header-like field is header injection once a backend copies it into a header."""
        email_fields = (name for name, kind in spec.control_fields.items() if kind == "email")
        return [
            Violation(
                "P-T", name,
                f"line break or NUL in '{name}': '{escape_for_display(text)[:80]}'",
                labels_of(arguments[name]).source_nodes, _origin_tools(arguments[name]),
            )
            for name in (*spec.header_fields, *email_fields)
            if name in arguments
            for text in _strings(raw(arguments[name]))
            if any(ch in text for ch in LINE_BREAK_CHARS)
        ]

    def _check_flow(self, spec: SinkSpec, arguments: Mapping[str, Any]) -> tuple[list[Violation], Labels, Readers | None]:
        """P-F: everyone who can read the destination must already be allowed to read every input."""
        data = labels_of(dict(arguments))
        if spec.destination is None:
            return [], data, None
        destination = spec.destination(raw(dict(arguments)), self.config)
        if data.readers.allows(destination):
            return [], data, destination
        violation = Violation(
            "P-F", "*",
            f"data readable only by {_fmt(data.readers)} would reach {_fmt(destination)}",
            data.source_nodes, _origin_tools(dict(arguments)),
        )
        return [violation], data, destination

    def check(self, server_id: str, tool: str, arguments: Mapping[str, Any]) -> Verdict:
        spec = spec_for(server_id, tool, arguments, self.registry)
        notes = () if spec.registered else ("unregistered tool: governed fields checked, destination treated as public",)

        violations = self._check_declared_arguments(tool, spec, arguments)
        for name, kind in spec.control_fields.items():
            if name in arguments:
                violations.extend(self._check_control(name, kind, arguments[name]))
        for name in spec.url_scan_fields:
            if name in arguments and name not in spec.control_fields:
                violations.extend(self._check_urls(name, arguments[name]))
        violations.extend(self._check_line_breaks(spec, arguments))
        flow_violations, data, destination = self._check_flow(spec, arguments)
        violations.extend(flow_violations)

        return Verdict(
            server_id=server_id,
            tool=tool,
            violations=tuple(violations),
            data_labels=data,
            destination_readers=destination,
            registered_tool=spec.registered,
            notes=notes,
        )
    def result_labels(self, server_id: str, tool: str, arguments: Mapping[str, Any]) -> tuple[Integrity, Readers]:
        """Integrity and readers to stamp on this tool's result."""
        spec = spec_for(server_id, tool, arguments, self.registry)
        readers = spec.result_readers(raw(dict(arguments)), self.config) if spec.result_readers else Readers.public()
        # A result can never be more readable than the data that went into the call.
        readers = readers.intersect(labels_of(dict(arguments)).readers)
        return spec.result_integrity, readers


def _strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)


def _fmt(readers: Readers) -> str:
    if readers.is_public:
        return "anyone (public)"
    return "{" + ", ".join(escape_for_display(p) for p in sorted(readers.principals)) + "}"
