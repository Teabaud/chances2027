import { caveat, firstRoundOver, frDate, getScenario, inBlackout, isEarly, loadSummary, renderStatus, resolveScenario, scenarioTabs, scenarioToken } from "./common.js";
import { ABSTAIN, ACCEPTABLE, SUPPORT, UNACCEPTABLE, advise, decisiveChange, evaluate, makeData } from "./vote-logic.js";

const BLOC_SHARE = 0.02; // the group of voters « like you »: 2 % of registered voters ≈ « un million »
const SMALL_GAP = 0.01; // below 1 point out of 100, the advice says the gap with the planned vote is small
const MIN_QUALIFY_OPTION = 0.005;
const REMIND_DAYS = 8; // the reminder lands a week before the vote, well before the legal blackout (eve and day)
// Which objective comes first, asked only when the voter set both: the funnel ends on one slip, chosen by them.
const PRIO_SUPPORT = "s", PRIO_AVOID = "u";

const summary = await loadSummary();
const dataCache = {};
const state = readHash();
let scen = resolveScenario(summary, state.scen, getScenario());
let step = startStep();
let renderId = 0; // the result is computed asynchronously: only the latest render may write
let lastShown = ""; // the slip drops into the envelope when the result is reached, not when it is redrawn in place

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const groups = {};
  for (const item of (h.get("g") || "").split(",").filter(Boolean)) {
    const [id, g] = item.split(":");
    groups[id] = Number(g);
  }
  return { groups, current: h.get("a") || "", scen: h.get("s") || "", prio: h.get("p") || "" };
}

// A link with full answers opens on the result. Preferences without a planned vote (the home page entry) open on that
// question. Nothing: the first question.
function startStep() {
  if (!Object.values(state.groups).some((g) => g !== ACCEPTABLE)) return "support";
  return state.current ? "result" : "current";
}

function writeHash() {
  const g = Object.entries(state.groups).filter(([, v]) => v !== ACCEPTABLE).map(([k, v]) => `${k}:${v}`).join(",");
  const h = new URLSearchParams();
  if (g) h.set("g", g);
  if (state.current) h.set("a", state.current);
  if (state.prio) h.set("p", state.prio);
  if (g || state.current) h.set("s", scenarioToken(summary, scen));
  history.replaceState(null, "", h.toString() ? `#${h}` : location.pathname);
}

async function loadData(key) {
  if (dataCache[key]) return dataCache[key];
  const sc = summary.scenarios[key];
  const [b1, b2] = await Promise.all(["r1", "r2"].map((r) => fetch(`data/${r}_${key}.bin`, { cache: "no-cache" }).then((x) => x.arrayBuffer())));
  dataCache[key] = makeData(new Uint16Array(b1), new Uint16Array(b2), sc.candidates.length, sc.pairs.length, sc.pairs);
  return dataCache[key];
}

const sc = () => summary.scenarios[scen];
const alpha = () => [...sc().candidates].sort((a, b) => a.id.localeCompare(b.id, "fr"));
const groupOf = (id) => state.groups[id] ?? ACCEPTABLE;
const has = (g) => sc().candidates.some((c) => groupOf(c.id) === g);
const namesIn = (g) => alpha().filter((c) => groupOf(c.id) === g).map((c) => c.name).join(", ");
const nameOfIdx = (i) => (i === ABSTAIN ? "voter blanc ou vous abstenir" : sc().candidates[i].name);
const fmt = (p) => (100 * p).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };

function currentId() {
  if (state.current && (state.current === "abstain" || sc().candidates.some((c) => c.id === state.current))) return state.current;
  const fav = alpha().find((c) => groupOf(c.id) === SUPPORT);
  return fav ? fav.id : "abstain";
}

// ---------- the questions, one per screen ----------

const flow = () => ["support", "refuse", "current", ...(has(SUPPORT) && has(UNACCEPTABLE) ? ["prio"] : [])];

function go(s) {
  step = s;
  render();
  window.scrollTo(0, 0);
  document.querySelector("#tool h1")?.focus();
}
const next = () => { const f = flow(); go(f[f.indexOf(step) + 1] ?? "result"); };
const back = () => { const f = flow(); const i = step === "result" ? f.length : f.indexOf(step); go(f[Math.max(0, i - 1)]); };

// Every candidate is the same slip: first name, then surname in capitals, alphabetical, as on the real ballots.
function slipInner(name) {
  const [first, ...rest] = name.split(" ");
  return `<span class="first">${first}</span> <span class="last">${rest.join(" ")}</span>`;
}

