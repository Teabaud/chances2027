import { attachTip, caveat, chances, firstRoundOver, frDate, getScenario, help, loadSummary, nameOf, pctShort, renderStatus, resolveScenario, scenarioTabs, scenarioToken, svg } from "./common.js";
import { SUPPORT, UNACCEPTABLE } from "./vote-logic.js";

const NEAR_CERTAIN = 0.85; // above this P(qualify), the headline is about who will face them
const MIN_QUALIFY_ROW = 0.01; // duels table: both candidates must qualify at least this often
const HISTORY_MAX = 5; // lines in the history chart: today's top candidates by chance of winning
const FINALS_MAX = 6; // runoffs drawn on the home page
const byWinDesc = (a, b) => (b.p_win ?? -1) - (a.p_win ?? -1);
const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)"];
const topIds = (cands) => cands.filter((c) => c.p_win !== null).sort(byWinDesc).slice(0, HISTORY_MAX).map((c) => c.id);

const summary = await loadSummary();
// One colour per candidate for the whole page, whatever the scenario. Two candidates share a colour only if no scenario
// shows them together (history lines, run-off rows). The reference top 5 choose first, so they get series 1 to 5 in order;
// then anyone in another scenario's top 5 (the RN substitute thus takes the RN candidate's). No colour left: grey.
const colorOf = (() => {
  const shown = Object.values(summary.scenarios).map((sc) =>
    new Set([...topIds(sc.candidates), ...(sc.finals ?? []).slice(0, FINALS_MAX).flatMap((f) => [f.a, f.b])]));
  const order = new Set([summary.reference, ...Object.keys(summary.scenarios)].flatMap((k) => topIds(summary.scenarios[k].candidates)));
  const color = new Map();
  for (const id of order) {
    const taken = new Set(shown.filter((s) => s.has(id)).flatMap((s) => [...s].map((o) => color.get(o))));
    const c = SERIES.find((x) => !taken.has(x));
    if (c) color.set(id, c);
  }
  return (id) => color.get(id) ?? "var(--text-3)";
})();
let scen = resolveScenario(summary, getScenario());
let history = await fetch("data/history.csv", { cache: "no-cache" }).then((r) => r.text()).then(parseCsv);

function parseCsv(text) {
  const [head, ...lines] = text.trim().split("\n");
  const keys = head.split(",");
  return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [keys[i], isNaN(+v) ? v : +v])));
}

const R2 = summary.phase === "r2"; // between the rounds: one run-off scenario, no first-round charts

function render() {
  const sc = summary.scenarios[scen];
  const cands = [...sc.candidates].sort((a, b) => b.p_qualify - a.p_qualify);
  if (R2) document.getElementById("r1-only").hidden = true;
  else scenarioTabs(document.getElementById("scenarios"), summary, scen, (s) => { scen = s; render(); });
  document.getElementById("asof").textContent =
    `Mis à jour le ${frDate(summary.asof)} · 1er tour le ${frDate(summary.r1_date)}, second tour le ${frDate(summary.r2_date)}`;
  document.getElementById("caveat").innerHTML = caveat(summary);
  renderStatus(summary);
  headline(cands);
  entry(sc);
  historyChart(cands);
  if (R2) return;
  winTable(cands);
  finalsChart(sc);
  sharesChart(cands);
  duelsTable(sc);
}

function headline(cands) {
  const top = cands[0];
  const el = document.getElementById("headline");
  if (R2) {
    const [a, b] = [...cands].sort(byWinDesc);
    el.innerHTML = a.p_win === null
      ? `Second tour le ${frDate(summary.r2_date)} entre ${a.name} et ${b.name}. Aucun sondage récent ne les oppose : les chances de victoire ne sont pas calculées.`
      : `Second tour le ${frDate(summary.r2_date)} : ${a.name} a ${chances(a.p_win)} de l'emporter face à ${b.name}.`;
  } else if (top.p_qualify >= NEAR_CERTAIN) {
    el.innerHTML = `${top.name} a ${chances(top.p_qualify)} d'être au second tour` +
      (top.p_win === null ? ". " : `, et ${chances(top.p_win)} de remporter l'élection. `) + `Reste à savoir qui lui fera face.`;
  } else if (cands.every((c) => c.p_win === null)) { // no run-off poll in the window: no win chance is published
    el.innerHTML = `${top.name} a ${chances(top.p_qualify)} d'être au second tour. ` +
      `Faute de sondage récent sur le second tour, les chances de victoire ne sont pas calculées.`;
  } else {
    const byWin = [...cands].sort(byWinDesc);
    el.innerHTML = `Le mieux placé aujourd'hui est ${byWin[0].name}, avec ${chances(byWin[0].p_win)} de gagner, ` +
      `devant ${byWin[1].name}, avec ${chances(byWin[1].p_win)}. Rien n'est joué.`;
  }
}

