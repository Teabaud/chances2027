"""Download 2027 poll compilations and merge them into one tidy table: data/polls.csv.

Sources (in precedence order): MieuxVoter/presidentielle2027 (MIT), Sondax (CC-BY-SA).
A poll is identified by (pollster, fieldwork end date); Sondax polls already in MieuxVoter are dropped.
"""

import re
import unicodedata
import urllib.request
from functools import cache
from pathlib import Path

import pandas as pd
from alerts import reset, warn

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "polls.csv"
MV_URL = "https://raw.githubusercontent.com/MieuxVoter/presidentielle2027/main/presidentielle2027.csv"
SONDAX_URL = "https://sondax.fr/donnees/sondages-presidentielle-2027.csv"
USER_AGENT = "elections2027-forecast/0.1 (open-source poll aggregator)"
NOTICES_URL = "https://www.commission-des-sondages.fr/notices/medias/fichiers/bytag/14/2027-Presidentielle"
NOTICE_BASE = "https://www.commission-des-sondages.fr"
COLUMNS = [
    "source",
    "pollster",
    "start",
    "end",
    "n",
    "round",
    "hyp",
    "candidate",
    "share",
    "ref",
    "name",
    "sponsor",
]
KNOWN_POLLSTERS = ("cluster17", "harris", "ifop", "ipsos", "elabe", "opinionway", "odoxa", "yougov", "verian")
MATCH_DAYS = 2  # the two sources may date the same poll a day apart
MIN_KEEP = 0.5  # a source returning under half its previous rows is treated as truncated
# ponytail: FR Wikipedia parser skipped — Sondax is itself scraped from it; add if Sondax goes stale.


def download(url: str, dest: Path) -> Path:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        dest.write_bytes(resp.read())
    return dest


def ascii_lower(name: str) -> str:
    return unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower().strip()


def slug(name: str) -> str:
    """'Marine Le Pen' / 'Le Pen' -> 'le-pen'; 'Dominique de Villepin' -> 'villepin'."""
    return ascii_lower(name).removeprefix("de ").replace(" ", "-")


@cache  # called once per row: warn once per unknown name, not once per row (warnings.log feeds a GitHub issue)
def pollster_id(name: str) -> str:
    """'Toluna Harris Interactive' -> 'harris', 'Cluster 17' -> 'cluster17', 'Élabe' -> 'elabe'."""
    squashed = re.sub(r"[^a-z0-9]", "", ascii_lower(name))
    known = next((k for k in KNOWN_POLLSTERS if k in squashed), None)
    if known is None:
        warn(f"unknown pollster {name!r}: add it to KNOWN_POLLSTERS if the sources spell it differently")
    return known or squashed


def load_mieuxvoter(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path)
    return pd.DataFrame(
        {
            "source": "mieuxvoter",
            "pollster": df.nom_institut.map(pollster_id),
            "start": df.debut_enquete,
            "end": df.fin_enquete,
            "n": df.echantillon,
            "round": df.tour.map({"1er Tour": 1, "2nd Tour": 2}),
            "hyp": df.poll_id,
            "candidate": df.surname.map(slug),
            "share": df.intentions,
            "ref": df.filename,
            "name": df.complete_name,
            "sponsor": df.commanditaire,
        }
    )


def load_sondax(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path)
    return pd.DataFrame(
        {
            "source": "sondax",
            "pollster": df.institut.map(pollster_id),
            "start": df.terrain_debut,
            "end": df.terrain_fin,
            "n": df.echantillon,
            "round": df.tour,
            "hyp": df.sondage_id + "_" + df.tour.astype(str) + "_" + df.configuration.astype(str),
            "candidate": df.candidat_id,
            "share": df.score,
            "ref": df.url_source,
            "name": df.candidat,
            "sponsor": None,
        }
    )


def notice_links(html: str) -> dict[str, str]:
    """Notice number ('10262') -> URL of its PDF on the Commission des sondages site."""
    pairs = re.findall(r'href="(/notices/medias/fichiers/add/\d+)"[^>]*>(\d+) ', html)
    return {num: NOTICE_BASE + href for href, num in pairs}


