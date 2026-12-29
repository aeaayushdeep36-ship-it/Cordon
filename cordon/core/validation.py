"""Input validation for identifiers and paths used across the runtime."""

import re

# Branch IDs like "main/issues[1]/comms" or "main" - no path traversal, control chars, or consecutive slashes
BRANCH_ID_RE = re.compile(r"^[a-zA-Z0-9_]([a-zA-Z0-9_/\[\].-]*[a-zA-Z0-9_\]])?$")


def validate_branch_id(branch_id: str) -> None:
    """Raise ValueError if branch_id contains path traversal or invalid characters."""
    if not branch_id or len(branch_id) > 512:
        raise ValueError(f"branch_id must be 1-512 chars, got {len(branch_id)}")
    if ".." in branch_id or "//" in branch_id:
        raise ValueError(f"branch_id cannot contain '..' or '//': {branch_id!r}")
    if not BRANCH_ID_RE.match(branch_id):
        raise ValueError(f"branch_id contains invalid characters: {branch_id!r}")
    # Reject control characters explicitly
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in branch_id):
        raise ValueError(f"branch_id contains control characters: {branch_id!r}")


def validate_session_id(session_id: str) -> None:
    """Raise ValueError if session_id is not hex."""
    if not session_id or len(session_id) > 64:
        raise ValueError(f"session_id must be 1-64 chars, got {len(session_id)}")
    if not all(c in "0123456789abcdef" for c in session_id):
        raise ValueError(f"session_id must be hex: {session_id!r}")
