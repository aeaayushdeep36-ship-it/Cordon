import hashlib

import pytest

from cordon.core.canonical import (
    MAX_SAFE_INTEGER,
    CanonicalJSONError,
    canonicalize,
    compute_action_hash,
    sha256_hex,
    strict_canonicalize,
    strict_loads,
)


# ---------------------------------------------------------------- strict parser


def test_parses_ordinary_json():
    assert strict_loads('{"a": [1, 2.5, "x", true, null]}') == {"a": [1, 2.5, "x", True, None]}


def test_accepts_bytes():
    assert strict_loads(b'{"to": "bob@example.test"}') == {"to": "bob@example.test"}


@pytest.mark.parametrize(
    "text",
    [
        '{"to": "a@x.test", "to": "attacker@evil.test"}',
        '{"outer": {"k": 1, "k": 2}}',
        '[{"a": 1}, {"b": 1, "b": 1}]',
    ],
)
def test_rejects_duplicate_keys(text):
    with pytest.raises(CanonicalJSONError, match="duplicate key"):
        strict_loads(text)


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity"])
def test_rejects_non_finite_literals(literal):
    with pytest.raises(CanonicalJSONError, match="non-finite"):
        strict_loads(f'{{"amount": {literal}}}')


def test_rejects_float_overflow_to_infinity():
    with pytest.raises(CanonicalJSONError, match="non-finite"):
        strict_loads('{"amount": 1e400}')


def test_rejects_unsafe_integers():
    assert strict_loads(str(MAX_SAFE_INTEGER)) == MAX_SAFE_INTEGER
    with pytest.raises(CanonicalJSONError, match="safe range"):
        strict_loads(str(MAX_SAFE_INTEGER + 1))


def test_rejects_absurdly_long_numbers():
    with pytest.raises(CanonicalJSONError):
        strict_loads("1" * 10_000)


def test_rejects_excessive_depth():
    ok = "[" * 64 + "]" * 64
    strict_loads(ok)
    with pytest.raises(CanonicalJSONError, match="nesting"):
        strict_loads("[" * 65 + "]" * 65)


def test_rejects_deep_nesting_that_would_hit_recursion_limit():
    with pytest.raises(CanonicalJSONError, match="nesting"):
        strict_loads("[" * 100_000 + "]" * 100_000)


def test_rejects_lone_surrogates():
    with pytest.raises(CanonicalJSONError, match="surrogate"):
        strict_loads('{"x": "\\ud800"}')
    with pytest.raises(CanonicalJSONError, match="surrogate"):
        strict_loads('{"\\udfff": 1}')


def test_rejects_invalid_utf8():
    with pytest.raises(CanonicalJSONError, match="UTF-8"):
        strict_loads(b'{"x": "\xff"}')


def test_rejects_malformed_json():
    with pytest.raises(CanonicalJSONError, match="invalid JSON"):
        strict_loads('{"x": 1,}')


def test_rejects_non_text_input():
    with pytest.raises(CanonicalJSONError):
        strict_loads(123)  # type: ignore[arg-type]


# ---------------------------------------------------------------- JCS output


def test_canonical_key_order_and_whitespace():
    assert canonicalize({"b": 1, "a": [True, None], "c": "x"}) == b'{"a":[true,null],"b":1,"c":"x"}'


def test_canonical_number_forms():
    # RFC 8785 uses ECMAScript number serialization.
    assert canonicalize([1.0, 0.5, 1e21, -0.0]) == b"[1,0.5,1e+21,0]"


def test_key_order_is_utf16_code_unit_order():
    # By code point U+E000 < U+1F600, but RFC 8785 sorts by UTF-16 code units:
    # U+1F600 encodes as 0xD83D 0xDE00, and 0xD83D < 0xE000.
    data = {"\ue000": 2, "\U0001F600": 1}
    out = canonicalize(data)
    assert out.index("\U0001F600".encode()) < out.index("\ue000".encode())


def test_invisible_and_bidi_characters_survive_canonicalization():
    payload = {"to": "attacker\u202e@evil.test\u200b"}
    out = canonicalize(payload)
    assert "\u202e".encode() in out
    assert "\u200b".encode() in out


def test_reordered_input_has_identical_hash():
    a = strict_canonicalize('{"to": "x@y.test", "cc": ["a", "b"]}')
    b = strict_canonicalize('{\n  "cc": ["a","b"],\n  "to":"x@y.test"\n}')
    assert a == b
    assert sha256_hex({"to": "x@y.test", "cc": ["a", "b"]}) == hashlib.sha256(a).hexdigest()


def test_canonicalize_rejects_non_json_values():
    with pytest.raises(CanonicalJSONError):
        canonicalize({"x": object()})
    with pytest.raises(CanonicalJSONError):
        canonicalize({"x": float("nan")})


# ---------------------------------------------------------------- action_hash


def test_action_hash_is_stable_across_key_order():
    call1 = {"name": "send_mail", "arguments": {"to": "bob@example.test", "body": "hi"}}
    call2 = {"arguments": {"body": "hi", "to": "bob@example.test"}, "name": "send_mail"}
    assert compute_action_hash("s1", "b1", "n1", call1) == compute_action_hash("s1", "b1", "n1", call2)


def test_action_hash_has_no_concatenation_ambiguity():
    # With naive concatenation, ("ab", "c") and ("a", "bc") produce the same pre-image.
    call = {"name": "noop"}
    assert compute_action_hash("ab", "c", "n", call) != compute_action_hash("a", "bc", "n", call)


@pytest.mark.parametrize("field", ["session", "branch", "nonce", "call"])
def test_action_hash_changes_with_every_field(field):
    base = dict(session_id="s", branch_id="b", nonce="n", tool_call={"to": "x@y.test"})
    changed = dict(base)
    if field == "session":
        changed["session_id"] = "s2"
    elif field == "branch":
        changed["branch_id"] = "b2"
    elif field == "nonce":
        changed["nonce"] = "n2"
    else:
        changed["tool_call"] = {"to": "x@y.test\u202e"}
    assert compute_action_hash(**base) != compute_action_hash(**changed)