def link_refs(polls: pd.DataFrame, links: dict[str, str]) -> pd.DataFrame:
    """Replace MieuxVoter notice filenames ('10262-pres-….pdf') by the notice URL when known."""
    num = polls.ref.astype(str).str.extract(r"^(\d+)-")[0]
    url = num.map(links)
    return polls.assign(ref=url.fillna(polls.ref))


def defang(polls: pd.DataFrame) -> pd.DataFrame:
    """Third-party text ends up in the site's HTML: drop the characters that open a tag or close an attribute."""
    text = ["pollster", "hyp", "candidate", "ref", "name", "sponsor"]
    return polls.assign(**{c: polls[c].astype("string").str.replace(r'[<>"]', "", regex=True) for c in text})


def merge(mv: pd.DataFrame, sx: pd.DataFrame) -> pd.DataFrame:
    mv_ends = pd.to_datetime(mv.end).groupby(mv.pollster).agg(list).to_dict()
    near = lambda p, e: any(abs((e - m).days) <= MATCH_DAYS for m in mv_ends.get(p, []))
    sx_new = sx[[not near(p, e) for p, e in zip(sx.pollster, pd.to_datetime(sx.end))]]
    polls = pd.concat([mv, sx_new], ignore_index=True)[COLUMNS]
    polls = polls.dropna(subset=["share"])
    # renormalise each hypothesis to 100 (rounding makes them sum to 98–102)
    polls["share"] = 100 * polls.share / polls.groupby("hyp").share.transform("sum")
    return polls.sort_values(["end", "pollster", "hyp", "share"], ascending=[True, True, True, False])


def load_source(name: str, url: str, loader, previous: pd.DataFrame | None) -> pd.DataFrame:
    """Download and load one source; if it fails or looks truncated, keep its rows from the last run."""
    kept = None if previous is None else previous[previous.source == name][COLUMNS]
    try:
        rows = loader(download(url, RAW / f"{name}.csv"))
        if kept is not None and len(rows) < MIN_KEEP * len(kept):
            raise ValueError(f"{len(rows)} rows, {len(kept)} last time")
        return rows
    except Exception as err:  # trust boundary: any upstream surprise (renamed column, empty cell, HTML page…)
        if kept is None:
            raise
        warn(f"source {name} unusable ({err!r}); keeping its {len(kept)} rows from the last run")
        return kept


def clean(polls: pd.DataFrame) -> pd.DataFrame:
    """Drop hypotheses an upstream typo broke (a candidate twice, a missing share) rather than stop the update."""
    share = pd.to_numeric(polls.share, errors="coerce")
    end = pd.to_datetime(polls.end, errors="coerce", format="%Y-%m-%d")
    broken = polls.duplicated(["hyp", "candidate"], keep=False) | ~share.notna() | end.isna()
    bad = set(polls.hyp[broken])
    if bad:
        warn(f"dropped {len(bad)} malformed hypotheses: {sorted(map(str, bad))[:5]}")
    keep = ~polls.hyp.isin(bad).to_numpy()  # positional: concatenated frames repeat index labels
    return polls[keep].assign(share=share.to_numpy()[keep])


def main() -> None:
    reset()
    RAW.mkdir(parents=True, exist_ok=True)
    previous = pd.read_csv(OUT) if OUT.exists() else None
    mv = load_source("mieuxvoter", MV_URL, load_mieuxvoter, previous)
    sx = load_source("sondax", SONDAX_URL, load_sondax, previous)
    polls = merge(clean(mv), clean(sx))
    try:
        links = notice_links(download(NOTICES_URL, RAW / "notices.html").read_text(errors="ignore"))
    except OSError as err:  # the Commission site being down must not stop the daily update
        print(f"notices list unavailable ({err}); keeping filenames")
        links = {}
    polls = defang(link_refs(polls, links))
    assert polls.groupby("hyp").share.sum().sub(100).abs().max() < 1e-6  # by construction (merge renormalises)
    polls.to_csv(OUT, index=False)
    by_source = polls.drop_duplicates(["pollster", "end"]).source.value_counts().to_dict()
    print(f"{polls.hyp.nunique()} hypotheses, polls per source {by_source}, last fieldwork {polls.end.max()}")


if __name__ == "__main__":
    main()
