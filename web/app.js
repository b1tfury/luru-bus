import { open } from "./engine.js";
import { BusMap, wx, wy } from "./map.js";

// The build makes one file of these modules, and the worker below runs that same file.
const PAGE = typeof document !== "undefined";

const $ = (id) => document.getElementById(id);
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CLASS = ["", "Express", "AC Vajra", "AC Airport", "Express", "AC Vajra"];
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

let engine, t, map, chart, fresh = null;
const state = { from: -1, to: -1, day: 0, at: 0, live: true };

/** The time in Bengaluru, whatever the phone is set to: [day with Monday 0, seconds]. */
function clock() {
  const [d, s] = moment();
  return [d, s - s % 60];
}
function moment() {
  const ms = Date.now() + 5.5 * 3600e3;
  return [(Math.floor(ms / 864e5) + 3) % 7, ms % 864e5 / 1000];
}

/* Playing the day: two minutes of timetable pass each second. */
const PACE = 120;
let run = null;
function playing() {
  const s = run.at + (performance.now() - run.since) / 1000 * PACE;
  return [(run.day + Math.floor(s / 86400)) % 7, s % 86400];
}
/** The moment whose buses the map shows, or nothing while it shows a journey. */
function shown() {
  if (run) {
    const [d, s] = playing(), text = hm(s);
    if ($("clock").firstChild?.data !== text) $("clock").replaceChildren(text, el("small", { textContent: `${DAYS[d]}, by the timetable` }));
    return [d, s];
  }
  return map.trip ? null : state.live ? moment() : [state.day, state.at];
}
function play() {
  if (run) { [state.day, state.at] = playing(); state.at -= state.at % 60; state.live = false; run = null; }
  else {
    run = { day: state.day, at: state.at, since: performance.now() };
    if (!wide.matches) $("sheet").classList.add("low");
  }
  map.playing = !!run;
  $("clock").hidden = !run;
  $("play").setAttribute("aria-pressed", !!run);
  $("play").setAttribute("aria-label", run ? "Stop at this time" : "Play the day: watch the buses move");
  if (run) map.beat(); else { tick(); search(); }
}
const hm = (s) => { const x = ((Math.floor(s / 60) % 1440) + 1440) % 1440; return String(Math.floor(x / 60)).padStart(2, "0") + ":" + String(x % 60).padStart(2, "0"); };
const time = (s) => el("time", {}, ...(s >= 86400 ? [el("small", { textContent: DAYS[(state.day + 1) % 7].slice(0, 3) })] : []), hm(s));
const wide = PAGE && matchMedia("(min-width: 700px), (min-width: 540px) and (max-height: 480px)");
const mins = (s) => Math.max(1, Math.round(s / 60));
const span = (s) => { const m = mins(s); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** A name that tells apart places that share one: the nearest locality on the map. */
function near(s) {
  const x = wx(t.stLon[s]), y = wy(t.stLat[s]);
  let best = Infinity, name = "";
  for (let i = 0; i < chart.places; i++) {
    const d = Math.hypot(wx(chart.pLon[i] * chart.grid) - x, wy(chart.pLat[i] * chart.grid) - y);
    if (d < best) { best = d; name = chart.name(i); }
  }
  return name;
}

const plate = (p) => el("span", { className: "plate", textContent: t.routeName(t.paRoute[p]) });
function kind(p) {
  const bits = t.rtClass[t.paRoute[p]];
  const i = [3, 2, 5, 4, 1].find((b) => bits >> b & 1);
  return i && !(bits & 1) ? [el("span", { className: "tag", textContent: CLASS[i] })] : [];
}
const last = (p) => t.stopName(t.sqStop[t.paSeq[p + 1] - 1]);

/** Bus ID: route, direction and the time the trip starts, plus a letter if two trips share all three. */
function busId(p, trip) {
  const r = t.paRoute[p], dir = t.paDir[p], start = t.trStart[trip];
  let same = 0;
  for (let q = 0; q < t.patterns && q <= p; q++) {
    if (t.paRoute[q] !== r || t.paDir[q] !== dir) continue;
    for (let i = t.paTrip[q]; i < t.paTrip[q + 1] && i < trip; i++) if (t.trStart[i] === start) same++;
  }
  return `${t.routeName(r)}/${dir ? "B" : "A"}/${hm(start * 60).replace(":", "")}${same ? String.fromCharCode(97 + same) : ""}`;
}

const caution = () => el("p", { className: "note", textContent: "These are timetable times, not live ones. BMTC sets the time each bus leaves its first stop. Times at later stops are its estimates at a steady speed, so allow for traffic." });

function about() {
  const d = String(t.date), when = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6)));
  const p = el("p", { className: "note" });
  p.append(`Timetable of ${when.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}. Public holidays are not marked. Data: `,
    el("a", { href: "https://github.com/Vonter/bmtc-gtfs", textContent: "bmtc-gtfs" }), " from Namma BMTC, and map © ",
    el("a", { href: "https://www.openstreetmap.org/copyright", textContent: "OpenStreetMap contributors" }), ", Overture Maps Foundation. Both under the ",
    el("a", { href: "https://opendatacommons.org/licenses/odbl/1-0/", textContent: "ODbL" }), ". Not an official BMTC app.");
  return p;
}

