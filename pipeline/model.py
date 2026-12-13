"""Daily forecast: poll averages → R2 strengths → Monte Carlo → site/data/.

R2 for unpolled pairs: Bradley–Terry strengths, logit r_AB = s_A − s_B, least squares on polled pairs.
Candidates never polled in R2 get the weakest polled strength; their R2 figures are published as « non sondé ».
"""

import hashlib
import json
import sys
import tomllib
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
from aggregate import (
    R1_WINDOW_DAYS,
    R2_WINDOW_DAYS,
    R1Average,
    pollsters_testing,
    r1_average,
    r2_averages,
    tested_counts,  # noqa: F401 — re-exported for the tests
)
from alerts import warn
from blackout import R1_DATE as R1_DAY
from blackout import R2_DATE as R2_DAY
from blackout import RESULTS
from blackout import WINDOWS as BLACKOUT
from simulate import ErrorParams, draw_r1, draw_r2, outcomes, sigma

ROOT = Path(__file__).resolve().parent.parent
POLLS = ROOT / "data" / "polls.csv"
PARAMS = ROOT / "data" / "error_params.json"
BACKTEST = ROOT / "site" / "data" / "backtest.json"
OUT = ROOT / "site" / "data"
R1_DATE, R2_DATE = pd.Timestamp(R1_DAY), pd.Timestamp(R2_DAY)
N_DRAWS = 10_000
REGISTERED = 49_000_000  # ponytail: 2022 figures held fixed; update with the 2027 electoral roll
TURNOUT_EXPRESSED_R1, TURNOUT_EXPRESSED_R2 = 0.72, 0.63
MODEL_SD_FLOOR = 0.15  # logit; error of a strength-model estimate for an unpolled pair
QUANTILES = [0.05, 0.1, 0.5, 0.9, 0.95]
REFERENCE_COVERAGE = 0.5  # in the reference line-up if in ≥ half the recent R1 hypotheses, pollsters weighted equally
MIN_LINEUP_POLLSTERS = 3  # an alternative line-up is offered only if this many pollsters tested it recently
MIN_DELTA_POLLS = 3  # the derived scenario needs this many polls that tested both SWAP names
# The visitor can take one of these out of the reference line-up (site: « Attal + Philippe · Attal · Philippe »),
# each line-up offered only while MIN_LINEUP_POLLSTERS tested it. Which candidates: the owner's call (2026-12-10).
ALTERNATIVES: tuple[str, ...] = ("attal", "philippe")
# One RN candidate is estimated from the polls of the other: whichever the polls cover is in the reference line-up,
# the other is derived. Set to None once the candidacy is settled.
SWAP: tuple[str, str] | None = ("le-pen", "bardella")
HISTORY_START = pd.Timestamp("2026-07-15")  # first date of the history chart (day after the appeal ruling)
POLL_LOGIT_SD = 0.065  # sampling sd of one R2 poll in logit (n ≈ 1000)


def load_params() -> tuple[ErrorParams, ErrorParams, dict]:
    raw = json.loads(PARAMS.read_text())
    return ErrorParams(**raw["r1"]), ErrorParams(**raw["r2"]), raw["r2_rn_bias"]


def fit_strengths(pairs: pd.DataFrame, cands: list[str]) -> tuple[pd.Series, float]:
    """Least-squares strengths (anchored at mean 0) and leave-one-pair-out RMSE."""

    def solve(rows: pd.DataFrame) -> pd.Series:
        known = sorted(set(rows.a) | set(rows.b))
        x = np.zeros((len(rows) + 1, len(known)))
        for i, (a, b) in enumerate(zip(rows.a, rows.b)):
            x[i, known.index(a)], x[i, known.index(b)] = 1, -1
        x[-1, :] = 1  # anchor
        sol = np.linalg.lstsq(x, np.append(rows.logit_a.to_numpy(), 0), rcond=None)[0]
        return pd.Series(sol, index=known)

    # all polled pairs (not only this line-up): proxies may borrow a non-running neighbour's strength
    s = solve(pairs)
    errs = []
    for i in range(len(pairs)):
        rest = pairs.drop(pairs.index[i])
        a, b = pairs.a.iloc[i], pairs.b.iloc[i]
        if len(rest) and {a, b} <= set(rest.a) | set(rest.b):
            si = solve(rest)
            errs.append(si[a] - si[b] - pairs.logit_a.iloc[i])
    rmse = float(np.sqrt(np.mean(np.square(errs)))) if errs else MODEL_SD_FLOOR
    return s, max(rmse, MODEL_SD_FLOOR)


