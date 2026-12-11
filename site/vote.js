import { caveat, elide, firstRoundOver, frDate, getScenario, inBlackout, isEarly, loadSummary, pctShort, renderStatus, resolveScenario, scenarioTabs } from "./common.js";
import { ABSTAIN, ACCEPTABLE, SUPPORT, UNACCEPTABLE, advise, avoid, decisiveChange, chanceOf, evaluate, makeData, measurable, mostLikely, nearBest, pctLevel, rankKey, rankVotes } from "./vote-logic.js";

// « Faire le test »: two questions (the planned vote, then what one thinks of each other candidate), then one answer,
// then a guided track: share the test, put a reminder in one's calendar, then the main page. Each screen asks one thing and can be skipped.
const BLOC_SHARE = 0.02; // the group of voters « like you »: 2 % of registered voters ≈ « un million »
const SMALL_GAP = 0.01; // expected value gained below this: the answer says the change is small
const MIN_QUALIFY_OPTION = 0.005;
// every screen of the track, in order, for « Étape 3 sur 5 »
const FLOW = ["current", "refuse", "result", "share", "remind"];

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
let answer = saved.answer ?? null; // what the result screen shows, for the share message (kept for a reload)

const snapshot = () => ({ groups: { ...state.groups }, current: state.current, step, from, answer });
const save = () => history.replaceState(snapshot(), "", location.pathname);

// Cached as a promise, so the download started while the questions are on screen is the one the result waits for.
function loadData(key) {
  const sc = summary.scenarios[key];
  dataCache[key] ??= Promise.all(["r1", "r2b"].map((r) => fetch(`data/${r}_${key}.bin`, { cache: "no-cache" }).then((x) => x.arrayBuffer())))
    .then(([b1, b2]) => makeData(new Uint16Array(b1), new Uint8Array(b2), sc.candidates.length, sc.pairs.length, sc.pairs));
  dataCache[key].catch(() => delete dataCache[key]); // a failed download is retried on the next render
  return dataCache[key];
}

