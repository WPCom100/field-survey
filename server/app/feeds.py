"""Power feeds (T204, D300 (3), (4)): the one notion of a voltage feed on the server.

A feed code is a voltage written `<n>V` — the standard `120V`, `277V` and `208V`, or any such code
a project adds — never `0-10V`, which is control wiring. A feed reads **From its source To the
device**: its source is the placeholder `<n>v Power`. The same rule as `isFeedCode` / `feedSource`
in `packages/rules/src/rules/feeds.ts`.
"""

import re

FEED_CODES: tuple[str, ...] = ("120V", "277V", "208V")
"""The standard feed codes (CLAUDE.md §3), in the order the code lists show them."""

_FEED_RE = re.compile(r"^(\d{2,3})V$", re.IGNORECASE)

FEED_LABEL_RE = re.compile(r"\b\d{2,3}\s*v\s+power\b", re.IGNORECASE)
"""A feed's source placeholder in a text (`120v Power`, `277V Power`)."""


def is_feed_code(code: str | None) -> bool:
    """`120V`, `277V`, `208V` or any `<n>V`; never `0-10V`."""
    return bool(code) and _FEED_RE.match(code.strip()) is not None


def feed_label(code: str) -> str:
    """The source placeholder of a feed code: `277V` → `277v Power`."""
    m = _FEED_RE.match(code.strip())
    if m is None:
        raise ValueError(f"not a feed code: {code!r}")
    return f"{m.group(1)}v Power"


def feed_code_of_label(text: str | None) -> str | None:
    """The feed code a source label names (`277v Power` → `277V`), else None."""
    m = re.search(r"\b(\d{2,3})\s*v\s+power\b", text or "", re.IGNORECASE)
    return f"{m.group(1)}V" if m else None


SINGLE_ROW_CODES: tuple[str, ...] = ("P", "0-10V", *FEED_CODES)
"""The codes whose cable is one Connections row (PLAN §6 R2): panic, 0-10V and the feeds."""


def is_single_row(code: str | None) -> bool:
    return code in ("P", "0-10V") or is_feed_code(code)
