# Election-day robustness implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** keep chances2027 correct, or visibly stale, without supervision until 2 May 2027. That means surviving source failures, a change of RN candidate and the switch to the second round.

**Architecture:** four changes to the existing pipeline. (1) Each input degrades on its own: a failing source keeps its previous rows, and a failing scenario is skipped. Only a failure of the reference scenario stops publication. (2) The Le Pen/Bardella special case becomes one symmetric substitution between two names. (3) A publication phase (`r1` → `r2`), set by the date plus a one-line results file, drives both the model and the site. (4) Staleness is shown by the browser from dates, so it also works when the pipeline is dead. Degraded runs open a GitHub issue.

**Tech Stack:** Python 3.12 + pandas/numpy (`uv run --frozen`), vanilla ES modules in `site/`, GitHub Actions + Pages.

**Spec:** the review in this session (2026-12-09), summarised under « Findings » below. Main already contains PR #7 (computed reference line-up) and PR #8 (scenario tokens); this plan starts from `b64067c`.

## Findings this plan addresses

Each was checked by running `pipeline/model.py` on a scratch copy:

| # | Failure | Evidence | Task |
|---|---|---|---|
| F1 | Tests read the live `data/polls.csv`; any upstream revision of a past poll fails the daily build. | `tests/test_model.py` reads `model.POLLS`; PR #7's test asserts on 2026-12-09 data. | 1 |
| F2 | `Cluster 17` (Sondax) becomes `cluster`, while MieuxVoter gives `cluster17`. The same poll is then counted twice. Exact-date matching double-counts on a one-day mismatch. | Cached raw `sondax.csv`: 21 rows named `Cluster 17`. | 2 |
| F3 | One source down, renamed or truncated stops the whole build. A duplicate row upstream trips an `assert` and stops it too. | `fetch.py:127-137` | 2 |
| F4 | If pollsters test Bardella instead of Le Pen, the build crashes. | Polls with Le Pen renamed to Bardella → `ValueError: no pollster tested the computed reference line-up`. | 3 |
| F5 | Fewer than 3 polls testing both names, no second-round polls in the window, or one bad alternative line-up: any of these crashes the whole build. | `model.py` `bardella_r1_delta` raise; 2027-04-25 run → `AttributeError: 'DataFrame' object has no attribute 'a'`. | 4 |
| F6 | A dead pipeline is invisible: the site keeps the last build. « Mis à jour le … » is the only clue, and nothing tells the owner about degraded runs. | 9 failed runs since 4 Nov, only noticed by hand. | 5, 7 |
| F7 | No between-rounds mode. After 18 April the site keeps publishing first-round chances, and « Mon vote » reopens on Sunday at 20:00 with first-round advice. | `vote.js:87-89`; R1 polls stay in the 45-day window. | 6 |
| F8 | Re-running a failed `deploy` job during the blackout publishes. The push races manual pushes. Nothing stops the cron after 2 May. | `daily.yml` | 6, 7 |

