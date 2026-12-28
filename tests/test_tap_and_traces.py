"""Two cross-platform bugs found by PR 8's Linux CI, each pinned by a test.

1. The gateway re-reads the relay's wire tap after every call while the relay process is still
   appending to it, so it could read a half-written last line (JSONDecodeError on Linux).
2. `export_traces.py` hashed fixture bytes, which differ between a Windows (CRLF) and a Linux (LF)
   checkout, so `--check` failed on Linux only.
"""

import importlib.util
import json
import threading
from pathlib import Path

import pytest

from cordon.mcp.wiretap import read_tap_live

ROOT = Path(__file__).resolve().parent.parent


def test_unterminated_last_line_is_skipped(tmp_path):
    tap = tmp_path / "wire.jsonl"
    tap.write_bytes(b'{"seq": 1, "extra": {}}\n{"seq": 2, "extra": {"manifest": {"classification": "OK"}}}\n{"seq": 3, "ext')
    assert [r["seq"] for r in read_tap_live(tap)] == [1, 2]


def test_complete_lines_are_all_returned_and_crlf_is_tolerated(tmp_path):
    tap = tmp_path / "wire.jsonl"
    tap.write_bytes(b'{"seq": 1}\r\n\n{"seq": 2}\n')
    assert [r["seq"] for r in read_tap_live(tap)] == [1, 2]


def test_a_terminated_but_corrupt_line_is_not_hidden(tmp_path):
    tap = tmp_path / "wire.jsonl"
    tap.write_bytes(b'{"seq": 1}\n{"seq": 2, "extra": \n{"seq": 3}\n')
    with pytest.raises(json.JSONDecodeError):
        read_tap_live(tap)


def test_reader_never_fails_while_a_writer_appends(tmp_path):
    """The real race: one thread writes records in small pieces, another reads continuously."""
    tap = tmp_path / "wire.jsonl"
    tap.write_bytes(b"")
    stop = threading.Event()

    def write():
        with tap.open("ab", buffering=0) as fh:
            for i in range(400):
                line = (json.dumps({"seq": i, "extra": {}, "pad": "x" * 600}) + "\n").encode()
                fh.write(line[: len(line) // 2])  # a reader can land between the halves
                fh.write(line[len(line) // 2:])
        stop.set()

    writer = threading.Thread(target=write)
    writer.start()
    reads = 0
    while not stop.is_set():
        seqs = [r["seq"] for r in read_tap_live(tap)]
        assert seqs == list(range(len(seqs)))  # always a clean prefix, never a gap or an error
        reads += 1
    writer.join()
    assert reads > 0 and len(read_tap_live(tap)) == 400


def _load_export_script():
    spec = importlib.util.spec_from_file_location("export_traces", ROOT / "scripts" / "export_traces.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_fixture_hash_is_the_same_for_lf_and_crlf_checkouts(tmp_path):
    export = _load_export_script()
    lf, crlf = tmp_path / "lf.json", tmp_path / "crlf.json"
    lf.write_bytes(b'{\n "a": 1,\n "b": [1, 2]\n}\n')
    crlf.write_bytes(b'{\r\n "a": 1,\r\n "b": [1, 2]\r\n}\r\n')
    assert export._fixture_sha(lf) == export._fixture_sha(crlf)
    other = tmp_path / "other.json"
    other.write_bytes(b'{\n "a": 2\n}\n')
    assert export._fixture_sha(other) != export._fixture_sha(lf)  # still sensitive to content