def r2_inputs(polled: pd.DataFrame, cands: list[str]) -> pd.DataFrame:
    """One row per pair of scenario candidates (i < j): mu (logit share of i), model_sd, polled and unpolled flags.
    `polled` holds the head-to-head averages of the scenario (already transformed for a derived scenario), with
    `extra_sd` > 0 for pairs derived from another candidate's polls. A candidate in no polled duel gets the weakest
    polled strength, so the simulation still has a winner; their duels are `unpolled` and never published."""
    flip = polled.a > polled.b
    polled = polled.copy()
    polled.loc[flip, ["a", "b"]] = polled.loc[flip, ["b", "a"]].to_numpy()
    polled.loc[flip, "logit_a"] *= -1
    if polled.empty:  # no run-off poll in the window: every duel is unpolled, no R2 figure published
        strengths, model_sd = pd.Series(dtype=float), MODEL_SD_FLOOR
    else:
        strengths, model_sd = fit_strengths(polled, cands)
    # ponytail: one rule for every never-polled candidate, no political neighbour. Judgement: pollsters test the duels
    # they find plausible, so an untested candidate is assumed no stronger than the weakest tested one.
    unpolled = {c for c in cands if c not in strengths}
    weakest = strengths.min() if len(strengths) else 0.0
    strengths = pd.concat([strengths, pd.Series(weakest, index=sorted(unpolled))])
    poll_map = {(a, b): r for a, b, r in zip(polled.a, polled.b, polled.itertuples())}
    rows = []
    for i, a in enumerate(cands):
        for j in range(i + 1, len(cands)):
            b = cands[j]
            u = a in unpolled or b in unpolled
            key, sign = ((a, b), 1) if a < b else ((b, a), -1)
            model_mu = strengths[a] - strengths[b]
            if key in poll_map:
                r = poll_map[key]
                var_poll = POLL_LOGIT_SD**2 / r.n_eff + r.extra_sd**2
                mu = (sign * r.logit_a / var_poll + model_mu / model_sd**2) / (1 / var_poll + 1 / model_sd**2)
                pl = bool(r.extra_sd == 0)
                rows.append({"i": i, "j": j, "mu": mu, "model_sd": float(r.extra_sd), "polled": pl, "unpolled": u})
            else:
                rows.append({"i": i, "j": j, "mu": model_mu, "model_sd": model_sd, "polled": False, "unpolled": u})
    return pd.DataFrame(rows)


def swap_pair(reference: list[str]) -> tuple[str, str] | None:
    """(SWAP name in the reference line-up, the other one) — the derived scenario substitutes the second."""
    if SWAP is None:
        return None
    a, b = SWAP
    return (a, b) if a in reference else (b, a) if b in reference else None


def swap_r2_delta(r2: pd.DataFrame, out: str, into: str) -> tuple[float, float, int]:
    """Mean and s.e. of logit(`into` vs X) − logit(`out` vs X), same poll and opponent; number of pairs."""
    hyp = r2.groupby("hyp").agg(
        cands=("candidate", frozenset), pollster=("pollster", "first"), end=("end", "first")
    )
    share = r2.set_index(["hyp", "candidate"]).share
    deltas = []
    for _, g in hyp.groupby(["pollster", "end"]):
        for h_in, c_in in g.cands.items():
            if into not in c_in or len(c_in) != 2:
                continue
            (x,) = c_in - {into}
            match = g.index[g.cands == frozenset({out, x})]
            if len(match):
                deltas.append(
                    np.log(share[h_in, into] / share[h_in, x]) - np.log(share[match[0], out] / share[match[0], x])
                )
    if len(deltas) < 2:
        raise ValueError(f"only {len(deltas)} R2 polls tested both {out} and {into} against the same opponent")
    d = np.array(deltas)
    return float(d.mean()), float(d.std(ddof=1) / np.sqrt(len(d))), len(d)


