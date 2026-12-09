import { caveat, firstRoundOver, getScenario, help, inBlackout, isEarly, loadSummary, renderStatus, resolveScenario, scenarioTabs, scenarioToken } from "./common.js";
import { ABSTAIN, ACCEPTABLE, SUPPORT, UNACCEPTABLE, advise, decisiveChange, evaluate, makeData } from "./vote-logic.js";

const BLOC_SHARE = 0.02; // the group of voters « like you »: 2 % of registered voters ≈ « un million »
const SMALL_GAP = 0.01; // below 1 point out of 100, the advice says the gap with the planned vote is small
const MIN_QUALIFY_OPTION = 0.005;
const GROUP_LABELS = [[SUPPORT, "Je soutiens"], [ACCEPTABLE, "Acceptable"], [UNACCEPTABLE, "Inacceptable"]];

const summary = await loadSummary();
const dataCache = {};
const state = readHash();
let scen = resolveScenario(summary, state.scen, getScenario());

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const groups = {};
  for (const item of (h.get("g") || "").split(",").filter(Boolean)) {
    const [id, g] = item.split(":");
    groups[id] = Number(g);
  }
  return { groups, current: h.get("a") || "", scen: h.get("s") || "" };
}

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
const nameOfIdx = (i) => (i === ABSTAIN ? "voter blanc ou vous abstenir" : sc().candidates[i].name);
const fmt = (p) => (100 * p).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function renderInputs() {
  scenarioTabs(document.getElementById("scenarios"), summary, scen, (s) => { scen = s; renderInputs(); update(); });
  document.getElementById("caveat").innerHTML = caveat(summary);
  renderStatus(summary);
  const box = document.getElementById("cands");
  box.innerHTML = "";
  for (const c of alpha()) {
    const row = document.createElement("div");
    row.className = "cand-row";
    row.innerHTML = `<span>${c.name}</span>`;
    const seg = document.createElement("div");
    seg.className = "seg";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", c.name);
    for (const [g, label] of GROUP_LABELS) {
      const b = document.createElement("button");
      b.textContent = label;
      b.setAttribute("aria-pressed", String(groupOf(c.id) === g));
      b.onclick = () => { state.groups[c.id] = g; renderInputs(); update(); };
      seg.append(b);
    }
    row.append(seg);
    box.append(row);
  }
  const cur = document.getElementById("current");
  cur.innerHTML = "";
  cur.add(new Option("Je ne sais pas / blanc / abstention", "abstain"));
  for (const c of alpha()) cur.add(new Option(c.name, c.id));
  cur.value = currentId();
  cur.onchange = () => { state.current = cur.value; update(); };
}

function currentId() {
  if (state.current && (state.current === "abstain" || sc().candidates.some((c) => c.id === state.current))) return state.current;
  const fav = alpha().find((c) => groupOf(c.id) === SUPPORT);
  return fav ? fav.id : "abstain";
}

