// The map: a canvas that draws the packed roads, lakes, parks, bus network, stops and a journey.
// World units are 1e-5 degrees of latitude; longitude is squeezed to match at 13 N.
const SQUEEZE = 0.9744, M = 1.106;
export const wx = (lon) => lon * SQUEEZE, wy = (lat) => -lat;

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const CELL = 8000;
// The unpacking worker loads this file too, and has no matchMedia.
const still = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
/** The way a spring without bounce settles: quick at first, then gently into place. */
const settle = (t) => (t >= 1 ? 1 : 1 - (1 + 7 * t) * Math.exp(-7 * t));

export class BusMap {
  constructor(canvas, engine, { onStop }) {
    Object.assign(this, { canvas, t: engine.t, c: engine.chart(), onStop, trip: null, pins: [], me: null, now: () => null, playing: false });
    this.over = document.getElementById("fleet");
    this.gf = this.over.getContext("2d");
    this.engine = engine;
    this.g = canvas.getContext("2d");
    this.x = wx(7759500); this.y = wy(1297300); this.k = 0.02; this.pad = 0;
    this.build();
    this.theme();
    this.listen();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  build() {
    const { c, t } = this;
    this.kinds = Array.from({ length: 5 }, () => new Path2D());
    for (let s = 0; s < c.kind.length; s++) {
      const p = this.kinds[c.kind[s]];
      for (let i = c.at[s]; i < c.at[s + 1]; i++) p[i === c.at[s] ? "moveTo" : "lineTo"](wx(c.lon[i] * c.grid), wy(c.lat[i] * c.grid));
      if (c.kind[s] < 2) p.closePath();
    }
    // Bus roads and stops, in square cells so that a close view draws only what it shows.
    this.cells = new Map();
    const cell = (x, y) => {
      const key = Math.floor(x / CELL) + "," + Math.floor(y / CELL);
      if (!this.cells.has(key)) this.cells.set(key, { path: new Path2D(), busy: new Path2D(), stops: [] });
      return this.cells.get(key);
    };
    // Buses a week over each edge, then over each piece of road: many edges share one.
    const calls = new Int32Array(t.edges), roads = new Map();
    for (let p = 0; p < t.patterns; p++) {
      let week = 0;
      for (let r = t.paTrip[p]; r < t.paTrip[p + 1]; r++) for (let m = t.trMask[r]; m; m &= m - 1) week++;
      for (let q = t.paSeq[p]; q < t.paSeq[p + 1] - 1; q++) calls[t.sqEdge[q]] += week;
    }
    for (let e = 0; e < t.edges; e++) {
      const a = t.edFrom[e], b = t.edTo[e];
      // A hop of many kilometres with no bends has no road geometry worth drawing.
      if (t.edAt[e + 1] === t.edAt[e] && Math.hypot(t.stLat[a] - t.stLat[b], t.stLon[a] - t.stLon[b]) > 2500) continue;
      let u = wx(t.stLon[a]), v = wy(t.stLat[a]);
      const to = (x, y) => {
        const key = u < x || (u === x && v < y) ? `${u},${v},${x},${y}` : `${x},${y},${u},${v}`, had = roads.get(key);
        if (had) had[4] += calls[e]; else roads.set(key, [u, v, x, y, calls[e]]);
        u = x; v = y;
      };
      for (let i = t.edAt[e]; i < t.edAt[e + 1]; i++) to(wx(t.ptLon[i] * t.grid), wy(t.ptLat[i] * t.grid));
      to(wx(t.stLon[b]), wy(t.stLat[b]));
    }
    for (const [u, v, x, y, n] of roads.values()) {
      const p = cell(u, v)[n > 1400 ? "busy" : "path"];
      p.moveTo(u, v); p.lineTo(x, y);
    }
    for (let s = 0; s < t.stops; s++) cell(wx(t.stLon[s]), wy(t.stLat[s])).stops.push(s);
    for (const { stops } of this.cells.values()) stops.sort((a, b) => t.weight[t.place[b]] - t.weight[t.place[a]]);
  }

  /** Adds the bends of an edge and its last stop to a list of points. */
  edge(pts, e) {
    const { t } = this, b = t.edTo[e];
    for (let i = t.edAt[e]; i < t.edAt[e + 1]; i++) pts.push([wx(t.ptLon[i] * t.grid), wy(t.ptLat[i] * t.grid)]);
    pts.push([wx(t.stLon[b]), wy(t.stLat[b])]);
  }

  theme() {
    this.col = Object.fromEntries(["land", "water", "park", "road", "rail", "metro", "bus", "bus-busy", "ink", "mute", "sheet", "go", "stop", "head", "next", "dot"].map((n) => [n, css("--" + n)]));
    this.draw();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2.5);
    if (!r.width) return;
    this.w = r.width; this.h = r.height; this.d = d;
    for (const c of [this.canvas, this.over]) { c.width = r.width * d; c.height = r.height * d; }
    this.draw();
  }