const sc = () => summary.scenarios[scen];
const alpha = () => [...sc().candidates].sort((a, b) => a.id.localeCompare(b.id, "fr"));
const groupOf = (id) => state.groups[id] ?? ACCEPTABLE;
const NO_CANDIDATE = ["abstain", "undecided"];
const nameOfIdx = (i) => sc().candidates[i].name;
const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
const isCandidate = (id) => sc().candidates.some((c) => c.id === id);
const plannedId = () => (NO_CANDIDATE.includes(state.current) || isCandidate(state.current) ? state.current : "");
const namesIn = (g) => alpha().filter((c) => groupOf(c.id) === g).map((c) => c.name);
// « A », « A et B », then « les candidats inacceptables pour vous »
const listNames = (names, many) => (names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} et ${names[1]}` : many);
const refusedNames = () => listNames(namesIn(UNACCEPTABLE), "les candidats inacceptables pour vous");
// « Chances que A gagne », « que A ou B gagne », then « qu'un candidat que vous soutenez gagne »
const supportChance = () => {
  const n = namesIn(SUPPORT);
  return n.length === 1 ? `Chances ${elide("que", n[0])} gagne` : n.length === 2 ? `Chances ${elide("que", n[0])} ou ${n[1]} gagne`
    : "Chances qu'un candidat que vous soutenez gagne";
};
// from three names on, the text says « les candidats … »: the detail lists them, so it can be checked
const listedLines = () => [[SUPPORT, "Candidats que vous soutenez"], [UNACCEPTABLE, "Candidats inacceptables pour vous"]].map(([g, what]) => {
  const n = namesIn(g);
  return n.length < 3 ? "" : `<p class="small muted">${what} : ${n.slice(0, -1).join(", ")} et ${n.at(-1)}.</p>`;
}).join("");

// ---------- the two questions ----------

// Past the reminder's date there is no calendar screen: one step fewer, so the count never promises a screen that
// does not come.
function counter() {
  const n = reminderPanel() ? FLOW.length : FLOW.length - 1, i = FLOW.indexOf(step) + 1;
  return `<p class="step-count">Étape ${i} sur ${n}</p>` +
    `<div class="progress" aria-hidden="true"><span style="width:${(100 * i) / n}%"></span></div>`;
}

// After a step change, the new heading takes the focus (screen readers announce it); the result's heading arrives
// only once the simulations are loaded, so renderResult takes it then.
let focusPending = false;
const focusHeading = () => {
  const h = document.querySelector("#tool h1");
  if (focusPending && h) { h.focus(); focusPending = false; }
};

// Back at the left edge, forward at the right, each with its arrow, as in most step-by-step forms. The arrows are
// hidden from screen readers, which would read « flèche » before every label.
const BACK = `<span aria-hidden="true">←</span> <span class="back-label">Retour</span>`;
const fwd = (label) => `${label} <span aria-hidden="true">→</span>`;

// « Retour » to the step just before is the browser's back, so the two never disagree
const back = (s) => (from === s ? history.back() : go(s));

function go(s, { push = true } = {}) {
  if (push && s !== step) { history.pushState(snapshot(), "", location.pathname); from = step; }
  // left open, the scenario panel pushed every later question below the fold; a scenario change (restart) keeps it
  // open, so the second choice can still be made
  if (push && s !== step) document.getElementById("lineup").open = false;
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

function slipButton(html, pressed, onclick) {
  const b = el(`<button type="button" class="slip">${html}</button>`);
  b.setAttribute("aria-pressed", String(pressed));
  b.onclick = () => {
    const i = [...b.parentNode.children].indexOf(b), was = step;
    onclick();
    if (step === was) document.querySelectorAll("#tool .slips > *")[i]?.focus(); // a redraw keeps focus on the same slip
  };
  return b;
}

function question(title, hint, { box = "slips", privacy = false } = {}) {
  const tool = document.getElementById("tool");
  tool.dataset.step = step;
  tool.innerHTML = nb(counter() +
    `<h1 tabindex="-1">${title}</h1><p class="hint">${hint}</p>` +
    // said where the test starts: a shared link lands here, and nothing else on this screen says it
    (privacy ? `<p class="privacy">Aucune donnée n'est envoyée en ligne. Vos réponses ne quittent jamais votre appareil et disparaissent quand vous fermez l'onglet.</p>` : "")) +
    `<div class="${box}" role="group" aria-label="${title}"></div><div class="actions step-actions nav"></div>`;
  return [tool.querySelector(`.${box}`), tool.querySelector(".step-actions")];
}

// Q1: one tap answers and moves on. The favourite, not the planned vote: a planned vote may already be a tactical one,
// and the result compares every vote with voting for the favourite. In the code it stays « current » / « planned ».
function pickCurrent() {
  const [slips] = question("Quel est votre candidat préféré ?", "Celui que vous aimeriez le plus voir gagner, quelles que soient ses chances.",
    { privacy: true });
  const cur = plannedId();
  const choose = (id) => () => {
    // the previous favourite counted as supported: it stays « Je soutiens » (shown, and changeable, on the next screen)
    // rather than dropping silently to « Acceptable », which hid the torn voter's real view (Dec 2026)
    if (!NO_CANDIDATE.includes(id)) state.groups[id] = SUPPORT;
    state.current = id;
    go("refuse");
  };
  for (const c of alpha()) slips.append(slipButton(slipInner(c.name), cur === c.id, choose(c.id)));
  for (const [id, label] of [["undecided", "Pas encore de préféré"], ["abstain", "Aucun : blanc ou abstention"]]) {
    const b = slipButton(`<span class="last">${label}</span>`, cur === id, choose(id));
    b.classList.add("blank", "wide");
    slips.append(b);
  }
}

// Q2: every other candidate on a row of three answers, « Acceptable » until changed. Several can be supported (they
// count as much as the favourite) or refused. The favourite is not listed: it is already supported.
const GROUP_LABELS = [[SUPPORT, "Je soutiens"], [ACCEPTABLE, "Acceptable"], [UNACCEPTABLE, "Inacceptable"]];
function pickRefused() {
  const others = NO_CANDIDATE.includes(plannedId()) ? "Que pensez-vous des candidats ?" : "Que pensez-vous des autres candidats ?";
  const [rows, act] = question(others, "Ils sont tous acceptables au départ : changez seulement ceux qui comptent pour vous.", { box: "rows" });
  for (const c of alpha().filter((x) => x.id !== plannedId())) {
    const row = el(`<div class="cand-row"><span class="name">${slipInner(c.name)}</span><div class="seg" role="group" aria-label="${c.name}"></div></div>`);
    const seg = row.querySelector(".seg");
    for (const [g, label] of GROUP_LABELS) {
      const b = el(`<button type="button" data-g="${g}">${label}</button>`);
      b.setAttribute("aria-pressed", String(groupOf(c.id) === g));
      // nothing else on screen depends on the answer: the row is updated in place, so the focus stays on the button
      b.onclick = () => {
        state.groups[c.id] = g;
        for (const x of seg.children) x.setAttribute("aria-pressed", String(x === b));
        save();
      };
      seg.append(b);
    }
    rows.append(row);
  }
  const btn = el(`<button type="button" class="btn primary">${fwd("Voir mon résultat")}</button>`);
  btn.onclick = () => go("result");
  const ret = el(`<button type="button" class="btn quiet">${BACK}</button>`);
  ret.onclick = () => back("current");
  act.append(ret, btn); // back on the left, forward on the right, on every screen
}

// ---------- the result ----------

// Whole numbers, rounded as on the main page (pctLevel): presentation only. The advice and every ▲ ▼ come from the exact
// figures, compared draw by draw: an arrow marks a measurable change, « ne change pas » one within the noise.
const pct = (p) => pctShort(p, { words: true });
const lvl = (n) => pct(n / 100);

// ▲ or ▼ alone on screen (the shape, not only the colour, says which way); read aloud as a word, since screen readers
// say « triangle noir pointant vers le haut », or nothing
const arrow = (up) => `<span aria-hidden="true">${up ? "▲" : "▼"}</span><span class="sr-only">${up ? "augmente" : "baisse"}</span>`;

// The effects of a vote, under the slip: each on its own line, today → with this vote, the direction as ▲ or ▼ (never colour alone).
// `extra`: a candidate to show on its own line, or null (the likely winner when no other line covers them).
function numbers(row, base, hasSupport, hasRefused, extra) {
  const line = (label, m, b, neutral = false) => {
    const was = pctLevel(b.p), now = pctLevel(m.p), up = m.diff > 0;
    const one = `<span class="fig">${lvl(was)} <small>sur 100</small></span></li>`;
    if (row === base) return `<li><span class="what">${label}</span>${one}`;
    // within the noise: one figure, never « 3 → 3 »
    if (!measurable(m)) return `<li><span class="what">${label} <span class="dir same">ne change pas</span></span>${one}`;
    // an acceptable candidate's chances going up or down is neither good nor bad news for the visitor: no colour
    const cls = neutral ? "" : up ? "good" : "bad";
    // measurable, but too small to move the whole number
    if (now === was) return `<li><span class="what">${label} <span class="dir ${cls}"><span aria-hidden="true">${up ? "▲" : "▼"}</span> ` +
      `${up ? "augmente" : "baisse"} un peu</span></span>${one}`;
    return `<li><span class="what">${label} <span class="dir ${cls}">${arrow(up)}</span></span>` +
      `<span class="fig">${lvl(was)} → <span class="${cls}">${lvl(now)}</span> <small>sur 100</small></span></li>`;
  };
  const items = [];
  if (hasRefused) items.push(line(`Chances d'éviter ${refusedNames()}`, avoid(row.unacc), avoid(base.unacc)));
  if (hasSupport) items.push(line(supportChance(), row.support, base.support));
  if (extra !== null) items.push(line(`Chances ${elide("que", nameOfIdx(extra))} gagne`,
    chanceOf(row.winners, base.winners, extra), chanceOf(base.winners, base.winners, extra), true));
  return `<ul class="numbers">${items.join("")}</ul>`;
}

