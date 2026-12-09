# Présidentielle 2027 · les chances

Static site turning 2027 French presidential polls into calibrated probabilities (who reaches the
second round, who wins), plus « Mon vote », a tool comparing the effect of each first-round vote
given your own preferences. Everything runs in the visitor's browser; no data is collected.

Methodology (in French, for the public): `site/methode.html`.

## Pipeline

```
uv run pipeline/fetch.py      # polls: MieuxVoter (MIT) + Sondax (CC-BY-SA) → data/polls.csv
uv run pipeline/backtest.py   # fit + leave-one-election-out validation on 1995–2022 → data/error_params.json
uv run pipeline/model.py      # averages, 10 000 simulations per scenario → site/data/
node tests/vote-logic.test.mjs   # « Mon vote » logic
uv run python tests/test_model.py   # scenario layer: Bardella, no look-ahead, line-up ids, pollster counts
uv run pipeline/blackout.py   # publication gate: legal blackout (loi 77-808), nothing after round 1 until data/results.toml, nothing after round 2
```

`.github/workflows/daily.yml` runs fetch → model → tests daily, commits the published data
(legal record) and deploys `site/` to GitHub Pages, except when the publication gate is closed.
On election night, copy `data/results.example.toml` to `data/results.toml` with the two finalists: the site then shows the run-off only.

## Data

- 2027 polls: [MieuxVoter/presidentielle2027](https://github.com/MieuxVoter/presidentielle2027), [Sondax](https://sondax.fr).
- History: `data/hist_polls.csv` (Wikipedia poll tables 1995–2017, [NSPPolls](https://github.com/nsppolls/nsppolls) 2022),
  `data/results_history.csv` (official results 1965–2022), `data/jw_france_r1.csv`
  (extract of Jennings & Wlezien, doi:10.7910/DVN/8421DX). `pipeline/history.py` rebuilds the first two.
- Reference line-up: computed daily (`reference_lineup` in `pipeline/model.py`): every candidate in at least half the
  first-round hypotheses of the last 45 days, each pollster weighted equally.
- Editorial choice: `data/blocs.csv` (political blocs, used only for tests).
