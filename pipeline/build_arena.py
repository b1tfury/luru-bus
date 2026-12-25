#!/usr/bin/env python3
"""Turn the BMTC GTFS feed into the flat i32 "arena" that src/ packs into the app.

usage: build_arena.py GTFS_DIR OUT.bin
The layout is documented in src/layout.blood; the two must change together.
"""
import math
import os
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

MAGIC, VERSION = 0x424C5242, 3
TOL_M = float(os.environ.get("TOL", 35))          # Douglas-Peucker tolerance for road geometry between stops
Q = int(os.environ.get('GRID', 30))                 # geometry grid: 3e-4 degrees, about 33 m
SNAP_M = float(os.environ.get("SNAP", 45))   # a new bend this close to an old one becomes the old one
STEP_S = int(os.environ.get("STEP", 10))    # running times differ from the guess by steps of this; DT_STEP in src/pack.blood
SLOP_S = int(os.environ.get("SLOP", 5))    # a hop's usual time this close to the guess becomes the guess
DRIFT_S = int(os.environ.get("DRIFT", 29))  # and a trip's time at any stop stays this close to the feed's
CLASSES = ["Ordinary", "Ordinary Express", "Vajra", "Vayu Vajra", "Express Vistara", "Vajra Vistara"]


def seconds(col):
    p = col.str.split(":", expand=True).astype(int)
    return p[0] * 3600 + p[1] * 60 + p[2]


def simplify(pts, tol, fixed=()):
    """Douglas-Peucker on an (n,2) array of metres; returns kept interior indices.

    `fixed` indices are kept anyway: reusing a bend another edge already has costs less than a
    new one, and keeps lines that share a road on top of each other.
    """
    anchors = [0, *fixed, len(pts) - 1]
    keep, stack = list(fixed), list(zip(anchors, anchors[1:]))
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        p, q, m = pts[a], pts[b], pts[a + 1:b]
        d = q - p
        L = float(d @ d)
        t = np.clip(((m - p) @ d) / L, 0, 1) if L else np.zeros(len(m))
        e = np.hypot(*(m - (p + t[:, None] * d)).T)
        i = int(e.argmax())
        if e[i] > tol:
            k = a + 1 + i
            keep.append(k)
            stack += [(a, k), (k, b)]
    return sorted(keep)