// Two questions of equal weight, so the entry favours no candidate and no kind of vote. Same order and ids as « Mon vote ».
function entry(sc) {
  const form = document.getElementById("entry");
  if (R2 || firstRoundOver(summary)) { form.hidden = true; return; }
  const alpha = [...sc.candidates].sort((a, b) => a.id.localeCompare(b.id, "fr"));
  for (const sel of form.querySelectorAll("select")) {
    const keep = sel.value;
    sel.innerHTML = "";
    sel.add(new Option("—", ""));
    for (const c of alpha) sel.add(new Option(c.name, c.id));
    sel.value = alpha.some((c) => c.id === keep) ? keep : "";
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const sup = form.querySelector("#e-sup").value, una = form.querySelector("#e-una").value;
    const g = [sup && `${sup}:${SUPPORT}`, una && una !== sup && `${una}:${UNACCEPTABLE}`].filter(Boolean).join(",");
    location.href = g ? `vote.html#${new URLSearchParams({ g, s: scenarioToken(summary, scen) })}` : "vote.html";
  };
}

function winTable(cands) {
  const rows = [...cands].sort((a, b) => byWinDesc(a, b) || b.p_qualify - a.p_qualify);
  document.getElementById("table-win").innerHTML =
    `<thead><tr><th>Candidat</th><th class="num">Victoire</th><th class="num">Au 2nd tour</th><th class="num">Score au 1er tour</th></tr></thead><tbody>` +
    rows.map((c) => `<tr><td>${c.name}</td><td class="num">${c.p_win === null ? "non sondé" : pctShort(c.p_win)}</td><td class="num">${pctShort(c.p_qualify)}</td>` +
      `<td class="num">${c.share_q["0.5"].toFixed(0)} %, entre ${c.share_q["0.1"].toFixed(0)} et ${c.share_q["0.9"].toFixed(0)}</td></tr>`).join("") +
    `</tbody>`;
}

// One row per runoff: how likely it is to happen, then, if it happens, who wins it. HTML, not SVG, so text stays readable on phones.
function finalsChart(sc) {
  const name = (id) => nameOf(summary, scen, id);
  const last = (id) => name(id).split(" ").slice(1).join(" ");
  const el = document.getElementById("finals");
  el.innerHTML = `<div class="final final-head" aria-hidden="true"><span></span><span>Chance que ce duel ait lieu</span><span>S'il a lieu, qui le gagne</span></div>`;
  for (const f of sc.finals.slice(0, FINALS_MAX)) {
    const row = document.createElement("div");
    row.className = "final";
    const p = `<div class="final-p"><span class="cap">Chance que ce duel ait lieu</span><span class="track"><span style="width:${Math.max(1, 100 * f.p)}%"></span></span>` +
      `<span class="v">${pctShort(f.p)} sur 100</span></div>`;
    const win = f.p_a_wins === null
      ? `<div class="final-win muted small">Ce duel n'a pas été sondé</div>`
      : `<div class="final-win"><span class="cap">S'il a lieu, qui le gagne${f.polled ? "" : " (estimé)"}</span>` +
        `<span class="split"><span style="flex:${f.p_a_wins};background:${colorOf(f.a)}"></span><span style="flex:${1 - f.p_a_wins};background:${colorOf(f.b)}"></span></span>` +
        `<span class="ends"><span>${last(f.a)} ${pctShort(f.p_a_wins)}</span>${f.polled ? "" : "<span class='muted'>estimé</span>"}<span>${last(f.b)} ${pctShort(1 - f.p_a_wins)}</span></span></div>`;
    row.innerHTML = `<div class="final-name">${name(f.a)} – ${name(f.b)}</div>${p}${win}`;
    attachTip(row, `<strong>${name(f.a)} – ${name(f.b)}</strong><br>Ce duel a ${chances(f.p)} d'avoir lieu.<br>` +
      (f.p_a_wins === null ? "Aucun sondage de second tour." :
        `S'il a lieu : ${name(f.a)} ${chances(f.p_a_wins)}, ${name(f.b)} ${chances(1 - f.p_a_wins)} de le gagner${f.polled ? "" : " (estimé par le modèle)"}.`));
    el.append(row);
  }
}