function show(...nodes) { $("out").replaceChildren(...(fresh ? [fresh] : []), ...nodes); $("out").scrollTop = 0; }

function home() {
  map.journey(null);
  show(el("p", { className: "note", textContent: `Pick two stops to see the next buses between them, or tap a stop on the map. ${t.stops.toLocaleString("en-IN")} stops and ${t.trips.toLocaleString("en-IN")} trips are stored on this device. The moving dots are buses where the timetable puts them, not live. Press play on the map to watch a whole day.` }), about());
}

function row(j, first) {
  const [l] = j.legs, b = el("button", { type: "button", className: first ? "bus next" : "bus" });
  const wait = l.dep - state.at;
  const bits = [];
  if (j.walkIn) bits.push(`walk ${mins(j.walkIn)} min to ${t.stopName(t.sqStop[l.on])}`);
  if (j.legs.length > 1) bits.push("change at " + j.legs.slice(1).map((x) => t.stopName(t.sqStop[x.on])).join(", then "));
  else bits.push("towards " + last(l.pattern));
  if (j.walkOut) bits.push(`walk ${mins(j.walkOut)} min at the end`);
  b.append(time(l.dep),
    el("span", { className: "plates" }, ...j.legs.flatMap((x) => [plate(x.pattern), ...kind(x.pattern)])),
    el("span", { className: "end", textContent: `arrives ${hm(j.arrive)}` }));
  const sub = el("span", { className: "sub" });
  if (state.live && wait < 5400) sub.append(el("span", { className: "soon", textContent: wait < 60 ? "due now" : `in ${mins(wait)} min` }), " · ");
  const text = `${span(j.arrive - j.leave)}, ${bits.join(", ")}`;
  sub.append(text);
  b.append(sub);
  b.onclick = () => detail(j);
  return b;
}

function search() {
  save();
  if (state.from < 0 || state.to < 0) return state.from >= 0 ? board(state.from) : home();
  if (state.from === state.to) { map.journey(null); return show(el("p", { className: "note", textContent: "From and To are the same place. Pick another stop." })); }
  const all = engine.plan(state.from, state.to, state.day, state.at);
  const direct = all.filter((j) => j.legs.length === 1);
  const seen = new Set();
  const change = all.filter((j) => j.legs.length > 1).filter((j) => { const k = j.leave + "," + j.arrive; return !seen.has(k) && seen.add(k); });
  const title = (s) => el("h2", { textContent: s });
  const when = `${DAYS[state.day]} from ${hm(state.at)}`;
  if (!all.length) {
    map.journey(null);
    return show(el("p", { className: "note", textContent: `No way there with up to three buses, ${when}. Try a bigger stop nearby or another time.` }), about());
  }
  const out = [];
  if (direct.length) out.push(title(`Direct buses, ${when}`), ...direct.slice(0, 20).map((j, i) => row(j, !i)));
  else out.push(el("p", { className: "note", textContent: "No bus goes straight there in the next 24 hours." }));
  if (change.length) out.splice(direct.length ? Math.min(4, out.length) : out.length, 0, title(direct.length ? "Sooner with a change" : `With a change, ${when}`), ...change.slice(0, 4).map((j, i) => row(j, !i && !direct.length)), ...(direct.length > 3 ? [title("More direct buses")] : []));
  show(...out, caution(), about());
  map.journey(direct[0] ?? change[0], state.from, state.to);
}