function slipButton(html, pressed, onclick, { disabled = false, note = "" } = {}) {
  const b = el(`<button type="button" class="slip">${html}${note ? ` <span class="note">${note}</span>` : ""}</button>`);
  b.setAttribute("aria-pressed", String(pressed));
  b.disabled = disabled;
  // each tap redraws the question: keep keyboard focus on the same slip
  b.onclick = () => {
    const i = [...b.parentNode.children].indexOf(b);
    onclick();
    document.querySelectorAll("#tool .slips > *")[i]?.focus();
  };
  return b;
}

function question(title, hint) {
  const f = flow(), i = f.indexOf(step);
  const tool = document.getElementById("tool");
  tool.dataset.step = step;
  tool.innerHTML = `<p class="step-count">Question ${i + 1} sur ${f.length}</p>` +
    `<div class="progress" aria-hidden="true"><span style="width:${(100 * (i + 1)) / f.length}%"></span></div>` +
    `<h1 tabindex="-1">${title}</h1><p class="hint">${hint}</p>` +
    `<div class="slips" role="group" aria-label="${title}"></div><div class="actions step-actions"></div>`;
  return [tool.querySelector(".slips"), tool.querySelector(".step-actions")];
}

function actions(box, { label, enabled = true, hint = "" }) {
  const btn = el(`<button type="button" class="btn primary">${label}</button>`);
  btn.disabled = !enabled;
  btn.onclick = next;
  box.append(btn);
  if (step !== "support") {
    const b = el(`<button type="button" class="btn quiet">Retour</button>`);
    b.onclick = back;
    box.append(b);
  }
  if (hint) box.append(el(`<p class="step-hint">${hint}</p>`));
}

// Q1 and Q2: several candidates may go in one group. In Q2, those supported in Q1 stay visible but cannot be picked.
function pickMany(group, title, hint, skipLabel) {
  const [slips, act] = question(title, hint);
  for (const c of alpha()) {
    const taken = group === UNACCEPTABLE && groupOf(c.id) === SUPPORT;
    slips.append(slipButton(slipInner(c.name), groupOf(c.id) === group,
      () => { state.groups[c.id] = groupOf(c.id) === group ? ACCEPTABLE : group; render(); },
      { disabled: taken, note: taken ? "vous le soutenez" : "" }));
  }
  const none = !has(SUPPORT) && !has(UNACCEPTABLE);
  actions(act, {
    label: has(group) ? "Continuer" : skipLabel,
    enabled: group === SUPPORT || !none,
    hint: group === UNACCEPTABLE && none
      ? "Choisissez au moins un candidat ici, ou un candidat que vous aimeriez voir gagner à la question d'avant. Sinon, aucun bulletin ne change le résultat pour vous." : "",
  });
}

// Q3: the planned vote, prefilled with a supported candidate. Blank or abstention is the empty slip.
function pickCurrent() {
  const [slips, act] = question("Pour qui comptiez-vous voter au premier tour ?",
    "L'outil compare les autres bulletins à celui-ci. Vous pourrez très bien le garder.");
  const cur = currentId();
  const set = (id) => () => { state.current = id; render(); };
  const blank = slipButton(`<span class="last">Je ne sais pas encore, blanc ou abstention</span>`, cur === "abstain", set("abstain"));
  blank.classList.add("blank", "wide");
  slips.append(blank);
  for (const c of alpha()) slips.append(slipButton(slipInner(c.name), cur === c.id, set(c.id)));
  actions(act, { label: "Continuer" });
}

// Q4, only when both objectives are set: they can point to different slips, so the voter says which comes first.
function pickPriority() {
  const [box, act] = question("Qu'est-ce qui compte le plus pour vous ?",
    "Ces deux objectifs ne mènent pas toujours au même bulletin. Le résultat suivra celui que vous mettez en premier.");
  box.className = "choices";
  for (const [p, title, g] of [[PRIO_SUPPORT, "Qu'un candidat que je soutiens gagne", SUPPORT], [PRIO_AVOID, "Qu'aucun candidat que je refuse ne gagne", UNACCEPTABLE]]) {
    const b = el(`<button type="button" class="panel choice"><strong>${title}</strong><span>${namesIn(g)}</span></button>`);
    b.setAttribute("aria-pressed", String(state.prio === p));
    b.onclick = () => { state.prio = p; go("result"); };
    box.append(b);
  }
  const b = el(`<button type="button" class="btn quiet">Retour</button>`);
  b.onclick = back;
  act.append(b);
}

// ---------- the result ----------

const pct = (p, other) => {
  // whole numbers, unless rounding would make the two values look identical
  const d = Math.round(100 * p) === Math.round(100 * other) ? 1 : 0;
  return (100 * p).toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });
};