// what the votes are compared with: the favourite, or blank when there is none
// Without a favourite, blank is the point of comparison, not a choice the visitor made.
const mine = (current) => (current === ABSTAIN ? "un vote blanc ou une abstention" : "votre candidat préféré");

// only the figure with this vote: today's is on the current vote's row, « 98 → 97 » in every row confused readers.
// The arrow marks a measurable change, so a figure can differ by rounding alone without one, or keep its figure with one.
// Only in the rows of votes that differ measurably as a whole (`row`): a lone ▲ on a vote listed after the current one,
// because its other figure drops a little, read as a better vote the tool had passed over.
// Within the noise, today's figure, as on the result's own lines (« ne change pas »).
const cell = (m, b, row) => (!measurable(m) ? lvl(pctLevel(b.p))
  : row ? `<strong class="${m.diff > 0 ? "good" : "bad"}">${lvl(pctLevel(m.p))} ${arrow(m.diff > 0)}</strong>` : lvl(pctLevel(m.p)));

function table(res, current, groups, hasSupport, hasRefused) {
  const base = res.find((r) => r.option === current);
  // groups that the advice measured, listed neutrally inside (supported, then acceptable, then by surname, blank last)
  const sorted = rankVotes(res, current, groups, (o) => (o === ABSTAIN ? Infinity : alpha().indexOf(sc().candidates[o])));
  const key = rankKey(res, current, groups), count = (k) => sorted.filter((r) => key(r) === k).length;
  // the legend says what the order is, group by group, in the order they appear
  const parts = [[4, "le vote conseillé"], [3, "les autres votes qui font mieux pour vous"],
    [2, count(2) === 1 ? (current === ABSTAIN ? "le vote blanc" : "le vôtre")
      : current === ABSTAIN ? "les votes qui ne font ni nettement mieux ni nettement moins bien, et le vote blanc"
        : "le vôtre et les votes qui ne font ni nettement mieux ni nettement moins bien"],
    [0, "les votes qui font moins bien"]]
    .filter(([k]) => count(k)).map(([, s]) => s);
  // The groups compare each vote with the current one on its value, which is exactly the sum of the figures shown
  // (2·supported + 1·acceptable = support + 1 − refused): said so, two neighbours whose rounded figures look the other
  // way round no longer read as an error.
  const on = hasSupport && hasRefused ? "la somme des deux chiffres" : "ce chiffre";
  const order = (parts.length > 1 ? `De haut en bas, comparés ${current === ABSTAIN ? "au vote blanc" : "au vôtre"} sur ${on} avant arrondi : ` +
    `${parts.join(", puis ")}. ` : "") +
    ([0, 1, 2, 3, 4].some((k) => count(k) > 1) ? `${parts.length > 1 ? "Dans chaque groupe, pas" : "Pas"} de classement : ${current === ABSTAIN ? "" : "votre candidat préféré, puis "}les candidats que vous soutenez, puis les autres par ordre alphabétique.` : "");
  const head = `<tr><th>Vote</th>${hasRefused ? `<th class='num'>Chances d'éviter ${refusedNames()}, sur 100</th>` : ""}${hasSupport ? `<th class='num'>${supportChance()}, sur 100</th>` : ""}</tr>`;
  const body = sorted.map((r) => `<tr${r.option === current ? " class='better'" : ""}><td>${r.option === ABSTAIN ? "blanc ou abstention" : nameOfIdx(r.option)}${r.option === current ? ` (${current === ABSTAIN ? "point de comparaison" : mine(current)})` : ""}</td>` +
    (hasRefused ? `<td class="num">${cell(avoid(r.unacc), avoid(base.unacc), measurable(r.score))}</td>` : "") +
    (hasSupport ? `<td class="num">${cell(r.support, base.support, measurable(r.score))}</td>` : "") + `</tr>`).join("");
  // the votes left out are named, with why: a candidate missing from « tous les votes » read as an error (user tests, Dec 2026)
  const shown = new Set(res.map((r) => r.option));
  const idx = (c) => sc().candidates.indexOf(c);
  const left = (refused) => alpha().filter((c) => !shown.has(idx(c)) && (groupOf(c.id) === UNACCEPTABLE) === refused).map((c) => c.name);
  const rare = left(false), refused = left(true), all = (xs) => listNames(xs, `${xs.slice(0, -1).join(", ")} et ${xs.at(-1)}`);
  const one = rare.length === 1, also = rare.length > 0;
  const out = (also ? `<p class="small muted">Pas dans le tableau : ${all(rare)}, qui ne ${one ? "va" : "vont"} presque jamais au second tour ` +
      `d'après les sondages. ${one ? "Ce vote a" : "Ces votes ont"} le même effet que voter blanc.</p>` : "") +
    (refused.length === 1 ? `<p class="small muted">${refused[0]}, inacceptable pour vous, ${also ? "n'y est pas non plus" : "n'est pas dans le tableau"} : ` +
      `l'outil ne conseille jamais un candidat inacceptable.</p>`
      : refused.length ? `<p class="small muted">Les candidats inacceptables pour vous ${also ? "n'y sont pas non plus" : "ne sont pas dans le tableau"} : ` +
      `l'outil ne les conseille jamais.</p>` : "");
  return `<details class="help"><summary>Comparer tous les votes</summary><p class="small muted">Chances sur 100 avec chaque vote. ▲ ou ▼ : différence mesurable, en plus ou en moins, avec ${mine(current)}, ` +
    `même quand le chiffre arrondi ne bouge pas, pour les votes qui changent nettement le résultat pour vous. ${order}</p><div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>${out}</details>`;
}


