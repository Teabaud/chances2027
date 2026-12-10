import { caveat, elide, firstRoundOver, frDate, getScenario, inBlackout, isEarly, loadSummary, renderStatus, resolveScenario, scenarioTabs } from "./common.js";
import { ABSTAIN, ACCEPTABLE, SUPPORT, UNACCEPTABLE, advise, decisiveChange, evaluate, makeData } from "./vote-logic.js";

// « Trouver mon vote »: two questions (the planned vote, the refused candidates), then one answer.
const BLOC_SHARE = 0.02; // the group of voters « like you »: 2 % of registered voters ≈ « un million »
const SMALL_GAP = 0.01; // expected value gained below this: the answer says the change is small
const MIN_QUALIFY_OPTION = 0.005;
const REMIND_DAYS = 8; // the reminder lands a week before the vote, well before the legal blackout (eve and day)
const STEPS = ["current", "refuse"];

const summary = await loadSummary();
const dataCache = {};
// The answers live in this tab's history, one entry per step: the back button walks back through the questions, a
// reload keeps them, and the address never carries them, so a copied or shared link is always the bare tool.
// (Older versions kept them in the #hash: such links now open on the first question.)
const saved = history.state ?? {};
const state = { groups: { ...saved.groups }, current: saved.current ?? "" };
let step = saved.step ?? "current";
let from = saved.from ?? null; // the step this history entry was reached from
let scen = resolveScenario(summary, getScenario());
let renderId = 0; // the result is computed asynchronously: only the latest render may write
let answer = null; // what the result screen shows, for the share buttons

const snapshot = () => ({ groups: { ...state.groups }, current: state.current, step, from });
const save = () => history.replaceState(snapshot(), "", location.pathname);

// Cached as a promise, so the download started while the questions are on screen is the one the result waits for.
function loadData(key) {
  const sc = summary.scenarios[key];
  dataCache[key] ??= Promise.all(["r1", "r2"].map((r) => fetch(`data/${r}_${key}.bin`, { cache: "no-cache" }).then((x) => x.arrayBuffer())))
    .then(([b1, b2]) => makeData(new Uint16Array(b1), new Uint16Array(b2), sc.candidates.length, sc.pairs.length, sc.pairs));
  dataCache[key].catch(() => delete dataCache[key]); // a failed download is retried on the next render
  return dataCache[key];
}

const sc = () => summary.scenarios[scen];
const alpha = () => [...sc().candidates].sort((a, b) => a.id.localeCompare(b.id, "fr"));
// The variant scenario swaps two names: an answer about one carries over to the other, so changing scenario never
// silently drops a refusal or the planned vote.
const SWAP = Object.values(summary.scenarios).find((x) => x.swap)?.swap ?? [];
const partner = (id) => (id === SWAP[0] ? SWAP[1] : id === SWAP[1] ? SWAP[0] : null);
const groupOf = (id) => state.groups[id] ?? state.groups[partner(id)] ?? ACCEPTABLE;
const nameOf = (id) => Object.values(summary.scenarios).flatMap((x) => x.candidates).find((c) => c.id === id)?.name ?? id;
const NO_CANDIDATE = ["abstain", "undecided"];
const nameOfIdx = (i) => sc().candidates[i].name;
const fmt = (p) => (100 * p).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
const isCandidate = (id) => sc().candidates.some((c) => c.id === id);
const plannedId = () => (NO_CANDIDATE.includes(state.current) || isCandidate(state.current) ? state.current
  : isCandidate(partner(state.current)) ? partner(state.current) : "");
