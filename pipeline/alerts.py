"""Degraded-but-published runs: a GitHub Actions warning now, and a line in warnings.log for the issue alert."""

from pathlib import Path

LOG = Path(__file__).resolve().parent.parent / "warnings.log"


def reset() -> None:
    LOG.unlink(missing_ok=True)


def warn(msg: str) -> None:
    print(f"::warning::{msg}")
    with LOG.open("a") as f:
        f.write(msg + "\n")
