import { caveat, elide, firstRoundOver, frDate, getScenario, inBlackout, isEarly, loadSummary, renderStatus, resolveScenario, scenarioTabs, scenarioToken } from "./common.js";
import { ABSTAIN, ACCEPTABLE, SUPPORT, UNACCEPTABLE, advise, decisiveChange, evaluate, makeData } from "./vote-logic.js";

// « Trouver mon vote »: two questions (the planned vote, the refused candidates), then one answer.
const BLOC_SHARE = 0.02; // the group of voters « like you »: 2 % of registered voters ≈ « un million »
const SMALL_GAP = 0.01; // expected value gained below this: the answer says the change is small
const MIN_QUALIFY_OPTION = 0.005;
const REMIND_DAYS = 8; // the reminder lands a week before the vote, well before the legal blackout (eve and day)
const STEPS = ["current", "refuse"];

const summary = await loadSummary();
const dataCache = {};
const state = readHash();
let scen = resolveScenario(summary, state.scen, getScenario());
let step = startStep();
let renderId = 0; // the result is computed asynchronously: only the latest render may write
let answer = null; // what the result screen shows, for the share buttons

// Link format (kept from earlier versions, so saved links still open): g = id:group pairs, a = planned vote, s = scenario.
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const groups = {};
  for (const item of (h.get("g") || "").split(",").filter(Boolean)) {
    const [id, g] = item.split(":");
    groups[id] = Number(g);
  }
  return { groups, current: h.get("a") || "", scen: h.get("s") || "" };
}

// A link with a planned vote opens on the result; anything else starts at the first question.
function startStep() { return state.current ? "result" : "current"; }

