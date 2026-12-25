import { open } from "./engine.js";
import { createMap, M, wx, wy } from "./map.js";

// The build makes one file of these modules, and the worker below runs that same file.
const PAGE = typeof document !== "undefined";

const $ = (id) => document.getElementById(id);
const DAYS = "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ");
const ends = ["from", "to"];
const small = (...kids) => el("small", {}, ...kids);
const CLASS = ["", "Express", "AC Vajra", "AC Airport", "Express", "AC Vajra"];
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

let engine, t, map, chart, fresh, cached;
const state = { from: -1, to: -1, day: 0, at: 0, current: true };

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
  const [d, s] = run ? playing() : state.current ? moment() : [state.day, state.at];
  const label = DAYS[d].slice(0, 3) + " " + hm(s);
  if ($("clock").textContent !== label) $("clock").textContent = label;
  return map.preview || (!run && map.trip) ? null : [d, s];
}
// Playback is a map preview. Its clock never becomes the departure time.
function play() {
  run = run ? null : { ...state, since: performance.now() };
  map.playing = !!run;
  $("play").ariaPressed = !!run;
  map.beat();
}
const hm = s => new Date(s * 1000).toISOString().slice(11, 16);
const time = (s) => el("time", {}, hm(s), s >= 86400 ? small(" +1d") : "");
const mins = (s) => Math.max(1, Math.round(s / 60)) + " min";
const name = s => t.stopName(s).replace("(", " (");
const button = (className, onclick, ...kids) => el("button", {className, onclick}, ...kids);
const note = (...kids) => el("p", {}, ...kids);
const title = text => el("h2", {}, text);
const sheet = () => $("sheet").classList;

function nearest(x, y, lon, lat, grid = 1) {
  let best = -1, distance = Infinity;
  for (let i = 0; i < lon.length; i++) {
    const d = Math.hypot(wx(lon[i] * grid) - x, wy(lat[i] * grid) - y);
    if (d < distance) { distance = d; best = i; }
  }
  return [best, distance];
}

/** A name that tells apart places that share one: the nearest locality on the map. */
function near(s) {
  const [i] = nearest(wx(t.stLon[s]), wy(t.stLat[s]), chart.pLon, chart.pLat, chart.grid);
  return chart.name(i);
}

function badges(p) {
  const bits = t.rtClass[t.paRoute[p]];
  const i = [3, 2, 5, 4, 1].find((b) => bits >> b & 1);
  const tags = [el("span", { className:"plate" }, t.routeName(t.paRoute[p]))];
  if (i && !(bits & 1)) tags.push(el("span", { className:"tag" }, CLASS[i]));
  return tags;
}
const terminal = p => t.sqStop[t.paSeq[p + 1] - 1];
const last = p => name(terminal(p));

/** Bus ID: route, direction and the time the trip starts, plus a letter if two trips share all three. */
function busId(p, trip) {
  const r = t.paRoute[p], dir = t.paDir[p], start = t.trStart[trip];
  let same = 0;
  for (let q = 0; q <= p; q++) {
    if (t.paRoute[q] !== r || t.paDir[q] !== dir) continue;
    for (let i = t.paTrip[q]; i < t.paTrip[q + 1] && i < trip; i++) if (t.trStart[i] === start) same++;
  }
  return `${t.routeName(r)}/${dir ? "B" : "A"}/${hm(start * 60).replace(":", "")}${same ? String.fromCharCode(97 + same) : ""}`;
}