// Both displayed metrics go up when things improve: « éviter » is 1 − P(a refused candidate wins).
const avoid = (m) => ({ p: 1 - m.p, diff: -m.diff, se: m.se });
const within = (m) => Math.abs(m.diff) <= 2 * m.se; // inside the simulation noise: shown as « ne change pas »

const LIKE_YOU = "Si les électeurs qui pensent comme vous (environ un million)";
const GOAL = { u: "Qu'aucun candidat que vous refusez ne gagne", s: "Qu'un candidat que vous soutenez gagne" };

// One line per objective: what it is, today → with this slip, and the direction in words (never colour alone).
function numbers(row, base, hasSupport, hasUnacc, compact = false) {
  const line = (label, m, b) => {
    if (row === base) return `<li><span class="what">${label}</span><span class="fig">${Math.round(100 * b.p)} <small>sur 100</small></span></li>`;
    const word = within(m) ? "ne change pas" : m.diff > 0 ? "▲ augmente" : "▼ baisse";
    const cls = within(m) ? "same" : m.diff > 0 ? "good" : "bad";
    return `<li><span class="what">${label}<span class="dir ${cls}">${word}</span></span>` +
      `<span class="fig">${pct(b.p, m.p)} → <span class="${cls}">${pct(m.p, b.p)}</span> <small>sur 100</small></span></li>`;
  };
  const items = [];
  if (hasUnacc) items.push(line(GOAL.u, avoid(row.unacc), avoid(base.unacc)));
  if (hasSupport) items.push(line(GOAL.s, row.support, base.support));
  return `<ul class="numbers${compact ? " compact" : ""}">${items.join("")}</ul>`;
}

// « 23 → 31 ▲ » in bold green, « 23 → 20 ▼ » in bold red, plain if the change is within the noise.
const cell = (m, b) => {
  const text = `${pct(b.p, m.p)} → ${pct(m.p, b.p)}`;
  if (within(m)) return text;
  return `<strong class="${m.diff > 0 ? "good" : "bad"}">${text} ${m.diff > 0 ? "▲" : "▼"}</strong>`;
};

function table(res, current, hasSupport, hasUnacc) {
  const base = res.find((r) => r.option === current);
  const sorted = [...res].sort((a, b) => (hasUnacc ? a.unacc.p - b.unacc.p : b.support.p - a.support.p));
  const head = `<tr><th>Bulletin</th>${hasUnacc ? "<th class='num'>Aucun candidat refusé ne gagne</th>" : ""}${hasSupport ? "<th class='num'>Un candidat que vous soutenez gagne</th>" : ""}</tr>`;
  const body = sorted.map((r) => `<tr${r.option === current ? " class='better'" : ""}><td>${r.option === ABSTAIN ? "blanc / abstention" : sc().candidates[r.option].name}${r.option === current ? " (votre choix actuel)" : ""}</td>` +
    (hasUnacc ? `<td class="num">${r.option === current ? Math.round(100 * (1 - base.unacc.p)) : cell(avoid(r.unacc), avoid(base.unacc))}</td>` : "") +
    (hasSupport ? `<td class="num">${r.option === current ? Math.round(100 * base.support.p) : cell(r.support, base.support)}</td>` : "") + `</tr>`).join("");
  return `<details class="help"><summary>Voir toutes les options</summary><p class="small muted">Chances sur 100, aujourd'hui → si les électeurs qui pensent comme vous (environ un million) faisaient ce choix. ` +
    `▲ en vert : les chances augmentent. ▼ en rouge : elles baissent.</p>` +
    `<div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div></details>`;
}

// Shares the bare tool, never the visitor's answers: each person states their own preferences.
async function share(e) {
  const url = new URL("vote.html", location.href).href;
  const text = "Présidentielle 2027 : au premier tour, quel bulletin sert le mieux vos choix ? Le test compare chaque vote d'après les sondages.";
  try {
    if (navigator.share) return await navigator.share({ title: document.title, text, url });
    await navigator.clipboard.writeText(`${text} ${url}`);
    e.target.textContent = "Lien copié";
  } catch { /* share sheet closed: nothing to do */ }
}

// A calendar file made on the device (no network): an all-day event a week before the first round, pointing to the
// bare tool, since the polls, and so the advice, will have moved by then.
const remindDate = () => new Date(Date.parse(summary.r1_date + "T00:00:00Z") - REMIND_DAYS * 864e5);
const icsDate = (d) => d.toISOString().slice(0, 10).replaceAll("-", "");
const icsText = (s) => s.replace(/[\\;,]/g, (c) => `\\${c}`);

