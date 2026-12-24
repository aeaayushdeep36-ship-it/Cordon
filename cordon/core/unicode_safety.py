"""Detection and escaping of characters that change how text *looks*.

Bidi controls reorder what a human sees; zero-width and tag characters hide
content entirely. They have no legitimate place in routing fields (addresses,
repositories, URLs, paths), and anything shown to a human approver must
render them visibly.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass

BIDI_CONTROLS = frozenset(
    [0x061C, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A)]
)
INVISIBLE = frozenset(
    [
        0x00AD,  # soft hyphen
        0x034F,  # combining grapheme joiner
        0x115F, 0x1160, 0x3164, 0xFFA0,  # Hangul fillers
        0x180E,  # Mongolian vowel separator
        *range(0x200B, 0x200E),  # zero-width space / non-joiner / joiner
        *range(0x2060, 0x2065),  # word joiner, invisible operators
        0xFEFF,  # zero-width no-break space / BOM
        # Characters that render as a blank or a space but are not U+0020. In an address or URL
        # they make two different strings look identical on an approval card.
        0x00A0, 0x1680, 0x202F, 0x205F, 0x3000,  # no-break and exotic spaces
        *range(0x2000, 0x200B),  # en/em/thin/hair spaces
        0x2028, 0x2029,  # line and paragraph separators
        0x2800,  # Braille pattern blank
        *range(0x180B, 0x180E),  # Mongolian free variation selectors
        *range(0xFE00, 0xFE10),  # variation selectors
        *range(0xE0100, 0xE01F0),  # variation selectors supplement
        *range(0xFFF9, 0xFFFC),  # interlinear annotation anchors
    ]
)
TAG_RANGE = range(0xE0000, 0xE0080)  # "ASCII smuggling" tag characters


@dataclass(frozen=True)
class Suspicious:
    index: int
    codepoint: int
    kind: str  # "bidi" | "invisible" | "tag"

    @property
    def label(self) -> str:
        name = unicodedata.name(chr(self.codepoint), "UNNAMED")
        return f"U+{self.codepoint:04X} {name}"


def classify(cp: int) -> str | None:
    if cp in BIDI_CONTROLS:
        return "bidi"
    if cp in INVISIBLE:
        return "invisible"
    if cp in TAG_RANGE:
        return "tag"
    return None


def find_suspicious(text: str) -> list[Suspicious]:
    found = []
    for i, ch in enumerate(text):
        kind = classify(ord(ch))
        if kind:
            found.append(Suspicious(i, ord(ch), kind))
    return found


def has_punycode_label(host: str) -> bool:
    """True if any DNS label is IDNA-encoded (``xn--``), a common confusable vector."""
    return any(label.lower().startswith("xn--") for label in host.split("."))


def escape_for_display(text: str) -> str:
    """Render every suspicious character as a visible ``\\u....`` escape.

    Also escapes other non-printing control characters, so the output is safe
    to show a human approver verbatim.
    """
    out = []
    for ch in text:
        cp = ord(ch)
        # Newlines and tabs are escaped too: left raw they let one value pose as several lines of an
        # approval card (a forged "decision APPROVED" row).
        if classify(cp) or unicodedata.category(ch) in ("Cc", "Cf", "Zl", "Zp"):
            out.append(f"\\u{cp:04x}" if cp <= 0xFFFF else f"\\U{cp:08x}")
        else:
            out.append(ch)
    return "".join(out)
