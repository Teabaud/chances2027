// Run: node tests/vote-logic.test.mjs  (checks the « Mon vote » logic on a toy case and on the real simulations)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ABSTAIN, ACCEPTABLE, SUPPORT, UNACCEPTABLE, advise, decisiveChange, chanceOf, evaluate, makeData, measurable, mostLikely, pctLevel } from "../site/vote-logic.js";

// the run-off file as the pipeline writes it: one bit per share, set when the lower-indexed candidate gets over 50 %
const bits = (shares) => { const b = new Uint8Array(Math.ceil(shares.length / 8)); shares.forEach((v, i) => { if (v > 5000) b[i >> 3] |= 1 << (i & 7); }); return b; };

const SHARE = 0.02; // group of voters « like you », as in site/vote.js

// Toy: A=0 leads; B=1 and C=2 tie for 2nd. B beats A in R2, C loses to A. Moving to B helps both objectives.
{
  const S = 1000, K = 3, pairs = [[0, 1], [0, 2], [1, 2]];
  const r1 = new Uint16Array(S * K), r2 = new Uint16Array(S * 3);
  for (let s = 0; s < S; s++) {
    const tilt = (s % 2 ? 1 : -1) * 50;              // B and C swap 2nd place half the time
    r1.set([4000, 3000 + tilt, 3000 - tilt], s * K);
    r2.set([4000, 6000, 5000], s * 3);                 // A vs B: A 40 → B wins; A vs C: A 60 → A wins
  }
  const d = makeData(r1, bits(r2), K, 3, pairs);
  const groups = [UNACCEPTABLE, SUPPORT, ACCEPTABLE];
  const res = evaluate(d, groups, 2, 0.02, [1, 2, ABSTAIN]);
  assert.equal(advise(res, 2, groups), 1, "moving to B stops A and lets a supported candidate win");
  assert.equal(res.find((r) => r.option === 2).score.diff, 0, "zero move is the identity");
  const ch = decisiveChange(d, 2, 1, 0.02);
  assert.equal(ch.entered, 1); assert.equal(ch.left, 2); assert.ok(Math.abs(ch.share - 0.5) < 1e-9);
  assert.ok(Math.abs(ch.swapShare - 0.5) < 1e-9); assert.equal(ch.stayed, 0, "A faces B instead of C");
  const ml = mostLikely(res.find((r) => r.option === 2).winners);
  const toB = res.find((r) => r.option === 1), baseRow = res.find((r) => r.option === 2);
  const cA = chanceOf(toB.winners, baseRow.winners, 0);
  assert.ok(Math.abs(cA.p - 0) < 1e-9 && Math.abs(cA.diff + 0.5) < 1e-9, "moving to B: A wins 50 → 0");
  assert.equal(ml.winner, 0); assert.ok(Math.abs(ml.p - 0.5) < 1e-9, "planning C: A wins the half of draws where B faces A");
  assert.ok(Math.abs(ch.before - 0.5) < 1e-9 && Math.abs(ch.after - 1) < 1e-9, "B's run-off chances: 50 → 100");
  // indifferent voter: everything acceptable → every vote scores the same, the planned vote stays
  const flat = [1, 1, 1];
  assert.equal(advise(evaluate(d, flat, 2, 0.02, [1, 2, ABSTAIN]), 2, flat), 2);
}

// Toy: user plans A (unacceptable), supports B, accepts C. B and C swap 2nd place half the time.
function planningA(r2) {
  const S = 1000, K = 3, pairs = [[0, 1], [0, 2], [1, 2]];
  const r1 = new Uint16Array(S * K), r2u = new Uint16Array(S * 3);
  for (let s = 0; s < S; s++) {
    const tilt = (s % 2 ? 1 : -1) * 50;
    r1.set([4000, 3000 + tilt, 3000 - tilt], s * K);
    r2u.set(r2, s * 3);
  }
  const groups = [UNACCEPTABLE, SUPPORT, ACCEPTABLE];
  return advise(evaluate(makeData(r1, bits(r2u), K, 3, pairs), groups, 0, 0.02, [0, 1, 2, ABSTAIN]), 0, groups);
}
// A loses to both B and C: B wins its run-off (2) where C would (1) → the supported candidate.
assert.equal(planningA([4000, 4000, 5000]), 1, "supported candidate when it stops A as well");
// A beats B but loses to C: only C stops A → the acceptable candidate, although B is supported.
assert.equal(planningA([6000, 4000, 5000]), 2, "measurably better → acceptable candidate over supported");
// The planned vote is refused: never kept, even when nothing beats it.
assert.notEqual(planningA([6000, 6000, 5000]), 0, "a refused planned vote is never advised");