function writeHash() {
  const g = Object.entries(state.groups).filter(([, v]) => v !== ACCEPTABLE).map(([k, v]) => `${k}:${v}`).join(",");
  const h = new URLSearchParams();
  if (g) h.set("g", g);
  if (state.current) h.set("a", state.current);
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
const nameOfIdx = (i) => sc().candidates[i].name;
const fmt = (p) => (100 * p).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
const isCandidate = (id) => sc().candidates.some((c) => c.id === id);
const plannedId = () => (state.current === "abstain" || isCandidate(state.current) ? state.current : "");
// « A », « A et B », then « les candidats que vous refusez »
const listNames = (names) => (names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} et ${names[1]}` : "les candidats que vous refusez");
const refusedNames = () => listNames(alpha().filter((c) => groupOf(c.id) === UNACCEPTABLE).map((c) => c.name));

// ---------- the two questions ----------

function go(s) {
  step = s;
  render();
  window.scrollTo(0, 0);
  document.querySelector("#tool h1")?.focus();
}

// Every candidate is the same slip: first name, then surname in capitals, alphabetical, as on the real ballots.
// The space between the spans keeps « Raphaël Glucksmann » one name for screen readers.
function slipInner(name) {
  const [first, ...rest] = name.split(" ");
  return `<span class="first">${first}</span> <span class="last">${rest.join(" ")}</span>`;
}

function slipButton(html, pressed, onclick, { disabled = false, note = "" } = {}) {
  const b = el(`<button type="button" class="slip">${html}${note ? ` <span class="note">${note}</span>` : ""}</button>`);
  b.setAttribute("aria-pressed", String(pressed));
  b.disabled = disabled;
  b.onclick = () => {
    const i = [...b.parentNode.children].indexOf(b);
    onclick();
    document.querySelectorAll("#tool .slips > *")[i]?.focus(); // a redraw keeps keyboard focus on the same slip
  };
  return b;
}

function question(title, hint) {
  const i = STEPS.indexOf(step);
  const tool = document.getElementById("tool");
  tool.dataset.step = step;
  tool.innerHTML = `<p class="step-count">Question ${i + 1} sur ${STEPS.length}</p>` +
    `<div class="progress" aria-hidden="true"><span style="width:${(100 * (i + 1)) / STEPS.length}%"></span></div>` +
    `<h1 tabindex="-1">${title}</h1><p class="hint">${hint}</p>` +
    `<div class="slips" role="group" aria-label="${title}"></div><div class="actions step-actions"></div>`;
  return [tool.querySelector(".slips"), tool.querySelector(".step-actions")];
}

// Q1: one tap answers and moves on. The planned vote is the candidate the voter wants to win (value 2).
function pickCurrent() {
  const [slips] = question("Pour qui comptez-vous voter au premier tour ?", "Touchez un nom. Vous pourrez changer d'avis ensuite.");
  const cur = plannedId();
  const choose = (id) => () => {
    for (const [k, g] of Object.entries(state.groups)) if (g === SUPPORT) delete state.groups[k];
    if (id !== "abstain") state.groups[id] = SUPPORT;
    state.current = id;
    go("refuse");
  };
  for (const c of alpha()) slips.append(slipButton(slipInner(c.name), cur === c.id, choose(c.id)));
  const blank = slipButton(`<span class="last">Je ne sais pas encore, blanc ou abstention</span>`, cur === "abstain", choose("abstain"));
  blank.classList.add("blank", "wide");
  slips.append(blank);
}

// Q2: several candidates, or none. The planned vote stays visible but cannot be refused.
function pickRefused() {
  const [slips, act] = question("Qui ne voulez-vous surtout pas voir élu ?",
    "Un ou plusieurs candidats, ou aucun. Les autres comptent comme acceptables : le conseil pourra être l'un d'eux.");
  for (const c of alpha()) {
    const mine = c.id === plannedId();
    slips.append(slipButton(slipInner(c.name), groupOf(c.id) === UNACCEPTABLE,
      () => { state.groups[c.id] = groupOf(c.id) === UNACCEPTABLE ? ACCEPTABLE : UNACCEPTABLE; render(); },
      { disabled: mine, note: mine ? "votre vote" : "" }));
  }
  const any = alpha().some((c) => groupOf(c.id) === UNACCEPTABLE);
  const btn = el(`<button type="button" class="btn primary">${any ? "Voir mon résultat" : "Personne en particulier"}</button>`);
  btn.onclick = () => go("result");
  const back = el(`<button type="button" class="btn quiet">Retour</button>`);
  back.onclick = () => go("current");
  act.append(btn, back);
}

// ---------- the result ----------

const pct = (p, other) => {
  // whole numbers, unless rounding would make the two values look identical
  const d = Math.round(100 * p) === Math.round(100 * other) ? 1 : 0;
  return (100 * p).toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });
};
const avoid = (m) => ({ p: 1 - m.p, diff: -m.diff, se: m.se }); // « éviter » goes up when things improve
const within = (m) => Math.abs(m.diff) <= 2 * m.se; // inside the simulation noise: « ne change pas »

// The detail: each effect on its own line, today → with this vote, the direction in words (never colour alone).
function numbers(row, base, planned, hasRefused) {
  const line = (label, m, b) => {
    if (row === base) return `<li><span class="what">${label}</span><span class="fig">${Math.round(100 * b.p)} <small>sur 100</small></span></li>`;
    const word = within(m) ? "ne change pas" : m.diff > 0 ? "▲ augmente" : "▼ baisse";
    const cls = within(m) ? "same" : m.diff > 0 ? "good" : "bad";
    return `<li><span class="what">${label}<span class="dir ${cls}">${word}</span></span>` +
      `<span class="fig">${pct(b.p, m.p)} → <span class="${cls}">${pct(m.p, b.p)}</span> <small>sur 100</small></span></li>`;
  };
  const items = [];
  if (hasRefused) items.push(line(`Chances d'éviter ${refusedNames()}`, avoid(row.unacc), avoid(base.unacc)));
  if (planned !== null) items.push(line(`Chances ${elide("que", nameOfIdx(planned))} gagne`, row.support, base.support));
  return `<ul class="numbers">${items.join("")}</ul>`;
}

// The one sentence under the answer: the effects that are real (outside the noise), refused candidates first.
function sentence(row, base, planned, hasRefused) {
  const parts = [];
  const u = avoid(row.unacc), ub = avoid(base.unacc);
  if (hasRefused && !within(u)) parts.push(`vos chances d'éviter ${refusedNames()} passeraient de ${pct(ub.p, u.p)} à ${pct(u.p, ub.p)} sur 100`);
  if (planned !== null && !within(row.support)) {
    const fig = `de ${pct(base.support.p, row.support.p)} à ${pct(row.support.p, base.support.p)}`;
    parts.push(parts.length ? `et celles de voir ${nameOfIdx(planned)} gagner, ${fig}` : `les chances de voir ${nameOfIdx(planned)} gagner passeraient ${fig} sur 100`);
  }
  return parts.length ? `Si les électeurs qui pensent comme vous votaient ainsi, ${parts.join(" ")}.` : "";
}

const cell = (m, b) => {
  const text = `${pct(b.p, m.p)} → ${pct(m.p, b.p)}`;
  if (within(m)) return text;
  return `<strong class="${m.diff > 0 ? "good" : "bad"}">${text} ${m.diff > 0 ? "▲" : "▼"}</strong>`;
};