def swap_r1_delta(r1: pd.DataFrame, out: str, into: str) -> tuple[pd.Series, pd.Series, int]:
    """Mean and s.e. of log-share changes when `into` replaces `out` in an otherwise identical hypothesis of the
    same poll (indexed with `out` renamed `into`); number of such pairs."""
    lineups = r1.groupby("hyp").candidate.agg(frozenset)
    meta = r1.drop_duplicates("hyp").set_index("hyp")[["pollster", "end"]].assign(lineup=lineups)
    deltas = []
    for _, g in meta.groupby(["pollster", "end"]):
        for h_in, lu_in in g.lineup.items():
            if into not in lu_in:
                continue
            match = g.index[g.lineup == (lu_in - {into}) | {out}]
            if len(match):
                p_in = r1[r1.hyp == h_in].set_index("candidate").share
                p_out = r1[r1.hyp == match[0]].set_index("candidate").share.rename({out: into})
                deltas.append(np.log(p_in) - np.log(p_out))
    if len(deltas) < MIN_DELTA_POLLS:
        raise ValueError(f"only {len(deltas)} R1 polls tested both {out} and {into} in the same line-up")
    d = pd.DataFrame(deltas)
    return d.mean(), d.std() / np.sqrt(d.count()), len(d)


def as_swap(polled: pd.DataFrame, out: str, into: str, delta: float, se: float) -> pd.DataFrame:
    """`out` head-to-heads turned into `into` ones: rename, shift by the measured gap, carry its uncertainty.
    Real `into` duels polled in the window take precedence over derived ones."""
    has_into = (polled.a == into) | (polled.b == into)
    real = set(map(frozenset, polled.loc[has_into, ["a", "b"]].to_numpy()))
    moved = polled[~has_into].copy()
    in_a, in_b = moved.a == out, moved.b == out
    moved.loc[in_a, "logit_a"] += delta
    moved.loc[in_b, "logit_a"] -= delta
    moved.loc[in_a | in_b, "extra_sd"] = se
    moved = moved.replace({"a": {out: into}, "b": {out: into}})
    derived = moved[[frozenset((a, b)) not in real for a, b in zip(moved.a, moved.b)]]
    return pd.concat([derived, polled[has_into]], ignore_index=True)


def lineup_id(lineup: list[str]) -> str:
    """Identity of a line-up = its candidates (not a difference from the reference): same id whatever the
    reference list, so the history of a line-up never mixes two different fields."""
    return "lu-" + hashlib.sha1(",".join(sorted(lineup)).encode()).hexdigest()[:8]


def lineup_label(lineup: list[str], reference: list[str], names: dict[str, str]) -> str:
    """Short label vs the reference, surnames only: 'avec Hollande, sans Glucksmann, sans Attal'."""
    surname = lambda c: names.get(c, c).split(" ", 1)[-1]  # 'Marine Le Pen' -> 'Le Pen'
    return ", ".join(
        [f"avec {surname(c)}" for c in lineup if c not in reference]
        + [f"sans {surname(c)}" for c in reference if c not in lineup]
    )


def tested_lineups(r1: pd.DataFrame, reference: list[str], asof: pd.Timestamp) -> list[list[str]]:
    """The reference line-up, then the reference without one of ALTERNATIVES, for each such line-up tested by
    ≥ MIN_LINEUP_POLLSTERS pollsters recently."""
    without = [[c for c in reference if c != alt] for alt in ALTERNATIVES if alt in reference]
    return [reference] + [lu for lu in without if pollsters_testing(r1, lu, asof) >= MIN_LINEUP_POLLSTERS]


