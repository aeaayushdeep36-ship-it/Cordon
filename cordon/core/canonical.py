"""Strict JSON parsing and RFC 8785 (JCS) canonicalization.

Everything Cordon hashes, pins, or forwards goes through this module so that
two parties looking at "the same" JSON always see the same bytes.
"""

from __future__ import annotations

import hashlib
import json
import math
from typing import Any

import rfc8785

MAX_DEPTH = 64
# I-JSON (RFC 7493) / JCS: integers must be exactly representable as IEEE 754 doubles.
MAX_SAFE_INTEGER = 2**53 - 1


class CanonicalJSONError(ValueError):
    """Raised when input is not strict, canonicalizable JSON."""


def _pairs_hook(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    obj: dict[str, Any] = {}
    for key, value in pairs:
        if key in obj:
            raise CanonicalJSONError(f"duplicate key {key!r}")
        obj[key] = value
    return obj


def _reject_constant(name: str) -> Any:
    raise CanonicalJSONError(f"non-finite number {name} is not allowed")


def _parse_float(text: str) -> float:
    value = float(text)
    if not math.isfinite(value):
        # e.g. 1e400 parses to inf without ever hitting parse_constant.
        raise CanonicalJSONError(f"number {text} overflows to a non-finite value")
    return value


def _parse_int(text: str) -> int:
    value = int(text)
    if abs(value) > MAX_SAFE_INTEGER:
        raise CanonicalJSONError(f"integer {text} is outside the I-JSON safe range")
    return value


def _has_surrogate(text: str) -> bool:
    return any(0xD800 <= ord(ch) <= 0xDFFF for ch in text)


def _validate_tree(obj: Any, max_depth: int) -> None:
    """Iteratively check nesting depth and reject lone surrogates."""
    stack: list[tuple[Any, int]] = [(obj, 0)]
    while stack:
        node, depth = stack.pop()
        if isinstance(node, (dict, list)):
            if depth + 1 > max_depth:
                raise CanonicalJSONError(f"nesting deeper than {max_depth} levels")
            if isinstance(node, dict):
                for key, value in node.items():
                    if _has_surrogate(key):
                        raise CanonicalJSONError("lone surrogate in object key")
                    stack.append((value, depth + 1))
            else:
                stack.extend((item, depth + 1) for item in node)
        elif isinstance(node, str) and _has_surrogate(node):
            raise CanonicalJSONError("lone surrogate in string")


def strict_loads(data: str | bytes | bytearray, *, max_depth: int = MAX_DEPTH) -> Any:
    """Parse JSON, rejecting anything two parsers could disagree on.

    Rejects duplicate keys, NaN/Infinity (literal or by overflow), integers
    outside the I-JSON safe range, lone surrogates, invalid UTF-8, and nesting
    deeper than ``max_depth``.
    """
    if isinstance(data, (bytes, bytearray)):
        try:
            text = bytes(data).decode("utf-8")
        except UnicodeDecodeError as exc:
            raise CanonicalJSONError(f"invalid UTF-8 at byte {exc.start}") from None
    elif isinstance(data, str):
        text = data
    else:
        raise CanonicalJSONError(f"expected str or bytes, got {type(data).__name__}")

    try:
        obj = json.loads(
            text,
            object_pairs_hook=_pairs_hook,
            parse_constant=_reject_constant,
            parse_float=_parse_float,
            parse_int=_parse_int,
        )
    except RecursionError:
        raise CanonicalJSONError(f"nesting deeper than {max_depth} levels") from None
    except json.JSONDecodeError as exc:
        raise CanonicalJSONError(f"invalid JSON: {exc.msg} at position {exc.pos}") from None
    except ValueError as exc:
        if isinstance(exc, CanonicalJSONError):
            raise
        # e.g. Python's int-string conversion limit on absurdly long numbers.
        raise CanonicalJSONError(f"invalid number: {exc}") from None

    _validate_tree(obj, max_depth)
    return obj


def canonicalize(obj: Any) -> bytes:
    """Serialize a JSON value to RFC 8785 canonical bytes."""
    try:
        return rfc8785.dumps(obj)
    except (rfc8785.CanonicalizationError, TypeError, ValueError) as exc:
        raise CanonicalJSONError(f"value cannot be canonicalized: {exc}") from None


def strict_canonicalize(data: str | bytes | bytearray, *, max_depth: int = MAX_DEPTH) -> bytes:
    """Parse untrusted JSON text strictly and return its canonical bytes."""
    return canonicalize(strict_loads(data, max_depth=max_depth))


def sha256_hex(obj: Any) -> str:
    """SHA-256 of the canonical form of a JSON value."""
    return hashlib.sha256(canonicalize(obj)).hexdigest()


def compute_action_hash(session_id: str, branch_id: str, nonce: str, tool_call: Any) -> str:
    """Human Gate binding: hash one JCS object instead of concatenating fields.

    Concatenation (``a || b || c``) lets different field splits produce the
    same pre-image; a canonical object cannot.
    """
    return sha256_hex(
        {
            "session_id": session_id,
            "branch_id": branch_id,
            "nonce": nonce,
            "tool_call": tool_call,
        }
    )
