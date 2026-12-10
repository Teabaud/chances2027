"""Run: uv run python tests/test_model.py — checks of the scenario layer found by the design audit (2026-10-22)."""

import contextlib
import io
import json
import sys
import tempfile
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "pipeline"))
import alerts
import fetch
import model

alerts.LOG = Path(tempfile.mkdtemp()) / "warnings.log"  # tests trigger warnings on purpose: keep them out of the alert
alerts.PREFIX = "(test) "  # ... and off the run page

POLLS = pd.read_csv(Path(__file__).parent / "fixtures" / "polls.csv")  # frozen: upstream revisions must not fail the build
ASOF = pd.Timestamp("2026-10-21")
REF = model.reference_lineup(POLLS, ASOF)
NAMES = model.candidate_names(POLLS)


def by_key(scenarios: list[dict]) -> dict[str, dict]:
    return {s["key"]: s for s in scenarios}


def test_reference_lineup_matches_the_hand_choice() -> None:
    """On 2026-10-21 the rule gives the line-up that was then picked by hand, and later picks up Lisnard."""
    assert REF == sorted(["arthaud", "roussel", "melenchon", "tondelier", "glucksmann", "attal", "philippe",
                          "retailleau", "dupont-aignan", "le-pen", "zemmour"])
    assert "lisnard" in model.reference_lineup(POLLS, pd.Timestamp("2026-12-09"))


def test_bardella_uses_le_pen_duel_polls() -> None:
    """Bardella duels come from the Le Pen duel polls shifted by the measured gap, not from the strength model."""
    sc = by_key(model.build_scenarios(POLLS, REF, ASOF, NAMES))
    lp, bd = sc[model.lineup_id(REF)], sc["sw-" + model.lineup_id(REF)]
    pairs = model.r2_inputs(bd["polled"], list(bd["avg"].shares.index))
    cands = list(bd["avg"].shares.index)
    rows = pairs[(pairs.i == cands.index("bardella")) | (pairs.j == cands.index("bardella"))]
    opponents_polled_with_le_pen = set(
        lp["polled"].query("a == 'le-pen' or b == 'le-pen'")[["a", "b"]].stack()
    ) - {"le-pen"}
    derived = rows[
        [
            cands[i if cands[j] == "bardella" else j] in opponents_polled_with_le_pen
            for i, j in zip(rows.i, rows.j)
        ]
    ]
    assert len(derived) >= 4, "expected the Le Pen duels to carry over to Bardella"
    assert (derived.model_sd < model.MODEL_SD_FLOOR).all(), (
        "derived duels must not fall back to the strength-model error"
    )


def test_no_look_ahead() -> None:
    """A past date sees only polls published by then: adding future polls must not change anything."""
    past = pd.Timestamp("2026-09-01")
    future = POLLS[pd.to_datetime(POLLS.end) > past]
    only_past = POLLS[pd.to_datetime(POLLS.end) <= past]
    a = by_key(model.build_scenarios(only_past, REF, past, NAMES))
    b = by_key(model.build_scenarios(pd.concat([only_past, future]), REF, past, NAMES))
    assert a.keys() == b.keys(), "the offered line-ups depend on future polls"
    for k in a:
        assert np.allclose(a[k]["avg"].shares, b[k]["avg"].shares), f"{k}: shares depend on future polls"


def test_lineup_id_ignores_the_reference() -> None:
    lineup = [c for c in REF if c != "attal"]
    assert model.lineup_id(lineup) == model.lineup_id(list(reversed(lineup)))
    sc = by_key(model.build_scenarios(POLLS, REF, ASOF, NAMES))
    other_ref = [c for c in REF if c != "philippe"]
    sc2 = by_key(model.build_scenarios(POLLS, other_ref, ASOF, NAMES))
    shared = set(sc) & set(sc2) - {k for k in sc if k.startswith("sw-")}
    assert shared, "the same line-up must keep the same id when the reference changes"


