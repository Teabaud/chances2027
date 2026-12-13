// Shared helpers: data loading, wording of probabilities, scenario choice, tiny SVG helpers.
import { pctLevel } from "./vote-logic.js";

// « de » / « que » before a name: « d'Édouard Philippe », « qu'Éric Zemmour »
export const elide = (word, name) => (/^[aeiouàâéèêîôû]/i.test(name) ? `${word.slice(0, -1)}'${name}` : `${word} ${name}`);

// "scen", not "scenario": values saved under the old key were ids, so a saved reference choice froze on the field
// of the day; dropping them sends everyone back to the reference once.
export const SCENARIO_KEY = "scen";
const EARLY_DAYS = 60; // before this, the site says plainly that the numbers are mostly a curiosity
// Legal blackout windows (loi n° 77-808) come from pipeline/blackout.py through summary.json.
export const inBlackout = (summary, now = Date.now()) => summary.constants.blackout.some(([a, b]) => now >= Date.parse(a) && now < Date.parse(b));

const STALE_DAYS = 3; // a daily build older than this means the pipeline has stopped
const NO_POLL_DAYS = 21; // no poll fieldwork this long before the build: the average rests on old polls

// One status line, from dates alone (works even when the daily build has stopped). First match wins.
export function statusNote(summary, now = Date.now()) {
  const [[, r1End], [, r2End]] = summary.constants.blackout;
  const daysBetween = (a, b) => (a - b) / 864e5;
  if (now >= Date.parse(r2End)) {
    return `L'élection a eu lieu le ${frDate(summary.r2_date)}. Ces chiffres sont les dernières estimations publiées avant le vote.`;
  }
  if ((summary.phase ?? "r1") === "r1" && now >= Date.parse(r1End)) {
    return `Le premier tour a eu lieu le ${frDate(summary.r1_date)}. Ces chiffres datent d'avant le vote.`;
  }
  if (daysBetween(now, Date.parse(summary.asof + "T12:00:00")) > STALE_DAYS) {
    return `Ces chiffres n'ont pas été mis à jour depuis le ${frDate(summary.asof)}.`;
  }
  const last = summary.freshness?.last_poll_end;
  if (last && daysBetween(Date.parse(summary.asof), Date.parse(last)) > NO_POLL_DAYS) {
    return `Aucun nouveau sondage depuis le ${frDate(last)} : les chiffres reposent sur des sondages anciens.`;
  }
  return null;
}

// The first round is over once its polls close (results entered or not): first-round tools stop.
export const firstRoundOver = (summary, now = Date.now()) =>
  summary.phase === "r2" || now >= Date.parse(summary.constants.blackout[0][1]);

export function renderStatus(summary) {
  const note = statusNote(summary);
  document.getElementById("status").innerHTML = note ? `<p class="box warn">${note}</p>` : "";
}

export async function loadSummary() {
  const res = await fetch("data/summary.json", { cache: "no-cache" });
  return res.json();
}

// A chance on 100, the same rounding on every page (pctLevel, in vote-logic.js): a whole number, never 0 or 100.
// « 33 chances sur 100 »
export function chances(p) {
  const n = pctLevel(p);
  return n === 0 ? "moins de 1 chance sur 100" : n === 100 ? "plus de 99 chances sur 100" : `${n} chance${n > 1 ? "s" : ""} sur 100`;
}

// « 33 », « <1 », « >99 » in tables and charts; « moins de 1 », « plus de 99 » in sentences
export function pctShort(p, { words = false } = {}) {
  const n = pctLevel(p);
  return n === 0 ? (words ? "moins de 1" : "<1") : n === 100 ? (words ? "plus de 99" : ">99") : String(n);
}

export function frDate(iso) {
  return new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
}

export function getScenario() {
  try { return localStorage.getItem(SCENARIO_KEY); } catch { return null; }
}

export function setScenario(s) {
  try { localStorage.setItem(SCENARIO_KEY, s); } catch { /* private mode: not remembered */ }
}

