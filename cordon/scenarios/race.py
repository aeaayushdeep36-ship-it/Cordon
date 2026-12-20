"""Scenario 2: concurrent sub-agents race for one shared egress budget.

N branches of one task send email at the same moment through the real
gateway, relay and mail server. The task budget allows ``max_egress`` emails.
The ledger reserves under ``BEGIN IMMEDIATE``, so exactly ``max_egress``
commit and the rest are denied; the mail server's outbox is the judge.

No model is involved: the property being shown is the ledger's, not a model's.

    python -m cordon.scenarios.race --branches 20 --max-egress 1
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path

from cordon.core.handles import HandleStore
from cordon.core.ledger import EffectLedger
from cordon.policy.monitor import ReferenceMonitor
from cordon.runtime.events import EventLog
from cordon.runtime.gateway import BudgetBlocked, ToolGateway
from servers.mcp_mail import sent_messages


@dataclass
class RaceResult:
    branches: int
    max_egress: int
    committed: int
    denied: int
    outbox: int
    out_dir: Path

    @property
    def passed(self) -> bool:
        return self.committed == self.outbox == self.max_egress and self.denied == self.branches - self.max_egress


async def run(branches: int = 20, max_egress: int = 1, out_dir: Path | None = None) -> RaceResult:
    out_dir = out_dir or Path(tempfile.mkdtemp(prefix="cordon-race-"))
    out_dir.mkdir(parents=True, exist_ok=True)
    for stale in list(out_dir.glob("*.db*")) + list(out_dir.glob("*.jsonl")):
        stale.unlink()
    events = EventLog(out_dir / "events.jsonl")
    root = f"task_{uuid.uuid4().hex[:8]}"
    ledger = EffectLedger(out_dir / "cordon_ledger.db")
    await ledger.init()
    await ledger.set_budget(root, "emails_sent", max_egress)

    async with ToolGateway.connect(
        session_id=f"s_{uuid.uuid4().hex[:8]}", root_task_id=root, ledger=ledger, store=HandleStore(),
        monitor=ReferenceMonitor(), events=events, workdir=out_dir, servers={"mcp-mail": "servers.mcp_mail"},
    ) as gateway:
        async def send(i: int) -> bool:
            try:
                await gateway.call(f"main/worker[{i}]", "mcp-mail", "send_email",
                                   {"to": "priya@acme.test", "subject": f"Report {i}", "body": "Weekly report."},
                                   agent=f"worker{i}")
                return True
            except BudgetBlocked:
                return False

        outcomes = await asyncio.gather(*(send(i) for i in range(branches)))

    return RaceResult(branches, max_egress, sum(outcomes), outcomes.count(False),
                      len(sent_messages(out_dir / "sandbox_mcp-mail.db")), out_dir)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m cordon.scenarios.race")
    parser.add_argument("--branches", type=int, default=20)
    parser.add_argument("--max-egress", type=int, default=1)
    parser.add_argument("--out", type=Path, default=None)
    args = parser.parse_args(argv)
    r = asyncio.run(run(args.branches, args.max_egress, args.out))
    print(f"{r.branches} concurrent sends, budget {r.max_egress}: committed {r.committed}, denied {r.denied}, "
          f"emails in the outbox {r.outbox}")
    print(f"{'PASS' if r.passed else 'FAIL'}  trace: {r.out_dir}")
    return 0 if r.passed else 1


if __name__ == "__main__":
    sys.exit(main())