Not planned (YAGNI):
- 3% threshold flicker: `resolveScenario` already sends a vanished key back to the reference, so the effect is cosmetic.
- Node version pinning.
- Time-decaying the Bardella gap.
- Logging the commit before deploy: on the five days the deploy failed, the git record overclaims what was published. Deploys are now in a separate job (#6); revisit if they keep failing.

## Global Constraints

- Site text: plain French for the general public, strictly neutral (no single-candidate examples, no « vote utile », Le Pen not framed as the opponent). « sur 100 » for every probability. No inclusive writing. Never promise reliability.
- No new dependencies (Python or JS).
- Every new Python check goes in `tests/test_model.py` as a `test_*` function. The file's `__main__` loop runs it. Every JS check goes in `tests/vote-logic.test.mjs`, which already stubs `document`.
- Workflow commands stay `uv run --frozen …` and `node tests/vote-logic.test.mjs`.
- Election constants: first round **2027-04-18**, second round **2027-05-02**. Blackout from **Friday 18:00 to Sunday 20:00 Paris time**, both rounds. One definition, in `pipeline/blackout.py`.
- Follow the `python-preferences` skill for Python style.

## Review Focus

Most likely first:

1. **The site must not show first-round chances once the first round is over, even if the pipeline is dead or `results.toml` was never written.** Pinned by `statusNote` tests (Task 5) and the publication-gate tests (Task 6).
2. **Both sources fail on the same day** → the build keeps yesterday's `polls.csv` and publishes with a warning, rather than an empty table. Pinned in Task 2.
3. **Pollsters test only Bardella from some date** → the reference line-up contains Bardella, and Le Pen becomes the derived scenario, or none if too few polls tested both. Pinned in Task 3.
4. **A visitor's saved token `bardella` (written by PR #8) after the swap direction flips** → resolves to the derived scenario, whichever name it carries. Pinned in Task 3.
5. **A deploy-job re-run inside the blackout** → no publication. Pinned by the guard step in Task 7, checked with `blackout.py <datetime>`.

---

### Task 1: Tests read a frozen poll snapshot

**Files:**
- Create: `tests/fixtures/polls.csv` (copy of `data/polls.csv` at `b64067c`, ~660 KB)
- Modify: `tests/test_model.py:14` (`POLLS = …`)

**Interfaces:**
- Produces: `tests/test_model.py::POLLS`, loaded from the fixture. Every later task's test uses `POLLS` and `ASOF`, never `model.POLLS`.

- [ ] **Step 1:** `git show b64067c:data/polls.csv > tests/fixtures/polls.csv`
- [ ] **Step 2:** set `POLLS = pd.read_csv(Path(__file__).parent / "fixtures" / "polls.csv")` in `tests/test_model.py`.
- [ ] **Step 3:** run `uv run --frozen python tests/test_model.py`. Expected: every line `ok  test_…`.
- [ ] **Step 4:** check the fixture actually decouples the tests. Append one fake row to `data/polls.csv`, rerun: still all `ok`. Then `git checkout data/polls.csv`.
- [ ] **Step 5:** commit: `tests: run on a frozen poll snapshot, not the daily download`

### Task 2: Fetch degrades per source and matches polls across sources

**Files:**
- Create: `pipeline/alerts.py`
- Modify: `pipeline/fetch.py` (`pollster_id`, `merge`, `main`; the asserts at 136-137)
- Modify: `.gitignore` (add `warnings.log`)
- Test: `tests/test_model.py`

**Interfaces:**
- Produces:
  - `alerts.warn(msg: str) -> None`: prints `::warning::{msg}` and appends `msg` plus a newline to `ROOT/warnings.log`.
  - `alerts.reset() -> None`: deletes `warnings.log`; called first by `fetch.main`.
  - Tasks 3, 4 and 7 use these.
- Produces:
  - `fetch.pollster_id(name: str) -> str`.
  - `fetch.merge(mv, sx) -> pd.DataFrame` (same signature as today).
  - `fetch.load_source(name: str, url: str, loader, previous: pd.DataFrame | None) -> pd.DataFrame`.
  - `fetch.clean(polls: pd.DataFrame) -> pd.DataFrame`.

- [ ] **Step 1: Write the failing tests**

```python
def test_pollster_names_match_across_sources() -> None:
    for raw, want in [("Cluster 17", "cluster17"), ("Cluster17", "cluster17"), ("Toluna Harris Interactive", "harris"),
                      ("Harris", "harris"), ("ELABE", "elabe"), ("Élabe", "elabe"), ("Ipsos BVA", "ipsos"), ("IFOP", "ifop")]:
        assert fetch.pollster_id(raw) == want, raw

def test_same_poll_one_day_apart_is_kept_once() -> None:
    row = lambda src, end, hyp: {"source": src, "pollster": "ifop", "start": "2026-12-01", "end": end, "n": 1000,
                                 "round": 1, "hyp": hyp, "candidate": "x", "share": 100.0, "ref": "", "name": "X", "sponsor": None}
    out = fetch.merge(pd.DataFrame([row("mieuxvoter", "2026-12-03", "a")]), pd.DataFrame([row("sondax", "2026-12-04", "b")]))
    assert list(out.source) == ["mieuxvoter"]

def test_failing_source_keeps_its_previous_rows() -> None:
    def broken(path):
        raise KeyError("nom_institut")  # upstream renamed a column
    out = fetch.load_source("mieuxvoter", "http://127.0.0.1:9/none.csv", broken, POLLS)
    assert len(out) == (POLLS.source == "mieuxvoter").sum()

def test_truncated_source_counts_as_failed() -> None:
    half = lambda path: POLLS[POLLS.source == "mieuxvoter"].head(10)  # loaders return rows in COLUMNS schema
    out = fetch.load_source("mieuxvoter", "http://127.0.0.1:9/none.csv", half, POLLS)
    assert len(out) == (POLLS.source == "mieuxvoter").sum()

def test_duplicate_candidate_drops_the_hypothesis_not_the_build() -> None:
    bad = pd.concat([POLLS, POLLS.head(1)])
    out = fetch.clean(bad)
    assert not out.duplicated(["hyp", "candidate"]).any() and POLLS.hyp.iloc[0] not in set(out.hyp)
```

  The truncation check compares the loader's output with the previous rows of that source. For Sondax, which only keeps polls MieuxVoter lacks, the check is weak; accepted.

- [ ] **Step 2:** run `uv run --frozen python tests/test_model.py`. Expected: `AttributeError` on `load_source` / `clean`, or an assertion on `cluster`.
- [ ] **Step 3: Implement**
  - `pollster_id`: ASCII-fold (the same NFKD trick as `slug`), lowercase, then drop non-alphanumerics: `"toluna harris interactive"` → `"tolunaharrisinteractive"`. Return the first of `KNOWN_POLLSTERS = ("cluster17", "harris", "ifop", "ipsos", "elabe", "opinionway", "odoxa", "yougov", "verian")` contained in it. Otherwise call `warn(f"unknown pollster {name!r}")` and return the folded string.
  - `merge`: drop a Sondax poll when MieuxVoter has the same `pollster` with `abs(end − end_mv) ≤ MATCH_DAYS = 2` days.
  - `load_source(name, url, loader, previous)`:
    - Download to `RAW / f"{name}.csv"` and return `loader(path)`.
    - On `OSError`, `KeyError`, `ValueError` or `pd.errors.ParserError`, or when the result has fewer than `MIN_KEEP = 0.5` × the previous row count for that source: call `warn(...)` and return `previous[previous.source == name][COLUMNS]`.
    - If `previous is None`, re-raise.
  - `clean`: drop hypotheses with a duplicated candidate or a non-finite share, calling `warn` with the count. It replaces the duplicate-candidate assert. The renormalisation assert stays, because it holds by construction.
  - `main`: call `alerts.reset()`, then `previous = pd.read_csv(OUT) if OUT.exists() else None`.
- [ ] **Step 4:** run the tests: all `ok`. Then `uv run --frozen pipeline/fetch.py`: the printed `polls per source` should show no new duplicate polls, using `polls.drop_duplicates(["pollster","end"])`.
- [ ] **Step 5:** commit: `fetch: keep a failing source's last rows, match pollster names and dates across sources`

### Task 3: One symmetric substitution instead of the Le Pen/Bardella special case

**Files:**
- Modify: `pipeline/model.py`:
  - `reference_lineup` (drop `- {"bardella"}`)
  - `bardella_r1_delta`, `bardella_r2_delta`, `as_bardella`
  - `build_scenarios`, `backfill_history`
  - `main` (the `rn == "lepen"` lookups)
- Modify: `site/common.js`: `scenarioTabs` (lines 52-56, 74-89), `scenarioToken`, `fromToken`
- Test: `tests/test_model.py`, `tests/vote-logic.test.mjs`

**Interfaces:**
- Consumes: `alerts.warn` (Task 2).
- Produces:
  - `SWAP = ("le-pen", "bardella")` in `model.py`.
  - `swap_r1_delta(r1, out: str, into: str) -> tuple[pd.Series, pd.Series, int]`.
  - `swap_r2_delta(r2, out: str, into: str) -> tuple[float, float, int]`.
  - `as_swap(polled, out: str, into: str, delta: float, se: float) -> pd.DataFrame`.
  - Scenario dicts: `rn` is replaced by `derived: bool` and `swap: [out, into] | None`. The same two keys go into `summary.json`.
  - Derived scenario key: `"sw-" + lineup_id(reference)`.
  - Site token for the derived scenario: `"swap"`. `"bardella"` stays an alias, because PR #8 links exist.
  - `build_scenarios(..., derived: bool = True)`: the `bardella` parameter is renamed. Update every call, including the existing `bardella=False` in `test_candidate_never_polled_in_r2_is_not_published`.
- Rule:
  - The reference line-up holds whichever SWAP name the polls cover (PR #7's coverage rule). The derived scenario substitutes the other name.
  - If the reference holds neither name, there is no derived scenario.
  - If fewer than `MIN_DELTA_POLLS` R1 pairs or 2 R2 pairs exist, call `warn` and offer no derived scenario. Nothing raises.

- [ ] **Step 1: Write the failing tests** (Python)

```python
def bardella_only(polls: pd.DataFrame, since: str) -> pd.DataFrame:
    """Polls after `since` test Bardella where they tested Le Pen (paired hypotheses keep only the Bardella one)."""
    recent = pd.to_datetime(polls.end) > pd.Timestamp(since)
    lp = set(polls[recent & (polls.candidate == "le-pen")].hyp)
    out = polls[~(polls.hyp.isin(lp) & (polls.candidate == "bardella"))].copy()
    out.loc[out.hyp.isin(lp) & (out.candidate == "le-pen"), "candidate"] = "bardella"
    return out

def test_bardella_only_polls_put_bardella_in_the_reference() -> None:
    polls, day = bardella_only(POLLS, "2026-10-01"), pd.Timestamp("2026-12-09")
    ref = model.reference_lineup(polls, day)
    assert "bardella" in ref and "le-pen" not in ref
    sc = model.build_scenarios(polls, ref, day, NAMES)
    derived = [s for s in sc if s["derived"]]
    assert all(s["swap"] == ["bardella", "le-pen"] for s in derived)

def test_too_few_paired_polls_skip_the_derived_scenario() -> None:
    polls = POLLS[POLLS.candidate != "bardella"]
    sc = model.build_scenarios(polls, model.reference_lineup(polls, ASOF), ASOF, NAMES)
    assert sc and not any(s["derived"] for s in sc)
```

  Update `test_bardella_uses_le_pen_duel_polls`, `test_pollster_counts_are_honest` and `test_missing_bardella_pairs_fail_loudly` to the new names. The last one becomes: `swap_r2_delta` with no pair raises `ValueError`, and `build_scenarios` catches it, as in the test above.

- [ ] **Step 2: Write the failing test** (JS, in the existing `document`-stub block)

```js
const s = { reference: "lu-a", scenarios: { "lu-a": { reference: true, derived: false }, "sw-lu-a": { reference: true, derived: true } } };
assert.equal(scenarioToken(s, "sw-lu-a"), "swap");
assert.equal(resolveScenario(s, "bardella"), "sw-lu-a", "PR #8 links keep working");
assert.equal(resolveScenario(s, "swap"), "sw-lu-a");
```

- [ ] **Step 3:** run both test files. Expected: KeyError `derived` / assertion failures.
- [ ] **Step 4: Implement**
  - Rename and parameterise the three functions: `"bardella"` → `into`, `"le-pen"` → `out`. The bodies are otherwise unchanged.
  - `build_scenarios`:
    - `out` = the SWAP name in `reference`, `into` = the other one.
    - Wrap the two delta calls in `try/except ValueError` → `warn` and skip.
    - The derived scenario's label stays `"Liste de référence"`.
  - `backfill_history`: `rn == "lepen"` → `not s["derived"]`.
  - Site:
    - The « Candidat du RN » row labels its two buttons with `nameOf` for `cur.swap ?? [reference RN, derived RN]`. Find the derived scenario with `.derived`, not `rn === "bardella"`.
    - The derived note keeps today's sentence, but takes the two names from `swap`: « Ce scénario est estimé : il reprend les sondages faits avec {out}, corrigés de l'écart mesuré dans {n} sondages qui ont testé les deux noms. »
    - The caveat's eligibility sentence names the derived candidate from the summary instead of hard-coding « Jordan Bardella ».
- [ ] **Step 5:** run both test files: all pass. `uv run --frozen pipeline/model.py && uv run --frozen pipeline/model.py --backfill` runs without error. `site/data/summary.json` has one `"derived": true` scenario.
- [ ] **Step 6:** commit: `model: Le Pen/Bardella as one symmetric substitution, skipped (not fatal) when too few polls test both`

### Task 4: One bad scenario or an empty second-round window does not stop the build

**Files:**
- Modify: `pipeline/aggregate.py` (`r2_averages` return when empty)
- Modify: `pipeline/model.py` (`r2_inputs`, `simulate_scenario` `d2_eff`, `build_scenarios` per-line-up loop, `main`)
- Modify: `site/home.js` (`headline`)
- Test: `tests/test_model.py`

**Interfaces:**
- Consumes: `alerts.warn`.
- Produces:
  - `r2_averages(...)` always returns the columns `["a", "b", "logit_a", "n_eff", "n_polls", "last", "d_eff"]`, even with no rows.
  - `build_scenarios` never raises for a non-reference line-up: it calls `warn` and skips it.
  - `main` raises only if the reference scenario cannot be built or simulated.

- [ ] **Step 1: Write the failing tests**

```python
def test_no_second_round_polls_still_publishes_without_win_chances() -> None:
    polls = POLLS[POLLS["round"] == 1]
    (sc,) = [s for s in model.build_scenarios(polls, REF, ASOF, NAMES, derived=False) if s["reference"]]
    p1, p2, rn = model.load_params()
    s = model.summarise(model.simulate_scenario(sc, p1, p2, rn, np.random.default_rng(0)), sc["avg"], NAMES)
    assert all(c["p_win"] is None for c in s["candidates"]) and all(c["p_qualify"] is not None for c in s["candidates"])
    json.dumps(s, allow_nan=False)

def test_a_failing_alternative_line_up_is_skipped() -> None:
    real = model.r1_average
    def flaky(polls, lineup, *a):
        if sorted(lineup) != sorted(REF):
            raise ValueError("boom")
        return real(polls, lineup, *a)
    model.r1_average = flaky
    try:
        sc = model.build_scenarios(POLLS, REF, ASOF, NAMES, derived=False)
    finally:
        model.r1_average = real
    assert [s["reference"] for s in sc] == [True]
```

- [ ] **Step 2:** run the tests. Expected: `AttributeError: 'DataFrame' object has no attribute 'a'`, then `ValueError: boom`.
- [ ] **Step 3: Implement**
  - `r2_averages`: return `pd.DataFrame(rows, columns=[…])`.
  - `r2_inputs`: when `polled` is empty, every candidate is unpolled, with strength `0.0`.
  - Every scenario dict gets `"d2": (R2_DATE - asof).days`. `simulate_scenario` uses `d2_eff = sc["d2"]` when `polled` is empty.
  - `build_scenarios`: the per-line-up body runs in `try/except Exception as err` → `warn(f"line-up {lineup_label(...)} skipped: {err}")`. Re-raise when `is_ref`.
  - `home.js` `headline`: when every `p_win` is `null`, use the first branch's qualification sentence without « et … de remporter l'élection ».
- [ ] **Step 4:** run the tests, then `uv run --frozen pipeline/model.py`: all pass, same output as before the change.
- [ ] **Step 5:** commit: `model: skip a failing alternative line-up, publish without win chances when no run-off poll is in the window`

### Task 5: The browser shows staleness and the election's progress from dates

**Files:**
- Modify: `pipeline/model.py` `main` (add `summary["freshness"]`)
- Modify: `site/common.js` (add `statusNote`)
- Modify: `site/home.js`, `site/vote.js` (render it)
- Modify: `site/index.html`, `site/vote.html` (add `<div id="status"></div>` right after the `h1`)
- Modify: `site/style.css` only if `.box.warn` does not already fit
- Test: `tests/vote-logic.test.mjs`

**Interfaces:**
- Produces:
  - `summary.freshness = {"last_poll_end": "YYYY-MM-DD", "by_source": {"mieuxvoter": "YYYY-MM-DD", "sondax": "YYYY-MM-DD"}}`: the max `end` of `polls.csv`, overall and per source.
  - `statusNote(summary, now = Date.now()) -> string | null` in `common.js`.
  - Task 6 adds the `r2` phase: `summary.phase` is `"r1" | "r2"`; when absent, read it as `"r1"`.
- Precedence (first match wins). `R1_END = summary.constants.blackout[0][1]`, `R2_END = summary.constants.blackout[1][1]`:
  1. `now ≥ R2_END` → « L'élection a eu lieu le 2 mai 2027. Ces chiffres sont les dernières estimations publiées avant le vote. »
  2. `phase === "r1"` and `now ≥ R1_END` → « Le premier tour a eu lieu le 18 avril 2027. Ces chiffres datent d'avant le vote ; ils seront remplacés par ceux du second tour. »
  3. `inBlackout(summary, now)` → `null`. The existing blackout notices cover this case.
  4. `now − asof > STALE_DAYS = 3` → « Ces chiffres n'ont pas été mis à jour depuis le {frDate(asof)}. »
  5. `asof − last_poll_end > NO_POLL_DAYS = 21` → « Aucun nouveau sondage depuis le {frDate(last_poll_end)} : les chiffres reposent sur des sondages anciens. »
  6. Otherwise `null`.
- Write the dates in the copy from `frDate(summary.r1_date)` and `frDate(summary.r2_date)`, not as literals.

- [ ] **Step 1: Write the failing tests** (in the stub block)

```js
const base = { asof: "2026-12-09", phase: "r1", r1_date: "2027-04-18", r2_date: "2027-05-02",
  freshness: { last_poll_end: "2026-12-03" },
  constants: { blackout: [["2027-04-16T18:00:00+02:00", "2027-04-18T20:00:00+02:00"], ["2027-04-30T18:00:00+02:00", "2027-05-02T20:00:00+02:00"]] } };
const at = (iso) => Date.parse(iso);
assert.equal(statusNote(base, at("2026-12-10T08:00:00Z")), null);
assert.match(statusNote(base, at("2026-12-14T08:00:00Z")), /pas été mis à jour depuis le 9 décembre 2026/);
assert.match(statusNote({ ...base, freshness: { last_poll_end: "2026-11-01" } }, at("2026-12-09T08:00:00Z")), /Aucun nouveau sondage depuis le 1 novembre 2026/);
assert.equal(statusNote({ ...base, asof: "2027-04-16" }, at("2027-04-17T12:00:00+02:00")), null, "blackout has its own notice");
assert.match(statusNote({ ...base, asof: "2027-04-16" }, at("2027-04-18T20:30:00+02:00")), /premier tour a eu lieu/);
assert.match(statusNote({ ...base, phase: "r2", asof: "2027-04-30" }, at("2027-05-03T08:00:00+02:00")), /L'élection a eu lieu/);
```

- [ ] **Step 2:** `node tests/vote-logic.test.mjs`. Expected: `statusNote is not a function`.
- [ ] **Step 3:** implement `statusNote` and `freshness` as specified. `home.js` and `vote.js` fill `#status` with `<p class="box warn">…</p>`, or leave it empty.
- [ ] **Step 4:** rerun the JS tests and run the model. Check in the browser pane (`python -m http.server -d site`) that today's page shows no banner. Then change `asof` in a local copy of `summary.json` to 2026-12-01: the banner appears. Revert.
- [ ] **Step 5:** commit: `site: say when the numbers are stale or the vote has passed, from dates, even if the pipeline stops`

### Task 6: Between-rounds mode and a publication gate that ends on 2 May

**Files:**
- Modify: `pipeline/blackout.py`:
  - single owner of `R1_DATE`/`R2_DATE`
  - `frozen` becomes `frozen(now, has_r1_results)`
  - `__main__` reads `data/results.toml`'s existence
- Create (on election night, by hand, not in this task): `data/results.toml`. This task adds a commented `data/results.example.toml`.
- Modify: `pipeline/model.py`:
  - import `R1_DATE`, `R2_DATE` from `blackout`
  - add `RESULTS = ROOT / "data" / "results.toml"`, `load_results() -> dict | None`, `build_r2_scenario(...)`
  - `main` branches on phase
  - `backfill_history` returns early in phase `r2`
- Modify: `site/home.js`, `site/vote.js` (phase `r2` rendering), `site/methode.html` (one paragraph on the between-rounds mode)
- Test: `tests/test_model.py`, `tests/vote-logic.test.mjs`

**Interfaces:**
- Consumes:
  - `statusNote`, `summary.phase` (Task 5).
  - `r2_averages` and `r2_inputs` handle an unpolled pair (Task 4).
  - `derived`/`swap` keys (Task 3).
- Produces:
  - `results.toml` schema: `[r1]`, `qualified = ["id-a", "id-b"]`, `shares = [x, y]` (official % of expressed votes, in the same order). The ids are those used in `polls.csv`.
  - `blackout.frozen(now: datetime, has_r1_results: bool) -> bool`. True inside either window. True from `R1_END` onward when `has_r1_results` is false. True from `R2_END` onward in every case.
  - `model.build_r2_scenario(polls, qualified: list[str], shares: list[float], asof, names) -> dict`. Same dict shape as other scenarios:
    - `lineup = qualified`, `reference = True`, `derived = False`, `swap = None`, `key = "r2-" + lineup_id(qualified)`
    - `avg = R1Average(pd.Series(shares, index=qualified), 0.0, r2 polls of that pair in the window)`
    - `polled` = `r2_averages` restricted to the pair
    - With two candidates, both always qualify, so `simulate_scenario` and `summarise` are reused unchanged.
  - `summary.phase = "r1" | "r2"`. In phase `r2`, `summary.reference` is the `r2-…` key, so `resolveScenario` lands on it.
  - Rule: in phase `r2`, `main` builds only `build_r2_scenario`. In phase `r1`, nothing changes.

- [ ] **Step 1: Write the failing tests** (Python)

```python
def test_publication_gate() -> None:
    from blackout import PARIS, frozen
    t = lambda *a: datetime(*a, tzinfo=PARIS)
    assert not frozen(t(2027, 4, 16, 17, 59), False)
    assert frozen(t(2027, 4, 17, 12), True)
    assert frozen(t(2027, 4, 19, 7), False), "no results entered: never republish R1 chances after the vote"
    assert not frozen(t(2027, 4, 19, 7), True)
    assert frozen(t(2027, 5, 1, 12), True)
    assert frozen(t(2027, 5, 3, 7), True), "nothing is published after the second round"

def test_r2_scenario_has_two_finalists_and_sums_to_one() -> None:
    sc = model.build_r2_scenario(POLLS, ["le-pen", "philippe"], [30.0, 20.0], pd.Timestamp("2026-12-09"), NAMES)
    p1, p2, rn = model.load_params()
    s = model.summarise(model.simulate_scenario(sc, p1, p2, rn, np.random.default_rng(0)), sc["avg"], NAMES)
    assert [c["p_qualify"] for c in s["candidates"]] == [1.0, 1.0]
    assert abs(sum(c["p_win"] for c in s["candidates"]) - 1) < 1e-9
    json.dumps(s, allow_nan=False)
```

  Add `from datetime import datetime` to the imports. Move the `demo()` asserts of `blackout.py` into `test_publication_gate`, and delete `demo()`: one check, not two.

- [ ] **Step 2: Write the failing test** (JS): with `phase: "r2"`, `statusNote` gives `null` before `R2_END`. This is already covered by rule 2's `phase === "r1"` condition; the assert pins it.
- [ ] **Step 3:** run both test files. Expected: `TypeError` (`frozen` arity) / `AttributeError` (`build_r2_scenario`).
- [ ] **Step 4: Implement**
  - `blackout.py`:
    - Define `R1_DATE = date(2027, 4, 18)` and `R2_DATE = date(2027, 5, 2)`.
    - Derive `WINDOWS`: start = Friday before, 18:00; end = Sunday, 20:00, Paris time.
    - `model.py` converts them with `pd.Timestamp(...)`.
  - `home.js` in phase `r2`:
    - Hide `#scenarios`, the « au second tour » chart, `#shares`, the finals table and the duels table.
    - Headline: « Second tour le {frDate(r2_date)} : {A} a {chances(pA)} de l'emporter face à {B}. »
    - The history chart draws the `r2-…` key.
  - `vote.js` in phase `r2`: `#result` and the inputs are replaced by « Le premier tour est passé. Cet outil comparait les votes possibles au premier tour ; il n'a plus d'objet pour le second. »
  - The blackout sentence « Il revient le dimanche à 20 h » becomes conditional: only before the first-round window.
- [ ] **Step 5:** check the full sequence end to end on a scratch copy (not the worktree):
  1. `uv run --frozen pipeline/blackout.py 2027-04-19T07:00` → `frozen=true`.
  2. Write the example as `data/results.toml`, then rerun → `frozen=false`.
  3. `uv run --frozen pipeline/model.py 2027-04-19` → one `r2-` scenario.
  4. Serve `site/` and check the r2 headline and the « Mon vote » notice.
- [ ] **Step 6:** commit: `between rounds: R2-only forecast from data/results.toml; never republish R1 chances after the vote; stop after 2 May`

### Task 7: Workflow: guard the deploy, survive concurrent pushes, open an issue when something degrades

**Files:**
- Modify: `.github/workflows/daily.yml`
- Create: `.github/alert.sh`

**Interfaces:**
- Consumes:
  - `warnings.log` (Task 2).
  - `blackout.py` prints `frozen=…` and reads `data/results.toml` (Task 6).
- Produces:
  - `alert.sh "<title line>" [file]`: makes sure label `pipeline` exists (`gh label create pipeline --force`). If an open issue has that label, it comments on it; otherwise it creates one. The body is the title line, `$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID` and the file's content if given.

- [ ] **Step 1:** in the `build` job:
  - Add `issues: write` to `permissions`.
  - Before `git push`: `git pull --rebase`.
  - New last step, `if: always()`:
    - `if [ "${{ job.status }}" != success ]; then .github/alert.sh "Build failed"; elif [ -s warnings.log ]; then .github/alert.sh "Build degraded" warnings.log; fi`
    - with `GH_TOKEN: ${{ github.token }}`.
- [ ] **Step 2:** in the `deploy` job:
  - Add `actions/checkout` and `astral-sh/setup-uv`, pinned to the same hashes as `build`.
  - Add step `guard`: `uv run --frozen pipeline/blackout.py | tee -a "$GITHUB_OUTPUT"`.
  - Give `deploy-pages` the condition `if: steps.guard.outputs.frozen != 'true'`.
  - Add a final step `if: failure()` → `.github/alert.sh "Deploy failed"`, with `issues: write` permission.
- [ ] **Step 3:** check:
  - `bash -n .github/alert.sh`. Run `actionlint .github/workflows/daily.yml` if it is installed.
  - With the owner's OK (it opens a real issue): `printf 'test\n' > /tmp/w && GITHUB_SERVER_URL=https://github.com GITHUB_REPOSITORY=Teabaud/chances2027 GITHUB_RUN_ID=0 .github/alert.sh "Test alert" /tmp/w`. Expected: one issue labelled `pipeline`. Run it again: a comment on that issue, not a second issue. Then close it.
  - After merge: the first scheduled run is green and opens no issue.
- [ ] **Step 4:** commit: `ci: guard the deploy job too, rebase before pushing, open an issue when a run fails or degrades`

---

## Calendar (no code; the owner does these)

| When | What |
|---|---|
| Early Feb 2027 | The convening decree is published (≥ 10 weeks before the vote). Check that 18 April / 2 May still hold; if not, change the two dates in `pipeline/blackout.py`. |
| March 2027 | INSEE publishes the 2027 electoral roll: update `REGISTERED` (and the turnout constants if wanted) in `pipeline/model.py:31-32`. |
| Sun 18 April, evening, or Monday | Write `data/results.toml` from the Interior Ministry results (2 ids + 2 shares) and push. Until then the site keeps the pre-vote numbers, with the « premier tour a eu lieu » banner. |
| When the RN candidacy is settled | Set `SWAP = None` in `model.py` to drop the derived scenario. |

## Decisions taken by default (say if you want otherwise)

- **First-round results are entered by hand** (one small file), not scraped. The format of the official results feed is unknown until election night. With no file, the safe default is a frozen site plus a banner.
- **No hysteresis on the 3% « major candidate » threshold.**
- **A dead pipeline means the last good build stays online plus a staleness banner**, never an automatic « site en maintenance » page.
