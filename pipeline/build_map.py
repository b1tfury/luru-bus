#!/usr/bin/env python3
"""Turn the layers from fetch_map.py into the flat i32 map that src/chart.blood packs.

usage: build_map.py MAP_DIR PLAN.bin OUT.bin
PLAN.bin (from build_arena.py) only ranks the place names, by how many bus stops are near.
"""
import json
import os
import sys
from pathlib import Path

import numpy as np
from shapely import STRtree
from shapely.geometry import LineString, MultiLineString, Point, Polygon
from shapely.ops import linemerge, unary_union

MAGIC, VERSION, GRID = 0x424C524D, 2, 30
KX, KY = 108_400.0, 110_600.0          # metres per degree near 13 N
TOL = float(os.environ.get("MAP_TOL", 35))
# Shape kinds, in drawing order.
WATER, PARK, TRUNK, RAIL, METRO = range(5)
# The bus routes already draw most other roads.
ROADS = {"trunk": TRUNK, "motorway": TRUNK}


def main(src, plan, out):
    read = lambda n: [json.loads(line) for line in open(Path(src) / n, encoding="utf-8")]
    xy = lambda pts: [(x * KX, y * KY) for x, y in pts]
    shapes = []

    def line(kind, geoms, min_len):
        merged = linemerge(unary_union(geoms))
        for g in getattr(merged, "geoms", [merged]):
            if g.length >= min_len:
                shapes.append((kind, list(g.simplify(TOL).coords)))

    def area(kind, geoms, min_area, tol):
        merged = unary_union([g.buffer(0) for g in geoms]).buffer(15).buffer(-15)
        for g in getattr(merged, "geoms", [merged]):
            if g.area < min_area:
                continue
            for ring in [g.exterior, *g.interiors]:
                p = Polygon(ring)
                if p.area >= min_area / 2:
                    c = list(p.simplify(tol).exterior.coords)[:-1]
                    if len(c) > 2:
                        shapes.append((kind, c))

    roads = {}
    for r in read("roads.jsonl"):
        if r["class"] in ROADS and not r["link"]:
            roads.setdefault(ROADS[r["class"]], []).append(LineString(xy(r["coords"])))
    for kind, g in roads.items():
        line(kind, collapse(g), 150)
    rail = {}
    for r in read("rail.jsonl"):
        rail.setdefault(METRO if r["kind"] == "metro" else RAIL, []).append(LineString(xy(r["coords"])))
    for kind, g in rail.items():
        line(kind, collapse(g), 400)
    water = [Polygon(xy(w["rings"][0]), [xy(h) for h in w["rings"][1:]]) for w in read("water.jsonl") if w.get("rings")]
    area(WATER, water, 80_000, TOL)
    parks = [Polygon(xy(w["rings"][0]), [xy(h) for h in w["rings"][1:]]) for w in read("parks.jsonl")]
    area(PARK, parks, 250_000, TOL * 1.5)

    # places, busiest first, one of each name in a 3 km neighbourhood
    a = np.fromfile(plan, dtype=np.int32)
    n = a[:14].tolist()
    at = 32 + n[3] + 1 + n[4] + n[5]
    slat, slon = a[at:at + n[5]] / 1e5 * KY, a[at + n[5]:at + 2 * n[5]] / 1e5 * KX
    weight = {"macrohood": 4.0, "microhood": 1.5, "neighborhood": 1.0, "locality": 1.5}
    cand = []
    for p in read("places.jsonl"):
        name = " ".join(p["name"].split())
        if not name.isascii() or len(name) > 24:
            continue
        x, y = p["lon"] * KX, p["lat"] * KY
        near = int((np.hypot(slat - y, slon - x) < 900).sum())
        big = {"city": 1000, "town": 150}.get(p["class"], 0)
        if near:
            cand.append((near * weight.get(p["type"], 1) + big, name, x, y))
    cand.sort(key=lambda c: (-c[0], c[1]))
    places = []
    for _, name, x, y in cand:
        if all((abs(x - q[1]) + abs(y - q[2]) > 700) and (name != q[0] or abs(x - q[1]) + abs(y - q[2]) > 4000) for q in places):
            places.append((name, x, y))
    places = places[:350]

    cell = lambda x, y: (round(y / KY * 1e5 / GRID), round(x / KX * 1e5 / GRID))
    rows = []
    for kind, pts in shapes:
        q = [cell(*p) for p in pts]
        q = [p for i, p in enumerate(q) if i == 0 or p != q[i - 1]]
        if len(q) >= (3 if kind in (WATER, PARK) else 2):
            rows.append((kind, q))
    rows = tour(rows)
    kinds, off, la, lo = [], [0], [], []
    for kind, q in rows:
        kinds.append(kind); la += [p[0] for p in q]; lo += [p[1] for p in q]; off.append(len(la))
    chars = "".join(p[0] for p in places).encode()
    poff = np.r_[0, np.cumsum([len(p[0]) for p in places])]
    pc = [cell(p[1], p[2]) for p in places]
    hdr = [0] * 16
    hdr[:7] = [MAGIC, VERSION, len(rows), len(la), len(places), len(chars), GRID]
    m = np.concatenate([np.asarray(c, dtype=np.int32) for c in
                        [hdr, kinds, off, la, lo, poff, list(chars), [p[0] for p in pc], [p[1] for p in pc]]])
    m.tofile(out)
    print(dict(shapes=len(rows), points=len(la), places=len(places), words=len(m)),
          {k: (sum(r[0] == k for r in rows), sum(len(r[1]) for r in rows if r[0] == k)) for k in range(5)})


def collapse(lines, gap=32.0):
    """Drops the second carriageway of a divided road: a merged line that runs beside a longer one."""
    merged = linemerge(unary_union(lines))
    parts = sorted(getattr(merged, "geoms", [merged]), key=lambda g: -g.length)
    tree = STRtree(parts)
    alive = [True] * len(parts)
    out = []
    for i, g in enumerate(parts):
        near = [j for j in tree.query(g.buffer(gap)) if j < i and alive[j]]
        rest = g.difference(unary_union([parts[j].buffer(gap, cap_style="flat") for j in near])) if near else g
        kept = [r for r in getattr(rest, "geoms", [rest]) if r.length > 60]
        if sum(r.length for r in kept) < 0.25 * g.length:
            alive[i] = False
        else:
            out.append(g)
    return out


def tour(rows):
    """Orders the shapes of each kind so that each starts near the end of the last."""
    out = []
    for kind in range(5):
        todo = [q for k, q in rows if k == kind]
        if not todo:
            continue
        ends = np.array([[q[0], q[-1]] for q in todo], dtype=float)
        left = np.ones(len(todo), bool)
        cur, i = None, int(ends[:, 0, 0].argmin())
        flip = False
        for _ in todo:
            q = todo[i][::-1] if flip else todo[i]
            out.append((kind, q))
            left[i] = False
            if not left.any():
                break
            d = np.abs(ends - np.array(q[-1])).sum(2)
            d[~left] = np.inf
            i, side = np.unravel_index(int(d.argmin()), d.shape)
            flip = side == 1 and kind not in (WATER, PARK)
    return out


if __name__ == "__main__":
    main(*sys.argv[1:4])