function detail(j) {
  const back = el("button", { type: "button", className: "back", textContent: "‹ All buses", onclick: () => (j.board ? board(j.board) : search()) });
  const out = [back];
  if (j.walkIn) out.push(el("p", { className: "walk", textContent: `Walk ${mins(j.walkIn)} min to ${t.stopName(t.sqStop[j.legs[0].on])}.` }));
  j.legs.forEach((l, i) => {
    if (i) {
      const a = t.sqStop[j.legs[i - 1].off], b = t.sqStop[l.on];
      out.push(el("p", { className: "walk", textContent: `Change${a === b ? "" : `: walk to ${t.stopName(b)}`}. ${span(l.dep - j.legs[i - 1].arr)} until the next bus.` }));
    }
    const base = l.dep - t.cum[l.on], list = el("ol", { className: "stops" });
    for (let q = l.on; q <= l.off; q++) {
      list.append(el("li", { className: q === l.on || q === l.off ? "key" : "" }, el("span", { textContent: hm(base + t.cum[q]) }), el("span", { textContent: t.stopName(t.sqStop[q]) })));
    }
    const start = t.sqStop[t.paSeq[l.pattern]];
    out.push(el("section", { className: "leg" },
      el("header", {}, plate(l.pattern), ...kind(l.pattern), el("span", { textContent: "to " + last(l.pattern) })),
      el("p", { className: "sub", textContent: `Bus ID ${busId(l.pattern, l.trip)}. Leaves ${t.stopName(start)} at ${hm(t.trStart[l.trip] * 60)}.` }), list));
  });
  if (j.walkOut) out.push(el("p", { className: "walk", textContent: `Walk ${mins(j.walkOut)} min to ${t.stopName(state.to)}.` }));
  show(...out, caution());
  map.journey(j, state.from, state.to);
}

function board(place) {
  const rows = engine.board(place, state.day, state.at);
  map.journey(null);
  const set = (k) => () => { state[k] = place; $(k).value = t.stopName(place); search(); };
  const codes = [];
  for (let s = 0; s < t.stops; s++) if (t.place[s] === place) codes.push(t.stopId(s));
  show(el("h2", { textContent: t.stopName(place) }),
    el("p", { className: "sub", textContent: `Stop ID ${codes.join(", ")}` }),
    el("div", { className: "pair" }, el("button", { type: "button", textContent: "From here", onclick: set("from") }), el("button", { type: "button", textContent: "To here", onclick: set("to") })),
    ...(rows.length ? [] : [el("p", { className: "note", textContent: "No buses leave here in the next 24 hours." })]),
    ...rows.map((r, i) => {
      const b = el("button", { type: "button", className: i ? "bus" : "bus next" }), end = t.paSeq[r.pattern + 1] - 1;
      const wait = r.dep - state.at;
      b.append(time(r.dep), el("span", { className: "plates" }, plate(r.pattern), ...kind(r.pattern)),
        el("span", { className: "end soon", textContent: state.live && wait < 5400 ? (wait < 60 ? "due now" : `in ${mins(wait)} min`) : "" }), el("span", { className: "sub", textContent: "towards " + last(r.pattern) }));
      b.onclick = () => detail({ board: place, walkIn: 0, walkOut: 0, legs: [{ pattern: r.pattern, trip: r.trip, on: r.on, off: end, dep: r.dep, arr: r.dep + t.cum[end] - t.cum[r.on] }] });
      return b;
    }), caution());
}