function table(res, current, planned, hasRefused) {
  const base = res.find((r) => r.option === current);
  const sorted = [...res].sort((a, b) => b.score.p - a.score.p);
  const head = `<tr><th>Vote</th>${hasRefused ? "<th class='num'>Éviter les candidats refusés</th>" : ""}${planned !== null ? `<th class='num'>${nameOfIdx(planned)} gagne</th>` : ""}</tr>`;
  const body = sorted.map((r) => `<tr${r.option === current ? " class='better'" : ""}><td>${r.option === ABSTAIN ? "blanc / abstention" : nameOfIdx(r.option)}${r.option === current ? " (votre choix actuel)" : ""}</td>` +
    (hasRefused ? `<td class="num">${r.option === current ? Math.round(100 * (1 - base.unacc.p)) : cell(avoid(r.unacc), avoid(base.unacc))}</td>` : "") +
    (planned !== null ? `<td class="num">${r.option === current ? Math.round(100 * base.support.p) : cell(r.support, base.support)}</td>` : "") + `</tr>`).join("");
  return `<details class="help"><summary>Comparer tous les votes</summary><p class="small muted">Chances sur 100, aujourd'hui → si les électeurs qui pensent comme vous faisaient ce choix. ` +
    `Du meilleur au moins bon pour vous.</p><div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div></details>`;
}

// ---------- sharing and the reminder ----------

const toolUrl = () => new URL("vote.html", location.href).href; // the bare tool: the answers never leave the device

// The visitor's own words, from their answers; naming the refused candidates is their choice (off by default).
function resultText(withRefused) {
  const { o, current, kept } = answer;
  const before = current === ABSTAIN ? "Je ne savais pas pour qui voter" : `Je comptais voter ${nameOfIdx(current)}`;
  const aim = withRefused && answer.hasRefused ? ` pour éviter ${refusedNames()}` : "";
  const what = o === ABSTAIN ? "voter blanc" : nameOfIdx(o);
  const mid = kept ? `D'après les sondages, c'est déjà le vote qui sert le mieux mes choix${aim}.` : `D'après les sondages, le vote qui sert le mieux mes choix${aim} : ${what}.`;
  return `${before}. ${mid} Et vous ?`;
}