function sharesChart(cands) {
  const rows = [...cands].sort((a, b) => b.poll_avg - a.poll_avg);
  const el = document.getElementById("shares");
  const W = chartWidth(el), narrow = W < 520, labelW = narrow ? 104 : 170, rowH = 30, max = Math.max(...rows.map((c) => c.share_q["0.95"])) * 1.05;
  const x = (v) => labelW + (v / max) * (W - labelW - 40);
  const root = svg("svg", { viewBox: `0 0 ${W} ${rows.length * rowH + 24}`, class: "chart", role: "img",
    "aria-label": "Moyenne des sondages et fourchette du modèle par candidat" });
  for (let t = 0; t <= max; t += 10) {
    root.append(svg("line", { x1: x(t), x2: x(t), y1: 0, y2: rows.length * rowH, class: "grid" }));
    root.append(svg("text", { x: x(t), y: rows.length * rowH + 16, "text-anchor": "middle" }, `${t} %`));
  }
  rows.forEach((c, i) => {
    const y = i * rowH + 8;
    const g = svg("g");
    root.append(svg("text", { x: 0, y: y + 11, class: "label" }, narrow ? lastName(c.name) : c.name));
    g.append(svg("rect", { x: x(c.share_q["0.1"]), y, width: x(c.share_q["0.9"]) - x(c.share_q["0.1"]), height: 14, rx: 4, fill: "var(--series-1)", opacity: 0.45 }));
    g.append(svg("rect", { x: x(c.poll_avg) - 1.5, y: y - 3, width: 3, height: 20, fill: "var(--text)" }));
    g.append(svg("rect", { x: 0, y: y - 6, width: W, height: rowH, fill: "transparent" }));
    attachTip(g, `<strong>${c.name}</strong><br>Moyenne des sondages : ${c.poll_avg.toFixed(1)} %<br>` +
      `80 chances sur 100 entre ${c.share_q["0.1"].toFixed(1)} et ${c.share_q["0.9"].toFixed(1)} %`);
    root.append(g);
  });
  el.innerHTML = "";
  el.append(root);
}

// SVG charts are drawn at the width they are shown at, so 13px text stays 13px on a phone.
// ponytail: measured once per render; a rotated phone keeps the first width until the page is reloaded.
const chartWidth = (el) => Math.min(700, Math.max(300, el.clientWidth || 700));
const lastName = (n) => n.split(" ").slice(1).join(" ") || n;

