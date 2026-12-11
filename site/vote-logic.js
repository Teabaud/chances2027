// Pure decision logic for « Faire le test » (no DOM). Works on the exported simulations:
// r1: S×K first-round shares, r2: S×P second-round winners, 1 when the lower-indexed candidate of the pair wins.
// A bloc of N voters "like you" moves from their current intention to another option; second-round
// preferences are unchanged (same voters, already in the polls). Common random numbers throughout.

export const ABSTAIN = -1;
export const SUPPORT = 2, ACCEPTABLE = 1, UNACCEPTABLE = 0;

// r2bits: the run-off file, one bit per draw and pair, packed 8 to a byte, lowest bit first (pipeline/model.py)
export function makeData(r1u16, r2bits, K, P, pairs) {
  const S = r1u16.length / K;
  const r1 = Float64Array.from(r1u16, (v) => v / 10000);
  const r2 = Uint8Array.from({ length: S * P }, (_, i) => (r2bits[i >> 3] >> (i & 7)) & 1);
  const pairIndex = new Int32Array(K * K).fill(-1);
  pairs.forEach(([i, j], n) => { pairIndex[i * K + j] = n; pairIndex[j * K + i] = n; });
  return { S, K, P, r1, r2, pairs, pairIndex };
}

// The two qualifiers of each draw after moving `delta` (fraction of R1 expressed votes) from `from` to `to`
// (to/from ABSTAIN: voters joining or leaving). Returns [a0, b0, a1, b1, …].
export function finalists(data, from, to, delta) {
  const { S, K, r1 } = data;
  const out = new Int8Array(2 * S);
  const p = new Float64Array(K);
  for (let s = 0; s < S; s++) {
    for (let c = 0; c < K; c++) p[c] = r1[s * K + c];
    if (from !== to && delta > 0) {
      if (from === ABSTAIN) p[to] += delta; // newcomers: renormalising is a common factor, irrelevant to the ranking
      else { const moved = Math.min(delta, p[from]); p[from] -= moved; if (to !== ABSTAIN) p[to] += moved; }
    }
    let a = 0, b = -1;
    for (let c = 1; c < K; c++) { if (p[c] > p[a]) { b = a; a = c; } else if (b < 0 || p[c] > p[b]) b = c; }
    out[2 * s] = a; out[2 * s + 1] = b;
  }
  return out;
}

// Winner of each draw for the same move: the qualifier who wins that draw's simulated second round.
export function winners(data, from, to, delta) {
  const { S, K, P, r2, pairs, pairIndex } = data;
  const top2 = finalists(data, from, to, delta);
  const out = new Int8Array(S);
  for (let s = 0; s < S; s++) {
    const a = top2[2 * s], b = top2[2 * s + 1], n = pairIndex[a * K + b], low = pairs[n][0];
    out[s] = r2[s * P + n] ? low : (low === a ? b : a);
  }
  return out;
}

// Paired comparison of an option's winners vs the baseline's, for one 0/1 utility.
function paired(winOpt, winBase, good) {
  const S = winOpt.length;
  let sum = 0, sumSq = 0, pOpt = 0;
  for (let s = 0; s < S; s++) {
    const d = good[winOpt[s]] - good[winBase[s]];
    sum += d; sumSq += d * d; pOpt += good[winOpt[s]];
  }
  const mean = sum / S;
  const se = Math.sqrt(Math.max(sumSq / S - mean * mean, 0) / S);
  return { p: pOpt / S, diff: mean, se };
}

// groups[c] ∈ {SUPPORT, ACCEPTABLE, UNACCEPTABLE}; current ∈ candidate index or ABSTAIN.
// The group codes are also the value of each outcome: a candidate you support wins = 2, an acceptable one = 1, one you
// refuse = 0. Per option: P(a supported candidate wins), P(a refused one wins), the expected value (score), paired with
// the current vote.
export function evaluate(data, groups, current, delta, options) {
  const supported = Int8Array.from(groups, (g) => (g === SUPPORT ? 1 : 0));
  const unacceptable = Int8Array.from(groups, (g) => (g === UNACCEPTABLE ? 1 : 0));
  const value = Int8Array.from(groups);
  const base = winners(data, current, current, 0);
  return options.map((opt) => {
    const w = opt === current ? base : winners(data, current, opt, delta);
    // winners kept so two options can be compared draw by draw (same simulations: much less noise)
    return { option: opt, support: paired(w, base, supported), unacc: paired(w, base, unacceptable), score: paired(w, base, value), winners: w };
  });
}

// P(candidate k wins) with an option's winners, paired with the baseline's like evaluate's figures: {p, diff, se}.
export function chanceOf(winOpt, winBase, k) {
  const good = new Int8Array(128); // winners are Int8Array candidate indices
  good[k] = 1;
  return paired(winOpt, winBase, good);
}

// Who wins most often in these per-draw winners (from winners() or evaluate's rows): {winner, p}.
export function mostLikely(w) {
  const counts = new Map();
  for (const x of w) counts.set(x, (counts.get(x) || 0) + 1);
  const [winner, n] = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
  return { winner, p: n / w.length };
}