def main(src, out):
    src = Path(src)
    rd = lambda n, **k: pd.read_csv(src / n, dtype=str, keep_default_na=False, **k)
    st = pd.read_csv(src / "stop_times.txt", usecols=["trip_id", "arrival_time", "stop_id", "stop_sequence", "shape_dist_traveled"],
                     dtype={"trip_id": str, "stop_id": str, "arrival_time": str})
    st["a"] = seconds(st.arrival_time)
    st = st.sort_values(["trip_id", "stop_sequence"], kind="stable")
    trips, routes, stops = rd("trips.txt").set_index("trip_id"), rd("routes.txt").set_index("route_id"), rd("stops.txt").set_index("stop_id")
    cal = rd("calendar.txt").set_index("service_id")
    days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    mask = {s: sum((r[d] == "1") << i for i, d in enumerate(days)) for s, r in cal.iterrows()}
    feed_date = int(rd("feed_info.txt").feed_version[0])

    # stops, ordered by name so that names and same-name neighbours cost little
    used = stops[stops.index.isin(set(st.stop_id))].copy()
    used["nm"] = used.stop_name.str.split().str.join(" ")
    used["la"] = (used.stop_lat.astype(float) * 1e5 / 5).round().astype(int) * 5
    used["lo"] = (used.stop_lon.astype(float) * 1e5 / 5).round().astype(int) * 5
    used = used.sort_values(["nm", "la", "lo", "stop_code"])
    # The app's stop IDs come from positions, so two stops at one spot are set 5 m apart.
    full, east = set(), []
    for la, lo in zip(used.la, used.lo):
        while (la, lo) in full:
            lo += 5
        full.add((la, lo))
        east.append(lo)
    used["lo"] = east
    used = used.sort_values(["nm", "la", "lo"])
    names = sorted(set(used.nm))
    nid = {n: i for i, n in enumerate(names)}
    sidx = {s: i for i, s in enumerate(used.index)}

    # routes, ordered by public number
    rnames = {r: " ".join(n.split()) for r, n in routes.route_short_name.items()}
    rorder = sorted(set(trips.route_id), key=lambda r: (rnames[r], r))
    ridx = {r: i for i, r in enumerate(rorder)}
    rclass = [sum(1 << i for i, c in enumerate(CLASSES) if c in [x.strip() for x in routes.route_desc[r].split(";")]) for r in rorder]

    # patterns: one (route, direction, stop list, running times)
    tid, sid = st.trip_id.values, st.stop_id.map(sidx).values
    a, dist = st.a.values, st.shape_dist_traveled.values.astype(float)
    cut = np.flatnonzero(np.r_[True, tid[1:] != tid[:-1]])
    end = np.r_[cut[1:], len(tid)]
    pats, rep = defaultdict(list), {}
    for b, e in zip(cut, end):
        key_t = tid[b]
        if a[b] % 60:
            raise SystemExit(f"trip {key_t} does not start on a whole minute")
        r, svc, d, shp = TR[key_t]
        k = (ridx[r], int(d), tuple(sid[b:e]), tuple(np.diff(a[b:e])))
        pats[k].append((mask[svc], int(a[b]) // 60))
        rep.setdefault(k, (shp, b, e))
    keys = sorted(pats, key=lambda k: (k[0], k[1], -len(pats[k]), k[2]))

    # one usual running time for each stop-to-stop hop, over all trips
    hops = defaultdict(list)
    for k in keys:
        for h, d in zip(zip(k[2], k[2][1:]), k[3]):
            hops[h].append(int(d))
    usual, guess = {h: sorted(v)[len(v) // 2] for h, v in hops.items()}, {}
    worst = 0

    def step(want, base):
        """The time closest to `want` that is a whole number of steps from `base`."""
        return base + STEP_S * max(-(base // STEP_S), round((want - base) / STEP_S))

    def steady(seq, dts):
        """Usual running times, with as few corrections as keep the trip near the feed's times.

        `gap` is how far the usual times alone run ahead of the feed at each stop. A correction
        shifts the rest of the trip, so each one is chosen to last for as many stops as it can.
        """
        nonlocal worst
        base = []
        for h in zip(seq, seq[1:]):
            g = guess[h]
            base.append(g if abs(usual[h] - g) <= SLOP_S else step(usual[h], g))
        gap = np.cumsum(np.array(base) - np.array(dts)).tolist()
        out, shift, i = list(base), 0, 0
        while i < len(base):
            if abs(gap[i] + shift) <= DRIFT_S:
                i += 1
                continue
            # Shifts that suit stop i, narrowed by the stops after it for as long as any is left.
            least = shift - STEP_S * (base[i] // STEP_S)
            fits = [c for c in range(shift - STEP_S * 1000, shift + STEP_S * 1000, STEP_S) if c >= least and abs(gap[i] + c) <= DRIFT_S]
            if not fits:
                fits = [least]
            k = i + 1
            while k < len(base):
                left = [c for c in fits if abs(gap[k] + c) <= DRIFT_S]
                if not left:
                    break
                fits, k = left, k + 1
            c = min(fits, key=lambda c: abs(c - shift))
            out[i] += c - shift
            shift = c
            i += 1
        worst = max(worst, int(np.abs(np.cumsum(np.array(out) - np.array(dts))).max(initial=0)))
        return out

    def hop_guess(a, b, bends):
        """The running time src/pack.blood expects from the length of an edge: about 22 km/h."""
        at = [(used.la.values[a] // Q, used.lo.values[a] // Q), *bends, (used.la.values[b] // Q, used.lo.values[b] // Q)]
        m = 0.0
        for p, q in zip(at, at[1:]):
            y, x = float((q[0] - p[0]) * Q) * 1.106, float((q[1] - p[1]) * Q) * 1.084
            m += math.sqrt(x * x + y * y)
        return int(m) * 1642 // 50_000 * 5

    # road geometry for each stop-to-stop edge, cut from the trip's shape
    sh = pd.read_csv(src / "shapes.txt", dtype={"shape_id": str})
    sh = sh.sort_values(["shape_id", "shape_pt_sequence"], kind="stable")
    sv = sh.shape_id.values
    sc = np.flatnonzero(np.r_[True, sv[1:] != sv[:-1]])
    srange = {sv[b]: (b, e) for b, e in zip(sc, np.r_[sc[1:], len(sv)])}
    slat, slon, sd = sh.shape_pt_lat.values, sh.shape_pt_lon.values, sh.shape_dist_traveled.values
    kx, ky = 108_400.0, 110_600.0   # metres per degree at 13 N

    edges, bends = {}, set()
    taken = defaultdict(list)       # bends in use, by 50 m square

    def snap(p):
        y, x = p[0] * ky, p[1] * kx
        cy, cx = int(y // 50), int(x // 50)
        near = [(np.hypot(b[0] - y, b[1] - x), b[2]) for i in (-1, 0, 1) for j in (-1, 0, 1) for b in taken[cy + i, cx + j]]
        best = min(near, default=(1e9, None))
        if best[0] <= SNAP_M:
            return best[1]
        q = (round(p[0] * 1e5 / Q), round(p[1] * 1e5 / Q))
        qy, qx = q[0] * Q / 1e5 * ky, q[1] * Q / 1e5 * kx
        taken[int(qy // 50), int(qx // 50)].append((qy, qx, q))
        return q
    ef, et, geo = [], [], []
    sq_stop, sq_edge, sq_dt, p_off, t_off, tr_mask, tr_start = [], [], [], [0], [0], [], []
    for k in keys:
        _, _, seq, dts = k
        shp, b, e = rep[k]
        rb, re_ = srange[shp]
        for i, s in enumerate(seq):
            sq_stop.append(s)
            if i + 1 == len(seq):
                sq_edge.append(-1)
                break
            n = seq[i + 1]
            x = edges.get((s, n))
            if x is None:
                x = edges[(s, n)] = len(edges)
                ef.append(s); et.append(n)
                lo_, hi_ = np.searchsorted(sd[rb:re_], [dist[b + i], dist[b + i + 1]]) + rb
                A = (used.la.values[s] / 1e5, used.lo.values[s] / 1e5); B = (used.la.values[n] / 1e5, used.lo.values[n] / 1e5)
                la = np.r_[A[0], slat[lo_:hi_], B[0]]; lo = np.r_[A[1], slon[lo_:hi_], B[1]]
                m = np.c_[(la - la[0]) * ky, (lo - lo[0]) * kx]
                ids = list(zip(np.round(la * 1e5).astype(int).tolist(), np.round(lo * 1e5).astype(int).tolist()))
                kept = simplify(m, TOL_M, [j for j in range(1, len(ids) - 1) if ids[j] in bends])
                bends.update(ids[j] for j in kept)
                g = []
                for j in kept:
                    p = snap((la[j], lo[j]))
                    if p not in g[-1:]:
                        g.append(p)
                geo.append(g)
                guess[s, n] = hop_guess(s, n, g)
            sq_edge.append(x)
        sq_dt += [int(v) for v in steady(seq, dts)] + [0]
        p_off.append(len(sq_stop))
        for m_, s_ in sorted(pats[k], key=lambda v: (-v[0], v[1])):
            tr_mask.append(m_); tr_start.append(s_)
        t_off.append(len(tr_mask))

    def text(items):
        blob = "".join(items).encode("ascii", "replace")
        return list(np.r_[0, np.cumsum([len(i) for i in items])]), list(blob)

    n_off, n_ch = text(names)
    r_off, r_ch = text([rnames[r] for r in rorder])
    g_off = list(np.r_[0, np.cumsum([len(g) for g in geo])])
    hdr = [0] * 32
    hdr[:14] = [MAGIC, VERSION, feed_date, len(names), len(n_ch), len(used), len(rorder), len(r_ch),
                len(keys), len(sq_stop), len(tr_mask), len(ef), int(g_off[-1]), Q]
    cols = [hdr, n_off, n_ch, [nid[n] for n in used.nm], list(used.la), list(used.lo),
            r_off, r_ch, rclass, [k[0] for k in keys], [k[1] for k in keys], p_off, t_off,
            sq_stop, sq_edge, sq_dt, tr_mask, tr_start, ef, et, g_off,
            [p[0] for g in geo for p in g], [p[1] for g in geo for p in g]]
    arena = np.concatenate([np.asarray(c, dtype=np.int32) for c in cols])
    arena.tofile(out)
    print(dict(stops=len(used), names=len(names), routes=len(rorder), patterns=len(keys), seq=len(sq_stop), trips=len(tr_mask),
               edges=len(ef), geom=int(g_off[-1]), words=len(arena), feed=feed_date, worst_drift_s=worst))


TR = {}
if __name__ == "__main__":
    t = pd.read_csv(Path(sys.argv[1]) / "trips.txt", dtype=str)
    TR.update(zip(t.trip_id, zip(t.route_id, t.service_id, t.direction_id, t.shape_id)))
    main(sys.argv[1], sys.argv[2])