// Ties go to the voter's own preference: B and C both stop A for sure, B is the planned vote → keep it.
{
  const S = 1000, K = 3, pairs = [[0, 1], [0, 2], [1, 2]];
  const r1 = new Uint16Array(S * K), r2 = new Uint16Array(S * 3);
  for (let s = 0; s < S; s++) { r1.set([4000, 3500, 2500], s * K); r2.set([3000, 3000, 5000], s * 3); }
  const groups = [UNACCEPTABLE, ACCEPTABLE, ACCEPTABLE];
  const d = makeData(r1, bits(r2), K, 3, pairs);
  assert.equal(advise(evaluate(d, groups, 1, 0.02, [1, 2, ABSTAIN]), 1, groups), 1, "tie → planned vote");
}

// "reference" = the reference line-up; "alternative" = any other tested line-up offered today, or none.
// Which line-ups are offered follows the polls (2026-12-12: a new poll took Attal out of the reference, no
// alternative left), so no test names one.
function scenarioKey(summary, which) {
  if (which === "reference") return summary.reference;
  return Object.keys(summary.scenarios).find((k) => !summary.scenarios[k].derived && !summary.scenarios[k].reference);
}

function load(which) {
  const summary = JSON.parse(readFileSync("site/data/summary.json"));
  const key = scenarioKey(summary, which);
  if (!key) return null;
  const sc = summary.scenarios[key];
  const d = makeData(new Uint16Array(readFileSync(`site/data/r1_${key}.bin`).buffer.slice(0)),
    new Uint8Array(readFileSync(`site/data/r2b_${key}.bin`)), sc.candidates.length, sc.pairs.length, sc.pairs);
  return { summary, sc, d };
}

// Roles, not names: who leads or trails comes from the day's simulations. A named candidate can leave the line-up
// (the lookup then gave -1 and the test ran on garbage), and the public build log must not pair parties with advice.
function roles(sc) {
  const c = sc.candidates, win = (i) => c[i].p_win ?? 0; // no P(win) without run-off polls
  const byWin = [...c.keys()].sort((a, b) => win(b) - win(a) || c[b].p_qualify - c[a].p_qualify);
  return { fav: byWin[0], second: byWin[1], third: byWin[2], last: byWin.at(-1) };
}

// The same option set and group sizes as the page. A persona gives { candidate index: group } and the favourite
// (the page's Q1, counted as supported) or ABSTAIN.
function run(which, persona) {
  const loaded = load(which);
  if (!loaded) return null;
  const { summary, sc, d } = loaded;
  const r = roles(sc);
  const [g, cur] = persona(r);
  const groups = sc.candidates.map((_, i) => g[i] ?? ACCEPTABLE);
  const opts = [...sc.candidates.keys()].filter((i) => i === cur || groups[i] === SUPPORT || (sc.candidates[i].p_qualify >= 0.005 && groups[i] !== UNACCEPTABLE)).concat(ABSTAIN);
  const res = evaluate(d, groups, cur, SHARE / summary.electorate.expressed_r1, opts);
  return { v: advise(res, cur, groups), res, groups, cur, r, sc };
}

// Real simulations: the unperturbed baseline matches the published P(win), the leader refused, no vote cast.
{
  const { res, r, sc } = run("reference", (r) => [{ [r.fav]: UNACCEPTABLE }, ABSTAIN]);
  const base = res.find((x) => x.option === ABSTAIN);
  assert.ok(Math.abs(base.unacc.p - sc.candidates[r.fav].p_win) < 0.01, "baseline matches published P(win) " +
    "(site/data/*.bin are git-ignored: if they predate summary.json, run « uv run pipeline/model.py » first)");
}