def test_pollster_counts_are_honest() -> None:
    sc = model.build_scenarios(POLLS, REF, ASOF, NAMES)
    for s in sc:
        if s["derived"]:
            assert s["n_pollsters"] is None and s["delta_polls"] >= 3, (
                "Bardella is derived, not 'tested by N pollsters'"
            )
        else:
            assert s["n_pollsters"] == model.pollsters_testing(POLLS, s["lineup"], ASOF), s["key"]


def test_offered_lineups_are_the_reference_and_one_alternative_out() -> None:
    """Owner's design (2026-12-10): « Attal + Philippe · Attal · Philippe », each also with the other RN name."""
    day = pd.Timestamp("2026-12-09")
    ref = model.reference_lineup(POLLS, day)
    sc = model.build_scenarios(POLLS, ref, day, NAMES)
    tested = [s for s in sc if not s["derived"]]
    assert {frozenset(set(ref) - set(s["lineup"])) for s in tested} == {frozenset(), frozenset({"attal"}), frozenset({"philippe"})}
    twins = {s["base"] for s in sc if s["derived"]}
    assert twins == {s["key"] for s in tested}, "every tested line-up must have its Bardella twin"


def test_missing_bardella_pairs_fail_loudly() -> None:
    try:
        model.swap_r2_delta(POLLS[(POLLS["round"] == 2) & (POLLS.candidate != "bardella")], "le-pen", "bardella")
    except ValueError:
        return
    raise AssertionError("no Bardella pair must raise, not return NaN")


def test_append_history_accepts_an_empty_batch() -> None:
    model.append_history("2026-07-15", {})  # must not crash (backfill date before a line-up was tested)


def test_third_party_text_cannot_inject_html() -> None:
    row = {c: "x" for c in fetch.COLUMNS} | {"sponsor": '<img src=x onerror=alert(1)>', "ref": 'https://a" onmouseover="x', "hyp": 7}
    out = fetch.defang(pd.DataFrame([row]))
    assert not out[["sponsor", "ref", "hyp"]].stack().str.contains(r'[<>"]').any()
    assert out.hyp[0] == "7"


def test_poll_without_link_gives_valid_json() -> None:
    """A poll published without a source link (2026-11-04) wrote NaN into summary.json, which the browser cannot parse."""
    row = {"pollster": "x", "start": "2026-11-01", "end": "2026-11-02", "n": 1000, "sponsor": float("nan"), "ref": float("nan")}
    out = model.polls_table(pd.DataFrame([row]))
    assert out[0]["ref"] is None
    json.dumps(out, allow_nan=False)


def test_candidate_never_polled_in_r2_is_not_published() -> None:
    """Teddy Riner entered an offered line-up with no R2 poll (2026-11-18): the run crashed on the proxy table.
    Such a candidate must run, with no R2 figure published (« non sondé »)."""
    major, counts = model.tested_counts(POLLS, pd.Timestamp("2026-11-17"))
    lineup = sorted(next(m for m in counts if "riner" in m)) + [c for c in REF if c not in major]
    (sc,) = model.build_scenarios(POLLS, REF, pd.Timestamp("2026-11-17"), NAMES, only=[lineup], derived=False)
    p1, p2, rn = model.load_params()
    s = model.summarise(model.simulate_scenario(sc, p1, p2, rn, np.random.default_rng(0)), sc["avg"], NAMES)
    by_id = {c["id"]: c for c in s["candidates"]}
    assert by_id["riner"]["p_win"] is None and by_id["riner"]["p_win_if_qualified"] is None
    assert by_id["le-pen"]["p_win"] is not None, "polled candidates keep their figures"
    riner_duels = [d for d in s["duels"] if "riner" in (d["a"], d["b"])]
    assert riner_duels and all(d["unpolled"] and d["p_a"] is None for d in riner_duels)
    json.dumps(s, allow_nan=False)


def bardella_only(polls: pd.DataFrame, since: str) -> pd.DataFrame:
    """Polls after `since` test Bardella where they tested Le Pen (paired hypotheses keep only the Bardella one)."""
    recent = pd.to_datetime(polls.end) > pd.Timestamp(since)
    lp = set(polls[recent & (polls.candidate == "le-pen")].hyp)
    out = polls[~(polls.hyp.isin(lp) & (polls.candidate == "bardella"))].copy()
    out.loc[out.hyp.isin(lp) & (out.candidate == "le-pen"), "candidate"] = "bardella"
    return out