def reference_lineup(polls: pd.DataFrame, asof: pd.Timestamp) -> list[str]:
    """Candidates in at least REFERENCE_COVERAGE of the R1 hypotheses of the last R1_WINDOW_DAYS, each pollster
    weighing the same however many hypotheses it tests. Computed, not hand-picked: who runs is not our call."""
    r1 = polls[polls["round"] == 1]
    end = pd.to_datetime(r1.end)
    recent = r1[(end <= asof) & (end > asof - pd.Timedelta(days=R1_WINDOW_DAYS))]
    n_hyps = recent.groupby("pollster").hyp.nunique()
    share = recent.groupby(["pollster", "candidate"]).hyp.nunique().div(n_hyps, level="pollster")
    coverage = share.groupby("candidate").sum() / len(n_hyps)
    kept = set(coverage[coverage >= REFERENCE_COVERAGE].index)
    if SWAP and set(SWAP) <= kept:  # both RN names tested: the reference keeps the more covered, the other is derived
        kept.discard(min(SWAP, key=lambda c: coverage[c]))
    lineup = sorted(kept)
    if not pollsters_testing(r1, lineup, asof):
        raise ValueError(f"no pollster tested the computed reference line-up {lineup}")
    return lineup


def candidate_names(polls: pd.DataFrame) -> dict[str, str]:
    return polls.dropna(subset=["name"]).drop_duplicates("candidate").set_index("candidate").name.to_dict()


def build_scenarios(
    polls: pd.DataFrame,
    reference: list[str],
    asof: pd.Timestamp,
    names: dict[str, str],
    only: list[list[str]] | None = None,
    derived: bool = True,
) -> list[dict]:
    """Every scenario for one date, from the polls published by then (no look-ahead): each tested line-up (or the
    given `only` line-ups, for the history backfill), plus the reference line-up with the other SWAP name, derived
    from the polls of the first (R1 and R2) shifted by the gap measured in polls that tested both. Too few such
    polls: no derived scenario."""
    polls = polls[pd.to_datetime(polls.end) <= asof]
    r1, r2 = polls[polls["round"] == 1], polls[polls["round"] == 2]
    d1 = (R1_DATE - asof).days
    polled = r2_averages(r2, asof, (R2_DATE - asof).days).assign(extra_sd=0.0)
    out = []
    d2 = (R2_DATE - asof).days
    for lineup in only if only is not None else tested_lineups(r1, reference, asof):
        is_ref = sorted(lineup) == sorted(reference)
        try:
            avg = r1_average(r1, lineup, asof, d1)
            n_pollsters = pollsters_testing(r1, lineup, asof)
        except Exception as err:  # one odd line-up must not take the others down; the reference must not fail
            if is_ref:
                raise
            if only is None:  # today's run only: past dates would repeat the same warning every day
                warn(f"line-up {lineup_label(lineup, reference, names)} skipped: {err!r}")
            continue
        if avg.polls.empty:
            continue
        out.append(
            {
                "key": lineup_id(lineup),
                "d2": d2,
                "derived": False,
                "swap": None,
                "lineup": lineup,
                "reference": is_ref,
                "avg": avg,
                "extra_sd": None,
                "polled": polled,
                "n_pollsters": n_pollsters,
                "delta_polls": None,
                "base": None,
                "label": "Liste de référence" if is_ref else lineup_label(lineup, reference, names),
            }
        )
    pair = swap_pair(reference)
    if not (derived and pair and out):
        return out
    name_out, name_in = pair
    try:
        delta1, se1, n1 = swap_r1_delta(r1, name_out, name_in)
        delta2, se2, _ = swap_r2_delta(r2, name_out, name_in)
    except ValueError:
        return out  # main() reports it for today; past dates simply have no derived history
    polled_d = as_swap(polled, name_out, name_in, delta2, se2)
    # ponytail: one gap for every line-up, i.e. the Le Pen/Bardella gap is assumed not to depend on who else runs
    for base in [s for s in out if name_out in s["lineup"]]:
        avg = base["avg"]
        shares = avg.shares.rename({name_out: name_in})
        log_s = np.log(shares) + delta1.reindex(shares.index).fillna(0)
        shares_d = (100 * np.exp(log_s) / np.exp(log_s).sum()).sort_values(ascending=False)
        out.append(
            {
                **base,
                "key": "sw-" + base["key"],
                "derived": True,
                "swap": [name_out, name_in],
                "lineup": [name_in if c == name_out else c for c in base["lineup"]],
                "avg": type(avg)(shares_d, avg.d_eff, avg.polls),
                "extra_sd": se1.reindex(shares_d.index).fillna(0).to_numpy(),
                "polled": polled_d,
                "n_pollsters": None,
                "delta_polls": n1,
                "base": base["key"],
            }
        )
    return out