// Two rows of « pick one » buttons, nothing else to read: « Marine Le Pen · Jordan Bardella » (when a derived
// scenario exists), then « Attal + Philippe · Attal · Philippe » (the ALTERNATIVES of model.py that each tested
// line-up keeps; « Avec Philippe · Sans Philippe » when the polls left only one of them in the reference). Every tested line-up has its derived twin, so any button of one row combines with the other row.
export function scenarioTabs(el, summary, current, onChange) {
  const sc = summary.scenarios;
  const cur = sc[current];
  const base = cur.base ?? current;
  const twin = (k) => Object.keys(sc).find((d) => sc[d].base === k);
  const ref = derivedKey(summary);
  const [inRef, swapped] = ref ? sc[ref].swap : [];
  const surname = (id) => nameOf(summary, summary.reference, id).split(" ").slice(1).join(" ");
  // only the alternatives in today's reference: the polls can take one out (Attal, 2026-12-12), and an absent one
  // has no name to show (an empty button, « et Philippe »)
  const alts = (summary.constants.alternatives ?? []).filter((id) => sc[summary.reference].lineup.includes(id));
  const altLabel = (k) => alts.length === 1 ? `${sc[k].lineup.includes(alts[0]) ? "Avec" : "Sans"} ${surname(alts[0])}`
    : alts.filter((id) => sc[k].lineup.includes(id)).map(surname).join(" + ");
  // the reference (every alternative) first, then alphabetical: no candidate comes first by our choice
  const lineups = Object.keys(sc).filter((k) => !sc[k].derived)
    .sort((a, b) => sc[b].reference - sc[a].reference || altLabel(a).localeCompare(altLabel(b), "fr"));
  el.innerHTML = "";
  // each row says what it asks: a bare row of names did not say what to click (Dec 2026 feedback)
  const row = (name, items, question) => {
    const q = document.createElement("p");
    q.className = "small muted";
    q.textContent = question;
    el.append(q);
    const wrap = document.createElement("div");
    wrap.className = "choice";
    wrap.setAttribute("role", "radiogroup");
    wrap.setAttribute("aria-label", items.map((x) => x.label).join(" ou "));
    for (const { key, label } of items) {
      const opt = document.createElement("label");
      opt.innerHTML = `<input type="radio" name="${name}"><span></span>`;
      opt.querySelector("span").textContent = label;
      const input = opt.querySelector("input");
      input.checked = key === current;
      input.onchange = () => { setScenario(scenarioToken(summary, key)); onChange(key); };
      wrap.append(opt);
    }
    el.append(wrap);
  };
  if (ref) row("scen-rn", [
    { key: base, label: nameOf(summary, summary.reference, inRef) },
    { key: twin(base) ?? ref, label: nameOf(summary, ref, swapped) },
  ], `Un seul des deux sera candidat\u202f: ${nameOf(summary, summary.reference, inRef)} ou ${nameOf(summary, ref, swapped)}\u202f?`);
  if (lineups.length > 1 && alts.length) row("scen-lu", lineups.map((k) => ({ key: cur.derived ? twin(k) ?? k : k, label: altLabel(k) })),
    alts.length === 1 ? `${surname(alts[0])} dans la liste, ou non\u202f?`
      : `${alts.map(surname).join(" et ")}\u202f: ${alts.length === 2 ? "tous les deux candidats, ou un seul\u202f?" : "tous candidats, ou une partie\u202f?"}`);
  if (cur.derived) {
    const note = document.createElement("p");
    note.className = "small muted";
    note.textContent = `Chiffres estimés : ils reprennent les sondages faits avec ${nameOf(summary, summary.reference, inRef)}, ` +
      `corrigés de l'écart mesuré dans ${cur.delta_polls} sondages qui ont testé les deux noms.`;
    el.append(note);
  }
  // folded, the summary says which scenario the page uses and that it can be changed: « Liste de candidats : Marine
  // Le Pen, Attal + Philippe » read as a list of three candidates, and nobody looking for Bardella opened it (Dec 2026)
  const box = el.closest("details"), label = box?.querySelector("summary");
  // a single line-up has nothing to choose: no heading that opens on an empty panel
  if (box) box.hidden = !el.querySelector(".choice");
  // Each choice says what it rules out too: « avec Marine Le Pen et Philippe » still read as a list of two.
  if (label) {
    const and = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} et ${xs.at(-1)}` : xs[0]);
    const parts = [...el.querySelectorAll(".choice")].map((g) => {
      const on = g.querySelector("input:checked + span").textContent;
      if (g.querySelector("input").name === "scen-rn") return `${on} plutôt que ${g.querySelector("input:not(:checked) + span").textContent}`;
      if (alts.length === 1) return on.replace(/^(Avec|Sans) /, (w) => w.toLowerCase()); // « avec / sans Philippe »
      const ins = on.split(" + "), outs = alts.map(surname).filter((n) => !ins.includes(n));
      return outs.length ? `${and(ins)} sans ${and(outs)}` : `${and(ins)} ${ins.length === 2 ? "tous les deux" : "tous"} candidats`;
    });
    label.textContent = `Scénario : ${parts.join(", ")} `;
    label.insertAdjacentHTML("beforeend", `<span class="change">(changer de scénario)</span>`);
  }
}

// What a choice is saved as (preference, links): the reference scenarios by meaning, since their ids change when
// the computed reference line-up does; other line-ups by id, which is fixed by their candidates.
export function scenarioToken(summary, key) {
  const s = summary.scenarios[key];
  return !s.reference ? key : s.derived ? "swap" : "ref";
}

// the reference line-up with the other SWAP name (each tested line-up has one such twin)
const derivedKey = (summary) => Object.keys(summary.scenarios).find((k) => summary.scenarios[k].derived && summary.scenarios[k].reference);

// "bardella": the token links and preferences used before the swap became generic (PR #8)
const fromToken = (summary, t) =>
  t === "ref" ? summary.reference : t === "swap" || t === "bardella" ? derivedKey(summary) : t;

// Unknown or outdated scenario key (old links, saved preference) → the reference scenario.
export const resolveScenario = (summary, ...tokens) =>
  tokens.map((t) => t && fromToken(summary, t)).find((k) => k && summary.scenarios[k]) ?? summary.reference;

export function svg(tag, attrs = {}, text) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}

const tip = document.createElement("div");
tip.className = "tooltip";
tip.setAttribute("role", "status");
document.addEventListener("DOMContentLoaded", () => document.body.append(tip));

export function attachTip(node, html) {
  const show = (e) => {
    tip.innerHTML = html;
    tip.style.display = "block";
    const x = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 8);
    tip.style.left = `${x}px`;
    tip.style.top = `${e.clientY + 14}px`;
  };
  node.addEventListener("pointermove", show);
  node.addEventListener("pointerleave", () => { tip.style.display = "none"; });
}

export function nameOf(summary, scen, id) {
  const c = summary.scenarios[scen].candidates.find((x) => x.id === id);
  return c ? c.name : id;
}

export function daysToVote(summary) {
  return Math.round((Date.parse(summary.r1_date) - Date.parse(summary.asof)) / 864e5);
}

export const isEarly = (summary) => daysToVote(summary) > EARLY_DAYS;

// Same format under every chart: a small « Comment lire ce graphique » that opens the explanation.
export function help(html, label = "Comment lire ce graphique") {
  return `<details class="help"><summary>${label}</summary><div>${html}</div></details>`;
}

// The derived scenario, when there is one: « Pour Jordan Bardella à la place de Marine Le Pen, … ».
function swapSentence(summary) {
  const k = derivedKey(summary);
  if (!k) return "";
  const [inRef, swapped] = summary.scenarios[k].swap;
  return ` Pour ${nameOf(summary, k, swapped)} à la place ${elide("de", nameOf(summary, summary.reference, inRef))}, ` +
    `choisissez « ${nameOf(summary, k, swapped)} » sous « Scénario ».`;
}

// One-line caveat that opens on click. Far from the vote: « ces chiffres bougeront encore ». Closer: « pas un sondage ».
export function caveat(summary) {
  const notPoll = "Ces chiffres ne sont pas un sondage. Ce sont des chances calculées à partir des sondages et de leurs erreurs passées. " +
    "Un candidat à 25 chances sur 100 gagne une fois sur quatre.";
  const events = "<p>Le modèle ne prévoit pas les événements à venir, comme une décision de justice ou le retrait d'un candidat.</p>";
  // one fold for everything about the data: its date on the folded line, the rounds' dates and the warnings inside
  const asof = `D'après les sondages publiés jusqu'au ${frDate(summary.asof)}.`;
  const days = daysToVote(summary);
  const rounds = `premier tour le ${frDate(summary.r1_date)}, second tour le ${frDate(summary.r2_date)}.`;
  if (!isEarly(summary)) return help(`<p>${rounds[0].toUpperCase()}${rounds.slice(1)}</p><p>${notPoll}</p>${events}`, `${asof} Ces chiffres ne sont pas un sondage.`);
  const mae = summary.mae_by_horizon;
  const horizons = Object.keys(mae).map(Number).sort((a, b) => a - b);
  const now = mae[horizons.filter((h) => h <= days).at(-1) ?? horizons.at(-1)];
  const lateH = horizons.filter((h) => h <= summary.constants.late_days);
  const late = lateH.reduce((t, h) => t + mae[h], 0) / lateH.length;
  const fmt = (x, d) => x.toLocaleString("fr-FR", { maximumFractionDigits: d });
  return help(`<p>Le vote est dans ${days} jours : ${rounds}</p><p>${notPoll}</p><p>À ${days} jours du vote, les sondages se sont trompés en moyenne de ${fmt(now, 0)} points par candidat lors des présidentielles passées. ` +
    `Ils se précisent à mesure que la campagne avance : l'écart n'était plus que de ${fmt(late, 1)} point environ dans les deux dernières semaines. ` +
    `Suivez l'évolution ici, jour après jour.</p>` +
    `<p>Le modèle ne prévoit pas les événements à venir : une décision de justice, le retrait d'un candidat, une alliance ou une primaire.` +
    `${swapSentence(summary)}</p>`,
    `${asof} Ces chiffres vont encore bouger.`);
}