function historyChart(cands) {
  const el = document.getElementById("history");
  const rows = history.filter((r) => r.scenario === scen);
  // the x axis spans the reference history, so a line-up tested only recently starts later instead of stretching
  // one time axis for all scenarios: a line-up tested only recently starts later instead of stretching
  const dates = [...new Set((R2 ? rows : history).map((r) => r.date))].sort(); // the run-off has no pre-vote past
  if (dates.length < 2) { el.innerHTML = "<p class='muted small'>L'historique s'affichera après quelques jours de mises à jour.</p>"; return; }
  // the HISTORY_MAX candidates with the best chance of winning today
  const ids = topIds(cands);
  const W = chartWidth(el), narrow = W < 520, H = narrow ? 260 : 320, L = 34, R = narrow ? 120 : 170, T = 10, B = 26;
  const t0 = Date.parse(dates[0]), t1 = Date.parse(dates.at(-1));
  const x = (d) => L + ((Date.parse(d) - t0) / (t1 - t0)) * (W - L - R);
  const y = (p) => T + (1 - p) * (H - T - B);
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": "Chance de remporter l'élection dans le temps" });
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    root.append(svg("line", { x1: L, x2: W - R, y1: y(p), y2: y(p), class: "grid" }));
    root.append(svg("text", { x: L - 6, y: y(p) + 4, "text-anchor": "end" }, `${p * 100}`));
  }
  const day = (d) => (narrow ? new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : frDate(d));
  root.append(svg("text", { x: L, y: H - 6 }, day(dates[0])));
  root.append(svg("text", { x: W - R, y: H - 6, "text-anchor": "end" }, day(dates.at(-1))));
  const labels = [];
  const solid = summary.constants.min_lineup_pollsters; // fewer pollsters behind a point: drawn dashed
  const thin = (r) => r.n_pollsters > 0 && r.n_pollsters < solid;
  let anyThin = false, anyGap = false;
  ids.forEach((id, k) => {
    const pts = rows.filter((r) => r.candidate === id).sort((a, b) => a.date.localeCompare(b.date));
    if (!pts.length) return;
    // one segment per pair of consecutive history dates: dashed if either end rests on < 3 pollsters,
    // absent if a date is missing (the line-up was not tested then)
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (dates.indexOf(b.date) - dates.indexOf(a.date) > 1) { anyGap = true; continue; }
      const dashed = thin(a) || thin(b);
      anyThin ||= dashed;
      root.append(svg("line", { x1: x(a.date), y1: y(a.p_win), x2: x(b.date), y2: y(b.p_win), stroke: colorOf(id), "stroke-width": 2,
        "stroke-linecap": "round", ...(dashed ? { "stroke-dasharray": "4 5" } : {}) }));
    }
    const last = pts.at(-1);
    const n = nameOf(summary, scen, id);
    labels.push({ y: y(last.p_win) + 4, text: `${narrow ? lastName(n) : n} ${pctShort(last.p_win)}`, color: colorOf(id) });
  });
  // keep end labels at least 16px apart so close lines stay readable
  // lines bunched near zero: spread labels downward, then shift the block back up if it overflows the plot
  labels.sort((a, b) => a.y - b.y).forEach((l, i, all) => { if (i && l.y - all[i - 1].y < 16) l.y = all[i - 1].y + 16; });
  if (labels.length && labels.at(-1).y > H - B + 4) labels.at(-1).y = H - B + 4;
  for (let i = labels.length - 2; i >= 0; i--) labels[i].y = Math.min(labels[i].y, labels[i + 1].y - 16);
  for (const l of labels) {
    root.append(svg("rect", { x: W - R + 8, y: l.y - 9, width: 10, height: 10, rx: 2, fill: l.color }));
    root.append(svg("text", { x: W - R + 22, y: l.y, class: "label" }, l.text));
  }
  el.innerHTML = "";
  el.append(root);
  el.insertAdjacentHTML("beforeend", help(`<p>Chance de remporter l'élection, sur 100, pour les ${HISTORY_MAX} candidats qui ont aujourd'hui les meilleures chances.</p>` +
    (anyThin ? `<p>En pointillés, les dates où moins de ${solid} instituts avaient testé cette liste : le chiffre repose alors sur peu de sondages.</p>` : "") +
    (anyGap ? "<p>Une interruption signifie qu'aucun institut n'avait testé cette liste à cette date.</p>" : "")));
}

function duelsTable(sc) {
  const duels = sc.duels.filter((d) => {
    const pa = sc.candidates.find((c) => c.id === d.a).p_qualify, pb = sc.candidates.find((c) => c.id === d.b).p_qualify;
    return pa >= MIN_QUALIFY_ROW && pb >= MIN_QUALIFY_ROW;
  });
  document.getElementById("table-duels").innerHTML =
    `<thead><tr><th>Duel</th><th class="num">Score prévu</th><th>Chances de gagner, sur 100</th><th>Source</th></tr></thead><tbody>` +
    duels.map((d) => `<tr><td>${nameOf(summary, scen, d.a)} contre ${nameOf(summary, scen, d.b)}</td>` +
      (d.unpolled ? `<td class="num">–</td><td>–</td><td>non sondé</td></tr>` :
      `<td class="num">${(100 * d.share_a).toFixed(0)} à ${(100 - 100 * d.share_a).toFixed(0)}</td>` +
      `<td>${pctShort(d.p_a)} contre ${pctShort(1 - d.p_a)}</td><td>${d.polled ? "sondé" : "estimé par le modèle"}</td></tr>`)).join("") +
    `</tbody>`;
}

render();
