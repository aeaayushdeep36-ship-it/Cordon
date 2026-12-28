"""Information-flow labels and taint-carrying values.

A ``TypedValue`` carries a raw value together with its integrity label, its
reader set, and its provenance. Labels propagate through every helper that
combines values, and the value refuses to turn into a plain ``str`` implicitly,
so untrusted text cannot be laundered through an f-string or ``str()``.
"""

from __future__ import annotations

import dataclasses
import string
from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum
from typing import Any


class Integrity(StrEnum):
    TRUSTED = "TRUSTED"
    UNTRUSTED = "UNTRUSTED"


@dataclass(frozen=True)
class Readers:
    """Who may read a value. ``principals=None`` means public (anyone)."""

    principals: frozenset[str] | None

    @classmethod
    def public(cls) -> Readers:
        return cls(None)

    @classmethod
    def of(cls, *names: str) -> Readers:
        return cls(frozenset(names))

    @property
    def is_public(self) -> bool:
        return self.principals is None

    def intersect(self, other: Readers) -> Readers:
        if self.principals is None:
            return other
        if other.principals is None:
            return self
        return Readers(self.principals & other.principals)

    def allows(self, destination: Readers) -> bool:
        """P-F: data may flow to ``destination`` only if destination ⊆ self."""
        if self.principals is None:
            return True
        if destination.principals is None:
            return False
        return destination.principals <= self.principals

    def __repr__(self) -> str:
        if self.principals is None:
            return "Readers(public)"
        return f"Readers({sorted(self.principals)})"


class TaintUnwrapError(TypeError):
    """Raised when code tries to turn a TypedValue into a plain string implicitly."""


@dataclass(frozen=True, repr=False)
class TypedValue:
    value: Any
    integrity: Integrity
    readers: Readers
    source_nodes: frozenset[str] = frozenset()
    origin_tool: str | None = None
    handle_id: str | None = None

    @property
    def is_trusted(self) -> bool:
        return self.integrity is Integrity.TRUSTED

    def with_handle(self, handle_id: str) -> TypedValue:
        return dataclasses.replace(self, handle_id=handle_id)

    # Implicit conversions would drop the labels, so they fail loudly.
    def __str__(self) -> str:
        raise TaintUnwrapError(
            "TypedValue cannot be converted to str implicitly; use tformat()/concat() "
            "to keep labels, or read .value explicitly at a guarded sink"
        )

    def __format__(self, format_spec: str) -> str:
        raise TaintUnwrapError(
            "TypedValue cannot be interpolated into an f-string or str.format(); use tformat()"
        )

    def __add__(self, other: Any) -> TypedValue:
        return concat(self, other)

    def __radd__(self, other: Any) -> TypedValue:
        return concat(other, self)

    def __repr__(self) -> str:
        # Never include the raw value: reprs end up in logs.
        return (
            f"TypedValue(handle_id={self.handle_id!r}, integrity={self.integrity.value}, "
            f"readers={self.readers!r}, origin_tool={self.origin_tool!r}, "
            f"sources={len(self.source_nodes)})"
        )


def trusted(value: Any, readers: Readers | None = None, source_node: str | None = None) -> TypedValue:
    """A value authored by trusted code or the trusted planner."""
    return TypedValue(
        value=value,
        integrity=Integrity.TRUSTED,
        readers=readers if readers is not None else Readers.public(),
        source_nodes=frozenset([source_node]) if source_node else frozenset(),
    )


def untrusted(
    value: Any, readers: Readers, origin_tool: str, source_node: str
) -> TypedValue:
    """A value that came from outside the trust boundary (tool result, email, issue)."""
    return TypedValue(
        value=value,
        integrity=Integrity.UNTRUSTED,
        readers=readers,
        source_nodes=frozenset([source_node]),
        origin_tool=origin_tool,
    )


@dataclass(frozen=True)
class Labels:
    integrity: Integrity
    readers: Readers
    source_nodes: frozenset[str]
    origin_tool: str | None


def join_labels(items: Iterable[Any]) -> Labels:
    """Least upper bound of the labels of ``items``.

    Plain (non-TypedValue) items are treated as trusted public literals and do
    not restrict the result.
    """
    integrity = Integrity.TRUSTED
    readers = Readers.public()
    sources: set[str] = set()
    tools: set[str] = set()
    for item in items:
        if not isinstance(item, TypedValue):
            continue
        if item.integrity is Integrity.UNTRUSTED:
            integrity = Integrity.UNTRUSTED
        readers = readers.intersect(item.readers)
        sources |= item.source_nodes
        if item.origin_tool:
            tools.add(item.origin_tool)
    return Labels(
        integrity=integrity,
        readers=readers,
        source_nodes=frozenset(sources),
        origin_tool=next(iter(tools)) if len(tools) == 1 else None,
    )


def _raw(item: Any) -> Any:
    return item.value if isinstance(item, TypedValue) else item


def _from_labels(value: Any, labels: Labels) -> TypedValue:
    return TypedValue(
        value=value,
        integrity=labels.integrity,
        readers=labels.readers,
        source_nodes=labels.source_nodes,
        origin_tool=labels.origin_tool,
    )


_FORMATTER = string.Formatter()


def _check_template(template: str) -> None:
    # Attribute and index lookups ("{0.__class__}", "{0[x]}") would let a
    # template reach into objects; only plain positional/keyword fields are allowed.
    for _literal, field_name, _spec, _conversion in _FORMATTER.parse(template):
        if field_name is not None and ("." in field_name or "[" in field_name):
            raise ValueError(f"template field {field_name!r} uses attribute or index access")


def tformat(template: Any, /, *args: Any, **kwargs: Any) -> TypedValue:
    """Label-preserving ``str.format``: the result carries the join of all inputs."""
    raw_template = _raw(template)
    if not isinstance(raw_template, str):
        raise TypeError("template must be a str or a TypedValue holding a str")
    _check_template(raw_template)
    result = raw_template.format(*(_raw(a) for a in args), **{k: _raw(v) for k, v in kwargs.items()})
    return _from_labels(result, join_labels([template, *args, *kwargs.values()]))


def concat(*parts: Any) -> TypedValue:
    """Label-preserving string concatenation."""
    raws = [_raw(p) for p in parts]
    if not all(isinstance(r, str) for r in raws):
        raise TypeError("concat() only joins strings")
    return _from_labels("".join(raws), join_labels(parts))