// « A », « A et B », then « les candidats que vous refusez »
const listNames = (names, many) => (names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} et ${names[1]}` : many);
// « vous » on screen, « je » in the visitor's own message
const refusedNames = (mine = false) => listNames(alpha().filter((c) => groupOf(c.id) === UNACCEPTABLE).map((c) => c.name),
  mine ? "les candidats que je refuse" : "les candidats que vous refusez");
// from three refused on, the text says « les candidats que vous refusez »: the detail lists them, so it can be checked
const refusedLine = () => {
  const n = alpha().filter((c) => groupOf(c.id) === UNACCEPTABLE).map((c) => c.name);
  return n.length < 3 ? "" : `<p class="small muted">Candidats que vous refusez : ${n.slice(0, -1).join(", ")} et ${n.at(-1)}.</p>`;
};

// ---------- the two questions ----------

// After a step change, the new heading takes the focus (screen readers announce it); the result's heading arrives
// only once the simulations are loaded, so renderResult takes it then.
let focusPending = false;
const focusHeading = () => {
  const h = document.querySelector("#tool h1");
  if (focusPending && h) { h.focus(); focusPending = false; }
};

// « Retour » to the step just before is the browser's back, so the two never disagree
const back = (s) => (from === s ? history.back() : go(s));

function go(s, { push = true } = {}) {
  if (push && s !== step) { history.pushState(snapshot(), "", location.pathname); from = step; }
  step = s;
  focusPending = true;
  render();
  window.scrollTo(0, 0);
  focusHeading();
}

// French typography in generated text: a thin no-break space before « ? ! ; : », no-break spaces before a number
// (« sur 100 », « à 35 ») and inside the guillemets, so no sign or number is left alone at the start of a line.
const nb = (html) => html.replace(/ ([?!;:])(?=[\s<]|$)/g, "\u202f$1").replace(/ (\d)/g, "\u00a0$1").replace(/(\d) à/g, "$1\u00a0à").replace(/« /g, "«\u00a0").replace(/ »/g, "\u00a0»");

// Every candidate is the same slip: first name, then surname in capitals, alphabetical, as on the real ballots.
// The space between the spans keeps « Raphaël Glucksmann » one name for screen readers.
function slipInner(name) {
  const [first, ...rest] = name.split(" ");
  return `<span class="first">${first}</span> <span class="last">${rest.join(" ")}</span>`;
}

function slipButton(html, pressed, onclick, { disabled = false, note = "" } = {}) {
  const b = el(`<button type="button" class="slip">${html}${note ? ` <span class="note">${note}</span>` : ""}</button>`);
  b.setAttribute("aria-pressed", String(pressed));
  if (disabled) { b.setAttribute("aria-disabled", "true"); return b; } // stays readable and reachable, does nothing
  b.onclick = () => {
    const i = [...b.parentNode.children].indexOf(b), was = step;
    onclick();
    if (step === was) document.querySelectorAll("#tool .slips > *")[i]?.focus(); // a redraw keeps focus on the same slip
  };
  return b;
}

function question(title, hint) {
  const i = STEPS.indexOf(step);
  const tool = document.getElementById("tool");
  tool.dataset.step = step;
  // a visitor arriving from a shared link lands here: one line says what this is before any name is shown
  const intro = i === 0 ? `<p class="intro small muted">Deux questions, d'après les sondages. Rien n'est envoyé. Projet indépendant de tout parti, ` +
    `<a href="methode.html">voir la méthode</a>.</p>` : "";
  tool.innerHTML = nb(`${intro}<p class="step-count">Question ${i + 1} sur ${STEPS.length}</p>` +
    `<div class="progress" aria-hidden="true"><span style="width:${(100 * (i + 1)) / STEPS.length}%"></span></div>` +
    `<h1 tabindex="-1">${title}</h1><p class="hint">${hint}</p>`) +
    `<div class="slips" role="group" aria-label="${title}"></div><div class="actions step-actions"></div>`;
  return [tool.querySelector(".slips"), tool.querySelector(".step-actions")];
}

// Q1: one tap answers and moves on. The planned vote is the candidate the voter wants to win (value 2).
function pickCurrent() {
  const variant = sc().derived ? ` Scénario choisi : avec ${nameOf(SWAP[1])} à la place ${elide("de", nameOf(SWAP[0]))}.` : "";
  const [slips] = question("Pour qui comptez-vous voter au premier tour ?", `Choisissez un nom. Vous pourrez changer d'avis ensuite.${variant}`);
  const cur = plannedId();
  const choose = (id) => () => {
    for (const [k, g] of Object.entries(state.groups)) if (g === SUPPORT) delete state.groups[k];
    if (!NO_CANDIDATE.includes(id)) { state.groups[id] = SUPPORT; delete state.groups[partner(id)]; }
    state.current = id;
    go("refuse");
  };
  for (const c of alpha()) slips.append(slipButton(slipInner(c.name), cur === c.id, choose(c.id)));
  for (const [id, label] of [["undecided", "Je ne sais pas encore"], ["abstain", "Blanc ou abstention"]]) {
    const b = slipButton(`<span class="last">${label}</span>`, cur === id, choose(id));
    b.classList.add("blank", "wide");
    slips.append(b);
  }
}