def test_bardella_only_polls_put_bardella_in_the_reference() -> None:
    """If pollsters switch to Bardella the build crashed (2026-12-09 review); now Le Pen becomes the derived scenario."""
    polls, day = bardella_only(POLLS, "2026-10-01"), pd.Timestamp("2026-12-09")
    ref = model.reference_lineup(polls, day)
    assert "bardella" in ref and "le-pen" not in ref
    sc = model.build_scenarios(polls, ref, day, NAMES)
    derived = [s for s in sc if s["derived"]]
    assert derived and all(s["swap"] == ["bardella", "le-pen"] for s in derived)
    assert "le-pen" in derived[0]["lineup"] and "bardella" not in derived[0]["lineup"]


def test_too_few_paired_polls_skip_the_derived_scenario() -> None:
    polls = POLLS[POLLS.candidate != "bardella"]
    sc = model.build_scenarios(polls, model.reference_lineup(polls, ASOF), ASOF, NAMES)
    assert sc and not any(s["derived"] for s in sc)


def test_no_second_round_polls_still_publishes_without_win_chances() -> None:
    """A 2027-04-25 run crashed with no run-off poll in the window (2026-12-09 review)."""
    polls = POLLS[POLLS["round"] == 1]
    (sc,) = [s for s in model.build_scenarios(polls, REF, ASOF, NAMES, derived=False) if s["reference"]]
    p1, p2, rn = model.load_params()
    s = model.summarise(model.simulate_scenario(sc, p1, p2, rn, np.random.default_rng(0)), sc["avg"], NAMES)
    assert all(c["p_win"] is None for c in s["candidates"]) and all(c["p_qualify"] is not None for c in s["candidates"])
    json.dumps(s, allow_nan=False)


def test_a_failing_alternative_line_up_is_skipped() -> None:
    real = model.r1_average

    def flaky(polls: pd.DataFrame, lineup: list[str], *rest):
        if sorted(lineup) != sorted(REF):
            raise ValueError("boom")
        return real(polls, lineup, *rest)

    model.r1_average = flaky
    try:
        sc = model.build_scenarios(POLLS, REF, ASOF, NAMES, derived=False)
    finally:
        model.r1_average = real
    assert [s["reference"] for s in sc] == [True]

def test_a_scenario_failing_in_simulation_is_dropped() -> None:
    """The 2026-11-18 crash was in the simulation of one alternative line-up: it must not stop the others."""
    scenarios = model.build_scenarios(POLLS, REF, ASOF, NAMES, derived=False)
    real = model.simulate_scenario

    def flaky(sc: dict, *rest) -> dict:
        if not sc["reference"]:
            raise IndexError("proxy table")
        return real(sc, *rest)

    model.simulate_scenario = flaky
    try:
        done = model.simulate_all(scenarios, *model.load_params(), np.random.default_rng(0), NAMES)
    finally:
        model.simulate_scenario = real
    assert len(scenarios) > 1 and [sc["reference"] for sc, _, _ in done] == [True]

def test_publication_gate() -> None:
    """Legal blackout (loi 77-808) on both rounds; never republish R1 chances after the vote; nothing after 2 May."""
    from blackout import PARIS, frozen

    def t(*a: int) -> datetime:
        return datetime(*a, tzinfo=PARIS)

    assert not frozen(t(2027, 4, 16, 17, 59), False)
    assert frozen(t(2027, 4, 16, 18, 0), False)
    assert frozen(t(2027, 4, 17, 12), True)
    assert frozen(t(2027, 4, 19, 7), False), "no results entered: never republish R1 chances after the vote"
    assert not frozen(t(2027, 4, 19, 7), True)
    assert frozen(t(2027, 5, 1, 12), True)
    assert frozen(t(2027, 5, 3, 7), True), "nothing is published after the second round"