async function update() {
  writeHash();
  const out = document.getElementById("result");
  if (inBlackout(summary)) {
    out.innerHTML = `<p class="box warn">L'outil est suspendu la veille et le jour du vote, comme le prévoit la loi n° 77-808. Il ne rouvrira pas : il sert seulement au premier tour.</p>`;
    return;
  }
  const ids = sc().candidates.map((c) => c.id);
  const groups = ids.map(groupOf);
  const hasSupport = groups.includes(SUPPORT), hasUnacc = groups.includes(UNACCEPTABLE);
  if (!hasSupport && !hasUnacc) {
    out.innerHTML = `<p class="muted">Indiquez au moins un candidat que vous soutenez ou que vous jugez inacceptable.</p>`;
    return;
  }
  document.getElementById("current").value = currentId();
  out.innerHTML = `<p class="muted">Calcul en cours…</p>`;
  const data = await loadData(scen);
  const current = currentId() === "abstain" ? ABSTAIN : ids.indexOf(currentId());
  // never propose a vote for a candidate the user finds unacceptable (unless it is their current choice)
  // supported candidates are always options, however small; others only if they reach R2 sometimes
  const eligible = (c, i) => i === current || groups[i] === SUPPORT || (c.p_qualify >= MIN_QUALIFY_OPTION && groups[i] !== UNACCEPTABLE);
  const options = [...sc().candidates.map((c, i) => (eligible(c, i) ? i : null)).filter((i) => i !== null), ABSTAIN];
  if (!options.includes(current)) options.push(current);
  const delta = BLOC_SHARE / summary.electorate.expressed_r1; // the group as a fraction of R1 expressed votes
  const res = evaluate(data, groups, current, delta, options);
  out.innerHTML = verdict(res, groups, current, hasSupport, hasUnacc, data, delta) + table(res, current, hasSupport, hasUnacc) +
    `<p><button class="btn" type="button" id="share">Proposer le test à un proche</button></p>`;
  document.getElementById("share").onclick = share;
}

// Shares the bare tool, never the visitor's answers: each person states their own preferences.
async function share(e) {
  const url = new URL("vote.html", location.href).href;
  const text = "Présidentielle 2027 : au premier tour, quel vote sert le mieux vos choix ? Le test compare chaque vote d'après les sondages.";
  try {
    if (navigator.share) return await navigator.share({ title: document.title, text, url });
    await navigator.clipboard.writeText(`${text} ${url}`);
    e.target.textContent = "Lien copié";
  } catch { /* share sheet closed: nothing to do */ }
}

const nameOf = (o) => (o === ABSTAIN ? "blanc ou l'abstention" : nameOfIdx(o));
const pct = (p, other) => {
  // whole numbers, unless rounding would make the two values look identical
  const d = Math.round(100 * p) === Math.round(100 * other) ? 1 : 0;
  return (100 * p).toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });
};

// Both displayed metrics go up when things improve: « éviter » is 1 − P(an unacceptable candidate wins).
const avoid = (m) => ({ p: 1 - m.p, diff: -m.diff, se: m.se });

// « augmenteraient : ▲ 23 → 31 sur 100 » in bold green, « baisseraient : ▼ 23 → 20 sur 100 » in bold red,
// « ne changeraient pas : 23 sur 100 » if the change is within the noise. The arrow keeps it readable without colour.
function change(m, b) {
  if (Math.abs(m.diff) <= 2 * m.se) return `ne changeraient pas : ${pct(b.p, b.p)} sur 100`;
  const up = m.diff > 0;
  return `${up ? "augmenteraient" : "baisseraient"} : <strong class="${up ? "good" : "bad"}">${up ? "▲" : "▼"} ${pct(b.p, m.p)} → ${pct(m.p, b.p)} sur 100</strong>`;
}

const LIKE_YOU = "Si les électeurs qui pensent comme vous (environ un million)";
const AVOID = "Les chances d'éviter un candidat que vous jugez inacceptable";
const SUPPORT_WINS = "Les chances qu'un candidat que vous soutenez gagne";

function effects(row, base, hasSupport, hasUnacc) {
  const items = [];
  if (hasUnacc) items.push(`${AVOID} ${change(avoid(row.unacc), avoid(base.unacc))}.`);
  if (hasSupport) items.push(`${SUPPORT_WINS} ${change(row.support, base.support)}.`);
  return `<p class="small">${LIKE_YOU} faisaient ce choix :</p><ul class="small">${items.map((x) => `<li>${x}</li>`).join("")}</ul>`;
}

// today's chances, shown when the advice is to keep the planned vote
function today(base, hasSupport, hasUnacc) {
  const items = [];
  if (hasUnacc) items.push(`${AVOID} : ${Math.round(100 * (1 - base.unacc.p))} sur 100.`);
  if (hasSupport) items.push(`${SUPPORT_WINS} : ${Math.round(100 * base.support.p)} sur 100.`);
  return `<p class="small">Aujourd'hui :</p><ul class="small">${items.map((x) => `<li>${x}</li>`).join("")}</ul>`;
}

