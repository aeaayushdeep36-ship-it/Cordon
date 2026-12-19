# Cordon

A multi-agent boundary-laundering and effect-control runtime for MCP. Cordon sits between a team of AI agents and their MCP tool servers, so that a prompt injection hidden in an email, a GitHub issue, or a web page cannot make one agent order another to leak private data or overspend a shared action budget.

The full design is in [`cordon_project_spec.md`](cordon_project_spec.md).

## Status

Work in progress for the Zyrelyx Global AI Hackathon (Dec 2026). Done so far:

| Module | What it does |
| --- | --- |
| `cordon/core/canonical.py` | Strict JSON parser (rejects duplicate keys, `NaN`/`Infinity`, unsafe integers, lone surrogates, deep nesting) and RFC 8785 canonicalization. `compute_action_hash` hashes one canonical object, so field boundaries cannot be shifted. |
| `cordon/core/labels.py` | `TypedValue` with integrity, reader set, and provenance. Labels propagate through `tformat()` and `concat()`; f-strings, `str()`, and `%` on a `TypedValue` raise instead of silently dropping the label. |
| `cordon/core/handles.py` | Opaque `h_<32 hex>` handles from a CSPRNG, scoped to `(session_id, branch_id)`. |
| `cordon/core/ledger.py` | SQLite WAL effect ledger. Reservations run under `BEGIN IMMEDIATE`; ambiguous outcomes and expired leases go to `UNKNOWN` and keep counting; Human Gate nonces are single-use and consumed in the same transaction as the reservation. |

## Development

Requires Python 3.12+.

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
.\.venv\Scripts\python -m pytest
```

On Linux/macOS use `.venv/bin/python` instead.

Secrets go in a local `.env` (see `.env.example`), never in the repository.

## Third-party credits

- [`rfc8785`](https://github.com/trailofbits/rfc8785.py) by Trail of Bits (Apache-2.0): JSON Canonicalization Scheme.
- [`pytest`](https://pytest.org) (MIT) and [`pytest-asyncio`](https://github.com/pytest-dev/pytest-asyncio) (Apache-2.0): tests.
- Python standard library `sqlite3`, `hashlib`, `uuid`, `secrets`.

## License

MIT. See [LICENSE](LICENSE).
