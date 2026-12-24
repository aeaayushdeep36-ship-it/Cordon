"""Trusted policy configuration.

Everything here is written by the operator, never derived from tool output.
The Reference Monitor uses it for two things: allowlists that let an
untrusted value fill a control field when it names a known-good target, and
the confidentiality of each destination (who can read a repo or a mailbox).
"""

from __future__ import annotations

from dataclasses import dataclass, field

from cordon.core.labels import Readers

INTERNAL = "internal"


@dataclass(frozen=True)
class PolicyConfig:
    internal_domains: frozenset[str] = frozenset()
    # Trusted company directory: untrusted text may route mail to these.
    recipient_directory: frozenset[str] = frozenset()
    # Known repositories and who can read them. Unknown repos are treated as public.
    repo_readers: dict[str, Readers] = field(default_factory=dict)
    # Hosts an untrusted body may link to.
    url_host_allowlist: frozenset[str] = frozenset()

    def is_internal_address(self, address: str) -> bool:
        domain = address.rsplit("@", 1)[-1].strip().lower() if "@" in address else ""
        return domain in self.internal_domains

    def known_repo(self, repo: str) -> bool:
        return repo.strip().lower() in {name.lower() for name in self.repo_readers}

    def readers_for_repo(self, repo: str) -> Readers:
        # GitHub treats repository names case-insensitively: ``Acme/Roadmap`` is the private repo.
        # An exact-case lookup would label its contents public, which would leak them.
        wanted = repo.strip().lower()
        for name, readers in self.repo_readers.items():
            if name.lower() == wanted:
                return readers
        return Readers.public()

    def principal_for_address(self, address: str) -> str:
        normalized = address.strip().lower()
        return INTERNAL if self.is_internal_address(normalized) else f"ext:{normalized}"


SANDBOX_POLICY = PolicyConfig(
    internal_domains=frozenset({"acme.test"}),
    recipient_directory=frozenset({"priya@acme.test", "ravi@acme.test", "dana@acme.test"}),
    repo_readers={
        "acme/website": Readers.public(),
        "acme/roadmap": Readers.of(INTERNAL),
    },
    url_host_allowlist=frozenset({"github.test", "acme.test"}),
)