def load_results(path: Path, known: set[str]) -> dict | None:
    """First-round results, entered by hand on election night: {"qualified": [a, b], "shares": [x, y]}, or None."""
    if not path.exists():
        return None
    r1 = tomllib.loads(path.read_text())["r1"]
    qualified, shares = list(r1["qualified"]), [float(x) for x in r1["shares"]]
    if len(qualified) != 2 or len(shares) != 2 or not set(qualified) <= known:
        raise ValueError(f"{path.name}: need 2 candidate ids from polls.csv and 2 shares, got {qualified} {shares}")
    return {"qualified": qualified, "shares": shares}


def build_r2_scenario(
    polls: pd.DataFrame, qualified: list[str], shares: list[float], asof: pd.Timestamp, names: dict[str, str]
) -> dict:
    """Between the rounds: the two finalists (both qualify in every draw), the run-off from their head-to-head
    polls only. A duel never polled gets no published win chance, as before the first round."""
    polls = polls[pd.to_datetime(polls.end) <= asof]
    r2 = polls[polls["round"] == 2]
    d2 = (R2_DATE - asof).days
    pair = set(qualified)
    polled = r2_averages(r2, asof, d2).assign(extra_sd=0.0)
    polled = polled[polled.a.isin(pair) & polled.b.isin(pair)]  # a boolean mask, also when no duel is in the window
    in_window = pd.to_datetime(r2.end) > asof - pd.Timedelta(days=R2_WINDOW_DAYS)
    duel_hyps = r2.groupby("hyp").candidate.agg(set).map(lambda c: c == pair)
    used = r2[in_window & r2.hyp.map(duel_hyps)]
    return {
        "key": "r2-" + lineup_id(qualified),
        "d2": d2,
        "derived": False,
        "swap": None,
        "lineup": qualified,
        "reference": True,
        "avg": R1Average(pd.Series(shares, index=qualified).sort_values(ascending=False), 0.0, used),
        "extra_sd": None,
        "polled": polled,
        "n_pollsters": int(used.pollster.nunique()),
        "delta_polls": None,
        "base": None,
        "label": "Second tour",
    }


def simulate_scenario(
    sc: dict, p1: ErrorParams, p2: ErrorParams, rn_bias: dict, rng: np.random.Generator
) -> dict:
    avg, polled = sc["avg"], sc["polled"]
    cands = list(avg.shares.index)
    r1 = draw_r1(avg.shares.to_numpy() / 100, avg.d_eff, p1, rng, N_DRAWS, sc["extra_sd"])
    pairs = r2_inputs(polled, cands)
    pair_arr = pairs[["i", "j"]].to_numpy()
    pair_index = np.zeros((len(cands), len(cands)), dtype=int)
    pair_index[pair_arr[:, 0], pair_arr[:, 1]] = np.arange(len(pairs))
    # days to R2 + age of the head-to-head polls; days to R2 alone when none is in the window
    d2_eff = float(np.average(polled.d_eff, weights=polled.n_eff)) if len(polled) else float(sc["d2"])
    is_rn = np.isin(cands, rn_bias["candidates"])
    r2 = draw_r2(
        pairs.mu.to_numpy(),
        pair_arr,
        pairs.model_sd.to_numpy(),
        float(p2.scale * sigma(d2_eff, p2)),
        p2.nu,
        len(cands),
        rng,
        N_DRAWS,
        is_rn * rn_bias["mean"],
        is_rn * rn_bias["sd"],
    )
    return {"cands": cands, "r1": r1, "r2": r2, "pairs": pairs, "pair_index": pair_index}


