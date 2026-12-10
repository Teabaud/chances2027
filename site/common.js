// Shared helpers: data loading, wording of probabilities, scenario choice, tiny SVG helpers.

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

// « 33 chances sur 100 », never 0 or 100.
export function chances(p) {
  const pct = 100 * p;
  if (pct < 1) return "moins de 1 chance sur 100";
  if (pct > 99) return "plus de 99 chances sur 100";
  const n = Math.round(pct);
  return `${n} chance${n > 1 ? "s" : ""} sur 100`;
}

export function pctShort(p) {
  const pct = 100 * p;
  if (pct < 1) return "<1";
  if (pct > 99) return ">99";
  return String(Math.round(pct));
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

// Two rows: which RN candidate (only when a derived scenario exists), and which line-up (only line-ups tested by
// ≥3 pollsters are offered). The derived scenario swaps the two SWAP names (model.py) in the reference line-up
// only, so the line-up row is limited to it when that scenario is chosen.
export function scenarioTabs(el, summary, current, onChange) {
  const sc = summary.scenarios;
  const cur = sc[current];
  const wasOpen = el.querySelector("details")?.open ?? false;
  el.innerHTML = "";
  const box = document.createElement("details");
  box.className = "scen";
  box.open = wasOpen;
  const derived = derivedKey(summary);
  const [inRef, swapped] = derived ? sc[derived].swap : [];
  const name = (id) => nameOf(summary, id === swapped ? derived : summary.reference, id);
  const rnPart = derived ? `<strong>avec ${name(cur.derived ? swapped : inRef)}</strong>, ` : "";
  box.innerHTML = `<summary>Scénario : ${rnPart}<strong>${cur.reference ? "liste la plus testée par les instituts" : cur.label}</strong>. Modifier</summary>`;
  const head = box.querySelector("summary");
  head.setAttribute("aria-label", head.textContent); // some readers drop the <strong> parts of a <summary>
  el.append(box);
  const lineups = Object.keys(sc).filter((k) => !sc[k].derived).sort((a, b) => sc[b].reference - sc[a].reference);
  const row = (title, items) => {
    const wrap = document.createElement("div");
    wrap.className = "tabs";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", title);
    wrap.innerHTML = `<span class="small muted">${title} :</span>`;
    for (const { key, label, active, disabled } of items) {
      const b = document.createElement("button");
      b.textContent = label;
      b.setAttribute("aria-pressed", String(active));
      b.disabled = disabled;
      if (disabled) b.title = "Combinaison pas assez testée par les instituts";
      b.onclick = () => { if (active) return; setScenario(scenarioToken(summary, key)); onChange(key); };
      wrap.append(b);
    }
    box.append(wrap);
  };
  if (derived) row("Variante", [
    { key: summary.reference, label: name(inRef), active: !cur.derived, disabled: false },
    { key: derived, label: name(swapped), active: cur.derived, disabled: !cur.reference },
  ]);
  row("Liste des candidats", lineups.map((k) => ({
    key: k, label: sc[k].reference ? "Liste la plus testée par les instituts" : sc[k].label, active: cur.derived ? sc[k].reference : k === current, disabled: cur.derived && !sc[k].reference,
  })));
  const note = document.createElement("p");
  note.className = "small muted";
  const c = summary.constants;
  note.textContent = cur.derived
    ? `Ce scénario est estimé : il reprend les sondages faits avec ${name(inRef)}, corrigés de l'écart mesuré dans ${cur.delta_polls} sondages qui ont testé les deux noms.`
    : `Ce scénario repose sur les sondages de ${cur.n_pollsters} instituts qui ont testé cette liste ces ${c.window_days} derniers jours.`;
  box.append(note);
}

// What a choice is saved as (preference, links): the reference scenarios by meaning, since their ids change when
// the computed reference line-up does; other line-ups by id, which is fixed by their candidates.
export function scenarioToken(summary, key) {
  const s = summary.scenarios[key];
  return !s.reference ? key : s.derived ? "swap" : "ref";
}

const derivedKey = (summary) => Object.keys(summary.scenarios).find((k) => summary.scenarios[k].derived);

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
    `choisissez le scénario « ${nameOf(summary, k, swapped)} » dans le menu « Scénario ».`;
}

// One-line caveat that opens on click. Far from the vote: « ces chiffres bougeront encore ». Closer: « pas un sondage ».
export function caveat(summary) {
  const notPoll = "Ces chiffres ne sont pas un sondage. Ce sont des chances calculées à partir des sondages et de leurs erreurs passées. " +
    "Un candidat à 25 chances sur 100 gagne une fois sur quatre.";
  const events = "<p>Le modèle ne prévoit pas les événements à venir, comme une décision de justice ou le retrait d'un candidat.</p>";
  if (!isEarly(summary)) return help(`<p>${notPoll}</p>${events}`, "Ces chiffres ne sont pas un sondage. En savoir plus");
  const days = daysToVote(summary);
  const mae = summary.mae_by_horizon;
  const horizons = Object.keys(mae).map(Number).sort((a, b) => a - b);
  const now = mae[horizons.filter((h) => h <= days).at(-1) ?? horizons.at(-1)];
  const lateH = horizons.filter((h) => h <= summary.constants.late_days);
  const late = lateH.reduce((t, h) => t + mae[h], 0) / lateH.length;
  const fmt = (x, d) => x.toLocaleString("fr-FR", { maximumFractionDigits: d });
  return help(`<p>${notPoll}</p><p>À ${days} jours du vote, les sondages se sont trompés en moyenne de ${fmt(now, 0)} points par candidat lors des présidentielles passées. ` +
    `Ils se précisent à mesure que la campagne avance : l'écart n'était plus que de ${fmt(late, 1)} point environ dans les deux dernières semaines. ` +
    `Suivez l'évolution ici, jour après jour.</p>` +
    `<p>Le modèle ne prévoit pas les événements à venir : une décision de justice, le retrait d'un candidat, une alliance ou une primaire.` +
    `${swapSentence(summary)}</p>`,
    `Le vote est dans ${days} jours : ces chiffres bougeront encore beaucoup, et ne tiennent pas compte des événements à venir. En savoir plus`);
}