// small: the advised vote is only slightly better than the planned one, so the headline says so instead of ordering
function advice(option, current, why, rows, base, hasSupport, hasUnacc, small = false, more = "") {
  const head = option === current
    ? (current === ABSTAIN ? "Aucun vote ne change nettement les chances" : `Gardez votre vote : <strong>${nameOfIdx(current)}</strong>`)
    : small ? "Votre choix change peu de chose"
    : (option === ABSTAIN ? "Votez blanc ou abstenez-vous" : `Votez pour <strong>${nameOfIdx(option)}</strong>`);
  return `<div class="advice-block"><p class="advice">${head}</p>${why ? `<p>${why}</p>` : ""}` +
    (option === current ? today(base, hasSupport, hasUnacc) : effects(rows(option), base, hasSupport, hasUnacc)) + more + `</div>`;
}

function verdict(res, groups, current, hasSupport, hasUnacc, data, delta) {
  if (groups.every((g) => g === groups[0])) return `<p class="verdict">Vous avez mis tous les candidats dans le même groupe. Aucun vote ne change donc le résultat pour vous.</p>`;
  const v = advise(res, current, hasSupport, hasUnacc, groups);
  const rows = (o) => res.find((r) => r.option === o);
  const base = rows(current);
  const now = isEarly(summary) ? "D'après les sondages d'aujourd'hui. " : "";
  // the gap with the planned vote, for the wording only (largest gain over the objectives the user set)
  const gap = (o) => Math.max(hasUnacc ? base.unacc.p - rows(o).unacc.p : -1, hasSupport ? rows(o).support.p - base.support.p : -1);
  const why = (o) => (o === current
    ? (current === ABSTAIN ? "Selon vos réponses, aucun vote ne fait mieux de façon mesurable." : "Aucun autre vote ne fait mieux de façon mesurable.")
    : gap(o) < SMALL_GAP ? `${o === ABSTAIN ? "Voter blanc" : `Voter pour <strong>${nameOfIdx(o)}</strong>`} ferait à peine mieux que votre choix actuel.` : "");
  const pourquoi = (o, label = "Pourquoi ?") => {
    if (o === current) return "";
    const ch = decisiveChange(data, current, o, delta);
    return ch ? help(`<p>${LIKE_YOU} faisaient ce choix, le second tour changerait dans ${fmt(ch.share)} simulations sur 100. ` +
      `Le plus souvent, ${nameOfIdx(ch.entered)} y accéderait à la place de ${nameOfIdx(ch.left)}.</p>`, label) : "";
  };
  const block = (o) => advice(o, current, why(o), rows, base, hasSupport, hasUnacc, o !== current && gap(o) < SMALL_GAP, pourquoi(o));
  const intro = now ? `<p class="small muted">${now}</p>` : "";
  if (!hasSupport || !hasUnacc || v.forAvoid === v.forSupport) return intro + block(v.forAvoid ?? v.forSupport);
  return intro + tradeOff(v, current, rows, base, pourquoi);
}