  /** The middle of the part of the map the sheet does not cover. */
  mid() { return [this.w / 2, (this.h - this.pad) / 2]; }
  world(px, py) { const [mx, my] = this.mid(); return [this.x + (px - mx) / this.k, this.y + (py - my) / this.k]; }
  screen(x, y) { const [mx, my] = this.mid(); return [(x - this.x) * this.k + mx, (y - this.y) * this.k + my]; }

  draw() {
    if (!this.queued) { this.queued = true; requestAnimationFrame(() => { this.queued = false; this.paint(); if (!this.playing) this.crowd(); }); }
  }

  paint() {
    this.glide();
    const { g, k, d, w, h, col, t } = this;
    if (!w || !col) return;
    const [mx, my] = this.mid();
    const view = () => g.setTransform(k * d, 0, 0, k * d, (mx - this.x * k) * d, (my - this.y * k) * d);
    const px = 1 / k, mpp = M / k;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = col.land; g.fillRect(0, 0, w * d, h * d);
    view();
    g.lineJoin = g.lineCap = "round";
    const [water, park, trunk, rail, metro] = this.kinds;
    g.fillStyle = col.park; g.fill(park, "evenodd");
    g.fillStyle = col.water; g.fill(water, "evenodd");
    const stroke = (p, c, width) => { g.strokeStyle = c; g.lineWidth = width * px; g.stroke(p); };
    const grow = Math.min(3, Math.max(0.6, Math.sqrt(30 / mpp)));
    const [x0, y0] = this.world(0, 0), [x1, y1] = this.world(w, h);
    const seen = [];
    for (let i = Math.floor(x0 / CELL) - 1; i <= Math.floor(x1 / CELL) + 1; i++)
      for (let j = Math.floor(y0 / CELL) - 1; j <= Math.floor(y1 / CELL) + 1; j++) { const c = this.cells.get(i + "," + j); if (c) seen.push(c); }
    for (const c of seen) stroke(c.path, col.bus, 0.9 * grow);
    for (const c of seen) stroke(c.busy, col["bus-busy"], 1.5 * grow);
    stroke(trunk, col.road, 1.7 * grow);
    g.setLineDash([4 * px, 4 * px]); stroke(rail, col.rail, 0.9); g.setLineDash([]);
    stroke(metro, col.metro, Math.min(2.4, 1.1 * grow));
    let head = null;
    if (this.trip) {
      g.setLineDash([1 * px, 6 * px]); for (const p of this.trip.walks) stroke(p, col.ink, 3); g.setLineDash([]);
      // The line draws itself from the first stop, with the bus at its head.
      const { rides, long, since } = this.trip, part = still.matches ? 1 : settle((performance.now() - since) / 1400);
      let left = long * part;
      for (const pts of rides) {
        const p = new Path2D();
        p.moveTo(...pts[0]);
        for (let i = 1; i < pts.length && left > 0; i++) {
          const [a, b] = [pts[i - 1], pts[i]], len = Math.hypot(b[0] - a[0], b[1] - a[1]), f = Math.min(1, left / (len || 1));
          head = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
          p.lineTo(...head); left -= len;
        }
        stroke(p, col.sheet, 8); stroke(p, col.go, 4.5);
      }
      if (part < 1) this.draw(); else head = null;
    }
    g.setTransform(d, 0, 0, d, 0, 0);

    const taken = [];
    const free = (x, y, tw, th) => {
      const r = [x - 3, y - 2, x + tw + 3, y + th + 2];
      if (r[0] > w || r[2] < 0 || r[1] > h || r[3] < 0) return false;
      if (taken.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1])) return false;
      taken.push(r); return true;
    };
    const label = (s, x, y, font, color) => {
      g.font = font; g.lineWidth = 3; g.strokeStyle = col.land; g.fillStyle = color;
      g.strokeText(s, x, y); g.fillText(s, x, y);
    };
    const F = "system-ui, sans-serif";
    g.textBaseline = "top"; g.textAlign = "left";
    const dot = (x, y, r, fill, ring, rw = 2) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = fill; g.fill(); g.lineWidth = rw; g.strokeStyle = ring; g.stroke(); };
    // The journey's stops and ends come first, so nothing else hides their names.
    for (const p of this.pins) {
      const [x, y] = this.screen(p.x, p.y);
      dot(x, y, p.big ? 6.5 : 3, col.sheet, p.big ? col.ink : col.go, p.big ? 3 : 1.5);
      if (p.big) {
        g.font = `650 13px ${F}`; const tw = g.measureText(p.name).width;
        const lx = x + 12 + tw > w ? x - 12 - tw : x + 12;
        if (free(lx, y - 8, tw, 15)) label(p.name, lx, y - 8, g.font, col.ink);
      }
    }
    if (mpp < 9) {
      const r = mpp < 4 ? 4 : 2.6;
      const shown = [];
      for (const c of seen) for (const s of c.stops) {
        const [x, y] = this.screen(wx(t.stLon[s]), wy(t.stLat[s]));
        if (x < -9 || y < -9 || x > w + 9 || y > h + 9) continue;
        dot(x, y, r, col.sheet, col.stop, 1.5); shown.push([s, x, y]);
      }
      if (mpp < 3.2) {
        const names = new Set();
        g.font = `500 11.5px ${F}`;
        for (const [s, x, y] of shown) {
          if (names.has(t.place[s])) continue;
          const n = t.stopName(s), tw = g.measureText(n).width;
          if (free(x + 7, y - 6, tw, 13)) { label(n, x + 7, y - 6, g.font, col.ink); names.add(t.place[s]); }
        }
      }
    }
    const { c } = this, most = mpp > 90 ? 26 : mpp > 40 ? 160 : mpp > 3.2 ? c.places : 0;
    g.font = `600 12px ${F}`;
    for (let i = 0; i < most; i++) {
      const [x, y] = this.screen(wx(c.pLon[i] * c.grid), wy(c.pLat[i] * c.grid));
      if (x < 0 || y < 0 || x > w || y > h) continue;
      const n = c.name(i), tw = g.measureText(n).width;
      if (free(x - tw / 2, y - 7, tw, 14)) label(n, x - tw / 2, y - 7, g.font, col.mute);
    }
    if (head) { const [x, y] = this.screen(...head); g.fillStyle = col.ink; g.fillRect(x - 9, y - 9, 18, 18); g.fillStyle = col.next; g.fillRect(x - 6, y - 6, 12, 12); }
    if (this.me) { const [x, y] = this.screen(...this.me); dot(x, y, 7, col.head, col.sheet, 3); }
  }

  /** Draws a dot for every bus on the road, where the timetable puts it. */
  crowd() {
    const { gf: g, d, w, h, k, col } = this, when = this.now();
    if (!w || !col) return;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!when) return;
    const at = this.engine.fleet(...when), r = Math.min(9, Math.max(2.4, 11 * Math.sqrt(k)));
    const [mx, my] = this.mid(), ox = mx - this.x * k, oy = my - this.y * k;
    const spots = [];
    for (let i = 0; i < at.length; i += 2) {
      const x = wx(at[i + 1]) * k + ox, y = wy(at[i]) * k + oy;
      if (x > -9 && y > -9 && x < w + 9 && y < h + 9) spots.push(x, y);
    }
    const all = (c, r) => { g.fillStyle = c; for (let i = 0; i < spots.length; i += 2) g.fillRect(spots[i] - r / 2, spots[i + 1] - r / 2, r, r); };
    if (r > 4) all(col.land, r + 2.5);
    all(col.dot, r);
  }

  /** Keeps the dots moving: every frame while the day plays, else about as often as they visibly move. */
  beat() {
    clearTimeout(this.next); cancelAnimationFrame(this.frame);
    if (document.hidden) return;
    this.crowd();
    if (this.playing) this.frame = requestAnimationFrame(() => this.beat());
    else if (this.now()) this.next = setTimeout(() => this.beat(), still.matches ? 15000 : M / this.k < 6 ? 100 : 1000);
  }

  /** Moves the view a step towards where `fit` wants it. */
  glide() {
    const go = this.go;
    if (!go) return;
    const f = settle((performance.now() - go.since) / 900), mix = (a, b) => a + (b - a) * f;
    this.x = mix(go.from[0], go.to[0]); this.y = mix(go.from[1], go.to[1]); this.k = Math.exp(mix(go.from[2], go.to[2]));
    if (f < 1) this.draw(); else this.go = null;
  }

  zoom(f, px = this.mid()[0], py = this.mid()[1]) {
    const [a, b] = this.world(px, py);
    this.k = Math.min(1.6, Math.max(0.0035, this.k * f));
    const [c, d] = this.world(px, py);
    this.x += a - c; this.y += b - d;
    this.draw();
  }

  /** Shows the world box around `pts` in the open part of the map. */
  fit(pts, least = 700) {
    if (!pts.length || !this.w) return;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), d = Math.max(...ys);
    const k = Math.min(1.2, (this.w - 80) / Math.max(b - a, least), Math.max(60, this.h - this.pad - 70) / Math.max(d - c, least));
    this.go = { since: still.matches ? -1e9 : performance.now(), from: [this.x, this.y, Math.log(this.k)], to: [(a + b) / 2, (c + d) / 2, Math.log(k)] };
    this.draw();
  }

  /** Draws a journey, or clears it when given nothing. */
  journey(j, from, to) {
    const { t } = this, at = (s) => [wx(t.stLon[s]), wy(t.stLat[s])];
    this.trip = null; this.pins = [];
    if (!j) { this.beat(); return this.draw(); }
    const rides = [], walks = [], pts = [];
    const pin = (s, big) => { const [x, y] = at(s); pts.push([x, y]); this.pins.push({ x, y, name: t.stopName(s), big }); };
    const walk = (a, b) => { if (a !== b) { const p = new Path2D(); p.moveTo(...at(a)); p.lineTo(...at(b)); walks.push(p); } };
    if (j.walkIn) walk(from, t.sqStop[j.legs[0].on]);
    j.legs.forEach((l, i) => {
      const p = [at(t.sqStop[l.on])];
      for (let q = l.on; q < l.off; q++) this.edge(p, t.sqEdge[q]);
      rides.push(p);
      if (i) walk(t.sqStop[j.legs[i - 1].off], t.sqStop[l.on]);
      pin(t.sqStop[l.on], true);
      for (let q = l.on + 1; q < l.off; q++) pin(t.sqStop[q], false);
      pin(t.sqStop[l.off], true);
    });
    if (j.walkOut) walk(t.sqStop[j.legs.at(-1).off], to);
    this.pins.sort((a, b) => b.big - a.big);
    const long = rides.reduce((n, p) => n + p.reduce((m, b, i) => m + (i ? Math.hypot(b[0] - p[i - 1][0], b[1] - p[i - 1][1]) : 0), 0), 0);
    this.trip = { rides, walks, long, since: performance.now() };
    this.beat();
    this.fit(pts);
  }

  listen() {
    const el = this.canvas, on = new Map();
    let moved = 0, gap = 0;
    const where = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    el.addEventListener("pointerdown", (e) => { this.go = null; el.setPointerCapture(e.pointerId); on.set(e.pointerId, where(e)); if (on.size === 1) moved = 0; gap = 0; });
    el.addEventListener("pointermove", (e) => {
      const was = on.get(e.pointerId);
      if (!was) return;
      const now = where(e);
      on.set(e.pointerId, now);
      moved += Math.hypot(now[0] - was[0], now[1] - was[1]);
      if (on.size === 1) { this.x -= (now[0] - was[0]) / this.k; this.y -= (now[1] - was[1]) / this.k; this.draw(); return; }
      const [p, q] = [...on.values()], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (gap) this.zoom(d / gap, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      gap = d;
    });
    const up = (e) => {
      const p = on.get(e.pointerId);
      on.delete(e.pointerId); gap = 0;
      if (p && !on.size && moved < 8 && e.type === "pointerup") this.tap(...p);
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", (e) => {
      e.preventDefault(); this.go = null;
      // A pinch on a laptop's touchpad arrives as a wheel with ctrl held, in small steps.
      this.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : e.ctrlKey ? 0.01 : 0.0016)), ...where(e)); }, { passive: false });
  }

  tap(px, py) {
    if (M / this.k > 9) return this.zoom(2.5, px, py);
    const { t } = this, [x, y] = this.world(px, py);
    let best = -1, d = 26 / this.k;
    for (let s = 0; s < t.stops; s++) {
      const e = Math.hypot(wx(t.stLon[s]) - x, wy(t.stLat[s]) - y);
      if (e < d) { d = e; best = s; }
    }
    if (best >= 0) this.onStop(best);
  }
}