def test_calendar_reminder_comes_the_evening_before_the_blackout() -> None:
    """site/rappel.ics repeats the date that vote.js derives from the blackout: Thursday 19:00 Paris, tool still open."""
    from datetime import UTC, timedelta

    from blackout import WINDOWS

    at = (WINDOWS[0][0] - timedelta(hours=23)).astimezone(UTC)
    ics = (Path(__file__).resolve().parent.parent / "site" / "rappel.ics").read_text()
    assert f"DTSTART:{at:%Y%m%dT%H%M%SZ}" in ics, "move the reminder in site/rappel.ics with the election date"

def test_r2_scenario_has_two_finalists_and_sums_to_one() -> None:
    sc = model.build_r2_scenario(POLLS, ["le-pen", "philippe"], [30.0, 20.0], pd.Timestamp("2026-12-09"), NAMES)
    p1, p2, rn = model.load_params()
    s = model.summarise(model.simulate_scenario(sc, p1, p2, rn, np.random.default_rng(0)), sc["avg"], NAMES)
    assert [c["p_qualify"] for c in s["candidates"]] == [1.0, 1.0]
    assert abs(sum(c["p_win"] for c in s["candidates"]) - 1) < 1e-9
    assert {c["id"] for c in s["candidates"]} == {"le-pen", "philippe"} and not sc["derived"]
    json.dumps(s, allow_nan=False)


def test_r2_scenario_for_a_never_polled_duel_publishes_no_win_chance() -> None:
    sc = model.build_r2_scenario(POLLS, ["arthaud", "roussel"], [22.0, 21.0], pd.Timestamp("2026-12-09"), NAMES)
    p1, p2, rn = model.load_params()
    s = model.summarise(model.simulate_scenario(sc, p1, p2, rn, np.random.default_rng(0)), sc["avg"], NAMES)
    assert all(c["p_win"] is None for c in s["candidates"])
    json.dumps(s, allow_nan=False)

def test_results_file_rejects_unknown_ids() -> None:
    """A typo in data/results.toml (« lepen ») must fail the build loudly, not publish an unpolled duel."""
    path = Path(tempfile.mkdtemp()) / "results.toml"
    known = set(POLLS.candidate)
    try:
        path.write_text('[r1]\nqualified = ["le-pen", "philippe"]\nshares = [30.1, 19.9]\n')
        assert model.load_results(path, known) == {"qualified": ["le-pen", "philippe"], "shares": [30.1, 19.9]}
        path.write_text('[r1]\nqualified = ["lepen", "philippe"]\nshares = [30.1, 19.9]\n')
        try:
            model.load_results(path, known)
        except ValueError:
            pass
        else:
            raise AssertionError("unknown candidate id accepted")
    finally:
        path.unlink(missing_ok=True)
    assert model.load_results(path, known) is None, "no file: first-round phase"

def test_pollster_names_match_across_sources() -> None:
    """Sondax writes « Cluster 17 », MieuxVoter « Cluster17 »: one pollster, else the same poll counts twice."""
    for raw, want in [("Cluster 17", "cluster17"), ("Cluster17", "cluster17"), ("Toluna Harris Interactive", "harris"),
                      ("Harris", "harris"), ("ELABE", "elabe"), ("Élabe", "elabe"), ("Ipsos BVA", "ipsos"), ("IFOP", "ifop")]:
        assert fetch.pollster_id(raw) == want, raw


def test_same_poll_one_day_apart_is_kept_once() -> None:
    def row(src: str, end: str, hyp: str) -> dict:
        return {"source": src, "pollster": "ifop", "start": "2026-12-01", "end": end, "n": 1000, "round": 1,
                "hyp": hyp, "candidate": "x", "share": 100.0, "ref": "", "name": "X", "sponsor": None}

    out = fetch.merge(pd.DataFrame([row("mieuxvoter", "2026-12-03", "a")]), pd.DataFrame([row("sondax", "2026-12-04", "b")]))
    assert list(out.source) == ["mieuxvoter"]


def load_offline(loader) -> pd.DataFrame:
    """fetch.load_source with the download stubbed out: the loader alone decides what the source returns."""
    real, fetch.download = fetch.download, lambda url, dest: dest
    try:
        return fetch.load_source("mieuxvoter", "unused", loader, POLLS)
    finally:
        fetch.download = real