const link = (url, label) => el("a", {href:"https://" + url, target:"_blank", rel:"noreferrer"}, label);
function about() {
  return el("details", {}, el("summary", {}, "Timetable & credits"),
    note("BMTC timetable · " + String(t.date).replace(/(....)(..)(..)/, "$1-$2-$3") +
      ". Later stops are estimates. Public holidays are not marked. Buses are simulated, not live."),
    note(link("github.com/Vonter/bmtc-gtfs","bmtc-gtfs"), " · © ", link("www.openstreetmap.org/copyright","OpenStreetMap contributors"), " · ",
      link("overturemaps.org/","Overture Maps Foundation"), " · ", link("opendatacommons.org/licenses/odbl/1-0/","ODbL"), ". Not an official BMTC app."));
}
// Estimate access to the physical stop, even when the board groups both directions.
// Use the planner's detour and speed assumptions (src/index.blood). Only an
// explicit click opens directions, with the stop as the sole coordinate.
function walk(s, prefix = "") {
  const lat = t.stLat[s], lon = t.stLon[s];
  const m = map.me && M * Math.hypot(wx(lon) - map.me[0], wy(lat) - map.me[1]);
  const estimate = map.accuracy <= 100 && m > map.accuracy && m <= 2000;
  return small(el("b", {}, prefix, name(s)),
    ...(estimate ? [el("br"), Math.round(m) + " m direct · ~" + mins(m * 1.3 / 1.2) + " walk from you"] : []),
    link("www.google.com/maps/dir/?api=1&travelmode=walking&destination=" + lat / 1e5 + "%2C" + lon / 1e5, "Walk with Google Maps ↗"));
}
function show(...nodes) {
  $("out").replaceChildren(...(fresh ? [fresh] : []),
    button("locate", locate, state.from < 0 ? "Use my location" : "Near me"), ...nodes, about());
  $("out").scrollTop = 0;
  $("grip").dataset.label = $("out").querySelector(".plate")?.textContent || "Bus search";
}

let recent = [];
function remember(s) {
  recent = [s, ...recent.filter(n => n !== s)].slice(0, 4);
  try { localStorage.luruStops = recent.map(t.stopId); } catch {}
}
function home() {
  map.journey(null);
  // Weight counts scheduled calls at each place, not passenger traffic.
  const major = Array.from(t.weight.keys()).sort((a, b) => t.weight[b] - t.weight[a]);
  const shortcuts = stops => stops.map(s => button("shortcut", () => pick(s, "from"), name(s), small(near(s))));
  show(
    ...(recent.length ? [title("Recent stops"), ...shortcuts(recent)] : []),
    title("Major stops"), ...shortcuts(major.filter(s => !recent.includes(s)).slice(0, 6)));
}

function row(j, first) {
  // Board rows start at the bus stop. A journey may start earlier on foot.
  const [l] = j.legs, leave = j.leave ?? l.dep, wait = leave - state.at;
  const board = j.leave == null;
  const info = [];
  if (state.current && wait < 5400) info.push(wait < 60 ? "<1 min" : "in " + mins(wait));
  if (j.walkIn) info.push(`Walk ${mins(j.walkIn)} to ${name(t.sqStop[l.on])} · Board ${hm(l.dep)}`);
  if (j.legs.length > 1) info.push("Change at " + j.legs.slice(1).map(x => name(t.sqStop[x.on])).join(", "));
  else if (board || t.place[terminal(l.pattern)] !== state.to) info.push("To " + last(l.pattern));
  else info.push((l.off - l.on) + " stops");
  if (j.walkOut) info.push("Walk " + mins(j.walkOut));
  return button(first ? "bus next" : "bus", e => detail(j, returnToList(e.currentTarget)),
    el("div", {}, time(leave), ...(board ? [] : [" → ", time(j.arrive), small(mins(j.arrive - j.leave))])),
    el("strong", {}, ...j.legs.flatMap(x => badges(x.pattern)),
      small(info.join(" · "))));
}

function statusLabel() {
  $("status").textContent = cached && state.from < 0 ? "Offline ready" : "Scheduled";
}

// A tapped map stop can have a board of its own while the search stays intact.
let boardPlace, inDetail;
function returnToList(target) {
  const out = $("out"), scroll = out.scrollTop;
  const buttons = out.getElementsByTagName("button");
  const index = [...buttons].indexOf(target);
  return () => {
    search(boardPlace);
    out.scrollTop = scroll;
    buttons[index]?.focus();
  };
}