// Voters by position in the race, as the page asks: the favourite (supported), then others supported or refused.
// Never a refused candidate; the answer is the best score or equal to it within noise; the favourite is left only
// for a measurable gain.
for (const [label, which, persona] of [
  ["abstainer refusing the favourite", "reference", (r) => [{ [r.fav]: UNACCEPTABLE }, ABSTAIN]],
  ["favourite's supporter refusing the runner-up", "reference", (r) => [{ [r.fav]: SUPPORT, [r.second]: UNACCEPTABLE }, r.fav]],
  ["runner-up's supporter refusing the favourite", "reference", (r) => [{ [r.second]: SUPPORT, [r.fav]: UNACCEPTABLE }, r.second]],
  ["third's supporter refusing the two leaders", "reference",
    (r) => [{ [r.third]: SUPPORT, [r.fav]: UNACCEPTABLE, [r.second]: UNACCEPTABLE }, r.third]],
  ["last candidate's supporter refusing the favourite", "reference", (r) => [{ [r.last]: SUPPORT, [r.fav]: UNACCEPTABLE }, r.last]],
  ["last candidate's supporter, no one refused", "reference", (r) => [{ [r.last]: SUPPORT }, r.last]],
  ["several supported, the favourite refused", "reference",
    (r) => [{ [r.second]: SUPPORT, [r.third]: SUPPORT, [r.last]: SUPPORT, [r.fav]: UNACCEPTABLE }, r.last]],
  ["last candidate's supporter refusing the favourite (alternative line-up)", "alternative",
    (r) => [{ [r.last]: SUPPORT, [r.fav]: UNACCEPTABLE }, r.last]],
  // review Dec 2026: a supported candidate who changes nothing was advised as « à peine mieux » over no vote at all
  ["undecided supporting the last candidate (alternative line-up)", "alternative", (r) => [{ [r.last]: SUPPORT }, ABSTAIN]],
]) {
  const ran = run(which, persona);
  if (!ran) { console.log(`  ${label}: skipped, no ${which} line-up offered today`); continue; }
  const { v, res, groups, cur } = ran;
  const row = (o) => res.find((x) => x.option === o);
  if (v !== ABSTAIN) assert.notEqual(groups[v], UNACCEPTABLE, `${label}: advised a refused candidate`);
  const best = Math.max(...res.filter((x) => x.option === ABSTAIN || groups[x.option] !== UNACCEPTABLE).map((x) => x.score.p));
  assert.ok(best - row(v).score.p < 0.02, `${label}: the advised vote is far from the best score`);
  // the planned vote is left only for a measurable gain; then for the exact best of the better votes, or for one the
  // visitor likes more that the simulations cannot tell apart from it (a near-tie)
  const allowed = (o) => o === ABSTAIN || groups[o] !== UNACCEPTABLE;
  if (allowed(cur)) {
    const better = res.filter((x) => allowed(x.option) && x.option !== cur && x.score.diff > 0 && measurable(x.score));
    if (!better.length) assert.equal(v, cur, `${label}: left the planned vote without a measurable gain`);
    else {
      const top = better.reduce((a, b) => (b.score.p > a.score.p ? b : a)).option, g = (o) => (o === ABSTAIN ? 0.5 : groups[o]);
      assert.ok(better.some((x) => x.option === v), `${label}: advised a vote that is not measurably better`);
      assert.ok(v === top || g(v) > g(top), `${label}: left the exact best for a vote the visitor does not prefer`);
    }
  }
  // ponytail: no names in or out, the real simulations change daily; fixed outcomes live in the toy cases above
  console.log(`  ${label}: ok, ${v === cur ? "keeps the planned vote" : "another vote"}`);
}
// one rounding for every page: never « 0 » or « 100 », whatever the float
assert.deepEqual([0.0049, 0.0099, 0.01, 0.4999, 0.5, 0.99, 0.995, 0.9951].map(pctLevel), [0, 0, 1, 50, 50, 99, 100, 100]);
console.log("vote-logic tests ok");