// Q2: several candidates, or none. The planned vote stays visible but cannot be refused.
function pickRefused() {
  const [slips, act] = question("Qui ne voulez-vous surtout pas voir élu ?",
    "Un ou plusieurs candidats, ou aucun. Les autres comptent comme acceptables : le conseil pourra être l'un d'eux.");
  for (const c of alpha()) {
    const mine = c.id === plannedId();
    slips.append(slipButton(slipInner(c.name), groupOf(c.id) === UNACCEPTABLE,
      () => { state.groups[c.id] = groupOf(c.id) === UNACCEPTABLE ? ACCEPTABLE : UNACCEPTABLE; delete state.groups[partner(c.id)]; render(); },
      { disabled: mine, note: mine ? "Votre vote" : "" }));
  }
  const btn = el(`<button type="button" class="btn primary">Voir mon résultat</button>`);
  btn.onclick = () => go("result");
  const ret = el(`<button type="button" class="btn quiet">Retour</button>`);
  ret.onclick = () => back("current");
  act.append(btn, ret);
}

// ---------- the result ----------

const pct = (p, other) => {
  // whole numbers, unless rounding would make the two values look identical; a chance is never « 0 » or « 100 »
  if (p < 0.005) return "moins de 1";
  if (p > 0.995) return "plus de 99";
  const d = Math.round(100 * p) === Math.round(100 * other) ? 1 : 0;
  return (100 * p).toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });
};
const avoid = (m) => ({ p: 1 - m.p, diff: -m.diff, se: m.se }); // « éviter » goes up when things improve
const within = (m) => Math.abs(m.diff) <= 2 * m.se; // inside the simulation noise: « ne change pas »