/* Choosing a stop */
let field = null, picks = [], chosen = 0;
function suggest(input) {
  field = input;
  const q = input.value.trim();
  picks = q ? engine.find(q).slice(0, 20) : [];
  chosen = 0;
  const names = picks.map((s) => t.stopName(s));
  $("hits").replaceChildren(...picks.map((s, i) => {
    const twin = names.filter((n) => n === names[i]).length > 1;
    const li = el("li", { id: "hit" + i, role: "option" }, el("b", { textContent: names[i] }), el("small", { textContent: `${twin ? "near" : "in"} ${near(s)} · ID ${t.stopId(s)}` }));
    li.setAttribute("aria-selected", i === 0);
    li.onpointerdown = (e) => e.preventDefault();
    li.onclick = () => pick(s);
    return li;
  }));
  if (q && !picks.length) $("hits").append(el("li", { textContent: "No stop matches. Check the spelling, or try a nearby landmark." }));
  $("hits").hidden = !q;
  $("out").hidden = !!q;
  input.setAttribute("aria-expanded", !!q);
  if (picks.length) input.setAttribute("aria-activedescendant", "hit0"); else input.removeAttribute("aria-activedescendant");
}
function closeHits() {
  $("hits").hidden = true; $("out").hidden = false;
  for (const k of ["from", "to"]) {
    $(k).setAttribute("aria-expanded", false);
    $(k).removeAttribute("aria-activedescendant");
    $(k).value = state[k] < 0 ? "" : t.stopName(state[k]);
  }
  $("sheet").classList.remove("full");
}
function pick(s) {
  const k = field.id;
  state[k] = s;
  closeHits();
  if (k === "from" && state.to < 0) { $("to").focus(); search(); } else { field.blur(); search(); }
}
function choose(step) {
  if (!picks.length) return;
  $("hit" + chosen).setAttribute("aria-selected", false);
  chosen = (chosen + step + picks.length) % picks.length;
  const li = $("hit" + chosen);
  li.setAttribute("aria-selected", true); li.scrollIntoView({ block: "nearest" });
  field.setAttribute("aria-activedescendant", li.id);
}

/* Time */
function tick() {
  if (state.live) [state.day, state.at] = clock();
  $("day").value = state.day; $("time").value = hm(state.at);
  $("now").setAttribute("aria-pressed", state.live);
}

/* The address holds the question, so a search can be shared or bookmarked. */
function save() {
  const q = new URLSearchParams();
  if (state.from >= 0) q.set("from", t.stopId(state.from));
  if (state.to >= 0) q.set("to", t.stopId(state.to));
  if (!state.live) { q.set("day", DAYS[state.day].slice(0, 3).toLowerCase()); q.set("at", hm(state.at)); }
  history.replaceState(null, "", "#" + q);
}
function restore() {
  const q = new URLSearchParams(location.hash.slice(1));
  for (const k of ["from", "to"]) {
    const s = q.get(k) ? t.stopById(q.get(k).toUpperCase()) : -1;
    state[k] = s < 0 ? -1 : t.place[s];
    $(k).value = s < 0 ? "" : t.stopName(s);
  }
  const d = DAYS.findIndex((n) => n.slice(0, 3).toLowerCase() === q.get("day")), m = /^(\d\d):(\d\d)$/.exec(q.get("at") ?? "");
  state.live = !(d >= 0 && m);
  if (!state.live) { state.day = d; state.at = m[1] * 3600 + m[2] * 60; }
}

function pad() { map.pad = wide.matches ? 0 : Math.min($("sheet").offsetHeight, innerHeight * 0.75); }

/** Unpacked data from an earlier visit, or a fresh unpacking that is then kept. */
async function unpacked(bytes) {
  const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  const parts = ["arena", "index", "chart"], url = (p) => `unpacked/${id}/${p}`;
  const store = await caches.open("unpacked").catch(() => null);
  if (store) {
    const got = await Promise.all(parts.map((p) => store.match(url(p))));
    if (got.every(Boolean)) return Object.fromEntries(await Promise.all(got.map(async (r, i) => [parts[i], new Int32Array(await r.arrayBuffer())])));
  }
  const saved = await new Promise((ok, no) => {
    const w = new Worker("app.js", { type: "module" });
    w.onmessage = ({ data }) => { w.terminate(); data.saved ? ok(data.saved) : no(new Error(data.error)); };
    w.onerror = no;
    w.postMessage(bytes);
  });
  if (store) (async () => {
    for (const k of await store.keys()) await store.delete(k);
    for (const p of parts) await store.put(url(p), new Response(saved[p]));
  })().catch(() => {});
  return saved;
}

async function start() {
  const res = await fetch("bus.wasm");
  if (!res.ok) throw new Error(`the timetable file answered ${res.status}`);
  const bytes = await res.arrayBuffer();
  engine = await open(bytes, await unpacked(bytes));
  t = engine.t;
  $("day").append(...DAYS.map((d, i) => el("option", { value: i, textContent: d })));
  map = new BusMap($("map"), engine, { onStop: (s) => { closeHits(); board(t.place[s]); } });
  chart = map.c;
  map.now = shown;
  pad();
  restore(); tick(); search();
  wire();
}