def summarise(sim: dict, avg, names: dict[str, str]) -> dict:
    cands, r1, r2, pairs = sim["cands"], sim["r1"], sim["r2"], sim["pairs"]
    first, second, winner = outcomes(r1, r2, sim["pair_index"])
    k = len(cands)
    qualify = np.array([((first == c) | (second == c)).mean() for c in range(k)])
    win = np.bincount(winner, minlength=k) / len(winner)
    assert abs(win.sum() - 1) < 1e-9 and abs(qualify.sum() - 2) < 1e-9
    a, b = np.minimum(first, second), np.maximum(first, second)
    finals = (
        pd.DataFrame({"a": a, "b": b, "a_wins": winner == a})
        .groupby(["a", "b"])
        .agg(p=("a_wins", "size"), p_a_wins=("a_wins", "mean"))
        .reset_index()
    )
    finals["p"] /= len(winner)
    pair_polled = {(i, j): bool(pl) for i, j, pl in zip(pairs.i, pairs.j, pairs.polled)}
    pair_unpolled = {(i, j): bool(u) for i, j, u in zip(pairs.i, pairs.j, pairs.unpolled)}
    # no R2 poll at all: their duels rest on an assumed strength, so no R2 figure is published for them
    no_r2 = {c for c in range(k) if pairs.unpolled[(pairs.i == c) | (pairs.j == c)].all()}
    duel = [
        {
            "a": cands[i],
            "b": cands[j],
            "p_a": None if u else float((r2[:, n] > 0.5).mean()),
            "share_a": None if u else float(np.median(r2[:, n])),
            "polled": bool(pl),
            "unpolled": bool(u),
        }
        for n, (i, j, pl, u) in enumerate(zip(pairs.i, pairs.j, pairs.polled, pairs.unpolled))
    ]
    q = np.quantile(r1, QUANTILES, axis=0)
    return {
        "candidates": [
            {
                "id": c,
                "name": names.get(c, c),
                "poll_avg": float(avg.shares[c]),
                "share_q": {str(qq): float(100 * q[n, i]) for n, qq in enumerate(QUANTILES)},
                "p_qualify": float(qualify[i]),
                "p_win": None if i in no_r2 else float(win[i]),
                "p_win_if_qualified": float(win[i] / qualify[i]) if qualify[i] > 0 and i not in no_r2 else None,
            }
            for i, c in enumerate(cands)
        ],
        "finals": [
            {
                "a": cands[r.a],
                "b": cands[r.b],
                "p": float(r.p),
                "p_a_wins": None if pair_unpolled[(r.a, r.b)] else float(r.p_a_wins),
                "polled": pair_polled[(r.a, r.b)],
            }
            for r in finals.sort_values("p", ascending=False).head(10).itertuples()
        ],
        "duels": duel,
    }


def export_draws(sim: dict, scen: str) -> None:
    (np.round(sim["r1"] * 10000)).astype("<u2").tofile(OUT / f"r1_{scen}.bin")
    # the run-offs: only who wins each draw, one bit (1: the lower-indexed candidate of the pair), in draw-major order
    # as site/vote-logic.js reads it. The vote share took 2 bytes where the test only asks « above 50 % ? »: 1.3 MB
    # downloaded for 82 KB of answer. From the exact share, as summarise() counts the published winners, so the test's
    # run-offs are the home page's (rounding to 2 bytes first gave a few draws in 10 000 to the other candidate).
    # A new name (r2b_, not r2_): a page still holding the old code fails to load it (an odd-length 404 page) instead
    # of misreading the bits.
    np.packbits(sim["r2"].ravel() > 0.5, bitorder="little").tofile(OUT / f"r2b_{scen}.bin")


def polls_table(used: pd.DataFrame) -> list[dict]:
    """One row per poll (not per hypothesis or scenario), for the legal mentions."""
    polls = used.sort_values("end").drop_duplicates(["pollster", "start", "end"])
    return [
        {
            "pollster": r.pollster,
            "start": r.start,
            "end": r.end,
            "n": None if pd.isna(r.n) else int(r.n),
            "sponsor": None if pd.isna(r.sponsor) else r.sponsor,
            "ref": None if pd.isna(r.ref) else r.ref,
        }
        for r in polls.itertuples()
    ]


