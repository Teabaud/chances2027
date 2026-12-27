"""Publication gate. The single definition of the election dates.

Legal blackout (loi n° 77-808, art. 11): no new poll-based publication on the eve and day of each round, frozen
from Friday 18:00 Paris time (overseas territories vote on Saturday) to Sunday 20:00. After the first round,
publication resumes only once data/results.toml names the two finalists, so first-round chances are never
republished after the vote. Nothing is published after the second round.
Prints `frozen=true|false`; the daily workflow appends it to $GITHUB_OUTPUT and skips build/deploy when true.
"""

import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

PARIS = ZoneInfo("Europe/Paris")
R1_DATE, R2_DATE = date(2027, 4, 11), date(2027, 4, 25)  # Élysée, 23 Dec 2026; check against the convening decree (late Jan 2027); also in site/index.html, site/rappel.ics and the picture site/og.png
RESULTS = Path(__file__).resolve().parent.parent / "data" / "results.toml"


def window(sunday: date) -> tuple[datetime, datetime]:
    return (
        datetime.combine(sunday - timedelta(days=2), time(18), PARIS),
        datetime.combine(sunday, time(20), PARIS),
    )


WINDOWS = [window(R1_DATE), window(R2_DATE)]


def frozen(now: datetime, has_r1_results: bool) -> bool:
    if any(start <= now < end for start, end in WINDOWS):
        return True
    r1_end, r2_end = WINDOWS[0][1], WINDOWS[1][1]
    return now >= r2_end or (now >= r1_end and not has_r1_results)


if __name__ == "__main__":
    now = (
        datetime.fromisoformat(sys.argv[1]).replace(tzinfo=PARIS)
        if len(sys.argv) > 1
        else datetime.now(PARIS)
    )
    print(f"frozen={'true' if frozen(now, RESULTS.exists()) else 'false'}")