function wire() {
  for (const k of ["from", "to"]) {
    const i = $(k);
    i.onfocus = () => { i.select(); if (!wide.matches) $("sheet").classList.add("full"); };
    i.oninput = () => { if (!i.value.trim()) state[k] = -1; suggest(i); };
    i.onkeydown = (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); choose(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); choose(-1); }
      else if (e.key === "Escape") { closeHits(); i.blur(); }
      else if (e.key === "Enter") { e.preventDefault(); if (!$("hits").hidden && picks.length) pick(picks[chosen]); else i.blur(); }
    };
    i.onblur = () => setTimeout(() => { if (!["from", "to"].includes(document.activeElement?.id)) closeHits(); }, 150);
  }
  $("ask").onsubmit = (e) => e.preventDefault();
  $("swap").onclick = () => { [state.from, state.to] = [state.to, state.from]; closeHits(); search(); };
  $("now").onclick = () => { state.live = true; tick(); search(); };
  $("day").onchange = () => { state.live = false; state.day = +$("day").value; tick(); search(); };
  $("time").onchange = () => { const v = $("time").value; if (!v) return tick(); state.live = false; state.at = v.slice(0, 2) * 3600 + v.slice(3, 5) * 60; tick(); search(); };
  $("grip").onclick = () => {
    const low = $("sheet").classList.toggle("low");
    $("grip").setAttribute("aria-expanded", !low);
    $("grip").setAttribute("aria-label", low ? "Show more buses" : "Show more of the map");
  };
  $("sheet").addEventListener("transitionend", () => { if (!$("sheet").classList.contains("full")) { pad(); map.draw(); } });
  $("locate").onclick = () => navigator.geolocation.getCurrentPosition(({ coords: c }) => {
    const x = wx(c.longitude * 1e5), y = wy(c.latitude * 1e5);
    map.me = [x, y];
    let best = -1, d = Infinity;
    for (let s = 0; s < t.stops; s++) { const e = Math.hypot(wx(t.stLon[s]) - x, wy(t.stLat[s]) - y); if (e < d) { d = e; best = s; } }
    if (d > 5000) return show(el("p", { className: "note", textContent: "You are more than 5 km from any BMTC stop. Type a stop name instead." }));
    state.from = t.place[best]; closeHits(); search();
    if (state.to < 0) map.fit([[x, y]]);
  }, () => show(el("p", { className: "note", textContent: "This device did not share its location. Allow location for this page, or type a stop name." })), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  $("play").onclick = play;
  $("in").onclick = () => map.zoom(1.6); $("less").onclick = () => map.zoom(1 / 1.6);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => map.theme());
  addEventListener("resize", () => { pad(); map.draw(); });
  addEventListener("hashchange", () => { restore(); tick(); search(); });
  document.addEventListener("visibilitychange", () => {
    map.beat();
    if (!document.hidden && state.live && !$("out").querySelector(".back")) { tick(); search(); } });
}

/** Says when a newer timetable has been downloaded and waits for a tap to use it. */
function updates() {
  if (!("serviceWorker" in navigator)) return;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js").then((reg) => {
    const offer = () => {
      if (!reg.waiting || !had) return;
      fresh = el("button", { id: "fresh", type: "button", textContent: "New timetable downloaded. Tap to use it.", onclick: () => reg.waiting.postMessage("update") });
      $("out").prepend(fresh);
    };
    offer();
    reg.addEventListener("updatefound", () => reg.installing?.addEventListener("statechange", offer));
  });
  if (had) navigator.serviceWorker.addEventListener("controllerchange", () => location.reload());
}

if (PAGE) {
  start().catch((e) => {
    console.error(e);
    $("out").replaceChildren(el("p", { className: "note", textContent: `The timetable could not be opened (${e.message}). Check your connection and reload the page.` }));
  });
  updates();
} else {
  // Unpacks the timetable away from the page, so the page stays responsive the first time.
  onmessage = async ({ data }) => {
    try {
      const saved = (await open(data)).save();
      postMessage({ saved }, Object.values(saved).map((v) => v.buffer));
    } catch (e) { postMessage({ error: String(e) }); }
  };
}