// Which second-round change does the move cause most often? Returns {share, entered, left, swapShare, stayed, before, after}
// or null: share of draws where the run-off changes at all, the most common swap and its share, who most often faces the
// newcomer in that swap (for « le second tour opposerait alors … »), and the newcomer's run-off chances without and
// with the move, from the same draws so the gap between them is exactly what the move adds.
export function decisiveChange(data, from, to, delta) {
  const before = finalists(data, from, from, 0), after = finalists(data, from, to, delta);
  const counts = new Map();
  let changed = 0;
  for (let s = 0; s < data.S; s++) {
    const b = [before[2 * s], before[2 * s + 1]], a = [after[2 * s], after[2 * s + 1]];
    const entered = a.find((x) => !b.includes(x)), left = b.find((x) => !a.includes(x));
    if (entered === undefined) continue;
    changed++;
    const key = `${entered}|${left}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!changed) return null;
  const [key, n] = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
  const [entered, left] = key.split("|").map(Number);
  const others = new Map();
  let inBefore = 0, inAfter = 0;
  for (let s = 0; s < data.S; s++) {
    const b = [before[2 * s], before[2 * s + 1]], a = [after[2 * s], after[2 * s + 1]];
    if (b.includes(entered)) inBefore++;
    if (a.includes(entered)) inAfter++;
    if (!b.includes(left) || b.includes(entered) || !a.includes(entered) || a.includes(left)) continue;
    const o = a[0] === entered ? a[1] : a[0];
    if (b.includes(o)) others.set(o, (others.get(o) || 0) + 1); // the same opponent before and after
  }
  const stayed = others.size ? [...others.entries()].sort((x, y) => y[1] - x[1])[0][0] : null;
  return { share: changed / data.S, entered, left, swapShare: n / data.S, stayed, before: inBefore / data.S, after: inAfter / data.S };
}

// A chance as every page writes it, on 100: a whole number, « <1 » as 0 and « >99 » as 100 (site/common.js words it).
// Presentation only: the advice is decided on the exact figures, never on these.
export const pctLevel = (p) => (p < 0.01 ? 0 : p > 0.99 ? 100 : Math.round(100 * p));

// A change is measurable when it is more than twice its standard error, compared draw by draw with the current vote.
export const measurable = (m) => Math.abs(m.diff) > 2 * m.se;
export const avoid = (m) => ({ p: 1 - m.p, diff: -m.diff, se: m.se }); // « éviter » goes up when things improve

// The votes that do better than the current one: measurably on the whole (expected value) and on at least one figure
// the page shows (a supported candidate wins more often, or a refused one less often), so the table never lists a vote
// above the current one without a ▲. sign -1: the votes that do worse, the same way (a ▼ on screen).
function betterVotes(res, current, groups, sign = 1) {
  const up = (r) => (groups.includes(SUPPORT) && sign * r.support.diff > 0 && measurable(r.support)) ||
    (groups.includes(UNACCEPTABLE) && sign * r.unacc.diff < 0 && measurable(r.unacc));
  return res.filter((r) => r.option !== current && sign * r.score.diff > 0 && measurable(r.score) && up(r));
}

// Among the better votes, those as good as the best one within the noise (compared draw by draw): a near-tie the day's
// simulations cannot settle. It is settled by the visitor: a candidate they support, then an acceptable one, then
// blank, then the exact value. Returns them in that order (the advice first), or [] when no vote does better.
export function nearBest(res, current, groups) {
  const better = betterVotes(res, current, groups).filter((r) => r.option === ABSTAIN || groups[r.option] !== UNACCEPTABLE);
  if (!better.length) return [];
  const top = better.reduce((a, b) => (b.score.p > a.score.p ? b : a)), value = Int8Array.from(groups);
  const close = better.filter((r) => r === top || !measurable(paired(top.winners, r.winners, value)));
  const rank = (o) => (o === ABSTAIN ? 0.5 : groups[o]);
  return close.sort((a, b) => rank(b.option) - rank(a.option) || b.score.p - a.score.p);
}

// The advice (res = evaluate(...)): the current vote unless another does better (betterVotes), the visitor's pick of
// the near-best ones if so (nearBest). A refused current vote is always left: for the best other vote, blank included.
// One objective, so one answer: no trade-off left to the voter. The size of the gain is for the wording, not here.
// Returns an option index or ABSTAIN.
export function advise(res, current, groups) {
  const near = nearBest(res, current, groups);
  if (near.length) return near[0].option;
  if (current === ABSTAIN || groups[current] !== UNACCEPTABLE) return current;
  return res.filter((r) => r.option === ABSTAIN || groups[r.option] !== UNACCEPTABLE).reduce((a, b) => (b.score.p > a.score.p ? b : a)).option;
}

// The comparison table's groups, top to bottom: 4 the advice, 3 the other votes that do better, 2 the votes that do
// neither clearly better nor clearly worse, 0 those that do worse (betterVotes with sign -1, so with a ▼ on screen).
// The groups compare each vote with the current one, as the arrows do, never two other votes with each other. A
// vote within the noise of the current one shares its group: a group lower, its figures, a point higher by rounding,
// read as a contradiction (user tests, Dec 2026). A favourite heads its group; without a favourite, blank is only the
// point of comparison, never a choice: it comes last in it, so it never heads votes that show the same figures.
export function rankKey(res, current, groups) {
  const better = new Set(betterVotes(res, current, groups)), worse = new Set(betterVotes(res, current, groups, -1));
  const first = advise(res, current, groups);
  return (r) => (r.option === first && r.option !== current ? 4 : better.has(r) ? 3
    : worse.has(r) ? 0 : 2);
}
// Only the groups are an order: inside one, two votes are often within the noise of each other, or apart by less than
// the rounding, and an order by exact value read as a contradiction of the figures on screen (user tests, Dec 2026). So
// inside a group: the favourite, supported candidates, acceptable, blank, then `order` (the table's alphabetical one);
// blank as the point of comparison last.
export function rankVotes(res, current, groups, order = (o) => o) {
  const key = rankKey(res, current, groups), pref = (o) => (o === current ? (o === ABSTAIN ? -1 : 3) : o === ABSTAIN ? 0.5 : groups[o]);
  return [...res].sort((a, b) => key(b) - key(a) || pref(b.option) - pref(a.option) || order(a.option) - order(b.option));
}