def test_failing_source_keeps_its_previous_rows() -> None:
    def renamed_column(path: Path) -> pd.DataFrame:
        raise KeyError("nom_institut")

    def unreachable(path: Path) -> pd.DataFrame:
        raise OSError("HTTP Error 404")

    for loader in (renamed_column, unreachable):
        assert len(load_offline(loader)) == (POLLS.source == "mieuxvoter").sum(), loader.__name__


def test_truncated_source_counts_as_failed() -> None:
    out = load_offline(lambda path: POLLS[POLLS.source == "mieuxvoter"].head(10))  # loaders return COLUMNS rows
    assert len(out) == (POLLS.source == "mieuxvoter").sum()


def test_duplicate_candidate_drops_the_hypothesis_not_the_build() -> None:
    out = fetch.clean(pd.concat([POLLS, POLLS.head(1)]))
    assert not out.duplicated(["hyp", "candidate"]).any() and POLLS.hyp.iloc[0] not in set(out.hyp)


def test_unknown_pollster_warns_once_per_name() -> None:
    """pollster_id runs per row: a new pollster flooded warnings.log past GitHub's comment size (review C1)."""
    alerts.reset()
    pd.Series(["Viavoice"] * 50 + ["CSA"] * 30).map(fetch.pollster_id)
    lines = alerts.LOG.read_text().splitlines()
    assert len(lines) == 2, lines[:3]


def test_odd_cells_drop_their_hypothesis() -> None:
    """« <1 » as a share or a malformed date crashed the build outside load_source's guard (review I1)."""
    bad = POLLS.copy().astype({"share": object})
    h1, h2 = POLLS.hyp.unique()[:2]
    bad.loc[bad.hyp == h1, "share"] = "<1"
    bad.loc[bad.hyp == h2, "end"] = "pas une date"
    out = fetch.clean(bad)
    assert not {h1, h2} & set(out.hyp) and len(set(out.hyp)) == POLLS.hyp.nunique() - 2
    fetch.merge(out[out.source == "mieuxvoter"], out[out.source == "sondax"])


def test_any_loader_error_keeps_the_previous_rows() -> None:
    def nan_name(path: Path) -> pd.DataFrame:
        raise TypeError("normalize() argument 2 must be str, not float")  # an empty pollster or candidate cell

    assert len(load_offline(nan_name)) == (POLLS.source == "mieuxvoter").sum()


def test_backfill_skips_a_past_date_that_fails() -> None:
    """A newly offered line-up gets its past recomputed; one failing past date must not stop the build (review I2)."""
    out, polls_path, real = model.OUT, model.POLLS, model.simulate_scenario
    model.OUT, model.POLLS = Path(tempfile.mkdtemp()), Path(__file__).parent / "fixtures" / "polls.csv"
    try:
        model.main(pd.Timestamp("2026-12-09"))
        (model.OUT / "history.csv").unlink()

        def broken(*a, **k):
            raise IndexError("proxy table")

        model.simulate_scenario = broken
        model.backfill_history()
    finally:
        model.OUT, model.POLLS, model.simulate_scenario = out, polls_path, real


def test_r2_scenario_with_no_run_off_poll_in_the_window() -> None:
    """Between rounds with no head-to-head in the last 120 days the reference scenario crashed (review M1)."""
    sc = model.build_r2_scenario(POLLS, ["le-pen", "philippe"], [30.0, 20.0], pd.Timestamp("2027-04-19"), NAMES)
    p1, p2, rn = model.load_params()
    s = model.summarise(model.simulate_scenario(sc, p1, p2, rn, np.random.default_rng(0)), sc["avg"], NAMES)
    assert all(c["p_win"] is None for c in s["candidates"])
    json.dumps(s, allow_nan=False)



def test_deliberate_warnings_stay_off_the_run_page() -> None:
    """The tests' injected failures showed as ~10 « ::warning:: » annotations on every daily run, burying real ones."""
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        alerts.warn("injected")
    assert "::warning::" not in out.getvalue(), out.getvalue()

if __name__ == "__main__":
    for name, fn in [(n, f) for n, f in globals().items() if n.startswith("test_")]:
        fn()
        print(f"ok  {name}")
