import { loadSummary } from "./common.js";

const [summary, bt] = await Promise.all([loadSummary(), fetch("data/backtest.json", { cache: "no-cache" }).then((r) => r.json())]);
const sc = summary.scenarios[summary.reference];
const allCands = Object.values(summary.scenarios).flatMap((x) => x.candidates);
// run-off polls can test someone in no scenario (« hollande »): known names, else the id with capitals
const OTHER_NAMES = { hollande: "François Hollande" };
const capital = (id) => id.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("-");
const name = (id) => allCands.find((c) => c.id === id)?.name ?? OTHER_NAMES[id] ?? capital(id);
const POLLSTERS = { bva: "BVA", verian: "Verian", cluster17: "Cluster17", csa: "CSA", elabe: "Elabe", harris: "Harris Interactive",
  ifop: "Ifop", ipsos: "Ipsos", odoxa: "Odoxa", opinionway: "OpinionWay", toluna: "Toluna", viavoice: "Viavoice", yougov: "YouGov" };
const fr = (x, d) => x.toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });

document.getElementById("lineup").textContent = sc.candidates.map((c) => c.name).sort((a, b) => a.localeCompare(b, "fr")).join(", ");

// tables that fit a phone: short months (« novembre » set a column's width), the notice under the pollster's name and
// the sample under the dates instead of their own columns
const short = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
document.getElementById("polls").innerHTML = `<thead><tr><th>Institut</th><th>Commanditaire</th><th>Terrain</th></tr></thead><tbody>` +
  summary.polls_used.map((p) => `<tr><td>${POLLSTERS[p.pollster] ?? p.pollster}<br><span class="small">${String(p.ref).startsWith("http") ? `<a href="${p.ref}">notice</a>` : `notice n° ${String(p.ref).split("-")[0]}`}</span></td>` +
    `<td>${p.sponsor ?? "non indiqué"}</td><td>du ${short(p.start)} au ${short(p.end)}<br><span class="small">${p.n ? `${p.n.toLocaleString("fr-FR")} personnes` : "échantillon non indiqué"}</span></td></tr>`).join("") + `</tbody>`;

const horizons = Object.entries(bt.mae_by_horizon);
// one row per horizon: nine columns side by side made the table wider than a phone
document.getElementById("mae").innerHTML = `<thead><tr><th>Jours avant le 1er tour</th><th class="num">Erreur moyenne par candidat, en points</th></tr></thead>` +
  `<tbody>${horizons.map(([d, v]) => `<tr><td>${d}</td><td class="num">${fr(v, 1)}</td></tr>`).join("")}</tbody>`;
document.getElementById("nu").textContent = bt.nu;

const hits = (x) => `${Math.round(100 * x)} fois sur 100`;
document.getElementById("coverage").innerHTML = [["50", "0.5"], ["80", "0.8"], ["95", "0.95"]].map(([lv, k]) =>
  `<li>Pour la fourchette à ${lv} chances sur 100, le vrai score y est tombé ${hits(bt.coverage_all[k])}, ` +
  `et ${hits(bt.coverage_late[k])} pour les prévisions faites dans les deux dernières semaines.</li>`).join("");

const b = summary.params.r2_rn_bias;
const toPts = (logit) => (100 * (1 / (1 + Math.exp(-logit)) - 0.5)).toFixed(1).replace(".", ",");
document.getElementById("rnbias").textContent = `${toPts(-b.mean)} points de moins pour le candidat du RN, à ${toPts(b.sd)} point près`;

const rank = (id) => { const i = sc.candidates.findIndex((c) => c.id === id); return i < 0 ? Infinity : i; };
document.getElementById("r2polled").innerHTML = `<thead><tr><th>Duel sondé</th><th class="num">Moyenne, en %</th><th class="num">Sondages</th><th>Dernier</th></tr></thead><tbody>` +
  summary.r2_polled.map((r) => {
    // same order as on the home page: the higher first-round poll average first (someone in no scenario last)
    const flip = rank(r.b) < rank(r.a);
    const [x, y] = flip ? [r.b, r.a] : [r.a, r.b];
    const a = 100 / (1 + Math.exp(flip ? r.logit_a : -r.logit_a));
    return `<tr><td>${name(x)} – ${name(y)}</td><td class="num">${a.toFixed(0)} – ${(100 - a).toFixed(0)}</td><td class="num">${r.n_polls}</td><td>${short(r.last)}</td></tr>`;
  }).join("") + `</tbody>`;