// ---------- sharing ----------

const toolUrl = () => new URL("vote.html", location.href).href; // the bare tool: the answers never leave the device

// What the visitor would post, in their own words: a paradox that makes the reader want to know why, and no name,
// since a vote is private. Nothing is previewed here: WhatsApp, X and the phone's menu show the message, editable,
// before anything is sent, and a copied message is read where it is pasted.
function message() {
  const { current, kept, small } = answer;
  const said = "D'après les sondages, ";
  if (kept && current === ABSTAIN) return `${said}aucun vote ne change nettement le second tour pour moi.`;
  if (current === ABSTAIN) return `${said}pour moi, tous les votes ne se valent pas.`;
  return said + (kept ? "mon meilleur vote au premier tour reste mon candidat préféré."
    : small ? "mon candidat préféré est presque mon meilleur vote au premier tour."
      : "mon meilleur vote au premier tour n'est pas mon candidat préféré.");
}

const ASK = "Fais le test en moins de 2 minutes !";
const shareText = (m) => nb(`${m} ${ASK}`);

// A phone shares through its own menu: people know it, and it shows their apps and recent conversations (texts and
// Messenger included, which no link reaches). A computer shows every destination at once, one click each: few people
// share at all, and hiding the choices behind a button loses some of those few. Its share menu, where there is one,
// reaches neither WhatsApp Web nor X.
// ponytail: « phone » = a share menu and a touch screen; a touch laptop counts as a phone, which is fine.
const PHONE = !!navigator.share && matchMedia("(pointer: coarse)").matches;
const link = (href, label) => `<a class="btn" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
// The networks by their logo, as on every other site (a written « X » read as « close » to older readers); the name
// stays for screen readers and in the tooltip. Paths from Simple Icons (CC0), simpleicons.org.
const LOGOS = {
  WhatsApp: "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z",
  Facebook: "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z",
  X: "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z",
};
const logoLink = (href, name) => `<a class="btn logo" href="${href}" target="_blank" rel="noopener noreferrer" aria-label="Partager sur ${name}" title="Partager sur ${name}">` +
  `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${LOGOS[name]}"/></svg></a>`;

// Plain links, so no network's script loads and nothing is sent before the visitor clicks. The picture is the link's
// own preview (og.png), which the apps show under the message.
function sharePanel() {
  const text = shareText(message()), url = toolUrl(), e = encodeURIComponent;
  if (PHONE) return `<button type="button" class="btn primary" data-act="share">Partager le test</button>`;
  // most used in France first; Facebook takes only the link (it ignores any text); « Copier » reaches Messenger, texts, mail
  return `<div class="share-links">` +
    logoLink(`https://wa.me/?text=${e(`${text} ${url}`)}`, "WhatsApp") +
    logoLink(`https://www.facebook.com/sharer/sharer.php?u=${e(url)}`, "Facebook") +
    logoLink(`https://twitter.com/intent/tweet?text=${e(text)}&url=${e(url)}`, "X") +
    `<button type="button" class="btn" data-act="copy">Copier le message</button></div>`;
}

