// Loads the WebAssembly module and wraps its calls. Works in browsers, workers and Node.
const COLS = [["nameAt", 3, 1], ["nameCh", 4], ["stName", 5], ["stLat", 5], ["stLon", 5],
  ["rtAt", 6, 1], ["rtCh", 7], ["rtClass", 6], ["paRoute", 8], ["paDir", 8], ["paSeq", 8, 1], ["paTrip", 8, 1],
  ["sqStop", 9], ["sqEdge", 9], ["sqDt", 9], ["trMask", 10], ["trStart", 10],
  ["edFrom", 11], ["edTo", 11], ["edAt", 11, 1], ["ptLat", 12], ["ptLon", 12]];

const slice = (a, at, n) => [a.subarray(at, at + n), at + n];
const chars = (col, from, to) => String.fromCharCode(...col.subarray(from, to));

/**
 * Opens the module. Unpacking takes a second or more on a phone, so pass the `saved` buffers
 * from an earlier `save()` of the same file to skip it.
 */
export async function open(bytes, saved) {
  const module = await WebAssembly.compile(bytes);
  const { exports: x } = await WebAssembly.instantiate(module, {});
  x.__wasm_call_ctors?.();
  const hold = (n) => {
    const p = x.blood_alloc(Math.max(n, 16), 16) >>> 0;
    if (!p) throw new Error("out of memory");
    return p;
  };
  const words = (p, n) => new Int32Array(x.memory.buffer, p, n);
  const load = (name, size, fill) => {
    const data = new Uint8Array(WebAssembly.Module.customSections(module, name)[0]);
    const p = hold(data.length);
    new Uint8Array(x.memory.buffer, p, data.length).set(data);
    const n = size(p, data.length) >>> 0;
    if (!n) throw new Error(`the ${name} data does not match this version of the app`);
    const at = hold(n * 4);
    fill(p, data.length, at, n);
    x.blood_free(p, data.length);
    return [at, n];
  };

  const put = (from) => { const p = hold(from.length * 4); words(p, from.length).set(from); return p; };
  let a, an, ix, ixn;
  if (saved) {
    [a, an, ix, ixn] = [put(saved.arena), saved.arena.length, put(saved.index), saved.index.length];
  } else {
    [a, an] = load("timetable", x.bus_words, x.bus_unpack);
    // The first call only reports the size.
    ixn = x.bus_index(a, an, 0, 0) >>> 0;
    ix = hold(ixn * 4);
    x.bus_index(a, an, ix, ixn);
  }
  const CROWD = 12000;
  let crowd;
  const outN = 24 * 60, out = hold(outN * 4), text = hold(256);

  // Copies the columns out, because a view dies when the module's memory grows.
  const arena = words(a, an).slice(), index = words(ix, ixn).slice();
  const t = { date: arena[2], grid: arena[13], stops: arena[5], routes: arena[6], patterns: arena[8], trips: arena[10], edges: arena[11] };
  let at = 32;
  for (const [k, count, extra = 0] of COLS) [t[k], at] = slice(arena, at, arena[count] + extra);
  t.cum = index.subarray(2 + t.stops + 2 * arena[9], 2 + t.stops + 3 * arena[9]);
  t.pat = index.subarray(2 + t.stops + arena[9], 2 + t.stops + 2 * arena[9]);
  t.place = index.subarray(ixn - 2 * t.stops, ixn - t.stops);
  t.weight = index.subarray(ixn - t.stops);
  t.stopName = (s) => chars(t.nameCh, t.nameAt[t.stName[s]], t.nameAt[t.stName[s] + 1]);
  t.routeName = (r) => chars(t.rtCh, t.rtAt[r], t.rtAt[r + 1]);

  // A stop's ID is its place on a 5 m grid, in base 32; src/find.blood reads the same IDs.
  const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  t.stopId = (s) => {
    const v = ((t.stLat[s] - 1250000) / 5 << 15) | (t.stLon[s] - 7700000) / 5;
    return Array.from({ length: 6 }, (_, i) => LETTERS[(v >> (25 - i * 5)) & 31]).join("");
  };
  t.stopById = (id) => { for (let s = 0; s < t.stops; s++) if (t.stopId(s) === id) return s; return -1; };

  const take = (n) => words(out, outN).slice(0, n);
  return {
    t,
    find(query) {
      const q = new TextEncoder().encode(query).subarray(0, 256);
      new Uint8Array(x.memory.buffer, text, q.length).set(q);
      return [...take(Math.min(x.bus_find(a, an, ix, ixn, text, q.length, out, 40) >>> 0, 40))];
    },
    /** Journeys between two places; `day` 0 is Monday, `at` is seconds after midnight. */
    plan(from, to, day, at) {
      const n = x.bus_plan(a, an, ix, ixn, from, to, day, at, out, outN) >>> 0, w = take(n * 24);
      return Array.from({ length: n }, (_, i) => {
        const r = w.subarray(i * 24, i * 24 + 24);
        return {
          leave: r[1], arrive: r[2], walkIn: r[3], walkOut: r[4],
          legs: Array.from({ length: r[0] }, (_, k) => {
            const [pattern, trip, on, off, dep, arr] = r.subarray(5 + k * 6, 11 + k * 6);
            return { pattern, trip, on, off, dep, arr };
          }),
        };
      });
    },
    /** Latitude and longitude of every bus on the road at a moment, by the timetable. */
    fleet(day, at) {
      crowd ??= hold(CROWD * 8);
      const n = x.bus_fleet(a, an, ix, ixn, day, Math.round(at * 10), crowd, CROWD * 2) >>> 0;
      return words(crowd, n * 2);
    },
    board(place, day, at) {
      const n = x.bus_board(a, an, ix, ixn, place, day, at, out, 200) >>> 0, w = take(n * 4);
      return Array.from({ length: n }, (_, i) => ({ pattern: w[i * 4], trip: w[i * 4 + 1], on: w[i * 4 + 2], dep: w[i * 4 + 3] }));
    },
    save() { return { arena, index, chart: this.chartWords() }; },
    chartWords() {
      if (saved) return saved.chart;
      const [m, mn] = load("map", x.bus_map_words, x.bus_map_unpack);
      const w = words(m, mn).slice();
      x.blood_free(m, mn * 4);
      return w;
    },
    chart() {
      const w = this.chartWords();
      const [, , s, p, n, ch, grid] = w;
      const c = { grid, places: n };
      let o = 16;
      for (const [k, len] of [["kind", s], ["at", s + 1], ["lat", p], ["lon", p], ["nameAt", n + 1], ["nameCh", ch], ["pLat", n], ["pLon", n]]) [c[k], o] = slice(w, o, len);
      c.name = (i) => chars(c.nameCh, c.nameAt[i], c.nameAt[i + 1]);
      return c;
    },
  };
}
