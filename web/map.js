// The map: a canvas that draws the packed roads, lakes, parks, bus network, stops and a journey.
// World units are 1e-5 degrees of latitude; longitude is squeezed to match at 13 N.
const SQUEEZE = 0.9744;
export const M = 1.106;
export const wx = (lon) => lon * SQUEEZE, wy = (lat) => -lat;

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
// The unpacking worker loads this file too, and has no matchMedia.
const still = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
/** The way a spring without bounce settles: quick at first, then gently into place. */
const settle = (t) => (t >= 1 ? 1 : 1 - (1 + 7 * t) * Math.exp(-7 * t));

export function createMap(canvas, engine, onStop) {
  const t = engine.t, c = engine.chart(), g = canvas.getContext("2d");
  const over = document.getElementById("fleet"), fleet = over.getContext("2d");
  let cx = wx(7759500), cy = wy(1297300), k = 0.031;
  let w, h, d, col, kinds, local, stops, bounds, motion, labels;
  let queued, frame, next, pins = [], targets = [];
  const at = (s) => [wx(t.stLon[s]), wy(t.stLat[s])];
  const map = { c, beat, draw, fit, journey, theme, zoom };
  theme();
  listen();
  new ResizeObserver(resize).observe(canvas);
  return map;

  function build() {
    kinds = Array.from({ length: 5 }, () => new Path2D());
    for (let s = 0; s < c.kind.length; s++) {
      const p = kinds[c.kind[s]];
      for (let i = c.at[s]; i < c.at[s + 1]; i++) p[i === c.at[s] ? "moveTo" : "lineTo"](wx(c.lon[i] * c.grid), wy(c.lat[i] * c.grid));
      if (c.kind[s] < 2) p.closePath();
    }
    // Give each pair of places one representative line in the backdrop.
    // Trips, pins and vehicles still use their actual shapes and stop coordinates.
    const calls = new Int32Array(t.edges), links = new Map();
    for (let p = 0; p < t.patterns; p++)
      for (let i = t.paSeq[p]; i < t.paSeq[p + 1] - 1; i++) calls[t.sqEdge[i]] += t.paTrip[p + 1] - t.paTrip[p];
    for (let e = 0; e < t.edges; e++) {
      const a = t.place[t.edFrom[e]], b = t.place[t.edTo[e]];
      if (a === b || calls[e] < 5 && Math.max(t.weight[a], t.weight[b]) > 150) continue;
      const key = Math.min(a, b) * t.stops + Math.max(a, b);
      if (!links.has(key) || calls[e] > calls[links.get(key)]) links.set(key, e);
    }
    local = new Path2D();
    const trunk = kinds[2];
    for (const e of links.values()) {
      const a = t.edFrom[e], b = t.edTo[e];
      // A long hop without bends is poor evidence for a road.
      if (t.edAt[e] === t.edAt[e + 1] && Math.hypot(t.stLat[a] - t.stLat[b], t.stLon[a] - t.stLon[b]) > 2500) continue;
      const path = calls[e] >= 100 ? trunk : local;
      const points = [];
      path.moveTo(...at(a));
      edge(points, e);
      for (const point of points) path.lineTo(...point);
    }
    stops = Array.from(t.weight.keys()).sort((a, b) => t.weight[t.place[b]] - t.weight[t.place[a]]);
  }

  /** Adds the bends of an edge and its last stop to a list of points. */
  function edge(pts, e) {
    const b = t.edTo[e];
    for (let i = t.edAt[e]; i < t.edAt[e + 1]; i++) pts.push([wx(t.ptLon[i] * t.grid), wy(t.ptLat[i] * t.grid)]);
    pts.push(at(b));
  }

  function theme() {
    col = Object.fromEntries(["land", "water", "park", "road", "rail", "metro", "bus", "ink", "mute", "sheet", "go", "stop", "dot"].map((n) => [n, css("--" + n)]));
    draw();
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    d = Math.min(devicePixelRatio || 1, 2.5);
    if (!r.width) { w = 0; return; }
    if (!kinds) build();
    w = r.width; h = r.height;
    for (const layer of [canvas, over]) { layer.width = w * d; layer.height = h * d; }
    if (bounds) fit(...bounds);
    map.preview = !document.getElementById("tools").offsetWidth;
    draw();
    beat();
  }

  /** The middle of the part of the map the sheet does not cover. */
  function screen(x, y) { return [(x - cx) * k + w / 2, (y - cy) * k + h / 2]; }

  function draw() {
    if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paint(); if (!map.playing) crowd(); }); }
  }

  function paint() {
    if (!w) return;
    glide();
    const px = 1 / k, mpp = M / k;
    g.resetTransform();
    g.fillStyle = col.land; g.fillRect(0, 0, w * d, h * d);
    g.setTransform(k * d, 0, 0, k * d, (w / 2 - cx * k) * d, (h / 2 - cy * k) * d);
    g.lineJoin = g.lineCap = "round";
    const [water, park, trunk, rail, metro] = kinds;
    g.fillStyle = col.park; g.fill(park, "evenodd");
    g.fillStyle = col.water; g.fill(water, "evenodd");
    const stroke = (p, c, width) => { g.strokeStyle = c; g.lineWidth = width * px; g.stroke(p); };

    // Grow the casing with zoom, then cap it so it stays below stop markers.
    const width = Math.min(13, 20 * k + 0.6);
    stroke(local, col.road, width * 0.42);
    stroke(trunk, col.road, width + 2);
    stroke(trunk, col.bus, width);
    g.setLineDash([4 * px, 4 * px]); stroke(rail, col.rail, 0.9); g.setLineDash([]);
    stroke(metro, col.metro, Math.min(2.4, width));
    if (map.trip) {
      g.setLineDash([1 * px, 6 * px]); stroke(map.trip.walks, col.ink, 3); g.setLineDash([]);
      // Trace the actual route once, in travel order.
      const { rides, long, since } = map.trip;
      const f = still.matches ? 1 : settle((performance.now() - since) / 950);
      g.setLineDash([long * f, long]);
      stroke(rides, col.sheet, 9); stroke(rides, col.go, 5);
      g.setLineDash([]);
      if (f < 1) draw();
    }
    g.setTransform(d, 0, 0, d, 0, 0);

    const dot = (x, y, r, fill, ring, rw = 2) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = fill; g.fill(); g.lineWidth = rw; g.strokeStyle = ring; g.stroke(); };
    labels = [];
    const me = map.me && screen(...map.me);
    if (me) {
      const r = map.accuracy / mpp;
      g.globalAlpha = Math.min(.16, 16 / r);
      dot(...me, r, col.go, col.go);
      g.globalAlpha = 1;
      labels.push([me[0] - 9, me[0] + 9, me[1]]);
    }
    const label = (name, x, y, color, size, priority) => {
      g.font = `600 ${size}px system-ui`;
      const half = g.measureText(name).width / 2;
      if (priority) x = Math.max(half + 5, Math.min(w - half - 5, x));
      const l = x - half - 4, r = x + half + 4;
      if (l < 0 || r > w || y < 12 || y > h - (map.preview ? 22 : 12) ||
          !map.preview && (l < 230 && y < 75 || r > w - 75 && y < 125) ||
          labels.some(([a, b, v]) => l < b && r > a && Math.abs(v - y) < 20)) return false;
      g.lineWidth = 4; g.strokeStyle = col.land; g.fillStyle = color;
      g.strokeText(name, x, y); g.fillText(name, x, y);
      labels.push([l, r, y]);
      return true;
    };
    g.textBaseline = "middle"; g.textAlign = "center";
    // Reserve every visible marker before choosing label positions.
    targets = [];
    const pin = (s, big, trip) => {
      const [x, y] = screen(...at(s));
      if (x < 0 || y < 0 || x > w || y > h) return;
      targets.push([s, x, y, big, trip]);
      labels.push([x - 6, x + 6, y]);
    };
    for (const p of pins) pin(p.s, p.big, true);
    if (!pins.length && map.accuracy <= 100) pin(map.closest, true);
    if (mpp < (map.trip ? 4 : 9)) for (const s of stops) pin(s);
    // Draw route markers last, but label them first.
    for (let i = targets.length - 1; i >= 0; i--) {
      const [, x, y, big, trip] = targets[i];
      dot(x, y, big ? 7 : 4, col.sheet, big ? col.ink : trip ? col.go : col.stop, big ? 3 : 2);
    }
    const names = new Set();
    for (const [s, x, y, big] of targets) {
      if ((big || mpp < 4.5) && !names.has(t.place[s])) {
        const n = t.stopName(s);
        for (const dy of [-21, 21]) if (label(n, x, y + dy, col.ink, big ? 14 : 12, big)) {
          names.add(t.place[s]); break;
        }
      }
    }
    for (let i = 0; i < Math.min(c.places, 5200 / mpp); i++) {
      const [x, y] = screen(wx(c.pLon[i] * c.grid), wy(c.pLat[i] * c.grid));
      if (x > 0 && y > 0 && x < w && y < h)
        label(c.name(i), x, y, col.mute, mpp < 10 ? 15 : 12);
    }
    if (me) dot(...me, 7, col.go, col.sheet, 3);
  }

  /** Keep simulated buses clear of stop markers and labels. */
  function crowd() {
    const g = fleet, when = map.now();
    if (!w || !col) return;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!when) return;
    const buses = engine.fleet(...when), r = Math.min(9, Math.max(2.4, 11 * Math.sqrt(k)));

    g.fillStyle = col.dot;
    for (let i = 0; i < buses.length; i += 2) {
      const [x, y] = screen(wx(buses[i + 1]), wy(buses[i]));
      if (x >= 0 && y >= 0 && x <= w && y <= h && !labels?.some(([a, b, v]) =>
          x > a - r / 2 && x < b + r / 2 && Math.abs(v - y) < 9 + r / 2)) g.fillRect(x - r / 2, y - r / 2, r, r);
    }
  }

  /** Keeps the dots moving: every frame while the day plays, else about as often as they visibly move. */
  function beat() {
    clearTimeout(next); cancelAnimationFrame(frame);
    if (!w || document.hidden) return;
    crowd();
    if (map.playing) frame = requestAnimationFrame(() => beat());
    else if (!still.matches && map.now()) next = setTimeout(() => beat(), M / k < 6 ? 100 : 1000);
  }

  /** Moves the view a step towards where `fit` wants it. */
  function glide() {
    if (!motion) return;
    const go = motion;
    const f = settle((performance.now() - go.since) / 900), mix = (a, b) => a + (b - a) * f;
    cx = mix(go.from[0], go.to[0]); cy = mix(go.from[1], go.to[1]); k = Math.exp(mix(go.from[2], go.to[2]));
    if (f < 1) draw(); else motion = null;
  }

  function zoom(f, px = w / 2, py = h / 2) {
    map.moved = true;
    motion = null;
    const old = k;
    k = Math.min(1.6, Math.max(0.0035, k * f));
    cx += (px - w / 2) * (1 / old - 1 / k); cy += (py - h / 2) * (1 / old - 1 / k);
    draw();
  }

  /** Shows the world box around `pts` in the open part of the map. */
  function fit(pts, least = 700, pad = 150) {
    bounds = [pts, least, pad];
    if (!w) return;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), d = Math.max(...ys);
    const scale = Math.min(1.2, (w - 80) / Math.max(b - a, least), Math.max(60, h - pad) / Math.max(d - c, least));
    motion = { since: still.matches ? -1e9 : performance.now(), from: [cx, cy, Math.log(k)], to: [(a + b) / 2, (c + d) / 2, Math.log(scale)] };
    draw();
  }

  /** Draws a journey, or clears it when given nothing. */
  function journey(j, from, to) {
    map.trip = bounds = null; pins = [];
    if (!j) {
      if (from >= 0) {
        pins.push({ s: from, big: true });
        fit([at(from)]);
      }
      beat();
      return draw();
    }
    const rides = new Path2D(), walks = new Path2D(), pts = [];
    let long = 0;
    const pin = (s, big) => { pts.push(at(s)); pins.push({ s, big }); };
    const walk = (a, b) => { if (a !== b) { walks.moveTo(...at(a)); walks.lineTo(...at(b)); } };
    if (j.walkIn) walk(from, t.sqStop[j.legs[0].on]);
    j.legs.forEach((l, i) => {
      const p = [at(t.sqStop[l.on])];
      for (let q = l.on; q < l.off; q++) edge(p, t.sqEdge[q]);
      rides.moveTo(...p[0]);
      for (let n = 1; n < p.length; n++) {
        const [x, y] = p[n];
        rides.lineTo(x, y);
        long += Math.hypot(x - p[n - 1][0], y - p[n - 1][1]);
      }
      if (i) walk(t.sqStop[j.legs[i - 1].off], t.sqStop[l.on]);
      pin(t.sqStop[l.on], true);
      for (let q = l.on + 1; q < l.off; q++) pin(t.sqStop[q], false);
      pin(t.sqStop[l.off], true);
    });
    if (j.walkOut) walk(t.sqStop[j.legs.at(-1).off], to);
    pins.sort((a, b) => b.big - a.big);
    map.trip = { rides, walks, long, since: performance.now() };
    beat();
    fit(pts);
  }

  function listen() {
    const on = new Map();
    let moved = 0, gap = 0;
    const where = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener("pointerdown", (e) => { map.moved = true; motion = null; canvas.setPointerCapture(e.pointerId); on.set(e.pointerId, where(e)); if (on.size === 1) moved = 0; gap = 0; });
    canvas.addEventListener("pointermove", (e) => {
      const was = on.get(e.pointerId);
      if (!was) return;
      const now = where(e);
      on.set(e.pointerId, now);
      moved += Math.hypot(now[0] - was[0], now[1] - was[1]);
      if (on.size === 1) { cx -= (now[0] - was[0]) / k; cy -= (now[1] - was[1]) / k; draw(); return; }
      const [p, q] = [...on.values()], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (gap) zoom(d / gap, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      gap = d;
    });
    const up = (e) => {
      const p = on.get(e.pointerId);
      on.delete(e.pointerId); gap = 0;
      if (p && !on.size && moved < 8 && e.type === "pointerup") tap(...p);
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      // A pinch on a laptop's touchpad arrives as a wheel with ctrl held, in small steps.
      zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : e.ctrlKey ? 0.01 : 0.0016)), ...where(e)); }, { passive: false });
  }

  function tap(px, py) {
    let best = -1, d = 26;
    for (const [s, x, y] of targets) {
      const e = Math.hypot(x - px, y - py);
      if (e < d) { d = e; best = s; }
    }
    if (best >= 0) onStop(best);
    else if (M / k >= 9) zoom(2.5, px, py);
  }
}