// A reminder to take the test again with the last polls, in the visitor's own calendar: the calendar sends it, so no
// server and no address. Thursday 19:00, the evening before the blackout closes the tool (Friday 18:00).
// The Google link is built from the blackout dates; site/rappel.ics repeats the date (tests/test_model.py checks it).
// The file opens in every calendar but Google's (Apple, Outlook, Samsung…). A phone gets its own calendar directly:
// Google on Android, the file on an iPhone or iPad (which says « Macintosh »); anything else gets both.
// No « download » attribute on the file: on an iPhone it would file the event away instead of offering to add it.
function reminderPanel() {
  const at = Date.parse(summary.constants.blackout[0][0]) - 23 * 3600e3;
  if (Date.now() >= at) return "";
  // the date before the buttons, so nobody has to add the event to find out when it rings
  const paris = (o) => new Date(at).toLocaleString("fr-FR", { ...o, timeZone: "Europe/Paris" });
  const when = `<p class="small share-note">Un rappel le ${paris({ weekday: "long", day: "numeric", month: "long", year: "numeric" })} ` +
    `à ${paris({ hour: "numeric" })} (heure de Paris), dans votre agenda :</p>`;
  const utc = (t) => new Date(t).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const google = "https://calendar.google.com/calendar/render?action=TEMPLATE" +
    `&text=${encodeURIComponent("Refaire le test : votre vote peut-il changer l'élection ?")}` +
    `&dates=${utc(at)}/${utc(at + 15 * 6e4)}&details=${encodeURIComponent(`Les sondages bougent jusqu'au bout. ${toolUrl()}`)}`;
  // the screen's heading says what the reminder is for, so the phone's single button says what it does
  const ua = navigator.userAgent, label = "Ajouter à mon agenda";
  const own = !PHONE ? null : /Android/.test(ua) ? `<a class="btn primary" href="${google}" target="_blank" rel="noopener noreferrer">${label}</a>`
    : /iPhone|iPad|Macintosh/.test(ua) ? `<a class="btn primary" href="rappel.ics">${label}</a>` : null;
  // each button says what it does: « Google Agenda / Apple, Outlook » alone read as brand names (user tests, Dec 2026)
  return when + (own ?? `<div class="share-links">${link(google, "Ajouter à Google Agenda")}<a class="btn" href="rappel.ics">Ajouter à Apple, Outlook ou un autre agenda</a></div>`);
}

// ---------- after the result: share, then the calendar, then the main page ----------

// The way on: the next screen, or the closing one. It starts as a quiet « Passer », so the screen's own ask stands
// out, and turns into the gold button once the visitor has used the panel: guided, never walled (a disabled button
// would read as broken, and the site cannot know a message was sent).
const nextWay = (to, label) => `<button type="button" class="btn quiet next" data-go="${to}" data-label="${label}">${fwd("Passer")}</button>`;

// one ask per screen: its buttons in the panel, then « Retour » on the left and the way on on the right
function track(title, note, body, next) {
  const tool = document.getElementById("tool");
  tool.dataset.step = step;
  tool.innerHTML = nb(counter() + `<div class="reveal"><h1 tabindex="-1">${title}</h1><p class="note">${note}</p></div>`) +
    `<div class="share panel">${body}</div><div class="actions nav step-actions">` +
    `<button type="button" class="btn quiet" data-go="${FLOW[FLOW.indexOf(step) - 1]}">${BACK}</button>${next}</div>`;
  wire(tool);
  const way = tool.querySelector(".next");
  tool.querySelector(".share").addEventListener("click", (e) => {
    if (!e.target.closest("a, button")) return;
    way.className = "btn primary next";
    way.innerHTML = fwd(way.dataset.label);
  });
  focusHeading();
}

function shareStep() {
  if (!answer) return go("result", { push: false }); // the message is built from the result
  const next = reminderPanel() ? nextWay("remind", "Suivant") : nextWay("done", "Terminé");
  // one person in mind, described by their situation (never their views), so it reads the same for every voter
  track("Connaissez-vous quelqu'un qui devrait faire ce test ?",
    "Un proche qui hésite encore, ou qui pense que son vote ne change rien : envoyez-lui le test, il prend moins de 2 minutes.",
    // the worry at this moment is « will they see my answers? »: answered right under the buttons
    sharePanel() + `<p class="small muted share-note">Le lien envoyé ne contient pas vos réponses.</p>`, next);
}

// past the reminder's date there is nothing to add: the share screen then leads home directly
function remindStep() {
  const r = reminderPanel();
  if (!r) return go("share", { push: false });
  track("Refaites le test avant le vote",
    "Pour l'instant, place aux programmes et aux débats. Les sondages vont encore bouger : gardez-les pour la fin, " +
    "et refaites ce test juste avant l'élection.", r, nextWay("done", "Terminé"));
}