// The two objectives point to different votes: one table side by side, and the choice stays the voter's.
function tradeOff(v, current, rows, base, pourquoi) {
  const cols = [...new Set([current, v.forAvoid, v.forSupport])];
  const role = (o) => [o === current && "votre choix", o === v.forAvoid && "pour éviter", o === v.forSupport && "pour faire gagner"].filter(Boolean).join(" · ");
  const val = (o, key) => {
    const m = key === "unacc" ? avoid(rows(o).unacc) : rows(o).support, b = key === "unacc" ? avoid(base.unacc) : base.support;
    return o === current ? `${Math.round(100 * b.p)}` : cell(m, b);
  };
  const line = (label, key) => `<tr><td>${label}</td>${cols.map((o) => `<td class="num">${val(o, key)}</td>`).join("")}</tr>`;
  return `<div class="advice-block"><p class="advice">Vos deux objectifs mènent à deux votes différents</p>` +
    `<p>Comparez, puis choisissez ce qui compte le plus pour vous.</p>` +
    `<div class="scroll"><table><thead><tr><th>Chances sur 100</th>${cols.map((o) =>
      `<th class="num">${o === ABSTAIN ? "Blanc / abstention" : sc().candidates[o].name}<br><span class="small muted">${role(o)}</span></th>`).join("")}</tr></thead>` +
    `<tbody>${line("Éviter un candidat que vous jugez inacceptable", "unacc")}${line("Un candidat que vous soutenez gagne", "support")}</tbody></table></div>` +
    `<p class="small muted">${LIKE_YOU} votaient ainsi. ▲ en vert : les chances augmentent. ▼ en rouge : elles baissent.</p>` +
    cols.map((o) => pourquoi(o, `Pourquoi voter ${o === ABSTAIN ? "blanc" : nameOfIdx(o)} change le résultat ?`)).join("") + `</div>`;
}

// « 23 → 31 ▲ » in bold green, « 23 → 20 ▼ » in bold red, plain if the change is within the noise.
const cell = (m, b) => {
  const text = `${pct(b.p, m.p)} → ${pct(m.p, b.p)}`;
  if (Math.abs(m.diff) <= 2 * m.se) return text;
  return `<strong class="${m.diff > 0 ? "good" : "bad"}">${text} ${m.diff > 0 ? "▲" : "▼"}</strong>`;
};


function table(res, current, hasSupport, hasUnacc) {
  const base = res.find((r) => r.option === current);
  const sorted = [...res].sort((a, b) => (hasUnacc ? a.unacc.p - b.unacc.p : b.support.p - a.support.p));
  const head = `<tr><th>Votre vote</th>${hasUnacc ? "<th class='num'>Éviter un candidat inacceptable</th>" : ""}${hasSupport ? "<th class='num'>Un candidat que vous soutenez gagne</th>" : ""}</tr>`;
  const body = sorted.map((r) => `<tr${r.option === current ? " class='better'" : ""}><td>${r.option === ABSTAIN ? "blanc / abstention" : sc().candidates[r.option].name}${r.option === current ? " (votre choix actuel)" : ""}</td>` +
    (hasUnacc ? `<td class="num">${r.option === current ? Math.round(100 * (1 - base.unacc.p)) : cell(avoid(r.unacc), avoid(base.unacc))}</td>` : "") +
    (hasSupport ? `<td class="num">${r.option === current ? Math.round(100 * base.support.p) : cell(r.support, base.support)}</td>` : "") + `</tr>`).join("");
  return `<details><summary>Voir toutes les options</summary><p class="small muted">Chances sur 100, aujourd'hui → si les électeurs qui pensent comme vous (environ un million) faisaient ce choix. ` +
    `▲ en vert : les chances augmentent. ▼ en rouge : elles baissent.</p>` +
    `<div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div></details>`;
}

if (firstRoundOver(summary)) {
  renderStatus(summary);
  document.getElementById("caveat").innerHTML = caveat(summary);
  document.getElementById("tool").innerHTML = `<p class="box">Le premier tour est passé. Cet outil comparait les votes possibles ` +
    `au premier tour ; il n'a plus d'objet pour le second. <a href="index.html">Retour à l'accueil</a>.</p>`;
} else {
  renderInputs();
  const fromLink = Object.keys(state.groups).length > 0;
  update().then(() => fromLink && document.getElementById("result-h").scrollIntoView());
  // a shared link opened in a tab already on this page changes only the hash
  addEventListener("hashchange", () => { Object.assign(state, readHash()); scen = resolveScenario(summary, state.scen, scen); renderInputs(); update(); });
}