// Saved choices and links: the reference scenarios are kept by meaning and follow the reference when it changes.
{
  // ponytail: common.js builds its tooltip at load; a bare stub is enough for the pure functions tested here
  globalThis.document ??= { createElement: () => ({ setAttribute() {} }), addEventListener() {} };
  const { resolveScenario, scenarioToken } = await import("../site/common.js");
  const before = { reference: "lu-old", scenarios: { "lu-old": { derived: false, reference: true }, "sw-lu-old": { derived: true, reference: true }, "lu-x": { derived: false, reference: false } } };
  const after = { reference: "lu-new", scenarios: { "lu-new": { derived: false, reference: true }, "sw-lu-new": { derived: true, reference: true }, "lu-old": { derived: false, reference: false }, "lu-x": { derived: false, reference: false } } };
  const follow = (key) => resolveScenario(after, scenarioToken(before, key));
  assert.equal(follow("lu-old"), "lu-new", "a saved reference choice follows the new reference");
  assert.equal(follow("sw-lu-old"), "sw-lu-new", "a saved derived (Le Pen ↔ Bardella) choice follows the new reference");
  assert.equal(scenarioToken(after, "sw-lu-new"), "swap");
  assert.equal(resolveScenario(after, "bardella"), "sw-lu-new", "links saved before the swap was generic keep working");
  assert.equal(follow("lu-x"), "lu-x", "another line-up stays chosen");
  assert.equal(resolveScenario(after, "lu-gone"), "lu-new", "unknown ids fall back to the reference");
  assert.equal(resolveScenario(after, "", "ref"), "lu-new", "the first usable token wins");
}

// Status banner: computed in the browser from dates, so it still shows when the daily pipeline has stopped.
{
  globalThis.document ??= { createElement: () => ({ setAttribute() {} }), addEventListener() {} };
  const { statusNote } = await import("../site/common.js");
  const base = { asof: "2026-12-09", phase: "r1", r1_date: "2027-04-18", r2_date: "2027-05-02",
    freshness: { last_poll_end: "2026-12-03" },
    constants: { blackout: [["2027-04-16T18:00:00+02:00", "2027-04-18T20:00:00+02:00"], ["2027-04-30T18:00:00+02:00", "2027-05-02T20:00:00+02:00"]] } };
  const at = (iso) => Date.parse(iso);
  assert.equal(statusNote(base, at("2026-12-10T08:00:00Z")), null, "fresh build, recent polls: no banner");
  assert.match(statusNote(base, at("2026-12-14T08:00:00Z")), /pas été mis à jour depuis le 9 décembre 2026/);
  assert.match(statusNote({ ...base, freshness: { last_poll_end: "2026-11-01" } }, at("2026-12-09T08:00:00Z")), /Aucun nouveau sondage depuis le 1 novembre 2026/);
  assert.equal(statusNote({ ...base, asof: "2027-04-16", freshness: { last_poll_end: "2027-04-15" } }, at("2027-04-17T12:00:00+02:00")), null, "Friday's build during the blackout: not stale");
  assert.match(statusNote({ ...base, asof: "2027-04-06" }, at("2027-04-17T12:00:00+02:00")), /pas été mis à jour depuis le 6 avril 2027/, "a dead pipeline stays visible on the busiest weekend (review I4)");
  assert.match(statusNote({ ...base, asof: "2027-04-16" }, at("2027-04-18T20:30:00+02:00")), /premier tour a eu lieu le 18 avril 2027/);
  assert.match(statusNote({ ...base, asof: "2027-04-16" }, at("2027-04-25T08:00:00+02:00")), /premier tour a eu lieu/, "after the vote beats « not updated »");
  assert.equal(statusNote({ ...base, phase: "r2", asof: "2027-04-26", freshness: { last_poll_end: "2027-04-24" } }, at("2027-04-27T08:00:00+02:00")), null, "between rounds, fresh: no banner");
  assert.match(statusNote({ ...base, phase: "r2", asof: "2027-04-30" }, at("2027-05-03T08:00:00+02:00")), /L'élection a eu lieu le 2 mai 2027/);
  assert.equal(statusNote({ ...base, freshness: undefined }, at("2026-12-10T08:00:00Z")), null, "summaries from before this field");
  console.log("status banner tests ok");
}

// « Mon vote » is a first-round tool: closed once the first round is over, results file or not.
{
  const { firstRoundOver } = await import("../site/common.js");
  const s = { phase: "r1", constants: { blackout: [["2027-04-16T18:00:00+02:00", "2027-04-18T20:00:00+02:00"], ["2027-04-30T18:00:00+02:00", "2027-05-02T20:00:00+02:00"]] } };
  assert.equal(firstRoundOver(s, Date.parse("2027-04-17T12:00:00+02:00")), false, "blackout: suspended, not over");
  assert.equal(firstRoundOver(s, Date.parse("2027-04-18T20:00:00+02:00")), true, "polls closed, no results file yet");
  assert.equal(firstRoundOver({ ...s, phase: "r2" }, Date.parse("2027-04-01T12:00:00+02:00")), true);
  console.log("first-round-over tests ok");
}