function refresh() {
  if (document.hidden || !state.current || inDetail || !$("hits").hidden) return;
  const [day, at] = clock();
  if (day === state.day && at === state.at) return;
  if (state.from < 0) {
    state.day = day;
    state.at = at;
    updateTime();
  } else returnToList(document.activeElement)();
}

function updateTime() {
  $("departure").textContent = (state.current ? "Now" : DAYS[state.day].slice(0, 3)) + " · " + hm(state.at);
}

function search(place) {
  inDetail = false;
  boardPlace = place;

  if (state.current) [state.day, state.at] = clock();
  save();
  closeHits();
  sheet().toggle("compact", state.from >= 0);
  statusLabel();
  updateTime();
  const { from, to, day, at } = state;
  if (from < 0) return home();
  if (place != null || to < 0) return showBoard(place ?? from);
  const all = from === to ? [] : engine.plan(from, to, day, at);
  if (!all.length) {
    map.journey(null);
    return show(note(from === to ? "Choose two different stops." : "No trip with up to 3 buses. Try another time."));
  }
  const direct = all.filter(j => j.legs.length === 1);
  const seen = new Set();
  const change = all.filter(j => {
    const k = j.leave + "," + j.arrive;
    return j.legs.length > 1 && !seen.has(k) && seen.add(k);
  }).slice(0, 4);
  const best = direct[0] ?? change[0];
  const rows = list => list.map(j => row(j, j === best));
  const out = direct.length ? [title("Direct buses"), ...rows(direct.slice(0, 3))] : [note("No direct buses in the next 24 hours.")];
  if (change.length) out.push(title("With changes"), ...rows(change));
  if (direct.length > 3 && change.length) out.push(title("More direct buses"));
  out.push(...rows(direct.slice(3, 20)));
  show(...out);
  map.journey(best, from, to);
}

function detail(j, back) {
  inDetail = true;
  const out = [button("back", back, "← All buses")];
  if (j.walkIn) out.push(note(`${hm(j.leave)} · Walk ${mins(j.walkIn)} to ${t.stopName(t.sqStop[j.legs[0].on])}.`));
  j.legs.forEach((l, i) => {
    if (i) {
      const a = t.sqStop[j.legs[i - 1].off], b = t.sqStop[l.on];
      out.push(note(`Change${a === b ? "" : `: walk to ${t.stopName(b)}`}. ${mins(l.dep - j.legs[i - 1].arr)} until the next bus.`));
    }
    const base = l.dep - t.cum[l.on], list = el("ol", { className: "stops" });
    for (let q = l.on; q <= l.off; q++) {
      const s = t.sqStop[q];
      list.append(el("li", { className: q === l.on || q === l.off ? "key" : "" },
        time(base + t.cum[q]), !i && q === l.on ? walk(s) : t.stopName(s)));
    }
    const start = t.sqStop[t.paSeq[l.pattern]];
    out.push(el("section", { className: "leg" },
      el("header", {}, ...badges(l.pattern), el("span", {}, "to " + last(l.pattern))),
      note(`Bus ID ${busId(l.pattern, l.trip)}. Leaves ${t.stopName(start)} at ${hm(t.trStart[l.trip] * 60)}. `), list));
  });
  if (j.walkOut) out.push(note(`Walk ${mins(j.walkOut)} to ${t.stopName(state.to)}.`));
  show(...out);
  out[0].focus();
  map.journey(j, state.from, state.to);
}

function showBoard(place) {
  const rows = engine.board(place, state.day, state.at);
  const nearby = t.place[map.closest] === place;
  map.journey(null, nearby ? map.closest : place);
  const codes = [];
  for (let s = 0; s < t.stops; s++) if (t.place[s] === place) codes.push(t.stopId(s));
  show(title("Departures · " + name(place)), small("Stop ID " + codes.join(", ")),
    ...(nearby ? [walk(map.closest)] : []),
    ...(state.from === place ? [] : [button("choose", () => pick(place, "from"), "From here"), button("choose", () => pick(place, "to"), "To here")]),
    ...(rows.length ? [] : [note("No buses in the next 24 hours.")]),
    ...rows.map((r, i) => {
      const off = t.paSeq[r.pattern + 1] - 1;
      return row({ legs: [{ ...r, off }] }, !i);
    }));
}