function reminder() {
  const day = remindDate();
  const url = new URL("vote.html", location.href).href;
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//chances2027//rappel//FR", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    `UID:rappel-premier-tour-${summary.r1_date}@chances2027`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${icsDate(day)}`, `DTEND;VALUE=DATE:${icsDate(new Date(+day + 864e5))}`,
    `SUMMARY:${icsText("Présidentielle : refaire le test avant le premier tour")}`,
    `DESCRIPTION:${icsText(`Le premier tour a lieu le ${frDate(summary.r1_date)}. Les sondages auront bougé : refaites le test. ${url}`)}`,
    `URL:${url}`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
  const a = el(`<a download="presidentielle-2027-rappel.ics"></a>`);
  a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function renderResult() {
  const tool = document.getElementById("tool");
  const id = ++renderId;
  if (inBlackout(summary)) {
    tool.innerHTML = `<p class="box warn">L'outil est suspendu la veille et le jour du vote, comme le prévoit la loi n° 77-808. Il ne rouvrira pas : il sert seulement au premier tour.</p>`;
    return;
  }
  const hasSupport = has(SUPPORT), hasUnacc = has(UNACCEPTABLE), both = hasSupport && hasUnacc;
  if (!hasSupport && !hasUnacc) return go("support");
  if (both && !state.prio) return go("prio");
  state.current = currentId(); // written in the link, so a saved link reopens on this same result
  writeHash();
  tool.innerHTML = `<p class="muted">Calcul en cours…</p>`;
  const data = await loadData(scen);
  if (id !== renderId) return;

  const ids = sc().candidates.map((c) => c.id);
  const groups = ids.map(groupOf);
  const current = state.current === "abstain" ? ABSTAIN : ids.indexOf(state.current);
  // never propose a vote for a candidate the user refuses (unless it is their current choice)
  // supported candidates are always options, however small; others only if they reach R2 sometimes
  const eligible = (c, i) => i === current || groups[i] === SUPPORT || (c.p_qualify >= MIN_QUALIFY_OPTION && groups[i] !== UNACCEPTABLE);
  const options = [...sc().candidates.map((c, i) => (eligible(c, i) ? i : null)).filter((i) => i !== null), ABSTAIN];
  if (!options.includes(current)) options.push(current);
  const delta = BLOC_SHARE / summary.electorate.expressed_r1; // the group as a fraction of R1 expressed votes
  const res = evaluate(data, groups, current, delta, options);
  const remindable = Date.now() < +remindDate();
  const actionsHtml = `<div class="actions">` +
    `<button type="button" class="btn" data-act="share">Proposer le test à un proche</button>` +
    (remindable ? `<button type="button" class="btn" data-act="remind">Me le rappeler avant le vote</button>` : "") +
    `<button type="button" class="btn quiet" data-go="support">Modifier mes réponses</button></div>`;

  if (groups.every((g) => g === groups[0])) {
    tool.innerHTML = `<h1 tabindex="-1">Aucun bulletin ne change le résultat pour vous</h1>` +
      `<p>Vous avez mis tous les candidats dans le même groupe.</p>${actionsHtml}`;
    return wire(tool);
  }

  const v = advise(res, current, hasSupport, hasUnacc, groups);
  const firstGoal = hasUnacc && (!hasSupport || state.prio === PRIO_AVOID) ? PRIO_AVOID : PRIO_SUPPORT;
  const pick = (goal) => (goal === PRIO_AVOID ? v.forAvoid : v.forSupport);
  const o = pick(firstGoal);
  const row = (x) => res.find((r) => r.option === x);
  const base = row(current);
  // gap with the planned vote on the objective put first, for the wording only
  const gap = firstGoal === PRIO_AVOID ? base.unacc.p - row(o).unacc.p : row(o).support.p - base.support.p;
  const small = o !== current && gap < SMALL_GAP;
  const name = (x) => (x === ABSTAIN ? "le vote blanc ou l'abstention" : nameOfIdx(x));

  const motion = lastShown === "result" ? "dropped" : "dropping";
  lastShown = "result";
  let head, note = "", slip = `<div class="slip ${o === ABSTAIN ? "blank " : ""}${motion}">${o === ABSTAIN ? "" : slipInner(nameOfIdx(o))}</div>`;
  if (o === current && current === ABSTAIN) {
    head = "Aucun bulletin ne change nettement vos chances";
    note = "Selon vos réponses, aucun vote ne fait mieux, de façon mesurable, que voter blanc ou vous abstenir.";
    slip = "";
  } else if (o === current) {
    head = `Gardez votre bulletin : ${nameOfIdx(o)}`;
    note = "Aucun autre bulletin ne fait mieux de façon mesurable.";
  } else if (small) {
    head = "Votre choix change peu de chose";
    note = `${o === ABSTAIN ? "Voter blanc" : `Voter pour ${nameOfIdx(o)}`} ferait à peine mieux que votre choix actuel.`;
  } else {
    head = o === ABSTAIN ? "Votez blanc ou abstenez-vous" : `Le bulletin qui sert le mieux vos choix : ${nameOfIdx(o)}`;
  }
  const ch = o !== current && decisiveChange(data, current, o, delta);
  const why = ch ? `<details class="help"><summary>Pourquoi ?</summary><div><p>${LIKE_YOU} faisaient ce choix, le second tour changerait dans ` +
    `${fmt(ch.share)} simulations sur 100. Le plus souvent, ${nameOfIdx(ch.entered)} y accéderait à la place de ${nameOfIdx(ch.left)}.</p></div></details>` : "";

  // The other objective, in one quiet line: the same slip, or the one it would give, with its numbers.
  let other = "";
  if (both) {
    const otherGoal = firstGoal === PRIO_AVOID ? PRIO_SUPPORT : PRIO_AVOID, o2 = pick(otherGoal);
    other = `<div class="other"><p>Votre priorité : ${GOAL[firstGoal].toLowerCase()}. ` +
      (o2 === o ? `Ce bulletin sert aussi votre autre objectif.</p>`
        : `Si l'autre objectif comptait plus pour vous, ${GOAL[otherGoal].toLowerCase()}, le bulletin serait : <strong>${name(o2)}</strong>${o2 === current ? ", votre choix actuel" : ""}.</p>` +
          numbers(row(o2), base, hasSupport, hasUnacc, true)) +
      `<button type="button" class="btn quiet" data-go="prio">Changer ma priorité</button></div>`;
  }

  const now = isEarly(summary) ? "D'après les sondages d'aujourd'hui, qui bougeront encore." : "D'après les sondages d'aujourd'hui.";
  tool.dataset.step = "result";
  tool.innerHTML = `<div class="reveal">${slip ? `<div class="envelope-scene" aria-hidden="true">${slip}<div class="envelope"></div></div>` : ""}` +
    `<h1 tabindex="-1">${head}</h1>${note ? `<p class="note">${note}</p>` : ""}<p class="small muted">${now}</p></div>` +
    `<p class="lede">${o === current ? "Aujourd'hui :" : `${LIKE_YOU} faisaient ce choix :`}</p>` +
    numbers(row(o), base, hasSupport, hasUnacc) + why + other + table(res, current, hasSupport, hasUnacc) + actionsHtml;
  wire(tool);
}

function wire(tool) {
  for (const b of tool.querySelectorAll("[data-go]")) b.onclick = () => go(b.dataset.go);
  tool.querySelector("[data-act=share]")?.addEventListener("click", share);
  tool.querySelector("[data-act=remind]")?.addEventListener("click", reminder);
}

function render() {
  if (step !== "result") lastShown = step;
  writeHash();
  renderStatus(summary);
  document.getElementById("notes").hidden = step !== "result";
  if (step === "support") return pickMany(SUPPORT, "Qui aimeriez-vous voir gagner ?",
    "Un ou plusieurs candidats. Aucun ne vous convient ? Passez à la suite.", "Personne en particulier");
  if (step === "refuse") return pickMany(UNACCEPTABLE, "Qui ne voudriez-vous surtout pas voir gagner ?",
    "Un ou plusieurs candidats, ou aucun.", "Aucun en particulier");
  if (step === "current") return pickCurrent();
  if (step === "prio") return pickPriority();
  document.getElementById("caveat").innerHTML = caveat(summary);
  scenarioTabs(document.getElementById("scenarios"), summary, scen, (s) => { scen = s; render(); });
  renderResult();
}

if (firstRoundOver(summary)) {
  renderStatus(summary);
  document.getElementById("tool").innerHTML = `<p class="box">Le premier tour est passé. Cet outil comparait les votes possibles ` +
    `au premier tour ; il n'a plus d'objet pour le second. <a href="index.html">Retour à l'accueil</a>.</p>`;
} else {
  render();
  // a link opened in a tab already on this page changes only the hash (our own writes use replaceState: no event)
  addEventListener("hashchange", () => {
    Object.assign(state, readHash());
    scen = resolveScenario(summary, state.scen, scen);
    go(startStep());
  });
}