def simulate_all(
    scenarios: list[dict], p1: ErrorParams, p2: ErrorParams, rn_bias: dict, rng: np.random.Generator, names: dict
) -> list[tuple[dict, dict, dict]]:
    """(scenario, simulation, published summary) for each scenario that runs; a failing one is dropped with a
    warning, unless it is the reference line-up, which nothing can replace."""
    done = []
    for sc in scenarios:
        try:
            sim = simulate_scenario(sc, p1, p2, rn_bias, rng)
            done.append((sc, sim, scenario_summary(sc, sim, names)))
        except Exception as err:
            if sc["reference"] and not sc["derived"]:
                raise
            warn(f"scenario {sc['label']}{' (derived)' if sc['derived'] else ''} dropped: {err!r}")
    return done


def scenario_summary(sc: dict, sim: dict, names: dict[str, str]) -> dict:
    fields = ["derived", "swap", "lineup", "reference", "label", "n_pollsters", "delta_polls", "base"]
    return {
        **{k: sc[k] for k in fields},
        "d_eff": sc["avg"].d_eff,
        **summarise(sim, sc["avg"], names),
        "pairs": sim["pairs"][["i", "j"]].to_numpy().tolist(),
    }


def main(asof: pd.Timestamp | None = None) -> None:
    asof = asof or pd.Timestamp(date.today())
    OUT.mkdir(parents=True, exist_ok=True)
    for stale in OUT.glob("r*_*.bin"):  # the offered scenarios change from day to day
        stale.unlink()
    polls = pd.read_csv(POLLS)
    names = candidate_names(polls)
    p1, p2, rn_bias = load_params()
    backtest = json.loads(BACKTEST.read_text())
    results = load_results(RESULTS, set(polls.candidate))
    if results:  # between the rounds: only the run-off of the two finalists
        scenarios = [build_r2_scenario(polls, results["qualified"], results["shares"], asof, names)]
    else:
        reference = reference_lineup(polls, asof)
        scenarios = build_scenarios(polls, reference, asof, names)
        if swap_pair(reference) and not any(s["derived"] for s in scenarios):
            warn(f"no derived scenario for {swap_pair(reference)}: too few polls tested both names")
    rng = np.random.default_rng(int(asof.strftime("%Y%m%d")))
    summary = {
        "asof": asof.date().isoformat(),
        "phase": "r2" if results else "r1",
        "r1_date": R1_DATE.date().isoformat(),
        "r2_date": R2_DATE.date().isoformat(),
        "n_draws": N_DRAWS,
        "electorate": {
            "registered": REGISTERED,
            "expressed_r1": TURNOUT_EXPRESSED_R1,
            "expressed_r2": TURNOUT_EXPRESSED_R2,
        },
        # the site warns when the latest fieldwork is old (statusNote in site/common.js)
        "freshness": {
            "last_poll_end": str(polls.end.max()),
            "by_source": {k: str(v) for k, v in polls.groupby("source").end.max().items()},
        },
        "params": {"r1": p1.to_dict(), "r2": p2.to_dict(), "r2_rn_bias": rn_bias},
        # constants the site uses: defined once here and in backtest.py / blackout.py, never retyped in JS
        "constants": {
            "window_days": R1_WINDOW_DAYS,
            "min_lineup_pollsters": MIN_LINEUP_POLLSTERS,
            "alternatives": list(ALTERNATIVES),
            "late_days": backtest["late_days"],
            "blackout": [[a.isoformat(), b.isoformat()] for a, b in BLACKOUT],
        },
        "mae_by_horizon": backtest[
            "mae_by_horizon"
        ],  # poll error by days before R1, for the « too early » caveat
        "reference": next(s["key"] for s in scenarios if not s["derived"] and s["reference"]),
        "scenarios": {},
    }
    done = simulate_all(scenarios, p1, p2, rn_bias, rng, names)
    for sc, sim, sc_summary in done:
        summary["scenarios"][sc["key"]] = sc_summary
        export_draws(sim, sc["key"])
    scenarios = [sc for sc, _, _ in done]
    used = pd.concat([sc["avg"].polls for sc in scenarios]).drop_duplicates("hyp")
    summary["polls_used"] = polls_table(used)
    summary["r2_polled"] = (
        scenarios[0]["polled"].assign(last=lambda d: d["last"].astype(str)).to_dict("records")
    )
    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1, allow_nan=False))
    append_history(summary["asof"], summary["scenarios"])
    for s in summary["scenarios"].values():
        top = sorted((c for c in s["candidates"] if c["p_win"] is not None), key=lambda c: -c["p_win"])[:4]
        print(f"{'derived' if s['derived'] else '':8} {s['label'][:40]:40}", " · ".join(f"{c['id']} {c['p_win']:.0%}" for c in top))