/* Choosing a stop */
const keepFocus = e => e.preventDefault();
let field, picks = [], chosen;
function suggest(input) {
  const q = input.value.trim();
  picks = q ? engine.find(q).slice(0, 20) : recent.filter(s => s !== state.from);
  chosen = 0;
  const open = !!(q || picks.length);
  $("hits").replaceChildren(...picks.map((s, i) => {
    return el("li", { id: "hit" + i, role: "option", ariaSelected: !i, onclick: () => pick(s) },
      name(s), small(near(s) + " · " + t.stopId(s)));
  }));
  $("hits").scrollTop = 0;
  if (q && !picks.length) $("hits").append(el("li", {}, "Try another stop or ID."));
  toggleHits(open);
  input.ariaExpanded = open;
  if (picks.length) input.setAttribute("aria-activedescendant", "hit0"); else input.removeAttribute("aria-activedescendant");
}
function toggleHits(open) {
  $("hits").hidden = !open;
  $("out").hidden = open;
  sheet().toggle("typing", open || !$("keys").hidden);
}
function closeHits() {
  toggleHits(false);
  for (const k of ends) {
    $(k).ariaExpanded = false;
    $(k).removeAttribute("aria-activedescendant");
    $(k).value = state[k] < 0 ? "" : name(state[k]);
  }
}
function pick(s, k = field.id) {
  state[k] = s;
  remember(s);
  closeHits();
  field?.blur();
  search();
  if (k === "from" && state.to < 0 && field === $("from")) $("to").focus();
}
function choose(step) {
  if ($("hits").hidden || !picks.length) return;
  $("hit" + chosen).ariaSelected = false;
  chosen = (chosen + step + picks.length) % picks.length;
  const li = $("hit" + chosen);
  li.ariaSelected = true; li.scrollIntoView({ block: "nearest" });
  field.setAttribute("aria-activedescendant", li.id);
}

/* The address holds the question, so a search can be shared or bookmarked. */
function save() {
  const q = new URLSearchParams();
  for (const k of ends) if (state[k] >= 0) q.set(k, t.stopId(state[k]));
  if (!state.current) { q.set("day", DAYS[state.day].slice(0, 3).toLowerCase()); q.set("at", hm(state.at)); }
  history.replaceState(null, "", "#" + q);
}
function restore() {
  const q = new URLSearchParams(location.hash.slice(1));
  for (const k of ends) {
    const s = q.get(k) ? t.stopById(q.get(k).toUpperCase()) : -1;
    state[k] = s < 0 ? -1 : t.place[s];
  }
  const d = DAYS.findIndex((n) => n.slice(0, 3).toLowerCase() === q.get("day")), m = /^(\d\d):(\d\d)$/.exec(q.get("at") ?? "");
  state.current = !(d >= 0 && m && m[1] < 24 && m[2] < 60);
  if (!state.current) { state.day = d; state.at = m[1] * 3600 + m[2] * 60; }
}

function expand(low = false) {
  if (!low && run) play();
  sheet().toggle("low", low);
  $("grip").ariaExpanded = low;
  $("grip").ariaLabel = low ? "Back to buses" : "Map";
}