// The end of the track, outside the step count. Without it the last « Passer » landed on the main page and its
// « Faire le test », read as « start again » or « did I do something wrong ? » (user tests, Dec 2026).
function doneStep() {
  const tool = document.getElementById("tool");
  tool.dataset.step = step;
  tool.innerHTML = nb(`<div class="reveal"><h1 tabindex="-1">Merci d'avoir fait le test</h1>` +
    `<p class="note">C'est terminé. Vos réponses disparaîtront quand vous fermerez l'onglet.</p></div>`) +
    `<div class="actions center"><a class="btn primary" href="index.html">Voir où en est l'élection</a>` +
    `<button type="button" class="btn quiet" data-go="current">Modifier mes réponses</button></div>`;
  wire(tool);
  focusHeading();
}

async function share() {
  try { await navigator.share({ text: shareText(message()), url: toolUrl() }); } catch { /* menu closed */ }
}

// The clipboard can refuse (permissions, old browsers): the browser's own prompt then shows the message, selected,
// to copy by hand. The label comes back, so the button always says what it does.
async function copyMessage(e) {
  const b = e.currentTarget, all = `${shareText(message())} ${toolUrl()}`;
  const done = await navigator.clipboard?.writeText(all).then(() => true, () => false);
  if (!done) return prompt("Copiez ce message :", all);
  b.textContent = "Copié";
  setTimeout(() => { b.textContent = "Copier le message"; }, 2000);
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
  const hasSupport = groups.includes(SUPPORT);
  const hasRefused = groups.includes(UNACCEPTABLE);
  const again = `<button type="button" class="btn quiet" data-go="current">Modifier mes réponses</button>`;
  tool.dataset.step = "result";

  const allRefused = groups.every((g) => g === UNACCEPTABLE);
  if (groups.every((g) => g === groups[0])) {
    const why = allRefused ? "Tous les candidats vous sont inacceptables : quel que soit le gagnant, le résultat est le même pour vous."
      : "Vous avez mis tous les candidats dans le même groupe : tous les résultats se valent pour vous. Dites ce que vous pensez des candidats pour voir l'effet de votre vote.";
    tool.innerHTML = nb(`<div class="reveal"><h1 tabindex="-1">Aucun vote ne change le résultat pour vous</h1><p class="note">${why}</p></div>`) +
      `<div class="actions center">${allRefused ? "" : `<button type="button" class="btn primary" data-go="refuse">Donner mon avis sur les candidats</button>`}${again}</div>`;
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
  // firm only for a gain worth the name that also shows: a figure on screen moves, not only « augmente un peu »
  const moves = (m, b) => measurable(m) && pctLevel(m.p) !== pctLevel(b.p);
  const visible = (hasRefused && moves(avoid(row(o).unacc), avoid(base.unacc))) || (hasSupport && moves(row(o).support, base.support));
  const small = !kept && (row(o).score.diff < SMALL_GAP || !visible);
  // A near-tie is a fact about the best votes, not about the gain: its own line, never the « à peine » wording. It names
  // every vote the day's simulations cannot tell from the best, and gives the reason that is true for this advice:
  // the visitor's preference, or, between votes they like equally, the score's very slight lead.
  const close = kept ? [] : nearBest(res, current, groups).filter((r) => r.option !== o).map((r) => r.option);
  const pref = (x) => (x === ABSTAIN ? 0.5 : groups[x]);
  const below = close.filter((x) => pref(x) < pref(o)).length;
  const why = below === close.length ? "au vote que vous préférez"
    : below ? "au vote que vous préférez et, à préférence égale, à celui que le calcul place très légèrement devant"
      : "à celui que le calcul place très légèrement devant";
  const named = close.map((x) => (x === ABSTAIN ? "un vote blanc" : nameOfIdx(x)));
  const list = named.length > 1 ? `${named.slice(0, -1).join(", ")} et ${named.at(-1)}` : named[0];
  const tie = close.length > 0 && `<p class="small muted">${list[0].toUpperCase() + list.slice(1)} ${close.length > 1 ? "feraient" : "ferait"} ` +
    `à peu près aussi bien : le calcul ne permet pas de les départager. Le conseil va ${why}.</p>`;
  answer = { current, kept, small };

  let head, note = "";
  if (kept && current === ABSTAIN) {
    head = undecided ? "Aucun vote ne change nettement l'issue pour vous" : "Aucun vote ne change nettement le résultat";
    note = undecided ? "D'après les sondages, aucun vote ne change nettement le second tour pour vous : votez selon vos convictions."
      : "D'après les sondages, aucun vote ne change de façon mesurable le résultat pour vous.";
  } else if (kept) {
    head = "Votre meilleur vote : votre candidat préféré";
    note = "Aucun autre vote ne fait mieux pour vous de façon mesurable.";
  } else if (small) {
    head = o === ABSTAIN ? "Voter blanc ferait à peine mieux pour vous" : `Voter ${nameOfIdx(o)} ferait à peine mieux pour vous`;
    note = undecided ? "L'écart avec les autres votes est faible : à vous de voir." : `L'écart avec ${mine(current)} est faible : à vous de voir.`;
  } else {
    head = o === ABSTAIN ? "Votre meilleur vote au premier tour : blanc" : "Votre meilleur vote au premier tour";
  }
  // a switch shows its effects right under the slip: label, direction in words and colour, today → with this vote
  // the consequences of the vote, kept or not, as today → with this vote. The likely winner gets a line of their own only
  // when no other line covers them (neither a supported candidate nor a refused one): an end-state sentence such as
  // « X gagnerait le plus souvent » read as « your vote changes nothing » right under figures showing that it helps.
  const { winner } = mostLikely(row(o).winners);
  const extra = groups[winner] === SUPPORT || groups[winner] === UNACCEPTABLE ? null : winner;
  const lines = numbers(row(o), base, hasSupport, hasRefused, extra);
  const showSlip = !(kept && current === ABSTAIN);
  const slip = showSlip ? `<div class="slip result-slip${o === ABSTAIN ? " blank" : ""}">${o === ABSTAIN ? `<span class="last">Vote blanc</span>` : slipInner(nameOfIdx(o))}</div>` : "";
  const early = isEarly(summary) ? " Les sondages évolueront d'ici le vote." : "";
  // a switch says what it replaces, so the slip never reads as a confirmation of the planned vote
  const instead = kept || undecided ? "" : `<p class="instead">plutôt ${current === ABSTAIN ? "que blanc ou abstention" : elide("que", nameOfIdx(current))}</p>`;

  // a switch explains itself right under its figures, in the open: who reaches the run-off instead of whom, who wins
  // those duels, then what the figures assume. A surprising advice (vote for an opponent) otherwise reads as a broken
  // tool or a biased one, and folded, only the already suspicious opened it (user tests, Dec 2026).
  const ch = !kept && decisiveChange(data, current, o, delta);
  // the group that really moves: about a million, fewer when the planned candidate has fewer voters (a move never
  // takes more votes than a candidate has, see finalists() in vote-logic.js): its average over the simulations
  let moved = delta;
  if (current !== ABSTAIN) { moved = 0; for (let s = 0; s < data.S; s++) moved += Math.min(delta, data.r1[s * data.K + current]); moved /= data.S; }
  const people = moved * summary.electorate.expressed_r1 * summary.electorate.registered;
  const capped = people < 0.95 * BLOC_SHARE * summary.electorate.registered;
  const count = (Math.round(people / 1e4) * 1e4).toLocaleString("fr-FR");
  const group = capped ? `environ ${count} électeurs` : "environ un million d'électeurs";
  const like = `Ces chiffres valent si ${group} qui pensent comme vous font de même.`;
  const dated = `Sondages du ${frDate(summary.asof)}.${early}`;
  // the only place that explains the group, right where its size is given
  const million = `<details class="help"><summary>${capped ? "Pourquoi ce nombre d'électeurs ?" : "Pourquoi un million d'électeurs ?"}</summary>` +
    `<div><p>Une seule voix ne décide presque jamais d'une présidentielle, moins d'une fois sur dix millions. L'outil raisonne ` +
    `donc pour un groupe d'électeurs qui pensent comme vous et feraient le même choix, environ un million de personnes.` +
    // the same figure as the line above, so the reader never has to reconcile « 820 000 » with « un million »
    // moved is an average over the simulations: all the candidate's voters where they have fewer, a million elsewhere
    (capped ? ` D'après les sondages, ${nameOfIdx(current)} n'a pas toujours autant d'électeurs : le groupe compte alors tous les siens. ` +
      `En moyenne, il compte environ ${count} électeurs.` : "") + `</p></div></details>`;
  const tail = ch ? `<div class="explain">${whyText(ch, groups)}<p class="small muted">${like}</p>${million}<p class="small muted">${dated}</p></div>`
    : (kept ? "" : `<p class="small muted">${like}</p>${million}`) + `<p class="small muted">${dated}</p>`;

  tool.innerHTML = nb(counter() + `<div class="reveal"><h1 tabindex="-1">${head}</h1>${slip}${instead}` +
    (note ? `<p class="note">${note}</p>` : "") + lines + (tie || "") + tail + `</div>`) +
    `<div class="actions nav step-actions"><button type="button" class="btn quiet" data-go="refuse">${BACK}</button>` +
    `<button type="button" class="btn primary" data-go="share">${fwd("Suivant")}</button></div>`;

  document.getElementById("detail-body").innerHTML = nb(listedLines() + table(res, current, groups, hasSupport, hasRefused));
  detail.hidden = false;
  wire(tool);
  // the strip goes under « Voir le détail », so it stays pinned at the bottom while the detail is read too, and
  // « Suivant » is right there at its end (render() takes it away again)
  detail.after(tool.querySelector(".step-actions"));
  focusHeading();
}

// Why the advice, in two steps a reader can check on the home page: how the newcomer's run-off chances move and whom
// they most often push out, then who wins each of the two duels (the second step only when both duels were polled).
// Before → after, never the gain alone: « 20 fois sur 100 » on its own read as a total. Always in the visitor's own
// terms: a duel is compared only when the comparison argues for the vote, never one whose better side they refuse.
function whyText(ch, groups) {
  const E = nameOfIdx(ch.entered), L = nameOfIdx(ch.left), refusedL = groups[ch.left] === UNACCEPTABLE;
  // « before » is the home page's figure, so the two pages never disagree: the browser's copy of the simulations is
  // rounded, which moves a few ties (26,49 here against 26,53 there read « 26 » and « 27 »). The gain stays the paired one.
  const before = sc().candidates[ch.entered].p_qualify, after = before + ch.after - ch.before;
  const move = pct(before) === pct(after) ? "augmenteraient un peu" : `passeraient de ${pct(before)} à ${pct(after)} sur 100`;
  const first = `<p>Avec ce choix, les chances ${elide("de", E)} d'aller au second tour ${move}, le plus souvent en y prenant ` +
    `la place ${elide("de", L)}${refusedL ? ", inacceptable pour vous" : ""}.`;
  const ids = sc().candidates.map((c) => c.id);
  // P(a wins a vs b) as published on the home page; null when that duel was never polled
  const wins = (a, b) => {
    const d = sc().duels.find((x) => (x.a === ids[a] && x.b === ids[b]) || (x.a === ids[b] && x.b === ids[a]));
    return !d || d.unpolled || d.p_a === null ? null : d.a === ids[a] ? d.p_a : 1 - d.p_a;
  };
  const st = ch.stayed, S = st === null ? null : nameOfIdx(st);
  const pE = S && wins(st, ch.entered), pL = S && wins(st, ch.left); // how often S wins each duel
  if (pE === null || pL === null || !S) return first + "</p>";
  const said = " D'après les sondages, ";
  // the refused candidate leaving is the benefit; when the one who stays is refused too, how often the newcomer beats them
  if (refusedL) return first + (groups[st] === UNACCEPTABLE ? `${said}face à ${S}, ${E} gagnerait ${pct(1 - pE)} fois sur 100.` : "") + "</p>";
  // the two duels, from the side the visitor cares about, only when the newcomer's duel is the better one for them
  const value = (x, p) => groups[st] * p + groups[x] * (1 - p);
  if (value(ch.entered, pE) <= value(ch.left, pL)) return first + "</p>";
  if (groups[st] < Math.max(groups[ch.entered], groups[ch.left])) {
    return first + (pct(1 - pE) !== pct(1 - pL) && pE < pL
      ? `${said}face à ${S}, ${E} gagnerait ${pct(1 - pE)} fois sur 100, et ${L} ${pct(1 - pL)} fois sur 100.` : "") + "</p>";
  }
  return first + (pct(pE) !== pct(pL) && pE > pL
    ? `${said}${S} gagnerait ${pct(pE)} fois sur 100 contre ${E}, et ${pct(pL)} fois sur 100 contre ${L}.` : "") + "</p>";
}

function wire(box) {
  for (const b of box.querySelectorAll("[data-go]")) b.onclick = () => back(b.dataset.go);
  box.querySelector("[data-act=share]")?.addEventListener("click", share);
  box.querySelector("[data-act=copy]")?.addEventListener("click", copyMessage);
}

// Another list of candidates is another test: the answers are wiped and it starts again at question 1, in place of
// the current step, so « back » never shows answers given about another list.
// ponytail: no carry-over (Le Pen → Bardella), one rule instead of a mapping to maintain.
function restart(s) {
  scen = s;
  state.groups = {};
  state.current = "";
  from = null;
  go("current", { push: false });
  loadData(scen).catch(() => {});
}

function render() {
  save();
  document.querySelector("main > .step-actions")?.remove(); // the result's strip, moved out of #tool
  renderStatus(summary);
  scenarioTabs(document.getElementById("scenarios"), summary, scen, restart);
  if (step !== "result") document.getElementById("detail").hidden = true;
  if (step === "current") return pickCurrent();
  if (step === "refuse") return pickRefused();
  if (step === "share") return shareStep();
  if (step === "remind") return remindStep();
  if (step === "done") return doneStep();
  document.getElementById("caveat").innerHTML = caveat(summary);
  renderResult();
}

renderStatus(summary);
if (firstRoundOver(summary)) {
  document.getElementById("tool").innerHTML = `<p class="box">Le premier tour est passé. Cet outil comparait les votes possibles ` +
    `au premier tour ; il n'a plus d'objet pour le second. <a href="index.html">Retour à l'accueil</a>.</p>`;
} else if (inBlackout(summary)) {
  document.getElementById("tool").innerHTML = BLACKOUT; // before the questions, not after them
} else {
  document.getElementById("lineup").hidden = false;
  render();
  loadData(scen).catch(() => {}); // download the simulations while the questions are read
  // back and forward move between the steps; the answers stay as they are now
  addEventListener("popstate", (e) => {
    step = e.state?.step ?? "current";
    from = e.state?.from ?? null;
    document.getElementById("lineup").open = false;
    focusPending = true;
    render();
    window.scrollTo(0, 0);
    focusHeading();
  });
}