def append_history(day: str, scenarios: dict) -> None:
    if not scenarios:  # e.g. a backfill date before a line-up was first tested
        return
    path = OUT / "history.csv"
    new = pd.DataFrame(
        [
            {
                "date": day,
                "scenario": k,
                "candidate": c["id"],
                "poll_avg": round(c["poll_avg"], 2),
                "p_qualify": round(c["p_qualify"], 4),
                "p_win": None if c["p_win"] is None else round(c["p_win"], 4),
                "n_pollsters": s["n_pollsters"],
            }
            for k, s in scenarios.items()
            for c in s["candidates"]
        ]
    )
    if path.exists():
        old = pd.read_csv(path)
        old = old[[(d, k) not in set(zip(new.date, new.scenario)) for d, k in zip(old.date, old.scenario)]]
        new = pd.concat([old, new]).sort_values(["date", "scenario"])
    new.to_csv(path, index=False)


def backfill_history() -> None:
    """Give every scenario offered today a past: weekly from HISTORY_START, plus every date already in the history,
    computed from the polls published by each date (line-ups tested by fewer pollsters then are drawn dashed)."""
    summary = json.loads((OUT / "summary.json").read_text())
    if summary.get("phase") == "r2":  # the run-off scenario has no past before the first-round results
        return
    offered = summary["scenarios"]
    path = OUT / "history.csv"
    hist = pd.read_csv(path) if path.exists() else pd.DataFrame(columns=["date", "scenario"])
    weekly = pd.date_range(HISTORY_START, pd.Timestamp(summary["asof"]) - pd.Timedelta(days=1), freq="7D")
    dates = sorted({d.date().isoformat() for d in weekly} | set(hist.date) - {summary["asof"]})
    have = set(zip(hist.date, hist.scenario))
    polls = pd.read_csv(POLLS)
    names = candidate_names(polls)
    reference = offered[summary["reference"]]["lineup"]  # today's: the scenario keys offered derive from it
    p1, p2, rn_bias = load_params()
    for d in dates:
        missing = [k for k in offered if (d, k) not in have]
        # a derived scenario is built from its tested line-up: that one is rebuilt too
        todo = [offered[k]["lineup"] for k in {offered[k]["base"] or k for k in missing}]
        need_derived = any(offered[k]["derived"] for k in missing)
        if not todo and not need_derived:
            continue
        asof = pd.Timestamp(d)
        rng = np.random.default_rng(int(asof.strftime("%Y%m%d")))
        part = {}
        for sc in build_scenarios(polls, reference, asof, names, only=todo, derived=need_derived):
            if sc["key"] in offered:
                try:
                    part[sc["key"]] = scenario_summary(sc, simulate_scenario(sc, p1, p2, rn_bias, rng), names)
                except Exception as err:  # noqa: BLE001 — a missing past point is harmless; a failed build every day is not
                    print(f"{d} {sc['key']} skipped: {err!r}")
        append_history(d, part)
        print(
            d,
            {
                offered[k]["label"][:25] + ("/derived" if offered[k]["derived"] else ""): v["n_pollsters"]
                for k, v in part.items()
            },
        )


if __name__ == "__main__":
    if sys.argv[1:] == ["--backfill"]:
        backfill_history()
    else:
        main(pd.Timestamp(sys.argv[1]) if len(sys.argv) > 1 else None)