/** Unpacked data from an earlier visit, or a fresh unpacking that is then kept. */
async function unpacked(bytes) {
  const id = new DataView(await crypto.subtle.digest("SHA-256", bytes)).getBigUint64(0).toString(16).padStart(16, "0");
  const parts = ["arena", "index", "chart"], url = (p) => `unpacked/${id}/${p}`;
  const store = await globalThis.caches?.open("unpacked").catch(() => null);
  if (store) {
    const entries = await Promise.all(parts.map(async p => {
      const r = await store.match(url(p));
      return r && [p, new Int32Array(await r.arrayBuffer())];
    }));
    if (entries.every(Boolean)) return Object.fromEntries(entries);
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
  const bytes = await (await fetch("bus.wasm")).arrayBuffer();
  engine = await open(bytes, await unpacked(bytes));
  t = engine.t;
  $("day").append(...DAYS.map((d, i) => new Option(d, i)));
  // Save persistent stop IDs. Array indices can change with each timetable.
  try {
    recent = localStorage.luruStops?.split(",").slice(0, 4).map(t.stopById).filter(s => s >= 0).map(s => t.place[s]) || [];
  } catch {}
  map = createMap($("map"), engine, s => {
    expand();
    if (state.from < 0) pick(t.place[s], "from");
    else search(t.place[s]);
  });
  chart = map.c;
  map.now = shown;
  const typing = document.activeElement, query = typing.value;
  restore(); search();
  wire();
  locate();
  if (ends.includes(typing.id)) {
    field = typing;
    typing.value = query;
    suggest(typing);
  }
}

// The on-screen keys edit the real search field, including its current selection.
// Keep the native keyboard on desktops and short screens, or after Phone keys.
function keypad() {
  const keys = $("keys");
  $("hits").onpointerdown = keys.onpointerdown = keepFocus;
  const phone = "Phone keys";
  let touch = navigator.maxTouchPoints;
  function press(key) {
    const i = document.activeElement, a = i.selectionStart, b = i.selectionEnd;
    if (key === phone) {
      // Refocus inside the tap so the OS can open its keyboard. Keep the query.
      touch = false;
      const blur = i.onblur;
      i.onblur = null;
      i.blur();
      update();
      i.focus();
      i.onblur = blur;
      i.setSelectionRange(a, b);
    } else if (key === "Go") submit(i);
    else {
      const del = key === "⌫";
      i.setRangeText(del ? "" : key === "Space" ? " " : key, del && a === b && a ? a - 1 : a, b, "end");
      suggest(i);
    }
  }
  if (touch) for (const row of ["1234567890", "QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM⌫", [phone, "Space", "Go"]]) {
    keys.append(el("div", {}, ...[...row].map(key => el("button", {
      tabIndex:-1, onclick: () => press(key), ariaLabel:key === "⌫" ? "Backspace" : null
    }, key))));
  }
  function update() {
    const custom = touch && window.visualViewport?.height >= 500;
    for (const k of ends) $(k).inputMode = custom ? "none" : "search";
    const id = document.activeElement.id;
    keys.hidden = !custom || !ends.includes(id);
    // Avoid shifting a shortcut or departure under the finger before click.
    $("out").onpointerdown = keys.hidden ? null : e => e.target.closest("button") && keepFocus(e);
    sheet().toggle("typing", !keys.hidden || !$("hits").hidden);
    if (!keys.hidden) keys.lastChild.lastChild.textContent = id === "from" ? "Next" : "Search";
  }
  return update;
}
function submit(i) {
  if (!$("hits").hidden && picks.length) pick(picks[chosen]);
  else i.blur();
}

function wire() {
  const pad = keypad();
  // A software keyboard can move and shrink only the visible part of the page.
  const view = window.visualViewport;
  if (view) {
    const size = () => {
      pad();
      document.body.style.cssText = `--y:${view.offsetTop}px;--h:${view.height}px`;
    };
    view.onresize = view.onscroll = size;
    size();
  }
  for (const k of ends) {
    const i = $(k);
    i.onfocus = () => { field = i; i.select(); pad(); };
    i.oninput = () => suggest(i);
    i.onkeydown = (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); choose(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); choose(-1); }
      else if (e.key === "Escape") { e.preventDefault(); closeHits(); i.blur(); }
      else if (e.key === "Enter") { e.preventDefault(); submit(i); }
    };
    i.onblur = () => {
      pad();
      if (!i.value.trim() && state[k] >= 0) { state[k] = -1; search(); }
      else closeHits();
    };
  }
  $("swap").onclick = () => { [state.from, state.to] = [state.to, state.from]; search(); };
  $("when").onclick = () => {
    $("day").value = state.day;
    $("time").value = hm(state.at);
  };
  $("now").onclick = $("set").onclick = e => {
    if (e.target !== $("now") && !$("time").reportValidity()) return;
    state.current = e.target === $("now");
    if (!state.current) {
      state.at = $("time").valueAsNumber / 1000;
      state.day = +$("day").value;
    }
    $("picker").hidePopover();
    search(boardPlace);
  };
  // The same control supports a tap, a keyboard press or a vertical drag.
  const grip = $("grip");
  let dragged;
  grip.onclick = e => { if (!e.detail || !dragged) expand(!sheet().contains("low")); };
  grip.onpointerdown = e => {
    grip.setPointerCapture(e.pointerId);
    dragged = false;
    const top = $("sheet").offsetTop;
    grip.onpointermove = p => {
      const delta = p.clientY - e.clientY;
      if (Math.abs(delta) < 8) return;
      dragged = true;
      $("sheet").style.top = Math.max(0, Math.min(innerHeight - grip.offsetHeight, top + delta))+"px";
    };
    grip.onpointerup = grip.onpointercancel = p => {
      grip.onpointermove = null;
      $("sheet").style.top = "";
      if (dragged) expand(p.clientY > e.clientY);
    };
  };
  $("play").onclick = play;
  $("in").onclick = () => map.zoom(1.6); $("less").onclick = () => map.zoom(1 / 1.6);
  matchMedia("(prefers-color-scheme: dark)").onchange = () => map.theme();
  window.onhashchange = () => { restore(); search(); };
  document.onvisibilitychange = () => { map.beat(); refresh(); };
  setInterval(refresh, 5000);
}
// On open, frame the area without changing the search or saving a stop.
// Only an explicit tap should set From.
let request = 0;
function locate(tap) {
  const id = ++request, button = document.querySelector(".locate");
  const current = () => id === request && button.isConnected && $("hits").hidden;
  const error = () => {
    if (tap && current()) button.textContent = "Location unavailable · Retry";
  };
  if (!navigator.geolocation) return error();
  navigator.geolocation.getCurrentPosition(({ coords: c }) => {
    if (!current()) return;
    const x = wx(c.longitude * 1e5), y = wy(c.latitude * 1e5);

    const [best, d] = nearest(x, y, t.stLon, t.stLat);
    if (!(d <= 5000 && c.accuracy >= 0 && c.accuracy <= 1500)) return error();
    map.me = [x, y];
    map.accuracy = c.accuracy;
    map.closest = best;
    if (tap) return pick(t.place[best], "from");
    if (state.from < 0 && !map.moved) {
      button.classList.add("here");
      button.append(" · ±" + Math.ceil(c.accuracy) + " m");
      if (c.accuracy <= 100) button.after(walk(best, "Nearest stop · "));
      map.fit([map.me], Math.max(420, c.accuracy * 2, d * 2), 48);
    }
    map.draw();
  }, error, { enableHighAccuracy: true, timeout: 15000 });
}

/** Says when a newer timetable has been downloaded and waits for a tap to use it. */
function updates() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  sw.ready.then(() => { cached = true; statusLabel(); });
  const had = sw.controller;
  sw.register("sw.js").then((reg) => {
    const offer = () => {
      if (!reg.waiting || !had) return;
      fresh = button("update", () => reg.waiting.postMessage("update"), "Use downloaded update");
      $("out").prepend(fresh);
    };
    offer();
    reg.onupdatefound = () => reg.installing?.addEventListener("statechange", offer);
  });
  if (had) sw.oncontrollerchange = () => location.reload();
}

if (PAGE) {
  start().catch((e) => {
    console.error(e);
    $("out").replaceChildren(note("Check your connection and reload."));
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