// The detail: each effect on its own line, today → with this vote, the direction in words (never colour alone).
function numbers(row, base, planned, hasRefused) {
  const line = (label, m, b) => {
    if (row === base) return `<li><span class="what">${label}</span><span class="fig">${pct(b.p, -1)} <small>sur 100</small></span></li>`;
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

// the table: one decimal everywhere, so a column never mixes « 6 » and « 6,4 »
const pct1 = (p) => (p < 0.005 ? "moins de 1" : p > 0.995 ? "plus de 99" : (100 * p).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const cell = (m, b) => {
  const text = `${pct1(b.p)} → ${pct1(m.p)}`;
  if (within(m)) return text;
  return `<strong class="${m.diff > 0 ? "good" : "bad"}">${text} ${m.diff > 0 ? "▲" : "▼"}</strong>`;
};

function table(res, current, planned, hasRefused) {
  const base = res.find((r) => r.option === current);
  const sorted = [...res].sort((a, b) => b.score.p - a.score.p);
  const head = `<tr><th>Vote</th>${hasRefused ? `<th class='num'>Chances d'éviter ${refusedNames()}</th>` : ""}${planned !== null ? `<th class='num'>${nameOfIdx(planned)} gagne</th>` : ""}</tr>`;
  const body = sorted.map((r) => `<tr${r.option === current ? " class='better'" : ""}><td>${r.option === ABSTAIN ? "blanc ou abstention" : nameOfIdx(r.option)}${r.option === current ? " (votre choix actuel)" : ""}</td>` +
    (hasRefused ? `<td class="num">${r.option === current ? pct1(1 - base.unacc.p) : cell(avoid(r.unacc), avoid(base.unacc))}</td>` : "") +
    (planned !== null ? `<td class="num">${r.option === current ? pct1(base.support.p) : cell(r.support, base.support)}</td>` : "") + `</tr>`).join("");
  return `<details class="help"><summary>Comparer tous les votes</summary><p class="small muted">Chances sur 100, aujourd'hui → avec ce choix. ` +
    `Du meilleur au moins bon pour vous.</p><div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div></details>`;
}


// ---------- sharing and the reminder ----------

const toolUrl = () => new URL("vote.html", location.href).href; // the bare tool: the answers never leave the device

// What the visitor would post, in their own words. By default it names no one: a vote is private, so the message
// says only whether the planned vote was already the one that serves the visitor's choices. Naming the candidates
// is a separate choice, and the visitor sees the exact message and picture before anything is sent.
function message(named) {
  const { o, current, kept, small, undecided, hasRefused } = answer;
  const d = frDate(summary.asof);
  const z = o === ABSTAIN ? "blanc" : nameOfIdx(o);
  if (kept && current === ABSTAIN) {
    const sentence = "D'après les sondages, au premier tour, aucun vote ne change nettement l'issue pour moi.";
    return { named: false, sentence, ask: "Et pour vous ?", lines: [sentence], slip: { mark: "?" } };
  }
  if (!named) {
    const sentence = current !== ABSTAIN
      ? (kept ? "D'après les sondages, le vote que je prévois au premier tour est déjà celui qui sert le mieux mes choix."
        : small ? "D'après les sondages, un autre vote ferait à peine mieux que celui que je prévoyais au premier tour."
          : "D'après les sondages, le vote que je prévoyais au premier tour n'est pas celui qui sert le mieux mes choix.")
      : undecided ? "D'après les sondages, j'ai trouvé le vote du premier tour qui sert le mieux mes choix."
        : "D'après les sondages, au premier tour, un vote sert mieux mes choix que voter blanc ou m'abstenir.";
    return { named: false, sentence, ask: current !== ABSTAIN ? "Et le vôtre ?" : "Et vous ?", lines: [sentence], slip: { mark: "?" } };
  }
  const before = current !== ABSTAIN ? `Je ${kept ? "compte" : "comptais"} voter pour ${nameOfIdx(current)}.`
    : undecided ? "Je ne savais pas encore pour qui voter." : "Je comptais voter blanc ou m'abstenir.";
  const aim = hasRefused ? ` pour éviter ${refusedNames(true)}` : "";
  const sentence = kept ? `${before} D'après les sondages du ${d}, c'est déjà le vote qui sert le mieux mes choix${aim}.`
    : small ? `${before} D'après les sondages du ${d}, voter ${z} ferait à peine mieux pour mes choix${aim}.`
      : `${before} D'après les sondages du ${d}, le vote qui sert le mieux mes choix${aim} : ${o === ABSTAIN ? "voter blanc" : z}.`;
  const lead = kept ? `D'après les sondages, c'est déjà le vote qui sert le mieux mes choix${aim}.`
    : small ? `D'après les sondages, ce vote ferait à peine mieux pour mes choix${aim} :`
      : `D'après les sondages, le vote qui sert le mieux mes choix${aim} :`;
  return { named: true, sentence, ask: "Et vous ?", lines: [before, lead], slip: o === ABSTAIN ? { mark: "Vote blanc" } : { name: z } };
}

const shareText = (m) => nb(`${m.sentence} ${m.ask}`);

// The picture for messaging apps, drawn on the device, in the light palette whatever the screen's theme (it is a
// picture of paper). ponytail: canvas text wrapped word by word; three lines above the slip at most in practice.
async function resultImage(m) {
  await document.fonts.load('700 40px "Atkinson Next"');
  const c = document.createElement("canvas");
  c.width = c.height = 1080;
  const g = c.getContext("2d");
  g.fillStyle = "#e4e8ec"; g.fillRect(0, 0, 1080, 1080);
  g.textBaseline = "top";
  const write = (text, y, size, { weight = 400, color = "#1c1f24", center = false, max = 900 } = {}) => {
    g.font = `${weight} ${size}px "Atkinson Next"`; g.fillStyle = color; g.textAlign = center ? "center" : "left";
    const x = center ? 540 : 90;
    let line = "";
    for (const w of text.split(" ")) {
      const t = line ? `${line} ${w}` : w;
      if (line && g.measureText(t).width > max) { g.fillText(line, x, y); y += size * 1.3; line = w; } else line = t;
    }
    g.fillText(line, x, y);
    return y + size * 1.3;
  };
  let y = write("Présidentielle 2027, premier tour", 80, 46, { weight: 700 });
  y += 8;
  for (const l of m.lines) y = write(l, y, 36, { color: "#3a4049" });
  // the slip, 148 × 105
  const w = 560, h = 397, x = 260;
  y += 24;
  g.fillStyle = "rgba(20,30,40,.18)"; g.fillRect(x, y + 6, w, h);
  g.fillStyle = "#ffffff"; g.fillRect(x, y, w, h);
  const mid = y + h / 2;
  if (m.slip.name) {
    const [first, ...rest] = m.slip.name.split(" ");
    const last = rest.join(" ").toUpperCase();
    g.font = '700 68px "Atkinson Next"';
    const size = Math.min(68, Math.floor((68 * 500) / g.measureText(last).width)); // long surnames shrink to fit
    write(first, mid - 70, 40, { color: "#555c66", center: true });
    write(last, mid - 14, size, { weight: 700, center: true });
  } else {
    const size = m.slip.mark === "?" ? 140 : 56;
    write(m.slip.mark, mid - size * 0.62, size, { weight: 700, color: "#8a919b", center: true });
  }
  y += h + 30;
  write(`Sondages du ${frDate(summary.asof)}. Ils bougent : refaites le test avant le vote.`, y, 28, { color: "#4a515b" });
  write(`${m.ask} Deux questions, une minute :`, 920, 36);
  write(toolUrl().replace(/^https?:\/\//, ""), 972, 36, { weight: 700 });
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}

const named = () => document.getElementById("with-names")?.checked ?? false;
let previewUrl = null, previewSeq = 0;

// The preview: exactly the message and the picture that « Partager » sends.
async function preview() {
  const seq = ++previewSeq; // a slower, older picture must not replace a newer one
  const m = message(named());
  document.getElementById("share-text").textContent = `${shareText(m)} ${toolUrl()}`;
  const blob = await resultImage(m).catch(() => null);
  const img = document.getElementById("share-img");
  if (!img || !blob || seq !== previewSeq) return;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  img.src = previewUrl = URL.createObjectURL(blob);
}

async function shareResult(e) {
  const m = message(named());
  const text = shareText(m);
  const url = toolUrl();
  try {
    if (navigator.share) {
      const blob = await resultImage(m).catch(() => null);
      const file = blob && new File([blob], "presidentielle-2027.png", { type: "image/png" });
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
    if (navigator.share) return await navigator.share({ text: nb(text), url: toolUrl() });
    await navigator.clipboard.writeText(`${nb(text)} ${toolUrl()}`);
    e.target.textContent = "Lien copié";
  } catch { /* share sheet closed */ }
}

// A calendar file made on the device (no network): an all-day event a week before the first round.
const remindDate = () => new Date(Date.parse(summary.r1_date + "T00:00:00Z") - REMIND_DAYS * 864e5);
const icsDate = (d) => d.toISOString().slice(0, 10).replaceAll("-", "");
const icsText = (s) => s.replace(/[\;,]/g, (c) => `\\${c}`);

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

// ---------- the result ----------

const BLACKOUT = `<p class="box warn">L'outil est suspendu la veille et le jour du vote, comme le prévoit la loi n° 77-808. ` +
  `Il ne rouvrira pas : il sert seulement au premier tour.</p>`;

async function renderResult() {
  const tool = document.getElementById("tool");
  const detail = document.getElementById("detail");
  const id = ++renderId;
  if (inBlackout(summary)) { tool.innerHTML = BLACKOUT; detail.hidden = true; return; }
  if (!plannedId()) return go("current", { push: false });
  tool.innerHTML = `<p class="muted step-count">Calcul en cours…</p>`;
  let data;
  try { data = await loadData(scen); } catch {
    if (id === renderId) tool.innerHTML = `<p class="box warn">Les données n'ont pas pu être chargées. Vérifiez la connexion, puis rechargez la page.</p>`;
    return;
  }
  if (id !== renderId) return;

  const ids = sc().candidates.map((c) => c.id);
  const groups = ids.map(groupOf);
  const undecided = plannedId() === "undecided";
  const current = NO_CANDIDATE.includes(plannedId()) ? ABSTAIN : ids.indexOf(plannedId());
  const planned = current !== ABSTAIN && groups[current] === SUPPORT ? current : null;
  const hasRefused = groups.includes(UNACCEPTABLE);
  const again = `<button type="button" class="btn quiet" data-go="current">Modifier mes réponses</button>`;
  const toolShare = `<button type="button" class="btn" data-act="tool">Envoyer le test à un proche</button>`;
  tool.dataset.step = "result";

  const allRefused = groups.every((g) => g === UNACCEPTABLE);
  if (allRefused || (planned === null && !hasRefused)) {
    const why = allRefused ? "Vous refusez tous les candidats : quel que soit le gagnant, le résultat est le même pour vous."
      : "Vous n'avez ni candidat ni candidat refusé : tous les résultats se valent pour vous. Indiquez qui vous refusez pour voir l'effet de votre vote.";
    tool.innerHTML = nb(`<div class="reveal"><h1 tabindex="-1">Aucun vote ne change le résultat pour vous</h1><p class="note">${why}</p></div>`) +
      `<div class="actions center">${allRefused ? "" : `<button type="button" class="btn primary" data-go="refuse">Indiquer qui je refuse</button>`}${again}</div>`;
    detail.hidden = true;
    wire(tool);
    return focusHeading();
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
  answer = { o, current, kept, small, undecided, hasRefused };

  let head, note = "";
  if (kept && current === ABSTAIN) {
    head = undecided ? "Aucun vote ne change nettement l'issue pour vous" : "Aucun vote ne change nettement le résultat";
    note = undecided ? "D'après les sondages, au premier tour, aucun vote ne sert nettement mieux vos choix qu'un autre : votez selon vos convictions."
      : "D'après les sondages, aucun vote ne fait mieux, de façon mesurable, que voter blanc ou vous abstenir.";
  } else if (kept) {
    head = "Gardez votre vote";
    note = "Aucun autre vote ne fait mieux pour vous de façon mesurable.";
  } else if (small) {
    head = o === ABSTAIN ? "Voter blanc ferait à peine mieux" : `Voter ${nameOfIdx(o)} ferait à peine mieux`;
    note = undecided ? "L'écart avec les autres votes est faible : à vous de voir." : "L'écart avec votre choix actuel est faible : à vous de voir.";
  } else {
    head = o === ABSTAIN ? "Le vote qui sert le mieux vos choix : blanc" : "Le vote qui sert le mieux vos choix";
    note = sentence(row(o), base, planned, hasRefused);
  }
  const showSlip = !(kept && current === ABSTAIN);
  const slip = showSlip ? `<div class="slip result-slip${o === ABSTAIN ? " blank" : ""}">${o === ABSTAIN ? `<span class="last">Vote blanc</span>` : slipInner(nameOfIdx(o))}</div>` : "";
  const early = isEarly(summary) ? " Ces chiffres bougeront encore d'ici le vote." : "";
  // a switch says what it replaces, so the slip never reads as a confirmation of the planned vote
  const instead = kept || undecided ? "" : `<p class="instead">plutôt ${current === ABSTAIN ? "que blanc ou abstention" : elide("que", nameOfIdx(current))}</p>`;
  // the advice may land on a candidate the voter only left unrefused: say so, and let them refuse him in one tap
  const assumed = !kept && o !== ABSTAIN && groups[o] === ACCEPTABLE;
  const assume = assumed ? `<p class="assume small">Ce conseil suppose ${elide("que", nameOfIdx(o))} vous convient. ` +
    `<button type="button" class="btn quiet" data-act="refuse-advised">Je ne veux pas ${elide("de", nameOfIdx(o))}</button></p>` : "";
  const canName = !(kept && current === ABSTAIN); // otherwise the message has no name to add
  const remindable = Date.now() < +remindDate();

  tool.innerHTML = nb(`<div class="reveal"><h1 tabindex="-1">${head}</h1>${slip}${instead}` +
    (note ? `<p class="note">${note}</p>` : "") + assume + `<p class="small muted">D'après les sondages du ${frDate(summary.asof)}.${early}</p></div>`) +
    `<div class="share panel"><button type="button" class="btn primary" data-act="result">Partager mon résultat</button>` +
    `<div class="preview"><img id="share-img" alt="Image jointe au message" width="96" height="96"><p id="share-text" class="small"></p></div>` +
    (canName ? `<label class="small"><input type="checkbox" id="with-names"> Nommer les candidats dans le message</label>` : "") +
    `<div class="actions">${toolShare}${again}` +
    (remindable ? `<button type="button" class="btn quiet" data-act="remind">Me rappeler de refaire le test</button>` : "") + `</div></div>`;

  const ch = !kept && decisiveChange(data, current, o, delta);
  const why = ch ? `<p>Pourquoi : avec ce choix, le second tour changerait environ ${Math.max(1, Math.round(100 * ch.share))} fois sur 100. ` +
    `Le plus souvent, ${nameOfIdx(ch.entered)} y accéderait à la place ${elide("de", nameOfIdx(ch.left))}.</p>` : "";
  document.getElementById("detail-body").innerHTML = nb(`<p class="lede">${kept ? "Aujourd'hui :" : `Avec ${o === ABSTAIN ? "un vote blanc" : `un vote pour ${nameOfIdx(o)}`} :`}</p>` +
    numbers(row(o), base, planned, hasRefused) + refusedLine() + why + table(res, current, planned, hasRefused));
  detail.hidden = false;
  wire(tool);
  tool.querySelector("[data-act=refuse-advised]")?.addEventListener("click", () => { state.groups[ids[o]] = UNACCEPTABLE; go("result"); });
  document.getElementById("with-names")?.addEventListener("change", preview);
  preview();
  focusHeading();
}

function wire(box) {
  for (const b of box.querySelectorAll("[data-go]")) b.onclick = () => back(b.dataset.go);
  box.querySelector("[data-act=result]")?.addEventListener("click", shareResult);
  box.querySelector("[data-act=tool]")?.addEventListener("click", shareTool);
  box.querySelector("[data-act=remind]")?.addEventListener("click", reminder);
}

function render() {
  save();
  renderStatus(summary);
  if (step !== "result") document.getElementById("detail").hidden = true;
  if (step === "current") return pickCurrent();
  if (step === "refuse") return pickRefused();
  document.getElementById("caveat").innerHTML = caveat(summary);
  // a new scenario can change the answer: back to the top, where the answer is
  scenarioTabs(document.getElementById("scenarios"), summary, scen, (s) => { scen = s; go("result"); });
  renderResult();
}

renderStatus(summary);
if (firstRoundOver(summary)) {
  document.getElementById("tool").innerHTML = `<p class="box">Le premier tour est passé. Cet outil comparait les votes possibles ` +
    `au premier tour ; il n'a plus d'objet pour le second. <a href="index.html">Retour à l'accueil</a>.</p>`;
} else if (inBlackout(summary)) {
  document.getElementById("tool").innerHTML = BLACKOUT; // before the questions, not after them
} else {
  render();
  loadData(scen).catch(() => {}); // download the simulations while the questions are read
  // back and forward move between the steps; the answers stay as they are now
  addEventListener("popstate", (e) => {
    step = e.state?.step ?? "current";
    from = e.state?.from ?? null;
    focusPending = true;
    render();
    window.scrollTo(0, 0);
    focusHeading();
  });
}