// A picture of the slip for messaging apps, drawn on the device. ponytail: canvas text, no wrapping beyond two lines.
async function resultImage() {
  await document.fonts.load('700 40px "Atkinson Next"');
  const c = document.createElement("canvas");
  c.width = 1080; c.height = 1080;
  const g = c.getContext("2d"); // the light palette whatever the screen's theme: it is a picture of paper
  g.fillStyle = "#e4e8ec"; g.fillRect(0, 0, 1080, 1080);
  g.fillStyle = "#1c1f24"; g.font = '700 52px "Atkinson Next"'; g.textBaseline = "top";
  g.fillText("Présidentielle 2027", 90, 90);
  g.font = '400 38px "Atkinson Next"'; g.fillStyle = "#4a515b";
  g.fillText("Le vote qui sert le mieux mes choix", 90, 160);
  // the slip, 148 × 105
  const w = 740, h = 525, x = 170, y = 270;
  g.fillStyle = "rgba(20,30,40,.18)"; g.fillRect(x, y + 6, w, h);
  g.fillStyle = "#ffffff"; g.fillRect(x, y, w, h);
  g.textAlign = "center"; g.fillStyle = "#555c66"; g.font = '400 44px "Atkinson Next"';
  const { o } = answer;
  if (o === ABSTAIN) { g.fillText("Vote blanc", 540, y + h / 2 - 22); } else {
    const [first, ...rest] = nameOfIdx(o).split(" ");
    g.fillText(first, 540, y + h / 2 - 70);
    g.fillStyle = "#1c1f24"; g.font = '700 76px "Atkinson Next"';
    g.fillText(rest.join(" ").toUpperCase(), 540, y + h / 2 - 10);
  }
  g.textAlign = "left"; g.fillStyle = "#1c1f24"; g.font = '400 34px "Atkinson Next"';
  g.fillText("D'après les sondages. Et vous ? Faites le test :", 90, 880);
  g.font = '700 34px "Atkinson Next"';
  g.fillText(toolUrl().replace(/^https?:\/\//, ""), 90, 930);
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}

async function shareResult(e) {
  const text = resultText(document.getElementById("say-refused")?.checked);
  const url = toolUrl();
  try {
    if (navigator.share) {
      const blob = await resultImage().catch(() => null);
      const file = blob && new File([blob], "mon-vote-2027.png", { type: "image/png" });
      const withFile = file && navigator.canShare?.({ files: [file] });
      return await navigator.share(withFile ? { text: `${text} ${url}`, files: [file] } : { text, url });
    }
    await navigator.clipboard.writeText(`${text} ${url}`);
    e.target.textContent = "Message copié";
  } catch { /* share sheet closed: nothing to do */ }
}

async function shareTool(e) {
  const text = "Présidentielle 2027 : au premier tour, quel vote sert le mieux vos choix ? Deux questions, une minute.";
  try {
    if (navigator.share) return await navigator.share({ text, url: toolUrl() });
    await navigator.clipboard.writeText(`${text} ${toolUrl()}`);
    e.target.textContent = "Lien copié";
  } catch { /* share sheet closed */ }
}

// A calendar file made on the device (no network): an all-day event a week before the first round.
const remindDate = () => new Date(Date.parse(summary.r1_date + "T00:00:00Z") - REMIND_DAYS * 864e5);
const icsDate = (d) => d.toISOString().slice(0, 10).replaceAll("-", "");
const icsText = (s) => s.replace(/[\\;,]/g, (c) => `\\${c}`);

function reminder() {
  const day = remindDate();
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//chances2027//rappel//FR", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    `UID:rappel-premier-tour-${summary.r1_date}@chances2027`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${icsDate(day)}`, `DTEND;VALUE=DATE:${icsDate(new Date(+day + 864e5))}`,
    `SUMMARY:${icsText("Présidentielle : refaire le test avant le premier tour")}`,
    `DESCRIPTION:${icsText(`Le premier tour a lieu le ${frDate(summary.r1_date)}. Les sondages auront bougé : refaites le test. ${toolUrl()}`)}`,
    `URL:${toolUrl()}`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
  const a = el(`<a download="presidentielle-2027-rappel.ics"></a>`);
  a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function renderResult() {
  const tool = document.getElementById("tool");
  const detail = document.getElementById("detail");
  const id = ++renderId;
  if (inBlackout(summary)) {
    tool.innerHTML = `<p class="box warn">L'outil est suspendu la veille et le jour du vote, comme le prévoit la loi n° 77-808. Il ne rouvrira pas : il sert seulement au premier tour.</p>`;
    return;
  }
  if (!plannedId()) return go("current");
  writeHash();
  tool.innerHTML = `<p class="muted step-count">Calcul en cours…</p>`;
  const data = await loadData(scen);
  if (id !== renderId) return;

  const ids = sc().candidates.map((c) => c.id);
  const groups = ids.map(groupOf);
  const current = state.current === "abstain" ? ABSTAIN : ids.indexOf(state.current);
  const planned = current !== ABSTAIN && groups[current] === SUPPORT ? current : null;
  const hasRefused = groups.includes(UNACCEPTABLE);
  const again = `<button type="button" class="btn quiet" data-go="current">Modifier mes réponses</button>`;
  const toolShare = `<button type="button" class="btn" data-act="tool">Envoyer le test à un proche</button>`;

  if (groups.every((g) => g === groups[0]) || (planned === null && !hasRefused)) {
    tool.dataset.step = "result";
    tool.innerHTML = `<div class="reveal"><h1 tabindex="-1">Aucun vote ne change le résultat pour vous</h1>` +
      `<p class="note">Vous n'avez ni candidat ni candidat refusé : tous les résultats se valent pour vous. Indiquez qui vous refusez pour voir l'effet de votre vote.</p></div>` +
      `<div class="actions center"><button type="button" class="btn primary" data-go="refuse">Indiquer qui je refuse</button>${again}</div>`;
    detail.hidden = true;
    return wire(tool);
  }

  // never propose a refused candidate; the planned vote and supported candidates are always options, others only if
  // they reach the second round sometimes
  const eligible = (c, i) => i === current || groups[i] === SUPPORT || (c.p_qualify >= MIN_QUALIFY_OPTION && groups[i] !== UNACCEPTABLE);
  const options = [...sc().candidates.map((c, i) => (eligible(c, i) ? i : null)).filter((i) => i !== null), ABSTAIN];
  if (!options.includes(current)) options.push(current);
  const delta = BLOC_SHARE / summary.electorate.expressed_r1; // the group as a fraction of R1 expressed votes
  const res = evaluate(data, groups, current, delta, options);
  const o = advise(res, current, groups);
  const row = (x) => res.find((r) => r.option === x);
  const base = row(current);
  const kept = o === current;
  const small = !kept && row(o).score.diff < SMALL_GAP;
  answer = { o, current, kept, hasRefused };

  let head, note = "";
  if (kept && current === ABSTAIN) {
    head = "Aucun vote ne change nettement le résultat";
    note = "D'après les sondages, aucun vote ne fait mieux, de façon mesurable, que voter blanc ou vous abstenir.";
  } else if (kept) {
    head = "Gardez votre vote";
    note = "Aucun autre vote ne fait mieux pour vous de façon mesurable.";
  } else if (small) {
    head = o === ABSTAIN ? "Voter blanc ferait à peine mieux" : `Voter ${nameOfIdx(o)} ferait à peine mieux`;
    note = "L'écart avec votre choix actuel est faible : à vous de voir.";
  } else {
    head = o === ABSTAIN ? "Le vote qui sert le mieux vos choix : blanc" : "Le vote qui sert le mieux vos choix";
    note = sentence(row(o), base, planned, hasRefused);
  }
  const showSlip = !(kept && current === ABSTAIN);
  const slip = showSlip ? `<div class="slip result-slip${o === ABSTAIN ? " blank" : ""}">${o === ABSTAIN ? `<span class="last">Vote blanc</span>` : slipInner(nameOfIdx(o))}</div>` : "";
  const early = isEarly(summary) ? " Ils bougeront encore d'ici le vote." : "";
  // a switch says what it replaces, so the slip never reads as a confirmation of the planned vote
  const instead = kept ? "" : `<p class="instead">plutôt ${current === ABSTAIN ? "que blanc ou abstention" : elide("que", nameOfIdx(current))}</p>`;
  // the advice may land on a candidate the voter only left unrefused: say so, and let them refuse him in one tap
  const assumed = !kept && o !== ABSTAIN && groups[o] === ACCEPTABLE;
  const assume = assumed ? `<p class="assume small">Ce conseil suppose ${elide("que", nameOfIdx(o))} vous convient. ` +
    `<button type="button" class="btn quiet" data-act="refuse-advised">Je ne veux pas ${elide("de", nameOfIdx(o))}</button></p>` : "";

  tool.dataset.step = "result";
  tool.innerHTML = `<div class="reveal"><h1 tabindex="-1">${head}</h1>${slip}${instead}` +
    (note ? `<p class="note">${note}</p>` : "") + assume + `<p class="small muted">D'après les sondages du ${frDate(summary.asof)}.${early}</p></div>` +
    `<div class="share panel"><button type="button" class="btn primary" data-act="result">Partager mon résultat</button>` +
    (hasRefused ? `<label class="small"><input type="checkbox" id="say-refused"> Dire aussi qui je refuse</label>` : "") +
    `<div class="actions">${toolShare}${again}</div></div>`;

  const ch = !kept && decisiveChange(data, current, o, delta);
  const why = ch ? `<p>Pourquoi : si les électeurs qui pensent comme vous faisaient ce choix, le second tour changerait dans ` +
    `${fmt(ch.share)} simulations sur 100. Le plus souvent, ${nameOfIdx(ch.entered)} y accéderait à la place ${elide("de", nameOfIdx(ch.left))}.</p>` : "";
  const remindable = Date.now() < +remindDate();
  document.getElementById("detail-body").innerHTML =
    `<p class="lede">${kept ? "Aujourd'hui :" : `Si les électeurs qui pensent comme vous votaient ${o === ABSTAIN ? "blanc" : nameOfIdx(o)} :`}</p>` +
    numbers(row(o), base, planned, hasRefused) + why + table(res, current, planned, hasRefused) +
    (remindable ? `<p><button type="button" class="btn" data-act="remind">Me rappeler de refaire le test avant le vote</button></p>` : "");
  detail.hidden = false;
  wire(tool);
  tool.querySelector("[data-act=refuse-advised]")?.addEventListener("click", () => { state.groups[ids[o]] = UNACCEPTABLE; render(); });
  wire(document.getElementById("detail-body"));
}

function wire(box) {
  for (const b of box.querySelectorAll("[data-go]")) b.onclick = () => go(b.dataset.go);
  box.querySelector("[data-act=result]")?.addEventListener("click", shareResult);
  box.querySelector("[data-act=tool]")?.addEventListener("click", shareTool);
  box.querySelector("[data-act=remind]")?.addEventListener("click", reminder);
}

function render() {
  writeHash();
  renderStatus(summary);
  if (step !== "result") document.getElementById("detail").hidden = true;
  if (step === "current") return pickCurrent();
  if (step === "refuse") return pickRefused();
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
