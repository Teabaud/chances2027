"""Degraded-but-published runs: a GitHub Actions warning now, and a line in warnings.log for the issue alert."""

from pathlib import Path

LOG = Path(__file__).resolve().parent.parent / "warnings.log"
PREFIX = "::warning::"  # GitHub Actions annotation; tests swap it for plain text


def reset() -> None:
    LOG.unlink(missing_ok=True)


def warn(msg: str) -> None:
    print(f"{PREFIX}{msg}")
    with LOG.open("a") as f:
        f.write(msg + "\n")
